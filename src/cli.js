#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const lib = require('./usage-lib');

const VERSION = require('../package.json').version;

function help() {
  console.log(`@aiif/claude-token-usage v${VERSION}

用法:
  claude-token-usage install              安装插件到 ~/.claude/plugins 并写入 statusLine + SessionEnd hook
  claude-token-usage uninstall            移除 statusLine + SessionEnd hook 和插件目录
  claude-token-usage install-statusline   只写入 statusLine（用于插件市场安装后的补全）
  claude-token-usage status               查看当前/最近一次会话的 token 汇总
  claude-token-usage report [--last N]    查看最近 N 次会话（默认 10）
  claude-token-usage doctor               检查安装、Node、settings 和脚本状态

选项:
  --dry-run           只打印将做什么，不写文件
  --json              机器可读输出（status/report）
  --last N            report 显示最近 N 条
  --claude-dir PATH   覆盖 ~/.claude（也支持 CLAUDE_CONFIG_DIR 环境变量）
  --plugin-root PATH  install-statusline 使用的插件根目录
  -h, --help          显示帮助`);
}

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const opts = {
    dryRun: false,
    json: false,
    last: 10,
    claudeDir: lib.getClaudeDir(),
    pluginRoot: null,
    packageRoot: path.resolve(__dirname, '..'),
    nodePath: process.execPath,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--last') opts.last = Number(argv[++i] || 10);
    else if (arg === '--claude-dir') opts.claudeDir = argv[++i] || opts.claudeDir;
    else if (arg === '--plugin-root') opts.pluginRoot = argv[++i] || null;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else {
      console.error(`未知参数: ${arg}`);
      process.exitCode = 2;
    }
  }
  return { cmd, opts };
}

function printInstall(result, verb) {
  const prefix = result.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}${verb}: ${result.installDir || result.pluginRoot}`);
  console.log(`${prefix}settings: ${result.settingsPath}`);
  console.log(`${prefix}statusLine + SessionEnd hook 已配置。`);
  console.log('下一步：重启 Claude Code 或开始新会话，statusLine 才会加载。');
}

function cmdInstall(opts) {
  const result = lib.install(opts);
  printInstall(result, '已安装插件');
}

function cmdInstallStatusline(opts) {
  let pluginRoot = opts.pluginRoot;
  if (!pluginRoot) {
    const installed = path.join(opts.claudeDir, 'plugins', lib.PLUGIN_NAME);
    pluginRoot = fs.existsSync(installed) ? installed : opts.packageRoot;
  }
  const result = lib.installStatusline({ ...opts, pluginRoot });
  const prefix = result.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}statusLine -> ${path.join(pluginRoot, 'src', 'statusline.js')}`);
  console.log(`${prefix}settings: ${result.settingsPath}`);
}

function cmdUninstall(opts) {
  const result = lib.uninstall(opts);
  const prefix = result.dryRun ? '[dry-run] ' : '';
  console.log(`${prefix}已移除插件目录: ${result.installDir}`);
  console.log(`${prefix}已从 settings 移除 statusLine / SessionEnd hook: ${result.settingsPath}`);
  console.log('历史记录 (~/.claude/usage-history.*) 保留；需要的话可手动删除。');
}

function cmdStatus(opts) {
  const s = lib.status(opts.claudeDir);
  if (opts.json) {
    console.log(JSON.stringify(s, null, 2));
    return;
  }
  if (s.last) {
    const t = s.last.totals || {};
    console.log(
      `最近一次: ${s.last.end_time} | total ${lib.fmt(s.last.total_tokens)}` +
        ` | in ${lib.fmt(t.input_tokens)} / out ${lib.fmt(t.output_tokens)} / cache ${lib.fmt(t.cache_read_input_tokens)}` +
        ` | ${s.last.requests} 请求 | side ${lib.fmt(s.last.side_tokens)}` +
        (s.last.cost_covered ? ` | ≈${lib.fmtCost(s.last.cost_usd)}` : '') +
        ` | ${lib.fmtDuration(s.last.duration_seconds)}`,
    );
  } else {
    console.log('最近一次: 暂无记录（会话结束后会生成）');
  }
  if (s.cache) {
    console.log(
      `当前缓存: session ${s.cache.session_id || '-'} | total ${lib.fmt(s.cache.total)}` +
        ` | requests ${s.cache.requests} | side ${lib.fmt(s.cache.side_tokens)}`,
    );
  }
}

function cmdReport(opts) {
  const rows = lib.readHistory(opts.claudeDir, opts.last);
  if (opts.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) {
    console.log('暂无历史记录（~/.claude/usage-history.jsonl）。');
    return;
  }
  for (const r of rows) {
    const t = r.totals || {};
    console.log(
      `[${r.end_time}] total ${lib.fmt(r.total_tokens)}` +
        ` | in ${lib.fmt(t.input_tokens)} / out ${lib.fmt(t.output_tokens)} / cache ${lib.fmt(t.cache_read_input_tokens)}` +
        ` | ${r.requests} 请求 | side ${lib.fmt(r.side_tokens)}` +
        (r.cost_covered ? ` | ≈${lib.fmtCost(r.cost_usd)}` : '') +
        ` | ${lib.fmtDuration(r.duration_seconds)}`,
    );
  }
}

function cmdDoctor(opts) {
  const paths = lib.getPaths(opts.claudeDir);
  const installed = path.join(opts.claudeDir, 'plugins', lib.PLUGIN_NAME);
  const statusScript = path.join(installed, 'src', 'statusline.js');
  const settings = lib.readJson(paths.settings, null);
  const statusLine = settings && settings.statusLine ? settings.statusLine.command : null;
  const hook = Boolean(
    settings &&
      settings.hooks &&
      Array.isArray(settings.hooks.SessionEnd) &&
      settings.hooks.SessionEnd.some((g) => (g.hooks || []).some((h) => lib.isOurs(h))),
  );
  const rows = [
    `node: ${process.version} (${process.execPath})`,
    `claude dir: ${opts.claudeDir}`,
    `settings: ${fs.existsSync(paths.settings) ? '存在' : '不存在'} (${paths.settings})`,
    `statusLine: ${statusLine || '未配置'}`,
    `SessionEnd hook: ${hook ? '已配置' : '未配置'}`,
    `install dir: ${fs.existsSync(installed) ? '存在' : '不存在'} (${installed})`,
    `statusline script: ${fs.existsSync(statusScript) ? '存在' : '不存在'} (${statusScript})`,
    `cache: ${fs.existsSync(paths.usageCache) ? '存在' : '不存在'}`,
    `history: ${fs.existsSync(paths.historyJsonl) ? '存在' : '不存在'}`,
  ];
  console.log(rows.join('\n'));
  if (!statusLine || !hook || !fs.existsSync(statusScript)) {
    process.exitCode = 1;
  }
}

function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    help();
    return;
  }
  switch (cmd) {
    case 'install':
      cmdInstall(opts);
      break;
    case 'uninstall':
      cmdUninstall(opts);
      break;
    case 'install-statusline':
      cmdInstallStatusline(opts);
      break;
    case 'status':
      cmdStatus(opts);
      break;
    case 'report':
      cmdReport(opts);
      break;
    case 'doctor':
      cmdDoctor(opts);
      break;
    default:
      console.error(`未知命令: ${cmd}\n`);
      help();
      process.exitCode = 2;
  }
}

module.exports = { main, parseArgs };

if (require.main === module) main();