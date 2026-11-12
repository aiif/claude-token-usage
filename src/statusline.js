#!/usr/bin/env node
'use strict';

/**
 * Claude Code statusLine command.
 * Reads the statusline JSON from stdin and prints one compact line.
 */

const fs = require('fs');
const lib = require('./usage-lib');

let raw = '';
try {
  raw = fs.readFileSync(0, 'utf8');
} catch {
  /* no stdin */
}

let data = {};
try {
  data = JSON.parse(raw);
} catch {
  data = {};
}

try {
  lib.writeJson(lib.getPaths().statuslineLast, data);
} catch {
  /* debug dump is optional */
}

try {
  process.stdout.write(lib.formatStatus(data) + '\n');
} catch {
  process.stdout.write('ctx -- | tokens --\n');
}