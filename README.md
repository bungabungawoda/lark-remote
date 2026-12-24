# lark-remote

English | [简体中文](README.zh.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/lark-remote.svg)](https://www.npmjs.com/package/lark-remote)
[![CI](https://github.com/bungabungawoda/lark-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/bungabungawoda/lark-remote/actions/workflows/ci.yml)

lark-remote is a single-user bridge between Feishu (Lark) private chat and local coding agents. Send a message from Feishu, and Claude Code, Codex, opencode, pi, Kimi, DSH, CodeBuddy, or Qoder reads/writes files and runs commands in a local directory you choose, with each run streamed into one live CardKit 2.0 card. Code execution and credentials stay on your machine.

The bridge is designed for single-user, peer-to-peer private chat and never modifies an agent's system prompt.

## At a glance

| | |
| --- | --- |
| **Best for** | Individual developers who want to control a local coding agent from Feishu private chat |
| **Supported agents** | Claude Code, Codex, opencode, pi, Kimi, DSH, CodeBuddy, Qoder |
| **Platforms** | macOS, Linux, Windows 10+ (native Windows verified on real hardware) |
| **Runtime** | Node.js 20+; one `lark-remote` instance per config directory |
| **Interface** | Feishu private chat; one live CardKit 2.0 card per run |
| **Where code runs** | Locally, through the configured agent CLI or a local DSH Web Host |
| **Data boundary** | Feishu credentials stay in local `config.yaml`; agent output, command results, cards, and workspace metadata (paths, branch/worktree names) are sent to Feishu |
| **License** | MIT |

## When to use it

- You are an individual developer and want to control Claude Code, Codex, or another supported agent from Feishu on your phone.
- Your development machine stays on and the agent CLI is already installed and signed in.
- You want live progress, approvals, file browsing, and session control in one chat card.

**When not to use it:**

- You need multi-user collaboration, team RBAC, audit logs, or group-chat bots.
- You need a hosted service with no local development machine.
- You plan to run unattended commands against production or shared repositories.

![Streaming card demo](docs/images/demo.gif)

> Demo from an earlier version; the bot UI is currently Chinese-only, and the agent list now also includes DSH / CodeBuddy / Qoder.

> **New here? Start with [docs/en/getting-started.md](docs/en/getting-started.md).**

## Prerequisites

- OS: macOS / Linux / Windows 10+ (native Windows support is verified on real hardware, with behavior matching macOS/Linux)
- Node.js 20+ ([Bun](https://bun.sh/) for development)
- A Feishu custom app (either way): scan-to-create (a QR code pops up in the terminal on first launch; scan it with the Feishu app to create the app and write credentials automatically); or create one manually in the Open Platform — enable bot capability, subscribe to `im.message.receive_v1` and `card.action.trigger` via **long connection** (WebSocket, no public address needed), with at least the `im:message` scope.
- Claude Code CLI installed locally and logged in once in a terminal (`claude` → browser OAuth). Same idea for other agents (codex / opencode / pi / kimi / codebuddy / qoder): install the corresponding CLI first. DSH connects to a local DSH Web Host via HTTP+WebSocket (no local subprocess), default address `http://127.0.0.1:3080`. lark-remote reads `$DSH_HOME/.credentials.yaml` (default `~/.dsh/.credentials.yaml`) and mints short-lived cookies automatically, so a `dsh web` restart needs no manual token update; `agents.dsh.token` is only a fallback when that file is unavailable.

## Installation

Option 1: npm / npx (no clone needed):

```bash
npx lark-remote          # run directly
# or install globally
npm install -g lark-remote
lark-remote
```

Option 2: from source:

```bash
git clone https://github.com/bungabungawoda/lark-remote.git
cd lark-remote
bun install
bun run build
bun install -g "$(pwd)"  # install globally as lark-remote command (bun parses `.` as an empty package name; use an absolute path)
```

## Configuration

On first launch, if no Feishu credentials are found: an interactive terminal enters the scan-to-create wizard (a QR code is printed; scan it with the Feishu app to create the app, write credentials, and continue startup); non-interactive environments generate a template at `~/.lark-remote/config.yaml` and exit — fill in your credentials and restart. See [`docs/en/usage.md`](docs/en/usage.md) for all fields. Key options:

```yaml
feishu:
  appId: cli_xxx
  appSecret: xxx

# default agent: claude | codex | opencode | pi | kimi | dsh | codebuddy | qoder (default: claude)
defaultAgent: claude

claude:
  model: claude-opus-4-8
  effort: medium            # low | medium | high | xhigh | max
  permissionMode: auto  # Claude official --permission-mode: default | acceptEdits | auto | bypassPermissions | manual | dontAsk | plan (switchable via /config card; auto is the default: low-risk actions run, high-risk actions ask)
  stopGraceMs: 5000

logging:
  level: info               # debug | info | warn | error

idle:
  watchdogMinutes: 15       # 0 disables the idle timeout auto-stop
```

Override the config directory with `-c` / `--config-dir <path>`; a bare `-c` lets you pick an existing local config dir interactively (each row shows its Feishu app name). Override the Claude settings path with `--settings <path>` or the `CLAUDE_SETTINGS_PATH` environment variable.

## Running

```bash
lark-remote                                     # after global install / via npx
bun run dev                                     # development (run TS directly with bun)
bun run build && node dist/index.js             # run the compiled output

# CLI flags
lark-remote -c                                  # pick an existing config dir (shows Feishu app names)
lark-remote --config-dir ~/.lark-remote-test    # custom config dir (multiple instances on one machine)
lark-remote --settings ~/.claude/settings.json  # specify Claude settings file
```

lark-remote prints nothing to the terminal after startup; logs go to `~/.lark-remote/logs/YYYY-MM-DD/lark-remote-<pid>.log` (rotated daily, one subdirectory per day). Only one `lark-remote` instance is allowed per `configDir` — a duplicate start fails with the existing pid. After connecting to Feishu, a startup notification (with start time and pid) is sent to the most recent private chat.

Each agent run creates one CardKit 2.0 card that updates in place with thinking, body text, and tool summaries in real time.
Timestamps are read from the JSONL and shown in local time as `YYYY-MM-DD HH:mm` for thinking, body, tool call/result, and session history events.
The card clearly shows completion, error, interruption, or idle timeout at the end; the in-card "⏹ Stop" button is equivalent to `/stop`.
Cards use a lossy rolling summary — very long histories are not kept in full.
Your original message also gets an emoji reaction: `Typing` while the run is in progress, then the terminal-state emoji at the end — `Done` (finished), `ERROR` (failed), `Alarm` (idle timeout), or `SHHH` (you stopped it with `/stop`). `!` bash commands always end with `Done`.

## Commands

| Command | Alias | Behavior |
|---------|-------|----------|
| `/help` | `/h` | Command list |
| `/cd <path>` | - | Switch agent working directory (`~`, absolute/relative; clears the session) |
| `/ls [dir\|file]` | - | Directory/file card; click a directory to browse, click a file ≤30MB to send it to Feishu; paginates beyond 30 entries with a page-number jump input, and current-level entries can be filtered by keyword. Passing a file path lists that file itself |
| `/download <path>` | `/d` | Send a local file straight to the chat (`~`, absolute/relative paths, 30MB cap) |
| `/ws save\|use\|remove` | - | Named directory aliases (`/ws` lists by default, filterable by alias name or path keyword) |
| `/resume [agent] [N\|id]` | `/r` | List/switch agent sessions for the current directory (card) |
| `/active` | - | List all running sessions |
| `/new` | - | Clear the current session (keeps cwd) |
| `/status` | `/s` | Current directory, session, model, process status |
| `/stop` | `/t` | Kill the current agent process (SIGKILL) |
| `/ps` | - | Whether a process is running |
| `/restart` | - | In-place lark-remote self-restart (new process takes over with the same config) |
| `/clone [name]` | - | Clone lark-remote: copies the current config into a new directory and walks you through creating a brand-new Feishu app by QR scan; on success it binds, syncs state, and launches the new instance |
| `/update` | `/u` | Check npm for the latest version and self-update (`/update check` only checks; unsupported under `--dev`) |
| `/config get\|set` | `/c` | View/change runtime config (agent-aware card) |
| `/order save\|list\|edit` | `/o` | Save, list, or edit frequently used prompts |
| `!<cmd>` | - | Run a bash command with streaming card output (bypasses the serial queue) |
| `/exit` | `/e` | Exit lark-remote |

Any message not starting with `/` is forwarded to the current default agent.

**Clone the bridge (`/clone`)**: to run an independent bridge instance next to another project directory, send `/clone <name>` — the current config directory is cloned to `<configDir>-<name>` (everything except the Feishu credentials), a QR code is sent into the chat as an image to create a brand-new Feishu app, and once you scan it the new app is bound automatically with workspace aliases, saved prompts, working directory, and session state carried over; the new instance launches itself and is ready to chat. You can also hit the "/clone" button on the `/help` card. See [docs/en/usage.md](docs/en/usage.md) for details.

Images and files sent to the Feishu private chat are saved under `.lark-remote-temp/<YYYYMMDDHHmm>/` in the current working directory (add `.lark-remote-temp/` to your `.gitignore`). Their absolute paths are included in the agent prompt automatically, so you can ask the agent to process the saved files directly. See [docs/en/usage.md](docs/en/usage.md) for details.

## Security and data flow

- **Credentials stay local.** Feishu app credentials live in `<configDir>/config.yaml` and must never be committed. The DSH fallback token is YAML-only and is never shown on `/config` cards.
- **Commands run locally.** lark-remote starts your chosen agent CLI or connects to a local DSH Web Host on your machine. File edits and shell commands run with your user permissions.
- **What reaches Feishu.** Agent output, command results, streamed cards, and workspace metadata such as paths, branch names, and worktree names are sent to your Feishu private chat.
- **Private, single-user use only.** Do not use the bridge in group chats or with shared accounts. Approval prompts are a human gate, not a sandbox; `bypassPermissions` removes that gate.
- Read [SECURITY.md](SECURITY.md) for the full security model and known risks.

## Testing

```bash
bun run test          # vitest (unit/integration tests, all run offline)
bun run typecheck     # tsc --noEmit
bun run lint          # eslint

# Live Feishu API integration tests (skipped by default; need valid
# credentials under ~/.lark-remote-test)
FEISHU_LIVE_TEST=1 bun run test tests/feishu-live/feishu-card-form-error.test.ts
FEISHU_LIVE_TEST=1 bun run test tests/feishu-live/feishu-reaction-emoji-live.test.ts
```

## Documentation

Start with the guide for your task:

- **First run:** [Getting Started](docs/en/getting-started.md) — prerequisites, QR setup, first message, and troubleshooting.
- **Daily use:** [Usage Guide](docs/en/usage.md) — installation, configuration, all commands, and workflow examples.
- **Configuration:** [Codex config card](docs/en/guides/codex-config.md) and [adding a new agent](docs/en/guides/add-new-agent.md).
- **Architecture:** [How it works](docs/en/architecture/how-it-works.md), [overall design](docs/en/architecture/design.md), [single-card streaming](docs/en/architecture/streaming-card.md), [Git awareness](docs/en/architecture/git-awareness.md), [token usage scope](docs/en/architecture/token-usage-scope.md), and [CardKit 2.0 layout](docs/en/cardkit-layout.md).
- **Full index:** [docs/](docs/README.md) (English and Chinese).
- **External reference:** [Feishu CardKit 2.0 components](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview).

> This package is a CLI tool only — no programmatic API is exposed.

## Acknowledgments

This project was inspired by [lark-coding-agent-bridge](https://github.com/zarazhangrui/lark-coding-agent-bridge) — thanks for demonstrating the feasibility of bridging Feishu with local coding agents.

## License

[MIT](LICENSE) © bungabungawoda
