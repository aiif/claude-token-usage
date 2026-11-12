#!/usr/bin/env node
'use strict';

/**
 * Claude Code SessionEnd hook.
 * Reads the hook JSON from stdin, persists a usage record, and prints
 * {"systemMessage": "..."} so the summary is shown at session end.
 */

const fs = require('fs');
const lib = require('./usage-lib');

let raw = '';
try {
  raw = fs.readFileSync(0, 'utf8');
} catch {
  /* no stdin */
}

let payload = {};
try {
  payload = JSON.parse(raw);
} catch {
  payload = {};
}

const dryRun = process.argv.includes('--dry-run');
let result;
try {
  result = lib.buildSessionSummary(payload, { dryRun });
} catch (err) {
  result = { message: `token 汇总失败: ${err.message}` };
}

if (result.message) {
  process.stdout.write(JSON.stringify({ systemMessage: result.message }) + '\n');
}