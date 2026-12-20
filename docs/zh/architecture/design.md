[English](../../en/architecture/design.md) | 简体中文

# lark-remote 设计文档

把飞书私聊消息桥接到本地 coding agent CLI（Claude Code / Codex / opencode / pi / Kimi / DSH /
CodeBuddy / Qoder）。
用户发消息或 `/命令`，程序把消息传给 agent 进程，读取事件流，把 thinking / text / tool
摘要实时更新到同一张飞书卡片。所有飞书
I/O 由程序完成，不修改 agent 的 system prompt，只支持 p2p 私聊，单用户。
本文以 Claude Code 为主要例子展开；其余 agent 走同一套骨架，差异在各 runner 的协议适配层。

---

## 1. 先决条件

**飞书自建应用**：开启机器人能力，订阅 `im.message.receive_v1` 和
`card.action.trigger` 事件，订阅方式选"长连接"（WebSocket，无需公网地址）。
权限至少需要 `im:message`。

**Claude Code CLI**：本地安装并在终端完成一次登录（`claude` → 浏览器 OAuth）。
lark-remote 不处理 OAuth，首次未登录会导致 claude 进程挂起。

**Tech stack**：Node.js 20+，TypeScript，`@larksuite/channel`（飞书 WebSocket 长连接 + 消息/卡片 API），
`axios`（文件上传/发送等直连 `open-apis/im/v1/*` REST 调用），`zod` + `yaml`（配置）。

---

## 2. 架构

首次接触本项目、想先看懂大图和一条消息的完整旅程，请先读
[how-it-works.md](how-it-works.md)；本节起面向要改代码的读者。

```mermaid
flowchart TD
    feishu["飞书服务器"] -- "WebSocket 长连接<br/>（@larksuite/channel SDK）" --> lock["InstanceLock<br/>同一 configDir 只允许一个主进程"]
    lock --> connector["FeishuConnector<br/>收 p2p message + cardAction<br/>发卡片 / 更新卡片 / 传文件"]
    connector --> contact["StartupContact<br/>记录最近私聊；连接成功后发启动通知"]
    contact --> bridge["Bridge<br/>普通消息走 work queue（按 cwd 分 lane）<br/>stop 走控制 lane；非命令消息 → forwardToClaude"]
    bridge -- "getRunner()" --> registry["AgentRegistry<br/>（各 agent runner 注册表）"]
    bridge -- "完成通知卡" --> readers["SessionReaderRegistry<br/>（各 agent 会话文件读取器）"]
    bridge --> runner["ClaudeRunner 等各 agent runner<br/>长驻交互会话 / ACP / app-server / HTTP+WS<br/>产出统一 AgentEvent 流"]
    bridge --> cardsession["RunCardSession<br/>RunState reduce → CardKit 2.0 render → 原消息 patch"]
    cardsession --> connector
```

- `CommandRouter`：`/` 开头 → 内置 handler；否则委托 `bridge.forwardToClaude`。session 读取一律走 `SessionReaderRegistry`，不直接 import 具体某个 agent 的 sessions 实现。
- `src/wiring/runners.ts`：组合根，按 `AGENT_KINDS` 构造 runner 工厂与 session reader；`src/index.ts` 负责 CLI/配置/单例锁/预热，并构造 Bridge/Router 连接飞书。
- `ClaudeRunner`（以 Claude 为例）：长驻交互会话（ClaudeSession），stream-json 双向通道，`control_request` → `ApprovalCoordinator` → 审批区，yield `AgentEvent`。其余 agent 走同一骨架，差异在各 runner 的协议适配层。
- 飞书 I/O 全部由 `FeishuConnector` 完成；卡片更新由 `RunCardSession` 经 `streamCard()` / `updateCard()` 落到同一张卡。

---

## 3. Claude 进程调用（长驻交互模式）

ClaudeRunner 采用**长驻交互会话**：一个 workspace
一个长驻进程，stdout 是 stream-json 事件流，stdin 是双向 JSON 控制通道
（`--input-format stream-json`）。每次用户消息 = 写一条 `user` 事件 + 消费事件
直到本 turn 的 `result`；进程在 turn 之间保持存活，被 `/stop`、`/new`、`/cd`、
会话级空闲回收（`claude.idleTtlMinutes`，默认 30 分钟）或 lark-remote 退出时经
`Terminator`（posix 负 PID 组杀 / win32 taskkill 树杀）停止，下条消息按 SessionStore
的 sessionId `--resume` 恢复。进程编排（pid 文件、killOrphan 身份校验、心跳、
退出分发）由 `ClaudeSession` 继承 `SpawningRunner` 复用；`ClaudeRunner` 是
workspace-lifetime 薄包装。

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

- `--verbose`：**必须加**，否则 JSONL 里不含 `thinking` 块
- `--permission-prompt-tool stdio`：把权限检查以 `control_request`（subtype
  `can_use_tool`）发到 stdout、从 stdin 收 `control_response`——这是
  实测的成熟路径（Claude Code SDK 内部隐藏参数，`claude --help`
  不显示；`stdio` 是保留值，其他值会被当作 MCP 工具名调用）
- `--replay-user-messages`：把用户消息回显到 stdout（`isReplay`），协议层据此
  确认消息已被接收
- `--permission-mode`：默认 `auto`（低风险自动放行，高风险走审批）；
  `bypassPermissions` 仍可显式选择（无审批卡）。配置值 `default` **不是** CLI 的取值（`claude --help`
  2026-09-20 实测 choices 里没有它），含义是"省略该参数"，由 CLI 自己决定默认模式，
  转换在 `runner/claude/session.ts` 拼参数时完成
- `--settings`：可选，指定 Claude 配置文件（由 CLI 参数 `--settings` 传入，或自动从 `CLAUDE_SETTINGS_PATH` 环境变量 / `~/.claude/settings.json` 检测）
- `cwd`：通过 spawn 的 `cwd` 选项传入，不写进 prompt

**交互式审批链路**：`control_request`（工具调用/AskUserQuestion）→ runner 翻译
为 `approval_requested` → lark-remote `ApprovalCoordinator` → run 卡底部审批区
（允许 / 拒绝 / 允许所有；AskUserQuestion 为选项卡片）→ 用户决策 →
`control_response` 回写。审批等待期间暂停桥级空闲看门狗；`claude.approvalTimeoutMs`
（默认 5 分钟）超时自动发 cancel（deny + 中断 turn），终态显示「审批超时未响应，
已自动取消」。

**ExitPlanMode 计划审批**：计划全文 + 计划文件路径随审批卡展示（来源：input.plan
→ input.planFilePath 读文件 → 会话内 Write/Edit 跟踪的 plans 路径，逐级兜底）。
决策对齐 TUI 四种交互：批准并执行（allow）/ 批准并自动放行（allow + 会话级
autoApprove，语义比官方 auto mode 的分类器放行更宽）/ 拒绝并附意见（deny +
message，留在 plan 模式修订）/ 批准并采纳修改（allow + `updatedInput.plan` 追加
意见，触发 Claude 侧 `planWasEdited` 回显 edited plan 并写回计划文件）/ 拒绝。
修改意见经 `approval.planFeedback` 输入框回流 coordinator，反馈类按钮复用。

**result 事件语义**：subtype 为 `compact`/`compaction` 是 turn 中途压缩（不是
结束），其余 subtype 才是 turn 终态；`--resume` 会先重放上一轮旧 result（早于
`system/init`），协议层直接丢弃。真实 claude 实测：长驻模式下 result 之后不会
再有 stdout 事件（后台任务完成是静默的），因此 result = run 卡终态，无需像
旧 `-p` 流程那样等进程退出（2026-08-16 实测）。

**JSONL 事件类型（每行一个 JSON）：**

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

一次运行中 assistant → user（tool_result）→ assistant 可循环多轮。

---

## 4. Session 管理

内存 Map，key 为 userId（open_id）：

```typescript
interface SessionEntry {
  sessions: Map<AgentKind, string>; // 每 agent 一个 sessionId
  previousSessions: Map<AgentKind, string>; // 切走时停放的 session（/config 切 agent 后可恢复）
  arrivalSessions: Map<AgentKind, string>; // 到达基线：上次切到该 agent 时用户拿到的 sessionId
  sessionCwds: Map<AgentKind, string>; // 会话实际目录（system.init 的 event.cwd，仅 claude 可能与 cwd 不同）
  cwd: string; // 受控工作目录（realpath）
}
const sessions = new Map<string, SessionEntry>();
```

- `system.init` 到达时只同步 `sessionId` 和 `sessionCwds[agent]`（会话实际目录），`cwd`（受控工作目录）保持 lark-remote 启动 Claude 时传入值，**永不被 `event.cwd` 覆盖**；Claude 回报 cwd 不一致（如 `EnterWorktree` relocate 后 resume）只记 INFO，`/s` 按差异展示「会话目录」
- 下次发消息带 `--resume sessionId`
- `/new` 只清空 `sessionId` + `sessionCwds`，保留当前 `cwd`
- `/cd` 和 `/ws use` 时**必须清空 sessionId**（见坑 §9.1）
- `/config` 切 defaultAgent 时：旧 agent 的 sessionId 存入 `previousSessions`（停车位），新 agent 从 `arrivalSessions` 恢复上次到达基线；切回时可恢复停车位
- 持久化 `<configDir>/last-session.json` 保存全部 5 个字段；四个 session 字段（sessions/previousSessions/arrivalSessions/sessionCwds）任一缺失视为损坏跳过，**cwd 允许缺失**（全新用户先切 agent 时停车位已落盘而 cwd 尚空，不能整条丢弃——r7 迁移语义）；lark-remote 重启恢复 cwd + 上次使用的 sessionId

---

## 5. 命令列表

完整命令用法（含参数细节与示例）见 [`docs/zh/usage.md`](../usage.md) 第五节，此处只列清单：

| 命令                      | 行为                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/new`                    | 清 session（保留 cwd）                                                                                                       |
| `/cd <path>`              | 切换 cwd，清 session                                                                                                         |
| `/ls [dir\|file]`         | 弹出目录/文件卡片；点击目录切换，点击 30MB 内文件发送到飞书；>30 条分页                                                      |
| `/download <path>` `/d`   | 直接发送指定文件到飞书（上限 30MB）                                                                                          |
| `/ws save/use/remove`     | 命名目录别名管理（`/ws` 默认 list）                                                                                          |
| `/resume [list\|id]`      | 列出/切换当前 agent 的 session（`/resume [agent] [N]` 双参数，N clamp [1,5] 作为页大小）；列表分页（`resume.page` 回调翻页） |
| `/active`                 | 列出本进程内存中正在进行中的任务（Agent + Bash）                                                                             |
| `/status`                 | 显示 cwd、session_id、model、进程状态                                                                                        |
| `/stop`                   | SIGTERM 立刻 SIGKILL（不等 grace）                                                                                           |
| `/ps`                     | 是否有进程在跑                                                                                                               |
| `/help`                   | 命令列表                                                                                                                     |
| `/exit`                   | 退出 lark-remote（别名 `/quit`）                                                                                             |
| `/restart`                | 原地自重启 lark-remote：spawn detached 继任者 → 旧进程释放单例锁退出                                                         |
| `/update` `/u`            | 查询 npm 最新版本并自升级（`/update check` 只查不装）                                                                        |
| `/clone [name]`           | 复制分身：克隆配置到新目录并扫码创建新应用，完成后自动绑定并拉起新实例                                                       |
| `/config get\|set`        | 查改运行时配置（卡片交互，agent-aware 字段）                                                                                 |
| `/order save\|list\|edit\|alias` | 保存、列出或编辑常用指令（保留别名/使用统计，`$name` 快捷展开）；>8 条分页（`order.page` 原地翻页，元素预算见 `docs/zh/cardkit-layout.md`） |
| `!<cmd>`                  | 执行 bash 命令并流式输出到卡片（绕过串行队列）                                                                               |

### 5.1 ACP 能力门控

`initialize` 返回的 `agentCapabilities` 在 runner 侧解析成能力快照
（`src/runner/common/acp/capabilities.ts`）。接入按发起方向分两类：

- **服务端发起（agent → client）**：直接支持。审批、提问、命令/配置/压缩
  通知由服务端主动请求或推送，客户端只响应和渲染，不增加用户入口。
- **客户端发起（client → server）**：默认不接。`session/list|fork|close|delete`、
  `authenticate/logout` 必须由桥主动调用；是否支持、以什么交互暴露，先和用户
  沟通再定。当前未实现，也不提供用户命令。

每次可选调用前都先判声明：

| 能力 | 落点 | 门控 |
|---|---|---|
| `sessionCapabilities.resume` | 已有 sessionId 时走 `session/resume` | 失败与 `session/new` 同一重试策略 |
| `sessionCapabilities.list/close/delete/fork` | 未接入（客户端主动发起） | 需要时先和用户确认 |
| `sessionCapabilities.additionalDirectories` | `session/new\|resume` 的 `additionalDirectories` | 配置了但未声明时忽略并记 debug 日志 |
| `promptCapabilities.image` | 入站图片 → `{type:'image'}` content block | 文本 `<attachments>` 块始终保留 |
| `promptCapabilities.embeddedContext` | 非图片附件 → `{type:'resource_link'}` | 同上 |
| `authMethods` / `auth.logout` | 仅记入能力快照日志 | 不触发认证；需要时先和用户确认 |
| `available_commands_update` | 白名单转发 `/命令` | 只转发 agent 明确通告的命令名 |
| `compaction_update` / `child-session-updates` | 卡片 notice + 子会话工具面板 | 未声明不请求对应帧 |

不接入的声明写在能力表外：`mcpCapabilities.*`（本项目明确不走 MCP）、
`loadSession`（会把历史重放成新一轮内容）、`_meta.steering`
（与桥的串行队列语义冲突）。CodeBuddy 的 `multitaskSupport` /
`metaPromptSupport` 属于其 Web UI 产品配置，客户端无法开关。

---

## 6. 卡片交互

### 6.1 `/ls` 卡片构造（CardKit 2.0）

使用 **CardKit 2.0** 格式——交互组件直接挂 `body.elements`，回调用
`behaviors:[{type:"callback", value:{cmd,key}}]`，channel SDK 从
`action.formValue`/`action.option` 读取，无需 `includeRawEvent`。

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

子目录和文件按首字符分桶（A-Z / `0-9` / `#`），每个桶前一个 lark_md 标题，桶内每个按钮直接平铺在 `body.elements`（禁止包 `action` 容器，否则触发 200861）。浏览子目录按钮使用 `{ cmd: "ls.browse" }`（浏览不切 cwd，原地刷新卡片），"切换"按钮使用 `{ cmd: "ls.switch" }`（存在性校验后切 cwd），文件按钮使用 `{ cmd: "ls.file" }`。点击文件时，router 先校验目标存在、是文件且不超过 30MB，再由 connector 上传并发送到当前飞书私聊。普通文件上传到 `im/v1/files` 时 `file_type` 使用 `stream`，发送 `im/v1/messages` 时 `receive_id_type` 使用 `chat_id`。

### 6.2 cardAction 事件处理

收到卡片点击后，从 `action.action.value` 取 payload：

```typescript
channel.on('cardAction', async (action) => {
  const value = action.action.value as {
    cmd: string;
    path?: string;
    name?: string;
    sessionId?: string;
  };
  if (value.cmd === 'ls.switch') {
    // 安全校验后切换 cwd
  } else if (value.cmd === 'ls.browse') {
    // 浏览目录（不切 cwd，原地刷新卡片）
  } else if (value.cmd === 'ws.use') {
    // 执行 /ws use <name>
  } else if (value.cmd === 'resume.use') {
    // 执行 /resume <sessionId>
  } else if (value.cmd === 'resume.page') {
    // /resume 列表翻页（value: { agent, offset, pageSize }，原地 updateCardInPlace）
  }
});
```

### 6.3 CardKit 2.0 唯一标准

本项目卡片全面采用 CardKit 2.0（已无 1.x 代码路径）。2.0 卡片约束：

- 交互组件（button/select_static/input）**直接挂 body.elements**，禁止包 `action` 容器
- 回调统一用 `behaviors:[{type:"callback",value:{cmd,key}}]`
- 流式输出不需要 tabs，内容直接 inline 排列
- SDK 0.3.0+ 从 `action.action.value` 读 payload，select 项在 `action.option`、input 值在 `action.formValue`（input 提交回传的 `input_value` 需 `includeRawEvent: true` 从 `action.raw.action.input_value` 读）

### 6.4 `/ws` 卡片

使用 CardKit 2.0，每个别名两个按钮；列表按 `WS_PAGE_SIZE`（15 条/页）分页，
超过一页时底部显示分页栏（`ws.page` 原地刷新）。15 行 + 头部 + 分页栏的元素
计数是 80，低于飞书实测上限 99（判据与实测数据见 `docs/zh/cardkit-layout.md`
「卡片元素总数上限」；超限报 `230099/11310`）。删除按钮携带 `offset`，刷新后
停留在原页。

```json
{ "cmd": "ws.use",    "name": "proj-a" }
{ "cmd": "ws.remove", "name": "proj-a", "offset": 0 }
{ "cmd": "ws.page",   "offset": 15 }
```

### 6.5 Claude 运行卡片

每次 Claude run 正常路径只创建一张 CardKit 2.0 卡片。`channel.stream` 先发送 initial
卡片，随后通过 `message_id` 全卡 patch。运行中显示 thinking、正文、工具摘要、状态行和
停止按钮；终态切换 header、移除按钮，**状态行保留**：耗时定格，DSH 的步数/上下文
投影展示这一跑的最后快照（2026-10-21 用户要求）。状态行是**单行单 `div`**（`⏱ 12s ·
🧰 532 步 · 📊 ~36%`，`notation` 字号）：手机窄屏下 `column_set` 的 auto 列会把
"运行中" 挤成竖排（2026-10-19 反馈），列宽由对端决定、服务端控制不了，所以状态行
不走列式布局；详见 `docs/zh/cardkit-layout.md` 的「窄屏优先」一节。

停止按钮 payload 为 `{ "cmd": "stop", "runId": "<uuid>" }`。入口必须校验
`operator.openId + chatId`，并绕过普通 work queue，否则 stop 会排在当前 run
结束后而无法中断。Bridge 先按 runId 精确匹配；若按钮值缺失或过期，只有飞书回调
的 `messageId` 正是当前 active run 的卡片时才按卡片身份兜底。历史卡和 `/active`
等其它卡片不能借此停止新 run。

---

## 7. 输出格式化

Claude 对话输出由 `RunState` 和 `renderRunCard` 构造成 CardKit 2.0 卡片：

- thinking、text、tool use/result 按 JSONL 顺序 reduce，并保留事件 `timestamp`；
- live `stream-json` 事件缺 timestamp 时，`createJSONLStream` 以事件到达时间补齐；
- 卡片时间戳统一按本地时间 `YYYY-MM-DD HH:mm` 展示；
- thinking / text / tool use / tool result 恒常展示，卡片不提供显示开关；
- 长内容使用滚动窗口、截断、工具折叠、`collapsible_panel` 视觉折叠和 UTF-8 字节预算；
- 卡片是有损进度摘要，当前不持久化完整 transcript；
- SDK 对 patch 使用 throttle 和 FIFO UpdateQueue；
- result.success / result.error → finalizing（非终态，CLI 仍在等后台任务）；
  CLI 进程退出后由 lark-remote finally 块 transition 到 done/error；非零退出或无 result 耗尽 → error；
- 正常路径不再发送多条 markdown/text，也不再发送结束分隔线。

---

## 8. 配置

```yaml
feishu:
  appId: cli_xxx
  appSecret: xxx

# 默认 agent 展示顺序（/config 卡片，单源 src/router/config/index.ts 的 DEFAULT_AGENT_ORDER）：
# codex → claude → opencode → pi → kimi → dsh → codebuddy → qoder；
# 未安装（CLI 不在 PATH）的 agent 排到后面。defaultAgent 决定 lark-remote spawn
# 哪个 agent、run 卡片 header 显示哪个 agent 名
defaultAgent: claude

claude:
  model: claude-opus-4-8
  effort: medium # low | medium | high | xhigh | max
  permissionMode: auto # 取值：default（=不传 --permission-mode）| acceptEdits | auto | bypassPermissions | manual | dontAsk | plan
  approvalTimeoutMs: 300000 # 审批超时（ms），默认 5 分钟，勿随意改短
  idleTtlMinutes: 30 # 会话级空闲回收（分钟），0=禁用
  stopGraceMs: 5000

agents:
  codex:
    approvalPolicy: on-request # Codex 官方 AskForApproval：untrusted | on-request | never（默认 on-request）
    sandbox: workspace-write # Codex 官方 SandboxMode：read-only | workspace-write | danger-full-access（默认 workspace-write）
    appServer: # app-server 连接参数
      binary: codex
      requestTimeoutMs: 60000
      idleTtlMs: 1800000
      turnIdleTimeoutMinutes: 10
  kimi:
    permissionMode: manual # manual | auto | yolo（纯 ACP 模式，kimi acp 持久连接，支持审批 + compact）
    acp: # acp 连接参数
      binary: kimi
      requestTimeoutMs: 60000
      idleTtlMs: 1800000
      turnIdleTimeoutMinutes: 10
  dsh: # DSH（DeepSeek Harness）Web Host 直连（HTTP+WS，全机共享进程）
    host: http://127.0.0.1:3080 # 本地 DSH Web Host 地址
    manageProcess: true # 未运行时由 lark-remote detached 拉起
    dshHome: '' # 可选：DSH_HOME
    dshCommand: dsh # 可选：dsh 可执行文件
    startTimeoutMs: 30000 # 端口 + session 服务就绪等待上限（启动/外部已运行都适用）
    token: '' # YAML-only 兜底：dsh web 启动 URL 中的 token；不在 /config 卡片展示
    credentialsFile: '' # 可选：DSH 凭据文件，默认 $DSH_HOME/.credentials.yaml
    agentPreset: '' # 留空 = 跟随服务端默认；session 创建后不可改
    permissionPreset: '' # 权限预设（沙箱 + 审批策略）；留空 = 不干预
    provider: '' # DSH provider route；留空 = 兼容旧配置，按 deepseek-official
    model: '' # 留空 = 该 provider 的默认模型
    reasoningEffort: '' # 留空 = 模型默认档位

logging:
  level: info # debug | info | warn | error

idle:
  watchdogMinutes: 15 # 0 关闭空闲看门狗
```

首次启动检测不到 `feishu.appId`/`appSecret` 时：交互式终端（stdin/stdout 均 TTY）
走扫码创建向导（`src/config/wizard.ts`，调用 `@larksuite/channel` 的 `registerApp`），
终端打印二维码，用户用飞书 App 扫码创建应用，返回的 `client_id`/`client_secret`
写回配置文件后继续启动；非交互环境（无 TTY）落到 `loadConfig` 生成模板并退出。

二维码渲染见 `src/config/qr.ts`：符号从同一模块矩阵出两种渲染——
全块（每模块两个 `█`，Windows 安全）与半块（每文本行两个 QR 行，紧凑）。
Windows 只用全块（半块的 `▀`/`▄` 在 Windows 控制台字体下常渲染错位导致扫不出来）；
POSIX 在全块放不下时回退半块。两种渲染都带 QR 规范要求的 4 模块静区
（旧实现用 `qrcode-terminal` 半块且无静区）。终端放不下完整符号时（或 Windows 下）
向导把符号写成 `<configDir>/qr-code.gif` 并打印路径，扫码结束/退出时清理。

`codex.appServer` 与审批/沙箱字段的完整语义见
[`docs/zh/guides/codex-config.md`](../guides/codex-config.md)。
`kimi` 的 permissionMode/acp 字段完整语义见
[`docs/zh/usage.md`](../usage.md)。
`dsh` 的 host/token/credentialsFile/preset/permissionPreset/provider/model/reasoningEffort 字段语义与 DSH Web Host 直连 runner 设计见
`docs/zh/usage.md`。
CodeBuddy / Qoder / opencode / pi 的 agents.* 配置字段不在本节重复，完整 YAML 见
[`docs/zh/usage.md`](../usage.md) 第三节；agent 全名单单源是
`src/agent-kinds.ts` 的 `AGENT_KINDS`。

DSH 的 launch token 每个进程随机生成，重启即失效；它的浏览器签名密钥则持久化在
`$DSH_HOME/.credentials.yaml` 的 `client-connection/browser-session` 记录里。
lark-remote 每次请求都现签一个短时效 v1 cookie；签名密钥按文件 (mtime, size) 指纹
缓存——文件未被改写时请求只付一次 `stat`，轮换（重写文件）后下一次请求自动重读，
无需重启 lark-remote。DSH 的 `/api` admission
接受 v1 cookie（共享 browser peer），因此外部重启 DSH 后旧请求即使失败，下一次请求也能
用同一签名密钥自动恢复；token 只在凭据文件不可用时兜底。凭据文件按 DSH 约定要求
`0600`，lark-remote 只读不写，且日志中不输出密钥或 cookie。

DSH 0.2.2 的 HTTP/admission 层先于 `sessionController` 的异步 `Service.init`
就绪：`/api/` 已经可用时，`session/*` 仍可能回 `gateway/service-unavailable`。
runner 在 `daemon.ensure()` 之后、第一个 session RPC 之前用 `session/list` 做
业务级就绪探测；只对 `gateway/service-unavailable` / `gateway/context-unavailable`
/ 启动期 transport/5xx 重试，其他错误视为探测不可用直接放行（兼容不提供该端点
的旧宿主）。模型/权限对齐阶段对同类瞬时错误再做有限退避重试；provider/模型/
命令错误仍然 fail closed。run 期间 `session/follow` 连续断开超过 90s 直接以
明确错误终止，不再无限重连等 idle 看门狗。

DSH 的审批与其它 agent 不同：`session/follow` 只携带持久审计事件
`approval/asked` / `approval/decided`，真正可回答的是 `/api/remote.mux` 上独立的
`$events` waterfall（`approval/request`）。lark-remote 用 `approvalId` 作为飞书卡片的
稳定 requestId，用 `callId` 关联 waterfall 的 `eventId` + `clientId`，再通过
`$events/result` 回写 `allowed-once` / `rejected`。跨 session 的 waterfall 必须回
`next` 委托，否则会阻塞其他 workspace 的审批。权限预设通过 `commands/execute` 执行
一次 `/permission <preset>`，失败时 fail closed（不发 prompt）。

DSH 的 `ask_user_question` 走同一条 `$events` 通道，但事件名是
`user-questions/request`，且没有 durable 审计事件：`eventId` 直接作为飞书卡片的
requestId，题面渲染成 run 卡的提问区（选项 / Other / 多选提交 / 跳过）。回答按题目
`id` 回编成 `{answers:[{id, selected, custom?}]}` 写回 `$events/result`；选项之外的
自由文本按 DSH Web UI 的语义记为 `selected: []` + `custom`，跳过则回每题为空
selected 的批次。题目可带 `detail` 正文（plan-review 提问用它承载计划全文），提问区
以折叠面板渲染并截断——否则用户会在看不见计划的情况下批准。无选项的 `multiSelect`
按自由文本题渲染（卡片上没有可勾内容，coordinator 的 `answerCustom` 也拒绝多选）。
飞书卡 30 分钟未答只把这一路交回 `next`（不 `session/cancel`），DSH Web UI 仍可回答
（之后由 `idle.watchdogMinutes` 的静默窗口兜底）；超时后卡上保留「可在 DSH Web UI
继续回答」的提示（`ApprovalView.expiredHint` 数据驱动，渲染层不写死 agent 语义）。
在 Web UI 先答/超时则 Host 推 `cancel` 帧移除飞书提问区。同一 waterfall 在 `$events`
重连后会被重投：runner 覆盖 `clientId`，coordinator 重新计时并把已记录的答案回填到
新视图（`reapplyRecordedAnswers`），否则卡上的勾选会与将提交的答案不一致。无法安全
转写的批次（字段异常、问题文本重复——coordinator 按问题文本键答案）回 `next`；
带 `wait.timed` 标记的 timed 提问也回 `next`——它按自己的前台期限结算，卡片窗口对
不上，交给 Web UI 的倒计时更可靠。timed 版提问超时后进入 `continued`，只能经
`userQuestions/answer` 续答；lark-remote 未接该路径，属已知限制（standard preset
用 legacy blocking 版，不走这条路径）。

`session/follow` 的重连快照按**消息**截取（host 的 paginate 只数 user/assistant
message，工具事件随消息组搭车；经 DSH Host 源码验证）：断连
期间积压超过快照预算（200 条消息）时快照首条会越过 `lastSeq`，缺口经
`session/page` 的 `throughSeq` 游标向前翻页回填（`replaySnapshotGap`，best-effort，
页数上限 20×200 条）。事件落盘顺序为 `agent/inbox/spliced`（提交）→
`turn/start` → `user/message`（step 认领时 append）；事件探测把尾部
`user/message` 判 `unknown` 而非 `closed`——它距下一条 durable 事件隔一个 LLM
往返，且压缩 checkpoint 也以 turn:null 落 user/message，open/closed 都可能错。

DSH 的压缩走 `commands/execute` 发 `/compact`（`dsh-command-compact`，无参数、仅空闲可用），
**不能**走 `session/prompt`——后者只把文本当普通 user message 交给模型。该 RPC 在压缩结束后
才返回，所以 `DshRunner.runCompact` 关闭 unary 超时（由 `/stop` 与卡片空闲看门狗兜底）；
压缩不产生 turn 事件，卡片终态由 runner 合成；DSH 也不提供 claude 的 `compact_boundary`
或 codex 的 `compacted` 事件，会话读取端只能读到压缩前末次采样——压缩卡因此不展示用量块
（与上一张 run 卡逐字相同，展示会被读成「压缩后的数字」）。各 agent 的 compact 能力
由 `runner/types.ts` 的 `COMPACT_CAPABILITY` 单源声明（键集 = `AgentKind`，缺项编译失败），
bridge 按「声明 && runner 实现」双重门控，声明与实现的一致性由 runner 结构测试的矩阵用例保证。

DSH 的停止不是"杀本地子进程"：turn 跑在共享 `dsh web` host 里，进程退出不会带走它。
`DshRunner.stop` 分两步——prompt 还没被 turn 取走时，按 `source.rpcId` 从 Host inbox
撤回（`session/updateQueue`），避免 `session/cancel` 的 keepInbox 把它留到下一个无人
订阅的 turn；已被 claim 时发 `session/cancel`，再用 `session/list.running` 轮询确认。
cancel 是 session 级、只回 accepted 的请求，无法确认时 runner 返回 `unconfirmed`，
卡片/命令明确提示"可能仍在后台运行"，而不是假报已停止。stop 的 withdraw/cancel 落地并
确认前（cancel 路径还要等 session 报告空闲，包括可能的第二次 cancel 重试），下一条
prompt 由 runner 内的 gate 拦住（否则 session 级 cancel 可能打到新 turn）。
桥接退出路径用同步 curl 补一次 cancel；每次 prompt 的在途身份另写
`<configDir>/dsh-inflight.json`，下次启动对账：清掉残留的待执行 prompt，对仍 open 的
session 给 owner 一次提示（不自动 cancel——它可能是 Web UI 的 turn）。

---

## 9. 已知坑点

### 9.1 `/cd` 必须清空 session_id

`claude --resume <session_id>` 恢复的是 Claude 记忆中的上下文（含旧 cwd）。
如果 `/cd` 后不清 session_id，Claude 记忆里的目录和实际 spawn cwd 不一致，
文件读写会错乱。`/cd` 和 `/ws use` 都必须清空 session_id。

`/cd` 路径解析必须先展开 `~`：`path.resolve` 不识别 `~`，直接传 `~/projects` 会被
当相对路径拼成 `<lark-remote process.cwd()>/~/projects`（如 `<repo>/~/projects`）。
`cmdCd` 用 `path.join(os.homedir(), target.slice(1))` 预处理 `~` 开头的输入。

### 9.2 `--verbose` 缺失导致无 thinking 输出

`--output-format stream-json` 默认不输出 thinking 块，必须同时加 `--verbose`。
且模型需支持 extended thinking（`claude-haiku-4-5` 无 thinking）。

### 9.3 claude 首次运行需 OAuth

`claude`（print/交互模式）未登录时触发交互式浏览器 OAuth，非 TTY 下进程挂起或报错退出。
lark-remote 无法代替这一步——首次启动若发现 OAuth 未完成，会在日志中记录并由用户去终端手动 `claude` 完成登录。

### 9.4 JSONL 末行可能无换行符

claude 异常退出时 stdout 最后一块数据可能无尾部 `\n`，`readline` 会丢弃该行。
用手动 buffer 处理：`data` 事件里按 `\n` 切分，最后一段存 `partialLine`，
在 `stdout 'close'` 时手动 flush。

### 9.5 飞书限流（错误码 99991400 / 230020）

新消息发送约 5 req/s。`sendWithRetry` 对可重试错误 sleep 200ms 后重试一次：SDK 的
`rate_limited`（HTTP 429，SDK 已内置退避重试，此处仅作兜底），以及飞书业务码
99991400/99991401（频率控制）——后者被 `@larksuite/channel@0.7.1` 的 `classifyError`
归类为 `permission_denied` 且 SDK 对 `permission_denied` fail-fast，必须由
`shouldRetrySendError` 从 `cause` 链（`cause.response.data.code`）识别才不至于让
限流重试路径死掉。普通 `permission_denied`（如缺 scope）不重试。
run 卡片 patch 由 channel SDK 的 throttle + FIFO UpdateQueue 控制；thinking 与
tool use/result 恒常展示，更新量靠 throttle 和有损窗口控制。
单条消息卡片更新还有独立的 230020（`Update the single messages too frequently`）
限流：流式卡默认合批 250ms（≤4 次/秒），低于飞书约 5 次/秒的单条消息更新上限；
`patchWithRetry` 对 HTTP 400 + `response.data.code=230020` 按 1s/2s/4s 退避重试，
仍失败才交给上层兜底卡。230020 只加在 `message.patch` 的重试路径，不扩散到
reaction 等共用 `isRetryableDeliveryError` 的调用。

### 9.6 消息串行处理

并发处理多条消息会导致多个 claude 进程竞争 session、飞书回复乱序。
`Bridge.enqueue` 用 Promise 链保证普通消息和普通 cardAction 串行：

```typescript
// src/bridge/index.ts
enqueue(task: () => Promise<void>): void {
  this.queue = this.queue
    .then(() => task())
    .catch((err) => getLogger().error('[lark-remote] queue task error:', err));
}
```

`/stop` 和 stop cardAction 是控制操作，必须绕过该 Promise 链，直接调用
`Bridge.interruptCurrentRun()`。active run 保存 runId/userId/chatId，防止旧卡片或其他
会话终止当前 run。

本地没有 activeRun 时（恢复会话、上一个 bridge 实例或 DSH Web UI 起的 turn），
`/stop` 与恢复卡「终止」按钮改按 sessionId 走 `HostTurnStop`：只取当前
cwd/session 或卡片显式指向的 session，调 `DshRunner.cancelHostTurn()`
（`session/cancel` + `openTurnState` idle 校验），不扫描 activeRuns。取消 goal
turn 后，DSH goal-round-driver 会把 goal 置 `paused`（非 goal turn 则 disarm），
因此 stop 不会被下一轮立刻续上。

**lane 与执行 cwd 同源**：lane 键按入队时
`sessionStore` cwd 划分，而 `/cd`、`/ws use`、`ls.switch` 等斜杠命令绕过队列立即
改写 cwd。若执行时 `forwardToClaude` 重新 `resolveCwd`，会出现两条并行 lane 都
resolve 到新 cwd 的竞态——先到者占 `activeRuns`，后到者 busy-drop，排队消息静默
丢失。修复：`src/message-handlers.ts` 入队闭包把入队时 `workspace` 作为 `cwdOverride` 显式传给
`router.handle` → `bridge.forwardToClaude`，执行时以 lane 为准（空串回退
`resolveCwd`）。`finalizeRun` 的清理（`activeRuns.delete` + runner slot 回收）在
`try/finally` 的 finally 中执行（review）：finalize 期 `renderRunCard`
抛错也不得留下永久 busy 的 workspace。

**同批落地的三处加固**：

- 完成通知卡：`sendCompletionNotificationCard` 读会话内容带
  `maxEvents: 5`，发送走 `sendResult`（`enforceCardBudget` 兜底），不再直连
  connector——长会话卡片不会再超 28KB 被飞书静默拒绝。完成卡属于当前会话时，
  「切换到此会话」按钮改为「✓ 当前会话」并置灰，避免点击后重复生成恢复卡。
- bash `!` 进程：`BashProcessRunner` 在进程存活期注册到进程级 exit
  分发器（与各 agent runner 同源；DSH 的全局进程不归 runner 所有，故不注册），`/restart`/SIGTERM 时组杀 bash 及其子
  进程，run() 结束注销——`!sleep 3600` 不再孤儿化。
- 缓存：session 读取缓存统一「TTL 用缓存写入时间 + 有界
  LRU/FIFO」。

### 9.7 `/ls` 切换目标：与浏览对齐，不做子树限制

`ls.switch`（切换 cwd）与 `ls.browse`/`ls.file` 对齐，只校验"目标存在且是目录"，
不再要求目标是 cwd 的**任意深度后代**或**上级目录**。原因：

1. **同族 handler 已具备同等能力**：`ls.browse` 可浏览任意目录、`ls.file` 可上传任意
   ≤30MB 文件。能通过 owner 认证的攻击者不需要 `ls.switch` 也能达成同等/更大危害。
2. **真实边界是 owner 认证**（`src/binder.ts`）：消息与卡片回调都以单一 owner
   openId 强校验（`src/message-handlers.ts` 的 `handleCardAction` 调 `binder.isOwner`），子树校验是冗余纵深。

```typescript
// handleLsSwitch 的校验逻辑（src/router/index.ts）：
const resolvedTarget = path.resolve(targetPath);
if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isDirectory()) {
  return `路径无效: ${resolvedTarget}`;
}
const canonical = fs.realpathSync(resolvedTarget); // cwd 以 canonical 形式入库
this.sessionStore.setCwd(ctx.userId, canonical);
```

### 9.8 飞书重复推送与 cardAction 去重

飞书 WebSocket 是 at-least-once 投递，同一事件可能推送多次。SDK
`@larksuite/channel` 的 `safety.dedup`（`SeenCache`：内存 LRU + 可注入长期 cache）
负责去重：`pushMessage` 用 `msg.messageId`、`pushAction` 用
`card:{messageId}:{operator.openId}:{actionId}` 作为 seenCache key，TTL 内重复到达
直接丢弃。项目在 `src/connector/index.ts` 配置 `dedup.ttl = DEDUP_TTL_MS`（300ms）。

**cardAction dedup 的设计缺陷**：`actionId = tag|name|option|JSON.stringify(value)`，
**不含时间戳/事件序号/messageId**。同一用户在同一张卡上点同一个按钮，eventId 三段
全相同 → 第二次点击被 seenCache 当重复丢弃，handler 不执行。

**原地更新卡片的高危场景**：`updateCardInPlace` 不发新卡，用户始终在同一张卡上操作。
固定 value 的回调按钮（如 config 卡片保存、run 卡操作按钮）callback value 不变，
用户连点两次同一按钮时：

- 第一次：eventId 不在缓存 → 回调执行 → finally 把 eventId 加入 seenCache
- 第二次（TTL 内）：eventId 已在缓存 → **drop duplicate action** → 回调没执行，
  状态停在第一次的结果（如保存后按钮退回旧值）

`configActionQueue`（`src/router/index.ts`）的串行化救不了——被 drop 的事件根本没到 router。

**方案：调小 `DEDUP_TTL_MS`**（SDK 不支持 per-event-type 配置，ttl 全局作用于 message +
cardAction）。300ms 挡飞书瞬时重投递（<100ms 级），放过用户连击（慢点两次通常 >500ms）。
代价：削弱 message 秒级重投递防护——但飞书 WS 正常连接不重发，重连补发延迟常 >60s 本
就挡不住，串行队列（§9.6）兜底防并发，影响可接受。SDK 默认 12h、项目曾用 60s 都会误伤连击。

**原地更新逻辑的去重风险分类**（新增原地更新按钮时参考，统一用方案 1 即小 ttl 窗口去重）：

| callback value                                                                                                       | 风险     | 说明                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------- |
| 固定（`config.set`/`config.input`/`config.save`/`new-session`）                                                      | **高危** | 连击第二次被 drop 会卡死状态且 TTL 内无法恢复；靠 `DEDUP_TTL_MS` 小窗口放过 |
| 含动态字段（`stop`→runId、`queue.*`→messageId、`resume.use`→sessionId、`*.cd`→path、`ws.*`→name、`order.*`→orderId） | 低危     | 不同目标 actionId 不同天然安全；同目标连击第二次 drop 属幂等无害            |

**新增原地更新按钮的准则**：

1. callback value 尽量带动态字段（runId/path/sessionId 等），让不同操作的 actionId 天然不同；
2. 固定 value 的按钮（必然存在），不要把 `DEDUP_TTL_MS` 调大（>500ms 即可能误伤慢点）；
3. 连击需幂等的按钮（如 `order.exec`）即便方案 1 让连击通过，也由串行队列/runId 校验兜底，无破坏。

**无法在 stub connector 测试中复现**：测试直接调 `router.handleCardAction`，绕过 SDK safety
层；stub 不模拟 dedup。靠 `DEDUP_TTL_MS` 常量区间断言（`src/connector/dedup-config.test.ts`）
防回归 + 本节文档约束。

### 9.9 进程与单例

同一 `configDir` 只能同时运行一个 lark-remote 主进程。启动时 `InstanceLock` 读取
`<configDir>/lark-remote.pid`：若 pid 仍存活则拒绝启动，若 pid 已不存在则覆盖陈旧锁；锁文件存在但
无法读取或解析时按占用处理，不接管。进程退出时只清理属于当前 pid 的锁。

lark-remote 崩溃时 agent 子进程变孤儿。每次为某个 (workspace, agent) 槽位创建 runner 时
（`Bridge.getRunner` → `runner.killOrphan()`）读 `<configDir>/<agent>-*.pid`（按 workspace
隔离），先做进程身份校验（`ps -o command=` 匹配 binary，防 pid 复用误杀）
再对整个进程组发 SIGTERM；lark-remote 退出时（`process.on('exit'|'SIGINT'|'SIGTERM')`）
对进程组做 SIGTERM+SIGKILL 清理并删 pid 文件。

### 9.10 workspace.json 写入原子性

`/ws save` 写文件时进程崩溃可能产生截断 JSON。写临时文件再 `fs.rename`（原子操作）。
启动时 JSON 解析失败视为空 store，提示用户"配置损坏已重置"。

### 9.11 日志落盘与轮转

`src/logger/` 单例 `Logger`，**只写文件不写 stdout/stderr**。日志按本地日期
轮转（跨午夜自动换文件）：目录为 `<configDir>/logs/YYYY-MM-DD/`，文件名
`lark-remote-<pid>.log`（日期在目录名而非文件名中）。日志目录由 `configDir`
推导（`<configDir>/logs`），不可单独配置。级别由 `logging.level`
控制。同步写（`fs.appendFileSync`），日志量小，无需缓冲刷新。

`config/index.ts` 中 logger 初始化**之前**的致命错误（模板生成、校验失败、
YAML 语法错误）以及 `config/wizard.ts` 的扫码向导交互仍走 `console.*`
（stderr/stdout），因为此时 logger 尚未就绪；其余模块一律用 `getLogger()`，
不要新增 `console.*`。

两处**有意**的终端 UX 豁免：`src/index.ts` 的双开提示
（`InstanceAlreadyRunningError`——守护拉起时 stderr 重定向与否取决于拉起方，
终端直跑时必须可见，故 console.error 与 logger 双写）与 `--update` 分支
（类 `--help` 的 CLI 信息模式，输出面向终端而非日志）。

### 9.12 claude 空闲看门狗

`Bridge.forwardToClaude` 在 `runner.run()` 的 `for await` 循环上挂一个 15 分钟空闲
计时器，每收到一个 AgentEvent 就重置。若 claude 进程长时间无 stdout 输出（典型
表现：进程挂起、不退出也不产事件），计时器触发 `runner.stop()` 并把原卡片定型为
idle_timeout。这避免单个卡死的 claude 永久阻塞 §9.6
的串行 queue，导致后续消息全部排队无法处理。常量 `IDLE_TIMEOUT_MS = 15min`
在 `src/bridge/index.ts` 顶部。窗口大小由 `config.idle.watchdogMinutes` 控制（默认 15，可在 `/config` 卡片的"⏱️ 空闲"tab 调整）；设 0
视为关闭（卡片仍会定型为 idle_timeout，但永远不触发）。

**与 `/stop` 的区别**：watchdog 触发时调 `runner.stop()`（无 `immediate`），仍走
stopGraceMs（默认 5s）等待期，礼貌收尾。`/stop` 走 `runner.stop({ immediate: true })`，
SIGTERM 发完立刻 SIGKILL，不等 grace——用户主动停永远不等。`stopGraceMs` 因此
**只服务于 watchdog 自动 finish 路径**，没有用户命令控制它。

### 9.13 `/active` 与 `/resume` 的 session 状态判定

`/active` 不扫描文件系统，只显示本 lark-remote 进程内存中的活跃任务。
通过 `Bridge.getActiveRuns()` 获取 Agent 任务，`Bridge.getActiveBashRuns()` 获取 Bash 命令。
只显示 `terminal` 为 `running` 或 `finalizing` 的任务，已完成（done/error/interrupted）的任务不显示。
`/resume` 和 `/cd` / `/ws use` 自动恢复卡片使用 `readSessionContent` 读取最后一个用户输入
之后的会话内容。后台任务状态优先合并当前 lark-remote 进程内 `Bridge.getActiveRunFor(cwd)` 的
内存 active run；只有当 `activeRun.sessionId === sessionId` 且 terminal 为
`finalizing` 时才复用内存状态。JSONL 作为 fallback：`result` 后尚无
`permission-mode`，或尾部出现 `system.away_summary`，都显示为完成中——但必须叠加
mtime 新鲜度校验（`STALE_MS = 1h`，与 `isSessionActive` 同源）：一个已停止写入 1 小时以上的
文件不可能来自仍在运行的进程（任何已完成的普通 turn 都以
`result` 结束且没有 `permission-mode`，mtime gating 用来排除这类陈旧文件）。卡片 `stop` 按钮在
`interruptCurrentRun` miss 时（runId 不匹配或已退出）经 `bridge.sendResult` 回复
「该任务已结束，无需终止」，不静默 return。

如果 jsonl 完全找不到 user 消息（极旧/损坏），fallback 到读整个文件而不是返回空卡片，
避免 `/resume use` 拿到 sessionId 后只显示"已设置 session_id"纯文本而不出历史卡。

**usage 数据源（contextLength / compactCount）**：run 卡片完成时（done/error/interrupted）
的 context 长度与压缩次数从 jsonl 读，不走 stream-json——Claude CLI 的 stream-json 不发
`compact_boundary` 事件（它只持久化到 jsonl：
`{"type":"system","subtype":"compact_boundary","compactMetadata":{"postTokens":N}}`），
且 `result` 事件无 context 长度字段。`Bridge.forwardToClaude` 的 finish 路径调
`resolveFinalUsage(sessionId, cwd)`，经 `sessionReaderRegistry` 调 `readSessionContent`
聚合所有 `compact_boundary` 事件，得 `compactCount = 事件计数`；`contextLength =
max(末次 compact 的 postTokens, 末轮完整 prompt input+output+cacheRead+cacheCreation)`
——postTokens 只在 compact 刚发生时准确，session 继续增长就过期；cache_read 是 prompt
主体，漏掉会严重低估。**不可累加所有 turn**（N turn 累加得 N×context 虚假巨值，
regression: 55 turn 累加 3,328,386，实际 79,816）。`totalInput/totalOutput`
仍累加，保留备用。
`/resume` 末尾的 context 长度同源（`readSessionContent` 共用 `aggregateSessionUsage`）。

`ClaudeRunner.run()` 路径探针（`src/runner/index.ts`）：

- `spawn pid=... binary=... cwd=... sessionId=...` —— spawn 成功
- `spawn failed: ...` —— `proc.once('error')` 拒绝
- `wrote pid file path=pid` —— pid 文件写入
- `sending SIGTERM to pid=...` / `cleaned pid file ...` —— stop 路径
- `non-zero exit code=N stderr=...` —— 异常退出

**spawn-stage heartbeat**（关键）：spawn 成功到第一行 stdout 之间的窗口
（约 30 秒，OAuth 弹窗未响应、stdio fd 错位、cwd 不可达）**不被 §9.12 idle
watchdog 覆盖**——watchdog 在 `for await (runner.run())` 循环里，要等
`runner.run` 第一次产出事件才会启动。spawn-stage heartbeat 在 spawn 后
**立即**启动 30 秒 timer（WARN `spawn stage stalled`），第一行 stdout 到达
即清除 timer。

**不自动 stop**：spawn-stage stall 常需用户介入（重登 OAuth 或检查 cwd），
自动 SIGTERM 让用户更困惑。检测到后让用户决定 `/stop` 或 `Ctrl+C` 重新登录。
这与 §9.12 idle watchdog 自动 stop 是不同策略——watchdog 覆盖的是 stream
已发出但不再推进的窗口，通常确实是孤儿进程。

`Bridge.forwardToClaude` 路径探针（`src/bridge/index.ts`）：

- `forward entry userId=... cwd=... sessionId=... message=...`
- `workspace busy, dropping message userId=... cwd=...` —— 第 2+ 条进队列前被丢弃
- `activeRuns.set cwd=... runId=...` / `activeRuns.delete cwd=... runId=...` —— 增删配对
- `cardSession.start() begin/ok runId=...` —— 卡片流启动
- `runner.run() begin runId=... message=...` —— 进入 spawn 阶段
- `system.init received runId=... sessionId=...` —— 拿到 session_id
- `result event received runId=...` —— `result` 事件到达（**非终态**，CLI 可能在等后台任务退出）
- `runner stream end runId=... sawResult=...` —— 流结束
- `finally settle runId=... state.terminal=...` —— finally 段

**关键不变量**：下次同类事件（队列阻塞、activeRun 卡住不复位、spawn hang），
`activeRuns.delete cwd=... runId=...` 必须被记录——这是从日志还原"是否清理
干净"的唯一锚点。如果该探针缺失，永久阻塞会无声发生。

测试覆盖：`src/bridge/bridge.test.ts` `Bridge.forwardToClaude logging probes`
组 + `src/runner/claude/claude-runner.test.ts` `ClaudeRunner logging probes` 组，
用 `vi.mock('../logger/index.js')` 替换 `getLogger` 返回 `vi.fn()`，断言
特定探针字符串被调用。重构 logger 调用时同步更新断言。

### 9.16 `/active` 内存实现

`/active` 不扫描 `~/.claude/projects/`，数据全部来自内存：

- 数据来源：`Bridge.getActiveRuns()`（Agent 任务）+ `Bridge.getActiveBashRuns()`（Bash 命令）
- 判定逻辑：只包含 `terminal` 为 `running` 或 `finalizing` 的任务
- 好处：不受文件系统状态影响；用户只看「现在有什么在跑」；与 `/stop` 一致，都基于内存 runId。

**`Bridge.enqueue` 防御性检查**：非函数 task 溜进 Promise 链会污染整条 workspace
队列（表现为 `[lark-remote] queue task error: TypeError: task is not a function`
反复出现）。`enqueue` 入口加 `typeof task === 'function'`
守卫，非函数时 warn + 早退，不破坏后续任务推进。

### 9.17 卡片折叠（`collapsible_panel`）

所有卡片类型的次要信息用 CardKit `collapsible_panel` 包裹，构造工具在
`src/card/collapsible.ts`（`collapsiblePanel` / `collapsibleMarkdownPanel` /
`markdownDiv`）。卡片共享 builder 在 `src/card/card-helpers.ts`
（`sessionEventPanel` / `formatTimestamp`）——纯建卡函数，router 与 bridge 都只调用它。

**关键约束**：折叠是**视觉隐藏**，JSON payload 仍含全部内容，28KB 字节预算
（`CARD_BUDGET_BYTES`）仍需遵守。折叠减少的是视觉高度，不是序列化大小。

**取文侧约束**：`markdownDiv` 对内容做反斜杠转义（`\` → `\\`），测试从卡片
JSON 取 `lark_md` 文本断言原样路径时必须先还原（`tests/lib/card-view.ts` 的
`collectCardTexts` / `unescapeMarkdown`）。不还原时断言只在 Windows 上红——
Windows 路径天然含反斜杠，POSIX 宿主永远绿。

**飞书控制标签约束**：`lark_md` 把 `<link ...>` 当链接标签解析，缺 `href` 时
整卡 11311（markdown content parse error）；无效 `<at user_id="...">` 触发
100290（invalid user resource）。agent reasoning 里出现
`<link rel="alternate">` 或示例 `<at user_id="ou_x">` 就会让 run 卡更新与结果
回退全失败。`escapeMarkdown` 与 `collapsiblePanel` 标题统一走
`neutralizeFeishuMarkdownTags`（`src/card/markdown-neutralize.ts`），只中和
代码围栏和行内代码之外的标签形态（名称后接空白、换行或 `>`，含关闭标签）；
取文侧 `unescapeMarkdown` 负责还原。新增转义策略前必须有真实飞书失败用例
（`tests/feishu-live/escape-link-tag-regression.test.ts`）。

**Run card 折叠策略**（`src/card/run-renderer.ts` + `src/card/tool-render.ts`）：

| 内容                    | 折叠行为                                                             | 理由                                             |
| ----------------------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| Thinking                | 运行中 `expanded:true`，完成后 `expanded:false`                      | 运行时关注进度，完成后是次要信息                 |
| 工具（任意状态）        | **原生折叠面板**（与 thinking 同款，点标题展开）；正文按工具数量截断 | 与既有交互一致，零往返；体积靠截断而不是"不发送" |
| 运行中 / 失败的工具     | 默认展开                                                             | 用户在等结果；错误必须立刻可见                   |
| 正文 text block         | 不折叠，直接 markdown                                                | Claude 的回复是主要信息                          |
| 终态 footer / Stop 按钮 | 不折叠                                                               | 状态摘要必须可见                                 |

**工具 = 原生折叠面板**（2026-10-19 定型，中间试过一版"一行 + 服务端详情按钮"）：
点标题展开，零往返、无按钮。中间那版之所以被否掉：折叠不省字节（见上文），所以
正文只能"不发送"，展开就得回服务端重出卡；手机上多一次点击，按钮还挤掉标题宽度
（长 URL 被压成两行，用户截图反馈）。现在正文**始终随卡下发**，体积由
`toolOutputBudget()` 按工具数量缩放截断（合计约 8KB，单个 160–1200 字符），
`MAX_BLOCKS=24` 下 24 个工具 + 12 个思考面板实测 54 个元素 / 21.7KB，双预算内。
折叠/展开的客户端状态会随下一次 patch 复位（`expanded` 是发送时的默认值），
工具面板与 thinking 面板同此限制。

**工具渲染改进**（`src/card/tool-render.ts`）：折叠后的 header 显示智能摘要
（`✅ **Bash** — pwd`、`✅ **Read** — /repo/a.ts`），并附加本地时间戳；而非无意义的 `Tool0`。
`toolHeaderText` 按工具类型提取关键字段；`toolBodyMd` 按类型结构化渲染
（Bash→command/output 代码块、Read→file_path、Grep→pattern/path）。除
Claude/Codex 的工具名外，也认 DSH 的 snake_case 名字与参数（`glob`→pattern、
`web_search`→queries[]、`read_image`/`write`/`edit`→file_path、`todo_write`→
完成进度、`subagent`/`job_*`/`present`/`skill` 等），否则摘要会退化成空串。
截断常量：`HEADER_SUMMARY_MAX=80`（单字段）、`HEADER_DISPLAY_MAX=42`（**整条标题的
显示宽度**，CJK/emoji 记 2——面板标题必须一行，否则手机上会断在 URL 中间）、
`BODY_FIELD_MAX=600`、`OUTPUT_MAX=1200`、`BODY_TOTAL_MAX=2500`。

**工具身份回填**：opencode 的 ACP 在参数流式阶段先发 `tool_call`（part 创建时
`input:{}`，title 回落到工具名 `bash`），命令/路径随后由 `tool_call_update` 携带
（running 带 rawInput+title，completed 仅带 title）。translator 把它转成同 id 的
`tool_use` patch，reducer 按 id 原地合并 input/summary（首次见 id 仍新增）——否则
折叠面板只显示 `Bash` 而看不到命令。header 对重复的 summary/摘要去重（同一命令
不再渲染成 `ls — ls`）。kimi 的 Bash 由 `terminal/create` 自产，不走此路径；其
`tool_call_update` 的 content 是流式 args 文本（opencode 的是 shell 输出快照，故
opencode 覆写 `extractToolCallArgsText` 返回 undefined，避免把输出当成 args 追踪）。

**Session 内容卡片折叠**（auto-resume、`/resume <id>`）：每条 event 包在
`collapsible_panel` 中，最后 2 条默认展开（用户刚恢复需看最新内容），历史事件折叠。

事件口径（2026-10-19 修复，此前 resume 卡"只有工具调用、没有思考与输出"）：

- DSH 的 assistant 块类型是 `text` / `reasoning` / `tool-call`；`reasoning` 必须映射成
  `thinking`（一个真实 31-turn 会话里 reasoning 371 块、text 12 块，只认 text 就等于
  把整轮思考丢掉）；
- `tool/call` 与 `tool/result` **合成一个面板**（一次交互一个面板，不是两个）：
  标题 `🔧 bash — npm test`（失败 `❌`），正文是输出；
- 面板标题按显示宽度收敛（中间省略，保留工具名与文件名/副标题尾部），时间戳用
  `MM-DD HH:mm`（完整日期只为省那 7 个显示宽度）；
- reader 通过 `AgentSessionContentEvent.title` 直接给"标题即摘要"的事件命名，
  卡片侧只做兜底标签。

**Dashboard 卡片折叠**（`/active`）：每个 session 包在 collapsed panel
中，切换目录按钮放 panel 外保持可操作。/active 已重写为内存 dashboard（`buildActiveCardFromMemory`），显示 lark-remote 进程内存中的活跃任务，单卡展示。

**`/ls` 折叠**：同字母分组 >5 个 entry 时，整组按钮包在 collapsed panel 中。

**流式更新限制**：Run card 通过全卡 patch 更新（`controller.update()`）。
`collapsible_panel.expanded` 是**发送时**的默认态，客户端点击产生的展开/收起
不回到服务端——所以一次 patch 之后，用户手动展开的 thinking/plan 面板会回到
render 时的 `expanded`。**这条是客户端行为，API 侧无法断言**（`send`/`update`
都会成功，看不出区别），验证方式只能是人工：在测试会话里展开一个已完成的思考
面板，等下一次 patch（例如工具跑完）看它是否复位。已接受的代价：新事件通常
意味着上下文变化，且这两个面板默认就是折叠态。

工具面板同受这条限制（它也是普通 `collapsible_panel`）；
`tests/feishu-live/feishu-run-card-update.test.ts` 覆盖「发送 → 工具跑完 → 出现
失败工具」的 patch 链路。

### 9.18 `!` bash 命令：绕过串行队列 + 单卡流式

`!` bash 命令不启动 claude、不碰 session 状态，串行队列的设计目的（禁止并发
claude）对它不适用。因此 `!` 在 `src/message-handlers.ts` 走 immediate 分发（同 slash 命令），
**不进 `Bridge.enqueue`**，可与同 workspace 的 claude run 并行。

**分发**（`src/message-handlers.ts`）：`/stop` → immediate；`/xxx` → immediate；`!xxx` →
immediate（router 调 `bridge.executeBash`）；其余 → `bridge.enqueue`（claude）。

**跟踪**（`src/bridge/index.ts`）：bash run 用独立的 `activeBashRuns: Map<runId,
{bashRunner, userId, chatId, cwd}>`，按 **runId** 索引（支持同 workspace 多个 `!`
并发），**不进** `activeRuns`（claude 专用，按 cwd 单条）。两者分离避免互相覆盖。
`isBusy`/`isBusyFor`/`getAllActiveRuns`/`getActiveRunFor` 只反映 `activeRuns`，
bash 不出现在诊断卡 / `/ps` 视图（但 `/active` 会显示 bash runs）。

**`/stop`**（`interruptCurrentRun`）：遍历**所有**命中的 `activeRuns`（claude，调该 run
自己的 runner 实例 `stop` + `session.finish`），再遍历**所有**命中的 `activeBashRuns`
（bash，调 `bashRunner.stop({ immediate: true })`）。activeRuns 以 cwd 为键、多个
workspace 可以并行，因此不能停在第一条命中就 return：旧实现只停一个却回「已停止」，
另一个无声继续。返回值带 `stoppedCount`，`/stop` 在多条命中时如实
回报数量。bash 卡片是静态流式无 session.finish。卡片 stop 按钮带 `runId`，按
userId/chatId/runId 精确匹配（只停目标那一条）。

**中断后的 workspace-lifetime runner**：`/stop` 不立即 evict+dispose：
interrupt 的 await 窗口里 queue 链可能已推进下一条消息并拿走同一实例，立即 dispose 会
让长驻连接脱管）。只标 `staleRunnerSlots`；下一次**即将开跑**的
`getRunner(cwd, kind, { replaceStale: true })` 在槽位空闲（该 cwd 无 active run）时
evict 旧实例再新建。不要在 `hasRunCompact` / `killBackgroundJob` 这类只借 runner 看一眼
的调用上开 replaceStale，否则会平白换实例。不这么做的话，`/config` 改配置 + `/stop`
会让旧配置多跑一轮（旧实现靠 finalizeRun 的守卫消费 stale，而 `/stop` 已先摘槽位）。

**单卡流式**（`src/card/bash-card-session.ts`）：`BashCardSession` 仿 `RunCardSession`，
通过 `connector.streamCard` 建一张卡，`update()` 推 stdout/stderr patch，`finish()`
转终态，`settle()` 等 stream 关闭 + `updateCard` fallback。**不要**用多张
`sendWithRetry`（会发成多张独立卡片）。bash 卡片 running 状态带「⏹ 终止」按钮，
终态无按钮（`src/card/bash-renderer.ts`）。状态行与 run 卡同口径带
`⏱ 已用时`（起点在建卡时写入，终态 `finishedAt` 定格；随输出帧刷新），
命令文本单独一行——长命令放进状态行会在窄屏把整行撑断。

**死锁历史**：曾经 `!` 走 `enqueue → router → executeBash`，而 `executeBash` 又
复用 `this.queues` 二次排队 + `await taskDone`，形成自等待死锁（enqueue 的队列
promise 未 settle，executeBash 等 bashTask，bashTask 挂在该 promise 后）。修复
后 `executeBash` 直接 `await executeBashInternal`，不再碰 `this.queues`。

**SIGKILL 退出判断**（`src/runner/bash/runner.ts`）：`/stop` 用 SIGKILL 杀进程时
`exitCode` 保持 `null`、只有 `signalCode` 被设置。`run()` 的退出条件必须是
`proc.exitCode !== null || proc.signalCode !== null`，否则循环空转、`executeBash`
永不 resolve。

### 9.19 cardAction 分发原则：按操作语义分类，不按触发方式分类

**正确的心智模型**：**不产生 Claude 工作的操作，无论触发方式，都不应该进串行队列**。

串行队列（`Bridge.enqueue`）的存在目的是防止并发启动多个 Claude 进程（§9.6）。
一个操作是否需要排队，取决于它**是否会产生 Claude 工作**（即调用 `forwardToClaude`
spawn claude 进程），而不是它由 slash command 触发还是 cardAction 触发。

分类定义：

| 分类         | 含义                                           | 队列行为                                |
| ------------ | ---------------------------------------------- | --------------------------------------- |
| **控制操作** | 不 spawn claude，只读写 session/workspace 状态 | 免排队（`enqueueImmediate` 或直接执行） |
| **工作操作** | spawn claude 进程或排队等待 spawn              | 走串行队列（`enqueue`）                 |

现行实现：`isImmediateAction` 白名单（`src/router/index.ts`）按上述语义分类，控制操作
免排队，工作操作（`order.exec`、普通消息）走串行队列。

**直返白名单**：handler 返回 `{toast}`/`{card}`（`CardActionResponse`）时
还必须进 `src/message-handlers.ts` 按 `DIRECT_RETURN_CMDS`（`src/router/index.ts`）分发的
**直返分支**——`enqueueImmediate`/`enqueueConfigAction`
是 fire-and-forget 会吞掉返回值。已三次漏项（answer 家族 / order.textInput /
approval.planFeedback），新增这类 handler 必须同步加入直返分支 + 扩展 wiring 守卫
测试。审批响应（approval.*）尤其不能落串行队列（run 占用队列头会死锁）。

**回调响应必须显式携带 `card` 字段**：进直返白名单只是必要条件——回调响应必须**显式携带
`card` 字段**才能让飞书替换 pre-click 卡。只返回 toast + 单独调 `updateCardInPlace`
会被飞书"保持点击前状态"覆盖（toast 正常、卡片却卡在编辑界面/未刷新）。参考
排队编辑卡 `handleQueueInput` 的 `return { toast, card: { type:'raw', data } }`
模式；order.aliasInput/aliasRemove 曾踩此坑。

### 9.20 SDK throttle patch rejection detach 与 unhandledRejection 兜底

run 卡片流式 patch 走 SDK `@larksuite/channel` 的 throttle + FIFO `UpdateQueue`。
`Throttle.fireSoon` 用 `setTimeout(() => this.doFire())` 延迟触发，`doFire` 内
`(async () => { await this.fire(); })()` 创建一条 **detached Promise**——其 rejection
既不被 `RunCardSession.update()` 的 try-catch 捕获（`controller.update()` 调完
`throttle.note()` 立即 resolve，不等真正 patch），也不被 SDK 内部 await。patch 失败
（如飞书 230027「无权操作外部聊天」、卡片不存在、内容超限）时，该 rejection 冒泡到
`process.unhandledRejection`。

**兜底**：`src/index.ts` 的 unhandledRejection handler 调 `classifyRejection`
（`src/error-classification.ts`，纯函数便于单测）分类：

| 判定            | 条件                                                                                                                | 行为                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| **recoverable** | 502/503/504/ETIMEDOUT/ECONNRESET；或飞书 4xx 业务错误（`status∈[400,500)` 且 `data.code` 为数字，如 230027/230025） | 只记日志，进程继续     |
| **fatal**       | TypeError 等编程错误；HTTP 5xx；纯 HTTP 400 无飞书 code（非 SDK patch 路径的真错误）                                | release 锁 + `exit(1)` |

飞书 4xx 业务错误判 recoverable 的理由：只影响单张卡的某次 patch，不应拖垮整个 lark-remote；
后续 patch 仍可能成功。230027 曾被旧 handler 当
fatal 退出。

**重构提醒**：动 handler / `classifyRejection` 时保留 detach 逃逸回归测试
（`src/card/run-card-stream-error.test.ts` 的 `test_anchor_sdk_throttle_detach_rejection_escapes_session`：
模拟 `controller.update` 立即 resolve + `setTimeout` 异步 fire rejected patch，断言 rejection
冒泡到 `unhandledRejection`）与分类边界测试（`src/error-classification.test.ts`）。旧测试用
`controller.update: async () => { throw }` 同步抛出**无法复现 detach**——必须 `setTimeout`
异步 fire 才能模拟 SDK 的真实 detach 语义。

### 9.21 Token 统计统一口径（ccusage 对齐）

run 卡片 done 统计与 `/resume` 末尾统计共用 `formatUsageStats`（src/card/usage-format.ts），
统一对齐 [ccusage](https://github.com/sirmalloc/ccusage) 的 token 语义。**核心不变量**：

- **`Total = max(totalTokens, input+output+cacheRead+cacheCreation)`**。不能退回
  `input+output`——会漏掉 cache（codex/opencode 的 cache_read 动辄占输入 90%+）。
  无 `totalTokens` 时 total = 分项和（claude JSONL 无显式 total，由 reader 算分项和）。
- **`input_tokens` 处处表示「未命中缓存的输入」**：codex 由
  `input_tokens − cached_input_tokens` 推导，**jsonl 与 app-server 两条入口都要减**
  （`src/session/codex/rollout-reader.ts` 的 reader；`src/runner/codex/app-server/translator.ts`
  在收到 `thread/tokenUsage/updated` 时归一），pi/opencode/claude 的原值即非缓存。
  协议原生 `input_tokens` 含 cached（`total = input + output`），漏减会让 done 卡
  Input 等于 Context、cache% 分母重复计数、Total 被 `max(total, 分项和)` 抬高一倍。
- **codex `token_count` 是「每次采样一条」，单 turn 用量 = 该 turn 内所有采样之和**
  ：done 卡"本 run"与 `/resume` 都按 turn 汇总——`last_token_usage` 只是单次采样
  增量（实测一个 turn 内 7 次工具往返 = 7 条），只取最后一条会把多步 run 低报
  （实测 output 3,648 显示成 679、未缓存 input 3,022 显示成 212）。turn 边界取
  `event_msg.task_started`；app-server 链路在 `turn/started` 清零累加器，并用通知的
  `turnId` 归属闸门挡掉 resume 重放的上一 turn 用量。旧数据（无 `task_started`）
  退回末条 `last_token_usage`，再缺失时 `total − prev_total` 推导。累计用主线程文件
  最后一条真实 `total_token_usage`（拒绝 `{分量全 0, total=model_context_window}`
  的窗口哨兵）。**不是每条 `token_count` 都代表新请求**：turn/压缩边界会重发同一份
  用量（`last` 与 `total` 逐字段相同、total 未前进），压缩后还有一条分量全 0、
  只有 total 的窗口水位；两者不计入 flow，否则本 run 会大于会话累计并触发
  「累计异常」。**不能**用"最后一个 `token_count` 事件的
  `total_token_usage` 代表末 turn"——那是会话累计值，resume 长会话下会把整个会话
  的历史消耗当成单次 run（实测虚高约 240 倍）。
- **DSH 同样按 turn 汇总**：`assistant/message.usage` 每次模型调用（step）一条，
  带工具往返的 turn 有多条。live result 只累加 durable `assistant/message.usage`，
  同一 step 的 live `usage` chunk 只更新水位/做无事件时的兜底（两通道相加会翻倍）；
  jsonl reader 用 `turn/start`–`turn/end` 汇总末个 turn（无 turn 标记的旧数据退回末条）。
  只取末条会把多步 run 低报（实测 done 卡 Input 231 / Output 689 只反映最后一次采样）。
- **cache 百分比**：`cacheRead/(input+cacheRead)`（input 已是未缓存值，不再减一次）。
- **Cache create 行**：`cacheCreationTokens`（pi 的 `cacheWrite`、opencode 的
  `tokens.cache.write`）；codex 永远 0。
- **Context 行与上限百分比**：`contextLimit` 仅 codex 提供
  （`token_count.info.model_context_window`，每 turn 上报，可与 `last_token_usage`
  同事件读取）。有 `contextLimit` 时 Context 行渲染 `Context - X (Y%)`，
  `Y = round(contextLength/contextLimit*100)`，不 clamp；缺省（其他 agent、旧数据、
  运行中）只显示绝对量。`contextLimit <= 0` 视为缺失（防除零）。app-server 模式
  同一数值由协议 `thread/tokenUsage/updated` 的 `tokenUsage.modelContextWindow`
  提供（v2 schema 与 last/total 平级），经 result event `context_limit` 透传，
  jsonl 无该字段时 live 值兜底。
- **压缩卡「压缩前」水位**：codex 把摘要调用自身的 token_count 写在 `compacted`
  事件之前（真实落盘顺序：末轮 → 摘要调用 → compacted → 压缩后水位），所以
  「压缩前」必须取**摘要调用之前**那条非零 token_count 的 `total_tokens`。
  reader 用 `compacted.payload.latest_token_usage_record.usage` 识别这次摘要调用
  并回退一条；旧数据无该字段时退回最近一条非零 token_count（原语义）。漏掉这步
  会把摘要调用的消耗（实测 20 万级）当成压缩前窗口。

**透传链路与 scope 统一**：result event usage → `Bridge` 提取 live 值
（claude 原生命名 `cache_read_input_tokens`/`cache_creation_input_tokens` 与统一命名
都兼容）；进程退出后 `resolveFinalUsage` 读 jsonl。**flow 字段（input/output/cache/
total）：live 有 input/output 时全部用 live（本 run scope），否则 jsonl 兜底**；
codex app-server 的 `turn.completed` 透传协议 `tokenUsage.last` 的 turn 内累加
（每次采样一条，进门时按 turn 求和，live 口径），与 opencode 一致走 live 优先；
`contextLength`/`compactCount` 保持 jsonl
优先（水位/历史计数）。同一张卡片禁止混 scope（曾出现 Input 是本 run、Cache/Total
是 session 累计，cache% 分子分母不同源）。
→ `FinishMeta` → `RunState` → `run-renderer` 传给 `formatUsageStats`。

**jsonl 兜底的 flow 也必须是「末个 turn 的采样之和」**：opencode/kimi 的 ACP
`usage_update` 只带 context 占用（`used`/`size`），没有 input/output
拆分，因此这两个 agent 的 flow 永远走 reader 兜底；reader 若只取末条采样，
一次多请求 run 会按"末次请求"出数
（实测 25 请求的 run：input 20,040 显示成 543、output 10,358 显示成 1,250，而相邻
两张卡的"累计"差值才是真实消耗）。各自 turn 边界：opencode v2 = `idle` 消息
（opencode 自带的 turn 结束标记，取"其后仍有采样的最后一个 idle"，文件以 idle 收尾
时自动落到上一个 idle）；opencode v1 = 最后一条 user 消息（v1 无 idle）；
kimi = `turn.prompt`（整份 wire 都没有该标记的旧数据沿用"整份文件 = 一个 turn"）。
同一 turn 内多条 synthetic 消息（如 shell 完成事件触发的 synthetic）不构成新 turn，
中间没有 idle/turn.prompt 就并入同一轮。`contextLength` 始终取末条采样，不求和。

**reader 责任矩阵与回归史**：各 reader（8 个注册，名单单源 `src/agent-kinds.ts`；qoder 复用 claude reader 内核，不单列）的 turn 边界分别是 claude/pi = 末条真实
user 消息（已按末个 turn 汇总所有 assistant 消息）、opencode v1 = 末条 user、
opencode v2 = 末个 `idle`（末条采样后出现新 user 时 flow = 0）、kimi =
`turn.prompt`（空 turn 显示 0，不退回上一轮）、codex = `task_started`、dsh =
`turn/start`–`turn/end`、codebuddy = 逐请求日志的 `conversation_request_id`
（它的 jsonl 每个 turn 只落末次请求，reader 用 CodeBuddy 的逐请求日志汇总，
日志不可用才回退 jsonl）。`usageAuthority` 已拆分：`getUsageAuthority()` 只表达
flow 来源（opencode/kimi 为 `'jsonl'`；codebuddy 为 `'live'`，`_meta.usage` 带
逐请求 input/output），`usesLiveResultEvents()` 表达 result 事件语义
（pre-init 丢弃 / session 写回）。完整契约、2026-07 → 2026-11 的复发链与残留缺口见
[token-usage-scope.md](token-usage-scope.md)。

**`/resume` 由各 session reader 填充**：claude `aggregateSessionUsage`（`totalTokens`
= 分项和）、pi `extractUsage`（`totalTokens = usage.totalTokens`）、kimi 按
`turn.prompt` 汇总末个 turn 作 flow、opencode reader（`cache.write`/`total`；v2 按
`idle` 分段）、codex `readCodexRollout` 解析 `token_count`
事件（`raw = last_token_usage ?? subtract(total, prev_total)`，跟踪 `previousTotals`
做累计差；flow 字段按 `task_started` 汇总本 turn 的所有采样）、codebuddy 逐请求日志
（jsonl 只有末次请求，见 §9.21 与 token-usage-scope.md）。改 token **展示口径**
时仍需同时核对各 reader + `formatUsageStats` + lark-remote；**字段清单**已单源为
`UsageSnapshot`（`src/session-contract.ts`），原先手抄的 5 份可选字段清单改为
`extends` 它，加一个字段只改这一处。

**contextLength**：claude/pi reader 用 `max(末次 compact 的
postTokens, 末轮完整 prompt input+output+cacheRead+cacheCreation)`——postTokens 随
session 增长过期（实测低估 85-95%），pi 不再用 compaction 前的 `tokensBefore`；
codex reader 用末 turn raw `input_tokens`（含 cache 的完整 prompt 大小）；lark-remote 实时
路径 fallback `totalTokens ?? (input+cacheRead+cacheCreation+output)`（input 已非缓存，
不能只用 `input+output`）。

### 9.22 `/resume` 列表分页

**起因**：codex `/resume` 列表曾显示任意 walk 子集（`listCodexRollouts` 收集到
`limit*2` 条就 break 再排序，APFS 哈希序下最新目录常被跳过），且总数显示截断后长度。

**reader 契约**（`AgentSessionReader.listSessions`，各 agent 统一）：

```ts
listSessions(cwd: string, opts?: { limit?: number; offset?: number }): {
  sessions: AgentSession[]; // mtime desc 排序后的 [offset, offset+limit) 切片
  total: number;            // cwd 精确匹配的全集大小（分页前）
};
```

- 必须先对**全集**按 mtime desc 建立全序再切片；任何建立全序前的提前终止都错。
- 负 offset 按 0 处理（全部 reader 统一 `Math.max(0, offset)`，防静默空页）。
- `getNewestSession(cwd)` 内部 = `listSessions(cwd, { limit: 1 }).sessions[0] ?? null`。
- codex 的 `listCodexRollouts` 返回 `{ entries, total }`，基于 `getSessionIndex`
  （全量 walk + 首行 `session_meta` + stat mtime，5s TTL），只对页内文件全量解析。
- kimi 默认 limit 20，与其他 agent 对齐。

**router `/resume` 分页**：

- `RESUME_PAGE_SIZE = 5`；`/resume [agent] [N]` 的 N clamp `[1, 5]`，默认 5。
- 分页栏照搬 `/ls` 结构：`第 x/y 页 · 共 N 个会话` + `上一页`/`下一页` 按钮，
  仅 `total > pageSize` 时显示；N 为 reader 返回的真实总数。
- 新增回调 `resume.page`（value `{ cmd, agent, offset, pageSize }`）→ `handleResumePage`
  → `cmdResume(offset)` → `updateCardInPlace` 原地刷新；`resume.page` 是
  `isImmediateAction` 白名单成员（控制操作免排队）。缺 agent 字段回退 defaultAgent。
- offset clamp：`[0, 页对齐末页起点]`（末页起点 = `(ceil(total/pageSize)-1)*pageSize`，
  不是 `max(0, total-pageSize)`——后者会产生与分页栏不一致的滑窗，违反"翻页不错位"）。
  clamp 后**分页按钮的 value 必须用 clamp 后的 pageOffset 计算**（否则上一页按钮
  从越界页点击会再次 clamp 回末页，按钮假死，）。
- `pageSize` 经 handleResumePage 数值化 clamp `[1, RESUME_PAGE_SIZE]`，非法值不被当作 sessionId。
- 预算：每页 5 条 × 约 3 elements ≈ 15 elements（上限 200），字节远低于 28KB。
- **DSH 列表行内容**：DSH 0.2.x 的 `session/list` 自带 `projections.values.title` 与
  `turnOutline`（每轮 prompt/response），reader 把它们搬到 `AgentSession.title /
lastUserMessage / lastAssistantMessage`。列表卡直接渲染「标题 / 最近输入 / 最后
  输出」，前 5 行不再各拉一次 `session/page`（一次列表原本 15 次 curl，现在 1 次）。
  字段缺失或标题是占位符时回退旧的 summary/预取口径。详情卡头部同样优先用服务端
  末轮 prompt 作「最近输入」，与 agent 标题分成两段。

### 9.23 Compact 按钮按 runId 反查，不按「每 cwd 最新一条」

终态 run 卡片的 Compact 按钮只带 runId（渲染期 sessionId 可能还没到，runId 一定在）。
bridge 在 run 收尾时把该 run 实际使用的 sessionId + agentKind 记进 `compactableRuns`
（cwd → runId → 记录，每 cwd 保留最近 20 条），点击时按 runId 反查。

**不要退回「每 cwd 只留最新一条」**：compact 卡片动作走串行队列（§9.6），用户点旧卡片时
队列头还压着正在跑的 run，等它执行时新 run 已收尾并把单槽覆盖 —— 旧卡片的压缩必然回
`⚠️ 该任务已结束或不属于当前会话`，与 session 是否还在、能否压缩无关（2026-10-08 线上
缺陷）。按 runId 存让按钮自证身份，排队多久都不失效；只有不认识的 runId（进程重启后的
旧卡、别的 cwd 的卡）才回该文案。

**反查不按「当前 cwd」收窄**：记录里同时存该 run 自己的 cwd，查找是跨 cwd 的全局 scan
（`findCompactableRun`），压缩用 `target.cwd`。按钮属于「那一次 run」，与用户此刻在哪个
工作目录、排队期间有没有 `/cd` 无关 —— `/stop` 的 `interruptCurrentRun` 同样是全局按
runId 找、从不查当前 cwd，两条路径保持一致。用当前 cwd 收窄会制造两个误报场景：切了
工作区再点旧卡片、以及排队期间 `/cd`（compact 不在即时名单，`/cd` 完全可能插在点击与
执行之间）。即使侥幸命中记录，用错 cwd 也会去错目录找 session 文件与 runner 实例。

**记录写入与槽位所有权解耦**：`recordCompactableRun` 的唯一调用点
（`recordCompactableRunForTerminal`）固定在 `finalizeRun` 的 `finally` 里、
**`if (this.activeRuns.get(cwd) === activeRun)` 守卫之外**。外部中断（`/stop`、停止卡
按钮、`queue.immediate`）会先在 `interruptCurrentRunDetailed` 里删掉 `activeRuns[cwd]`
并把卡片置 `interrupted`，等 run 收尾时守卫已为 false；记账若跟着守卫走，中断后的终态卡
按钮永远反查不到记录，点 Compact 一律回
`⚠️ 该任务已结束或不属于当前会话`（与 session 是否还在无关）。
守卫只回答「cwd 槽位还归不归本 run」（删槽位 / 消费 stale runner）；记账回答「本次 run
结束了吗、用的哪个 sessionId」。**新增任何「终态副作用」（记账、快照、通知）时先问它属于
哪个问题**，不要顺手塞进清理块。

**按钮可见性 = 数据可得性**：渲染侧与记账侧用同一判据——本轮 `state.sessionId`
存在，或开跑前 store 里已有会话（`sessionFallbackAvailable`）。两者都没有（`/stop` 落在
`system.init` 之前、且此账号从未建立过会话）时**不渲染** Compact 按钮：这类卡没有可压缩
的上下文，给按钮就是给一个注定回「该任务已结束」的死点击。

### 9.24 队列身份 key 每次入队铸造，不复用卡片 messageId

排队条目的身份（`QueuedTask.messageId`，即 queuedTasks 定位、begin 路径取消判据、
queueCardMessages 卡片更新的 key）必须与「一次入队动作」1:1。**飞书卡片的 messageId 是
展示层 id，同一张卡可被点击 N 次（1:N）**，只能当回复目标（`taskMeta.feishuReplyTo`）。
唯一铸造点是 `CommandRouter.mintQueueTaskKey(kind, id?)`；调用方是非即时卡片动作
（`src/message-handlers.ts` 的 enqueue 分支）与 order.exec 文本钩子（`resolveOrderExecForQueue`）。

**同 key 的多条任务会三处同时串位**（2026-10-08 线上缺陷，连点同一张卡的 🗜 Compact
三次）：

1. 位置显示：`sendQueueStatusCard` 用 `findIndex(t => t.messageId === 本次点击 id)` 定位，
   三次点击命中同一条最早的兄弟 → 三张排队卡都显示「位置: 第 1 位 / 前面还有 0 条」。
2. 取消判据：入队无条件 `push`；轮到某条任务时 `beginQueuedTask` 用 `findIndex`
   按 key 找自己并 `splice`，找不到才视为已撤销。撞 key 时 `findIndex` 与
   `removeFromQueue` 都命中最早那条兄弟，撤销会作用到错误条目。
3. 卡片更新：`queueCardMessages` 也用同一 key，后注册的覆盖先注册的 → 「▶️ 已开始执行」
   打在最后一张卡上。

**移除与撤销卡单一收口**：`Bridge.removeFromQueue()` 在移除成功后**自己**触发
`updateQueueCardToCancelled`（fire-and-forget），router 不再手工配对。旧契约是「调用方
记得调」，漏一处卡片就永久停在「等待中」，而映射已被消费后再也修不回来。`updateQueueCardToCancelled` / `updateQueueCardToExecuting` 的卡片 PATCH 失败会
重试一次——一次网络抖动不该让卡片停在旧状态；两次都失败才放弃（映射清理后无自动修正）。

**点击路径必须让回调响应携带卡片**：后台 PATCH 只是非点击路径（如 `queue.immediate`
清除前方任务）的补偿。`queue.cancel` / `queue.immediate` / `stop` / `job.kill` /
`stop.session` 是卡片动作，回包要等 handler 返回；只做后台 PATCH 时，飞书会用
pre-click 快照覆盖它，卡片停在「运行中」、按钮继续可点。它们因此都把重建卡放进
`responseWithCard`（同 §9.19）。

实测症状：三次点击后三张卡都显示「第 1 位」，撤销/执行态落到错误条目。`QueueManager.enqueue`
现在对撞 key 打 `duplicate queue key` warn 作为 tripwire（不改行为，只留证据）——出现该
日志说明有人又把外部 id 当队列身份用了。

**新增可重复点击的卡片按钮时**：走非即时分支就会自动拿到铸造 key，不要再手工传卡片
messageId。

### 9.25 /config 卡片：一份草稿，所有已交互卡片同步刷新

`pendingConfig` 是**全局一份**草稿（`/config <key> <value>` 直写后清空、`/config`
文本命令沿用未保存草稿——既有语义，保持不变）。但**视图**是每张卡一份：只刷新被点击
的那张，其余卡片会停在旧视图上 —— 用户在旧卡上看到的和点「保存」实际提交的是两套
内容（2026-10-08 发现的缺陷；飞书卡片不会自动下线，旧卡随时可点）。

做法：`configCardIds` 记住交互过的 config 卡（有界 5 张，LRU 近似），任何一次编辑/保存
后由 `refreshConfigCards` 把草稿刷到每张卡。

**回调链与刷卡链拆开（性能约束）**：飞书卡片回调 3 秒上限，网络写不能进回调的
await 链。

- `config.set` / `config.input`：apply 段只改内存草稿；被点击的那张由回调响应体的
  `card: {type:'raw'}` 原地替换（零网络写），兄弟卡交给后台渲染队列。
- `config.save`：写盘 + 运行时传播同步完成后回包；切换 Agent 的持久化通知仍在回调
  内发送（锚定契约：成功不回 toast、失败才回退 info toast，且卡片刷新失败不得吞掉
  通知），但带 `CONFIG_SWITCH_NOTICE_BUDGET_MS` 预算——超时转后台补发，后台也失败
  才补一条文本回执。它是回调里唯一的网络写，无预算就会把已保存成功的操作报成
  「目标服务器超时未响应」。目录预取与兄弟卡 PATCH 进后台队列。
- **预算口径单源**：inline 响应体与兄弟卡 PATCH 都走 `budgetConfigCard`
  （`enforceCardBudget`）。只给其中一条裁剪，另一条会被飞书 `11310` 整卡拒绝，
  而 `patchCard` 失败会把这个 messageId 从 `configCardIds` 永久剔除。
- **退出前冲刷**：`/exit`、`/restart` 前依次冲刷入站装配、`flushConfigRender`
  与已提交队列工作，各自带固定预算（`EXIT_DRAIN_BUDGET_MS` /
  `CONFIG_EXIT_FLUSH_BUDGET_MS`）。长 run 不会把退出拖到结束；预算内没做完的
  工作随进程终止。
- `src/router/actions/config-render.ts`：串行 + 合并窗口（`CONFIG_RENDER_DEBOUNCE_MS`）
  的后台渲染队列。连点 N 次只扇出 1 次 PATCH；渲染时从**最新**草稿重建，最后一次
  状态赢；被点击的那张（`inlineMessageId`）跳过，避免同消息重复 PATCH 触发 230429。
- 兄弟卡只能走 `Bridge.patchCard`（best-effort，失败即从集合剔除）—— 不能走
  `updateCardInPlace`：卡片过期时它每次都会补发一张新卡，越点越多。

### 9.26 排队卡按 lane 占用者渲染：Compact 占队列时自报身份并禁用立即执行

**起因（2026-10-09 线上）**：用户点了一次 🗜 Compact，12 秒后发消息，收到的
排队卡写「⏳ 消息排队中 / 位置: 第 1 位 / 前面还有: 0 条消息在排队」，等了
7.8 秒（≈ 该次 Compact 的剩余时长）才开始执行。用户据此质疑"前面什么都没有，
为什么排队"。

**两个口径的差集**：开卡判据 `hasWaitingTasks` 看 lane
（`pendingOrExecutingCount > 0 || queuedTasks.length > 0`，含正在执行者），而卡片文案
`tasksAhead` 只数 `queuedTasks`（执行中的条目在 begin 时已 splice 出去）。只要 lane 被
**非消息任务**占住，就必然渲染成「排队中 / 前面还有 0 条」。

**不变量**：

1. **Compact 必须与 turn 串行**（同一 runner/连接/thread；`executeTurn` 的
   `_isRunning` 守卫 + `streamCompact` 的 `activeRuns` 占用检查）。不得为了消除排队
   而让两者并发。
2. **lane 占用者单源** = `QueueManager.executingInfo`（cwd →
   `{ slotId, messageId, kind, label, preview, startedAt }`）：begin 登记、settle
   清除，与 `executingSlot` 同寿命。清除必须校验 `slotId`，否则迟到的 settle 会清掉
   后继任务的记录（身份不用外部 id，同 §9.24 口径）。`messageId` 是该条目自己的
   队列 key，run 起始 hold 靠它定位「当前占用者」。
3. **头部两态**：`tasksAhead > 0` → 「⏳ 消息排队中」；否则「⏳ 等待当前任务结束」。
   `queueCardHeader` 是单源，`sendQueueStatusCard` 与 `buildQueueCardForEdit` 共用
   ——后者是点击回调响应的渲染路径，漏改会让编辑后的卡重现同一矛盾。
4. **`tasksAhead === 0` 不渲染「队列位置 / 前面还有」**：那段文案与"排队"字面矛盾；
   此时由「正在执行: `<label>`」交代占用者，但仅限可能挡住队列、需要用户归因的任务
   （`compact` / `command`）。占用者是普通消息时整行不渲染——用户刚发的就是消息，
   「💬 消息」与「💡 消息将按顺序执行…」都只是复述排队本身（2026-10-11）。
5. **占用者是 Compact 时禁用「⚡ 立即执行」**：该按钮走 `interruptCurrentRun`，会连带
   中断正在跑的压缩（压缩也注册在 `activeRuns` 里）。渲染层置灰 + 执行层
   `handleQueueImmediate` 守卫双保险（旧卡片仍带可点按钮）。「❌ 撤销」保持可用——
   它只移除等待中的消息，不触碰压缩。
6. **kind 显式声明**：`EnqueueOptions.taskMeta.kind`（`message` 缺省 / `compact` /
   `command`）决定卡片标签；压缩类动作清单单源在 `COMPACT_ACTION_CMDS`
   （`src/router/index.ts`），`src/message-handlers.ts` 同时用它决定 `editable`。
7. **queue.immediate 的 run 卡片排在最终 toast 之后**：handler 在入口用
   `holdQueueTaskRun` 登记一次性 hold，finally 释放；目标槽位照常 begin（排队卡翻
   执行态、begin 记账不变），但 `forwardToClaude` 在 `cardSession.start()` 前等
   当前 lane 占用者的 hold。停止/PATCH 的 await 窗口内队列链推进时，run 卡片也
   不会抢在 toast 前面。否则 toast 成为最后一条新消息，聊天列表预览停在 toast
   文案上，run 卡片标题（思考中 / 工具 / 完成）的后续变化不点进会话就看不到。
   锚点：`queue-immediate-feedback.test.ts` 的
   `test_anchor_immediate_toast_precedes_target_run_card`。

**测试锚点**：`tests/anchor/queue-card-arm/queue-card-arm.test.ts`
（身份 / 位置 / 按钮，见其中「排队卡按 lane 占用者渲染」一节）、`queue-immediate-guards.test.ts`
（执行层守卫）。

### 9.27 模型目录统一 SWR 同步读契约（config 卡永不阻塞事件循环）

所有 agent 的配置卡模型目录 loader（pi/codex/opencode/kimi，以及已成此模式的
qoder/codebuddy）共用一个同步读契约：`src/config/catalog-cache.ts` 的 `SyncCatalog`。

- 同步读（`buildFields` 路径）**永不因 TTL 过期而 spawn CLI**：命中快照直接返回；
  过期返回旧快照（stale）并点火一次后台异步刷新；键漂移（binary/配置目录/文件指纹
  变化）不返回旧清单，改回 fallback 并点火刷新——旧身份的清单冒充新身份会让卡片
  展示、甚至写回一个当前 binary/配置目录下不存在的模型 id。事件循环阻塞会拖住的
  不只是配置卡，还有正在流式 patch 的 run 卡。
- 后台刷新单飞（并发点火只跑一次），失败保留上次成功快照并落负缓存（下拉框不变空）。
- 冷启动（无快照且无在途刷新）保留一次同步加载，保证首帧就有真实清单；启动预热
  （`src/index.ts` warmXxx 系列）后生产路径几乎不会走到。
**新增 agent 接入模板**：目录 loader 必须实现为 `SyncCatalog`（同步读快照 + 异步
loadAsync），禁止在同步路径 spawn CLI；配置卡 builder 通过 `refreshCatalogs()`
暴露该 loader 的异步刷新入口（见 §9.29）。

### 9.28 codex app-server：通知必须按线程归属过滤，子 agent 线程不得污染会话指针

**起因（2026-10-09 线上）**：codex 会话在一次「并行都做」的 run 之后，后续每条
消息都以 `cannot resume an unloaded multi-agent v2 sub-agent through its parent`
收场，`/restart` 无效——被中断的会话再也恢复不了。

**机制**：app-server 把它已知的所有线程的通知复用同一条 stdio 连接广播。该 run
内父线程与 3 个子 agent（multi-agent v2）线程的 `turn/started` 交错到达，桥的
写回是「最后写入者胜出」，于是顶层会话指针被写成 depth-2 子线程 id。子线程
rollout 的 `session_meta.session_id` 是**父** id（`thread_source: subagent`，见
`rollout-reader.ts` 的 subagent 过滤），所以这个 id 在 session index 里根本不是
键：历史读 0 条、`thread/resume` 必失败。热连接时父线程还在内存，resume 子线程
能过（错误原文即 "resume the parent first"）；只有连接被空闲 TTL 释放或进程重启
后，才从「静默写错」变成「硬失败」。

**不变量**：

1. **通知按线程归属过滤**（`CodexAppServerRunner.handleNotification` →
   `belongsToActiveThread`）：只放行 `threadId === 本轮线程` 的通知；无 `threadId`
   的（部分 `warning`）放行；`serverRequest/resolved` 保持线程无关——审批按
   `requestId` 关联并结算，否则子 agent 的审批条目会永远挂在 pending。
2. **会话写回只认本轮线程**：`turn_started` / `result` 的 threadId 只能是本轮
   线程。子线程 id 一旦写进 store，`/resume` 与 auto-resume 都会把它当顶层会话。
3. **子线程的 `turn/completed` 与 `thread/tokenUsage/updated` 也不得进入本轮**：
   前者会提前结束 run（本轮正文丢失），后者会让 Context 用量串台。

**测试锚点**：`src/runner/codex/app-server/app-server-integration.test.ts` 的
`keeps sub-agent thread notifications out of the top-level turn`，fixture
`tests/fake-app-server/fixtures/subagent-thread-turn.json`（子 agent 的
`turn/completed` 特意排在主线程收尾之前，复现当时的引爆顺序）。

### 9.29 配置卡目录：先出缓存卡、后台探测、变化才补刷

**约束**：provider / 模型清单的真相源在进程外（CLI 输出、远端目录、端点
`/models`），观测有成本且可能失败；飞书卡片是发出后不自动更新的一次性 JSON，
改动只能靠回调 inline 响应体或 `Bridge.patchCard`。一次同步渲染不可能同时零等待
与绝对新鲜。速度归「发卡」，新鲜归「目录同步」——两者不绑在同一帧。

1. **触发**：只有四处——启动预热、TTL 过期 / 键漂移、打开 `/config`、用户点
   `config.refresh`。`config.set` / `config.input` 一律 `refreshCatalogs: false`，
   切换 agent 或 provider 不产生观测。
2. **观测**：打开 `/config` 在发卡前点火一次异步观测，只给
   `CONFIG_OPEN_PREFETCH_BUDGET_MS` 预算；超时立即用快照出卡，观测继续在后台跑。
   各 agent 通过 `AgentConfigCardBuilder.refreshCatalogs()` 接自己的异步 loader；
   不实现该方法的 agent 没有动态目录。
3. **收敛**：观测落地后比目录签名，只有不一致才 `scheduleConfigRender()`。判据
   单源在 `src/router/config/common/catalog-signature.ts`：编码 `buildFields()`
   产出的 select options（在 `enforceCardBudget` 裁剪之前取），不进时间戳、不进
   CLI 输出顺序。探测失败保留上次成功清单，签名不变则不补刷——对用户来说
   「探测失败」与「清单没变」看见的是同一张卡，不为此多付一次 PATCH。所有补刷
   走 `src/router/actions/config-render.ts` 的串行合并队列，不直接 `patchCard`，
   避开 230429 单消息更新频限与后到旧帧覆盖新帧。
4. **显式刷新不回 inline 卡**：被响应体原地替换的那张会被 `refreshConfigCards`
   的 `excludeMessageId` 跳过；`config.refresh` 只回 toast，让所有卡（含被点击
   那张）统一走 PATCH。显式点击总是补刷一次作为回执。
5. **草稿一致性**：新目录不含草稿里的值时，不静默改草稿（保存会写入用户没选过
   的值）；`buildSelectElement` 在目录非空时追加「（当前，已失效）」选项。目录
   为空表示没探到清单，保持空下拉走 builder 的 default 语义，不拿孤立的当前值
   冒充清单。
6. **键漂移不展示缓存**：旧身份的清单不得冒充新身份（§9.27）。键漂移时
   `read()` 返回 fallback，首帧不是缓存快照，观测完成后必定补刷。
7. **刷新按钮**：「🔄 刷新模型」收在第一个分区（当前 agent 配置区）的最底部、
   分区分隔线之前——刷新重取的是该 agent 的 provider / 模型清单，语义上属于
   整个配置区，不锚定某个字段。按钮行与表单行同构（左列 weight 2 空 +
   右列 weight 3），与控件列左右对齐、同宽；裸 `body` 级 button 会占满整行。
   交互控件直挂 `column/body` 的 `elements`，不套 V1 `action` 容器。显式
   点击回 toast「正在刷新模型清单…」，失败只落日志——清单没探到时卡片保持
   原样，与「没变化」不可区分是接受的行为。

**守卫**：`src/router/config/common/catalog-signature.test.ts`（签名判定、刷新
按钮位置、200861、大目录裁剪后控件保留）、
`tests/anchor/config-card-budget/config-card-budget.test.ts`（目录不变不补刷、
变化补刷、`config.refresh` 走 PATCH）。

### 9.30 codex app-server：`thread/resume` 必须排除全量历史

**故障形态**：长会话恢复既有线程时，每条消息都以 `transport closed` 失败，重拉
app-server 进程重试一次仍即刻复现；`/compact` 同样失败。

**后果**：该会话的所有后续消息（含 `/compact`）都不可用，且失败与消息内容无关。

**机制**：`thread/resume` 默认对 paginated thread 做 full-history hydration，把所有
turn 连同 items 塞进**一行** JSON 响应。会话越用越长，这一行会超过 transport 的
10MB 单行上限（`src/runner/common/jsonrpc/transport.ts` 的 `MAX_LINE_BYTES`），
transport 判 `parse_error` 并主动关连接；`ConnectionBasedRunner` 的
respawn-and-retry-once 只是重发同一个 `thread/resume`，于是再次撞同一行。压缩
不删 rollout 里的历史 items，所以 `/compact` 也走同一条死路。app-server 自己会
发 `deprecationNotice`：full-history hydration 已弃用，应改用
`excludeTurns: true` + `thread/turns/list` / `thread/items/list` 分页。

**约束**：`CodexAppServerRunner` 的 `thread/resume`（普通 run 与 `/compact` 两处）
必须经 `buildResumeParams` 构造并带 `excludeTurns: true`；桥不消费
`thread.turns`，排除全量历史无损。需要历史时按分页接口读取，不要让恢复路径
把整个会话背回来。

**守卫**：`src/runner/codex/app-server/app-server-integration.test.ts` 的
`excludes full-history hydration on thread/resume for an existing session`
（普通 run 的 resume 参数）与
`runs a compact operation to completion via thread/compact/start`（compact 的
resume 参数）。

### 9.31 codex 上下文窗口打满：终态错误必须可操作，用量哨兵不得入账

**故障形态**：上下文窗口打满后，turn 以 `status=failed` 收场，
`TurnError.codexErrorInfo=contextWindowExceeded`（v2 wire 为
`{type:'contextWindowExceeded'}`，旧版是裸字符串），原文是 "Codex ran out of
room in the model's context window…"。同一条 `token_count` /
`thread/tokenUsage/updated` 把用量写成哨兵
`{input/cached/output 全 0, total=model_context_window}`。
之后同一线程每次重试都立刻以同一错误失败。

**约束**：

1. 终态 error 文案改成可操作提示（压缩该会话或新建会话后重试）；subtype 仍是
   `error`，卡片照常渲染 Compact（codex 走 `thread/compact/start`）。
2. 哨兵不是消耗、也不是会话累计：flow 跳过，累计拒绝（见 §9.21）。
3. 识别顺序：`codexErrorInfo` 的 tag 优先，缺失时才按 codex 原文兜底；不要
   只靠 message 文案作为唯一判据。

**守卫**：`src/runner/codex/app-server/app-server-runner.test.ts` 的
`test_anchor_appserver_maps_context_window_error_to_actionable_message` 与
`test_anchor_appserver_turn_completed_context_window_exceeded_is_actionable`
（字符串与 tagged object 两种形态）；`src/session/codex/rollout-reader.test.ts`
的 `test_anchor_codex_ignores_context_window_sentinel_total`。
