[简体中文](../zh/usage.md) | English

# Usage Guide

lark-remote turns Feishu private chat into a remote entry point for local coding agents: send a message in Feishu, and the local Claude Code, Codex, opencode, pi, Kimi, DSH, CodeBuddy, or Qoder reads and writes files and runs commands in your specified directory, with responses sent back to Feishu. The default agent is Claude Code; the other seven are covered under "Configuration" below.

Single-user, p2p private chat. Does not modify the agent's system prompt.

---

## 1. Prerequisites

1. **Node.js 20+**
2. **Feishu custom app** (one of two options)
   - **Recommended: Scan QR code to create** — on first launch, if no credentials are detected and the terminal is interactive, a QR code will be displayed. Scan it with the Feishu App to create the app and automatically write the credentials (see "Configuration" below).
   - **Manual creation**: Create a custom app on the Feishu Open Platform, enable the "Bot" capability, subscribe to events `im.message.receive_v1` and `card.action.trigger`, select "Long Connection" (WebSocket, no public URL required) as the subscription method, grant at least the `im:message` permission, then fill the App ID / App Secret into the configuration file.
3. **Claude Code CLI**
   - Installed locally
   - Complete a login in the terminal (run `claude` → browser OAuth)

---

## 2. Installation

```bash
git clone <repo> lark-remote
cd lark-remote
bun install
bun run build
```

You can also install globally as a CLI tool, then run `lark-remote` directly:

```bash
bun install -g "$(pwd)"   # Relative path `.` is resolved by bun as an empty package name (unsafe name), so an absolute path is required
lark-remote
```

### Let agents send files

An agent that lark-remote starts directly can use `lark-remote send <file>` to send a file or image to the current chat. lark-remote does not add this command to the agent prompt. If an agent needs to use the command, tell the agent to use it.

- The command sends one regular file at a time. If the content is a PNG, JPEG, GIF, or WebP image, lark-remote sends an image message. For all other files, lark-remote sends a file message. Videos such as MP4, MOV, and WebM use file messages. Documents such as PDF, Office, text, CSV, and ZIP also use file messages.
- The command waits for Feishu to confirm delivery, then exits. On success, the command writes no output and exits with code 0. On failure, the command writes the error to stderr and exits with a non-zero code.
- Each lark-remote instance has a separate send entry for each chat. If an agent does not have an entry for its chat, the command fails. The command does not try to send through another instance.
- Send entries remain available after the instance restarts. To revoke an entry, delete the matching record in `<configDir>/send/capabilities/`. The entry stops working immediately.
- Sessions in external hosts such as DSH do not have this entry.

---

## 3. Configuration

First launch behaves differently depending on the environment:

- **Interactive terminal with no credentials**: Enters the QR code creation wizard. The terminal prints a QR code; scan it with the Feishu App to create the app. Credentials are automatically written to the configuration file, and startup continues. No need to manually create an app on the Open Platform.
- **Non-interactive environment (e.g., CI, pipeline, redirected stdin) or existing configuration**: When no credentials are present, a template is automatically generated at `~/.lark-remote/config.yaml` and the process exits. Fill in the Feishu credentials and restart.

Complete configuration file fields:

```yaml
feishu:
  appId: cli_xxx # Feishu app App ID
  appSecret: xxx # Feishu app App Secret

# Default agent: claude | codex | opencode | pi | kimi | dsh | codebuddy | qoder, defaults to claude
defaultAgent: claude

claude:
  model: claude-opus-4-8 # Model
  effort: medium # Reasoning effort: low | medium | high | xhigh | max
  permissionMode: auto # Claude official --permission-mode: default | acceptEdits | auto | bypassPermissions | manual | dontAsk | plan (switchable via /config card; auto is the default: low-risk actions run, high-risk actions ask)
  stopGraceMs: 5000 # Grace period for idle-timeout auto-stop: SIGTERM→SIGKILL (milliseconds)

logging:
  level: info # debug | info | warn | error

idle:
  watchdogMinutes: 15 # Idle timeout auto-stop, 0 to disable
```

The configuration file path can be overridden with `-c` / `--config-dir` (e.g., `lark-remote -c /path/to/dir`). If you cannot remember the path, run `lark-remote -c` without a value: it lists `~/.lark-remote` plus every `$HOME/.lark-remote*` directory that contains a `config.yaml`, together with the Feishu app name bound to each directory. Use ↑/↓ to move (wraps at both ends), Enter to confirm, Esc to cancel. App names come from Feishu `bot/v3/info` and are cached per directory in `bot-info.json` (7 days); when offline or on failure the App ID tail is shown. The chosen directory is passed on as an explicit `--config-dir`, so processes spawned by `/restart` and `/clone` inherit it. Outside a TTY, a bare `-c` never hangs: it prints the candidate table and exits with code 2.

> **Do not commit the real config.yaml to the repository.**

ACP agents that advertise `sessionCapabilities.additionalDirectories` also accept `agents.<agent>.additionalDirectories`. These extra roots are sent on `session/new` and `session/resume`; when the agent does not advertise the capability, the setting is ignored and a debug message is logged.

### CodeBuddy agent (Tencent CodeBuddy Code, ACP direct connection)

CodeBuddy connects in its official ACP mode (`codebuddy --acp`, a JSON-RPC long-lived connection over stdio): one persistent connection per workspace, approvals via the standard `session/request_permission`, `/compact` delivered as a text prompt, and interruption via `session/cancel`. Configuration:

- `agents.codebuddy.model`: model id. The `/config` card's model dropdown comes from the ACP session catalog (a one-shot `codebuddy --acp` probe, warmed up in the background at startup), with each option reading "model name + credit rate" (catalog `_meta.credits`, e.g. `x0.29`); the control matches the model field used by claude / codex. Models sharing a name usually differ in rate and stay distinguishable; only when both name and rate collide does the option append `(id)`. When the catalog cache expires the last successful snapshot keeps rendering while a refresh runs in the background; only if no probe ever succeeds does it fall back to the current model in `~/.codebuddy/settings.json` and degrade to a text input.
- `agents.codebuddy.permissionMode`: `default` (no intervention, follows CodeBuddy's default) or the official modes.
- `agents.codebuddy.thinkingLevel`: `enabled` (default) / `disabled` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`; empty means the field is not sent.
- `agents.codebuddy.sandbox`: `true` runs Bash in the sandbox-cli isolation layer; empty means not sent (follows CodeBuddy's default).
- `agents.codebuddy.acp.binary` / `requestTimeoutMs` / `idleTtlMs` / `turnIdleTimeoutMinutes`: connection parameters, same as the `acp` sub-config of kimi/opencode.
- ACP child processes always start with `--acp --serve --port 0`: CodeBuddy's CLI still starts a local HTTP server in ACP mode on a hard-coded default port (50403 as of CLI 2.181.0). When another CodeBuddy desktop instance holds that port, the process exits with `EADDRINUSE` — the model catalog is unreachable (the `/config` list stays on a stale snapshot) and sessions cannot start. `--port 0` lets the CLI auto-assign while ACP stays on stdio.
- `agents.codebuddy.env`: environment variables passed to the ACP child process. The region is selected by `CODEBUDDY_INTERNET_ENVIRONMENT`: `internal` for the China edition, `external` for the international edition. An explicit value wins; when unset, the host's declared region is read first — the host-provided V3 product config (`networkEnvironment`, falling back to the endpoint domain) takes precedence over the `CODEBUDDY_INTERNET_ENVIRONMENT` process variable, because the CLI's final endpoint is decided by the V3 provider. A hit fixes the region with a single catalog probe; only when the host declares nothing does startup probe both regions once and use the account's current model from `~/.codebuddy/settings.json` to pick one. If neither signal yields an answer, the host environment is kept. The decision applies to both the ACP connection and the `/config` model catalog. Every run waits for the decision before starting (with a timeout, then falls back to the host environment), so a message sent right after startup never hits the wrong endpoint. After an upstream 401 or an unauthenticated ACP error the decision is discarded together with the stale session and connection, and a re-detect runs in-process (with a cooldown, so a persistently failing upstream is not probed repeatedly) — no restart needed after signing in again. A configured model that no longer belongs to the current account is replaced with one from the account's list. No manual step remains except the interactive login itself.

- **`/config` reflects the current account right after a login switch**: opening `/config` refreshes the model catalog first. The signal is the mtime+size of `~/.codebuddy/settings.json` — the CLI rewrites it when the login changes, while the catalog probe never touches it (verified on a real install: mtime is unchanged across probes), so a changed fingerprint means the account was modified outside lark-remote. A changed fingerprint forces a fresh probe of the current region; when the current region stops answering (after a switch the old region always rejects), another region resolution runs (the host signal fixes the region when present, otherwise the two-region probe) and takes over the new one. Either way the persistent sessionId and runner slots of the old identity are dropped — they are bound to the old connection, and without the reset the next message replays the 401 against a dead endpoint. With an explicit `CODEBUDDY_INTERNET_ENVIRONMENT` the configured region wins: only the catalog is re-probed, no takeover. The learned account model list (`codebuddy-model-state.json`) is deliberately kept — it is the only authoritative signal for what the account may use; if the first message under a new account is rejected, the usual "auto-corrected, please resend" path still applies.

Model availability is **not** decided by the `/config` catalog: `session/new` returns the CLI's built-in static list (identical to the `--model` choices in `codebuddy --help`), which is neither filtered by account entitlement nor region-specific and usually contains ids the account cannot use. The authority is the `Currently supported models for your account:` block carried by the upstream 400 plus the model recorded on each successful turn; both are learned into `<configDir>/codebuddy-model-state.json` and reused across restarts. When the configured value is not in the account list, a usable one is picked by "last success → account current → preference order"; the rejected turn is annotated with "auto-corrected, please resend" on the card, and the stale session and runner are discarded so the next message starts a fresh session with the corrected model.

Token usage is accumulated per turn from `usage_update._meta.usage` and folded into the result card; the session jsonl is a fallback source. The model dropdown shows the credit rate from catalog `_meta.credits` (e.g. `x0.29`), which varies by version and campaign; for live testing choose a model marked `x0.00 credits`.

Log in once with `codebuddy` in an interactive terminal before first use; the headless/ACP channel does not trigger browser login.

### Qoder agent (Qoder CLI, ACP long-lived connection)

Qoder connects in ACP mode (`qodercn --acp`, a JSON-RPC long-lived connection over stdio) on the same ACP base as CodeBuddy: one persistent connection per workspace, `session/new` (or `session/resume`) → `session/set_mode` → `session/prompt` within a turn. Dynamic approvals go through `session/request_permission` and surface as a Feishu approval card. Configuration:

- `agents.qoder.model` / `agents.qoder.reasoningEffort` / `agents.qoder.contextWindow`: no in-protocol ACP channel, so these are sent as spawn flags (`--model` / `--reasoning-effort` / `--context-window`); empty follows Qoder's own `settings.json`. The model dropdown comes from `qodercn --list-models`, accepting both bare model names and `Display · Provider (provider/model-id)`; for the new shape the bridge keeps `Display · Provider` and drops the trailing id, which may be truncated. Reasoning-effort options are probed dynamically from the CLI's validation error, so the set follows the installed version. The context-window card offers 1M / 500K presets plus a custom input.
- `agents.qoder.permissionMode`: ACP-native camelCase values — `default` (per-action approval) / `acceptEdits` / `auto` / `dontAsk` / `yolo`. Legacy snake_case values from the earlier stream-json transport are still accepted and normalized on read; the old `plan` normalizes to `default`.
- `agents.qoder.cli.binary`: the CN edition installs as `qodercn`, the international edition as `qoder`; defaults to CN.
- `agents.qoder.configDir`: Qoder config root (session records live under `<configDir>/projects/`); when empty it auto-detects `~/.qoder-cn` → `~/.qoder`.

Qoder 1.1.98 also supports:

- **Interactive questions**: after `initialize` advertises `clientCapabilities.elicitation.form`, Qoder keeps `AskUserQuestion`. Questions arrive through `elicitation/create` and render in the run card with single-choice, multi-select, and skip controls; answers are encoded as `q0…qn`.
- **Image prompts**: inbound attachments are sent as ACP `image` content blocks.
- **`/compact` and `/stop`**: compaction writes a `compact_boundary` to the session jsonl; stop returns `interrupted`, and later turns continue normally.

The CLI supports the client-initiated `session/fork` → `session/close` → `session/delete` lifecycle; a forked session does not appear in later `session/list` output. The bridge does not expose commands for these operations or call them proactively.

The done card's usage area shows token usage only. Qoder's result carries no token breakdown (fields always 0, verified 2026-11-05) and its ACP `usage_update` does not arrive per turn (verified 2026-11-07), so its usage area may be empty.

Log in once with `qodercn` in an interactive terminal before first use; the ACP channel does not trigger login.

### DSH agent (DeepSeek Harness, HTTP+WS direct connection)

DSH differs from the other 7 agents: **it does not spawn a local subprocess per run** — instead it connects to a machine-wide shared DSH Web Host (default `http://127.0.0.1:3080`, HTTP+WebSocket). When no DSH is detected, lark-remote starts `dsh web` detached in the background and does not stop it when lark-remote exits or restarts; one that is already running is reused. DSH 0.2.x / 0.3.x requires auth on `/api/*` and `/api/remote.mux`. lark-remote reads DSH's durable credentials file (`$DSH_HOME/.credentials.yaml`, or `~/.dsh/.credentials.yaml` when `DSH_HOME` is unset) and mints a short-lived v1 cookie from the `client-connection/browser-session` signing secret, so that cookie survives a `dsh web` restart and no manual token update is needed.

The DSH that lark-remote launches uses `DSH_HOME` as its working directory and never reads a `.env` from some project directory. To inject environment variables into the DSH process, put them in `$DSH_HOME/.env` or in lark-remote's own launch environment. One `DSH_HOME` is meant to run one DSH; use a fixed port (default 3080) rather than `--port 0`.

Configurable fields (`agentPreset`, `permissionPreset`, `provider`, `model`, and `reasoningEffort` are editable and saved via the `/config` card; `token` and `credentialsFile` are YAML-only and never shown or saved on the card):

- `agents.dsh.host`: DSH Web Host base URL, default `http://127.0.0.1:3080`. **Changing this parks the current dsh session into the restore slot** (the next message starts a new session, since the session history belongs to a different host).
- `agents.dsh.manageProcess`: whether lark-remote may start DSH when none is detected, default `true`. The child process runs detached, so neither lark-remote exiting nor restarting it stops DSH; set `false` to only connect to an already-running DSH.
- `agents.dsh.dshHome`: the `DSH_HOME` to use when launching DSH. It also decides the launch lock and the log directory (`$DSH_HOME/lark-remote/`). Empty resolves as `$DSH_HOME` → `~/.dsh`.
- `agents.dsh.dshCommand`: the `dsh` executable; looked up as `dsh` on `PATH` by default.
- `agents.dsh.startTimeoutMs`: how long to wait for the port to respond after a background launch, default `30000` milliseconds.
- `agents.dsh.token`: optional fallback only. It accepts the `dsh web` launch token (or its full startup URL); use it when the default credentials file is unreadable (for example, DSH runs with a different `DSH_HOME` and `credentialsFile` is unset). **YAML-only — it is never displayed or saved on the `/config` card**, so the launch token cannot end up on a Feishu card. Under normal automatic operation there is nothing to maintain here.
- `agents.dsh.credentialsFile`: optional path to DSH's credentials file (YAML-only field). Empty resolves to `$DSH_HOME/.credentials.yaml`, then `~/.dsh/.credentials.yaml`. lark-remote reads only the `client-connection/browser-session` record, never writes or logs the secret, and requires POSIX mode `0600`.
- `agents.dsh.agentPreset`: preset (standard / code / minimal / cordis, etc.; list varies with the server's profile bundle). **Fixed at session creation; switching mid-session returns `agent-preset-conflict`** from the server. Changing agentPreset clears the current dsh session (session history was produced under that preset — a different preset means a different semantic context).
- `agents.dsh.permissionPreset`: permission preset (sandbox mode + approval policy, e.g. `read-only` / `workspace-write` / `danger-full-access`). Unlike `agentPreset` it **can be switched mid-session**: lark-remote runs `/permission <preset>` once before the session's first run and does not re-apply it within the same session. Empty means no intervention — follow DSH's current session/server default. Saving while a turn is running applies the new preset from the next turn, instead of changing permissions underneath the approval in front of the user. If `/permission` fails, the run fails closed (no prompt is sent).
- `agents.dsh.provider`: DSH provider route (`deepseek-official`, `deepseek-account`, `anthropic`, etc.; the list comes from the live DSH catalog). Empty keeps the legacy behavior and uses `deepseek-official`. **Changing the provider keeps the session**: the next run aligns the new provider. If an explicitly configured provider is unavailable, the run fails instead of silently falling back.
- `agents.dsh.model`: model ID. The session is preserved and aligned once per session (first run) via `session.selectModel`. Empty uses the provider's default model (or the server default when no provider is configured).
- `agents.dsh.reasoningEffort`: off / low / high / max (the catalog may list other values). The session is preserved and aligned once per session. Switching provider or model resets an unsupported effort to a valid value.

#### Adding a DSH provider

The Feishu card only switches between providers that DSH already has. It never receives an API key. Add a provider on the DSH side:

1. Open `http://127.0.0.1:3080` → Settings → Models → Add model provider. Pick a pi-ai catalog provider, or choose Custom model API and enter the provider ID, base URL, protocol, models, and API key. DSH stores the key in its credentials service, not in `cordis.patch.yml`.
2. Or edit `~/.dsh/profiles/<profile>/cordis.patch.yml` and add `providers` under `llm-pi-ai`:

```yaml
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      anthropic:
        apiKeyEnv: ANTHROPIC_API_KEY
        models:
          - id: claude-sonnet-4-5
            contextWindow: 200000
```

After the provider is active, reopen `/config`. The provider appears in the dropdown. Select it and a model, then save. The next message uses the new provider.

If the server emits `approval/requested` during a dsh run, lark-remote renders it as the approval area at the bottom of the run card, showing the command/tool and the model's own justification with **Allow once / Reject** buttons. Allowing applies to that single call only and does not change the session's permission preset. If the `$events` approval channel is unavailable (an older DSH, or credentials without the answer capability), the card falls back to a "Please resolve in the DSH Web UI" prompt and keeps the turn alive rather than silently parking; resolving it in the Web UI first also withdraws the Feishu approval area automatically.

---

## 4. Running

```bash
bun run dev      # Development (bun runs TS directly)
lark-remote      # Use directly after global install
```

lark-remote produces no terminal output after startup. Runtime logs are written to `~/.lark-remote/logs/` (see below). Only one instance is allowed per `configDir`; a second launch will exit and report the existing pid. After successfully connecting to Feishu, lark-remote sends a startup notification to the most recent private chat user, including the startup time and process ID.

While running, lark-remote **prevents the system from automatically sleeping** so that remote access never drops (via `caffeinate` on macOS and `SetThreadExecutionState` on Windows) — the typical use case is remote access while away from the machine, and system sleep would sever the Feishu connection. Only automatic system sleep is prevented; display sleep is unaffected, and the block is released automatically when lark-remote exits (even on a crash). This behaviour is always on and has no configuration switch. Note: closing a MacBook lid still sleeps the machine unless it is on AC power with an external display attached.

Logs rotate daily and are stored at `~/.lark-remote/logs/YYYY-MM-DD/lark-remote-<pid>.log` (one subdirectory per day; path derived from configDir; level configured via `logging.level`).

---

## 5. Commands

Any message not starting with `/` is forwarded to Claude. Messages starting with `/` are treated as built-in commands. **Some commands support single-letter aliases** (`/help /h`, `/status /s`, `/stop /t`, `/exit /e` (also `/quit`), `/resume /r`, `/config /c`, `/order /o`, `/download /d`, `/update /u`):

| Command                                | Alias | Behavior                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/help`                                | `/h`  | Show command list                                                                                                                                                                                                                                                         |
| `/cd <path>`                           | -     | Switch Claude's working directory (supports `~`, absolute/relative paths; clears current session, next message starts a new conversation)                                                                                                                                 |
| `/cd`                                  | -     | Without arguments, shows the current directory                                                                                                                                                                                                                            |
| `/ls [dir\|file]`                      | -     | Pop up a directory/file card; click a directory to browse, click a file under 30MB to send it to Feishu; paginates beyond 30 entries (page-number jump supported) and entries on the current level can be filtered by keyword. Passing a file path lists that file itself |
| `/download <path>`                     | `/d`  | Send a local file straight to the chat, capped at 30MB                                                                                                                                                                                                                    |
| `/ws save <name>`                      | -     | Save the current directory as a named alias                                                                                                                                                                                                                               |
| `/ws use <name>`                       | -     | Switch to the alias directory (clears session)                                                                                                                                                                                                                            |
| `/ws remove <name>`                    | -     | Remove an alias                                                                                                                                                                                                                                                           |
| `/ws` `/ws list`                       | -     | List all aliases (card with "Use" and "Remove" buttons, filterable by alias name or path keyword)                                                                                                                                                                         |
| `/resume [agent] [N]`                  | `/r`  | List/switch agent sessions in the current directory (card, paginated, default 5 per page)                                                                                                                                                                                 |
| `/resume <id>`                         | -     | Manually switch to a specific session id                                                                                                                                                                                                                                  |
| `/active`                              | -     | List in-progress tasks in the current process memory (including agent tasks and bash commands)                                                                                                                                                                            |
| `/new`                                 | -     | Clear the current session (clears `sessionId` + `sessionCwds`, **working directory preserved**), next message starts a new conversation                                                                                                                                   |
| `/status`                              | `/s`  | Show working directory, Git repository/current worktree/branch/changes, session directory (if different), session, model, process status                                                                                                                                  |
| `/stop`                                | `/t`  | Terminate the current agent process (SIGTERM then immediate SIGKILL, no grace wait)                                                                                                                                                                                       |
| `/ps`                                  | -     | Check whether a process is running                                                                                                                                                                                                                                        |
| `/config`                              | `/c`  | View configuration (interactive card: dropdowns/inputs plus a save button)                                                                                                                                                                                                |
| `/order save <text>`                   | `/o`  | Save a frequently used instruction                                                                                                                                                                                                                                        |
| `/order` `/order list`                 | `/o`  | List saved instructions (card; supports alias / edit / delete)                                                                                                                                                                                                            |
| `/order edit <orderId\|N> <new text>`  | `/o`  | Edit the saved text of an instruction (alias and usedAt are preserved)                                                                                                                                                                                                    |
| `/order alias add <orderId\|N> <name>` | `/o`  | Bind an alias to a saved instruction (the `/order` card's 「＋别名」 button is the primary entry); typing `$name` triggers it                                                                                                                                             |
| `/order alias rm <orderId\|N>`         | `/o`  | Remove an instruction's alias (`/order alias list` folds into the same card)                                                                                                                                                                                              |
| `/exit`                                | `/e`  | Exit lark-remote (alias `/quit`)                                                                                                                                                                                                                                          |
| `/update`                              | `/u`  | Check npm for the latest version and self-update; `/update check` only checks; unsupported under `--dev` (source/dev mode)                                                                                                                                                |
| `/restart`                             | -     | Restart lark-remote in place: the new process takes over with the same config, startup notification arrives shortly                                                                                                                                                       |
| `/clone <name>`                        | -     | Clone lark-remote: copies the config into a new directory and walks you through creating a new Feishu app by QR scan; on completion it binds automatically and launches the new instance                                                                                  |

### Command Details

#### `/cd` and `/ls`: Directory Navigation

- **`/cd <path>`** supports `~` (expanded to home directory), absolute paths, and relative paths (relative to current directory). Switching clears the session because `--resume` would restore Claude's memory of the old cwd; not clearing would cause file read/write confusion.
- **`/ls [dir]`** returns a CardKit 2.0 card listing **all** subdirectories and files in the current directory; pass `[dir]` to list a specific subdirectory (equivalent to bash `ls <dir>`). Clicking a directory button browses that directory (`ls.browse`, does not switch cwd); the "Switch" button changes the working directory to the currently browsed absolute path (`ls.switch`, validates that the target exists and is a directory). Clicking a file button uploads files under 30MB and sends them to the current Feishu private chat; files exceeding the limit return an error message.
- **The "Back" button returns to the root of this `/ls`**, not to the workspace cwd: the root of `/ls <dir>` is `<dir>` itself (so the root card has no "Back" button, only "Switch"); after browsing into a subdirectory, "Back" returns to `<dir>`. `/ls` without arguments roots at the current working directory (same behaviour as before). Paging and refresh never lose the root; after entering a subdirectory from page N, "Up"/"Back" return to page N.
- **`/ls <file>`** no longer fails with `Not a directory`; it renders a single-file card (path, size, mtime plus "Download" and "Up" buttons) so you can confirm the file exists before downloading it.
- **Page-number jump**: when `/ls`, `/ws`, `/resume`, `/active` or `/order` lists span multiple pages, the pagination bar has a page-number input next to the page label; type a page number and press Enter to jump directly (out-of-range clamps to the last page, invalid input shows an error toast without refreshing).
- **Keyword search**: the `/ls` and `/ws` cards each carry one search input in their upper section. Type a keyword and **press Enter to submit** — Feishu CardKit's `input` has no per-keystroke callback, so the value only reaches the card on submit. `/ws` matches the alias name or the full path; `/ls` matches entry names on the **current level only** (it does not recurse into subdirectories). Both are case-insensitive substring matches. While a filter is active, `/ws` keeps the keyword across paging, sorting and the Use/Remove buttons, and `/ls` keeps it across paging and refresh; browsing to another directory (a subdirectory, Up or Back) or switching the working directory clears the filter (a keyword from the previous directory would be meaningless). To cancel a filter, press the **清除筛选 (Clear filter)** button at the right end of the search row — clearing the input and submitting again does not trigger a callback on some clients, so that path is not relied on. Item counts and page numbers are always computed over the filtered result.

#### Git awareness: `/status` and the Run card

When the working directory is inside a Git repository, `/status` and the Run card's status line show the same read-only snapshot for the current worktree:

```text
lark-remote@feat/git-awareness · wt:feat-x · +12 -3 · ↑2↓1
```

- `repo@branch`: repository name and current branch; detached HEAD shows `detached:<short>`, and an unborn branch shows `main(new)`.
- `wt:<name>`: shown only when the current Workspace is in a linked worktree; the main checkout omits it. `/status` also shows the current path:

```text
- worktree: `/path/to/feat-x`（关联）
```

- `+A -D`: final added and deleted line counts for tracked files against `HEAD`; staged and unstaged changes are combined.
- When untracked files, conflicts, binary changes, an unborn branch, or an unavailable diff prevent complete counts, fall back to `±N`: the total staged, unstaged, untracked, and conflicted changes.
- `↑N↓M`: ahead / behind relative to upstream; omitted when there is no upstream.
- An in-progress merge / rebase / cherry-pick / revert / bisect appends the operation name.

At Run end the card refreshes Git state once; when the branch changes, it also shows a one-line notice: `分支: main → feat/x`. The bridge only observes and never runs a command that writes Git state. Non-Git directories show no Git line, and a read timeout never blocks messages or Runs.

#### `/download`: Send a File Directly

**`/download <path>`** (alias `/d`) uploads a local file and sends it to the current Feishu private chat without going through an `/ls` card. Path rules match `/ls`: `~` expands to the home directory; relative paths resolve against the current working directory (set one with `/cd` first). The 30MB cap matches the Feishu `im/v1/files` API; directories, missing paths and oversized files are rejected with a clear error and nothing is sent.

```text
/download ~/reports/2026H1.pdf     # send that file directly
/d lr.zip                          # relative to the current working directory
```

#### `/ws`: Workspace Aliases

Save frequently used directories as short names, avoiding typing long paths each time. Aliases are persisted in `~/.lark-remote/workspace.json` (atomic write: write to temp file then rename).

```text
/ws save proj        # Save current directory as "proj"
/ws use proj         # Switch to the proj directory
/ws                  # Card showing all aliases (equivalent to /ws list)
/ws remove proj      # Remove proj
```

#### `/resume`: Switching Historical Sessions

Each agent's (claude/codex/opencode/pi/kimi/dsh/codebuddy/qoder) conversation has a session id. lark-remote remembers it after each run and uses `--resume` to continue with the next message. `/resume` is used to switch between historical sessions:

- **`/resume`** or **`/resume list`**: List sessions for the current agent in the current directory (card, sorted by most recently used, 5 per page with pagination; click a button to switch). The current session is marked with ✓.
- **`/resume <agent>`**: View the session list for a specific agent (e.g., `/resume codex`).
- **`/resume <N>`**: Override the page size to N (clamped to `[1, 5]`, e.g., `/resume 3`).
- **`/resume <id>`**: Manually switch to a specific session id (requires setting the working directory with `/cd` first).

```text
/resume              # Card with paginated session list for the current directory (5 per page)
[Click the "bbbb1234-xxxx-xxxx-xxxx-xxxxxxxxxxxx fix bug" button]
/resume codex        # View codex session list
/resume aaaa5678     # Manually switch to another session
```

> `/cd`, `/ws use`, and clicking to switch directories in `/ls` all clear the session (start a new conversation, section 9.1), because `--resume` restores Claude's memory of the old cwd, and resuming a session across directories causes file read/write confusion. To resume an old session, switch to the corresponding directory first, then use `/resume`. When Claude uses `EnterWorktree` within a session, it relocates to the worktree; `/s` displays the "Session directory" to show the actual location, and `/new` returns to the working directory.

#### ACP Capabilities (Automatic)

For ACP agents (kimi / opencode / codebuddy / qoder), the runner reads the capabilities returned by `initialize` and uses them only when advertised. No user command is added. Images and embedded context are sent according to the declared capabilities. Slash commands advertised by the agent (such as opencode's `/review`) are forwarded only when explicitly advertised; unadvertised commands remain unknown. Server-initiated interactions (approvals, questions, and status notifications) are supported directly. Operations that require the bridge to initiate a request (session fork/close/delete and authentication) are not implemented or exposed by default. Image attachments are sent as native image blocks when `promptCapabilities.image` is declared; other attachments are sent as resource links when `embeddedContext` is declared.

#### `/config`: the Configuration Card

- Dropdowns and inputs on the card only change a **draft**; click the 💾 save button to write it to disk. Re-opening the card with `/config` reuses the same draft.
- The draft is pushed to every recently interacted config card, so an older card never shows values that differ from what saving would submit.
- To skip the card, write a value directly with `/config <key> <value>`; it lands on disk and takes effect immediately, e.g. `/config claude.model haiku` or `/config pi.thinking max`. The `pi.` / `codex.` / `opencode.` / `kimi.` prefixes are mapped to `agents.<name>.`, and a full path such as `agents.pi.model` works too.
- The "🔄 Refresh Models" button at the bottom of the current agent's config section re-reads the providers and models currently available. Click it after changing an agent's model configuration, switching accounts, or adding a provider: lark-remote probes in the background and updates the card only when the list actually changed.
- Opening `/config` also probes once in the background: the card appears immediately from the cache and is updated only if the probe returns a different list. Switching the agent or provider is unaffected and replies at the same speed.
- When a model dropdown is long (providers often list hundreds of models), the card is trimmed to fit Feishu's component budget and a hint at the top reports how many options were omitted; the trimmed models can still be set with the direct-write form above.

#### `/stop`: Terminating a Process

`/stop` uses a dedicated control channel and will not queue behind the current Claude run. It calls `runner.stop({ immediate: true })`: SIGTERM followed immediately by SIGKILL, **no grace wait** (`stopGraceMs` only serves the idle-timeout auto-stop path, default 5s, not user-adjustable). The "⏹ Stop" button on the run card behaves identically.

#### `/restart`: Restarting lark-remote

`/restart` restarts lark-remote in place: while the old process still holds the lock, it spawns a detached successor (inheriting the same command-line arguments, i.e., the same `--config-dir`), replies with "♻️ lark-remote restarting (new process pid N), startup notification will arrive shortly...", then exits cleanly and releases the singleton lock; the new process waits for the old one to die before acquiring the lock normally (waits up to 20s; on timeout it still attempts to acquire — if the old process is truly still alive, it will hit the lock and exit, so two instances cannot coexist). After restart completes, a startup notification is sent to the most recent private chat contact.

- **No single-letter alias**: `/r` remains assigned to `/resume`. Use the full `/restart` command (the `/restart` button on the `/help` card behaves identically to typing it).
- **Please `/stop` or wait for tasks to complete before restarting**: In-progress claude/bash runs are not preserved; when the old process exits, its in-memory state is lost (sessions in jsonl files remain and can be resumed via `/resume`).
- **Spawn failure does not exit the old process**: If the successor cannot be launched (e.g., log directory not writable), you will receive "Restart failed: ..., old process is still running", and lark-remote continues serving.
- **Development mode note**: `bun run dev` restarts from source, `bun dist/cli.js` restarts from dist — if you modify code and `/restart` without `bun run build`, the new process still runs the old dist.

#### `/clone`: Clone the Bridge

**`/clone [name]`** (the "/clone" button on the `/help` card starts the same flow as the bare command) creates a "clone" config directory next to the current one (`<configDir>-<name>`; with the name omitted, a random suffix of 2 digits + 2 alphanumerics is generated). Everything is copied except the Feishu `appId`/`appSecret`, then you are guided to create a brand-new Feishu app by scanning a QR code:

1. The QR code is sent into the private chat as an **image message** (you can also open the link in a browser to create the app; valid for about 10 minutes);
2. While waiting for the scan, all messages enter the clone flow and are never forwarded to the coding agent: type "resend" to regenerate the QR code, type `/Q` to cancel (nothing is written), any other input gets a guidance hint;
3. After a successful scan, binding completes automatically (the new app's openId is written straight into the new directory's `startup-contact.json` — no claim message needed), and workspace aliases, saved prompts, working directory, and session state are carried over (sessions are re-bound to the new app's openId, so auto-resume continues the conversation); the new instance pointing at the new directory is launched automatically (the new app receives its startup notification once it is up);
4. The original app receives a completion receipt: the new app's App ID, config directory, and process id. To start it manually: `lark-remote --config-dir <new directory>`.

The name must not contain path separators, must not start with `.` / end with a dot or space, and must not be a Windows reserved device name (`con`/`nul`/`com1`, etc.); if the target directory already exists the command refuses and asks for a different name.

### Inbound Media: Auto-Save and Prompt Injection

Send an image, file, video, voice message, or sticker in the Feishu private chat.
lark-remote downloads it into the **current working directory** under
`.lark-remote-temp/<YYYYMMDDHHmm>/` (one subdirectory per minute). The absolute
path goes into the agent prompt automatically. The agent reads the local file
with its existing Read/Bash tools, so **no runner changes are needed**.

- File messages keep their original name (sanitized against path traversal);
  image messages are named `image_<HHmmss>_<n>.<ext>`; video, voice, and sticker
  items keep their original name. If there is no original name, lark-remote
  reads the extension from the MIME type or from the file header
  (for example `.mp4` or `.opus`);
- lark-remote merges messages that arrive in the same minute into one turn. An
  image before the text and an image after the text give the agent the same
  prompt. That prompt contains the text and the attachment paths;
- lark-remote does not send a separate "files saved" notice when you also send
  text: the paths are already in the agent prompt. If you send an attachment
  without text, lark-remote does not start the agent. It replies with
  "N files saved" and asks you to send a sentence to start the work;
- Name collisions get a numeric suffix; existing files are never overwritten.
  The per-file limit defaults to 100 MB (configurable via
  `inboundMedia.maxFileSizeMb`). Feishu needs a chunked download for files
  larger than 100 MB. lark-remote does not do a chunked download, so a larger
  limit does not make larger files available;
- If no working directory is set, lark-remote asks you to `/cd` or `/ws use` first;
- If you send a card, location, vote, calendar, or other unsupported message,
  lark-remote sends a "not supported" notice only. It does not give that message
  to the agent as your input;
- Code or HTML sent as plain text (e.g. `<button>`, `<pre>`, `<script>`) is
  forwarded to the agent verbatim, never stripped as a placeholder;
- The merge window is 700 ms. Text and attachments that arrive in this window
  belong to the same turn;
- **Add `.lark-remote-temp/` to your project's `.gitignore`**: lark-remote never
  cleans up or modifies these files.

Optional config.yaml (defaults work out of the box):

```yaml
inboundMedia:
  enabled: true
  dirName: '.lark-remote-temp'
  maxFileSizeMb: 100
```

With `enabled: false`, attachments are not saved, but you still get a notice
that the feature is off (never silent).

### Quick Aliases (`$name`)

An alias is a short trigger bound to one saved instruction: typing `$name` expands
to that instruction's text, which suits high-frequency phrases:

```text
/order save 跑全量测试
/order alias add 1 all      # bind `all` to instruction #1 (numbering follows the /order list)
$all                        → expands to "跑全量测试" (equivalent to running that instruction)
/order alias add 2 h
$h /tmp/a.txt               → expands to "请读取文件并分析 /tmp/a.txt"
```

- Only a message-starting `$name` (followed by a space or end of line) matches;
  full-word, case-sensitive;
- Names may contain letters/digits/underscores only and must **not start with a
  digit** (`$500` never expands);
- `!` bash messages and `/` commands are never expanded (`$PATH` and friends are
  untouched);
- Unknown `$xxx` passes through to the agent as-is;
- If the expanded text starts with `/` it is routed as a command; expanding to a
  `!` command is a user-defined behavior — use with care;
- **The card is the primary entry**: every instruction on the `/order` card has a
  「＋别名」 button to bind or change its alias, bound ones show a `$name` chip with
  a ✕ to unbind; `/order alias add|rm` is the CLI fallback;
- One instruction carries **at most one** alias, and a name must be globally unique
  (a duplicate is rejected);
- Names must match `^[A-Za-z_][A-Za-z0-9_]*$` and stay within 20 characters;
- Aliases persist with their instruction in `<configDir>/orders.json` and are deleted
  together with it.

---

## 6. Workflow Examples

### Scenario 1: Remote Code Editing

```text
You: /cd ~/projects/my-app
You: Check the main function in src/index.ts and add error handling
Claude: [Reads file → modifies → shows diff]
You: Run the tests
Claude: [Runs npm test → returns results]
```

### Scenario 2: Multi-Project Switching

```text
You: /cd ~/projects/api
You: /ws save backend
You: /cd ~/projects/web
You: /ws save frontend
You: /ws use backend
You: Restart the service
Claude: ...
You: /ws use frontend
You: Restart this one too
Claude: ...
```

### Scenario 3: Card Navigation

```text
You: /cd ~/projects
You: /ls
[Card: my-app | api | web | ...]
You: [Click the "my-app" button]
Bot: Switched to: /Users/you/code/my-app
You: Start it up now
```

---

## 7. Output Format

Each Claude run creates only one CardKit 2.0 card on the normal path and continuously updates it in place.
Thinking, tool_use and tool_result are always shown (there is no display toggle):

- **thinking**: Always shown; title displays local timestamp
- **Body**: Retains the latest scrolling window; local timestamp displayed before the body
- **tool_use / tool_result**: Always shown; older tools auto-collapse; tool title displays local timestamp
- **Run state**: Thinking, calling tools, or producing output
- **Terminal state**: Completed, error, interrupted, idle timeout; terminal state removes the stop button
- **Emoji reaction**: On your original message, `Typing` is added during processing; at completion, the terminal state determines the final emoji: `Done` (completed) / `ERROR` (error) / `Alarm` (idle timeout) / `SHHH` (user `/stop`). Bash (`!`) commands always get `Done`. Keys come from the official Feishu emoji list; adding a terminal-state mapping means updating these emoji cases together with the terminal-state list above.

Cards have a strict UTF-8 byte budget and are lossy progress summaries, not complete transcripts.

---

## 8. Error Handling

| Situation                                        | Behavior                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| claude process killed externally                 | Bridge reports error but does not crash; next message is processed normally                     |
| claude produces no output for a long time (hung) | 15-minute idle timeout auto-terminates the process; original card shows timeout; queue unblocks |
| Bridge exits abnormally                          | Orphaned claude processes are cleaned up (on startup, pid file is read to kill orphans)         |
| Duplicate launch with same configDir             | Second instance exits immediately and reports existing pid                                      |
| Feishu rate limiting (99991400)                  | Automatically sleeps 200ms and retries once                                                     |
| Card update too frequent (230020)                | Retries with 1s/2s/4s backoff; falls back to a new card only after that                         |
| `/ls` file send failure                          | Returns `Failed to send file: ...`; files over 30MB are rejected before upload                  |
| Concurrent message arrival                       | Processed serially (Promise chain); will not start multiple claude processes                    |
| Sending a message after `/cd`                    | Session is cleared; a new conversation starts (without `--resume`)                              |

---

## 9. Testing

```bash
bun run test        # vitest all tests
bun run typecheck   # tsc --noEmit static check
```

Test coverage: config, session, workspace, runner (JSONL parsing + exit code), card (state machine, rendering, stream lifecycle), lark-remote (work queue + control lane + idle timeout + degradation), router, and integration.

---

## 10. Further Documentation

| Want to learn about                                      | Where to look                                                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| How the program works inside (illustrated)               | [`architecture/how-it-works.md`](architecture/how-it-works.md)                                                          |
| Overall design, JSONL events, pitfalls                   | [`architecture/design.md`](architecture/design.md)                                                                      |
| Single-card streaming architecture and Feishu validation | [`architecture/streaming-card.md`](architecture/streaming-card.md)                                                      |
| New agent integration template                           | [`guides/add-new-agent.md`](guides/add-new-agent.md)                                                                    |
| Codex configuration card guide                           | [`guides/codex-config.md`](guides/codex-config.md)                                                                      |
| Feishu CardKit 2.0 component reference                   | [Official Feishu docs](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview) |
| Getting started                                          | [`getting-started.md`](getting-started.md)                                                                              |
