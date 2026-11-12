---
description: Show recent token usage, main-vs-subagent cost, and statusline health
allowed-tools: Bash
---

Run the plugin's local CLI with the Bash tool and summarize the result for the user.

1. Prefer the local script:
   - `node "${CLAUDE_PLUGIN_ROOT}/src/cli.js" status`
   - `node "${CLAUDE_PLUGIN_ROOT}/src/cli.js" report --last 5`
2. If that path is unavailable, fall back to the published package:
   - `npx -y @aiif/claude-token-usage@latest status`
   - `npx -y @aiif/claude-token-usage@latest report --last 5`
3. Report concisely:
   - most recent session's total tokens and in/out/cache percentages
   - request count, main vs sidechain/subagent tokens
   - the last 5 sessions
4. If the statusline is not configured, tell the user to run:
   - `npx -y @aiif/claude-token-usage@latest install` (normal install)
   - `npx -y @aiif/claude-token-usage@latest install-statusline` (if installed via the plugin marketplace)

Do not edit `~/.claude/settings.json` by hand in this command; the CLI handles it and creates a backup.