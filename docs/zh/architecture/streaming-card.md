[English](../../en/architecture/streaming-card.md) | 简体中文

# 单卡流式输出架构

Run/Bash 卡片的 CardKit 2.0 单卡流式架构说明，覆盖数据流、状态机、渲染规则、预算控制与降级策略。

## 1. 目标

一次 agent run 在飞书侧正常路径只创建一张 CardKit 2.0 卡片：

- 运行期间原地更新 thinking、正文和工具摘要；
- 结束时明确区分 done、error、interrupted、idle_timeout；
- agent 进程只负责输出事件流，不参与卡片构造；
- 普通消息保持串行，`/stop` 和停止按钮可以立即中断当前 run。

卡片是有损进度摘要，不是完整 transcript。超出滚动窗口的内容不会持久化。

## 2. 已验证的 SDK 机制

当前依赖为 `@larksuite/channel@0.7.1`。

`channel.stream(..., { card })` 的 card 模式：

1. 发送 initial interactive card；
2. producer 获得 `CardStreamController`；
3. `controller.update(card)` 更新 controller 当前状态，由 SDK throttle；
4. SDK 通过 `im.v1.message.patch` 对同一 `message_id` 做全卡替换；
5. producer 返回后，SDK flush throttle 并 drain FIFO update queue；
6. `channel.stream()` Promise 最后才返回 `messageId`。

因此：

- CardKit 2.0 可以通过全卡 patch 实现单卡更新；
- controller ready 不等于 stream Promise 完成；
- `RunCardSession.start()` 只能等待 controller ready，不能等待整个 stream；
- 卡片默认不写 `streaming_mode`。该字段是否有客户端动效只能真机验证。
- 程序侧合批窗口默认 250ms（≤4 次/秒），低于飞书单条消息约 5 次/秒的更新上限；
  HTTP 400 + `code=230020` 由 `patchWithRetry` 按 1s/2s/4s 退避。

## 3. 数据流

```mermaid
flowchart TD
    msg["普通飞书消息"] --> q["Bridge work queue\n（按 cwd 分 lane 串行）"]
    q --> run["runner.run()\n（registry 按 agent 取实例）"]
    run -- "AgentEvent 流" --> reduce["RunState reducer"]
    reduce --> render["renderRunCard()"]
    render -- "controller.update()" --> patch["同一 message_id 全卡 patch\n（SDK throttle + FIFO）"]

    stop["/stop 或 stop cardAction\n（control lane，绕过 work queue）"] --> hit{"命中本地 activeRun？"}
    hit -- "是" --> interrupt["Bridge.interruptCurrentRun()\n→ finish(interrupted) + runner.stop()"]
    hit -- "否" --> host["HostTurnStop(sessionId)\n→ DshRunner.cancelHostTurn()\n（session/cancel + idle 校验）"]
```

核心模块：

| 模块                           | 职责                                                     |
| ------------------------------ | -------------------------------------------------------- |
| `src/card/run-state.ts`        | AgentEvent → 可渲染状态；终态幂等                        |
| `src/card/run-renderer.ts`     | RunState → CardKit 2.0 JSON                              |
| `src/card/run-card-session.ts` | controller-ready、producer-release、stream-done 生命周期 |
| `src/bridge/index.ts`          | active run、看门狗、session 同步、故障降级               |
| `src/connector/index.ts`       | `streamCard()` 与 `updateCard()` SDK 边界                |
| `src/message-handlers.ts`      | 消息入口与 stop control lane 分流                        |

## 4. RunState

主要字段：

- `runId`
- `terminal`: running | finalizing | done | error | interrupted | idle_timeout | goal_continuing
- `footer`: thinking | tool_running | streaming | null
- `reasoning`
- 有序 `blocks`: text 或 tool
- `finalAnswer`: 协议明确标记或终态推断出的最终回答，独立于 `blocks`
- `resultSubtype`、`errorMsg`、`idleTimeoutMinutes`

事件转移：

| 输入                                           | 状态变化                                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| system.init                                    | 记录 sessionId                                                                                                              |
| assistant.thinking                             | 按 itemId 分块：同块逐字追加 reasoning（不插分隔符），换块开新面板，footer=thinking                                         |
| assistant.text                                 | 合并相邻 text，footer=streaming                                                                                             |
| assistant.tool_use                             | 首次见 id → 新增 running tool；同 id → 原地合并 input/summary（opencode 的 tool_call_update 回填命令），footer=tool_running |
| user.tool_result                               | 匹配 tool id，置 ok/error 与 output                                                                                         |
| final_answer                                   | 写入 `finalAnswer`，并从进度 blocks 移除同一 item 的流式副本                                                                |
| result.success / result.error                  | finalizing（暂存 subtype/errorMsg，非终态）                                                                                 |
| result 但 agent 无 final_answer 标记           | 将最后一条非空 assistant text 提升为 `finalAnswer`（source=inferred）                                                       |
| CLI 进程退出（for-await 结束） + 仍 finalizing | done / error（lark-remote finally transition）                                                                              |
| 非零退出或 run 抛错                            | error                                                                                                                       |
| stdout 耗尽但无 result                         | error                                                                                                                       |
| `/stop` 或停止按钮                             | interrupted（可从 running 或 finalizing 转）                                                                                |
| 空闲看门狗                                     | idle_timeout                                                                                                                |

`finalizing` 是非终态：Claude Code CLI 2.x 在 main turn 结束写 `result` 事件后，若 turn 内启动了 `run_in_background` 任务，CLI 会等待后台任务退出才关闭 stream-json。所以 `result` 不再等于终态——只有 CLI 进程退出才算真正完成。卡片显示 `⏳ Claude · 完成中`（orange header），仍有 `⏹ 终止` 按钮（会杀掉主进程 + 后台子进程）。新消息依然按 workspace 串行队列排队等候，不打断后台等待。

终态只允许首次写入，后续 result、watchdog、stop 或异常不得覆盖。

中断来源在终态数据上可区分（`interruptedReason`）：`user_stop`（`/stop`、停止按钮）、
`approval_timeout`（审批超时自动取消）、`approval_cancelled`（用户在审批卡上点取消）。
显式原因优先于推断标记：审批曾经过期、随后用户又主动停止的 run 显示「已被用户终止」，
不再误报成审批超时。

`/stop` 落在「建卡中、run 还没开始」的窗口内时，卡片先定格 interrupted，桥在
`cardSession.start()` 之后直接收口，不再调用 `runner.run()`。这时 runner 还没有进程可杀
（spawn / 连接型 runner 的 `stop()` 在 `run()` 之前都是空操作，`run()` 入口又会重置停止
标记），不补这一道，agent 会在「已中断」卡片背后把整轮跑完。

## 5. CardKit 2.0 渲染

运行中卡片：

1. Header：`🤖 Claude`
2. 可选 thinking 摘要（标题显示 JSONL timestamp 的本地时间）
3. text/tool blocks（正文前缀和工具标题显示本地时间）
4. footer：正在思考、调用工具或输出
5. danger 停止按钮

停止按钮 payload：

```json
{ "cmd": "stop", "runId": "<uuid>" }
```

终态卡片：

| terminal        | Header                           | 注解                                                                                    |
| --------------- | -------------------------------- | --------------------------------------------------------------------------------------- |
| done            | ✅ Claude · 已完成               | subtype、无内容提示                                                                     |
| error           | ⚠️ Claude · 出错                 | 错误摘要                                                                                |
| interrupted     | ⏹ Claude · 已中断                | 已被用户终止                                                                            |
| idle_timeout    | ⏱ Claude · 已超时                | 空闲分钟数                                                                              |
| finalizing      | ⏳ Claude · 完成中               | 非终态；**保留** ⏹ 终止按钮                                                             |
| goal_continuing | ⏳ Claude · 本轮结束（目标继续） | 本轮 turn 已结束，但会话 goal 仍 active；会不会自动起下一轮看 activation（armed 才有，disarmed 写「目标未自动续跑」） |

终态不渲染 footer 和停止按钮（`finalizing` 除外，详见上表）。

`done` 的标题再按 goal 维度细分：goal `complete` → `✅ Claude · 目标已完成`；`blocked` →
`⛔ Claude · 目标被阻断`；`paused` → `⏸ Claude · 目标已暂停`；goal 读取失败（`known=false`）→
`✅ Claude · 完成（目标未确认）`，summary 首行同步写「本轮完成 · 目标状态未确认」。

### 5.1 goal 视图（DSH）

同一个 DSH 会话可以带一个长期目标（`goal` 投影：objective / phase / roundsStarted /
maxGoalRounds）。goal 是**跨 turn** 的自动续跑单元：`turn/end` 之后 12 ms 内
`goal-round-driver` 就可能起下一轮。因此：

- armed（或 activation 读不到）的 goal 在 `turn/end` 后**不收尾**：runner 现读
  `goals/get`，还有轮次余量就从最后一个 seq 重开 `session/follow`，把下一轮继续
  渲进同一张卡。每轮 `result` 先把卡片置为 finalizing；下一轮开始前补发 synthetic
  `turn_started` 把卡片拉回 running，并把上一轮回答归档进 blocks（标记
  `archivedAnswer`，不再参与下一轮的 finalAnswer 提升）。只有 complete / paused /
  blocked / disarmed / 轮次耗尽，或静默窗口（默认 10s）内没有新的 `turn/start`，
  才发终态 result；
- `goal_continuing` 因此只表示「流结束时 goal 仍 active」：disarmed（/stop、宿主
  重启、agent error）或静默窗口超时。armed 且正常续跑时卡片不会停在这个终态；
- 运行中卡片在状态行下方渲染 `🎯 **目标进行中** · 第 r/N 轮` + 目标摘要（长目标进折叠面板）；
- 收尾时若 goal 仍 `active`（disarmed 或静默窗口超时），终态是 `goal_continuing`
  （标题「本轮结束（目标继续）」），summary 首行写「本轮结束 · 目标仍在继续」，
  绝不出现「已完成」；
- `phase='active'` 只说明 goal 在 durable 状态上还活着，**会不会自动起下一轮**取决于
  宿主进程内的 `activation`（`goals/get`，投影里没有）：宿主重启、`/stop`、agent error
  之后 goal 仍是 active 但已 `disarmed`，driver 不再起轮。disarmed 时标题/summary 写
  「目标未自动续跑」，goal 区块写「不会自动开始下一轮（发消息继续）」；
- Compact 按钮只在「宿主马上会起下一轮」时隐藏（armed 或读不到 activation）：disarmed
  的 active goal 会话是空闲的，压缩可用，这类"最后一张卡"必须照常给按钮；
- goal 的 `complete` / `paused` / `blocked` 都是"不会自动续跑"，按普通终态收尾（`done`），
  但标题分别写「目标已完成」「目标已暂停」「目标被阻断」，blocked 另外展示阻断原因；
- 收尾复核读不到 goal（`known=false`）时不得宣布完成：标题写「完成（目标未确认）」，
  summary 首行写「本轮完成 · 目标状态未确认」；
- 投影快照里**没有 `goal` 域**（从未用过 goal 的会话）按「明确没有目标」处理，不产生
  `goal_state` 事件、也不进入 unknown 分支；只有投影存在但解析失败或读取超时才上报
  `known=false`。

数据来源只有宿主（`session/projections` 的 `goal` 值 + `session/control` 推送 +
`goal/change` 事件 + `goals/get` 的 activation），桥不自行推断"任务结束"。

## 6. 长内容预算

最终回答优先于进度信息。终态渲染时：

1. 先放状态、审批和操作按钮；
2. 再放完整 `finalAnswer`；
3. 有剩余空间才从新到旧回填工具、计划、思考和通知；
4. 放不下时先省略 summary，再进入溢出通道；溢出卡仍保留用量统计。

Codex app-server 直接消费 `agentMessage.phase = "final_answer"`。没有协议标记的
agent 在 `result` 或终态收尾时把最后一条非空 assistant text 提升为最终回答，
因此 Claude、opencode、Kimi、Pi 和 DSH 共用同一套保护。

最终回答的**全文**有两道保护：

1. 状态层：**只有最新一条 text 块**免于 `MAX_TEXT_CHARS`（12000 字符）窗口。
   它被更晚的正文顶替之后才退回窗口（`capStaleTextBlocks`，截断留
   `…（前 N 字符已省略）` 标记）。存储因此只多保留「当前这一段」，其余进度块
   照旧有界。所有 agent 的最终回答都落在「最新正文」上，所以这一条对所有 agent
   生效。
2. 协议层：runner 手里有完整正文时随 `result` 携带
   （`ResultEvent.finalAnswerText`）。DSH 的 durable `assistant/message` 一次
   到齐整段正文，translator 在 `turn/end` 时交给状态层；`promoteFinalAnswer`
   优先用全文，副本只作兜底。这一条不依赖流式 delta 拼接，重连丢帧也完整。

运行中（running / finalizing）的卡片仍是进度视图：正文按渲染预算（`TEXT_BYTES`）
窗口展示，终态才换成完整 `finalAnswer`。

状态层仍对普通进度内容限制内存增长，渲染层再按 UTF-8 字节截断：

- reasoning 保留有限窗口；
- 普通 text 只保留最新一段的全文，更早的退回窗口；`finalAnswer` 不受该窗口和
  `MAX_BLOCKS` 淘汰；
- tool input/output 截断；
- block 总数有上限；
- 工具块总数有上限（`MAX_BLOCKS`）；每个工具是原生折叠面板（默认一行标题），正文随卡下发并按工具数量截断；
- 整卡目标小于 28KB，测试要求小于 30KB。

预算使用 `Buffer.byteLength(..., 'utf8')`，不能使用 JavaScript 字符串 `.length` 代替。

单张卡片连“最终回答 + 必要控件”都放不下时，原卡显示
`_最终回答较长，完整内容见随附的 Markdown 文件_`。Bridge 把完整回答逐字写进
临时 `.md` 文件，作为**文件消息**发出后删除临时文件；文件内容必须与回答原文
逐字一致，不能静默截断。

正文交给文件后，卡片仍是这次 run 唯一的用量入口，统计不能跟着一起消失。
溢出卡按「完整 summary（含后台任务）→ 仅终态结论（done 即统计）→ 最小卡」
逐档收紧，只有装不下统计本身时才退到最小卡。

最终回答**永远不发纯文本**：纯文本会丢掉表格、代码块等 Markdown 结构，而且
和卡片正文重复。文件通道是唯一的溢出通道；文件发送失败时发一张提示卡
（同样不是纯文本），并在日志里留下完整回答的落盘路径。

表格数超限**不算**“放不下”：飞书单卡最多 5 张表（11310），超出的最旧表格被
删掉并在原位留 `_💡 前 N 个表格已省略_`，正文仍渲染在卡片里。这种情形禁止走
溢出通道——卡片已有正文，再发一份完整回答就是同一篇回答出现两遍
（2026-11-02 实机反馈）。文件通道只属于正文被标记替代的那一种。
run 卡在组装阶段按整卡统一裁剪表格（`capCardMarkdownTables`），覆盖
thinking/plan/text 多个字段；流式更新不经过静态 `enforceCardBudget` 也受此保护。

## 7. 并发与停止控制

普通消息和普通 cardAction 继续进入 `Bridge.enqueue` 的 Promise 链，保证最多一个 agent
run。

停止控制不能进入该 queue，否则会等当前 run 完成后才执行。入口规则：

- exact `/stop` 先调 `interruptCurrentRun()`；本地 activeRuns/bash 全部 miss 时，
  按当前 cwd/session 走 `HostTurnStop`（DSH `session/cancel` + idle 校验）；
- 恢复卡 / 自动恢复卡的「终止」按钮携带 sessionId/agent/cwd，直接走 `HostTurnStop`；
  宿主 goal turn 被取消后 goal-round-driver 会把 goal 置 paused；
- stop cardAction 优先使用按钮的 runId；回调里的卡片 `messageId` 也会传入；
- Bridge 校验 userId、chatId；runId 精确匹配优先。若 runId 缺失或不匹配，
  只有回调 messageId 正是当前 active run 的卡片时才按卡片身份命中；
- 旧卡片、其他用户或其他 chat 不能中断当前 run；
- finish 和 runner.stop 都允许重复调用。

成功中断不额外发送确认文本，原卡片的 interrupted 终态就是唯一反馈。

## 8. 错误与降级

### initial 发送前失败

继续消费 agent 事件，运行结束后发送一张静态终态卡片。

### initial 已发送后失败

优先调用 `updateCard(messageId, finalCard)` 定型原卡片。只有原消息也无法更新时，才允许
发送第二张兜底卡片。

### 已结束 run 的停止按钮

run 已退出但原卡因终态 patch 失败仍停在运行态时，点停止会先回「该任务已结束，
无需终止」，再用终态快照原地定型原卡（`updateCardInPlace`）。只回文本会让卡片
继续显示停止按钮，用户会反复点。

### Compact 卡片流失败

`/compact` 与 run 共用 `RunCardSession`，也共用「原地定型 + 静态兜底」：`settle()` 返回
`unsent`（卡片流没建起来或未能收尾）时补发一张静态终态卡。否则用户只看到
「Compact 已触发」和一条 reaction，既不知道失败也不知道原因。

### 兜底完成通知卡

流式卡失败后补发的完成通知卡同样按终态渲染标题与配色（done 绿 / error 红 /
interrupted 灰 / idle_timeout 与 goal_continuing 橙），不会再给出错的 run 写「会话已完成」。
完成卡属于当前会话时，「切换到此会话」按钮显示「✓ 当前会话」并置灰——此时按钮
没有可切换的目标，点它只会再生成一张重复的恢复卡。

### 防止永久阻塞

- controller ready 有 5 秒启动等待上限；
- stream 完成有 5 秒 settle 等待上限；
- agent 无 AgentEvent 默认 15 分钟触发 idle watchdog（`IDLE_TIMEOUT_MS = 15 * 60 * 1000`）；
- 所有 Promise rejection 都被观察并写日志。

严格单卡只承诺正常 stream 路径；故障路径遵循“优先原地定型”。

## 9. 配置语义

- thinking / tool_use / tool_result 恒常渲染，无显示开关；
- `RunCardRenderOptions` 仅承载卡片级元信息（agentKind 标题、compactSupported 按钮门控）。

## 10. 自动化覆盖

`src/card/` 与 `src/bridge/` 下大量单测覆盖：

- success/error result、非零退出、缺少 result；
- mixed content、tool result、所有终态（done/error/interrupted/idle_timeout/finalizing）与幂等；
- CardKit 2.0、runId、工具折叠、中文/emoji UTF-8 字节预算；
- stream 生命周期、启动/settle 超时、initial 前后失败降级；
- work queue、stop control lane、身份校验与 idle watchdog；
- 正常路径单卡且无结束分隔线；
- 230020 限流退避重试与默认 250ms 合批；
- throttle patch detach rejection 的 unhandledRejection 兜底。

跑测试：`bun test`；类型检查：`bun run typecheck`。

## 11. 飞书联调

真实飞书环境验收点（已上线，常规迭代维护）：

- CardKit 2.0 initial + patch；
- stop action 回调（绑 `runId`）；
- done/error/interrupted/idle_timeout/finalizing 客户端表现；
- 中文、emoji、大量工具和超长正文；
- 卡片 schema、限流（99991400 / 230020）及最终定型。

外部聊天权限错误（230027）等 4xx 飞书业务错误被 `classifyRejection` 判 recoverable，只记日志不退出进程。
