# claude-token-usage

Claude Code plugin: a live **token / context statusline** plus a **SessionEnd token breakdown**, with main-vs-subagent accounting. Works on **Windows, WSL2 Ubuntu and macOS**.

```text
ctx 19% | in 1.1M 1.1% | out 790k 0.8% | cache 102.9M 98.2% | total 104.8M | $0.95
```

At session end:

```text
本会话 token 104.8M｜in 1.1M 1.1% / out 790k 0.8% / cache 102.9M 98.2%
｜458 请求｜主代理 100%｜2h00m｜详情 ~/.claude/usage-history.log
```

## What it does

- **Live statusline** (2s refresh): context-window usage plus cumulative input/output/cache-read tokens and their shares.
- **Subagent column** (`sub 1.2M x%`): shows sidechain tokens, so you can see how much `agy-coder` / any subagent actually costs.
- **SessionEnd summary**: printed by Claude Code at session end and appended to `~/.claude/usage-history.jsonl` / `.log`.
- **Compaction-safe**: `~/.claude/usage-cache.json` keeps the largest total observed for a session, so a compacted or partially rewritten transcript never makes the numbers go backwards.
- **Local only**: reads transcripts under `~/.claude/projects` and writes under `~/.claude`; no network calls.

## Requirements

- Claude Code 2.1+ (statusline + hooks).
- Node.js **18 or newer** (the installer and both runtime scripts are dependency-free Node).

## Install (one command)

```bash
npx -y @aiif/claude-token-usage@latest install
```

Or install globally:

```bash
npm install -g @aiif/claude-token-usage
claude-token-usage install
```

The installer:

1. copies the plugin to `~/.claude/plugins/claude-token-usage/`;
2. sets `statusLine` in `~/.claude/settings.json`;
3. adds a `SessionEnd` hook that writes the summary;
4. backs up `settings.json` to `settings.json.bak-YYYYMMDD-HHmmss` first.

Restart Claude Code or start a new session after installing so the statusline loads.

### Where to run it

Run the installer in the **same environment where Claude Code runs**:

- Claude Code on Windows → run it in PowerShell / Git Bash on Windows.
- Claude Code in WSL2 → run it inside WSL (`npx ...` there); it configures that WSL user's `~/.claude`.
- Claude Code on macOS → run it in Terminal.

Installing in Windows while Claude Code runs in WSL configures the wrong `~/.claude`.

## Commands

```bash
claude-token-usage status                 # current cache + most recent session
claude-token-usage report --last 5       # last 5 sessions
claude-token-usage report --json         # machine-readable
claude-token-usage doctor                # check Node/settings/hook/scripts
claude-token-usage install               # install or repair
claude-token-usage uninstall             # remove settings entries + plugin dir
```

History is kept after uninstall:

```bash
tail -20 ~/.claude/usage-history.log
tail -1  ~/.claude/usage-history.jsonl
```

## Plugin marketplace (optional)

The repo is also a Claude Code plugin marketplace. If you prefer plugin management:

```text
claude plugin marketplace add aiif/claude-token-usage
claude plugin install token-usage@aiif
```

This provides the SessionEnd hook and `/token-usage` command. Claude Code plugins cannot declare `statusLine`, so run the installer once for the live line:

```bash
npx -y @aiif/claude-token-usage@latest install-statusline
```

Do **not** use both the npm `install` and the plugin marketplace install unless you want two hooks; the built-in dedup suppresses a duplicate message, but the cleaner setup is one or the other.

## How the numbers work

- Totals are **cumulative billed tokens across every API request in the session**, not the size of the current context. A long session can show hundreds of millions of tokens even at 20% context.
- `cache` is cache-read input; it usually dominates the total and is much cheaper than fresh input/output.
- `ctx` is the context-window percentage reported by Claude Code.
- `sub` is sidechain usage (subagents). A subagent's tokens are still billed; the advantage is not occupying the main context. Use `sub` to judge whether delegation paid off.
- The cost shown (`$...`) is computed by this plugin from the transcript at the provider's official list price when the model is known (DeepSeek today), and falls back to Claude Code's own estimate for models without a price row.
- Claude Code writes one transcript entry per streamed content block (thinking, text, tool_use), and each entry repeats the same `message.usage`. The parser groups entries by message id, so one API response is counted — and billed — once.

### Pricing

Built-in USD list prices (per 1M tokens), from
<https://api-docs.deepseek.com/quick_start/pricing>:

| Model | Input cache hit | Input cache miss | Output |
|---|---:|---:|---:|
| DeepSeek-V4.1 Flash (`deepseek-v4.1-flash`, `deepseek-flash`) | $0.003 / $0.006 | $0.150 / $0.300 | $0.600 / $1.200 |
| DeepSeek-V4 Pro (`deepseek-v4-pro`) | $0.022 / $0.044 | $0.660 / $1.320 | $1.980 / $3.960 |

Peak is Monday–Friday 01:00–04:00 and 06:00–10:00 UTC (09:00–12:00 and 14:00–18:00 Beijing), excluding Chinese public holidays; all other times are off-peak at half price. Holidays are not modelled — the holiday calendar is absent, so those requests are priced at peak (a slight over-estimate). DeepSeek has no separate cache-write fee, so cache writes are priced at the cache-miss input rate.

## Uninstall

```bash
npx -y @aiif/claude-token-usage@latest uninstall
```

This removes the `statusLine` and `SessionEnd` hook only if they point at this plugin, removes `~/.claude/plugins/claude-token-usage/`, and leaves history/cache alone.

## Development

```bash
npm test                 # Node built-in test runner
npm pack --dry-run       # inspect npm package contents
claude plugin validate . # validate plugin + marketplace manifests
```

CI runs on Ubuntu, Windows and macOS with Node 18/20/22.

## License

MIT © aiif