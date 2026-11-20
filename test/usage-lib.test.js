'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../src/usage-lib');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ctu-test-'));
}

function transcriptFile(dir, entries) {
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  return file;
}

function sampleEntries() {
  return [
    {
      type: 'assistant',
      timestamp: '2026-11-12T01:00:00.000Z',
      isSidechain: false,
      message: {
        model: 'test-model',
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 1000,
        },
      },
    },
    {
      type: 'assistant',
      timestamp: '2026-11-12T01:01:00.000Z',
      isSidechain: true,
      message: {
        model: 'test-model',
        usage: {
          input_tokens: 20,
          output_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 200,
        },
      },
    },
  ];
}

test('parseTranscript sums categories, requests, sidechain and timestamps', () => {
  const dir = tempDir();
  const file = transcriptFile(dir, sampleEntries());
  const r = lib.parseTranscript(file);
  assert.deepEqual(r.totals, {
    input_tokens: 120,
    output_tokens: 60,
    cache_creation_input_tokens: 5,
    cache_read_input_tokens: 1200,
  });
  assert.equal(r.requests, 2);
  assert.equal(r.sideRequests, 1);
  assert.equal(r.sideTokens, 235);
  assert.equal(r.lastContext, 225);
  assert.deepEqual(r.models, ['test-model']);
  assert.equal(r.firstTs, '2026-11-12T01:00:00.000Z');
  assert.equal(r.lastTs, '2026-11-12T01:01:00.000Z');
});

test('parseTranscript counts one API response once when content blocks repeat its usage', () => {
  const dir = tempDir();
  const usage = {
    input_tokens: 1000,
    output_tokens: 100,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const file = transcriptFile(dir, [
    {
      type: 'assistant',
      timestamp: '2026-11-16T02:00:00.000Z', // Monday, peak window
      message: { id: 'msg_same', model: 'deepseek-v4.1-flash', usage },
    },
    {
      type: 'assistant',
      timestamp: '2026-11-16T02:00:01.000Z',
      message: { id: 'msg_same', model: 'deepseek-v4.1-flash', usage },
    },
  ]);
  const r = lib.parseTranscript(file);
  assert.equal(r.requests, 1);
  assert.deepEqual(r.totals, {
    input_tokens: 1000,
    output_tokens: 100,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  });
  // 1000 * $0.30 + 100 * $1.20 per Mtok, at peak.
  assert.ok(Math.abs(r.costUsd - 0.00042) < 1e-12);
  assert.equal(r.costCovered, true);
});

test('DeepSeek Flash off-peak is half price and legacy ids are priced', () => {
  const dir = tempDir();
  const file = transcriptFile(dir, [
    {
      type: 'assistant',
      timestamp: '2026-11-14T02:00:00.000Z', // Saturday: always off-peak
      message: {
        id: 'msg_offpeak',
        model: 'deepseek-v4.1-flash-1017',
        usage: {
          input_tokens: 1000,
          output_tokens: 100,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    },
  ]);
  const r = lib.parseTranscript(file);
  assert.ok(Math.abs(r.costUsd - 0.00021) < 1e-12);
  assert.equal(lib.pricingFor('deepseek-flash').name, 'DeepSeek Flash');
  assert.equal(lib.pricingFor('deepseek-v4-flash').name, 'DeepSeek Flash');
});

test('pricing lookup and peak windows', () => {
  assert.equal(lib.pricingFor('deepseek-v4.1-flash').name, 'DeepSeek-V4.1 Flash');
  assert.equal(lib.pricingFor('deepseek-v4-pro').name, 'DeepSeek-V4 Pro');
  assert.equal(lib.pricingFor('claude-sonnet-5-5'), null);
  assert.equal(lib.isPeakTime('2026-11-16T02:00:00Z'), true); // Monday 02:00 UTC
  assert.equal(lib.isPeakTime('2026-11-16T05:00:00Z'), false); // gap
  assert.equal(lib.isPeakTime('2026-11-16T07:00:00Z'), true); // Monday 07:00 UTC
  assert.equal(lib.isPeakTime('2026-11-14T02:00:00Z'), false); // Saturday
});

test('formatStatus prints context and in/out/cache percentages', () => {
  const dir = tempDir();
  const file = transcriptFile(dir, sampleEntries());
  const line = lib.formatStatus(
    {
      session_id: 's1',
      transcript_path: file,
      context_window: { used_percentage: 42, context_window_size: 1000 },
      cost: { total_cost_usd: 0.5 },
    },
    { claudeDir: dir },
  );
  assert.match(line, /ctx 42%/);
  assert.match(line, /in 120 8\.7%/);
  assert.match(line, /out 60 4\.3%/);
  assert.match(line, /cache 1\.2k 86\.6%/);
  assert.match(line, /total 1\.4k/);
  assert.match(line, /sub 235 17\.0%/);
  assert.match(line, /\$0\.50/);
});

test('applyCache keeps the largest total for a session after a partial transcript', () => {
  const dir = tempDir();
  const file = transcriptFile(dir, sampleEntries());
  const full = lib.parseTranscript(file);
  lib.applyCache(dir, 's1', full); // writes the cache
  const partial = lib.parseTranscript(transcriptFile(dir, [sampleEntries()[0]]));
  const merged = lib.applyCache(dir, 's1', partial);
  assert.equal(lib.sumTotals(merged.totals), lib.sumTotals(full.totals));
  assert.equal(merged.requests, 2);
});

test('buildSessionSummary dry-run does not write history', () => {
  const dir = tempDir();
  const file = transcriptFile(dir, sampleEntries());
  const { message, summary } = lib.buildSessionSummary(
    { session_id: 's1', transcript_path: file, cwd: '/tmp/demo', reason: 'test' },
    { claudeDir: dir, dryRun: true },
  );
  assert.match(message, /本会话 token 1\.4k/);
  assert.match(message, /2 请求/);
  assert.match(message, /主代理 83%/);
  assert.match(message, /1m00s/);
  assert.equal(summary.total_tokens, 1385);
  assert.equal(fs.existsSync(path.join(dir, 'usage-history.jsonl')), false);
  assert.equal(fs.existsSync(path.join(dir, '.token-usage-last-hook.json')), false);
});

test('install replaces a legacy-only Python statusline/hook without crashing', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify(
      {
        statusLine: { type: 'command', command: 'python statusline-token.py' },
        hooks: {
          SessionEnd: [
            { hooks: [{ type: 'command', command: 'python session-token-summary.py' }] },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  lib.install({
    claudeDir: dir,
    packageRoot: path.resolve(__dirname, '..'),
    nodePath: '/usr/bin/node',
    dryRun: false,
  });

  const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.match(settings.statusLine.command, /statusline\.js/);
  assert.equal(settings.hooks.SessionEnd.length, 1);
  assert.match(JSON.stringify(settings.hooks.SessionEnd[0]), /session-summary\.js/);
  assert.doesNotMatch(JSON.stringify(settings), /statusline-token\.py|session-token-summary\.py/);
});

test('install/uninstall patches settings and preserves unrelated hooks', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify(
      {
        theme: 'dark',
        hooks: {
          SessionEnd: [{ hooks: [{ type: 'command', command: 'echo keep' }] }],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  lib.install({
    claudeDir: dir,
    packageRoot: path.resolve(__dirname, '..'),
    nodePath: '/usr/bin/node',
    dryRun: false,
  });

  const installed = path.join(dir, 'plugins', 'claude-token-usage');
  assert.equal(fs.existsSync(path.join(installed, 'src', 'statusline.js')), true);
  let settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.match(settings.statusLine.command, /statusline\.js/);
  const hookGroups = settings.hooks.SessionEnd;
  assert.equal(hookGroups.length, 2);
  const ours = hookGroups
    .flatMap((g) => g.hooks)
    .find((h) => JSON.stringify(h).includes('session-summary.js'));
  assert.ok(ours);
  assert.equal(ours.command, '/usr/bin/node');

  lib.uninstall({ claudeDir: dir });
  settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.statusLine, undefined);
  assert.equal(settings.hooks.SessionEnd.length, 1);
  assert.equal(settings.hooks.SessionEnd[0].hooks[0].command, 'echo keep');
  assert.equal(fs.existsSync(installed), false);
});