'use strict';

/**
 * Shared token-usage logic for the Claude Code plugin.
 *
 * Everything here is dependency-free and uses Node's fs/path/os only, so it
 * works on Windows, WSL2 Ubuntu and macOS.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGIN_NAME = 'claude-token-usage';
const PACKAGE_NAME = '@aiif/claude-token-usage';
const CATEGORIES = [
  'input_tokens',
  'output_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
];

function getClaudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function getPaths(claudeDir) {
  const dir = claudeDir || getClaudeDir();
  return {
    claudeDir: dir,
    settings: path.join(dir, 'settings.json'),
    statuslineLast: path.join(dir, 'statusline-last.json'),
    usageCache: path.join(dir, 'usage-cache.json'),
    historyJsonl: path.join(dir, 'usage-history.jsonl'),
    historyLog: path.join(dir, 'usage-history.log'),
    lastSession: path.join(dir, 'last-session-usage.json'),
    lastHook: path.join(dir, '.token-usage-last-hook.json'),
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function sumTotals(totals) {
  return CATEGORIES.reduce((n, k) => n + (Number(totals[k]) || 0), 0);
}

function pct(value, total) {
  return total ? (Number(value) * 100) / total : 0;
}

function fmt(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) {
    const k = n / 1e3;
    return `${k >= 10 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(n);
}

function fmtDuration(seconds) {
  seconds = Math.round(Number(seconds) || 0);
  if (seconds <= 0) return '--';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function parseTranscript(transcriptPath) {
  const result = {
    totals: Object.fromEntries(CATEGORIES.map((k) => [k, 0])),
    requests: 0,
    sideRequests: 0,
    sideTokens: 0,
    lastContext: 0,
    models: [],
    firstTs: null,
    lastTs: null,
  };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return result;

  let text;
  try {
    text = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    return result;
  }

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = entry.message || {};
    const usage = msg.usage || entry.usage;
    if (!usage) continue;

    result.requests += 1;
    let entryTotal = 0;
    for (const k of CATEGORIES) {
      const v = Number(usage[k]) || 0;
      result.totals[k] += v;
      entryTotal += v;
    }
    if (entry.isSidechain) {
      result.sideRequests += 1;
      result.sideTokens += entryTotal;
    }
    const context =
      (Number(usage.input_tokens) || 0) +
      (Number(usage.cache_read_input_tokens) || 0) +
      (Number(usage.cache_creation_input_tokens) || 0);
    if (context) result.lastContext = context;
    if (msg.model && !result.models.includes(msg.model)) result.models.push(msg.model);
    if (entry.timestamp) {
      if (!result.firstTs || entry.timestamp < result.firstTs) result.firstTs = entry.timestamp;
      if (!result.lastTs || entry.timestamp > result.lastTs) result.lastTs = entry.timestamp;
    }
  }
  return result;
}

function loadCache(claudeDir) {
  return readJson(getPaths(claudeDir).usageCache, {}) || {};
}

function saveCache(claudeDir, sessionId, parsed) {
  try {
    const record = {
      session_id: sessionId || '',
      total: sumTotals(parsed.totals),
      totals: parsed.totals,
      requests: parsed.requests,
      side_requests: parsed.sideRequests,
      side_tokens: parsed.sideTokens,
      last_context: parsed.lastContext,
      models: parsed.models,
      first_ts: parsed.firstTs,
      last_ts: parsed.lastTs,
    };
    writeJson(getPaths(claudeDir).usageCache, record);
  } catch {
    /* cache is best-effort */
  }
}

/**
 * Token usage must be monotonic for a session. The transcript can be rewritten
 * by compaction, so keep the largest value ever observed for this session.
 */
function applyCache(claudeDir, sessionId, parsed, options = {}) {
  const cache = loadCache(claudeDir);
  const parsedTotal = sumTotals(parsed.totals);
  if (cache.session_id === sessionId && Number(cache.total || 0) > parsedTotal) {
    return {
      totals: cache.totals || parsed.totals,
      requests: Number(cache.requests || parsed.requests),
      sideRequests: Number(cache.side_requests || parsed.sideRequests),
      sideTokens: Number(cache.side_tokens || parsed.sideTokens),
      lastContext: Number(cache.last_context || parsed.lastContext),
      models: Array.isArray(cache.models) ? cache.models : parsed.models,
      firstTs: cache.first_ts || parsed.firstTs,
      lastTs: cache.last_ts || parsed.lastTs,
    };
  }
  if (parsedTotal > 0 && options.save !== false) saveCache(claudeDir, sessionId, parsed);
  return parsed;
}

function formatStatus(statusJson, options = {}) {
  const claudeDir = options.claudeDir || getClaudeDir();
  const parsed = parseTranscript(statusJson.transcript_path || '');
  const usage = applyCache(claudeDir, statusJson.session_id || '', parsed);
  const contextWindow = statusJson.context_window || {};
  let used = contextWindow.used_percentage;
  if (used === undefined || used === null) {
    const size = Number(contextWindow.context_window_size) || 0;
    used = size && usage.lastContext ? Math.round((usage.lastContext * 100) / size) : null;
  }

  const total = sumTotals(usage.totals);
  const parts = [used === null ? 'ctx --' : `ctx ${used}%`];
  if (!total) {
    parts.push('tokens --');
  } else {
    parts.push(`in ${fmt(usage.totals.input_tokens)} ${pct(usage.totals.input_tokens, total).toFixed(1)}%`);
    parts.push(`out ${fmt(usage.totals.output_tokens)} ${pct(usage.totals.output_tokens, total).toFixed(1)}%`);
    parts.push(`cache ${fmt(usage.totals.cache_read_input_tokens)} ${pct(usage.totals.cache_read_input_tokens, total).toFixed(1)}%`);
    parts.push(`total ${fmt(total)}`);
  }
  if (usage.sideTokens) {
    parts.push(`sub ${fmt(usage.sideTokens)} ${pct(usage.sideTokens, total).toFixed(1)}%`);
  }
  const cost = Number((statusJson.cost || {}).total_cost_usd) || 0;
  if (cost > 0) parts.push(`$${cost.toFixed(2)}`);
  return parts.join(' | ');
}

function readLastHistory(claudeDir) {
  try {
    const file = getPaths(claudeDir).historyJsonl;
    if (!fs.existsSync(file)) return {};
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    if (!lines.length) return {};
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return {};
  }
}

function writeHistory(claudeDir, summary, message) {
  const paths = getPaths(claudeDir);
  ensureDir(claudeDir);
  fs.appendFileSync(paths.historyJsonl, JSON.stringify(summary) + '\n', 'utf8');
  const t = summary.totals;
  const p = summary.percentages;
  fs.appendFileSync(
    paths.historyLog,
    `[${summary.end_time}] session=${summary.session_id} cwd=${summary.cwd}\n` +
      `  total=${fmt(summary.total_tokens)} (${summary.total_tokens})` +
      ` | input=${fmt(t.input_tokens)} (${p.input_tokens.toFixed(2)}%)` +
      ` | output=${fmt(t.output_tokens)} (${p.output_tokens.toFixed(2)}%)` +
      ` | cache_read=${fmt(t.cache_read_input_tokens)} (${p.cache_read_input_tokens.toFixed(2)}%)` +
      ` | cache_create=${fmt(t.cache_creation_input_tokens)}\n` +
      `  requests=${summary.requests} | main=${fmt(summary.main_tokens)}` +
      ` | sidechain_requests=${summary.side_requests} | side_tokens=${fmt(summary.side_tokens)}` +
      ` | last_context=${fmt(summary.last_context)} | duration=${fmtDuration(summary.duration_seconds)}` +
      ` | models=${summary.models.join(',') || '-'} | reason=${summary.reason}\n` +
      `  summary=${message}\n`,
    'utf8',
  );
  writeJson(paths.lastSession, summary);
}

function buildSessionSummary(payload, options = {}) {
  const claudeDir = options.claudeDir || getClaudeDir();
  const dryRun = Boolean(options.dryRun);
  const sessionId = payload.session_id || '';
  const parsed = parseTranscript(payload.transcript_path || '');
  const usage = applyCache(claudeDir, sessionId, parsed, { save: !dryRun });
  const total = sumTotals(usage.totals);
  if (!total) {
    return {
      summary: null,
      message: '本会话没有可用的 token 统计（transcript 为空或未找到）。',
    };
  }

  const first = usage.firstTs ? Date.parse(usage.firstTs) : 0;
  const last = usage.lastTs ? Date.parse(usage.lastTs) : 0;
  const duration = first && last ? Math.max(0, Math.round((last - first) / 1000)) : 0;
  const percentages = Object.fromEntries(
    CATEGORIES.map((k) => [k, Number(pct(usage.totals[k], total).toFixed(2))]),
  );
  const mainTokens = Math.max(0, total - usage.sideTokens);
  const summary = {
    session_id: sessionId,
    end_time: new Date().toISOString(),
    cwd: payload.cwd || '',
    reason: payload.reason || payload.hook_event_name || 'session_end',
    total_tokens: total,
    totals: usage.totals,
    percentages,
    requests: usage.requests,
    main_tokens: mainTokens,
    side_requests: usage.sideRequests,
    side_tokens: usage.sideTokens,
    last_context: usage.lastContext,
    duration_seconds: duration,
    models: usage.models,
    transcript_path: payload.transcript_path || '',
  };

  const message =
    `本会话 token ${fmt(total)}` +
    `｜in ${fmt(usage.totals.input_tokens)} ${percentages.input_tokens.toFixed(1)}%` +
    ` / out ${fmt(usage.totals.output_tokens)} ${percentages.output_tokens.toFixed(1)}%` +
    ` / cache ${fmt(usage.totals.cache_read_input_tokens)} ${percentages.cache_read_input_tokens.toFixed(1)}%` +
    `｜${usage.requests} 请求` +
    `｜主代理 ${((mainTokens * 100) / total).toFixed(0)}%` +
    (usage.sideTokens ? `（sub ${fmt(usage.sideTokens)}）` : '') +
    (duration ? `｜${fmtDuration(duration)}` : '') +
    '｜详情 ~/.claude/usage-history.log';

  if (dryRun) return { summary, message };

  try {
    const paths = getPaths(claudeDir);
    const previous = readLastHistory(claudeDir);
    const duplicate =
      previous.session_id === sessionId &&
      previous.total_tokens === total &&
      previous.requests === usage.requests;

    // If both the plugin hook and the npm-installed hook fire for one session,
    // only the first one should print a system message.
    const now = Date.now();
    const lastHook = readJson(paths.lastHook, {}) || {};
    const duplicateHook =
      lastHook.session_id === sessionId &&
      Number(lastHook.total) === total &&
      now - Number(lastHook.at || 0) < 5000;
    writeJson(paths.lastHook, { session_id: sessionId, total, at: now });

    if (!duplicate) writeHistory(claudeDir, summary, message);
    if (duplicateHook) return { summary, message: null };
  } catch {
    /* history is best-effort; never break session exit */
  }
  return { summary, message };
}

/* ------------------------------------------------------------------ settings */

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function loadSettings(claudeDir) {
  const file = getPaths(claudeDir).settings;
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`无法解析 ${file}：${err.message}。请先修复它，安装器不会覆盖损坏的 settings.json。`);
  }
}

function saveSettings(claudeDir, settings) {
  const file = getPaths(claudeDir).settings;
  let target = file;
  try {
    if (fs.existsSync(file)) target = fs.realpathSync(file);
  } catch {
    /* use the original path */
  }
  ensureDir(path.dirname(target));
  if (fs.existsSync(target)) {
    fs.copyFileSync(target, `${target}.bak-${timestamp()}`);
  }
  fs.writeFileSync(target, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return target;
}

function shellQuotePosix(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function shellQuoteWin(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function quoteForStatusline(value) {
  return process.platform === 'win32' ? shellQuoteWin(value) : shellQuotePosix(value);
}

function statuslineCommand(nodePath, scriptPath) {
  return `${quoteForStatusline(nodePath)} ${quoteForStatusline(scriptPath)}`;
}

const LEGACY_MARKERS = [
  'claude-token-usage',
  'statusline-token.py',
  'session-token-summary.py',
  'statusline.js',
  'session-summary.js',
];

function isOurs(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || {});
  return LEGACY_MARKERS.some((marker) => text.includes(marker));
}

function isOursStatusline(settings) {
  return Boolean(settings && settings.statusLine && isOurs(settings.statusLine.command));
}

function buildSessionEndHook(nodePath, scriptPath) {
  return {
    type: 'command',
    command: nodePath,
    args: [scriptPath],
    timeout: 30,
    statusMessage: '正在汇总本会话 token...',
  };
}

function removeOurHooks(settings) {
  const hooks = settings.hooks;
  if (!hooks || !Array.isArray(hooks.SessionEnd)) return;
  const keptGroups = [];
  for (const group of hooks.SessionEnd) {
    if (!group || !Array.isArray(group.hooks)) continue;
    const keptHooks = group.hooks.filter((hook) => !isOurs(hook));
    if (keptHooks.length) keptGroups.push({ ...group, hooks: keptHooks });
  }
  if (keptGroups.length) hooks.SessionEnd = keptGroups;
  else delete hooks.SessionEnd;
  if (!Object.keys(hooks).length) delete settings.hooks;
}

function patchSettings(settings, { installDir, pluginRoot, nodePath, withHook }) {
  const root = pluginRoot || installDir;
  const statusScript = path.join(root, 'src', 'statusline.js');
  const hookScript = path.join(installDir, 'src', 'session-summary.js');

  settings.statusLine = {
    type: 'command',
    command: statuslineCommand(nodePath, statusScript),
    padding: 0,
    refreshInterval: 2,
  };

  if (withHook) {
    if (!settings.hooks || typeof settings.hooks !== 'object') settings.hooks = {};
    removeOurHooks(settings);
    // removeOurHooks deletes settings.hooks when nothing else remains.
    if (!settings.hooks || typeof settings.hooks !== 'object') settings.hooks = {};
    if (!Array.isArray(settings.hooks.SessionEnd)) settings.hooks.SessionEnd = [];
    settings.hooks.SessionEnd.push({ hooks: [buildSessionEndHook(nodePath, hookScript)] });
  } else {
    removeOurHooks(settings);
  }
  return settings;
}

function copyPlugin(packageRoot, installDir) {
  ensureDir(installDir);
  const items = ['src', 'hooks', 'commands', 'README.md', 'LICENSE', 'package.json'];
  for (const item of items) {
    const src = path.join(packageRoot, item);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(installDir, item);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true });
  }
  // The installed plugin only needs plugin.json + icon; marketplace.json is
  // for the repo-level marketplace, not for a plugin directory.
  const pluginDir = path.join(installDir, '.claude-plugin');
  fs.rmSync(pluginDir, { recursive: true, force: true });
  ensureDir(pluginDir);
  for (const file of ['plugin.json', 'icon.png']) {
    const src = path.join(packageRoot, '.claude-plugin', file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(pluginDir, file));
  }
}

function install(options = {}) {
  const claudeDir = options.claudeDir || getClaudeDir();
  const packageRoot = options.packageRoot || path.resolve(__dirname, '..');
  const nodePath = options.nodePath || process.execPath;
  const installDir = path.join(claudeDir, 'plugins', PLUGIN_NAME);
  const dryRun = Boolean(options.dryRun);

  if (!dryRun) copyPlugin(packageRoot, installDir);
  const settings = loadSettings(claudeDir);
  patchSettings(settings, { installDir, pluginRoot: installDir, nodePath, withHook: true });
  let settingsPath = getPaths(claudeDir).settings;
  if (!dryRun) settingsPath = saveSettings(claudeDir, settings);

  return { claudeDir, installDir, settingsPath, dryRun };
}

function installStatusline(options = {}) {
  const claudeDir = options.claudeDir || getClaudeDir();
  const nodePath = options.nodePath || process.execPath;
  const pluginRoot = options.pluginRoot || path.join(claudeDir, 'plugins', PLUGIN_NAME);
  const dryRun = Boolean(options.dryRun);
  const settings = loadSettings(claudeDir);
  patchSettings(settings, { installDir: pluginRoot, pluginRoot, nodePath, withHook: false });
  let settingsPath = getPaths(claudeDir).settings;
  if (!dryRun) settingsPath = saveSettings(claudeDir, settings);
  return { claudeDir, pluginRoot, settingsPath, dryRun };
}

function uninstall(options = {}) {
  const claudeDir = options.claudeDir || getClaudeDir();
  const installDir = path.join(claudeDir, 'plugins', PLUGIN_NAME);
  const dryRun = Boolean(options.dryRun);
  let settingsPath = getPaths(claudeDir).settings;
  if (fs.existsSync(settingsPath)) {
    const settings = loadSettings(claudeDir);
    if (isOursStatusline(settings)) delete settings.statusLine;
    removeOurHooks(settings);
    if (!dryRun) settingsPath = saveSettings(claudeDir, settings);
  }
  if (!dryRun) fs.rmSync(installDir, { recursive: true, force: true });
  return { claudeDir, installDir, settingsPath, dryRun };
}

function readHistory(claudeDir, limit = 10) {
  try {
    const file = getPaths(claudeDir).historyJsonl;
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function status(claudeDir) {
  const paths = getPaths(claudeDir);
  const last = readJson(paths.lastSession, null);
  const cache = readJson(paths.usageCache, null);
  return { last, cache, paths };
}

module.exports = {
  PACKAGE_NAME,
  PLUGIN_NAME,
  CATEGORIES,
  getClaudeDir,
  getPaths,
  ensureDir,
  readJson,
  writeJson,
  sumTotals,
  pct,
  fmt,
  fmtDuration,
  parseTranscript,
  loadCache,
  applyCache,
  formatStatus,
  buildSessionSummary,
  loadSettings,
  saveSettings,
  install,
  installStatusline,
  uninstall,
  readHistory,
  status,
  isOurs,
  isOursStatusline,
  patchSettings,
  buildSessionEndHook,
  statuslineCommand,
};