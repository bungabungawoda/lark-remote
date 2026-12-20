[简体中文](../../zh/architecture/design.md) | English

# lark-remote Design Document

Bridges Feishu private chat messages to local coding agent CLIs (Claude Code / Codex / opencode / pi / Kimi / DSH / CodeBuddy / Qoder). When a user sends a message or `/command`, the program passes the message to the agent process, reads the event stream, and updates thinking / text / tool summaries in real time on a single Feishu card. All Feishu I/O is handled by the program; it does not modify the agent's system prompt and only supports p2p private chat, single user. This document uses Claude Code as the primary example; the other agents share the same skeleton, differing only in each runner's protocol adapter.

---

## 1. Prerequisites

**Feishu custom app**: Enable bot capability, subscribe to `im.message.receive_v1` and `card.action.trigger` events, select "Long Connection" (WebSocket, no public URL required) as the subscription method. Requires at least the `im:message` permission.

**Claude Code CLI**: Installed locally with one login completed in the terminal (`claude` -> browser OAuth). lark-remote does not handle OAuth; an unauthenticated first run will cause the claude process to hang.

**Tech stack**: Node.js 20+, TypeScript, `@larksuite/channel` (Feishu WebSocket long connection + message/card API), `axios` (file upload/send and other direct `open-apis/im/v1/*` REST calls), `zod` + `yaml` (configuration).

---

## 2. Architecture

New to the project? Read [how-it-works.md](how-it-works.md) first for a plain-language overview; this section targets contributors.

```mermaid
flowchart TD
    feishu["Feishu Server"] -- "WebSocket long connection<br/>(@larksuite/channel SDK)" --> lock["InstanceLock<br/>one main process per configDir"]
    lock --> connector["FeishuConnector<br/>receives p2p message + cardAction<br/>sends cards / updates cards / files"]
    connector --> contact["StartupContact<br/>records most recent private chat; sends startup notification"]
    contact --> bridge["Bridge<br/>normal messages via work queue (per-cwd lanes)<br/>stop via control lane; non-command messages → forwardToClaude"]
    bridge -- "getRunner()" --> registry["AgentRegistry<br/>(agent runner registry)"]
    bridge -- "completion notification card" --> readers["SessionReaderRegistry<br/>(per-agent session file readers)"]
    bridge --> runner["ClaudeRunner and per-agent runners<br/>long-lived interactive sessions / ACP / app-server / HTTP+WS<br/>emit unified AgentEvent stream"]
    bridge --> cardsession["RunCardSession<br/>RunState reduce → CardKit 2.0 render → patch original message"]
    cardsession --> connector
```

- `CommandRouter`: `/`-prefixed → built-in handler; otherwise delegate to `bridge.forwardToClaude`. Session reads always go through `SessionReaderRegistry`, never a direct import of one agent's sessions implementation.
- `src/wiring/runners.ts`: composition root that builds runner factories and session readers from `AGENT_KINDS`; `src/index.ts` handles CLI/config/singleton lock/warmers and constructs Bridge/Router for the Feishu connection.
- `ClaudeRunner` (Claude as the example): long-lived interactive session (`ClaudeSession`), stream-json bidirectional channel, `control_request` → `ApprovalCoordinator` → approval area, yields `AgentEvent`. The other agents share the same skeleton, differing only in each runner's protocol adapter.
- All Feishu I/O goes through `FeishuConnector`; card updates land on the same card via `RunCardSession`'s `streamCard()` / `updateCard()`.

---

## 3. Claude Process Invocation (Long-Lived Interactive Mode)

`ClaudeRunner` uses a **long-lived interactive session**: one long-lived process per workspace; stdout is the stream-json event stream, stdin is a bidirectional JSON control channel (`--input-format stream-json`). Each user message = write one `user` event + consume events until this turn's `result`; the process stays alive between turns and is stopped on `/stop`, `/new`, `/cd`, session-level idle reclamation (`claude.idleTtlMinutes`, default 30 minutes), or lark-remote exit via `Terminator` (posix negative-PID group kill / win32 taskkill tree kill); the next message resumes with the SessionStore sessionId via `--resume`. Process orchestration (pid file, killOrphan identity check, heartbeat, exit dispatch) is reused by `ClaudeSession` inheriting `SpawningRunner`; `ClaudeRunner` is a thin workspace-lifetime wrapper.

```bash
claude \
  --output-format stream-json \
  --input-format stream-json \
  --permission-prompt-tool stdio \
  --replay-user-messages \
  --verbose \
  [--permission-mode <acceptEdits|auto|bypassPermissions|manual|dontAsk|plan>] \
  [--resume <session_id>] \
  [--model <model>] \
  [--settings <settings_json_path>]
```

- `--verbose`: **Must be included**, otherwise JSONL will not contain `thinking` blocks
- `--permission-prompt-tool stdio`: sends permission checks to stdout as `control_request` (subtype `can_use_tool`) and receives `control_response` on stdin — a field-proven path (a hidden Claude Code SDK parameter not shown by `claude --help`; `stdio` is a reserved value, any other value is treated as an MCP tool name to call)
- `--replay-user-messages`: echoes user messages back to stdout (`isReplay`), so the protocol layer can confirm the message was received
- `--permission-mode`: default `auto` (low-risk actions run, high-risk actions ask for approval); `bypassPermissions` can still be chosen explicitly (no approval card). The config value `default` is **not** a CLI value (not among `claude --help` choices); it means "omit the flag" and let the CLI decide the default mode; the conversion happens in `runner/claude/session.ts` when assembling arguments
- `--settings`: Optional, specifies the Claude configuration file (passed via CLI argument `--settings`, or auto-detected from `CLAUDE_SETTINGS_PATH` environment variable / `~/.claude/settings.json`)
- `cwd`: Passed via spawn's `cwd` option, not written into the prompt

**Interactive approval flow**: `control_request` (tool call / AskUserQuestion) → the runner translates it to `approval_requested` → lark-remote `ApprovalCoordinator` → approval area at the bottom of the run card (Allow / Deny / Allow all; AskUserQuestion renders as an option card) → user decision → `control_response` written back. The bridge-level idle watchdog is paused while an approval is pending; `claude.approvalTimeoutMs` (default 5 minutes) auto-sends cancel (deny + interrupt the turn) on timeout, with the terminal state showing "approval timed out, auto-cancelled".

**ExitPlanMode plan approval**: the full plan text plus plan file path are shown on the approval card (sources in fallback order: input.plan → input.planFilePath file read → plans paths tracked by in-session Write/Edit). Decisions align with the TUI interactions: approve and run (allow) / approve and auto-approve (allow + session-level autoApprove) / deny with feedback (deny + message, stays in plan mode) / approve with edits (allow + `updatedInput.plan`, triggering Claude-side `planWasEdited`) / deny. Feedback typed into the `approval.planFeedback` input flows back to the coordinator; feedback-type buttons are reused.

**result event semantics**: subtype `compact`/`compaction` is a mid-turn compaction (not an end); other subtypes are turn-terminal states. `--resume` first replays the previous turn's old result (earlier than `system/init`), which the protocol layer drops. Verified against real claude: in long-lived mode no stdout events follow the result (background task completion is silent), so result = the run card's terminal state — no need to wait for process exit like the old `-p` flow.

**JSONL event types (one JSON per line):**

```
{ type:'system',    subtype:'init',    session_id, cwd, model }
{ type:'assistant', message:{ content:[
    { type:'thinking', thinking:'...' },
    { type:'text',     text:'...' },
    { type:'tool_use', id, name, input }
  ]}}
{ type:'user',      message:{ content:[
    { type:'tool_result', tool_use_id, content, is_error }
  ]}}
{ type:'result',    subtype:'success'|'error', session_id, usage }
```

Within a single run, assistant -> user (tool_result) -> assistant can loop for multiple turns.

---

## 4. Session Management

In-memory Map, keyed by userId (open_id):

```typescript
interface SessionEntry {
  sessions: Map<AgentKind, string>; // one sessionId per agent
  previousSessions: Map<AgentKind, string>; // parked session when switching away (restored after `/config` agent switch)
  arrivalSessions: Map<AgentKind, string>; // arrival baseline: the sessionId the user last received when switching to this agent
  sessionCwds: Map<AgentKind, string>; // session actual cwd (system.init event.cwd; only claude may differ from cwd)
  cwd: string; // controlled working directory (realpath)
}
const sessions = new Map<string, SessionEntry>();
```

- When `system.init` arrives, only `sessionId` and `sessionCwds[agent]` (the session's actual directory) are synced; `cwd` (the controlled working directory) retains the value passed when lark-remote spawned Claude and **is never overwritten by `event.cwd`**; if Claude reports a cwd mismatch (e.g., after `EnterWorktree` relocate on resume), only log INFO, and `/s` displays "session directory" when they differ
- Next message includes `--resume sessionId`
- `/new` only clears `sessionId` + `sessionCwds`, keeping the current `cwd`
- `/cd` and `/ws use` **must clear sessionId** (see pitfall §9.1)
- When `/config` switches `defaultAgent`: the old agent's sessionId is parked in `previousSessions`, the new agent restores from its `arrivalSessions` baseline; switching back restores the parked session
- `<configDir>/last-session.json` persists all 5 fields; a missing one of the four session fields (sessions/previousSessions/arrivalSessions/sessionCwds) is treated as corrupt and skipped, while **cwd may be absent** (a brand-new user who switches agents before any `/cd` has parked sessions persisted with cwd still unset — the record must not be dropped, r7 migration semantics); lark-remote restart restores cwd + last-used sessionId

---

## 5. Command List

Full command usage (parameter details and examples) see `docs/en/usage.md` §5; list only:

| Command                          | Behavior                                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/new`                           | Clear session (keep cwd)                                                                                                                                                     |
| `/cd <path>`                     | Switch cwd, clear session                                                                                                                                                    |
| `/ls [dir\|file]`                | Pop up directory/file card; click directory to switch, click file under 30MB to send to Feishu; >30 items paginated                                                          |
| `/download <path>` `/d`          | Send the given file straight to Feishu (30MB cap)                                                                                                                            |
| `/ws save/use/remove`            | Named directory alias management (`/ws` defaults to list)                                                                                                                    |
| `/resume [list\|id]`             | List/switch current agent's sessions (`/resume [agent] [N]` two-argument form, N clamped to [1,5] as page size); list paginated (`resume.page` callback for page navigation) |
| `/active`                        | List in-progress tasks (Agent + Bash) in this process's memory                                                                                                               |
| `/status`                        | Show cwd, session_id, model, process status                                                                                                                                  |
| `/stop`                          | SIGTERM then immediately SIGKILL (no grace wait)                                                                                                                             |
| `/ps`                            | Whether a process is running                                                                                                                                                 |
| `/help`                          | Command list                                                                                                                                                                 |
| `/exit`                          | Exit lark-remote (alias `/quit`)                                                                                                                                             |
| `/restart`                       | In-place self-restart lark-remote: spawn detached successor → old process releases instance lock and exits                                                                   |
| `/update` `/u`                   | Check npm for the latest version and self-update (`/update check` only checks)                                                                                               |
| `/clone [name]`                  | Clone the config into a new directory and create a new Feishu app by QR scan; binds and launches the new instance on success                                                 |
| `/config get\|set`               | Query/modify runtime config (card interaction, agent-aware fields)                                                                                                           |
| `/order save\|list\|edit\|alias` | Save, list, or edit frequent prompts (aliases and usage stats preserved; `$name` expansion)                                                                                  |
| `!<cmd>`                         | Execute bash command with streaming output to card (bypasses serial queue)                                                                                                   |

### 5.1 ACP Capability Gating

The runner parses the `agentCapabilities` returned by `initialize` into a capability snapshot (`src/runner/common/acp/capabilities.ts`). Integration is divided by request direction:

- **Server-initiated (agent → client)**: supported directly. Approvals, questions, and command/config/compaction notifications are requested or pushed by the server; the client only responds and renders them, without adding a user command.
- **Client-initiated (client → server)**: not connected by default. `session/list|fork|close|delete` and `authenticate/logout` must be called by the bridge. Confirm support and the intended interaction with the user before exposing them; they are currently unimplemented and have no user command.

Each optional call is gated on its advertised capability:

| Capability | Landing point | Gate |
|---|---|---|
| `sessionCapabilities.resume` | Use `session/resume` when a sessionId exists | Same retry policy as `session/new` |
| `sessionCapabilities.list/close/delete/fork` | Not connected (client-initiated) | Confirm with the user before adding |
| `sessionCapabilities.additionalDirectories` | `additionalDirectories` on `session/new\|resume` | Ignore with a debug log when configured but not advertised |
| `promptCapabilities.image` | Inbound image → `{type:'image'}` content block | Text `<attachments>` blocks are always retained |
| `promptCapabilities.embeddedContext` | Non-image attachment → `{type:'resource_link'}` | Same as above |
| `authMethods` / `auth.logout` | Capability snapshot logging only | Does not trigger authentication |
| `available_commands_update` | Allowlisted `/command` forwarding | Only command names explicitly advertised by the agent |
| `compaction_update` / `child-session-updates` | Card notice + child-session tool panel | Corresponding frames are not requested unless advertised |

Declarations outside the capability table are intentionally not connected: `mcpCapabilities.*` (this project does not use MCP), `loadSession` (would replay history as a new turn), and `_meta.steering` (conflicts with the bridge's serial queue). CodeBuddy's `multitaskSupport` and `metaPromptSupport` are Web UI product settings that the client cannot toggle.

---

## 6. Card Interaction

### 6.1 `/ls` Card Construction (CardKit 2.0)

Uses **CardKit 2.0** format — interactive components are attached directly to `body.elements`, callbacks use `behaviors:[{type:"callback", value:{cmd,key}}]`, and the channel SDK reads from `action.formValue`/`action.option`, no `includeRawEvent` needed.

```json
{
  "schema": "2.0",
  "header": { "title": { "tag": "plain_text", "content": "📂 /path/to/cwd" } },
  "body": {
    "elements": [
      { "tag": "div", "text": { "tag": "lark_md", "content": "`/path/to/cwd`\n共 N 个子目录" } },
      { "tag": "hr" },
      { "tag": "div", "text": { "tag": "lark_md", "content": "**A**" } },
      {
        "tag": "button",
        "text": { "tag": "plain_text", "content": "apple" },
        "type": "default",
        "behaviors": [
          { "type": "callback", "value": { "cmd": "ls.switch", "path": "/absolute/path/to/apple" } }
        ]
      }
    ]
  }
}
```

Subdirectories and files are bucketed by first character (A-Z / `0-9` / `#`), with a lark_md heading before each bucket, and each button within the bucket laid flat in `body.elements` (wrapping in `action` container is forbidden — it triggers error 200861). Browse subdirectory buttons use `{ cmd: "ls.browse" }` (browsing doesn't switch cwd, refreshes the card in place), "switch" buttons use `{ cmd: "ls.switch" }` (existence check then switches cwd), file buttons use `{ cmd: "ls.file" }`. When a file is clicked, the router first verifies the target exists, is a file, and does not exceed 30MB, then the connector uploads and sends it to the current Feishu private chat. Regular files uploaded to `im/v1/files` use `file_type` of `stream`, and when sending via `im/v1/messages`, `receive_id_type` is `chat_id`.

### 6.2 cardAction Event Handling

After receiving a card click, extract the payload from `action.action.value`:

```typescript
channel.on('cardAction', async (action) => {
  const value = action.action.value as {
    cmd: string;
    path?: string;
    name?: string;
    sessionId?: string;
  };
  if (value.cmd === 'ls.switch') {
    // Security check then switch cwd
  } else if (value.cmd === 'ls.browse') {
    // Browse directory (don't switch cwd, refresh card in place)
  } else if (value.cmd === 'ws.use') {
    // Execute /ws use <name>
  } else if (value.cmd === 'resume.use') {
    // Execute /resume <sessionId>
  } else if (value.cmd === 'resume.page') {
    // /resume list pagination (value: { agent, offset, pageSize }, updateCardInPlace)
  }
});
```

### 6.3 CardKit 2.0 Is the Only Standard

This project uses CardKit 2.0 exclusively (no 1.x code paths remain). 2.0 card constraints:

- Interactive components (button/select_static/input) **attach directly to body.elements**, wrapping in `action` container is forbidden
- Callbacks uniformly use `behaviors:[{type:"callback",value:{cmd,key}}]`
- Streaming output doesn't need tabs; content is arranged inline
- SDK 0.3.0+ reads payload from `action.action.value`, select selection from `action.option`, input value from `action.formValue` (the `input_value` sent on input submission is dropped by the normalizer — read from `action.raw.action.input_value` with `includeRawEvent: true`)

### 6.4 `/ws` Card

Uses CardKit 2.0, two buttons per alias; the list paginates by `WS_PAGE_SIZE` (15 entries per page), and when there is more than one page a pagination bar is shown at the bottom (`ws.page` refreshes in place). 15 rows + header + pagination bar count 80 elements, below Feishu's measured limit of 99 (criteria and measurements in `docs/zh/cardkit-layout.md` "card element total limit"; exceeding it reports `230099/11310`). Remove buttons carry an `offset` so the list stays on the current page after refresh.

```json
{ "cmd": "ws.use",    "name": "proj-a" }
{ "cmd": "ws.remove", "name": "proj-a", "offset": 0 }
{ "cmd": "ws.page",   "offset": 15 }
```

### 6.5 Claude Run Card

Each Claude run creates only one CardKit 2.0 card on the normal path. `channel.stream` sends the initial card first, then patches the entire card via `message_id`. During the run, thinking, main text, tool summaries, status line, and stop button are displayed; on terminal state, the header changes and the buttons are removed, while **the status line stays**: the elapsed time freezes and DSH's step/context projections show the final snapshot from that run. The status line is a **single-row single `div`** (`⏱ 12s · 🧰 532 steps · 📊 ~36%`, `notation` font size): on narrow phone screens a `column_set`'s auto column squeezes "running" into vertical stacking — the column width is decided by the peer and the server cannot control it, so the status line never uses column layouts; see `docs/zh/cardkit-layout.md`'s "narrow-screen first" section.

The stop button payload is `{ "cmd": "stop", "runId": "<uuid>" }`. The entry point must validate `operator.openId + chatId` and bypass the normal work queue, otherwise the stop would be queued behind the current run and unable to interrupt it. Bridge matches the runId first. If that value is missing or stale, it accepts the card callback's `messageId` only when that message identifies the current active run card. Historical cards and other cards such as `/active` cannot use this fallback to stop a newer run.

---

## 7. Output Formatting

Claude conversation output is constructed as a CardKit 2.0 card by `RunState` and `renderRunCard`:

- thinking, text, tool use/result are reduced in JSONL order, preserving event `timestamp`;
- When live `stream-json` events lack a timestamp, `createJSONLStream` fills in the event arrival time;
- Card timestamps are uniformly displayed in local time `YYYY-MM-DD HH:mm`;
- Thinking, text, tool use and tool result are always shown;
- Long content uses sliding window, truncation, tool folding, `collapsible_panel` visual folding, and UTF-8 byte budget;
- The card is a lossy progress summary; the complete transcript is not currently persisted;
- SDK applies throttle and FIFO UpdateQueue for patches;
- result.success / result.error → finalizing (not a terminal state, CLI may still be waiting for background tasks);
  After the CLI process exits, lark-remote's finally block transitions to done/error; non-zero exit or exhaustion without result → error;
- The normal path no longer sends multiple markdown/text messages, nor does it send an end separator.

---

## 8. Configuration

```yaml
feishu:
  appId: cli_xxx
  appSecret: xxx

# Default agent display order (/config card; single source: DEFAULT_AGENT_ORDER in
# src/router/config/index.ts): codex → claude → opencode → pi → kimi → dsh → codebuddy → qoder;
# agents known to be uninstalled (CLI not on PATH) sort last. defaultAgent decides which
# agent lark-remote spawns and which agent name the run card header displays
defaultAgent: claude

claude:
  model: claude-opus-4-8
  effort: medium # low | medium | high | xhigh | max
  permissionMode: auto # Claude official --permission-mode: default | acceptEdits | auto | bypassPermissions | manual | dontAsk | plan (switchable via /config card)
  approvalTimeoutMs: 300000 # approval timeout (ms), default 5 minutes
  idleTtlMinutes: 30 # session-level idle reclamation (minutes), 0 = disabled
  stopGraceMs: 5000

agents:
  codex:
    approvalPolicy: on-request # Codex official AskForApproval: untrusted | on-request | never (default on-request)
    sandbox: workspace-write # Codex official SandboxMode: read-only | workspace-write | danger-full-access (default workspace-write)
    appServer: # app-server connection parameters
      binary: codex
      requestTimeoutMs: 60000
      idleTtlMs: 1800000
      turnIdleTimeoutMinutes: 10
  kimi:
    permissionMode: manual # manual | auto | yolo (pure ACP mode: persistent kimi acp connection, approval + compact supported)
    acp: # acp connection parameters
      binary: kimi
      requestTimeoutMs: 60000
      idleTtlMs: 1800000
      turnIdleTimeoutMinutes: 10
  dsh: # DSH (DeepSeek Harness) Web Host direct connection (HTTP+WS, machine-wide shared process)
    host: http://127.0.0.1:3080 # local DSH Web Host address
    manageProcess: true # started detached by lark-remote when not running
    dshHome: '' # optional: DSH_HOME
    dshCommand: dsh # optional: dsh executable
    startTimeoutMs: 30000 # port + session service readiness wait cap
    token: '' # YAML-only fallback: token in the dsh web launch URL; not shown on the /config card
    credentialsFile: '' # optional: DSH credentials file, default $DSH_HOME/.credentials.yaml
    agentPreset: '' # empty = follow the server default; fixed once the session is created
    permissionPreset: '' # permission preset (sandbox + approval policy); empty = no intervention
    provider: '' # DSH provider route; empty = legacy-compatible deepseek-official
    model: '' # empty = the provider's default model
    reasoningEffort: '' # empty = the model's default tier

logging:
  level: info # debug | info | warn | error

idle:
  watchdogMinutes: 15 # 0 disables the idle watchdog
```

When `feishu.appId`/`appSecret` is not detected on first launch: interactive terminal (both stdin/stdout are TTY) goes through the scan-to-create wizard (`src/config/wizard.ts`, calling `@larksuite/channel`'s `registerApp`), which prints a QR code in the terminal; the user scans it with the Feishu App to create the app, and the returned `client_id`/`client_secret` is written back to the config file before continuing startup; non-interactive environments (no TTY) fall through to `loadConfig` which generates a template and exits.

QR rendering lives in `src/config/qr.ts`: one module matrix, two renderers — full blocks (two `█` per module, Windows-safe) and half blocks (two QR rows per text row, compact). Windows only gets full blocks (half blocks' `▀`/`▄` usually render wrong in Windows console fonts, which is why the printed symbol cannot be scanned); POSIX falls back to half blocks when full blocks do not fit. Both renderers emit the 4-module quiet zone the QR spec requires (the previous `qrcode-terminal` half-block output had none). When the terminal cannot fit a whole symbol — or always on Windows — the wizard writes the symbol to `<configDir>/qr-code.gif` and prints the path, and removes it when the scan finishes or the process exits.

The full semantics of the `codex.appServer` and approval/sandbox fields live in [`docs/en/guides/codex-config.md`](../guides/codex-config.md); `kimi`'s permissionMode/acp fields in [`docs/en/usage.md`](../usage.md); and `dsh`'s `host`/`token`/`credentialsFile`/`agentPreset`/`permissionPreset`/`provider`/`model`/`reasoningEffort` fields — including the `manageProcess`/`dshHome`/`dshCommand`/`startTimeoutMs` process keys this section assumes — in [`docs/en/usage.md`](../usage.md). The `agents.*` fields for CodeBuddy / Qoder / opencode / pi are not repeated here; the full YAML lives in [`docs/en/usage.md`](../usage.md) §3, and the agent roster's single source is `AGENT_KINDS` in `src/agent-kinds.ts`.

DSH's launch token is generated randomly per process and dies with the restart, while its browser signing secret is persisted in the `client-connection/browser-session` record of `$DSH_HOME/.credentials.yaml`. lark-remote reads that file on every request by default and mints a short-lived v1 cookie from it. DSH's `/api` admission accepts the v1 cookie (it is a shared browser peer), so after an external `dsh web` restart a request that failed still recovers on the next attempt using the same signing secret; `token` is only a fallback for when the credentials file cannot be read. DSH's convention requires the file to be mode `0600`, lark-remote only reads it, and neither the secret nor the minted cookie is ever logged.

DSH approvals differ from the other agents: `session/follow` only carries the durable audit events `approval/asked` / `approval/decided`, while the one an answer can actually go to is a separate `$events` waterfall (`approval/request`) on `/api/remote.mux`. lark-remote uses `approvalId` as the stable Feishu-card requestId, links the waterfall's `eventId` + `clientId` through `callId`, and writes `allowed-once` / `rejected` back over `$events/result`. A waterfall belonging to another session must be delegated with `next`, otherwise it blocks approvals in other workspaces. The permission preset is applied once via `commands/execute` running `/permission <preset>`, and a failure is fail-closed (no prompt is sent).

DSH's `ask_user_question` rides the same `$events` channel but under the `user-questions/request` event name, and it has no durable audit event: the `eventId` becomes the Feishu card's requestId directly, and the question renders in the run card's question area (options / Other / multi-select submit / skip). Answers are re-encoded per question `id` as `{answers:[{id, selected, custom?}]}` and written back through `$events/result`; free text outside the listed options follows the DSH Web UI's semantics — `selected: []` plus `custom` — and skipping returns a batch whose `selected` lists are empty for every question. A question may carry a `detail` body (plan-review questions use it to hold the whole plan), which the question area renders as a collapsed panel under a byte budget — otherwise the user would be approving without ever seeing the plan. A `multiSelect` with no options renders as a free-text question, because there is nothing to tick on the card and the coordinator's `answerCustom` rejects multi-select. After 30 minutes without an answer (`DSH_QUESTION_TIMEOUT_MS`) only this leg returns `next` — no `session/cancel` — so the DSH Web UI can still be answered and the idle quiet window (`idle.watchdogMinutes`) remains the backstop; the card then keeps a "can still be answered in the DSH Web UI" hint, driven by `ApprovalView.expiredHint` so the renderer does not hard-code agent semantics. If the Web UI answers first, or the question times out there, the Host pushes a `cancel` frame that removes the question area from the Feishu card. When `$events` reconnects, the same waterfall is re-posted: the runner overrides `clientId`, and the coordinator restarts its timing and replays the answers it already recorded into the new view (`reapplyRecordedAnswers`) — otherwise the ticks shown on the card would not match what is about to be submitted. A batch that cannot be relayed safely (malformed fields, or duplicated question text — the coordinator keys answers by question text) returns `next`, and so does a question marked `wait.timed`: the timed variant settles on its own foreground deadline, the card's window does not line up with it, and the Web UI's countdown is the more reliable surface. Once a timed question's deadline passes the session enters `continued`, which only `userQuestions/answer` can answer; lark-remote has not wired that path — a known limitation (the `standard` preset uses the legacy blocking variant, which never goes down this path).

The `session/follow` reconnect snapshot is **message-aligned** (the host's paginate counts only user/assistant messages; tool events ride along inside their message group — verified against the DSH host source): when the backlog accumulated during a disconnect exceeds the snapshot budget (200 messages), the snapshot's first record lands past `lastSeq`, and the gap is backfilled by paging backwards through `session/page`'s `throughSeq` cursor (`replaySnapshotGap`, best-effort, capped at 20 pages × 200 messages). The durable event order is `agent/inbox/spliced` (submission) → `turn/start` → `user/message` (appended when the step claims the batch); the event probe reports `unknown` — not `closed` — for a trailing `user/message`, because it sits one full LLM round-trip away from the next durable event and compaction checkpoints also append `user/message` outside turns, so both open and closed could be wrong.

DSH compaction goes through `commands/execute` sending `/compact` (`dsh-command-compact`: no arguments, idle-only) and **must not** go through `session/prompt`, which would hand the text to the model as an ordinary user message. That RPC returns only after compaction finishes, so `DshRunner.runCompact` disables the unary timeout — `/stop` and the card's idle watchdog are the backstops. Compaction produces no turn events, so the runner synthesizes the card's terminal state; DSH also offers neither claude's `compact_boundary` nor codex's `compacted` event, so the session reader can only see the pre-compaction last sample — the compact card therefore shows no usage block (it would repeat the previous run card verbatim and read as post-compaction numbers). Each agent's compact capability is declared from a single source in `runner/types.ts` (`COMPACT_CAPABILITY`, whose key set is `AgentKind` — a missing entry fails the build); the bridge gates on "declared _and_ the runner implements it", and that declaration-versus-implementation match is covered by the matrix case in the runner structure test.

DSH's stop is not "kill a local child process": the turn runs inside the shared `dsh web` host, so exiting the bridge never takes it along. `DshRunner.stop` has two legs — while the prompt has not yet been claimed by a turn, it is withdrawn from the Host inbox by its `source.rpcId` (`session/updateQueue`), because `session/cancel`'s `keepInbox` would otherwise leave it to start a turn nobody subscribes to; once claimed, `session/cancel` is sent and then confirmed by polling `session/list.running`. Cancel is session-scoped and only answers `accepted`, so when confirmation is impossible the runner returns `unconfirmed` and the card or command says the turn may still be running in the background instead of falsely reporting it stopped. Until that withdraw/cancel has landed and been confirmed (the cancel path also waits for the session to report idle, including a possible second cancel retry), the next prompt is held by a gate inside the runner (`pendingStopGate`) — otherwise a session-level cancel could strike the new turn. The process-exit path re-issues the cancel through the same bounded synchronous curl transport the session reader uses, and every prompt's in-flight identity is also written to `<configDir>/dsh-inflight.json`; the next startup reconciles what is left: a still-pending prompt is cleared from the host inbox, and a session that still reports an open turn is surfaced to its owner once without being cancelled — that turn may belong to the DSH Web UI.

---

## 9. Known Pitfalls

### 9.1 `/cd` Must Clear session_id

`claude --resume <session_id>` restores the context from Claude's memory (including the old cwd). If `session_id` is not cleared after `/cd`, Claude's remembered directory and the actual spawn cwd will be inconsistent, causing file read/write errors. Both `/cd` and `/ws use` must clear session_id.

`/cd` path resolution must expand `~` first: `path.resolve` does not recognize `~`, and passing `~/projects` directly would be treated as a relative path, resulting in `<lark-remote process.cwd()>/~/projects` (e.g., `<repo>/~/projects`). `cmdCd` uses `path.join(os.homedir(), target.slice(1))` to preprocess `~`-prefixed input.

### 9.2 Missing `--verbose` Causes No Thinking Output

`--output-format stream-json` does not output thinking blocks by default; `--verbose` must also be included. Additionally, the model must support extended thinking (`claude-haiku-4-5` has no thinking).

### 9.3 Claude First Run Requires OAuth

`claude` (print/interactive mode) triggers interactive browser OAuth when not logged in; without a TTY the process hangs or exits with an error. lark-remote cannot perform this step on behalf of the user — if OAuth is incomplete on first launch, it will be logged and the user must run `claude` in the terminal manually to complete login.

### 9.4 JSONL Last Line May Lack Newline

When claude exits abnormally, the last chunk of stdout data may lack a trailing `\n`, and `readline` would drop that line. Use manual buffer handling: split by `\n` in the `data` event, store the last segment as `partialLine`, and manually flush on `stdout 'close'`.

### 9.5 Feishu Rate Limiting (Error Codes 99991400 / 230020)

New message sending is approximately 5 req/s. `sendWithRetry` retries once after sleeping 200ms for retryable errors: SDK's `rate_limited` (HTTP 429, SDK has built-in backoff retry, this is just a fallback), and Feishu business codes 99991400/99991401 (frequency control) — the latter are classified as `permission_denied` by `@larksuite/channel@0.7.1`'s `classifyError`, and the SDK fail-fasts on `permission_denied`. `shouldRetrySendError` must identify them from the `cause` chain (`cause.response.data.code`) to prevent the rate-limit retry path from dying. Regular `permission_denied` (e.g., missing scope) is not retried. Run card patches are controlled by the channel SDK's throttle + FIFO UpdateQueue; thinking and tool use/result are always rendered; update volume is bounded by the throttle and the lossy window.

Single-message card updates have a separate 230020 limit (`Update the single messages too frequently`): streaming cards coalesce updates at 250ms by default (≤4 updates/s), below Feishu's roughly 5 updates/s per-message limit. `patchWithRetry` retries HTTP 400 + `response.data.code=230020` with 1s/2s/4s backoff before the upper layer falls back to a new card. The 230020 path is scoped to `message.patch` and does not widen the shared `isRetryableDeliveryError` used by reactions.

### 9.6 Serial Message Processing

Concurrently processing multiple messages would cause multiple claude processes to compete for sessions and Feishu replies to arrive out of order. `Bridge.enqueue` uses a Promise chain to guarantee serial processing of normal messages and normal cardActions:

```typescript
// src/bridge/index.ts
enqueue(task: () => Promise<void>): void {
  this.queue = this.queue
    .then(() => task())
    .catch((err) => getLogger().error('[lark-remote] queue task error:', err));
}
```

`/stop` and stop cardAction are control operations that must bypass this Promise chain and call `Bridge.interruptCurrentRun()` directly. The active run stores runId/userId/chatId to prevent stale cards or other sessions from terminating the current run.

When there is no local activeRun (a restored session, a previous bridge instance, or a turn started by the DSH Web UI), `/stop` and the resume card's "Stop" button instead go by sessionId through `HostTurnStop`: they take only the session pointed at by the current cwd/session or the card, call `DshRunner.cancelHostTurn()` (`session/cancel` + `openTurnState` idle check), and never scan activeRuns. After a goal turn is cancelled, the DSH goal-round-driver sets the goal to `paused` (non-goal turns get disarmed), so stop is not immediately resumed by the next round.

**Lanes share the same source as execution cwd**: Lane keys are partitioned by the `sessionStore` cwd at enqueue time, while slash commands like `/cd`, `/ws use`, `ls.switch` bypass the queue and immediately modify cwd. If `forwardToClaude` re-resolves cwd at execution time, a race condition occurs where two parallel lanes both resolve to the new cwd — the first occupies `activeRuns`, the second gets busy-dropped, and the queued message is silently lost. Fix: the `src/message-handlers.ts` enqueue closure passes the `workspace` at enqueue time as `cwdOverride` explicitly to `router.handle` → `bridge.forwardToClaude`; at execution time, the lane takes precedence (empty string falls back to `resolveCwd`). `finalizeRun` cleanup (`activeRuns.delete` + runner slot reclaim) executes in the `try/finally`'s finally block (review): even if `renderRunCard` throws during finalization, it must not leave a permanently busy workspace.

**Three hardenings landed in the same batch**:

- Completion notification card: `sendCompletionNotificationCard` reads session content with `maxEvents: 5`, sends via `sendResult` (with `enforceCardBudget` as fallback), no longer directly calls the connector — long session cards will no longer exceed 28KB and be silently rejected by Feishu. When the notification belongs to the current session, the "Switch to this session" button becomes "✓ Current session" and is disabled, so clicking it cannot spawn a duplicate resume card.
- Bash `!` process: `BashProcessRunner` registers to the process-level exit dispatcher during the process's lifetime (same source as the agent runners); on `/restart`/SIGTERM, it group-kills bash and its child processes; on `run()` completion it unregisters — `!sleep 3600` will no longer become orphaned.
- Caching: session read caching uniformly uses "TTL based on cache write time + bounded LRU/FIFO".

### 9.7 `/ls` Switch Target: Aligned with Browse, No Subtree Restriction

`ls.switch` (switch cwd) is aligned with `ls.browse`/`ls.file`, only verifying "target exists and is a directory", no longer requiring the target to be an **any-depth descendant** or **parent directory** of cwd. Reasons:

1. **Sibling handlers already have equivalent capability**: `ls.browse` can browse any directory, `ls.file` can upload any file <=30MB. An attacker who passes owner authentication doesn't need `ls.switch` to achieve equal or greater harm.
2. **The real boundary is owner authentication** (`src/binder.ts`): both messages and card callbacks are strongly validated against a single owner openId (`handleCardAction` in `src/message-handlers.ts` calls `binder.isOwner`); subtree validation is redundant defense-in-depth.

```typescript
// handleLsSwitch validation logic (src/router/index.ts):
const resolvedTarget = path.resolve(targetPath);
if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isDirectory()) {
  return `Invalid path: ${resolvedTarget}`;
}
const canonical = fs.realpathSync(resolvedTarget); // cwd stored in canonical form
this.sessionStore.setCwd(ctx.userId, canonical);
```

### 9.8 Feishu Duplicate Delivery and cardAction Deduplication

Feishu WebSocket provides at-least-once delivery; the same event may be pushed multiple times. SDK `@larksuite/channel`'s `safety.dedup` (`SeenCache`: in-memory LRU + injectable long-term cache) handles deduplication: `pushMessage` uses `msg.messageId`, `pushAction` uses `card:{messageId}:{operator.openId}:{actionId}` as the seenCache key; duplicates arriving within the TTL are silently dropped. The project configures `dedup.ttl = DEDUP_TTL_MS` (300ms) in `src/connector/index.ts`.

**cardAction dedup design flaw**: `actionId = tag|name|option|JSON.stringify(value)`, which **does not include timestamp/event sequence/messageId**. When the same user clicks the same button on the same card, all three segments of the eventId are identical → the second click is treated as a duplicate by seenCache and dropped, and the handler is not executed.

**High-risk scenario for in-place card updates**: `updateCardInPlace` does not send a new card; the user always operates on the same card. Fixed-value callback buttons (e.g. the config save button, run-card action buttons) keep the same callback value. When a user clicks the same button twice in succession:

- First click: eventId not in cache → callback runs → finally adds eventId to seenCache
- Second click (within TTL): eventId already in cache → **drop duplicate action** → callback does not run, and state stays at the first click's result (e.g. the save button reverting to the old value)

`configActionQueue` (`src/router/index.ts`) serialization cannot help — the dropped event never reaches the router.

**Solution: Reduce `DEDUP_TTL_MS`** (SDK does not support per-event-type configuration; ttl applies globally to message + cardAction). 300ms blocks Feishu's momentary redelivery (<100ms level) while allowing user double-clicks (slow double-clicks are typically >500ms). Trade-off: weakened protection against second-level message redelivery — but Feishu WS does not normally resend during active connections, and reconnection catch-up delays are often >60s which can't be blocked anyway. The serial queue (§9.6) provides fallback protection against concurrency, so the impact is acceptable. SDK default is 12h; the project previously used 60s, both of which would incorrectly suppress double-clicks.

**Dedup risk classification for in-place update logic** (reference for adding new in-place update buttons; use solution 1 — small TTL window dedup — uniformly):

| callback value                                                                                                                   | Risk     | Notes                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Fixed (`config.set`/`config.input`/`config.save`/`new-session`)                                                                  | **High** | Second click being dropped causes stuck state with no recovery within TTL; relies on `DEDUP_TTL_MS` small window to pass through |
| Contains dynamic fields (`stop`→runId, `queue.*`→messageId, `resume.use`→sessionId, `*.cd`→path, `ws.*`→name, `order.*`→orderId) | Low      | Different targets produce different actionIds naturally safe; same-target double-click drop is idempotent and harmless           |

**Guidelines for adding new in-place update buttons**:

1. callback values should include dynamic fields (runId/path/sessionId, etc.) whenever possible, so that different operations naturally have different actionIds;
2. For fixed-value buttons (which inevitably exist), do not increase `DEDUP_TTL_MS` (>500ms may incorrectly suppress slow double-clicks);
3. Buttons requiring idempotent double-clicks (e.g., `order.exec`) — even if solution 1 lets the double-click through, the serial queue/runId validation provides fallback, causing no damage.

**Cannot reproduce in stub connector tests**: Tests call `router.handleCardAction` directly, bypassing the SDK safety layer; stubs don't simulate dedup. Relies on `DEDUP_TTL_MS` constant range assertions (`src/connector/dedup-config.test.ts`) to prevent regression + the documentation constraints in this section.

### 9.9 Process and Singleton

Only one lark-remote main process can run simultaneously per `configDir`. On startup, `InstanceLock` reads
`<configDir>/lark-remote.pid`: if the pid is still alive, it refuses to start; if the pid no longer exists, it
overwrites the stale lock. An existing lock that cannot be read or parsed is treated as held and is not
reclaimed. On process exit, only the lock belonging to the current pid is cleaned up.

When lark-remote crashes, agent child processes become orphans. Every time a runner slot is created for a (workspace, agent) pair (`Bridge.getRunner` → `runner.killOrphan()`), lark-remote reads `<configDir>/<agent>-*.pid` (isolated by workspace), first verifies process identity (`ps -o command=` matching binary to prevent pid-reuse mistaken kills), then sends SIGTERM to the entire process group; on lark-remote exit (`process.on('exit'|'SIGINT'|'SIGTERM')`), it sends SIGTERM+SIGKILL cleanup to the process group and deletes pid files.

### 9.10 workspace.json Write Atomicity

If the process crashes while `/ws save` is writing the file, it could produce truncated JSON. Write to a temporary file then `fs.rename` (atomic operation). On startup, JSON parse failure is treated as an empty store, and the user is notified "corrupted config has been reset".

### 9.11 Log Persistence and Rotation

`src/logger/` singleton `Logger`, **writes only to files, not stdout/stderr**. Logs rotate by local date (auto-switching files at midnight): directory is `<configDir>/logs/YYYY-MM-DD/`, filename is `lark-remote-<pid>.log` (date in directory name, not filename). Log directory is derived from `configDir` (`<configDir>/logs`), not separately configurable. Level is controlled by `logging.level`. Synchronous writes (`fs.appendFileSync`); log volume is small, no buffer flushing needed.

Fatal errors in `config/index.ts` **before** logger initialization (template generation, validation failure, YAML syntax errors) and `config/wizard.ts` scan-code wizard interaction still use `console.*` (stderr/stdout), because the logger is not yet ready; all other modules must use `getLogger()`, and no new `console.*` should be added.

Two **intentional** terminal-UX exemptions: the already-running notice in `src/index.ts` (`InstanceAlreadyRunningError` — stderr redirection depends on how the process was launched, and it must be visible on a direct terminal run, hence a console.error + logger double write) and the `--update` branch (a `--help`-like CLI information mode whose output targets the terminal, not the log).

### 9.12 Claude Idle Watchdog

`Bridge.forwardToClaude` attaches a 15-minute idle timer on the `runner.run()` `for await` loop, resetting on each AgentEvent received. If the claude process has no stdout output for an extended period (typical symptom: process hangs, neither exiting nor producing events), the timer triggers `runner.stop()` and finalizes the original card as idle_timeout. This prevents a single stuck claude from permanently blocking the serial queue in §9.6, which would cause all subsequent messages to queue without processing. Constant `IDLE_TIMEOUT_MS = 15min` is at the top of `src/bridge/index.ts`. Window size is controlled by `config.idle.watchdogMinutes` (default 15, adjustable via the "Idle" tab in the `/config` card); setting to 0 means disabled (the card would still be finalized as idle_timeout, but it would never trigger).

**Difference from `/stop`**: When the watchdog triggers, it calls `runner.stop()` (without `immediate`), still going through the stopGraceMs (default 5s) waiting period for a graceful shutdown. `/stop` calls `runner.stop({ immediate: true })`, issuing SIGKILL immediately after SIGTERM with no grace wait — user-initiated stop never waits. Therefore `stopGraceMs` **only serves the watchdog's automatic finish path**; no user command controls it.

### 9.13 `/active` and `/resume` Session State Determination

`/active` does not scan the filesystem; it only shows active tasks in this lark-remote process's memory. Agent tasks are obtained via `Bridge.getActiveRuns()`, and Bash commands via `Bridge.getActiveBashRuns()`. Only tasks with `terminal` as `running` or `finalizing` are shown; completed tasks (done/error/interrupted) are not displayed. `/resume` and `/cd` / `/ws use` auto-resume cards use `readSessionContent` to read session content after the last user input. Background task state preferentially merges the in-memory `Bridge.getActiveRunFor(cwd)` active run from the current lark-remote process; memory state is only reused when `activeRun.sessionId === sessionId` and terminal is `finalizing`. JSONL serves as fallback: after `result` there is no `permission-mode`, or `system.away_summary` appears at the tail — both display as "finalizing" — but must be combined with mtime freshness check (`STALE_MS = 1h`, same source as `isSessionActive`): a file that hasn't been written to for over 1 hour cannot be from a still-running process. (Any completed normal turn ends with `result` and has no `permission-mode`; mtime gating is used to exclude such stale files.) The card's `stop` button, when `interruptCurrentRun` misses (runId mismatch or already exited), replies via `bridge.sendResult` with "task has ended, no need to stop", rather than silently returning.

If jsonl contains no user messages at all (very old/corrupted), fallback to reading the entire file instead of returning an empty card, to avoid `/resume use` getting a sessionId and then only showing a plain text "session_id has been set" without a history card.

**Usage data source (contextLength / compactCount)**: Context length and compaction count for the run card on completion (done/error/interrupted) are read from jsonl, not from stream-json — Claude CLI's stream-json does not emit `compact_boundary` events (they are only persisted to jsonl: `{"type":"system","subtype":"compact_boundary","compactMetadata":{"postTokens":N}}`), and the `result` event has no context length field. `Bridge.forwardToClaude`'s finish path calls `resolveFinalUsage(sessionId, cwd)`, which goes through `sessionReaderRegistry` to call `readSessionContent` to aggregate all `compact_boundary` events, yielding `compactCount = event count`; `contextLength = max(last compact's postTokens, last turn's complete prompt input+output+cacheRead+cacheCreation)` — postTokens is only accurate right after compaction and becomes stale as the session continues to grow; cache_read is the bulk of the prompt, and omitting it would cause severe underestimation. **Do not accumulate across all turns** (N turns accumulated produces N×context falsely huge values, regression: 55 turns accumulated 3,328,386, actual 79,816). `totalInput/totalOutput` are still accumulated, kept for reference.
The context length at the end of `/resume` uses the same source (`readSessionContent` shares `aggregateSessionUsage`).

`ClaudeRunner.run()` path probes (`src/runner/index.ts`):

- `spawn pid=... binary=... cwd=... sessionId=...` — spawn successful
- `spawn failed: ...` — `proc.once('error')` rejection
- `wrote pid file path=pid` — pid file written
- `sending SIGTERM to pid=...` / `cleaned pid file ...` — stop path
- `non-zero exit code=N stderr=...` — abnormal exit

**spawn-stage heartbeat** (critical): The window between successful spawn and the first line of stdout (approximately 30 seconds, OAuth popup unresponsive, stdio fd misalignment, cwd unreachable) is **not covered by §9.12 idle watchdog** — the watchdog is inside the `for await (runner.run())` loop and only starts after `runner.run` first yields an event. The spawn-stage heartbeat starts a 30-second timer **immediately** after spawn (WARN `spawn stage stalled`), and the timer is cleared when the first line of stdout arrives.

**No automatic stop**: spawn-stage stall typically requires user intervention (re-login OAuth or check cwd); automatic SIGTERM would confuse the user more. After detection, let the user decide `/stop` or `Ctrl+C` to re-login. This differs from §9.12 idle watchdog's automatic stop — the watchdog covers the window where the stream has already started emitting but stops advancing, which usually indicates an orphaned process.

`Bridge.forwardToClaude` path probes (`src/bridge/index.ts`):

- `forward entry userId=... cwd=... sessionId=... message=...`
- `workspace busy, dropping message userId=... cwd=...` — 2nd+ message dropped before queuing
- `activeRuns.set cwd=... runId=...` / `activeRuns.delete cwd=... runId=...` — add/delete pairing
- `cardSession.start() begin/ok runId=...` — card stream started
- `runner.run() begin runId=... message=...` — entering spawn stage
- `system.init received runId=... sessionId=...` — session_id obtained
- `result event received runId=...` — `result` event arrived (**not terminal**, CLI may be waiting for background task exit)
- `runner stream end runId=... sawResult=...` — stream ended
- `finally settle runId=... state.terminal=...` — finally block

**Critical invariant**: For the next similar event (queue blockage, activeRun stuck and not resetting, spawn hang), `activeRuns.delete cwd=... runId=...` must be logged — this is the only anchor point for reconstructing "whether cleanup completed" from logs. If this probe is missing, permanent blocking can occur silently.

Test coverage: `src/bridge/bridge.test.ts` `Bridge.forwardToClaude logging probes` group + `src/runner/claude/claude-runner.test.ts` `ClaudeRunner logging probes` group, using `vi.mock('../logger/index.js')` to replace `getLogger` with `vi.fn()`, asserting specific probe strings are called. Refactoring logger calls requires synchronously updating assertions.

### 9.16 `/active` In-Memory Implementation

`/active` does not scan `~/.claude/projects/`; all data comes from memory:

- Data source: `Bridge.getActiveRuns()` (Agent tasks) + `Bridge.getActiveBashRuns()` (Bash commands)
- Determination logic: only includes tasks with `terminal` as `running` or `finalizing`
- Benefits: unaffected by filesystem state; the user sees only "what is running now"; consistent with `/stop`, both based on in-memory runId.

**`Bridge.enqueue` defensive check**: Production logs repeatedly showed `[lark-remote] queue task error: TypeError: task is not a function`; root cause was non-function tasks slipping into the Promise chain and polluting the entire workspace queue. `enqueue` entry adds a `typeof task === 'function'` guard; non-functions get a warning + early return, not breaking subsequent task progression.

### 9.17 Card Folding (`collapsible_panel`)

Secondary information for all card types is wrapped in CardKit `collapsible_panel`; construction utilities are in `src/card/collapsible.ts` (`collapsiblePanel` / `collapsibleMarkdownPanel` / `markdownDiv`). Shared card builders live in `src/card/card-helpers.ts` (`sessionEventPanel` / `formatTimestamp`) — pure construction, called by both router and bridge.

**Key constraint**: Folding is **visual hiding**; the JSON payload still contains all content, and the 28KB byte budget (`CARD_BUDGET_BYTES`) still applies. Folding reduces visual height, not serialized size.

**Feishu control-tag constraint**: `lark_md` parses `<link ...>` as a link tag; without `href` the whole card fails with 11311 (markdown content parse error). An invalid `<at user_id="...">` fails with 100290 (invalid user resource). A reasoning block containing `<link rel="alternate">` or an example `<at user_id="ou_x">` therefore breaks both run-card updates and the result fallback. `escapeMarkdown` and `collapsiblePanel` titles both pass through `neutralizeFeishuMarkdownTags` (`src/card/markdown-neutralize.ts`), which only rewrites tag-shaped `<link`/`<at` outside code fences and inline code (name followed by whitespace, a line break, or `>`, including closing tags); `unescapeMarkdown` restores it when reading card text. Any new escaping strategy needs a real Feishu failure case first (`tests/feishu-live/escape-link-tag-regression.test.ts`).

**Run card folding strategy** (`src/card/run-renderer.ts` + `src/card/tool-render.ts`):

| Content                       | Folding behavior                                                                                         | Rationale                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Thinking                      | Running: `expanded:true`; completed: `expanded:false`                                                    | Focus on progress during run; secondary info after completion                                                      |
| Tool (any state)              | **Native collapsible panel** (same interaction as thinking; tap the title); body truncated by tool count | Consistent with existing interaction, no round trip; size is controlled by truncation, not by withholding the body |
| Running / failed tool         | Expanded by default                                                                                      | The user is waiting for the result; an error must be visible immediately                                           |
| Main text block               | Not folded, direct markdown                                                                              | Claude's reply is the primary information                                                                          |
| Terminal footer / Stop button | Not folded                                                                                               | Status summary must be visible                                                                                     |

**Tools are native collapsible panels** (settled 2026-10-19; an intermediate version used "one row + a server-side Details button"): tap the title to expand, no round trip and no button. The intermediate version was rejected because folding saves no bytes (see above), so the body could only be withheld and expanding required the server to re-send the card; on a phone that is one extra tap, and the button ate the title width (long URLs wrapped onto two lines — user screenshot). The body is now **always in the payload**, with its size controlled by `toolOutputBudget()`, which scales truncation by tool count (about 8 KB total, 160–1200 chars per tool). With `MAX_BLOCKS=24`, 24 tools plus 12 thinking panels measured 54 elements / 21.7 KB — inside both budgets. Client-side expand state still resets on the next patch (`expanded` is the send-time default); tool panels share that limitation with thinking panels.

**Tool rendering improvements** (`src/card/tool-render.ts`): Collapsed header displays a smart summary (e.g., `✅ **Bash** — pwd`, `✅ **Read** — /repo/a.ts`) with a local timestamp appended; not the meaningless `Tool0`. `toolHeaderText` extracts key fields by tool type; `toolBodyMd` renders structurally by type (Bash→command/output code blocks, Read→file_path, Grep→pattern/path). Besides Claude/Codex tool names it also recognizes DSH's snake_case names and arguments (`glob`→pattern, `web_search`→queries[], `read_image`/`write`/`edit`→file_path, `todo_write`→completion progress, `subagent`/`job_*`/`present`/`skill`, …); without them the summary degrades to an empty string. Truncation constants: `HEADER_SUMMARY_MAX=80` (single field), `HEADER_DISPLAY_MAX=42` (**whole-title display width**, CJK/emoji counted as 2 — a panel title must stay on one line, otherwise a phone breaks it mid-URL), `BODY_FIELD_MAX=600`, `OUTPUT_MAX=1200`, `BODY_TOTAL_MAX=2500`.

**Tool identity backfill**: opencode's ACP sends `tool_call` first during the argument-streaming phase (the part is created with `input:{}`, and the title falls back to the tool name `bash`); the command/path then arrive via `tool_call_update` (running carries rawInput+title, completed only title). The translator turns that into a `tool_use` patch with the same id, and the reducer merges input/summary in place by id (a first sighting of the id still adds a new block) — otherwise the collapsed panel would show only `Bash` with no command. The header dedups repeated summaries (the same command no longer renders as `ls — ls`). kimi's Bash is produced by `terminal/create` and does not go through this path; its `tool_call_update` content is streaming args text (opencode's is a shell-output snapshot, so opencode overrides `extractToolCallArgsText` to return undefined, avoiding tracking the output as if it were args).

**Session content card folding** (auto-resume, `/resume <id>`): Each event is wrapped in `collapsible_panel`, with the last 2 expanded by default (user just resumed and needs to see the latest content), historical events collapsed.

Event semantics (fixed 2026-10-19; the resume card used to show "tool calls only, no reasoning and no answer"):

- DSH assistant blocks are `text` / `reasoning` / `tool-call`; `reasoning` must map to `thinking` (one real 31-turn session had 371 reasoning blocks and only 12 text blocks — matching `text` alone throws the whole thought process away);
- `tool/call` and `tool/result` **merge into one panel** (one interaction, one panel): title `🔧 bash — npm test` (`❌` on failure), body is the output;
- panel titles are bounded by display width (middle ellipsis, keeping the tool name and the tail of a path/subtitle); timestamps use `MM-DD HH:mm` (the full date only buys 7 display cells);
- the reader names "title-is-the-summary" events via `AgentSessionContentEvent.title`; the card only supplies a fallback label.

**Dashboard card folding** (`/active`): Each session is wrapped in a collapsed panel, with the switch directory button placed outside the panel to remain operable. /active has been rewritten as an in-memory dashboard (`buildActiveCardFromMemory`), showing active tasks in lark-remote process's memory, single card display.

**`/ls` folding**: When same-letter group has >5 entries, the entire group of buttons is wrapped in a collapsed panel.

**Streaming update limitation**: Run card updates via full-card patch (`controller.update()`). `collapsible_panel.expanded` is the default state **at send time**; a client-side click never reaches the server, so after the next patch a manually expanded thinking/plan panel returns to the render-time `expanded`. **This is client behavior and cannot be asserted through the API** (`send`/`update` both succeed either way); the only check is manual: expand a finished thinking panel in the test chat and watch whether it collapses after the next patch (for example when a tool finishes). Accepted cost: new events usually mean a context change, and both panels are collapsed by default.

Tool panels are subject to the same limitation (they are ordinary `collapsible_panel`s); `tests/feishu-live/feishu-run-card-update.test.ts` covers the send → tools-settled → failed-tools patch chain.

### 9.18 `!` Bash Command: Bypass Serial Queue + Single-Card Streaming

The `!` bash command does not start claude, does not touch session state, and the serial queue's design purpose (preventing concurrent claude) does not apply. Therefore `!` takes the immediate dispatch path in `src/message-handlers.ts` (same as slash commands), **not entering `Bridge.enqueue`**, and can run in parallel with a claude run on the same workspace.

**Dispatch** (`src/message-handlers.ts`): `/stop` → immediate; `/xxx` → immediate; `!xxx` → immediate (router calls `bridge.executeBash`); everything else → `bridge.enqueue` (claude).

**Tracking** (`src/bridge/index.ts`): bash runs use a separate `activeBashRuns: Map<runId, {bashRunner, userId, chatId, cwd}>`, indexed by **runId** (supporting multiple concurrent `!` on the same workspace), **not entering** `activeRuns` (claude-specific, single per cwd). The two are separated to avoid overwriting each other. `isBusy`/`isBusyFor`/`getAllActiveRuns`/`getActiveRunFor` only reflect `activeRuns`; bash does not appear in diagnostic cards / `/ps` view (but `/active` shows bash runs).

**`/stop`** (`interruptCurrentRun`): iterates **every** matching `activeRuns` (claude, calling that run's own runner instance `stop` + `session.finish`), then iterates **every** matching `activeBashRuns` (bash, calling `bashRunner.stop({ immediate: true })`). `activeRuns` is keyed by cwd and several workspaces can run in parallel, so the loop must not return at the first match: the old implementation stopped one and still reported "stopped", while the other continued silently. The result carries `stoppedCount`, and `/stop` reports the real number when several runs were hit. Bash cards are static streaming with no session.finish. Card stop buttons carry `runId`, precisely matching by userId/chatId/runId (stopping exactly that one run).

**The workspace-lifetime runner after an interrupt**: `/stop` does not evict+dispose immediately — inside the interrupt's await window the queue chain may already have advanced to the next message and taken the same instance, so disposing right away would leave that run's long-lived connection unmanaged. It only marks `staleRunnerSlots`; the next call that is **about to start a run**, `getRunner(cwd, kind, { replaceStale: true })`, evicts the old instance and creates a new one once the slot is idle (no active run for that cwd). Do not enable `replaceStale` on calls that merely borrow a runner for one lookup, such as `hasRunCompact` or `killBackgroundJob`, or instances get swapped for no reason. Without this, `/config` followed by `/stop` lets the old configuration run one extra round (the old implementation relied on finalizeRun's guard to consume the stale marker, but `/stop` has already removed the slot by then).

**Single-card streaming** (`src/card/bash-card-session.ts`): `BashCardSession` mirrors `RunCardSession`, creating one card via `connector.streamCard`, pushing stdout/stderr patches via `update()`, transitioning to terminal state via `finish()`, and waiting for stream close + `updateCard` fallback via `settle()`. **Do not** use multiple `sendWithRetry` calls (which would send multiple independent cards). Bash card running state has a "Stop" button; terminal state has no button (`src/card/bash-renderer.ts`).

**Deadlock history**: Previously `!` went through `enqueue → router → executeBash`, and `executeBash` reused `this.queues` for secondary queuing + `await taskDone`, forming a self-waiting deadlock (the enqueue's queue promise hadn't settled, executeBash waited for bashTask, bashTask hung behind that promise). After the fix, `executeBash` directly calls `await executeBashInternal`, no longer touching `this.queues`.

**SIGKILL exit detection** (`src/runner/bash/runner.ts`): When `/stop` kills the process with SIGKILL, `exitCode` remains `null` and only `signalCode` is set. The `run()` exit condition must be `proc.exitCode !== null || proc.signalCode !== null`, otherwise the loop spins idle and `executeBash` never resolves.

### 9.19 cardAction Dispatch Principle: Classify by Operation Semantics, Not by Trigger Method

**Correct mental model**: **Operations that do not produce Claude work, regardless of trigger method, should not enter the serial queue**.

The serial queue (`Bridge.enqueue`) exists to prevent concurrent spawning of multiple Claude processes (§9.6). Whether an operation needs to be queued depends on **whether it produces Claude work** (i.e., calls `forwardToClaude` to spawn a claude process), not whether it's triggered by a slash command or a cardAction.

Classification definitions:

| Category              | Meaning                                                          | Queue behavior                                      |
| --------------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| **Control operation** | Does not spawn claude, only reads/writes session/workspace state | Queue-free (`enqueueImmediate` or direct execution) |
| **Work operation**    | Spawns claude process or queues to wait for spawn                | Serial queue (`enqueue`)                            |

Current implementation: the `isImmediateAction` allowlist (`src/router/index.ts`) follows this classification — control operations run queue-free, work operations (`order.exec`, normal messages) go through the serial queue.

**Direct-return allowlist**: when a handler returns `{toast}`/`{card}` (`CardActionResponse`), it must also be in the **direct-return branch** that `src/message-handlers.ts` dispatches from `DIRECT_RETURN_CMDS` (`src/router/index.ts`) — `enqueueImmediate`/`enqueueConfigAction` are fire-and-forget and swallow the return value. This has been missed three times (answer family / order.textInput / approval.planFeedback); new handlers of this kind must be added to the direct-return branch and the wiring guard test extended. Approval responses (`approval.*`) in particular must not enter the serial queue (a run occupying the queue head would deadlock).

**Callback responses must carry the `card` field explicitly**: being in the direct-return allowlist is only a necessary condition — the response must **carry a `card` field explicitly** for Feishu to replace the pre-click card. Returning only a toast plus a separate `updateCardInPlace` call gets overwritten by Feishu's "keep pre-click state" (the toast lands but the card stays stuck on the editing view / unrefreshed). Follow the queued-edit card `handleQueueInput`'s `return { toast, card: { type:'raw', data } }` pattern; order.aliasInput/aliasRemove hit this pit before.

### 9.20 SDK Throttle Patch Rejection Detach and unhandledRejection Fallback

Run card streaming patches go through SDK `@larksuite/channel`'s throttle + FIFO `UpdateQueue`. `Throttle.fireSoon` uses `setTimeout(() => this.doFire())` for delayed trigger; inside `doFire`, `(async () => { await this.fire(); })()` creates a **detached Promise** — its rejection is neither caught by `RunCardSession.update()`'s try-catch (`controller.update()` resolves immediately after calling `throttle.note()`, not waiting for the actual patch) nor awaited by the SDK internally. When a patch fails (e.g., Feishu 230027 "no permission to operate external chat", card not found, content exceeds limit), the rejection bubbles up to `process.unhandledRejection`.

**Fallback**: The unhandledRejection handler in `src/index.ts` calls `classifyRejection` (`src/error-classification.ts`, pure function for easy unit testing) to categorize:

| Classification  | Condition                                                                                                                           | Behavior                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| **recoverable** | 502/503/504/ETIMEDOUT/ECONNRESET; or Feishu 4xx business error (`status∈[400,500)` and `data.code` is numeric, e.g., 230027/230025) | Log only, process continues |
| **fatal**       | TypeError and other programming errors; HTTP 5xx; pure HTTP 400 without Feishu code (not SDK patch path, real error)                | Release lock + `exit(1)`    |

Feishu 4xx business errors are classified as recoverable because they only affect a single card's patch attempt and should not bring down the entire lark-remote; subsequent patches may still succeed. 230027 was previously treated as fatal by the old handler, causing process exit.

**Refactoring reminder**: When modifying the handler / `classifyRejection`, preserve the detach escape regression test (`src/card/run-card-stream-error.test.ts`'s `test_anchor_sdk_throttle_detach_rejection_escapes_session`: simulates `controller.update` resolving immediately + `setTimeout` async fire of rejected patch, asserting rejection bubbles to `unhandledRejection`) and classification boundary tests (`src/error-classification.test.ts`). Old tests using `controller.update: async () => { throw }` synchronous throw **cannot reproduce detach** — must use `setTimeout` async fire to simulate SDK's real detached semantics.

### 9.21 Token Statistics Unified Caliber (ccusage Alignment)

Run card done statistics and `/resume` tail statistics share `formatUsageStats` (src/card/usage-format.ts), uniformly aligned with [ccusage](https://github.com/sirmalloc/ccusage) token semantics. **Core invariants**:

- **`Total = max(totalTokens, input+output+cacheRead+cacheCreation)`**. Cannot revert to `input+output` — that would miss cache (codex/opencode's cache_read often accounts for 90%+ of input). When `totalTokens` is absent, total = sum of components (claude JSONL has no explicit total; the reader computes the component sum).
- **`input_tokens` everywhere represents "uncached input"**: codex derives it from `input_tokens − cached_input_tokens` on **both ingestion paths** (the reader in `src/session/codex/rollout-reader.ts`, and `src/runner/codex/app-server/translator.ts`, which normalizes on `thread/tokenUsage/updated`); pi/opencode/claude's original values are already non-cached. The wire field includes cached tokens (`total = input + output`); skipping the subtraction makes the done card's Input equal Context, double-counts the cache% denominator, and inflates Total via `max(total, sum of components)`.
- **codex logs one `token_count` per sampling call, so a single turn = the sum of its samplings**: the done card's "this run" and `/resume` both aggregate by turn — `last_token_usage` is only one sampling's increment (measured: one turn with 7 tool round-trips = 7 lines), so taking the last line alone understates a multi-step run (measured: output 3,648 shown as 679, uncached input 3,022 shown as 212). Turn boundaries come from `event_msg.task_started`; the app-server path resets its accumulator on `turn/started` and gates on the notification's `turnId` to drop the previous turn's replayed usage after resume. Legacy data (no `task_started`) falls back to the last `last_token_usage`, then to `total − prev_total`. Cumulative still uses the last `total_token_usage` in the main thread file. **Cannot** use "the last `token_count` event's `total_token_usage` to represent the last turn" — that's a cumulative value; on a long session resume, it would show the entire session's historical consumption as a single run (measured ~240x overstatement in practice).
- **DSH aggregates by turn too**: `assistant/message.usage` is one per model call (step), so a tool-looping turn logs several. The live result accumulates only the durable `assistant/message.usage`; the same step's live `usage` chunk only refreshes the watermark and covers the no-event fallback (summing both would double count). The jsonl reader sums the last turn bounded by `turn/start`–`turn/end` (legacy data without turn markers falls back to the last record). Taking the last record alone understates a multi-step run (measured: done card Input 231 / Output 689 reflected only the final sampling).
- **Cache percentage**: `cacheRead/(input+cacheRead)` (input is already the uncached value, no need to subtract again).
- **Cache create row**: `cacheCreationTokens` (pi's `cacheWrite`, opencode's `tokens.cache.write`); codex is always 0.
- **Context line and limit percentage**: `contextLimit` is provided by codex only (`token_count.info.model_context_window`, reported per turn, readable in the same event as `last_token_usage`). With `contextLimit` present the Context line renders `Context - X (Y%)`, `Y = round(contextLength/contextLimit*100)`, not clamped; without it (other agents, legacy data, running state) only the absolute value shows. `contextLimit <= 0` counts as missing (division-by-zero guard). In app-server mode the same value arrives via the protocol's `thread/tokenUsage/updated` `tokenUsage.modelContextWindow` (v2 schema, sibling of last/total), passed through the result event's `context_limit`, with the live value as fallback when jsonl lacks the field.
- **Compact card "pre-compact" watermark**: codex writes the summarization call's own token_count before the `compacted` event (real order: last turn → summarization call → compacted → post-compact watermark), so "pre-compact" must take the last non-zero token_count **before the summarization call**. The reader uses `compacted.payload.latest_token_usage_record.usage` to recognize that call and step back one record; older data without the field falls back to the nearest non-zero token_count (original semantics). Skipping this shows the summarization call's consumption (measured in the hundreds of thousands) as the pre-compact window.

**Passthrough chain and scope unification**: result event usage → `Bridge` extracts live values (claude native naming `cache_read_input_tokens`/`cache_creation_input_tokens` is compatible with unified naming); after process exit, `resolveFinalUsage` reads jsonl. **Flow fields (input/output/cache/total): when live has input/output, use live entirely (this-run scope); otherwise jsonl fallback.** The codex app-server `turn.completed` carries the protocol's `tokenUsage.last` summed over the turn (one line per sampling, aggregated on ingestion, live scope), so it follows the same live-first rule as opencode; `contextLength`/`compactCount` always prefer jsonl (watermark/history count). A single card must not mix scopes (previously Input was this-run while Cache/Total were session cumulative, with cache% numerator and denominator from different sources).
→ `FinishMeta` → `RunState` → `run-renderer` passes to `formatUsageStats`.

**The jsonl fallback's flow fields must also be "the sum of the last turn's samplings"**: ACP's `usage_update` carries only context occupancy (`used`/`size`) — no input/output split — so opencode and kimi always take the jsonl fallback. A reader that keeps only the last sampling reports a multi-request run as one request (measured: a 25-request run showed Input 543 / Output 1,250 while the real consumption was 20,040 / 10,358; the delta between two consecutive cards' cumulative lines matched the real numbers). Turn boundaries: opencode v2 = the `idle` message (opencode's own turn-end marker; take the last idle that still has samplings after it, so a file ending on an idle resolves to the previous idle and yields the last complete turn); opencode v1 = the last user message (v1 has no idle); kimi = `turn.prompt` (legacy wires without that marker keep the "whole file = one turn" semantics). Synthetic messages inside a run (e.g. a shell-completion synthetic) do not start a new turn — with no idle/turn.prompt in between they belong to the same turn. `contextLength` always uses the last sampling and is never summed.

**Reader responsibility matrix and regression history**: the readers use these turn boundaries (8 registered; roster single-sourced from `AGENT_KINDS` in `src/agent-kinds.ts`; qoder reuses the claude reader kernel and is not listed separately) — claude/pi = the last real user message (all assistant messages of the last turn are now summed), opencode v1 = the last user message, opencode v2 = the last `idle` (flow = 0 when a new user message appears after the last sample), kimi = `turn.prompt` (an empty turn shows 0, with no fallback to the previous turn), codex = `task_started`, dsh = `turn/start`–`turn/end`, codebuddy = the per-request log's `conversation_request_id` (its jsonl records only the last request per turn; the reader sums CodeBuddy's per-request logs and falls back to jsonl when they are unavailable). `usageAuthority` is now split: `getUsageAuthority()` only expresses the flow source (ACP returns `'jsonl'`), while `usesLiveResultEvents()` expresses result-event semantics (pre-init dropping / session writeback). See [token-usage-scope.md](token-usage-scope.md) for the full contract, the 2026-07 → 2026-11 recurrence chain, and the remaining gaps.

**`/resume` populated by each session reader**: claude `aggregateSessionUsage` (`totalTokens` = component sum), pi `extractUsage` (`totalTokens = usage.totalTokens`), kimi sums the last turn bounded by `turn.prompt`, opencode reader (`cache.write`/`total`; v2 segments by `idle`), codex `readCodexRollout` parses `token_count` events (`raw = last_token_usage ?? subtract(total, prev_total)`, tracking `previousTotals` for cumulative diff; flow fields sum every sampling of the last turn, bounded by `task_started`), codebuddy's per-request logs (its jsonl records only the last request per turn — see §9.21 and token-usage-scope.md). When changing the token **display semantics**, every reader + `formatUsageStats` + lark-remote still have to be reviewed together; the **field list** is now single-sourced as `UsageSnapshot` (`src/session-contract.ts`) — the five hand-copied optional-field lists were replaced by `extends` on it, so adding a field means editing that one place.

**contextLength**: claude/pi reader uses `max(last compact's postTokens, last turn's complete prompt input+output+cacheRead+cacheCreation)` — postTokens becomes stale as session grows (measured 85-95% underestimation); pi no longer uses pre-compaction `tokensBefore`; codex reader uses last turn's raw `input_tokens` (full prompt size including cache); lark-remote live path fallback `totalTokens ?? (input+cacheRead+cacheCreation+output)` (input is already uncached, cannot use just `input+output`).

### 9.22 `/resume` List Pagination

**Origin**: codex `/resume` list previously displayed an arbitrary walk subset (`listCodexRollouts` collected `limit*2` entries then broke and sorted; under APFS hash ordering, the newest directories were often skipped), and the total count displayed the truncated length.

**Reader contract** (`AgentSessionReader.listSessions`, unified across agents):

```ts
listSessions(cwd: string, opts?: { limit?: number; offset?: number }): {
  sessions: AgentSession[]; // [offset, offset+limit) slice after mtime desc sort
  total: number;            // Full set size for cwd exact match (before pagination)
};
```

- Must first establish a **total order** by mtime desc on the **full set** before slicing; any early termination before establishing total order is wrong (first principles).
- Negative offset is treated as 0 (every reader uses `Math.max(0, offset)` uniformly, preventing silent empty pages).
- `getNewestSession(cwd)` internally = `listSessions(cwd, { limit: 1 }).sessions[0] ?? null`.
- codex's `listCodexRollouts` returns `{ entries, total }`, based on `getSessionIndex` (full walk + first-line `session_meta` + stat mtime, 5s TTL), only fully parsing files within the page.
- kimi default limit 20, aligned with other agents.

**Router `/resume` pagination**:

- `RESUME_PAGE_SIZE = 5`; N in `/resume [agent] [N]` is clamped to `[1, 5]`, default 5.
- Pagination bar follows `/ls` structure: `Page x/y · N sessions total` + `Previous`/`Next` buttons, shown only when `total > pageSize`; N is the real total returned by the reader.
- New callback `resume.page` (value `{ cmd, agent, offset, pageSize }`) → `handleResumePage` → `cmdResume(offset)` → `updateCardInPlace` refreshes in place; `resume.page` is an `isImmediateAction` whitelist member (control operation, queue-free). Missing agent field falls back to defaultAgent.
- Offset clamping: `[0, page-aligned last page start]` (last page start = `(ceil(total/pageSize)-1)*pageSize`, not `max(0, total-pageSize)` — the latter would produce a sliding window inconsistent with the pagination bar, violating "page navigation doesn't misalign"). After clamping, **pagination button values must use the clamped pageOffset for calculation** (otherwise clicking the previous button from an out-of-bounds page would clamp back to the last page again, causing the button to appear dead).
- `pageSize` is numerified and clamped to `[1, RESUME_PAGE_SIZE]` via handleResumePage; invalid values are not treated as sessionIds.
- Budget: 5 items per page × ~3 elements ≈ 15 elements (max 200), bytes well below 28KB.
- **DSH row content**: DSH 0.2.x `session/list` already returns
  `projections.values.title` and `turnOutline` (prompt/response per turn); the
  reader maps them to `AgentSession.title / lastUserMessage /
lastAssistantMessage`. The list card renders "title / last input / last output"
  directly, so the first 5 rows no longer each fetch `session/page` (a list used
  to take 15 curl calls, now 1). When the fields are absent or the title is a
  placeholder, the old summary/prefetch behavior is used. The detail card header
  likewise prefers the server's last-turn prompt for "last input" and shows it
  in a separate section from the agent title.

### 9.23 Compact Button Resolves by runId, Not by "Newest Entry per cwd"

The Compact button on a terminal run card carries only runId (at render time the sessionId may not exist yet; runId always does). At run finalize the bridge records the sessionId + agentKind that run actually used into `compactableRuns` (cwd → runId → record, keeping the 20 most recent per cwd), and the click resolves through runId.

**Do not revert to "keep only the newest entry per cwd"**: the compact card action goes through the serial queue (§9.6). When the user clicks an older card, the queue head is still a running run; by the time the action executes, a newer run has finalized and overwritten the single slot — the older card's compaction then invariably returns `⚠️ That task has already finished or does not belong to this session`, regardless of whether the session still exists or is compactable (2026-10-08 production defect). Storing by runId lets the button attest its own identity and never goes stale however long it was queued; only an unrecognized runId (a card from before a process restart, or a card from another cwd) returns that text.

**Resolution is not narrowed by "the current cwd"**: each record also stores the cwd that run itself used, and the lookup is a cross-cwd global scan (`findCompactableRun`), with compaction using `target.cwd`. The button belongs to _that one run_, independent of which workspace the user is in now or whether a `/cd` happened while it was queued — `/stop`'s `interruptCurrentRun` likewise looks up runId globally and never consults the current cwd, and the two paths stay consistent. Narrowing by current cwd would create two false-miss scenarios: switching workspace and then clicking an older card, and `/cd` during queueing (compact is not on the immediate-execution list, so `/cd` can easily land between the click and the execution). Even when a record is hit by luck, the wrong cwd sends the search to the wrong directory for the session file and the runner instance.

**Record writing is decoupled from slot ownership**: the only call site of `recordCompactableRun` (`recordCompactableRunForTerminal`) is pinned in `finalizeRun`'s `finally`, **outside the `if (this.activeRuns.get(cwd) === activeRun)` guard**. An external interrupt (`/stop`, a card's stop button, `queue.immediate`) first deletes `activeRuns[cwd]` inside `interruptCurrentRunDetailed` and marks the card `interrupted`, so by the time the run finalizes the guard is already false. If the record followed the guard, the terminal card of an interrupted run could never resolve it and clicking Compact would invariably return `⚠️ That task has already finished or does not belong to this session` — regardless of whether the session still exists. The guard only answers "does this cwd slot still belong to this run" (delete the slot / consume a stale runner); the record answers "did this run finish, and with which sessionId". **When adding any terminal side effect (a record, a snapshot, a notification), first ask which of those two questions it answers** instead of dropping it into the cleanup block.

**Button visibility = data availability**: the rendering side and the recording side share one criterion — this run's `state.sessionId` exists, or the store already held a session before the run started (`sessionFallbackAvailable`). When neither holds (`/stop` landed before `system.init`, and this account never established a session), the Compact button is **not rendered**: such a card has no context to compact, so showing the button only offers a click doomed to answer "that task has already finished".

### 9.24 Queue Identity Key Is Minted per Enqueue, Never Reused from the Card messageId

A queued entry's identity (`QueuedTask.messageId`, which doubles as the queuedTasks locator, the begin-path cancellation criterion and the queueCardMessages card-update key) must be 1:1 with **one enqueue action**. **Feishu's card messageId is a presentation-layer id; the same card can be clicked N times (1:N)**, so it may only serve as a reply target (`taskMeta.feishuReplyTo`). The single minting point is `CommandRouter.mintQueueTaskKey(kind, id?)`; its callers are the non-immediate card-action branch (`enqueue` in `src/message-handlers.ts`) and the order.exec text hook (`resolveOrderExecForQueue`).

**Several tasks sharing one key desynchronize in three places at once** (2026-10-08 production defect, clicking 🗜 Compact on the same card three times):

1. Position display: `sendQueueStatusCard` locates the entry with `findIndex(t => t.messageId === this click's id)`, so all three clicks resolve to the same, earliest sibling → all three queue cards show "position: 1st / 0 messages ahead".
2. Cancellation criterion: enqueue unconditionally `push`es; when a task's turn comes, `beginQueuedTask` finds its own entry by key with `findIndex` and `splice`s it, and only a missing entry counts as cancelled. With a duplicate key, both `findIndex` and `removeFromQueue` hit the earliest sibling, so a cancel lands on the wrong entry.
3. Card update: `queueCardMessages` uses the same key too, so a later registration overwrites an earlier one → "▶️ Started executing" lands on the last card.

**Removal and the cancelled card converge in one place**: after a successful removal, `Bridge.removeFromQueue()` triggers `updateQueueCardToCancelled` **itself** (fire-and-forget); the router no longer pairs the two calls by hand. The old contract was "every caller remembers to call it" — miss one place and the card sits on "waiting" forever while the mapping has already been consumed and can never be corrected afterwards. A failing card PATCH in `updateQueueCardToCancelled` / `updateQueueCardToExecuting` is retried once: one network blip should not leave a card on a stale state, and only the second failure gives up (once the mapping is cleaned there is no automatic correction).

Observed symptom: after three clicks all three cards show "position 1st", and cancel/executing state lands on the wrong entry. `QueueManager.enqueue` now logs a `duplicate queue key` WARN on a key collision as a tripwire (behaviour unchanged, evidence only) — if that log appears, someone is using an external id as queue identity again.

**When adding a card button that can be clicked repeatedly**: route it through the non-immediate branch and it receives a minted key automatically; do not pass a card messageId by hand.

### 9.25 /config Card: One Draft, All Interacted Cards Refreshed Together

`pendingConfig` is **a single global draft** (cleared after a `/config <key> <value>` direct write, and the `/config` text command reuses the unsaved draft — existing semantics, unchanged). **Views**, however, are one per card: refreshing only the clicked card leaves the others on a stale view, so what the user reads on an old card and what clicking "Save" actually submits are two different things (2026-10-08; Feishu cards never expire on their own, an old card stays clickable at any time).

Approach: `configCardIds` remembers the config cards that were interacted with (bounded at 5, approximate LRU), and after any edit or save `refreshConfigCards` pushes the draft to each of them.

**The callback chain and the card-refresh chain are split (performance constraint)**: Feishu caps a card callback at 3 seconds, so network writes must not enter the callback's `await` chain.

- `config.set` / `config.input`: the apply phase only mutates the in-memory draft; the clicked card is replaced in place by the callback response body's `card: {type:'raw'}` (zero network writes), and sibling cards go to the background render queue.
- `config.save`: the callback replies as soon as the write and the runtime propagation are done. The agent-switch persistent notice is still sent inside the callback (anchoring contract: no toast on success, `info` toast only on failure, and a failed card refresh must not swallow the notice), but under `CONFIG_SWITCH_NOTICE_BUDGET_MS`: on timeout it is re-sent in the background, and only if that also fails does a text receipt go out. It is the only network write left in the callback — with no budget it reports an already-saved operation as "target server did not respond in time".
- `src/router/actions/config-render.ts`: a background render queue that is serial and coalesces over `CONFIG_RENDER_DEBOUNCE_MS`. N rapid clicks fan out exactly one PATCH; rendering rebuilds from the **latest** draft so the last state wins; the clicked card (`inlineMessageId`) is skipped, which avoids a duplicate PATCH on the same message (Feishu 230429).
- **One budget source**: both the inline response body and sibling PATCHes go through `budgetConfigCard` (`enforceCardBudget`). Trimming only one of them gets the other rejected wholesale with Feishu `11310`, and a failed `patchCard` permanently evicts that messageId from `configCardIds` — sibling sync then silently degrades to "only the card you just clicked shows the new value".
- Sibling cards may only use `Bridge.patchCard` (pure best-effort PATCH, dropped from the set on failure) — never `updateCardInPlace`: once a card has expired it re-sends a new card on every attempt, so the more you click, the more cards appear.
- **Flush before exit**: `/exit` and `/restart` call `flushConfigRender` with the short `CONFIG_EXIT_FLUSH_BUDGET_MS`, so computed sibling PATCHes are not lost and a slow network cannot hold the process hostage.

### 9.26 Queue Cards Render by Lane Occupant: Compact Holding the Queue Self-Reports and Disables "Run Immediately"

**Origin (2026-10-09 production)**: the user clicked 🗜 Compact once, then sent a message 12 seconds later. The queue card read "⏳ Messages queued / position: 1st / 0 messages ahead", and execution began only after 7.8 seconds (≈ the remaining duration of that Compact). The user reasonably concluded "nothing is ahead of me, so why is it queued".

**The gap between two measures**: the card-opening predicate `hasWaitingTasks` looks at the lane (`pendingOrExecutingCount > 0 || queuedTasks.length > 0`, which includes the executor), while the card text `tasksAhead` counts only `queuedTasks` (the executing entry was already spliced out at begin). Whenever the lane is held by a **non-message task**, the card necessarily renders "queued / 0 ahead".

**Invariants**:

1. **Compact must stay serial with the turn** (same runner / connection / thread; `executeTurn`'s `_isRunning` guard plus `streamCompact`'s `activeRuns` occupancy check). Do not make the two concurrent just to make queueing disappear.
2. **Single source for the lane occupant** = `QueueManager.executingInfo` (cwd → `{ slotId, messageId, kind, label, preview, startedAt }`): registered at begin, cleared at settle, same lifetime as `executingSlot`. Clearing must verify `slotId`, otherwise a late settle wipes the successor task's record (identity does not use external ids, same caliber as §9.24). `messageId` is that entry's own queue key; the run-start hold resolves the current occupant through it.
3. **Two header states**: `tasksAhead > 0` → "⏳ Messages queued"; otherwise "⏳ Waiting for the current task to finish". `queueCardHeader` is the single source, shared by `sendQueueStatusCard` and `buildQueueCardForEdit` — the latter is the render path for click-callback responses, and missing it reproduces the same contradiction on post-edit cards.
4. **When `tasksAhead === 0`, render neither "queue position" nor "messages ahead"**: that text contradicts the word "queued" on its face. The occupant line "Executing: `<label>`" carries the identity, but only for tasks that can actually hold up the queue and need attributing (`compact` / `command`). When the occupant is a plain message the line is omitted entirely — the user just sent that message, so "💬 message" and "💡 messages will run in order…" merely restate the queueing (2026-10-11).
5. **Disable "⚡ Run immediately" when the occupant is Compact**: that button goes through `interruptCurrentRun`, which would also kill the compaction in progress (compaction registers in `activeRuns` as well). Rendering-layer greying plus the execution-layer `handleQueueImmediate` guard give double insurance, because older cards still carry an enabled button. "❌ Cancel" stays usable — it only removes waiting messages and never touches the compaction.
6. **Explicit kind**: `EnqueueOptions.taskMeta.kind` (`message` by default / `compact` / `command`) decides the card label; the compact action list is single-sourced in `COMPACT_ACTION_CMDS` (`src/router/index.ts`), and `src/message-handlers.ts` also uses it to decide `editable`.
7. **The queue.immediate run card lands after the final toast**: the handler registers a one-shot `holdQueueTaskRun` at its entry and releases it in `finally`. The target slot still begins normally (the queue card flips to executing and the begin bookkeeping is unchanged), but `forwardToClaude` waits for the current lane occupant's hold before `cardSession.start()`. When the queue chain advances inside a stop / card-PATCH await window, the run card therefore cannot overtake the toast. Otherwise the toast becomes the newest message: the chat-list preview stays on the toast text and later run-card title changes (thinking / tool / done) are invisible without opening the conversation. Anchor: `test_anchor_immediate_toast_precedes_target_run_card` in `queue-immediate-feedback.test.ts`.

**Test anchors**: `tests/anchor/queue-card-arm/queue-card-arm.test.ts` (identity / position / buttons, section `排队卡按 lane 占用者渲染`), `queue-immediate-guards.test.ts` (execution-layer guard).

### 9.27 Unified SWR Contract for Model Catalogs (a config card never blocks the event loop)

Every agent's config-card model catalog loader (pi/codex/opencode/kimi, plus qoder/codebuddy which already followed this shape) shares one synchronous-read contract: `SyncCatalog` in `src/config/catalog-cache.ts`.

- The synchronous read (the `buildFields` path) **never spawns a CLI because a TTL expired**: a fresh snapshot returns directly; an expired one returns the old snapshot (stale) and fires exactly one background async refresh; a key shift (binary / config dir / file fingerprint changed) returns the fallback instead of the old list and fires the refresh — letting the old identity's catalog masquerade as the new one would render, and even write back, a model id that does not exist for the current binary or config dir. Blocking the event loop does not only stall the config card, it also stalls run cards that are mid-stream PATCH.
- The background refresh is single-flight (concurrent triggers run once); on failure it keeps the last successful snapshot and applies a negative cache (the dropdown never goes empty).
- A cold start (no snapshot and no refresh in flight) keeps one synchronous load so the first frame shows the real catalog; with the startup warmers (`warmXxx` in `src/index.ts`) production almost never reaches it.
**Template for a new agent**: the catalog loader must be implemented as a `SyncCatalog` (synchronous snapshot read + async `loadAsync`); spawning a CLI on the synchronous path is forbidden. The config-card builder exposes that loader's async refresh through `refreshCatalogs()` (§9.29).

### 9.28 codex app-server: Notifications Must Be Filtered by Thread Ownership, Sub-agent Threads May Not Pollute the Session Pointer

**Origin (2026-10-09 production)**: after a single run that dispatched work in parallel, every subsequent message in that codex session ended with `cannot resume an unloaded multi-agent v2 sub-agent through its parent`, and `/restart` did not help — the interrupted session could never be resumed.

**Mechanism**: app-server broadcasts notifications for every thread it knows about over one shared stdio connection. Within that run, `turn/started` from the parent thread and from 3 sub-agent (multi-agent v2) threads arrived interleaved, and the bridge's write-back is last-writer-wins, so the top-level session pointer was set to a depth-2 sub-thread id. A sub-thread rollout's `session_meta.session_id` is the **parent** id (`thread_source: subagent`; see the subagent filter in `rollout-reader.ts`), so that id is not a key in the session index at all: history reads 0 entries and `thread/resume` must fail. On a hot connection the parent thread is still in memory, so resuming a sub-thread passes (the upstream error text literally says "resume the parent first"); only after the connection is released by the idle TTL or the process restarts does "silently wrong" turn into "hard failure".

**Invariants**:

1. **Notifications are filtered by thread ownership** (`CodexAppServerRunner.handleNotification` → `belongsToActiveThread`): only `threadId === this turn's thread` passes; notifications without a `threadId` (some `warning`s) pass; `serverRequest/resolved` stays thread-agnostic — approvals are correlated and settled by `requestId`, otherwise a sub-agent's approval entry would hang in pending forever.
2. **Session write-back acknowledges only this turn's thread**: the threadId in `turn_started` / `result` may only be this turn's thread. Once a sub-thread id lands in the store, both `/resume` and auto-resume treat it as the top-level session.
3. **A sub-thread's `turn/completed` and `thread/tokenUsage/updated` must not enter this turn either**: the former ends the run early (this turn's body text is lost), the latter cross-wires the Context usage.

**Test anchor**: `keeps sub-agent thread notifications out of the top-level turn` in `src/runner/codex/app-server/app-server-integration.test.ts`, with fixture `tests/fake-app-server/fixtures/subagent-thread-turn.json` (the sub-agent's `turn/completed` is deliberately placed before the main thread's completion, reproducing the original detonation order).

### 9.29 Config Card Catalogs: Cache Frame First, Probe in Background, Patch Only on Change

**Constraint**: the source of truth for provider/model lists lives outside the process (CLI output, remote catalogs, endpoint `/models`); probing costs time and can fail. A Feishu card is a one-shot JSON that never updates itself; changing it requires either the callback inline response or `Bridge.patchCard`. A single synchronous render cannot be both zero-wait and guaranteed fresh. Speed belongs to sending the card; freshness belongs to catalog sync — they are not bound to the same frame.

1. **Triggers**: startup warmers, TTL expiry / key shift, opening `/config`, and the `config.refresh` button. `config.set` / `config.input` always pass `refreshCatalogs: false`; switching the agent or provider produces no probe.
2. **Probe**: opening `/config` fires one asynchronous probe before the card is sent, bounded by `CONFIG_OPEN_PREFETCH_BUDGET_MS`. On timeout the card goes out from the snapshot while the probe keeps running in the background. Each agent wires its own async loader through `AgentConfigCardBuilder.refreshCatalogs()`; builders without the method have no dynamic catalog.
3. **Convergence**: when the probe lands, compare catalog signatures and call `scheduleConfigRender()` only on a difference. The single source of the comparison is `src/router/config/common/catalog-signature.ts`: it encodes the select options produced by `buildFields()` (taken before `enforceCardBudget` trimming), excluding timestamps and CLI output order. A failed probe keeps the last successful list, the signature stays unchanged, and no patch fires — to the user "probe failed" and "list unchanged" look like the same card, so it does not pay an extra PATCH for it. Every refresh goes through the serialized merge queue in `src/router/actions/config-render.ts`, never a direct `patchCard` — this avoids the 230429 per-message update limit and a late old frame overwriting a newer one.
4. **Explicit refresh returns no inline card**: the card replaced by the callback response would be skipped by `excludeMessageId` in `refreshConfigCards`. `config.refresh` returns only a toast so every card, including the clicked one, goes through PATCH. An explicit click always refreshes once as its acknowledgement.
5. **Draft consistency**: when the new catalog no longer contains the draft value, never rewrite the draft silently (saving would write a value the user never selected). `buildSelectElement` appends a "(current, no longer valid)" option when the catalog is non-empty. An empty catalog means no list was retrieved: keep the empty dropdown on the builder's default semantics instead of passing a lone current value off as a catalog.
6. **Key shifts do not display the cache**: a catalog from an old identity must not masquerade as the new one (§9.27). On a key shift `read()` returns the fallback, so the first frame is not a cached snapshot and the landed probe always refreshes the card.
7. **Refresh button**: "🔄 Refresh Models" closes the first section (the current agent's config area), right before the section divider — the refresh re-reads that agent's provider/model list, which belongs to the whole section rather than any single field. The button row mirrors the form row layout (left column weight 2 empty + right column weight 3), aligned with and as wide as the control column; a bare body-level button would span the full row. Interactive controls hang directly off the `elements` of `column`/`body`, never inside a V1 `action` container. An explicit click returns the toast "Refreshing model list…"; failures are only logged — when no list was retrieved the card stays as-is, and being indistinguishable from "nothing changed" is accepted behavior.

**Guards**: `src/router/config/common/catalog-signature.test.ts` (signature comparison, refresh-button placement, 200861, controls surviving large-catalog trimming) and `tests/anchor/config-card-budget/config-card-budget.test.ts` (no refresh on unchanged catalog, refresh on change, `config.refresh` going through PATCH).

### 9.30 codex app-server: `thread/resume` Must Exclude Full History

**Failure shape**: resuming a long-lived thread fails every message with `transport closed`; respawning the app-server process and retrying once reproduces it immediately. `/compact` fails the same way.

**Consequence**: every later message on that session, including `/compact`, is unusable, and the failure is unrelated to the message content.

**Mechanism**: by default `thread/resume` performs full-history hydration for a paginated thread and packs every turn and its items into a **single** JSON line. As the session grows, that line exceeds the transport's 10MB single-line limit (`MAX_LINE_BYTES` in `src/runner/common/jsonrpc/transport.ts`); the transport classifies it as `parse_error` and closes the connection. `ConnectionBasedRunner`'s respawn-and-retry-once simply resends the same `thread/resume` and hits the same line again. Compaction does not delete historical items from the rollout, so `/compact` takes the same dead path. The app-server itself emits a `deprecationNotice`: full-history hydration is deprecated; use `excludeTurns: true` plus `thread/turns/list` / `thread/items/list` pagination instead.

**Constraint**: both `thread/resume` call sites in `CodexAppServerRunner` (a normal run and `/compact`) must build params through `buildResumeParams` with `excludeTurns: true`. The bridge never consumes `thread.turns`, so dropping the full history is lossless. Read history through the pagination endpoints; do not make the resume path carry the entire session back.

**Guards**: `src/runner/codex/app-server/app-server-integration.test.ts` — `excludes full-history hydration on thread/resume for an existing session` (normal-run resume params) and `runs a compact operation to completion via thread/compact/start` (compact resume params).

### 9.31 codex Context-Window Exhaustion: Terminal Errors Must Be Actionable, Usage Sentinels Must Not Be Accounted

**Failure shape**: once the context window is exhausted, the turn ends with `status=failed` and `TurnError.codexErrorInfo=contextWindowExceeded` (the v2 wire form is `{type:'contextWindowExceeded'}`; older versions send a bare string). The message is "Codex ran out of room in the model's context window…". The same `token_count` / `thread/tokenUsage/updated` record writes the usage as a sentinel `{input/cached/output all 0, total=model_context_window}`. Every retry on that thread then fails immediately with the same error.

**Constraints**:

1. Rewrite the terminal error into an actionable message (compact the session or start a new one, then retry). The subtype stays `error` so the card still renders Compact (codex uses `thread/compact/start`).
2. The sentinel is neither consumption nor session cumulative: skip it in flow and reject it for cumulative (see §9.21).
3. Match the `codexErrorInfo` tag first and fall back to the codex message text only when the tag is absent; never rely on the message alone.

**Guards**: `src/runner/codex/app-server/app-server-runner.test.ts` — `test_anchor_appserver_maps_context_window_error_to_actionable_message` and `test_anchor_appserver_turn_completed_context_window_exceeded_is_actionable` (string and tagged-object forms); `src/session/codex/rollout-reader.test.ts` — `test_anchor_codex_ignores_context_window_sentinel_total`.
