# 行内注释归档

> 由 `scripts/code-halving/relocate-comments.ts` 生成，勿手工编辑。
> 源码只保留首行摘要与关键不变量；长说明原文按文件与原始行号归档在这里。

## src/clone.ts

### L54 · `export function isValidCloneName(name: string): boolean {`

```text
/**
 * 校验用户指定的分身名字：路径分隔符、以 . 开头、尾点/尾空格（win32 会静默
 * 吞掉）、win32 非法字符（`<>:"|?*`，NTFS/Win32 API 拒绝）、win32 保留设备名
 * 一律拒绝。
 */
```

### L102 · `function spawnDetachedCloneBridge(targetDir: string): number | undefined {`

```text
/**
 * 默认新实例拉起：同入口 + 同参数，仅替换 --config-dir（detached，返回 pid）。
 * spawn 骨架（log fd / windowsHide / error 兜底）单源于 restart.ts。
 */
```

### L179 · `async start(nameArg: string | undefined, ctx: CloneContext): Promise<void> {`

```text
/**
   * 进入创建分身流程：确定新配置目录 → 发二维码 → 等扫码。
   * 目录已存在 / 名字非法时不进入流程（保持 idle），仅回错误说明。
   */
```

### L551 · `private copySessionState(targetDir: string, newOpenId: string): boolean {`

```text
/**
   * last-session.json 按 openId 重绑后复制。SessionStore 以 userId 为主键，
   * 旧应用的 openId 在新应用无效：只迁移旧 owner 的条目并挂到新 openId 名下
   * （cwd / 各 agent sessionId / 停车位 / 到达基线 / sessionCwds 原样保留——
   * session 文件在同一台机器上，分身实例自动恢复即可续聊）。其余用户条目
   * 不迁移：分身实例只服务新 owner。
   */
```

### L600 · `private cleanupPartialDir(targetDir: string): void {`

```text
/**
   * 写配置失败时清理半成品目录。守卫：只删内容全部是本次产物
   * （config.yaml / startup-contact.json 及其 tmp）的目录，混入其他
   * 文件时保留现场不动。tmp 形态两种都认：atomic-write 现行命名
   * （.{name}.tmp-{pid}-{ts}-{rand}）与旧版固定 `.tmp`（升级瞬间崩溃的残留）。
   */
```

## src/order/index.ts

### L25 · `export class OrderStore {`

```text
/**
 * Global persistent order store.
 *
 * Atomic write (tmp + rename) and corrupt-file recovery,
 * following the same pattern as WorkspaceStore.
 */
```

## src/card/text-truncate.ts

### L1 · `/** Feishu 11310 limit: max markdown tables per card. */`

```text
/**
 * UTF-8 byte-safe text truncation primitives.
 *
 * The core `fitUtf8` / `truncateUtf8` / `DEFAULT_TRUNCATE_SUFFIX` primitives
 * live in `src/common/truncate.ts`; this module only adds the card-specific
 * markdown-table helpers. Card callers import the truncation primitives
 * directly from common (no re-export shim).
 *
 * Why byte-safe: Feishu card size limits are measured in UTF-8 bytes, and a
 * naive `str.slice(0, n)` can split a multi-byte CJK/emoji codepoint, yielding
 * invalid UTF-8. `fitUtf8` iterates by Unicode codepoint (via `Array.from` /
 * `for...of`) so it never breaks a surrogate pair or a multi-byte sequence.
 */
```

### L18 · `export const CARD_BUDGET_BYTES = 28_000;`

```text
/**
 * Feishu 单卡字节上限（安全阈值）。
 *
 * 供 run-renderer（流式卡）、card-budget（静态卡）、bash-renderer（bash 卡）
 * 共用，避免三处各自定义后数值漂移。
 */
```

### L29 · `export function countMarkdownTables(text: string): number {`

```text
/**
 * Count the number of markdown tables in a string.
 *
 * A markdown table is identified by a separator line matching `/^\|[-: |]+\$/m`
 * (i.e. a line that starts with `|` and contains only `|`, `-`, `:`, spaces).
 * Each separator line corresponds to exactly one table.
 */
```

### L54 · `function findMarkdownTableBlocks(text: string): TableBlock[] {`

```text
/**
 * 按文档顺序定位字符串里的 markdown table 块。
 *
 * `truncateMarkdownTables`（单串）与 `enforceCardBudget`（整卡预算）共用这一份
 * 识别口径——两处各写一遍分隔行正数是下一个 bug 的温床。
 */
```

### L95 · `export function dropOldestMarkdownTables(text: string, maxDrop: number): string `

```text
/**
 * 删掉 `text` 中文档顺序**最旧**的至多 `maxDrop` 个 table 块（保留其余，含最新
 * 的那些），并在最后一个删除点插入省略提示。`maxDrop <= 0` 时原样返回。
 *
 * 与 `truncateMarkdownTables` 同一口径：删最旧、留最新。
 */
```

### L132 · `export function truncateMarkdownTables(`

```text
/**
 * Truncate markdown tables in a string to at most `maxTables`, keeping the
 * **newest** (last) tables and removing the oldest ones.
 *
 * 注意：`maxTables` 是**这一个字符串**的上限。飞书 11310 数的是**整卡**，
 * 表分散在多个字段时必须走 `card-budget.ts` 的整卡预算，不能逐字段调用本函数。
 */
```

## src/card/final-answer-file.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * 完整回答超出一张卡片时，落成 Markdown 文件随卡片发送。
 *
 * 为什么不再拆纯文本消息：拆出来的「完整回答（1/N）」与卡片正文重复
 * （同一篇回答用户看到两遍），而且纯文本会丢表格、
 * 代码块等 Markdown 结构。文件通道保留原文逐字不变，且只多一条文件消息。
 *
 * 调用方负责用后删除：`bestEffortUnlink()` 见 `common/fs.ts`。
 */
```

### L26 · `export function writeFinalAnswerFile(text: string, now: Date = new Date()): stri`

```text
/**
 * 把完整回答写进系统临时目录里的 `.md` 文件，返回绝对路径。
 *
 * 文件名带时间戳与随机后缀：同一分钟内的多个 run 不会互相覆盖，也不会在
 * 飞书里显示成同名附件。内容逐字写入，不做任何截断或转义。
 */
```

## src/card/bash-card-session.ts

### L5 · `export const BASH_OUTPUT_STORE_CAP = 24_000;`

```text
/**
 * Store-time 输出上限（字符，层①）。建议「store-time 截断，
 * 保留尾部，上限如 24~64KB」——取区间下界 24_000 字符（字符上限 ×4 字节最坏
 * ~96KB/字段）。渲染层本就只展示尾部（bash-renderer 截断到 12KB 字节），store 截断
 * 不影响显示内容，只保证内存有界：!yes / !cat 大文件不再把全部输出驻留在 session
 * state 与 bridge 局部变量。
 */
```

### L14 · `export function capBashOutput(value: string): string {`

```text
/**
 * Store-time 截断入口（层①/层④共用）。bridge 本地 output/stderr 与 session
 * state 都走它，保证任意路径驻留的字符串 ≤ BASH_OUTPUT_STORE_CAP 字符。
 * 调用方传入的 value 通常已 ≤ CAP（增量场景 output 恒 ≤ CAP，+chunk 后 ≤ CAP+chunk），
 * slice(-CAP) 成本 O(CAP+chunk)，不会把 O(n²) 截断问题带回桥接循环。
 */
```

### L24 · `export class BashCardSession extends CardSession<BashState, BashRenderOptions> {`

```text
/**
 * Streaming card session for `!` bash commands — the bash analogue of
 * RunCardSession. Holds a single BashState, renders renderBashCard, and
 * patches ONE card via connector.streamCard across the run's lifetime
 * (initial running → output updates → terminal), instead of sending many
 * independent cards.
 */
```

### L120 · `private applyCap(patch: Partial<BashState>): BashState {`

```text
/**
   * 合并 patch 并对 output/stderr 做 store-time 截断（层①）。
   * 截断发生在入口（store 时），渲染层无需再为大 state 付代价。
   */
```

## src/card/tool-render.ts

### L1 · `import type { ToolEntry } from './run-state.js';`

```text
/**
 * Structured tool rendering for collapsible panels.
 *
 * Adapted to lark-remote's `ToolEntry` type (which uses `status: 'running' | 'ok' | 'error'`
 * and stores `input` as an already-stringified value in some paths).
 *
 * Why this exists: the old renderer dumped `JSON.stringify(input, null, 2)`
 * which is verbose and buries the useful signal (command, file path, pattern)
 * under formatting noise. `toolHeaderText` produces a compact one-liner header
 * like `✅ **Bash** — pwd` so collapsed panels stay informative.
 */
```

### L23 · `export const HEADER_DISPLAY_MAX = 42;`

```text
/**
 * 面板标题的显示宽度上限（半角单位，CJK/emoji 记 2）。
 *
 * 手机（~390px 内容宽）上折叠面板的标题只有**一行**可用：减去图标与内边距约
 * 320px，按 ~7.5px/半角算 ≈ 42 个半角宽度（iPhone SE 更窄，超出时按 `·`/空格
 * 折行仍可读，但不能整段换行）。超过就折行，断点常常落在 URL 或命令
 * 中间。完整参数在展开后的正文里，标题只负责"哪个工具、
 * 动了什么"，并带上 `HH:mm` 时间戳（一起计入预算）。
 */
```

### L35 · `const BODY_TOTAL_MAX = 2500;`

```text
/**
 * Cumulative cap on a tool's full body markdown (input + output + code fences
 * + headers). Even with per-field caps, pathological tools (many input fields
 * + maxed-out output) can stack to multi-KB bodies which, multiplied across
 * panels, push the card past Feishu's per-element size limit. This is the last
 * belt across the whole rendered body string.
 */
```

### L44 · `export function toolHeaderText(tool: ToolEntry, suffix = ''): string {`

```text
/**
 * One-line header for a tool call:
 *   `⏳ **Bash** — pwd`
 *   `✅ **Read** — /repo/a.ts`
 *   `❌ **Grep** — pattern in path`
 */
```

### L78 · `export function toolBodyMd(tool: ToolEntry, opts: { outputMax?: number } = {}): `

```text
/**
 * Structured body markdown for a tool call. Renders input fields by tool name
 * (Bash → command, Read/Edit/Write → file_path, etc.) and output in a code
 * block. An explicit `toolHint` (declared by the runner, 信息保真) selects
 * the same rendering by family instead of name. There is no raw-JSON fallback
 * for unknown tools: `default` returns '' and unknown tools only surface their
 * args through the panel header's `summarizeInput` fallback.
 */
```

### L111 · `interface FieldInputSpec {`

```text
/**
 * 单字段输入渲染（Bash / Glob / ls 共用）：三块归一化结构完全相同的实现合并为
 * 一处，差异（取值 key、标签、是否按 BODY_FIELD_MAX 截断、是否用代码块围栏）
 * 由 FieldInputSpec 数据表达，逐字保持原有文案与 truncate 口径。
 */
```

## src/card/approval-render.ts

### L1 · `import type { ApprovalView, UserQuestion } from '../runner/types.js';`

```text
/**
 * renderApprovalArea: renders the approval request area in a run card.
 *
 * Renders command/file/permissions approval areas with button mappings.
 * Uses CardKit 2.0 (no tag:"action" container — 200861 rule).
 */
```

### L24 · `const APPROVAL_FIELD_BYTES = 1000;`

```text
/**
 * 审批区自由文本字段（reason/note/题面/描述/回执等 agent 产出的散文）的统一
 * 字节预算。这些字段此前无上限：实测 reason 30,000 字符 → 整卡 31,450 字节被
 * 飞书 11310 拒收，审批彻底不可见，run 只能挂到审批超时/看门狗。1KB 足以传达
 * 语义并支撑决策。
 */
```

### L35 · `const MAX_RENDERED_QUESTIONS = 5;`

```text
/**
 * 提问批次的渲染上限：题数 × 每题元素（选项行 + 输入框 + 按钮）撑爆的是元素
 * 数预算（实测 8 题 × 5 选项 = 144 元素 > 90 上限 → 11310 整卡报废）。超出的
 * 题折叠为计数提示；被折叠的题无法在卡上作答（整批「跳过」与 Web UI/终端
 * 兜底），仍远好于整卡被拒、一题都答不了。
 */
```

### L47 · `const APPROVAL_AREA_ELEMENT_BUDGET = 50;`

```text
/**
 * 审批区自身的元素数预算：卡总预算（MAX_CARD_ELEMENTS=90）减去状态行 / goal /
 * summary / 操作行等骨架（约 20 个，含极端情况的余量）后的安全份额。按已渲染
 * 元素数**自适应**截断——固定题数 × 选项数的组合上限挡不住「少题多选项」与
 * 「多题少选项」的两种组合（一行选项 = column_set + button + div 共 3 个
 * 元素，5 题 × 5 选项就 ~92 个）。
 */
```

### L71 · `function pushIf<T>(arr: T[], el: T | null): void {`

```text
/**
 * Append a possibly-null element to the array (convenience for optional divs).
 * If the element is null, nothing is appended.
 */
```

### L90 · `export function renderApprovalArea(`

```text
/**
 * Render the approval area for a run card.
 * Returns an array of CardKit 2.0 elements to append to the card body.
 */
```

### L131 · `export function renderApprovalAreaCompact(`

```text
/**
 * 紧凑审批区（run 卡 skeleton/truncatedSkeleton 兜底档专用）：固定小体积的
 * 「标题 + 摘要 reason + 决策按钮」，不渲染正文/选项/题面。
 *
 * 为什么需要：完整审批区是唯一不受估算器管辖、也不参与 degraded/extreme 分层
 * 裁剪的区域； pathological 输入（超长 reason、题数×选项爆元素数）会让所有兜底
 * 层一起超限，超限卡被飞书整卡拒收（11310）→ 审批不可见。兜底层换用本入口后
 * 结构性保证 ≤ 几个元素 + ≤ 1KB 文本，审批入口（红线）在任何降级档都活着。
 */
```

### L186 · `function renderDecisionButtons(`

```text
/**
 * Render approval action buttons from the real protocol decision list.
 * accept and decline are always offered (decline is a universal safety
 * affordance even when the server omits it); acceptForSession and
 * acceptWithExecpolicyAmendment appear only when the server offers them.
 */
```

### L251 · `function renderToolApproval(approval: ApprovalView, expired?: boolean, runId?: s`

```text
/**
 * 通用工具权限请求（kind === 'tool'）：展示工具名 + 用途说明（reason）+ 原始
 * input（若有）。ExitPlanMode 走独立计划审批分支（计划全文 + 修改意见输入）。
 */
```

### L362 · `function renderPlanFeedbackInput(requestId: number | string, runId?: string): ob`

```text
/**
 * 计划修改意见输入行：输入后提交（移动端键盘回车/完成键，桌面端右侧提交图标），
 * input_value 经 connector raw 事件回传（CardKit input 的 input_value 会被
 * SDK normalizer 丢弃，必须走 includeRawEvent 路径，同 answerNote）。
 */
```

### L493 · `function renderFileDiff(diff: string): string {`

```text
/**
 * Render a file-change diff as a fenced code block.
 * Truncates to protect the 28KB card budget and neutralizes triple backticks
 * that would break the markdown fence (飞书 11311 类解析错误防线).
 */
```

### L674 · `function renderQuestionBlock(approval: ApprovalView, qIndex: number, runId?: str`

```text
/**
 * 渲染单题区块：题面 + 详情面板 + 选项行/输入框 + （多选）提交按钮。
 * 从 renderQuestionApproval 的循环体抽出；循环保留题数/元素预算裁剪与
 * 卡片装配。交互组件（按钮/输入框）继续直挂 body elements——本函数输出
 * 必须始终被 expectNoV1ActionContainer 断言覆盖（200861 红线，见
 * run-renderer.test.ts 的 question 系列）；nonce 仍由各交互元素生成时
 * 各自调用一次 mkNonce()，不在块外缓存复用。
 */
```

### L743 · `function renderQuestionDetail(detail: string | undefined): object | undefined {`

```text
/**
 * 题面外的补充正文（DSH plan-review 提问把计划全文放这里）：必须随题渲染，
 * 否则用户是在「看不见计划」的情况下批准。与 ExitPlanMode 的计划面板同口径：
 * 反引号中和 + 表格限数 + 字节预算折叠展示。
 */
```

### L854 · `function renderOptionRow(`

```text
/**
 * 选项行：左按钮右描述（固定 100px 按钮列保证对齐），单选/多选图标区分。
 * 与 renderAnswerInput 分开以便自由文本题不渲染选项行。
 */
```

## src/card/card-budget.ts

### L10 · `/**`

```text
/**
 * 静态卡片体积保护
 *
 * 用于：auto-resume, /active, completion notification 等静态卡片
 * 不适用于：run-renderer 的流式卡片（已有独立保护）
 *
 * Docs: https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukz/feishu-cards/card-components/containers/collapsible-panel
 */
```

### L19 · `export const MAX_CARD_ELEMENTS = 90;`

```text
/**
 * 飞书单卡「元素」总量上限（实测）。
 *
 * 2026-10-19 用真实 API 在测试会话探测（`tests/feishu-live/feishu-card-element-total-limit.test.ts`
 * 与 `feishu-workspace-card-limit` / `feishu-order-active-card-limit`）：
 *
 * | 形状 | 结果 | elements 计数 |
 * | --- | --- | --- |
 * | 顶层平铺 99 个 div | ✅ | 99 |
 * | 顶层平铺 100 个 div | ❌ 11310 | 100 |
 * | 单列 column_set 内嵌 98 个 div | ✅ | 99 |
 * | 单列 column_set 内嵌 99 个 div | ❌ | 100 |
 * | `/order` 旧结构 20 行 | ❌ | 103 |
 * | `/ws` 旧结构 20 行 | ❌ | 101 |
 * | `/ws` 分页 15 行（整卡 227 个 JSON 对象） | ✅ | 80 |
 *
 * 判据是**递归统计 `elements` 数组成员**（不含 `columns`）**≤ 99**：所有实测的
 * 成功/失败点都被它分开，而"整卡 JSON 对象数"分不开（`/ws` 分页卡 227 个对象
 * 能发出去，平铺 100 个 div 只有 205 个对象却失败）。
 *
 * 另一个独立维度：单个 `column_set` 的列数（实测 66 列通过、67 列失败）。本仓库
 * 所有卡片的列数都在 3 以内，用不到这个上限，仅在此记录以免再次误判。
 *
 * **旧结论勘误**：仓库曾把 `230025` 记为「elements 过多」。本次探测中它一次都
 * 没有出现；元素超限统一是 `230099 / ErrCode: 11310 element exceeds the limit`。
 *
 * **补充判据（2026-11-08 实测）**：`elements` 数组成员数只是近似——它漏算了
 * 文本、列、按钮、select 选项等同样带 `tag` 的节点。真实边界是**整卡所有带
 * `tag` 的节点 ≤ 200**（见 `FEISHU_MAX_CARD_COMPONENTS`）。对纯 div 卡片两者
 * 恰好等价（每个 div 带 1 个文本节点），但对 `column_set` / `select` 密集的
 * 卡片，`elements` 会明显低估：15 行模型列表 + 24 个 select 选项的配置卡
 * `elements` 只有 78（低于 90），`tagged` 已达 201，仍被 11310 拒绝。
 *
 * `MAX_CARD_ELEMENTS` 取 90（相对实测 99 留 10% 余量），用于渲染前的保守裁剪。
 */
```

### L56 · `const FEISHU_MAX_CARD_COMPONENTS = 200;`

```text
/**
 * 飞书单卡「组件」总量上限（实测，含）。
 *
 * 判据是**整卡所有带 `tag` 字段的节点**：div / column_set / column / button /
 * input / select / plain_text / lark_md / select 的每个选项文本 / header 标题。
 * 2026-11-08 真实 API 探测的通过/失败点（`tagged` 为整卡计数）：
 *
 * | 形状 | tagged | 结果 |
 * | --- | --- | --- |
 * | 配置卡 15 行模型 + 23 个选项 | 200 | ✅ |
 * | 配置卡 15 行模型 + 24 个选项 | 201 | ❌ 11310 |
 * | 顶层平铺 99 / 100 个 div | 199 / 201 | ✅ / ❌ |
 * | 单 column_set 内嵌 98 / 99 个 div | 199 / 201 | ✅ / ❌ |
 * | 单个 column_set 66 / 67 列 | 200 / 203 | ✅ / ❌ |
 * | 79 elements 的 select 密集卡（27 个选项） | 187 | ✅ |
 *
 * 边界正好落在 200：`tagged <= 200` 通过，`>= 201` 报 `11310 element exceeds
 * the limit`。字节数不是判据（同形状 30KB 文本通过，13KB 的配置卡被拒）。
 */
```

### L77 · `export const MAX_CARD_COMPONENTS = FEISHU_MAX_CARD_COMPONENTS - 10; // 实测 200 留 `

```text
/**
 * 渲染前的保守组件预算（相对实测 200 留 5% 余量）。
 *
 * 必须高于「纯 div 卡片按 `MAX_CARD_ELEMENTS` 裁到 90」时的组件数（90 个 div +
 * 90 个文本 + header 标题 = 181），否则元素预算与组件预算会互相打架。
 */
```

### L85 · `interface CardCounts {`

```text
/**
 * 卡片递归的 `elements` 数组成员数（`columns` 不计数）——与飞书实测边界对齐。
 *
 * 注意与"JSON 对象总数"不同：`column_set` 的 `column` 对象不计入，button 的
 * `behaviors`/`value` 也不计入。用它做预算才既不误伤能发出去的卡片，也不放过
 * 真正超限的卡片。
 */
```

### L130 · `export function countCardComponents(card: unknown): number {`

```text
/**
 * 卡片递归的「带 tag 节点」总数——与飞书 11310 的真实边界对齐。
 *
 * 包含 `elements` 成员、`columns`、以及它们的文本/占位/选项等全部子节点，
 * 也就是渲染树上每个组件节点。用于补上 `countCardElements` 对 `column_set`
 * 与 `select` 密集卡片的低估（见 `FEISHU_MAX_CARD_COMPONENTS` 的实测表）。
 */
```

### L150 · `interface CardText {`

```text
/**
 * CardKit 2.0 卡片 JSON 的最小结构（仅本模块裁剪关心的字段）。
 *
 * 用结构化类型替代 `any`，让 count/truncate 两套遍历共享同一棵树的形状。
 */
```

### L262 · `function enforceElementBudget(`

```text
/**
 * 元素总数超限时的裁剪：先丢最老的面板，再交给字节路径继续降级。
 *
 * 与字节路径分开是因为成因正交：字节超限来自内容长度（截断内容即可），元素
 * 超限来自元素个数（只能删元素）。两条路径共用 `getPanelIndices`。
 */
```

### L318 · `/**`

```text
/**
 * Byte-budget enforcement, extracted so table-limit fix can delegate to it
 * when table truncation alone doesn't bring the card under the byte limit.
 *
 * 裁剪判定是**结构化**的：所有 collapsible_panel 都是待裁剪对象，不看面板
 * 标题文本。历史教训：旧实现用
 * emoji 标题模式（🤖👤💭🔧🟢🔴）识别「会话事件面板」，但真实
 * sessionEventPanel 产出的标题是裸英文 type 名（emoji 在事件正文而非标题），
 * 导致裁剪阶段对真实 resume 卡零命中，任何 >28KB 的卡片无裁剪直通极端降级，
 * 整卡被替换成一句话。
 *
 * 渐进式降级（每级仍超限才进入下一级）：
 *   阶段1 逐面板截断内容（maxPanelContentBytes）
 *   阶段2 限制面板数量（删除最老，maxEventPanels）
 *   阶段3 丢弃全部面板，保留骨架（header/usage/按钮）+ 省略提示
 *   阶段4 截断剩余顶层 div 文本
 *   阶段5 裁下拉选项（最长的先裁，保留选中项与全部控件行）
 *   阶段6 兜底：丢弃最旧的顶层元素（配置卡以外的行式卡片）
 *   阶段7 最终兜底 minimal card（骨架本身已超限的病理场景）
 */
```

### L338 · `interface ByteBudgetContext {`

```text
/**
 * 字节预算降级各阶段共享的可变状态。
 *
 * 降级阶段与判定各自需要读写同一批计数；显式装进 ctx 后，各阶段是模块顶层
 * 命名函数，外层 `enforceByteBudget` 只做线性编排，不持有分支决策。
 */
```

### L406 · `function elementBudgetExceeded(ctx: ByteBudgetContext): boolean {`

```text
/**
 * 元素总数或组件总数是否超预算——把「裁剪后要补的省略提示」算进去。
 *
 * 提示本身占 1 个元素 / 2 个组件（div + 文本）；只按裸数量裁到恰好 MAX，
 * 补提示后就会越界，所有裁剪/判定共用这一个口径。提示对「删了面板/元素」与
 * 「裁了下拉选项」两种情况都要预留（任一来源非空都会写提示）。
 */
```

### L533 · `function dropOneSelectOption(sel: CardElementNode): boolean {`

```text
/**
 * 删一个选项：从尾部删，但绝不删选中项（选中项在尾部时改删它前一个）。
 *
 * 保留原顺序而不是把选中项提到队首：选项顺序（provider 分组/字母序）本身是
 * 信息，裁剪不该顺手重排。
 */
```

### L626 · `function insertOmittedHint(ctx: ByteBudgetContext): void {`

```text
/**
 * 在卡片头部插入一条「省略了什么」的提示；没有任何省略时什么都不插。
 *
 * 事件口径（面板/元素被整块丢弃）与选项口径（下拉列表被收缩）分开命名：
 * 配置卡上没有「事件」，把裁掉的选项写成「事件未显示」会让人以为会话丢内容。
 */
```

### L645 · `function getPanelIndices(elements: CardElementNode[]): number[] {`

```text
/**
 * 获取所有 collapsible_panel 的索引（结构化判定，不看标题文本）。
 */
```

### L658 · `function walkCardElements(elements: CardElementNode[], visit: (el: CardElementNo`

```text
/**
 * 遍历卡片元素树（含 collapsible_panel.elements 与 column_set.columns[].elements）。
 *
 * 计数与裁剪两条路径共用同一遍历，避免两套递归漂移（G5 Duplication）。
 */
```

### L675 · `function tableFields(card: object): Array<{ el: CardElementNode; tables: number `

```text
/**
 * 卡片里含 markdown table 的 lark_md 字段，按**文档顺序**（计数与裁剪共用同一
 * 份遍历，避免两套递归漂移）。
 */
```

## src/card/run-renderer.ts

### L41 · `function shouldShowCompactButton(state: RunState, options: RunCardRenderOptions)`

```text
/**
 * Compact 按钮可见性：到达任意终态即可压缩。
 * 异常退出（error/interrupted/idle_timeout）时上下文往往更大，更需要压缩后
 * 再继续，因此不再要求 resultSubtype==='success'。compaction 卡
 * （operationKind='compaction'）永不显示，防止递归 Compact。
 *
 * 能力门控（compactSupported !== false）由声明式能力表给出：claude 走
 * stream-json，不发射 turn_started，operationKind
 * 恒 undefined——若以 operationKind==='turn' 作门控，claude 终态卡永远拿
 * 不到按钮。compaction 卡的「防递归」仍由 operationKind
 * 保证，两者是不同质的判断。
 */
```

### L69 · `const GOAL_INLINE_WIDTH = 64;`

```text
/**
 * goal 区块：目标是什么、跑到第几轮、当前什么状态。
 *
 * 为什么放在状态行下面（而不是摘要区）：手机上用户只会扫前两屏。goal 是解释
 * "这轮为什么结束却没收尾/为什么不能压缩"的唯一线索，必须靠前。
 *
 * 窄屏约束：每行一个 div，段间用 ` · `，不做 auto+grow 并排。
 */
```

### L88 · `function buildGoalSection(state: RunState): object[] {`

```text
/**
 * Build the goal block (empty when the session has no goal).
 *
 * 状态来源是宿主的 `goal` 投影/`goal/change`，不是桥的推断：把"我这一轮结束
 * 了"当任务结束，就是"卡片写完成、任务还在跑"那类缺陷的来源。
 */
```

### L182 · `agentKind?: string;`

```text
/**
   * Agent kind for the run card header title (e.g. "Claude · 思考中").
   * Defaults to 'claude' when not provided; the bridge passes `config.defaultAgent`.
   */
```

### L187 · `compactSupported?: boolean;`

```text
/**
   * Whether the terminal-state Compact button may be rendered. Defaults to true.
   * The bridge passes the declared capability（与 resume 卡 / auto-resume 卡
   * 一致），保证「有能力才渲染」：claude（stream-json，
   * 无 turn_started → operationKind undefined）同样能拿到按钮。
   */
```

### L194 · `sessionFallbackAvailable?: boolean;`

```text
/**
   * 卡片没有 `state.sessionId` 时，是否仍有可压缩的会话（bridge 在开跑前从
   * sessionStore 探到的会话）。`false` 表示「本轮没有 init，之前也没有任何
   * 会话」——此时 Compact 按钮点了必然反查不到记录，不渲染。缺省（undefined）
   * 保持原有「按钮可见」语义，供渲染层独立调用方使用。
   */
```

### L245 · `function mergeNoticesIntoContent(`

```text
/**
 * 把 notices 作为普通消息并入内容时间线：按到达时间插到对应内容组之间。
 * 内容组自身的相对顺序不被改动（仍由 run-state 的块数组决定），时间戳只决定
 * notice 的落点；无时间戳的 notice 无法定位，兜底置于内容流末尾。
 */
```

### L308 · `function groupBlocks(blocks: RunBlock[]): BlockGroup[] {`

```text
/**
 * Group blocks by type. Each tool is emitted independently.
 * This enables per-tool compression (keep last N, discard older ones).
 */
```

### L368 · `function renderTool(tool: ToolEntry, outputMax: number): object {`

```text
/**
 * 工具块 = **原生折叠面板**（与 thinking/plan 同一交互）。
 *
 * 早先试过"一行 + 服务端「详情」按钮"：折叠不省字节所以正文不入 payload，展开
 * 只能回服务端重出卡。代价是手机上要多点一次、按钮还占掉标题宽度（长 URL 被挤
 * 成两行）。现在改成折叠面板 + **按工具数量缩放的正文截断**：
 * 正文始终随卡下发（面板折叠时不显示），点标题即展开，无往返、无按钮。
 *
 * 展开态：运行中/失败的默认展开（用户在等结果、错误要立刻可见），其余折叠。
 */
```

### L389 · `function toolOutputBudget(state: RunState): number {`

```text
/**
 * 每个工具的正文输出预算：工具越多，单个工具留的字符越少。
 *
 * 24 个工具（`MAX_BLOCKS`，也是上限）× 1200 字符的正文会把卡片顶到 28KB 以上
 * （实测 13 个 1200 字符的面板就开始走 skeleton 降级）。这里按总量反推：正文
 * 合计约 8KB，单个工具 160–1200 字符——够看清前几行输出，又不会让整卡超预算。
 */
```

### L402 · `function toolTitle(tool: ToolEntry): string {`

```text
/**
 * 工具面板标题：`✅ **bash** — npm test (21:23)`。
 *
 * 标题连同时间戳一起收进 `HEADER_DISPLAY_MAX`（见 tool-render）——手机上折叠
 * 面板的标题只有一行可用，超了就会断在 URL/命令中间。时间戳用 `HH:mm` 而不是
 * 完整日期：同一张卡里的时间戳只需要区分先后。
 */
```

### L415 · `const TOOL_PANEL_ELEMENTS = 2;`

```text
/**
 * 内容组的元素成本（口径 = 递归 `elements` 数组成员，与飞书实测判据一致）。
 *
 * 工具是折叠面板：面板 1 + 内部 div 1 = 2 个元素，与展开态无关（折叠跟展开的
 * payload 一样，这正是"折叠不省字节"的含义——所以靠截断控制大小，而不是靠
 * 不发送正文）。
 */
```

### L425 · `const CONTENT_ELEMENT_BUDGET = MAX_CARD_ELEMENTS - 20;`

```text
/**
 * 内容区（blocks）可用的元素预算 = 总预算 − 固定开销预留。
 *
 * 固定开销：状态行 1 + summary 1 + 操作行 4 + 省略提示/通知若干，实测约 10；
 * 预留 20 留出通知与提示的波动空间。
 */
```

### L440 · `function selectVisibleGroups(groups: BlockGroup[]): {`

```text
/**
 * 元素预算内从最新往回选择可见的内容组。
 *
 * 为什么在正常路径里先裁剪而不是整卡降级：降级档（degraded）只保留最后 3 个
 * 工具 + 2 个思考块，对一次跑了几十步的 run 是灾难性的信息损失；元素超限的
 * 成因只是"元素多"，砍掉最旧的几步就能同时保住元素预算和最新内容的完整渲染。
 * 被省略的数量由调用方与 `omittedBlocks` 合并后渲染成一条
 * `_已省略 N 个早期步骤_`——同一时间线的两个省略来源不能各出一行。
 */
```

### L527 · `function approvalArea(state: RunState): object[] {`

```text
/** 审批区位于 body 最底部（底部操作行之后）：待审批时决策按钮不遮挡内容流。
 *  例外：skeleton 兜底路径中 approvalArea 在 actionRow 之前（信息保真），
 *  保证极端降级时审批入口与 stop/new-session 按钮同时可见。 */
```

### L544 · `function approvalAreaCompact(state: RunState): object[] {`

```text
/**
 * 紧凑审批区（skeleton/truncatedSkeleton 兜底专用）：完整审批区不受估算器
 * 管辖、不参与 degraded/extreme 分层裁剪，pathological 输入（超长 reason、
 * 题数×选项爆元素数）会让所有兜底层一起超限——超限卡被飞书整卡拒收（11310），
 * 审批彻底不可见，run 挂到审批超时/看门狗。兜底层换用紧凑形态（固定小体积、
 * 保留决策/跳过按钮），结构性保证审批入口在任何降级档都活着。
 */
```

### L565 · `function omittedStepsHint(total: number): object[] {`

```text
/**
 * 「早期步骤」省略提示：同一时间线的所有省略来源共用一个计数、只出一行。
 *
 * 来源：状态层 MAX_BLOCKS 丢弃的块（omittedBlocks）、渲染预算裁掉的早期组、
 * 降级档裁掉的早期思考/工具、以及降级路径不渲染内容的计划/文件变更。按类型
 * 各出一行（「早期思考」「工具调用」「计划/文件变更」）只会让同一时间线出现
 * 三四个同类提示；用户只需要知道「前面一共省了多少步」。
 */
```

### L601 · `function insertAfterStatusRow(elements: object[], extra: object[]): object[] {`

```text
/**
 * 把目标区块插到状态行之后。所有预算档位的 elements 都以 statusRow 开头；
 * 空数组时原样返回，避免把 `undefined` 塞进飞书卡片数组。
 */
```

### L610 · `function buildFallbackElements(`

```text
/**
 * Build a budget-fallback tier (degraded or extreme): keep the last N thinking
 * blocks and last N tools, truncate text/thinking per tier, then render in
 * chronological order. Shared by buildDegradedElements / buildExtremeFallback.
 *
 * 所有省略来源合并成一条「早期步骤」提示（见 omittedStepsHint），不按类型分行。
 */
```

### L707 · `function buildDegradedElements(state: RunState, options: RunCardRenderOptions): `

```text
/**
 * Build degraded elements when full card exceeds 28KB budget.
 * Strategy: text fully preserved, thinking keeps last 2, tools keep last N (compressed).
 */
```

### L715 · `function buildExtremeFallbackElements(state: RunState, options: RunCardRenderOpt`

```text
/**
 * Extreme fallback when even degraded card exceeds 28KB.
 * Strategy: text truncated to 5KB tail, thinking only last 1 truncated to 1KB,
 * tools keep last N (more aggressive than degraded).
 */
```

### L724 · `export function statusLine(state: RunState): string {`

```text
/**
 * 状态行内容：**一行、一个 div、窄屏不换行**。
 *
 * 设计约束（手机端）：旧版把「状态标签」和「耗时/指标」放进
 * `column_set` 的 auto + grow 两列，窄屏上 auto 列被挤到只剩两个字宽，
 * "运行中" 被拆成 "运行 / 中"。列式布局的可用宽度取决于对端渲染，服务端无法
 * 保证；所以这里改成单 div，段间用 " · " 分隔——换行只会发生在分隔符处，
 * 而且整行控制在 ~26 个半角宽度内，320px 宽的手机也能放下。
 *
 * 状态标签（运行中/已完成…）不再重复：header 已经写了（`🔧 dsh · 调用工具`
 * / `✅ dsh · 已完成`），终态 summary 还有一次。
 *
 * 终态也保留状态行：耗时定格，DSH 的步数/上下文投影展示最后一次快照。
 * summary 的最终 usage 与状态行并存。
 *
 * 导出供窄屏守卫测试断言分段宽度。
 */
```

### L790 · `function statusRow(state: RunState): object {`

```text
/**
 * 状态行元素（full/degraded/extreme/skeleton 共用）。
 *
 * 单 div + `notation` 字号：列式布局在窄屏会把短标签挤成竖排（手机端实测），
 * 单行文本的换行点只在 " · " 处，可预期。
 */
```

### L800 · `function buildSkeletonElements(state: RunState, options: RunCardRenderOptions): `

```text
/**
 * Minimal skeleton card — the final safety net when even the extreme fallback
 * exceeds the 28KB budget (pathological high-escape content: backslash inflates
 * 4× via escapeMarkdown + JSON.stringify). The extreme fallback is the last
 * degradation layer and used to `return` without a budget check, leaking >28KB
 * cards to Feishu (ErrCode 11310, card unusable).
 *
 * This guarantees a structurally tiny card: status row + a fixed "output too
 * large" notice + summary + the bottom action buttons (new session always;
 * stop while running/finalizing). No block content is rendered, so the size is
 * bounded by static structure regardless of input — closing the safety-net gap.
 */
```

### L834 · `function bucketThinkingAndTool(blocks: RunBlock[]): {`

```text
/**
 * Single-pass bucket of thinking/tool blocks, preserving original relative
 * order. Shared by degraded and extreme fallback (replaces repeated
 * `state.blocks.filter()` scans). Returning precise element types lets
 * callers access `.timestamp` / `.tool.id` without a redundant type guard.
 */
```

### L856 · `function describePanelGroup(`

```text
/**
 * 镜像对单源：thinking/plan/file_change 三个 collapsible 面板组的
 * { title, expanded, border, content } 描述，供 renderContentGroups 渲染。
 * text（renderTextBlock）与 tool（renderTool）形态特殊，由调用方各自处理；
 * 返回 null 表示该组不是 collapsible 面板。
 */
```

### L895 · `export function renderRunCard(state: RunState, options: RunCardRenderOptions = {`

```text
/**
 * CardKit 2.0 renderer - simplified for streaming (no tabs)
 */
```

### L902 · `export function renderRunCardDetailed(`

```text
/**
 * Render a run card with metadata the bridge needs to deliver an answer that
 * cannot fit in one Feishu card. `renderRunCard` remains the card-only API used
 * by streaming sessions.
 */
```

### L997 · `function buildFinalAnswerPriorityCard(`

```text
/**
 * Build a card around the authoritative final answer.
 *
 * The answer is measured first with the fixed controls. Progress groups are
 * added newest-first only while the whole card still fits. If the answer
 * cannot fit even without progress/summary, the card carries an explicit
 * marker and the bridge sends the complete answer as a Markdown file
 * attachment (never as plain chat text).
 *
 * 「卡片装不下正文」与「表格数超上限」是两件事，只有前者才走补发通道：
 * 飞书单卡最多 5 张 markdown 表（11310），多出来的最旧表格会被删掉并在原位
 * 留 `_💡 前 N 个表格已省略_`——正文仍在卡片里，再补发一遍就是把用户已经看到
 * 的整篇回答重复。
 */
```

### L1086 · `function renderContentGroups(`

```text
/**
 * 正常路径内容循环，时间线卡（buildChronologicalContent）与答案优先卡的进度
 * 后缀（buildFinalAnswerPriorityCard）共用：notices 作为普通消息按到达时间
 * 插入内容流（有内容时不再沉到 summary），tool/text/panel 组逐个渲染。
 *
 * prepared 的键是组对象引用：传入的组数组必须保持元素引用（slice 可以，重建
 * 数组会让 prepared.get 永远 miss，退化为二次截断）。面板组描述经
 * describePanelGroup 与估算共享同一份模板。
 * 「已省略 N 个早期步骤」提示与空态兜底 `_暂无输出_` 由调用方各自负责。
 */
```

### L1213 · `function usageStatsMarkdown(state: RunState): string {`

```text
/**
 * 终态用量区块（纯文本）：run 卡 summary、溢出卡都从这里取，保证「统计长什么样」
 * 只有一份定义。
 */
```

### L1262 · `const SUMMARY_HANDLERS = new Map<RunTerminal, SummaryHandler>([`

```text
/**
 * terminal → summary handler。用 Map 而非对象字面量（constructor/toString 等
 * 键会命中 Object.prototype）；未登记的 terminal 走 summaryResult，与原 else
 * 兜底分支一致。
 */
```

### L1301 · `const BACKGROUND_JOB_INLINE_MAX = 36;`

```text
/**
 * 命令在手机上可直接内联的显示宽度上限（半角单位，CJK/emoji 记 2）。
 *
 * 手机内容区约 320–360px，36 个半角单位约一行；再长会折成"每个词一行"。
 * 超过这个宽度改用代码块整段展示（完整、可读），而不是截断。
 */
```

### L1309 · `const BACKGROUND_JOB_FOLD_DISPLAY_MAX = 180;`

```text
/**
 * 代码块再长到这个程度才折叠：约 180 个半角宽度或 6 行。
 *
 * 低于阈值直接展示完整命令（用户一眼能看到，不用点）；只有确实很长的
 * 脚本/链式命令才收进折叠面板，避免一张卡被一条命令占满。
 */
```

### L1318 · `function backgroundJobStatusLabel(status: string | undefined): string {`

```text
/**
 * 任务状态标签：宿主的两态 + 桥侧观测出的「已结束 / 状态未知」。
 *
 * 「已结束」不是可有可无的修饰：卡片上曾经只有「运行中/停止中」，任务跑完之
 * 后卡片仍然这么写，用户只能靠点一次停止按钮看它报错来判断任务是否还在。
 */
```

## src/card/card-helpers.ts

### L1 · `import { agentDisplayName, cardButton } from './card-shared.js';`

```text
/**
 * 卡片构造的共享工具（会话历史卡、分页条、搜索条、ls/ws 面板等）。
 *
 * 归属 card/：这些是纯建卡函数，此前住在 router/ 导致 card→router 与
 * bridge→router 两条反向依赖。`markdownDiv` 从 `card/collapsible.ts` 复用，
 * 会话内容相关的 builder（如 `sessionEventPanel`）在这里单源，router 与
 * bridge 都只调用不复制。
 */
```

### L35 · `const SESSION_PANEL_TITLE_MAX = 42;`

```text
/**
 * resume / 历史卡片的事件面板标题宽度上限（半角单位）。
 *
 * 与 run 卡的工具面板同口径：手机上一行约 42 个半角宽，标题超了会折行。
 */
```

### L67 · `function eventLabel(ev: AgentSessionContentEvent, agentKind: string): string {`

```text
/**
 * 事件类型 → 面板标题标签。五种 reader 产出的事件类型是
 * text/thinking/tool_use/tool_result（claude 另有 role-only 的 user/assistant），
 * 裸英文 type 名对用户不可读，统一映射为 emoji 标签。
 * tool_result 的成功/失败跟随正文前缀（content-blocks 打头 🟢/🔴），默认 🟢。
 */
```

### L220 · `export const SEARCH_INPUT_NAME = 'searchInput';`

```text
/**
 * 搜索输入框的组件 name（仅用于结构断言与可读性）。input 在非 form 容器下
 * 提交值经 raw.action.input_value 回传，formValue 路径作为回退通道。
 */
```

### L296 · `export function pickResumeCardEvents(`

```text
/**
 * 选出 resume/历史卡该展示的事件。
 *
 * 旧口径是 `events.slice(-max)`：按**原始事件条数**截尾。工具往返（bash 调用 →
 * job 登记 → 结果）一段就能把窗口占满，于是重返会话的用户真正需要的两条信息
 * ——最后一句我说了什么、最后一句它答了什么——被挤出窗口：自动恢复卡 5 个
 * 面板全是 bash 调用，一条用户消息、一条 assistant 正文都没有。
 *
 * 契约：先取最新 `max` 条，再把最后一条 `user` 与最后一条 `assistant`（正文）
 * 不在窗口内时补进来——补位时淘汰最早的**非锚点**事件。输出保持时间顺序，
 * 长度不超过 `max`。
 */
```

### L342 · `export function buildSessionHistoryCard(`

```text
/**
 * Build a session-history resume card (shared by auto-restore, /resume <id>,
 * config-switch resume, and run-completion notification).
 *
 * Encapsulates the common structure: header (cwd + sessionId + displayTitle/
 * recap sections) → optional hidden-count indicator → folded event panels (or
 * empty placeholder) → usage → trailing-hr removal → action column_set → card
 * shell. Callers pass their specific header text, card title, usage result
 * label, placeholders, and already-built action buttons via opts.
 */
```

### L374 · `stillRunning?: boolean;`

```text
/**
     * 该会话此刻仍有在途 turn（仅 DSH 的 `isSessionActive` 是服务端 running
     * 事实）。为 true 时卡上显式提示"这是历史快照、实时输出不会落在这张卡上"。
     */
```

## src/card/run-state.ts

### L43 · `const RUN_TERMINAL_STATES = [`

```text
/**
 * 已收尾的 run 终态集合（卡片不再更新）。
 *
 * 单一来源：事件消费守卫、可压缩记账白名单、Compact 按钮可见性三处共用，
 * 禁止各自再抄一份字面量——三处漂移过一次（goal_continuing 只进白名单不进
 * 按钮判据），新增终态时必漏一处的风险是结构性的。
 */
```

### L68 · `export function isRunActive(terminal: RunTerminal): terminal is RunActiveTermina`

```text
/**
 * 该状态是否仍在推进（running 或 finalizing）。
 *
 * `finalizing` 是「result 已到、进程还在收尾」的非终态：卡片仍要处理事件、
 * 仍要显示停止按钮。这个判据此前在 card/bridge 里逐字抄了四处，与
 * `isRunTerminal` 互为反义却各写各的——收在这儿与终态判据并排。
 */
```

### L88 · `parsedInput?: Record<string, unknown> | null;`

```text
/**
   * cached parse of `input` (the truncated string) into a record, so
   * `tool-render.ts`'s `asRecord` does not re-`JSON.parse` on every render.
   * Computed once at store time in `reduceAssistantEvent` from the SAME
   * truncated string that the old per-render `asRecord` parsed — so a
   * truncation-broken JSON still yields `null` here (preserving the "over-cap
   * input renders no summary" behavior). `undefined` means "not computed"
   * (ToolEntries built outside the reduce path fall back to parsing `input`).
   */
```

### L175 · `finalAnswer?: FinalAnswerState;`

```text
/**
   * The answer the user is waiting for. Kept outside `blocks` so progress
   * traffic cannot evict or consume its display budget.
   */
```

### L211 · `liveStatus?: {`

```text
/**
   * 运行期状态投影（DSH `session/control` 的 contextPressure / sessionStats）。
   *
   * 只在 running/finalizing 渲染成状态行的一条（终态卡有权威 summary，不再
   * 重复）。字段缺省 = 该维度暂无数据。
   */
```

### L223 · `backgroundJobs?: BackgroundJobRoster[];`

```text
/**
   * run 结束时仍在后台运行的任务。跨 turn 生命周期：卡片必须说清楚"这一轮
   * 结束了，但还有东西在跑"，并给出逐个停止的入口。
   *
   * 收尾之后这份名单仍会被 `syncBackgroundJobs` 更新（宿主会继续推送任务
   * 生命周期），所以它是"最后一次观测到的名单"，不是"收尾那一刻的名单"。
   */
```

### L236 · `goalKnown?: boolean;`

```text
/**
   * goal 是否被成功观测过。`false` = 探测失败，渲染层不得据此断言"没有目标/
   * 已完成"（把读不到当成没有，就退回了"任务在跑、卡片写完成"的旧缺陷）。
   */
```

### L335 · `const EVENT_REDUCERS = new Map<string, RunStateReducer>([`

```text
/**
 * event.type → 归约器。用 Map 而非对象字面量：`constructor`/`toString` 这类
 * 事件名会命中 Object.prototype。
 *
 * 表里的归约器各自持有窄事件参数（如 `ResultEvent`），而查表调用处按
 * `event.type` 精确路由后传入的运行时值一定是该窄类型；这里用一次整体类型
 * 断言把「窄参数函数」装进统一签名的表，运行时零影响（不改变任何行为）。
 */
```

### L414 · `type FileChangeDiff = NonNullable<TurnDiffEvent['fileChanges']>[number];`

```text
/**
 * Handle app-server turn_diff events. The translator emits FULL per-item
 * snapshots (accumulated text/reasoning/tool output/plan, current file-change
 * set). Each snapshot is scoped to a thread item (event.itemId); the block is
 * replaced in place to avoid duplication, and a NEW block is appended on the
 * item's first sight — so interleaved items keep their real chronology and
 * the active streaming content sits at the bottom, like the exec path.
 */
```

### L725 · `function reduceTurnDiffEvent(state: RunState, event: TurnDiffEvent): RunState {`

```text
/**
 * Handle app-server turn_diff events. The translator emits FULL per-item
 * snapshots (accumulated text/reasoning/tool output/plan, current file-change
 * set). Each snapshot is scoped to a thread item (event.itemId); the block is
 * replaced in place to avoid duplication, and a NEW block is appended on the
 * item's first sight — so interleaved items keep their real chronology and the
 * active streaming content sits at the bottom, like the exec path.
 */
```

### L741 · `function upsertSnapshotBlock(`

```text
/**
 * Replace the last block matching `predicate` with `make`; if none matches,
 * append a block built by `fallback`. Snapshot semantics for app-server
 * turn_diff streams.
 *
 * `moveToEndWhenNotLast`: 当命中块不在数组末尾且为流式更新（complete=false）
 * 时，把更新后的块移到末尾。正常协议下 item 串行、流式块总是最后一个，
 * 此分支不触发；若真实 server 在同一个 item 上跨其他 item 续流 delta（违反
 * item 生命周期），流式内容仍会出现在卡片底部，而不是钉在旧位置。
 */
```

### L855 · `function promoteFinalAnswer(`

```text
/**
 * Agents without an explicit final-answer marker use their last non-empty
 * assistant text block. Moving it out of `blocks` protects it from
 * MAX_BLOCKS and lets the renderer assign it first claim on card space.
 *
 * `authoritativeText` 是 runner 在 result 上带来的完整回答（见
 * `ResultEvent.finalAnswerText`）。blocks 里那条**通常**是完整的最新正文
 * （见 capStaleTextBlocks），但它可能已被更晚的正文顶替而降级成窗口副本，
 * 也可能在重连丢帧时缺内容；runner 给的全文优先级更高，是「输出永不截断」
 * 的主数据源。
 */
```

### L900 · `function reduceBackgroundJobsEvent(state: RunState, event: BackgroundJobsEvent):`

```text
/**
 * 后台任务名单 → RunState.backgroundJobs。
 *
 * 整份替换而非合并：事件本身就是"收尾那一刻仍在跑的完整名单"，合并会把上一
 * 轮已结束的任务留下来。用户点「停止」成功后由 bridge 直接从 state 里摘掉，
 * 不再走事件（那时已经没有 run 在消费流了）。
 */
```

### L911 · `export function removeBackgroundJob(state: RunState, jobId: string): RunState {`

```text
/**
 * 用户停止某个后台任务成功后，从卡片状态里摘掉它。
 *
 * run 此时已经收尾（没有流再消费事件），所以这条不走 reducer 的事件入口；但
 * RunState 的形状只允许在本模块内拼装——bridge 直接展开 state 曾把「摘一条」
 * 写成「整体重建」，字段一多就会漏带。
 */
```

### L938 · `export function isLiveBackgroundJob(job: BackgroundJobRoster): boolean {`

```text
/**
 * 该任务是否仍在跑（`ended` / `unknown` 都不算）。
 *
 * 卡片据此决定要不要渲染「⏹ 停止」：给已经结束的任务留一个点了必然失败的
 * 按钮，等于逼用户拿「停止」当查询用。
 */
```

### L1046 · `export function markBackgroundJobsUnknown(state: RunState): RunState {`

```text
/**
 * 订阅断了但任务仍未结算：把在跑的任务标成「状态未知」。
 *
 * 监控中断不等于任务结束——不标出来，卡片又会退化成"最后一次观测当现状"，
 * 正是这次要修的那个缺陷。未知态仍保留停止按钮（用户还能尝试停掉）。
 */
```

### L1064 · `function reduceRunStatusEvent(state: RunState, event: RunStatusEvent): RunState `

```text
/**
 * 运行期状态投影 → 状态行。
 *
 * 每帧只带一个投影 key，所以只合并"有值"的字段：用 undefined 覆盖会把另一
 * 维度（上一步算出的上下文水位）擦掉。
 */
```

### L1208 · `function reduceToolResultEvent(state: RunState, event: UserEvent): RunState {`

```text
/** Handle tool_result content blocks (user message with tool results).
 *  rebuild ONLY the block matching `tool_use_id`, copying every other
 *  block by reference. The old `.map()` recreated all block objects per
 *  tool_result (O(N) allocations on the run-card hot path). Footer still
 *  advances to 'streaming' on every content block (parity with old behavior);
 *  only the blocks array is preserved by reference when nothing matches. */
```

### L1267 · `function reducePlanEvent(state: RunState, event: PlanEvent): RunState {`

```text
/**
 * Handle plan event — replace the plan document with the latest snapshot.
 * Every producer (ACP entries[] / Codex PlanStep[]) sends the whole current
 * plan, not an incremental delta. Appending snapshots reproduces the entire
 * list once per status change; a plan is a single stateful document, so the
 * reducer upserts one block with the newest content.
 */
```

### L1365 · `function withCappedBlocks(next: RunState, blocks: RunBlock[], footer?: RunFooter`

```text
/**
 * 尾块统一收口：keepLatestBlocks 截断 + omittedBlocks 计数 + footer 更新一步
 * 完成。所有「追加/更新块后只保留最新 MAX_BLOCKS 块」的事件归约共用（此前
 * 多处逐字重复）；`blocks` 必须传截断前的数组，被丢出的最旧块才会计入
 * omittedBlocks。`footer` 不传时保持原值（plan/file_change 归约不改 footer）。
 */
```

### L1384 · `function capStaleTextBlocks(blocks: RunBlock[]): RunBlock[] {`

```text
/**
 * 给「已经不再是最新」的 text 块补上 `MAX_TEXT_CHARS` 存储窗口。
 *
 * 为什么最新一条不截：它就是卡片上的**输出**，终态还会被 `promoteFinalAnswer`
 * 提成最终回答。提前按窗口切掉头部，渲染层再怎么回答优先也补不回来
 * （16074 字符的回答只进到渲染层 12000 字符，且是从中间开始的）。
 *
 * 为什么其余 text 块仍然截：它们只是进度信息，卡片本来就只会展示最新几步；
 * 存储层必须保持有界（`MAX_BLOCKS` × 窗口），否则长 run 的内存随历史线性增长。
 *
 * 判定用「最后一次出现的 text 块」而不是「最后一个块」：工具/思考出现在正文之后
 * 时（例如回答写完再补一次思考），回答仍然是那张卡要展示的输出，不能因此被切。
 */
```

### L1419 · `function keepTailMarked(value: string, maxChars: number): string {`

```text
/**
 * keepTail + 截断标记：被去头的存储内容以前缀如实标注（信息保真红线：禁止静默丢弃）。
 * 标记计入 maxChars 预算（存储总量仍 ≤ maxChars，保持既有长度不变量）。
 *
 * 计数口径：只统计**真实丢弃的正文**，不含标记自身开销。
 * 关键点是增量流下 `value` 往往已带上一次的标记（`marker + kept`）；若直接
 * 用 `value.length - kept.length` 计费，会把上一帧的标记文本也算进「已省略」，
 * 造成每帧显示十几字符的虚高。这里先剥离旧标记，把 N 定义为**从该块起始累计
 * 丢弃的正文数**（单调不减），再按「marker 计入预算」的不动点求最小 N。
 */
```

## src/card/card-shared.ts

### L4 · `export function agentDisplayName(kind: string): string {`

```text
/**
 * Display name for an agent kind in the run card header.
 *
 * Display names are static UI labels, so the constant is the single source.
 * Keeping a second mutable registry here made render helpers depend on startup
 * order and forced tests to reset global state.
 */
```

### L41 · `export function cardWithHeader(opts: {`

```text
/**
 * CardKit 2.0 静态卡骨架：schema/config/header + 给定 body elements。
 * 队列状态卡、预算兜底卡等"只有 header 文案 + 少量 div"的卡共用。
 */
```

### L61 · `export function cardButton(`

```text
/**
 * Create a CardKit 2.0 button with a callback behavior. Shared constructor
 * for every callback button in the card module (stop/new-session/compact/
 * approval decisions/question options/…) — previously each render site
 * hand-rolled the `{tag, text, type, behaviors}` object and they had drifted
 * (plain_text tag sometimes present, sometimes omitted).
 */
```

### L91 · `export function stopButton(runId: string): object {`

```text
/**
 * Create a CardKit 2.0 stop button with behaviors callback.
 */
```

### L98 · `export function newSessionButton(): object {`

```text
/**
 * Create a CardKit 2.0 "new session" button with behaviors callback.
 * Standardized: ✨ 新会话 + primary type
 */
```

### L106 · `export function compactButton(runId: string): object {`

```text
/**
 * Create a CardKit 2.0 Compact button for any runCompact-capable runner
 * (codex/kimi/opencode/pi/claude，鸭子类型 `'runCompact' in runner` 探测）。
 * Triggers the compact flow via the compact callback（handler 按
 * runId 解析 agentKind，claude 走 stream-json 内建 /compact）。
 */
```

### L116 · `export function resumeCompactButton(sessionId: string, agent: string): object {`

```text
/**
 * Create a CardKit 2.0 Compact button for resume cards (auto-resume / `/resume <id>`).
 * Unlike compactButton (which targets a finished run's runId), this targets a
 * sessionId directly: the bridge resolves the session and calls the runner's
 * runCompact() without a runId. Carries agent so the handler routes
 * to the correct session reader + runner when the card was rendered for a
 * non-default agent.
 */
```

## src/card/collapsible.ts

### L1 · `export type PanelBorder = 'grey' | 'red' | 'blue' | 'green' | 'orange';`

```text
/**
 * Shared helpers for building CardKit collapsible_panel elements.
 *
 * Docs: https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/card-components/containers/collapsible-panel
 *
 * Requires Feishu client V7.9+. Lower versions show a placeholder.
 * Used by all card types (run, bash, /resume, /ws, /active, etc.).
 */
```

### L23 · `function collapsiblePanel(opts: CollapsiblePanelOpts): object {`

```text
/**
 * Build a `collapsible_panel` element.
 *
 * The panel's `elements` are always present in the JSON payload (folding is
 * purely visual), so they still count toward the card byte budget. Folding
 * reduces visual height, not serialized size.
 */
```

### L42 · `function panelHeader(titleMd: string): object {`

```text
/**
 * Standard panel header with a down-arrow icon that rotates on expand.
 * Used by all collapsible panels for visual consistency.
 */
```

### L60 · `export function collapsibleMarkdownPanel(opts: {`

```text
/**
 * Convenience: build a collapsible panel whose body is a single markdown div.
 * Common case for thinking blocks and tool details.
 */
```

### L79 · `export function markdownDiv(content: string, textSize?: string): object {`

```text
/**
 * Markdown div. `textSize` is optional ('notation' for small text).
 * Content backslashes are escaped via escapeMarkdown to avoid unintended
 * markdown escape sequences (see escapeMarkdown for the []| decision).
 */
```

### L95 · `function escapeMarkdown(content: string): string {`

```text
/**
 * Escape backslash to prevent unintended markdown escape sequences.
 *
 * Backslash is markdown's escape character. Unpaired backslashes in content
 * (e.g. Windows path `C:\Users`, regex `\d`) may cause the following character
 * to be interpreted as a literal. Escape it to preserve the raw backslash.
 *
 * Note: Square brackets [] and pipe | are NOT escaped -- they are valid markdown
 * (links, tables) and escaping them breaks link rendering. Verified by the live
 * regression test tests/feishu-live/escape-bracket-regression.test.ts: unescaped
 * []| does not trigger 11311.
 */
```

### L112 · `export function unescapeMarkdown(content: string): string {`

```text
/**
 * Inverse of escapeMarkdown (collapses `\\` back to `\`).
 *
 * 生产代码不使用（转义发生在发送前，飞书侧负责还原）；供测试侧从渲染后的
 * 卡片 JSON 取回原始文本——Windows 路径含 `\`，markdownDiv 会将其翻倍，
 * 断言原样路径时必须先经此还原（ci-windows 曾因此两处 anchor 假红）。
 * 只对 `lark_md` 文本调用：plain_text（如 header 标题）未经转义，还原会
 * 破坏合法的 `\\` 字面量。
 */
```

## src/card/bash-renderer.ts

### L7 · `/**`

```text
/**
 * 飞书卡片大小限制（安全阈值，与 run-renderer 一致）。
 * 从共享的 text-truncate.ts 导入，避免三处各自定义后数值漂移。
 */
```

### L12 · `const OUTPUT_MAX_BYTES = 12_000;`

```text
/**
 * 单个输出字段的默认最大字节数（保守值，用于正常路径）。
 * 飞书卡片限制约 28KB，留余量给卡片其他部分（header、status row、footer）
 * output + stderr 各自截断，组合后不超过限制（约 28KB - 2KB = 26KB）
 * 每个字段上限 12KB 可确保组合不超限。
 */
```

### L20 · `const DEGRADED_OUTPUT_BYTES = 4_000;`

```text
/**
 * Degraded 路径：output/stderr 各自更保守的上限。
 * 高转义字符 JSON.stringify 膨胀约 1.8x，4KB 原始 → ~7.2KB JSON，
 * 两字段合计 ~14.4KB，加 header/status/footer 余量充足。
 */
```

### L27 · `function truncateCommand(cmd: string, maxLen = 40): string {`

```text
/**
 * Truncate long commands for display. 按码点截断（裸 slice 切在 emoji 中间会
 * 留下孤立代理项进卡片），项目已有 truncate() 实现同语义。
 */
```

### L37 · `export interface BashState {`

```text
/**
 * Minimal card state for bash command output.
 */
```

### L49 · `function buildStatusRow(state: BashState): object {`

```text
/**
 * Build the status row element.
 *
 * 单 div + ` · ` 分隔（窄屏硬闸，与 run-renderer 的 statusRow 同款）：旧版把
 * 状态标签（2 字短文本）放 `column_set` 的 auto 列、命令放 grow 列——手机
 * 窄屏下 auto 列会被挤成竖排（run 卡踩过同型坑，bash 卡漏改）。
 * 单行文本的换行点只落在 " · " 处，各分段自身不折行。
 */
```

### L63 · `function buildExitFooter(state: BashState): object[] {`

```text
/**
 * Build the exit code footer elements (terminal states only).
 */
```

### L77 · `function assembleCard(state: BashState, elements: object[]): object {`

```text
/**
 * Assemble the card JSON from elements.
 */
```

### L119 · `function buildNormalElements(state: BashState): object[] {`

```text
/**
 * Build elements for the normal path: full output/stderr (each ≤ OUTPUT_MAX_BYTES).
 */
```

### L126 · `function buildDegradedElements(state: BashState): object[] {`

```text
/**
 * Build elements for the degraded path: output/stderr truncated to a smaller
 * budget. Preserves command (status row) and exitCode (footer).
 */
```

### L134 · `function buildExtremeFallbackElements(state: BashState): object[] {`

```text
/**
 * Build elements for the extreme fallback: no output/stderr body, only
 * status row (command) + exit footer + "output too large" hint.
 * Guarantees a minimal card that still preserves command and exitCode.
 */
```

## src/card/usage-format.ts

### L1 · `import type { UsageSnapshot } from '../session-contract.js';`

```text
/**
 * Format session/run usage stats (context, compact count, tokens) into the
 * display strings shown on cards. Pure — no Router state.
 *
 * 归属 card/：渲染层（run-renderer）与 router 都只消费它的展示字符串，此前
 * 住在 router/ 让它成为 card→router 的唯一理由。
 */
```

### L52 · `completedLabel?: string;`

```text
/**
   * 首行状态文案。默认 `✅ 已完成`；goal 仍 active 的收尾卡必须换掉它——
   * 本轮 turn 结束不等于任务结束。
   */
```

### L101 · `function cumulativeTotalSuffix(usage: UsageStatsInput | undefined, totalTokens: `

```text
/**
 * 一致性护栏：本 run ≤ 累计 是硬不变量（累计 = 所有 run 之和，必 ≥ 本 run）。
 * 违反说明来源 scope 混用（如 DeepSeek live result usage 是累积/超大 scope，
 * 大于 jsonl 去重聚合的 session 累计）。只标记不修正——数字保持原样便于排查，
 * 由数据源修复。两侧都有值时校验（避免旧数据/缺失字段误报）。
 * 两个分支（real input/output / 10% 估计）共用，保证"本 run > 累计"在任意
 * 路径都显式暴露。
 */
```

### L147 · `function sessionUsageHasNoFlow(usage: UsageStatsInput | undefined): boolean {`

```text
/**
 * 末轮四项流量是否为零。累计字段存在（>0）说明会话有历史消耗，
 * 不是 reader 没读到数据——此时 0 是末轮的真实消耗。
 */
```

## src/card/card-session.ts

### L4 · `export interface CardChannel {`

```text
/**
 * Unified channel interface for streaming card sessions.
 */
```

### L19 · `export abstract class CardSession<S, RO = unknown> {`

```text
/**
 * Base class for single-card streaming sessions (RunCardSession, BashCardSession).
 * Provides the shared lifecycle: start → (push/update) → finish → settle.
 *
 * Subclasses must implement `renderCard()` to produce the card JSON for their
 * specific state type, and `logPrefix` / `errorPrefix` for differentiated
 * log and error messages.
 */
```

### L84 · `protected scheduleFlush(): void {`

```text
/**
   * 调度一次延迟 flush。已有 pending 调度则复用（合批核心）；否则起一个
   * coalesceMs 定时器。flushInFlight 期间不再起 timer（避免重入叠加），但置
   * pendingReschedule 以便 in-flight flush 完成后重新调度——否则 in-flight 期间
   * 到达的 push/update 会停留为 stale 中间帧。
   */
```

### L102 · `protected async flush(): Promise<void> {`

```text
/**
   * 执行一次 render + updateCard。合批窗口到期或 finish 即时 flush 时调用。
   * flushInFlight 防止 timer 回调与 finish 的即时 flush 重入。
   *
   * 终态守卫：若 finish() 已把 state 转为终态，跳过本次 patch——避免 in-flight flush
   * 用 pre-terminal state 覆盖 finish 已发的终态卡。finish() 自身会 await 任何
   * in-flight flush 保证顺序，此守卫是双保险。
   */
```

### L134 · `protected abstract isFlushableState(): boolean;`

```text
/**
   * Whether the current state still permits a flush (i.e. is not yet terminal).
   * Subclasses define their terminal set. Run treats 'finalizing' as non-terminal.
   */
```

### L140 · `protected cancelPendingFlush(): boolean {`

```text
/**
   * 取消待 flush 的合批调度（finish/settle 前清理，避免延迟 update 与终态
   * 渲染竞争）。返回是否有被取消的 pending 调度。同时清掉 pendingReschedule，
   * 防止 in-flight flush 的 finally 在 finish await 之后又起 dangling timer
   * （finish 自身会渲染含累积事件的终态卡，无需 follow-up）。
   */
```

### L170 · `protected readonly coalesceMs: number;`

```text
/**
   * 合批窗口（ms）。连续事件各触发一次全卡 render + patch 是流式 CPU 主要
   * 来源；窗口内多个事件复用同一次延迟 flush。窗口大小可通过 constructor 覆盖
   * （测试用小窗口/0 禁用）。run/bash 子类共用的 flush 骨架（scheduleFlush/flush/
   * cancelPendingFlush/settle）下沉到基类。
   */
```

### L178 · `private pendingReschedule = false;`

```text
/** in-flight flush 期间到达的 push/update 标记。scheduleFlush 在
   *  flushInFlight 时早退不调度新 timer，但事件已 reduce 进 state；若无此标志，
   *  in-flight flush 完成后该事件无 follow-up render，停留为 stale 中间帧。
   *  finally 检查此标志后重新 scheduleFlush，保证 in-flight 期间累积的事件最终被渲染。 */
```

### L262 · `protected renderCurrentCard(): object {`

```text
/**
   * 渲染当前状态对应的卡片（单一渲染入口）。
   *
   * 所有生产子类的 renderer 都自带 stringify 级预算保护
   * （run/bash 的 degraded/extreme 路径）；发送前 Bridge 还会再走一次
   * enforceCardBudget，因此这里不再重复裁剪。
   */
```

### L273 · `protected async updateCard(): Promise<void> {`

```text
/**
   * Push an update to the card. Tries controller.update first, falls back to
   * connector.updateCard if the controller is unavailable or fails.
   */
```

## src/card/time.ts

### L13 · `export function formatClock(ts: string | number | undefined): string {`

```text
/**
 * 时钟时间 `HH:mm`（同一张卡内的次要信息用）。
 *
 * 面板标题在手机上只有约 36 个显示宽度可用：`2026-10-19 21:23` 光时间戳就吃掉
 * 一半，正文明明只需要知道"什么时候发生的"。完整的日期在会话历史/日志里。
 */
```

### L26 · `export function formatMonthDayClock(ts: string | number | undefined): string {`

```text
/**
 * `MM-DD HH:mm`（面板标题里的历史事件时间）。
 *
 * 比 `HH:mm` 多带上日期（跨天/跨周的会话不会误导），比完整 `YYYY-MM-DD HH:mm`
 * 省 7 个显示宽度——那 7 个单位在手机上正好是文件名能不能显示出来的差别。
 */
```

## src/logger/index.ts

### L191 · `export function initLogger(opts: LoggerOptions): Logger {`

```text
/**
 * Initialize (or reinitialize) the global logger. Must be called once at
 * startup, before any logging is expected to land in the right place.
 * Returns the initialized logger.
 */
```

## src/message-handlers.ts

### L30 · `const SESSION_MUTATING_FLUSH_BUDGET_MS = 1_000;`

```text
/**
 * 会改 session 的卡片动作在分发前等待 inbound flush 的上限（ms）。
 *
 * 飞书卡片回调要求 3 秒内响应；flush 只是「让在途附件落定」，不该独占整个
 * 预算——超时后 flush 仍在后台继续。
 *
 * **不因 config 卡提速而调小**：本预算是所有会话变更动作（new-session /
 * resume.use / ws.use / ls.switch / config.save）共用的。附件组装（多图秒发、
 * 文件下载）慢于 300ms 是常态，调小会让窗口内消息漂移到动作之后。config 卡的
 * 提速靠「回调链零网络写」拿到，不靠压这个预算。
 */
```

### L55 · `function passthroughCardResponse(res: CardActionResponse | void): CardActionResp`

```text
/**
 * Immediate actions normally swallow their handler response: toasts already go
 * through `forwardActionFeedback`, and `enqueueImmediate` used to drop the
 * return value. A response carrying `card` is different — it is the inline
 * replacement for the clicked card. Without it, Feishu restores the pre-click
 * snapshot after the callback returns and the in-place PATCH becomes invisible
 * (list search/page: text flashes then reverts).
 */
```

### L67 · `function isStopCommand(text: string): boolean {`

```text
/**
 * /stop 命令别名单源：普通消息的停止分支与 clone 活跃期拦截的排除条件
 * 共用同一判定，防止将来加别名时两处漂移。
 */
```

## src/update/index.ts

### L1 · `export {`

```text
/**
 * Self-update module for lark-remote.
 *
 * Provides version checking (npm registry query + cache),
 * package installation (detect package manager + global install),
 * and the combined workflow for the /update command and --update CLI flag.
 */
```

## src/update/version-check.ts

### L26 · `export function compareVersions(current: string, latest: string): -1 | 0 | 1 | n`

```text
/**
 * Compare two semver strings (major.minor.patch).
 *
 * Returns the sign of `latest - current`: `1` if latest is newer, `-1` if it
 * is older, `0` if equal. Returns `null` if either version is not a valid
 * semver string (callers should treat `null` as "not newer").
 */
```

### L58 · `function fetchLatestVersion(registryUrl: string): Promise<string> {`

```text
/**
 * Fetch the latest version from npm registry.
 * Returns the version string.
 */
```

### L100 · `function readCache(cachePath: string): UpdateCache | null {`

```text
/**
 * Read cached version check result. Returns null if cache is missing,
 * expired, or corrupt.
 */
```

### L171 · `export function formatUpdateHint(current: string, latest: string): string | null`

```text
/**
 * Format an update hint string for the startup notification.
 * Returns null if no newer version is available.
 */
```

## src/config/opencode-config.ts

### L1 · `import { resolveExecutable } from '../platform/command.js';`

```text
/**
 * OpenCode 配置读取工具
 *
 * 从 opencode models 命令获取 provider 和 model 信息。
 *
 * 同步读走统一 SWR 快照（`SyncCatalog`）：TTL 过期返回旧清单 + 后台异步刷新，
 * 不再在卡片构建路径上同步 spawn（上限 10s，会卡住整个事件循环）。
 */
```

### L22 · `const FALLBACK_MODELS: Record<string, string[]> = {`

```text
/**
 * 内置的 fallback 列表
 * 当 opencode 命令失败时使用
 * 格式：provider/model（内部用，modelOptions 返回时会去掉 provider 前缀）
 */
```

### L71 · `function parseOpencodeModelsOutput(output: string): OpencodeConfigResult {`

```text
/**
 * 解析 `opencode models` 输出。
 *
 * 每个模型以 `provider/model` 格式开头，后面可能跟 JSON 块。只取模型头：
 * 按**第一个**斜杠切（部分 provider 的 model ID 自身含 `/`，如 openrouter/
 * anthropic/...）。
 */
```

### L171 · `export function loadOpencodeConfig(binary = 'opencode'): OpencodeConfigResult {`

```text
/**
 * 加载 opencode 配置（同步，卡片构建用）。
 *
 * 命中快照直接返回；TTL 过期返回旧清单并在后台刷新；冷启动才同步跑一次
 * `opencode models`（启动 `warmOpencodeConfigCache` 后生产路径不会走到这里）。
 */
```

## src/config/pi-config.ts

### L1 · `import os from 'node:os';`

```text
/**
 * pi 配置读取。事实源是 `pi --list-models`（models.json 是追加语义且看不到
 * 内置 provider）。输出为六列定宽表，按两个以上空格切分。
 */
```

## src/config/codebuddy-catalog.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * CodeBuddy 目录探针（一次性 `codebuddy --acp` 会话）。目录 = f(登录态, 区域)，
 * 只随 session/new 下发；缓存按 env + settings.json 指纹分区。区域优先宿主
 * V3/env，其次 WorkBuddy 缓存，最后双探针。模型可用性归 model-state，本文件
 * 只提供展示名/费率。见 design.md §9.27/§9.29。
 */
```

### L26 · `credits?: string;`

```text
/**
   * 积分费率倍率（真机形状 "x0.29 credits"；hy4free 为 "x0.00 credits"）。
   * 只读目录 `_meta.credits`，展示用原始串不做数值解析（语义/单位随
   * CodeBuddy 版本走）。字段缺席是优雅退化：卡片不显示费率，不 crash。
   */
```

### L704 · `hostProductConfigCacheDir?: string | null;`

```text
/**
   * WorkBuddy V3 产品配置缓存目录（宿主区域声明的本地副本）。生产入口传入
   * `defaultCodebuddyProductConfigCacheDir()`；不传 = 不看缓存（双探针语义）。
   */
```

## src/config/bot-info.ts

### L109 · `remote?: boolean;`

```text
/**
   * false = 只读缓存、绝不联网。非交互场景（管道/无 TTY）用，避免启动错误信息
   * 被一次 3 秒的网络请求拖住。
   */
```

### L174 · `export async function fetchBotInfo(`

```text
/**
 * 取单个应用名。token 与 bot info 共用同一个 AbortController 预算；
 * 超时/网络/业务错误一律返回 undefined。
 */
```

### L235 · `interface CacheScan {`

```text
/**
 * 为每个目录解析应用名：缓存命中直接用；未命中/过期并行补取（受并发上限约束）。
 * 返回 key = 目录绝对路径。
 */
```

## src/config/qr.ts

### L4 · `/** Light modules that must surround a symbol for scanners to lock on (QR spec).`

```text
/**
 * 首启向导的终端二维码渲染。
 *
 * `full-block` 用 `█` 画亮模块，所有控制台字体都有该字形，是 Windows 安全
 * 路径；`half-block` 用 `▀`/`▄` 把两行压成一行，需要字体按半高绘制，Windows
 * 常扫不出来。两者都带 QR 规范要求的 4 模块静区，且沿用 `qrcode-terminal`
 * 极性：前景画亮模块，暗模块由终端深色背景提供。
 */
```

### L83 · `export function renderTerminalQr(`

```text
/**
 * Render a scannable symbol for the current terminal.
 *
 * Prefers the Windows-safe full-block rendering; when it is too wide for the
 * terminal, POSIX terminals fall back to the compact half-block rendering
 * (macOS/Linux terminals draw its glyphs correctly). Windows deliberately does
 * not: half blocks are exactly what does not scan there, so the caller falls
 * back to the image file instead. Returns `null` when nothing fits.
 */
```

### L110 · `export function renderQrImage(text: string, cellSize = 8): Buffer {`

```text
/**
 * Render the symbol as a GIF.
 *
 * The escape hatch for terminals where block rendering still does not scan
 * (narrow window, missing glyphs): a real image file always scans.
 */
```

### L122 · `export function needsQrImage(`

```text
/**
 * Whether the wizard should also write the QR image file.
 *
 * Windows always gets the file: its consoles are exactly where block glyphs
 * render unreliably, so the image is the dependable path there. Elsewhere the
 * file is only written when the terminal could not show a symbol at all.
 */
```

## src/config/catalog-cache.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * 配置卡模型目录的统一同步读契约（stale-while-revalidate）。
 *
 * buildFields 每次点击都会跑，若 TTL 过期就同步 spawn CLI（8–10s）会卡住
 * 事件循环，连正在流式 patch 的 run 卡一起卡。这里统一为：命中快照零 IO；
 * 过期返旧值并后台单飞刷新；缓存键变化（binary/配置目录/指纹）不返回旧
 * 清单（旧身份冒充新身份会展示/写回错误模型），改返 fallback；冷启动允许
 * 一次同步加载；失败走负缓存保留上次成功快照。
 *
 * 同步读路径永不因 TTL 过期而 spawn。
 */
```

### L123 · `refreshIfStale(keyOverride?: string, ctx?: C): Promise<T> {`

```text
/**
   * 异步读：快照仍新鲜则直接返回，过期/缺失/键漂移时等待一次刷新。
   * 与 `read` 的区别是调用方愿意等 IO；与 `refresh` 的区别是尊重 TTL。
   */
```

## src/config/wizard.ts

### L23 · `function printRegistrationQr(info: QrCodeInfo, imagePath: string): boolean {`

```text
/**
 * Print the scan-to-create QR code.
 *
 * The terminal symbol uses full blocks on Windows (half blocks there often
 * render wrong and cannot be scanned); the image file is offered whenever the
 * terminal cannot show a trustworthy symbol — Windows, or a window too narrow
 * for the symbol to fit without wrapping.
 *
 * Returns true when the fallback image was written, so the caller only cleans
 * up a file that actually exists.
 */
```

### L59 · `async function runRegistrationWizard(configPath: string): Promise<WizardResult> `

```text
/**
 * Run the QR-code registration wizard. The user scans the QR with their
 * Feishu/Lark app to create a new application; the SDK polls until the
 * creation completes and returns the credentials.
 */
```

### L114 · `function writeConfigWithCredentials(configPath: string, appId: string, appSecret`

```text
/**
 * Persist a full config file seeded with the given feishu credentials.
 *
 * 走 atomicWrite（tmp+rename）而不是裸 writeFileSync：这份文件里有 appSecret，
 * 半截落盘 = 下次启动读不出凭据 + 盘上留着残密钥。目录创建由 atomicWrite 负责。
 */
```

## src/config/endpoint-models.ts

### L1 · `import { createHash } from 'node:crypto';`

```text
/**
 * 自定义端点模型清单探测：补 Card 下拉，不改变配置事实源；失败不生效。
 * 候选 URL/认证/分页规则与真机 relay 行为对齐，详见模块测试。
 */
```

### L256 · `export async function _probeEndpointModelsForTest(`

```text
/**
 * 直接触发一次 `probe` 的测试 seam：生产路径只用 `cachedEndpointModels` /
 * `warmEndpointModels` / `forceEndpointModels`，它们内部都调这个私有函数。
 * 协议方言、认证重试、分页等真实行为都落在 `probe` 上，这里导出供夹具回放测试。
 */
```

## src/config/qoder-config.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Qoder 目录读取。模型来自 `--list-models`（宽松解析），档位来自非法值报错
 * 里的全表；探测全部异步，卡片只同步读 SWR 快照，失败回退文本输入。
 */
```

### L112 · `function parseQoderModelLine(line: string): string | undefined {`

```text
/**
 * Accept bare model names and `display · provider (id)` entries. The trailing
 * id is dropped because narrow terminals can truncate it.
 */
```

## src/config/codebuddy-config.ts

### L53 · `export function loadCodebuddyConfig(configDir?: string): CodebuddyConfigResult {`

```text
/**
 * Load CodeBuddy config：账号可用清单优先（模型下拉只列账号真能用的 id）；
 * 还没学到清单时回退 ACP 目录（展示名 + thought_level），再回退
 * settings.json + THOUGHT_LEVEL_FALLBACK。
 */
```

## src/config/codebuddy-model-state.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * CodeBuddy 模型事实源。
 *
 * session/new 的 availableModels 是不分账号/区域的静态清单，含无权 id，
 * 直接当可用性判据只会换回上游 400。权威信号只有两条：400 文本里的
 * `Currently supported models for your account:`，以及上次成功 turn 的模型。
 * 学习结果落 `<configDir>/codebuddy-model-state.json`；两者皆无时不猜，
 * 保持配置原值。
 */
```

### L40 · `export function configureCodebuddyModelState(filePath: string): void {`

```text
/**
 * 绑定状态文件路径（启动时由入口按配置目录注入）。路径变化即丢缓存，
 * 便于测试与多实例共用同一进程。
 */
```

### L117 · `export function recordCodebuddyModelRejection(input: {`

```text
/**
 * 记一次上游拒绝：写入账号可用清单，并把已失效的 lastSuccess 清掉。
 * 清单为空（错误文本没带列表）时不动状态，避免用不完整信息覆盖已知清单。
 */
```

### L135 · `export function parseSupportedModels(text: string | undefined): string[] {`

```text
/**
 * 从错误文本解析账号可用清单：`Currently supported models for your account:`
 * 之后连续的 `- <id>` 行。取最后一次出现的块（长会话里可能有多条历史错误）。
 */
```

### L182 · `export function pickCodebuddyModel(input: PickCodebuddyModelInput): string | und`

```text
/**
 * 模型口径（纯函数）。清单未知时原样返回 configured——没有证据就不改写
 * 用户选择；清单已知时按「配置 → 上次成功 → 账号当前 → 偏好顺序」挑一个
 * 清单内的 id，避免继续下发账号无权的模型。
 */
```

### L260 · `export function readCodebuddyModelError(sessionFile: string): {`

```text
/**
 * 从会话 jsonl 尾部读取本次失败的真实原因（ACP 只回泛化的 Internal error，
 * 400 全文只落在会话文件里）。返回解析出的被拒模型与账号可用清单；
 * 没匹配到模型类错误返回 null。
 */
```

## src/config/kimi-config.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * Kimi config loader
 *
 * Dynamically reads available models from `kimi provider list --json`,
 * provides dynamic dropdown options for /config card.
 *
 * 同步读走统一 SWR 快照（`SyncCatalog`）：TTL 过期返回旧清单 + 后台异步刷新，
 * 不再在卡片构建路径上同步 spawn（上限 10s，会卡住整个事件循环）。
 */
```

### L19 · `export const FALLBACK_EFFORTS: readonly string[] = KIMI_THINKING_EFFORTS;`

```text
/**
 * 兜底 effort 全集就是 schema 枚举本身（不是另一份字面量，否则新增取值要改两处）。
 * 类型放宽为 readonly string[]：消费侧拿的是外部输入过滤后的兜底列表，不做枚举窄化。
 */
```

### L106 · `function parseKimiProviderList(output: string): KimiConfigResult {`

```text
/**
 * 解析 `kimi provider list --json` 输出。
 *
 * effort 只保留 schema 枚举内的值（Layer 2 过滤）；默认档非法时回退 `max`。
 * 清单为空 → 默认清单（卡片不能空下拉）。
 */
```

### L198 · `export function loadKimiConfig(): KimiConfigResult {`

```text
/**
 * Load Kimi models from `kimi provider list --json`（同步，卡片构建用）。
 * 命中快照直接返回；TTL 过期返回旧清单并在后台刷新；冷启动才同步 spawn 一次。
 */
```

## src/config/pick-dir.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * 启动时交互选择配置目录（`lark-remote -c`）：列出 ~/.lark-remote 与
 * $HOME 下所有含 config.yaml 的 .lark-remote* 目录（写死范围，不全盘扫描），
 * 显示目录内飞书应用名（bot-info.ts）。只做选择：不抢锁、不写配置、不起进程。
 */
```

### L137 · `function addConfigDir(byRealpath: Map<string, string>, dir: string): void {`

```text
/**
 * 扫描候选目录。默认目录固定排第一，其余按路径字典序；按 realpath 去重
 * （clone 的目录可能是软链）。
 */
```

### L221 · `export function candidateAppLabel(item: ConfigDirCandidate): string {`

```text
/**
 * 名字的展示口径：真实应用名 → appId 尾号 → 未配置。
 * 选择器行、选中回执、非 TTY 表格共用，避免三处各写一份。
 */
```

### L297 · `export function applyPickerKey(state: PickerState, key: PickerKey, count: number`

```text
/**
 * 纯按键归约：↑/↓ 首尾循环，Enter 确认，Esc/q 取消，Ctrl+C 中断，1-9 直选。
 * 非法/未识别按键返回 continue，选择不变。
 */
```

### L419 · `export function pickConfigDir(`

```text
/**
 * 终端交互选择。调用方保证 stdin/stdout 都是 TTY；非 TTY 分支由
 * applyConfigDirPick 负责（打印候选表 + exit 2，不在这里静默降级）。
 */
```

### L573 · `export function pinConfigDirArgv(argv: string[], configDir: string): string[] {`

```text
/**
 * 把命令行里所有 `-c` / `--config-dir` 形式替换成唯一的
 * `--config-dir <dir>`。重启（spawnReplacementBridge）复用 process.argv，
 * 不钉住的话子进程会在没有 TTY 的环境里再弹一次选择器。
 */
```

### L701 · `export async function applyConfigDirPick(`

```text
/**
 * 启动接线：仅当 `-c` 未带值且没有显式路径时执行。
 * 成功后写回 cliArgs.configDir 并钉住 process.argv。
 */
```

## src/config/index.ts

### L650 · `function deleteNestedValue(target: AppConfig, key: string): void {`

```text
/**
 * 按 dot-separated key 删除嵌套值（不存在的键静默忽略）。
 */
```

## src/config/dir.ts

### L84 · `function isUpdateFlag(arg: string): boolean {`

```text
/**
 * 裸子命令等价形式：`lark-remote update` 与 `--update` 同义。
 * 不识别时它会落到守护进程路径去抢单例锁，被正在运行的实例挡下
 * （"already running"），而 update 根本不是守护类命令。
 */
```

### L93 · `function applyConfigDirArg(result: CliArgs, args: string[], index: number): numb`

```text
/**
 * `-c` / `--config-dir`：不带值 = 交互选择；带值 = 直接使用。
 * 只有「非空且不以 - 开头」的下一项才算路径，`-c --dev` / `-c -v` 必须把
 * flag 留给后续分支（旧实现把 `-v` 当成了目录名）。
 * 返回消费后的下标。
 */
```

### L171 · `export function printAdvancedHelp(): void {`

```text
/**
 * Print advanced-config reference to stdout (CLI `--advanced-help`).
 *
 * 目标读者是 coding agent（用户让 agent 代改 config.yaml）：披露所有
 * /config 卡片未暴露的 YAML 字段——名称、默认值、语义、改法。
 */
```

## src/binder.ts

### L86 · `export function formatBindGuidance(): string {`

```text
/**
 * 控制台绑定引导文案（首次未绑定时输出到 stderr；守护模式下被 watchdog
 * 重定向到 daemon 日志）。绑定后此文案不再出现。
 */
```

## src/bridge/queue-manager.ts

### L6 · `export interface AgentBinding {`

```text
/**
 * 入队时刻快照：当前 defaultAgent + 该 agent 的 sessionId（无 session 则 undefined）。
 * 唯一捕获点：排队消息在入队时刻把 agent+session 钉进 AgentBinding，随任务闭包带到执行时刻
 * 执行时刻，避免 /new、/config 在排队期间改写 live 状态导致语义漂移。
 */
```

### L14 · `sessionEpoch?: number;`

```text
/**
   * 会话代际快照（与 sessionId 同刻捕获）。随 binding 带到执行时刻：若执行前
   * session 指针被移动（/new、/cd、/resume、/config 切换），该 run 的 init /
   * turn_started 写回判 stale 跳过，避免「先发消息 → 后点新会话」时旧 sessionId
   * 被写回复活。缺省时回退到执行起点捕获，保持旧行为。
   */
```

### L23 · `const MAX_WAITING_QUEUE = 50;`

```text
/**
 * Per-workspace cap on the number of tasks WAITING to execute.
 * Without a bound, a message flood grows `queuedTasks` / the promise chain /
 * each task's captured `msg.content` closure without limit, and every enqueued
 * task fires a queue card (amplifying outbound API calls). When the waiting
 * queue is already at this depth, a new task is rejected with a visible card
 * instead of being queued. The currently-executing task is NOT counted (it is
 * tracked in `pendingOrExecutingCount`, not `queuedTasks`), so the cap is on
 * backlog, not throughput. Owner is a single user, so 50 is ample headroom.
 */
```

### L39 · `messageId: string;`

```text
/**
   * Queue dedup/identity key. For hand-typed messages this is the Feishu
   * message id; for card-action dispatches (e.g. `order.exec`, where one card
   * is clickable N times) this is a project-minted internal key (NOT a valid
   * Feishu message id). It is used for task lookup, cancellation, and queue
   * card button callbacks — never as a Feishu reply target.
   */
```

### L47 · `feishuReplyTo?: string;`

```text
/**
   * The Feishu message id the queue status card should reply to, when it
   * differs from `messageId` (i.e. `messageId` is an internal key). Falls back
   * to `messageId` for hand-typed messages, where the two coincide.
   */
```

### L56 · `editable?: boolean;`

```text
/**
   * Whether the queued task's message is editable from the queue card.
   * Card actions like Compact are one-shot operations — editing their
   * preview is meaningless, so they enqueue with `editable: false` and the
   * queue card omits the ✏️ 编辑 button.
   */
```

### L63 · `editedMessage?: string;`

```text
/**
   * Edited message content. Set by `updateQueuedTaskMessage` when the user
   * edits a queued message. The original closure captured at enqueue time
   * is immutable, so `handleQueueImmediate` reads this field to register a
   * one-shot replacement closure with the edited content (see router
   * `handleQueueImmediate`).
   */
```

### L75 · `type LaneTaskKind = 'message' | 'compact' | 'command';`

```text
/**
 * lane 条目的展示类型。只影响排队卡如何描述「正在执行的是什么」：
 * `message` 普通消息（缺省）、`compact` 压缩会话、`command` 其他卡片动作。
 */
```

### L81 · `export interface ExecutingInfo {`

```text
/**
 * lane 当前占用者的展示信息。由 begin 路径登记、settle 路径清除，与执行
 * 槽位同寿命；排队卡靠它回答「我在等谁」。
 */
```

### L91 · `messageId?: string;`

```text
/**
   * 本次执行条目自己的队列 key（排队卡身份，见 §9.24）。run 起始闸门按它
   * 找到「当前 lane 占用者」持有的 hold；无 taskMeta 的任务为 undefined。
   */
```

### L131 · `feishuReplyTo?: string;`

```text
/**
     * Feishu message id the queue status card should reply to, when the queue
     * dedup key (`messageId`) is NOT a valid Feishu id (e.g. an order.exec
     * internal key). Omitted for hand-typed messages, where `messageId` is the
     * real Feishu id and doubles as the reply target.
     */
```

### L142 · `kind?: LaneTaskKind;`

```text
/**
     * lane 占用者的展示类型，缺省 'message'。
     * 'compact' 时排队卡写明「正在执行: 🗜 Compact」，并把「立即执行」置灰
     * ——该按钮会中断压缩（见 buildQueueActionButtons）。
     */
```

### L158 · `interface LaneState {`

```text
/**
 * All per-workspace queue state in one object. Keeping the fields together
 * makes the lane lifecycle (create → enqueue → execute → drain) explicit and
 * prevents cleanup from forgetting one Map.
 */
```

### L173 · `export class QueueManager {`

```text
/**
 * QueueManager handles the per-workspace serial processing queue.
 * Manages task queuing, cancellation, and queue status card rendering.
 */
```

### L180 · `/** queue card 的 send promise 表（public：bridge 集成测试注入/断言用）。 */`

```text
/**
   * Map from user messageId to the queue card's Feishu send promise. Storing
   * the promise (not the resolved id) closes the race where the card send is
   * still in flight when the task begins: the begin path awaits the stored
   * promise, so a late-arriving card id still gets reconciled to the
   * executing/cancelled state. The promise never rejects (send failures
   * resolve undefined), so awaiting it is always safe.
   */
```

### L190 · `private slotCounter = 0;`

```text
/**
   * Monotonic counter minting a unique slot id per enqueued task. A slot
   * identifies one task's execution period for the interrupt bookkeeping in
   * `executingInfo`/`interruptedSlots` — replacing the unowned skip-credit
   * counter, which any settle could consume and which therefore leaked a
   * re-armed count after repeated resets.
   */
```

### L198 · `private beganMessageIds = new Set<string>();`

```text
/**
   * MessageIds of tasks that have actually begun executing (cancellation check
   * passed, task removed from the queue). Entries are sticky: they remain
   * after the task settles. `handleQueueImmediate` step 6 uses this to
   * distinguish "target was cancelled (never began)" from "target began while
   * the interrupt was in flight" so the final feedback can report the true
   * state instead of telling a running task's user that nothing was
   * scheduled. A task that began and then settled quickly must still report
   * "已开始执行", which requires the marker to survive settle. Message ids are
   * globally unique and never reused, so a sticky marker cannot misclassify a
   * later task; the set is bounded-pruned on insert to prevent unbounded
   * growth. Removed/cancelled tasks never enter the set (cancellation happens
   * before begin); `removeFromQueue` therefore needs no cleanup here.
   */
```

### L256 · `enqueue(cwd: string, task: () => Promise<void>, opts?: EnqueueOptions): Promise<`

```text
/**
   * Enqueue a task into the workspace-level serial queue.
   * Each cwd has its own serial queue for parallel execution across workspaces.
   *
   * 三段各自的职责：`registerQueuedTask`（排队元数据 + 满队拒收）、
   * `beginQueuedTask`（接跑时刻的撤销检查/替换闭包/占用登记）、本方法
   * （promise 链拼接与 settle 记账）。红线：链的拼接必须同步完成，
   * 中途不得 await（否则两条入队会乱序）。
   */
```

### L517 · `enqueueImmediate(cwd: string, task: () => Promise<void>): void {`

```text
/**
   * Execute a task immediately without going through the queue.
   * Used for / commands that should respond immediately.
   */
```

### L528 · `holdTaskRunStart(cwd: string, messageId: string): () => void {`

```text
/**
   * 单次：hold 住某个排队任务的 run 起始，直到返回的 release 被调用。
   *
   * 与「hold 任务闭包」不同，这里只挡 `forwardToClaude` 建 run 卡片之前的
   * 那一步：队列槽位照常 begin（排队卡翻执行态、began 记账都发生），所以
   * queue.immediate 的成员资格判断不受影响，只是目标 run 卡片会等 toast。
   * release 幂等；若任务在 begin 前被撤销，release 会清掉未消费的 hold。
   */
```

### L566 · `async awaitTaskRunStart(cwd: string): Promise<void> {`

```text
/**
   * 等待当前 lane 占用者的 run 起始 hold。由 `forwardToClaude` 在建 run 卡片
   * 前调用；hold 在当前调用里同步摘除，之后才注册的 hold 不会延长本次 run
   * （release 仍会 settle 已捕获的 promise）。
   */
```

### L584 · `setTaskReplacement(cwd: string, messageId: string, task: () => Promise<void>): v`

```text
/**
   * One-shot: replace the execution closure of an existing queued task in
   * place, preserving its queue position (tasks queued behind it still run
   * after it). Consumed when the task's slot begins; removed if cancelled.
   */
```

### L594 · `private queueCardHeader(tasksAhead: number): {`

```text
/**
   * 排队卡头部。只有前面确实还有等待中的消息时才说「排队」；前面为空时
   * 用户等的是当前正在执行的任务（例如 Compact），用「等待当前任务结束」
   * 表达才不会与「前面还有 0 条」自相矛盾。
   */
```

### L774 · `private buildQueueActionButtons(`

```text
/**
   * Build the 撤销/立即执行 action button pair for a queue card.
   *
   * Both buttons route to `queue.cancel` / `queue.immediate` callbacks with
   * the same cwd/messageId; only the `disabled` flag varies by card
   * state — pending cards enable both, executing/cancelled cards disable
   * both. Centralizing the pair here eliminates the 3-way duplication
   * between `buildQueueStatusCardElements`, `updateQueueCardToExecuting`,
   * and `updateQueueCardToCancelled` (Clean Code).
   *
   * `opts.immediateLabel`（仅 pending 卡用）在 lane 被 Compact 占用时替换
   * 「⚡ 立即执行」并强制置灰：点击它会中断正在跑的压缩。「❌ 撤销」不参与，
   * 它只移除等待中的消息，不触碰 Compact。
   */
```

### L804 · `async updateQueueCardToExecuting(`

```text
/**
   * Update queue card to "started executing" status when task begins.
   *
   * `started` tells the method whether the caller has already confirmed the
   * task really began (begin path: cancellation check passed and the task has
   * been removed from the queue). When `started` is false (queue.immediate
   * mark path), a membership guard re-checks the task right before the card
   * update: if the task was removed/cancelled while the send was in flight,
   * the card must keep its "❌ 已撤销" state instead of being flipped back to
   * executing. The mapping is deleted in finally in both cases.
   *
   * Returns the rendered card so click handlers can put it in the callback
   * response (Feishu restores the pre-click snapshot when the response has no
   * `card` field, which would silently undo a background PATCH).
   */
```

### L911 · `buildCancelledQueueCard(cwd: string, messageId: string): object {`

```text
/**
   * Render the "cancelled" queue card. Pure: reads no mapping and sends no
   * request, so both the background PATCH and the click callback response use
   * exactly the same content.
   */
```

### L968 · `hasBegan(messageId: string): boolean {`

```text
/**
   * Whether a task with the given messageId has begun executing (cancellation
   * check passed, task removed from the queue). Sticky: true even after the
   * task settles, so queue.immediate can distinguish "began (possibly already
   * completed)" from "never began / cancelled".
   */
```

### L994 · `buildQueueCardForEdit(cwd: string, messageId: string, newMessagePreview: string)`

```text
/**
   * Build the orange queue card reflecting the edited message content. Returns
   * the card object (sent as the cardAction callback response `card.data`,
   * which Feishu renders in place) or null if the task is no longer queued.
   *
   * Why a callback-response card instead of a PATCH updateCard API call:
   * when handleQueueInput returns a { toast } callback response, Feishu uses
   * that response to render the clicked card; a response without a `card`
   * field leaves the card in its pre-click (edit) state, overriding the
   * concurrent PATCH updateCard result. Returning { card } in the callback
   * response updates the card synchronously with no API race.
   */
```

### L1079 · `resetExecutingCount(cwd: string, expectedSlot: number): void {`

```text
/**
   * Reset the executing task count for a cwd.
   *
   * This should be called when a running task is interrupted externally
   * (e.g., via /stop command or "立即执行" button) so that the queue
   * correctly reflects that no tasks are currently executing.
   *
   * Without this reset, the pendingOrExecutingCount would remain > 0 even after
   * the task process is killed, causing subsequent messages to incorrectly
   * show as "排队中" because the queue thinks a task is still running.
   *
   * Also marks the currently executing task's slot as interrupted, so its
   * eventual `.then()`/`.catch()` settle skips the decrement (which could
   * otherwise zero the count while a newer task is still running). The mark
   * is granted at most once per slot: repeated resets of the same executing
   * task do not accumulate credits.
   *
   * `expectedSlot` binds the reset to the task that was actually interrupted:
   * the caller captures the executing slot BEFORE stopping the runner, and
   * the stop window may outlive the interrupted task's settle (the chain can
   * advance to a NEW task, which then owns `executingInfo`). When the current
   * slot no longer matches the interrupted task's slot, the interrupted task
   * already decremented normally — resetting now would zero the count of the
   * running successor and mark ITS slot interrupted, hiding it from the
   * queue card.
   */
```

### L1138 · `getExecutingSlot(cwd: string): number | undefined {`

```text
/**
   * The slot id of the task currently executing in this cwd (if any).
   */
```

### L1145 · `getExecutingInfo(cwd: string): ExecutingInfo | undefined {`

```text
/**
   * The lane occupant's display info for this cwd (if any). Queue cards read
   * it to name what a waiting message is waiting for; `handleQueueImmediate`
   * reads it to refuse interrupting a running Compact. Returns a copy so
   * callers cannot mutate the live record.
   */
```

## src/bridge/inbound-media.ts

### L87 · `function sanitizeFileName(name: string): string {`

```text
/**
 * 文件名 sanitize：
 * path.basename 剥离目录（防 `../` 穿越），再替换控制字符、路径分隔符与
 * win32 非法字符（`<>:"|?*`，NTFS/Win32 API 拒绝，落盘直接 EPERM/EINVAL），
 * 并剥掉尾部的点与空格（win32 会静默剥离它们，导致落盘名 ≠ originalName）；
 * 空名 / `.` / `..` 视为无效（返回空串由调用方生成兜底名）。
 */
```

### L179 · `const MAGIC_EXTENSION_RULES = new Map<string, { ext: string; matches: MagicMatch`

```text
/**
 * 魔数规则表：键为唯一规则标识，值携带输出扩展名与判定函数。用 Map 而非对象
 * 字面量（避免 `constructor` / `toString` 等键命中 Object.prototype），且 Map
 * 迭代顺序 = 插入顺序，与原 if 链的短路优先级逐字一致（mp3 的两个签名占两条）。
 */
```

### L216 · `function limitFileNameLength(name: string, maxBytes = MAX_FILE_NAME_BYTES): stri`

```text
/**
 * 文件名长度限制（字节级，保留扩展名），避免 ENAMETOOLONG 整文件失败。
 * 极罕见情况（扩展名本身超限）直接截断全名。
 */
```

### L271 · `async save(payload: InboundMediaPayload): Promise<MediaOutcome> {`

```text
/**
   * 落盘并返回结果（不改时间语义、不发消息）。
   * 失败/超限/无 cwd 一律进 `rejected`，由装配器决定回执文案。
   */
```

## src/bridge/codebuddy-runtime.ts

### L24 · `const CODEBUDDY_AUTH_RECOVERY_HINT =`

```text
/**
 * 401 终态的恢复指引。只追加到 errorMsg 文本上，不动最终回答卡片结构。
 */
```

## src/bridge/run-usage.ts

### L8 · `export class RunUsageCollector {`

```text
/**
 * 一张 run 的用量记账：live 侧（result 事件 / compact_boundary）先收着，
 * run 结束时与 jsonl 快照按权威来源合成一份 `UsageSnapshot`。
 *
 * live 侧字段清单只有 `UsageSnapshot` 一份：此前这里是 19 个 `final*` 平铺
 * 字段逐字段搬运，加一个 usage 字段要改三处（§9.21 的一致性靠人记）。
 */
```

### L94 · `logSummary(runId: string): string {`

```text
/**
   * 收尾探针。input/output 必须在这里出现：卡片"本 run"的这两个数来自
   * live result 事件或 `resolveFinalUsage`（ACP 的部分 agent 只有 context
   * 占用、没有 input/output，此时走 reader 的 jsonl/逐请求日志），不带它们时
   * 日志无法区分"本 run 合计"与"末次请求"。
   */
```

## src/bridge/bash-run.ts

### L11 · `interface ActiveBashRun {`

```text
/**
 * Active `!` bash run 的登记项。键是 runId（NOT cwd）：bash 绕过串行队列，
 * 可与同 cwd 的 agent run / 其他 bash run 并行，因此不进 activeRuns（那张表
 * 以 cwd 为键，混用会互相覆盖、/stop 停错对象）。登记是为了让 /stop 能经由
 * interruptCurrentRun 够到本来是局部变量的 BashRunner 实例。
 */
```

### L58 · `async executeBash(command: string, ctx: CommandContext): Promise<void> {`

```text
/**
   * Execute a bash command and stream output to a card.
   * `!` commands bypass the serial queue entirely (see body comment + §9.6):
   * bash runs in parallel with same-workspace agent runs, tracked in
   * `activeBashRuns` separately from `activeRuns`.
   */
```

## src/bridge/job-watch.ts

### L61 · `async killBackgroundJob(`

```text
/**
   * 停止终态卡上的一个后台任务。
   *
   * 后台任务的生命周期跨 run（这就是它需要单独入口的原因），所以解析路径是
   * 终态快照（runId → sessionId/cwd/agentKind）+ 该工作区的 runner 实例，
   * 而不是 activeRuns。成功后同步摘掉 state 里的任务并就地重渲染，否则按钮
   * 会留在卡片上而任务早已结束。
   */
```

### L192 · `private enqueueJobCardPatch(runId: string, task: () => Promise<boolean>): Promis`

```text
/**
   * 一张终态卡的 PATCH 串行链。
   *
   * 渲染放在链内执行（`task` 里读 `snapshot.state`），后入链的任务必然看到更新
   * 后的状态；否则「停止」与「订阅帧」并发时卡片可能回退。
   */
```

## src/bridge/compact.ts

### L19 · `export function runnerSupportsCompact(kind: AgentKind): boolean {`

```text
/**
 * Compact 能力的唯一判据是声明表。声明与实现的一致性由
 * `src/runner/runner-structure.test.ts` 的矩阵用例保证：新增 runner 漏实现
 * `runCompact` 会在测试期失败，而不是在运行期静默隐藏按钮。
 */
```

### L28 · `const TERMINAL_REACTION_EMOJI: Partial<Record<RunTerminal, string>> = {`

```text
/**
 * Emoji reaction per run terminal state, so a glance at the user's original
 * message distinguishes how the run ended. Unknown/non-terminal states fall
 * back to 'Done' (default).
 */
```

### L49 · `type CompactCapableRunner = {`

```text
/**
 * runCompact 能力收窄后的 runner 最小形态。streamCompact 的 'in' 探测让这步
 * cast 合法（TS 认为可能缺方法时直接 cast 会报 TS2352）；事件消费循环只依赖
 * 这一个方法。
 */
```

### L61 · `const MAX_COMPACTABLE_RUNS_PER_CWD = 20;`

```text
/**
 * 每个 cwd 保留的「可压缩 run」条数上限。Compact 按钮挂在终态 run 卡片上，
 * 卡片会被后续消息不断顶上去；无上限会让长跑进程随 run 数无界增长，而用户
 * 实际能点到的只有最近几张卡，20 条足以覆盖。
 */
```

### L68 · `interface CompactRunRecord {`

```text
/**
 * 终态 run 卡片 Compact 按钮的取参记录。按钮只带 runId（渲染期 sessionId 可能
 * 还没到，runId 一定在），点击时据此反查该次 run 实际使用的会话。
 */
```

### L122 · `private compactableRuns = new Map<string, Map<string, CompactRunRecord>>();`

```text
/**
   * 最近若干次已完成的、runner 有 runCompact 的 run（cwd → runId → 记录）。
   * run 结束后 activeRuns 已清空，而终态卡上的 Compact 按钮只带 runId，
   * 需要它反查 sessionId + agentKind。
   *
   * 为什么按 runId 存而不是「每 cwd 只留最新一条」：compact 卡片动作走串行
   * 队列（会被正在跑的 run 挡住），点击到执行之间可能夹着别的 run 收尾。
   * 单槽会被覆盖 —— 旧卡片的压缩必然报「该任务已结束或不属于当前会话」，
   * 与 session 是否还在、能否压缩无关（2026-10-08 线上缺陷）。
   */
```

### L138 · `private recordCompactableRun(`

```text
/**
   * 记下一次「可压缩 run」：终态卡上的 Compact 按钮点击时据此反查
   * sessionId + agentKind。runId 是按钮自带的唯一键，同 cwd 内唯一。
   * 超出上限按插入序淘汰最旧的一条（Map 保持插入序；重复写同一 runId
   * 先 delete 再 set 以刷新位置）。
   */
```

### L204 · `private findCompactableRun(runId: string): CompactRunRecord | undefined {`

```text
/**
   * 按 runId 反查可压缩 run 记录（跨 cwd 扫描）。
   *
   * 为什么不带 cwd 过滤：按钮属于「那一次 run」，与用户此刻在哪个工作目录、
   * 排队期间有没有 /cd 无关。`/stop` 的 interruptCurrentRun 同样是全局按 runId
   * 找（从不查当前 cwd），compact 与它保持一致。用当前 cwd 收窄会让「切了工作区
   * 再点旧卡片」和「排队期间 /cd」两种情况误报「该任务已结束或不属于当前会话」。
   */
```

### L220 · `async handleCompactAction(value: { runId?: string }, ctx: CommandContext): Promi`

```text
/**
   * Handle compact card action — trigger a compaction request for any
   * runCompact-capable runner（codex/kimi/opencode/pi/claude）。按钮带的是
   * 那次 run 的 runId，据此反查该 run 实际使用的 sessionId + agentKind
   * + cwd（compactableRuns，按 runId 记录），再调 runner 的 runCompact()。
   */
```

### L274 · `private async rejectIfCompactionInFlight(`

```text
/**
   * §5.3: kimi 压缩在途检测——reader 实现契约的 `readCompactionState` 时，若
   * wire 状态机判定当前有未终结的压缩（最后一次 begin 无 terminal 记录），
   * 直接回文本「已有一次 Compact 正在进行」并返回 true（调用方不开卡、不发
   * session/prompt）。codex/claude 等 reader 无此方法 → 返回 false，行为不变。
   */
```

### L313 · `private async streamCompact(opts: {`

```text
/**
   * Stream a compaction to a card: start a RunCardSession with
   * operationKind='compaction' (no recursive Compact button), consume
   * runner.runCompact() events, read authoritative jsonl usage, and finish
   * the card. Shared by handleCompactAction (run card button) and
   * handleResumeCompact (resume cards) so both flows stay in sync.
   *
   * Precondition: callers have already validated that `runner` implements
   * runCompact and that the session exists in `cwd`.
   */
```

### L542 · `async handleResumeCompact(`

```text
/**
   * Handle resume.compact card action — compact a session directly from a
   * resume card (auto-resume / `/resume <id>`), without a runId.
   *
   * Unlike handleCompactAction (which validates against the last finished run's
   * runId), the resume card carries the sessionId + agent it was rendered for.
   * Validation: the session must exist in the current cwd (same rule as
   * cmdResume / resume.use) and the runner must implement runCompact.
   */
```

## src/bridge/approval-coordinator.ts

### L61 · `private userCancelled = false;`

```text
/**
   * 用户是否在审批卡上主动点了「取消」。
   *
   * run 的终态归因需要它：cancel 在真实协议里是「停止等待」，agent 可能继续
   * 跑，turn 结束时只剩一个泛化的 interrupted。桥据此把终态写成
   * approval_cancelled，与 /stop（user_stop）、审批超时（approval_timeout）
   * 区分开。仅在 responder 成功后置位——提交失败仍可重试。
   */
```

### L87 · `onRequested(event: ApprovalRequestedEvent): void {`

```text
/**
   * Handle an approval_requested event.
   */
```

### L121 · `onResolved(requestId: number | string): void {`

```text
/**
   * Handle an approval_resolved event.
   */
```

### L132 · `onTurnEnded(): void {`

```text
/**
   * Handle turn ended — mark all pending approvals as expired.
   */
```

### L144 · `async submit(`

```text
/**
   * Submit an approval decision.
   */
```

### L225 · `async togglePerm(`

```text
/**
   * Toggle a permission item's selected state.
   */
```

### L301 · `async submitAnswers(`

```text
/**
   * Claude AskUserQuestion 多选问题的「提交答案」按钮。
   * 提交该问题当前勾选的选项；全部问题答完时通过 responder 提交。
   */
```

### L324 · `async answerCustom(`

```text
/**
   * AskUserQuestion 自定义答案（Other）：自由文本直接作为该
   * 单选问题的答案。与单选 toggle 同语义：全部问题答完自动提交。
   */
```

### L348 · `async answerNote(`

```text
/**
   * AskUserQuestion 补充说明（Codex user_note）：选项之外的可选文本，随答案
   * 提交；不单独构成答案（仍需选项/自定义答案才能完成该问题）。note 更新
   * 后回流视图（卡片回显），同一请求可多次修改（新 nonce 来自新渲染）。
   */
```

### L369 · `async planFeedback(`

```text
/**
   * 计划审批修改意见（ExitPlanMode）：输入框提交 → coordinator 记录并回流
   * 卡片回显，随后「拒绝并附意见」/「批准并采纳修改」按钮复用该文本。
   * 同一请求可多次修改（新 nonce 来自新渲染）。
   * 仅 kind === 'tool' 且 toolName === 'ExitPlanMode' 的计划审批接受反馈；
   * 其余审批类型（command/file/permissions/question）没有反馈类决策，
   * 存意见无意义（卡片侧也不渲染该输入框，此处兜底防异常卡片 payload）。
   */
```

### L401 · `updateView(requestId: number | string, view: ApprovalView): void {`

```text
/**
   * Update a pending approval's view (out-of-order item/started arrives late).
   * Only applies while the approval is still pending — resolved/expired
   * approvals must not be resurrected or rewritten.
   */
```

### L412 · `get cancelledByUser(): boolean {`

```text
/**
   * 用户是否在审批卡上主动点了「取消」（终态归因用；提交失败不置位）。
   */
```

### L419 · `pendingCount(): number {`

```text
/**
   * Get the number of pending approvals.
   */
```

### L449 · `private assertFreshNonce(requestId: number | string, nonce?: string): void {`

```text
/**
   * nonce 去重（只校验不消费）：同一 nonce 已生效过则拒绝。
   * 提交类操作在 responder 成功后才 `consumeNonce`，失败可原样重试。
   */
```

### L482 · `private failSubmission(tracked: TrackedApproval, err: unknown): void {`

```text
/**
   * 响应发送失败：状态回滚 pending、卡片写失败原因并重新计时，允许用户重试。
   * 不回滚成 failed——failed 会让后续点击永远报 "no longer pending"，
   * 用户看到失败却没有任何重试入口。
   */
```

### L495 · `private reapplyRecordedAnswers(tracked: TrackedApproval, view: ApprovalView): Ap`

```text
/**
   * Re-apply the answers already recorded for a question batch onto a
   * re-delivered view.
   *
   * A re-delivered waterfall (DSH replays pending waterfalls to a reconnected
   * `$events` client) rebuilds the view from the agent payload, which carries no
   * card-local state: a plain replace would drop the checkmarks of questions the
   * user already answered while `answers` still counts them, so the card would
   * contradict what a submit sends. Only recorded answers (`answers` / `notes`)
   * are restored; unsubmitted multi-select toggles are card-local by design.
   * Alignment is by index: the same requestId means the same batch.
   */
```

## src/bridge/stop-current.ts

### L6 · `interface StopCurrentTurnBridge {`

```text
/**
 * `/stop` 的唯一实现入口：文本命令与卡片停止都走这里。
 *
 * 顺序红线（design.md §9.6）：本地 activeRuns/bash 全部 miss 后，按当前
 * user/cwd/session 取消 DSH 宿主轮次；否则「恢复会话 / 上个实例留在 host 里的
 * turn」在用户发 `/stop` 后仍会继续跑。任何调用方自己拼一份「没有进程」的
 * 分支都会漏掉这段 fallback 与 unconfirmed 警告。
 */
```

## src/bridge/final-usage.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * Final usage resolution: after a run finishes, re-read the session transcript
 * via the agent's session reader — live stream-json does not emit
 * compact_boundary, so the live contextLength (fallback to result.usage
 * input+output) is unreliable. The transcript jsonl is authoritative for
 * postTokens + compact event count.
 *
 * Bridge state is passed in explicitly (registry + default agent); the
 * function itself is stateless.
 */
```

### L20 · `export type FinalUsageSnapshot = Partial<AgentSessionUsage>;`

```text
/**
 * jsonl 侧的最终用量快照。就是 `AgentSessionUsage` 的可选形态：reader 保证
 * input/output/contextLength 有值，这里允许「读不到」，字段清单不再手抄第二份
 * （§9.21 的口径一致要求靠这个单源维持）。
 */
```

### L27 · `export function resolveFinalUsage(`

```text
/**
 * Read final usage (contextLength + compactCount + cache tokens) from the
 * session jsonl. Called after a run finishes.
 */
```

## src/bridge/index.ts

### L50 · `const COMPLETION_NOTIFICATION_MAX_EVENTS = 5;`

```text
/**
 * Max events to read for the completion notification card (mirror router's
 * AUTO_RESUME_MAX_EVENTS = 5). Without a cap, readSessionContent returns every
 * event after the last user message and the card blows past Feishu's 28KB
 * budget.
 */
```

### L65 · `const IDLE_TIMEOUT_MS = 15 * 60 * 1000;`

```text
/**
 * Max idle time (no stdout events) before a claude run is considered hung
 * (§9.12). When this fires the bridge calls `runner.stop()` to unblock the
 * serial queue — otherwise a single hung run would block every subsequent
 * message forever.
 */
```

### L73 · `function completionNotificationPresentation(terminal: RunTerminal): {`

```text
/**
 * 完成通知卡的标题 / 配色 / 结果行。
 *
 * 这张卡只在流式卡失败（settle==='unsent'）时补发，但终态必须如实反映：
 * 写死「✅ 会话已完成」会把出错/中断的 run 报成成功。
 */
```

### L175 · `export interface BridgeChannel extends RunCardChannel {`

```text
/**
 * Seam (§7): the channel capabilities the bridge needs. `sendWithRetry` is
 * the minimum a Feishu channel must offer for the bridge to push messages
 * through it. Declared here so tests can satisfy it structurally without
 * `as unknown as` casts.
 */
```

### L192 · `export interface RunCardSnapshot {`

```text
/**
 * 终态卡的渲染快照：run 结束后唯一还能改这张卡的地方。
 *
 * 后台任务的生命周期跨 turn，卡片收尾只是"这一轮的投影结束了"，任务本身还在
 * 跑；订阅拿到新名单后必须按 runId 找回同一张卡（state + 渲染选项 + 消息 id）。
 */
```

### L215 · `turnMessageIds?: string[];`

```text
/**
   * 本轮（装配窗口）全部入站 messageId，`messageId` 是其中最后一条。
   * 只有走入站装配器的路径会填；卡片动作等单消息路径留空，收尾退化为只处理
   * `messageId`。缺它会导致合并轮次里先到的消息挂着 Typing 不撤。
   */
```

### L221 · `turnAttachments?: SpawnAttachment[];`

```text
/**
   * 本轮入站附件（已落盘）。仅入站装配器路径填；ACP runner 用它将图片
   * 作为原生 content block 下发，其他 runner 继续依赖 prompt 里的
   * `<attachments>` 文本块。
   */
```

### L277 · `agentRegistry: AgentRegistry;`

```text
/**
   * Multi-agent registry. `getRunner(cwd)` looks up
   * `config.defaultAgent` here.
   */
```

### L282 · `sessionReaderRegistry: SessionReaderRegistry;`

```text
/**
   * Session reader registry. Used by `resolveFinalUsage` and
   * `sendCompletionNotificationCard` to read session content via
   * `registry.get(config.defaultAgent)`.
   */
```

### L288 · `codebuddyHome?: string;`

```text
/**
   * CodeBuddy 会话根目录（默认 `~/.codebuddy`）。测试注入临时目录，
   * 避免读到真实家目录里的会话文件。
   */
```

### L301 · `runner: Runner;`

```text
/**
   * The exact runner instance that is running this run. interruptCurrentRun
   * stops THIS instance directly rather than re-resolving via getRunner(cwd),
   * so the runner is reachable even after clearRunners() empties the cache
   * mid-run (a fresh empty runner's stop() was a no-op,
   * leaving the real subprocess alive and the queue chain blocked forever).
   */
```

### L309 · `agentKind: AgentKind;`

```text
/**
   * The agent kind that this run started with. The runner cache is keyed by
   * (cwd, agentKind); eviction must use THIS kind, not `this.config.defaultAgent`
   * at eviction time. Otherwise switching defaultAgent mid-run
   * (via `/config`, whose clearRunners skips the active cwd) makes finalizeRun
   * delete the wrong slot — the original agent's runner lingers in the cache
   * with a stale config snapshot.
   */
```

### L318 · `sessionId?: string;`

```text
/**
   * Session id this run actually used (from system.init / turn_started).
   * Immutable run identity for final usage: a mid-run /new //resume //cd moves
   * the global session pointer, so reading `sessionStore.getSessionId()` at the
   * end attributes another session's tokens to this run.
   */
```

### L333 · `export class Bridge {`

```text
/**
 * Bridge owns the per-workspace serial processing queue (§9.6) and the
 * single-card streaming forwarding loop (§9.12 watchdog + session sync).
 *
 * The router delegates non-command messages here via `forwardToClaude` and
 * sends command results via `sendResult`. Serial processing is enforced per
 * cwd by `enqueue`: each cwd has its own Promise chain, so at
 * most one agent process runs per cwd at a time, while different
 * workspaces run in parallel (see `activeRuns`, §9.6). This is a load-bearing
 * invariant — concurrent spawns within one cwd would corrupt session
 * state. Most card actions go through `enqueueImmediate` (fire-and-forget,
 * outside the serial chain); only run-forwarding is serialized.
 *
 * The idle watchdog (§9.12) is also load-bearing: without it a hung agent
 * process would block its workspace's serial queue forever. Both invariants
 * now have a single owner (this class) and a test surface via the
 * Runner/BridgeChannel seams.
 */
```

### L368 · `private runners = new Map<string, Map<AgentKind, Runner>>();`

```text
/**
   * Per-workspace runner instances, keyed by (cwd, agentKind).
   * Each agentKind has its own cache slot, so switching
   * defaultAgent creates a NEW runner without evicting the old one. This
   * eliminates the need for clearRunners() on agent switch, preventing the
   * regression where clearRunners() orphaned a running subprocess and
   * blocked the queue forever.
   */
```

### L377 · `private staleRunnerSlots = new Set<string>();`

```text
/**
   * Runner 槽位在「活跃运行期间配置变更」时被标 stale：clearRunners() 对
   * 活跃 cwd 只标 stale、不立即 evict（避免误杀长驻连接），当前 run 结束后由
   * finalizeRun 安全 evict+dispose，下一轮 getRunner 创建新配置的 runner。
   * key 为 `${cwd}\u0000${agentKind}`。
   */
```

### L395 · `private readonly compact: CompactLifecycle;`

```text
/**
   * Compact 生命周期（见 compact.ts）：可压缩 run 记账、终态卡 / resume 卡
   * 两条 Compact 入口、kimi 在途检测与压缩流式卡。activeRuns 槽位表按引用
   * 共用——压缩注册前确认槽位空闲，否则 /stop 停错对象。
   */
```

### L402 · `private runCardSnapshots = new Map<string, RunCardSnapshot>();`

```text
/**
   * 终态卡片的渲染快照（runId → state + options）：run 结束后 activeRuns 已
   * 清空，而卡片上的「⏹ 停止」后台任务按钮（job.kill）还活着，需要按 runId
   * 反查该 run 的 sessionId/cwd 才能停对任务。只保留最近若干条：单条快照受
   * MAX_BLOCKS 约束（几十 KB 以内），用户只会点刚收到的卡；超出窗口的旧卡
   * 会得到明确的「记录已回收」提示，不假装任务仍在。
   */
```

### L412 · `private readonly jobWatch: JobWatchLifecycle;`

```text
/**
   * 终态卡后台任务订阅与停止（见 job-watch.ts）：job.kill、名单订阅与
   * PATCH 串行链收在该模块；jobCardPatches 链内渲染读 snapshot.state，
   * 「停止」与「订阅帧」并发不会把卡片写回旧内容。
   */
```

### L419 · `private readonly bashRuns: BashRunLifecycle;`

```text
/**
   * `!` bash 命令执行（见 bash-run.ts）：独立 runId 空间、独立登记表，不进
   * activeRuns；绝不 re-chain 到 QueueManager（会自等待死锁）。/stop 的 bash
   * 侧匹配与中断也收在该模块，避免误杀并行跑的 `!` 任务。
   */
```

### L426 · `private readonly hostStop: HostTurnStop;`

```text
/**
   * 宿主轮次的 stop（见 host-stop.ts）：恢复会话 / 上一个实例留下的 turn
   * 没有本地 activeRun，但 DSH 仍认 sessionId。`/stop` 的 fallback 与恢复卡
   * 「终止」按钮共用这一条路径。
   */
```

### L432 · `private readonly codebuddyHome?: string;`

```text
/**
   * CodeBuddy 会话根目录（默认 `~/.codebuddy`）。生产恒为默认值；测试注入
   * 临时目录，避免读写真实家目录。
   */
```

### L498 · `private getRunner(`

```text
/**
   * Get or create a runner for the given cwd, keyed by current defaultAgent.
   *
   * Cache key includes agentKind, so switching defaultAgent
   * creates a NEW runner under a different key without evicting the old one.
   * This eliminates the need for clearRunners() on agent switch.
   */
```

### L509 · `replaceStale?: boolean;`

```text
/**
       * 「这一轮即将开跑」：槽位被标 stale 且当前没有活跃 run 时，先 evict 旧
       * 实例再新建。用于让 `/config` 变更（clearRunners 标 stale）不被中断路径
       * 拖成「下一轮仍用旧配置」——旧实现只靠 finalizeRun 的守卫消费 stale，
       * 而 `/stop` 会先摘槽位让守卫失效，stale 便留到再下一轮。
       *
       * 仅在开跑路径（forwardToClaude / streamCompact）与宿主轮次的 stop
       * 传 true：killBackgroundJob 这类「借 runner 看一眼」
       * 的调用不能触发实例替换。
       */
```

### L579 · `syncActiveApprovalModes(): void {`

```text
/**
   * Push updated approval-mode settings to active workspace-lifetime runners.
   * `clearRunners()` deliberately skips workspaces with active runs; this
   * gives those runners a chance to apply the new settings immediately via
   * the unified duck method `updateApprovalMode` (codex → thread/settings/
   * update, kimi → session/set_mode, opencode → session/set_mode) instead of
   * keeping a stale snapshot until the runner is evicted/recreated.
   */
```

### L622 · `getAcpOps(`

```text
/**
   * Internal ACP surface for the current user/agent, or undefined when the
   * active agent is not ACP. Used by slash-command forwarding; not a user
   * command. Creating the runner instance is enough — no connection is opened
   * until a turn needs it.
   */
```

### L638 · `hasAgentSlashCommand(name: string, ctx: Pick<CommandContext, 'userId'>): boolean`

```text
/**
   * Whether the current agent advertised a slash command (e.g. `/review`).
   * Unknown `/…` messages are forwarded to the agent only when this is true;
   * otherwise the router keeps its "未知命令" reply.
   */
```

### L653 · `currentBinding(userId: string): AgentBinding {`

```text
/** 入队时刻快照：当前 defaultAgent + 该 agent 的 sessionId（无 session 则 undefined）。
   *  唯一捕获点：排队消息在入队时刻把 agent+session 钉进 AgentBinding，随任务闭包带到执行时刻
   *  执行时刻，避免 /new、/config 在排队期间改写 live 状态导致语义漂移。 */
```

### L665 · `clearRunners(): void {`

```text
/**
   * Clear all cached runner instances. Call after config changes that affect runner config.
   */
```

### L693 · `private evictRunnerSlot(cwd: string, kind: AgentKind): void {`

```text
/**
   * Evict a (cwd, agentKind) runner cache slot. Unregisters the runner from the
   * process-level exit dispatcher first (without removal the singleton
   * Set<Runner> retains every historical runner instance, so memory still grows
   * with run count), then deletes the slot. Every runner-discarding path
   * (clearRunners / finalizeRun / interruptCurrentRun) must go through this.
   */
```

### L732 · `setIdleTimeout(ms: number): void {`

```text
/**
   * Update the idle watchdog window at runtime.
   * Called by router constructor and `config.save` (when `idle.watchdogMinutes` changes
   * via `/config` card). The idle interval reads `this.idleTimeoutMs` live on every
   * tick, so the new threshold takes effect immediately for any in-flight run —
   * there is no per-event timer to reset.
   */
```

### L743 · `/** 解析某 agent 的 run 选项（forwardToClaude 用；测试直接调用的 seam）。 */`

```text
/**
   * Extract agent-specific run options from config.
   * Returns model/effort/etc. based on current defaultAgent.
   */
```

### L771 · `enqueue(cwd: string, task: () => Promise<void>, opts?: EnqueueOptions): Promise<`

```text
/**
   * Enqueue a task into the workspace-level serial bridge queue.
   * Delegates to QueueManager for actual implementation.
   */
```

### L784 · `enqueueImmediate(cwd: string, task: () => Promise<void>): void {`

```text
/**
   * Execute a task immediately without going through the queue.
   * Used for / commands that should respond immediately.
   */
```

### L797 · `getQueueExecutingInfo(cwd: string): ExecutingInfo | undefined {`

```text
/**
   * lane 当前占用者的展示信息（排队卡与「立即执行」守卫共用）。
   * 典型用途：占用者是 Compact 时拒绝 queue.immediate，避免中断压缩。
   */
```

### L818 · `setTaskReplacement(cwd: string, messageId: string, task: () => Promise<void>): v`

```text
/**
   * One-shot: replace the execution closure of an existing queued task in
   * place, preserving its queue position. Used by queue.immediate after the
   * user edits a queued message (see router handleQueueImmediate).
   */
```

### L827 · `holdQueueTaskRun(cwd: string, messageId: string): () => void {`

```text
/**
   * One-shot: hold the target's run-card start until the returned release is
   * called. queue.immediate uses it so its final toast is sent before the run
   * card — the toast would otherwise be the newest message and the chat list
   * would stop previewing the run card's title changes. The queue slot itself
   * still begins normally; only run-card creation waits (see
   * QueueManager.holdTaskRunStart).
   */
```

### L844 · `buildCancelledQueueCard(cwd: string, messageId: string): object {`

```text
/**
   * Render the "cancelled" queue card for the click callback response.
   *
   * The click's resulting card state must travel in the response body: Feishu
   * restores the pre-click snapshot when the response has no `card` field, so
   * a background PATCH alone is silently undone.
   */
```

### L855 · `async markQueueCardExecuting(cwd: string, messageId: string): Promise<object | u`

```text
/** Mark a queued task's card as executing immediately (grey out buttons).
   *  Called by handleQueueImmediate so the user sees feedback right away
   *  instead of waiting for the queue callback. Idempotent: the queue
   *  callback's own updateQueueCardToExecuting call becomes a no-op because
   *  updateQueueCardToExecuting deletes the card-message mapping in finally.
   *  Returns the rendered card so the click callback response can carry it. */
```

### L876 · `hasTaskBegan(messageId: string): boolean {`

```text
/**
   * Whether a task with the given messageId has begun executing and has not
   * settled yet. Lets handleQueueImmediate's final feedback distinguish a
   * target that was cancelled from one that began while the interrupt was in
   * flight (the latter is already running, so the toast must not claim
   * "未安排执行").
   */
```

### L892 · `async updateMessagePreview(`

```text
/**
   * Update the messagePreview for a queued task and build the updated queue
   * card. Returns the card object to send back as the cardAction callback
   * response (Feishu renders it in place), or null if the task is no longer
   * queued. Returning the card via the callback response avoids the
   * PATCH-vs-callback-response race that left the card stuck in edit state.
   */
```

### L1014 · `cardMessageId?: string;`

```text
/**
     * Card callback's server-provided message id. Used only as a narrow fallback
     * when the behavior-value runId is missing or stale: the clicked card must
     * be the one active run's card. A dashboard or historical card never matches.
     */
```

### L1091 · `private activeRunsForCard(`

```text
/**
   * Resolve a scoped card click by card identity. Empty input or multiple
   * matches fail closed; production message ids are unique, but refusing an
   * ambiguous stop is safer than killing several workspaces.
   */
```

### L1119 · `private async interruptActiveRun(`

```text
/**
   * 停掉一条已注册的 active run：置终态、停 runner、摘槽位、标 stale、
   * 归零该 cwd 的队列执行计数。返回 runner 的停止结果（DSH 才有）。
   *
   * 只做「这一条 run」的事——跨多个 workspace 的遍历在调用方，避免再次
   * 出现「停第一条就 return」的漏停。
   */
```

### L1215 · `async sendResult(`

```text
/**
   * Send a result message to the user (§7). Returns true on success, false on failure.
   *
   * `opts.onCardSent` 回传卡片的 messageId：终态卡收尾后还要靠它接收后台任务
   * 更新（流式卡从 `cardSession.cardMessageId` 取，兜底发送只能从这里拿）。
   */
```

### L1287 · `private async sendFinalAnswerFile(text: string, ctx: CommandContext): Promise<vo`

```text
/**
   * Deliver a final answer that cannot fit in the run card as a Markdown file
   * attachment. 卡片正文已被标记替代，文件是唯一的内容通道；此处绝不发纯文本
   * （纯文本与卡片重复，也丢 Markdown 结构）。
   *
   * 发送成功即清理临时文件；失败时发一张提示卡（不是纯文本），完整回答
   * 留在临时文件里（路径见错误日志），便于事后找回。
   */
```

### L1347 · `async patchCard(messageId: string, card: object): Promise<boolean> {`

```text
/**
   * Best-effort in-place refresh of a KNOWN card (no fallback send).
   *
   * `updateCardInPlace` falls back to sending a new card when the PATCH fails,
   * which is right for the card the user just clicked (a silent failure would
   * leave the click with no feedback) but wrong when refreshing *sibling*
   * cards: an expired/withdrawn card would spawn a duplicate card on every
   * edit. Callers that fan out to several cards use this instead and drop the
   * card id from their set on `false`.
   */
```

### L1370 · `private rememberRunCardSnapshot(`

```text
/**
   * 终态快照的写入点：finalize 时把当前 state + 渲染选项留一份。
   *
   * 不放在 finish() 里：bridge 才知道 hasRunCompact 等渲染选项，且 eviction
   * 与 activeRuns 生命周期在同一个地方收口。
   */
```

### L1419 · `getTerminalRunCard(runId?: string, messageId?: string): object | undefined {`

```text
/**
   * Re-render the cached terminal card for a run without touching the network.
   *
   * Stop-button miss path: the run already ended, but the clicked card still
   * shows "running" and a live stop button. The handler returns this card in the
   * callback response so Feishu does not restore the pre-click snapshot.
   */
```

### L1455 · `private resolveCwd(userId: string): string | undefined {`

```text
/**
   * Resolve the working directory for a user.
   * First checks sessionStore (set by /cd), then falls back to first cwd.
   * Returns undefined if no cwd is available.
   */
```

### L1475 · `async forwardToClaude(`

```text
/**
   * Forward a non-command message to claude.
   *
   * Watchdog (§9.12): if no AgentEvent arrives within IDLE_TIMEOUT_MS, the
   * run is considered hung and `runner.stop()` is called to unblock the
   * work queue. Session is synced from `system.init`; every renderable event
   * updates the same run card, and terminal events finalize that card.
   */
```

### L1584 · `private async retryAfterContentFilter(params: {`

```text
/**
   * 内容审核截断后的单次自动续跑。
   *
   * DSH 把上游 `finish_reason: content_filter` 归一成 PI_AI_ERROR：既不在默认
   * 重试码里（EMPTY_RESPONSE/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT），也不会换模型，
   * 于是一次（多数是误报的）判定就把整个 turn 判死。60 步、
   * 10 分钟的 turn 在最后一步被截断，已写入的文件还在，用户只看到「运行出错」
   * 加一句英文报文。
   *
   * 桥侧不改 dsh 的重试策略，改用「同一 session 补一条继续提示」：审核是概率
   * 判定，重采样通常能过；模型从历史里接着做，不必重跑已完成的工作。
   * 只续一次——续跑仍被截断就停在错误卡，不进入无限重试。
   */
```

### L1662 · `private createRunSession(`

```text
/**
   * Step 1 of forwardToClaude: Create run session components.
   * Returns runId, cardSession, and activeRun object for tracking.
   */
```

### L1707 · `private startIdleWatchdog(opts: {`

```text
/**
   * §9.12 空闲看门狗：单 interval + 截止时间判定，普通 run 与 compact
   * 共用同一套兜底。事件到达只 `touch()` 刷新时间戳（无 timer 操作）；静默超过
   * `idleTimeoutMs` 才 finish('idle_timeout') + runner.stop()，让该工作区的串行
   * 队列继续推进（否则一个挂死的 run 永久堵住后续消息）。
   */
```

### L1846 · `resetCodebuddyRuntime(userId: string): void {`

```text
/**
   * CodeBuddy 登录态/区域变化的运行时重置（`/config` 打开时目录刷新发现
   * 账号指纹变了，或当前区域被换掉）。
   *
   * 持久 sessionId 与 runner 槽位都绑在旧身份上：不重置的话，即便模型目录
   * 已经刷新成新账号的清单，下一条消息仍会复用旧 ACP 连接与旧 session，
   * 在失效端点上重放 401。目录与区域由调用方刚刷新过，这里只清运行时状态。
   */
```

### L1858 · `private dispatchApprovalEvent(`

```text
/**
   * 审批三事件的派发（requested / resolved / view_updated）。
   *
   * coordinator 一 run 一个，首次 requested 时惰性建好并登记，`finally` 里统一
   * onTurnEnded + 摘除。
   */
```

### L1911 · `private async finishRunAfterStream(opts: {`

```text
/**
   * 进程退出（for-await 自然结束）后的终态矩阵——它是本轮的唯一终态触发源。
   *
   * 1) finalizing（result 已收到）→ 三态映射 + usage meta
   * 2) running（未收到 result）→ 错误路径；pre-init 终态优先当唯一线索
   * 3) 已终态 + sawResult → 首终态不动，仅补 usage meta
   * 4) 已终态且未收到 result（如 spawn 失败后 interrupted）→ 无 usage 可补，跳过
   */
```

### L2002 · `private async runAgentStreamToEnd(`

```text
/**
   * Step 2 of forwardToClaude: Run the agent and consume its event stream.
   * Handles idle watchdog, event processing, session sync, and state transitions.
   */
```

### L2057 · `private async executeStream(run: AgentStreamRun): Promise<void> {`

```text
/**
   * runAgentStreamToEnd 的 try 主体：建卡 → 事件循环 → 收尾。state 是
   * 跨 handleStreamFailure / cleanupStream 共享的可变状态。
   */
```

### L2281 · `private handleEventForWatchdog(watchdog: IdleWatchdog | null): void {`

```text
/**
   * 事件循环的看门狗喂狗（runAgentStreamToEnd 抽出的纯向方法）。
   *
   * §9.12：事件到达只 `touch()` 刷新时间戳（无 timer 操作），interval 周期检查
   * 静默时长；喂狗点与红线口径见 runAgentStreamToEnd 循环内两处调用点注释
   * （每个事件含 result 都必须喂，被守卫丢弃的 result 也喂——CLI 活着就在产事件）。
   */
```

### L2335 · `private finishTurnReactions(ctx: CommandContext, emoji: string): void {`

```text
/**
   * 终态 reaction 收尾：撤掉 Typing、打上下方终态表情。
   *
   * 逐条挂 Typing（`src/message-handlers.ts` 对每条入站消息都加），但 ctx.messageId 只是
   * 装配窗口里的最后一条——只对它收尾会让先到的那几条永远停在「正在输入」。
   * connector 的两个 reaction 方法自带 try/catch（缺失 reaction 是 no-op），
   * 所以这里 fire-and-forget 即可，不额外兜错。
   */
```

### L2354 · `private async finalizeRun(`

```text
/**
   * Step 3 of forwardToClaude: Finalize the run.
   * Handles fallback card sending, completion notification, and cleanup.
   */
```

### L2466 · `private async sendCompletionNotificationCard(`

```text
/**
   * Send a notification card when a run completes.
   * This card contains the session summary and a button to resume the session.
   * It's sent as a new message (not updating the run card) so users can easily
   * find and return to this session without scrolling up.
   */
```

### L2639 · `async stopCurrentHostTurn(userId: string): Promise<HostTurnStopResult | undefine`

```text
/**
   * `/stop` 在本地 activeRuns/bash 全部 miss 后的 fallback：只停当前用户、
   * 当前 cwd、默认 agent 的当前 session；非 DSH / 没有 session 时返回 undefined，
   * 调用方维持「当前没有运行中的进程」。
   */
```

## src/bridge/host-stop.ts

### L10 · `interface HostTurnStopDeps {`

```text
/**
 * Stop 的宿主轮次入口（DSH）。
 *
 * 普通 run 的 stop 走 bridge.activeRuns：那是「本进程提交的 prompt」的登记表。
 * 恢复会话 / 上一个 bridge 实例 / DSH Web UI 起的 turn 没有本地 activeRun，
 * 但宿主仍然认 sessionId。这里把「按 sessionId 取消宿主 turn」收成一个入口，
 * /stop 的 fallback 与恢复卡按钮共用，避免两处各自拼 stop 语义。
 */
```

## src/bridge/approval-actions.ts

### L38 · `private withCoordinator<T>(`

```text
/**
   * Resolve the ApprovalCoordinator for a run, or throw the standard
   * "已结束" error. Shared preamble of all approval card-action handlers.
   */
```

### L65 · `async handleApprovalRespond(`

```text
/**
   * Handle an approval response from a card button click.
   * Routes to the ApprovalCoordinator for the given run.
   */
```

### L85 · `async handleApprovalPlanFeedback(`

```text
/**
   * 计划审批修改意见（ExitPlanMode 输入框）：记录到 coordinator 并回流卡片。
   * 「拒绝并附意见」/「批准并采纳修改」按钮复用该文本。
   */
```

### L103 · `async handleApprovalToggle(`

```text
/**
   * Handle a permission toggle from a card button click.
   * Routes to the ApprovalCoordinator for the given run.
   */
```

### L127 · `async handleApprovalAnswer(`

```text
/**
   * Claude AskUserQuestion 选项点击（单选即时提交 / 多选切换勾选）。
   * 路由到 ApprovalCoordinator.toggleAnswer。
   */
```

### L146 · `async handleApprovalAnswerSubmit(`

```text
/**
   * Claude AskUserQuestion 多选问题的「提交答案」按钮。
   * 路由到 ApprovalCoordinator.submitAnswers。
   */
```

### L164 · `async handleApprovalAnswerCustom(`

```text
/**
   * Claude AskUserQuestion 自定义答案（Other）：自由文本直接
   * 作为该单选问题的答案提交。路由到 ApprovalCoordinator.answerCustom。
   */
```

### L183 · `async handleApprovalAnswerNote(`

```text
/**
   * Codex AskUserQuestion 补充说明（user_note，模型理解
   * "user_note: <text>" 条目）：记录到 coordinator，随答案一起提交。
   * 路由到 ApprovalCoordinator.answerNote。
   */
```

## src/runner/acp-ops.ts

### L1 · `import type { AvailableCommand } from './common/acp/protocol-types.js';`

```text
/**
 * Internal ACP surface. Not user-facing.
 *
 * The bridge consumes only `getAdvertisedCommands` for slash-command whitelist
 * forwarding. Client-initiated lifecycle methods are not implemented: they need
 * an explicit product decision before they get a caller.
 */
```

## src/runner/claude/session.ts

### L68 · `binary?: string;`

```text
/**
   * CLI 二进制名。默认 'claude'；stream-json 双向会话机制与 claude 同构的
   * agent（qoder）复用本类时传自己的名字，spawn、错误文案与 win32 垫片
   * command-not-found 嗅探都随它走。
   */
```

### L74 · `pidFilePrefix?: string;`

```text
/**
   * 身份三元组覆盖（pid 文件前缀 / 日志 tag / win32 协议停止通道 key）。
   * 缺省全部随 claude；qoder 复用时传各自名字，避免 pid 文件跨 agent 碰撞
   * （killOrphan 身份校验按 `<configDir>/<前缀>-*.pid` 匹配）。
   */
```

### L89 · `updatedInput?: unknown;`

```text
/**
   * allow 时显式覆盖 updatedInput（默认回写 pendingToolInputs 原始 input）。
   * 计划审批「批准并采纳修改意见」用它携带改写的 plan。
   */
```

### L96 · `export class ClaudeSession extends SpawningRunner {`

```text
/**
 * ClaudeSession extends SpawningRunner 复用其 spawn/pid 文件/killOrphan/
 * Terminator/SpawnHeartbeat/退出分发器机制（契约保持），
 * 但 run() 覆盖为「长驻 + 按 turn 消费」：进程跨 turn 存活，turn 结束以
 * stream-json result 事件（非 compact）为界，而不是进程退出。
 */
```

### L126 · `private planFilePath = '';`

```text
/**
   * 本会话内跟踪到的计划文件路径：Write/Edit 工具把文件写到 `plans` 目录
   * 时记录（ExitPlanMode 的 plan 内容不总是经 input 注入，文件是可靠兜底）。
   * 会话进程生命周期内有效（长驻进程 = 一个会话）。
   */
```

### L137 · `private processGeneration = 0;`

```text
/**
   * 进程代际 token：stop()/dispose() 会先把 currentProcess 置 null，流 reader
   * 的 finally 不能再用 `currentProcess === proc` 判断归属（会漏掉 streamEnded
   * 唤醒，turn 循环永久挂起）。每次 spawn 递增，旧代际 reader 的残留事件与
   * 收尾一律跳过。
   */
```

### L172 · `async *run(message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent> {`

```text
/**
   * 每 turn 入口：确保进程已 spawn（可带 --resume）→ 写用户消息 → 消费事件
   * 直到本 turn 的 result。进程在 turn 结束后保持存活，供下一条消息复用。
   */
```

### L234 · `async respondPermission(requestId: number | string, result: PermissionResult): P`

```text
/**
   * 回写审批响应（允许/拒绝）。
   */
```

### L272 · `async respondAskUserQuestion(`

```text
/**
   * 回写 AskUserQuestion 答案：updatedInput = 原 input + answers。
   */
```

### L299 · `async respondApproval(requestId: number | string, response: unknown): Promise<vo`

```text
/**
   * 审批动作映射（bridge ApprovalAction → control 协议 allow/deny）。
   * stream-json 通道由本类拥有，映射逻辑放这里：claude / qoder 两个 runner
   * 的 respondApproval 只做委托（accept_all = allow + 本会话自动放行）。
   */
```

### L375 · `async stop(opts?: { immediate?: boolean }): Promise<void> {`

```text
/**
   * 停止会话（覆盖基类以先清空闲回收 timer）。
   */
```

### L437 · `private async startProcess(opts: SpawnOptions): Promise<string | null> {`

```text
/**
   * 确保长驻进程已 spawn（首次或上次被停止后）。串行化并发调用。
   * 返回 null = 成功；返回 string = spawn 失败的错误消息（调用方 yield）。
   */
```

### L506 · `private startStreamReader(proc: ChildProcess, generation: number): void {`

```text
/**
   * 后台消费 stdout JSONL → 翻译 → 入队。进程退出时清理 pid 文件并标记
   * streamEnded 唤醒等待中的 turn 循环。
   */
```

### L542 · `private async *consumeTurn(): AsyncGenerator<AgentEvent> {`

```text
/**
   * 消费事件队列直到本 turn 的 result 事件（非 compact/compaction）。
   * 消费者提前关闭生成器（bridge 循环体抛错）→ 杀进程防孤儿（语义）。
   *
   * result = turn 终态（长驻模式下 result 之后
   * 不再有 stdout 事件，后台任务完成是静默的；旧 -p 流程「等进程退出再收尾」
   * 的 post-result drain 在长驻模式下无对应物）。
   */
```

### L630 · `private armIdleTimer(): void {`

```text
/**
   * 会话级空闲回收：turn 结束后 idleTtlMs 无新消息则停止进程（对齐 codex
   * ConnectionManager 的 idle TTL；/cd 遗留的旧 cwd runner 靠它回收）。
   * turn 在途时永不触发；0 表示禁用。
   */
```

### L678 · `private writeStdin(obj: unknown): Promise<void> {`

```text
/**
   * 串行化 stdin 写入（互斥）。进程未运行/管道已毁 → 抛错（调用方按需忽略）。
   */
```

### L784 · `private trackPlanFilePath(raw: Record<string, unknown>): void {`

```text
/**
   * 跟踪会话内 Write/Edit 工具写到 `plans` 目录的文件路径：CLI 对
   * ExitPlanMode 的 plan 注入不稳定（input.plan 时有时无），但模型被要求
   * 先把计划写入计划文件，路径可经工具调用可靠捕获（含模型写错目录的
   * 退化场景——渲染层可展示实际落盘位置）。
   */
```

### L875 · `private denyUnsupportedSubtype(requestId: number | string, subtype: unknown): vo`

```text
/**
   * 未知 subtype 不能静默丢弃——claude 在等 control_response，不回应 turn
   * 会永久挂起（无审批卡、无超时）。deny 兜底让 claude 继续。
   */
```

### L926 · `private async translateExitPlanModeRequest(`

```text
/**
   * ExitPlanMode：计划已写入计划文件（或经 input.plan 注入）。没有 command
   * 语义，塞进 command 槽位会显示无意义 `{}` → 用独立 tool kind，把计划
   * 全文 + 文件路径带给渲染层，决策对齐 TUI 四种交互。
   */
```

## src/runner/claude/runner.ts

### L1 · `import type { AgentSessionReader } from '../../session-contract.js';`

```text
/**
 * Claude Runner 实现
 *
 * ClaudeRunner 从「一次一跑」（claude -p <msg> --permission-mode
 * bypassPermissions）升级为长驻交互会话（--input-format stream-json 双向
 * 通道），同时复用本项目已有的 ApprovalCoordinator + run 卡审批区。
 *
 * 架构：ClaudeRunner 是 workspace-lifetime 的薄包装，进程与协议细节在
 * ClaudeSession（src/runner/claude/session.ts，extends SpawningRunner 复用
 * pid 文件/killOrphan/Terminator/心跳/退出分发器机制）。每次 run() 委托
 * session：确保进程（可 --resume）→ 写 user 消息 → 消费事件直到本 turn result。
 */
```

### L23 · `const COMPACT_COMMAND = '/compact';`

```text
/**
 * Claude 内建压缩命令。stream-json 输入模式下该文本会被 CLI 本地拦截为
 * slash 命令（不会作为模型提示词转发），压缩 turn 以普通 result 收尾
 * （真实 claude 2.1.233 实测：小会话返回 "Not enough messages to compact."，
 * 有内容则返回摘要文本 + result success）。
 */
```

### L57 · `sessionReader: AgentSessionReader;`

```text
/**
     * 由组合根（`src/wiring/runners.ts`）注入，与 sessionReaderRegistry 里的**同一个**实例。
     * claude 不在此处自己 new：那会让 runner 反向依赖 session 层（runner ↔ session
     * 循环的一半）；其余 agent 从一开始就是注入的。
     */
```

### L103 · `async *run(message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent> {`

```text
/**
   * 每 turn 入口：委托 ClaudeSession（确保进程 → 写消息 → 消费到 result）。
   */
```

### L110 · `async *runCompact(_message: string, opts: SpawnOptions): AsyncGenerator<AgentEve`

```text
/**
   * 压缩当前会话：把 CLI 内建 `/compact` 命令作为一条 user 消息写入
   * stream-json 通道，复用 run() 的进程回收/长驻逻辑消费到 turn 终态。
   * bridge 通过鸭子类型（`'runCompact' in runner`）探测该能力，与 codex
   * app-server / kimi ACP 的 runCompact 契约一致。
   */
```

### L147 · `cleanupOnExit(): void {`

```text
/**
   * 进程级退出清理（SIGINT/SIGTERM/exit 分发器最终调 session.cleanupOnExit）。
   * 暴露为委托 seam 供测试直接触发；生产路径由注册到分发器的 session 触发。
   */
```

## src/runner/probe.ts

### L44 · `const cache = new TtlCache<AgentKind, boolean>(CACHE_TTL_MS);`

```text
/**
 * Module-level cache, survives across calls within the process. 键集就是
 * AgentKind（有界），因此不设条目上限；共享 `TtlCache` 与 session readers 同语义。
 */
```

### L50 · `async function probeOne(kind: AgentKind): Promise<boolean> {`

```text
/**
 * Probe a single agent's availability (pure PATH lookup; dsh has no CLI
 * binary and is always unavailable here).
 */
```

### L61 · `export async function probeAgentAvailability(kind: AgentKind): Promise<boolean> `

```text
/**
 * Probe a single agent, using cache when fresh.
 * Updates cache on completion.
 */
```

### L74 · `export async function probeAllAgents(): Promise<Map<AgentKind, boolean>> {`

```text
/**
 * Probe all agents concurrently.
 *
 * Concurrent (not sequential) because the lookup is a lightweight PATH scan
 * (<10 ms) with no CPU contention risk — unlike the previous `--help`
 * probes, which needed to run one-at-a-time to avoid starving each other
 * on resource-constrained devices.
 */
```

### L94 · `export function getCachedAvailability(kind: AgentKind): boolean | undefined {`

```text
/**
 * Synchronous cache read — returns cached availability if fresh,
 * or `undefined` if no fresh cache entry exists.
 * Used by synchronous code paths (e.g. buildConfigCard) that cannot await.
 */
```

## src/runner/codex/app-server/translator.ts

### L1 · `import type {`

```text
/**
 * CodexAppServerTranslator: translates protocol notifications and server
 * requests into AgentEvents.
 *
 * The translator is stateful per turn — it tracks the current turn's state,
 * accumulates deltas, and synthesizes the final ResultEvent when the turn
 * completes. Method names and parameter shapes follow the real Codex
 * app-server v2 protocol (see protocol-types.ts).
 */
```

### L103 · `function isContextWindowExceededError(error: {`

```text
/**
 * codex 的上下文窗口错误。`codexErrorInfo` 在 v2 wire 里是 internally tagged
 * enum（`{type:'contextWindowExceeded'}`），也兼容旧版直接给字符串的形态；
 * 老数据只有 message 时按 codex 原文兜底识别。
 */
```

### L129 · `function turnErrorMessage(`

```text
/**
 * 终态错误文案：窗口打满给出可操作的中文提示，其余错误保持上游原文。
 * 不改 subtype —— 该错误仍是 error 终态，普通 run 卡仍保留 Compact 入口。
 */
```

### L528 · `private reasoningByItem = new Map<string, { content: Map<number, string>; summar`

```text
/**
   * Reasoning content per item id: paragraphs keyed by `contentIndex`
   * (textDelta) plus the summary stream (summaryTextDelta). Each reasoning
   * item is isolated so interleaved items keep their own chronology.
   */
```

### L559 · `private lastSampling?: { last: UsageBreakdown; total: UsageBreakdown };`

```text
/**
   * 上一条被接受的采样（last + 会话累计 total）。codex 在 turn/压缩边界会把
   * 同一份用量重发一次，靠它识别并跳过。
   */
```

### L566 · `handleNotification(method: string, params: unknown): TranslatorEvent[] {`

```text
/**
   * Handle a notification from the server and return events.
   */
```

### L616 · `handleServerRequest(id: number | string, method: string, params: unknown): Trans`

```text
/**
   * Handle a server request (incoming JSON-RPC request from server, e.g. approval).
   */
```

### L638 · `private handleRequestUserInput(`

```text
/**
   * Codex AskUserQuestion：item/tool/requestUserInput → question 审批事件。
   * 问题 id 保留在 UserQuestion.id（回编时文本 → id 映射），options 为
   * null/空 → 自由文本题（空数组驱动卡片渲染输入框）；autoResolutionMs
   * 透传为 per-request 超时（coordinator 优先使用）。
   */
```

### L663 · `handleTurnCompleted(params?: TurnCompletedNotification['params']): TranslatorEve`

```text
/**
   * Synthesize a ResultEvent from the current turn state.
   * Called when the turn completes.
   */
```

### L674 · `getUsage(): { inputTokens: number; outputTokens: number } {`

```text
/**
   * Get the current usage stats.
   */
```

### L684 · `setOperationKind(kind: 'exec' | 'compact'): void {`

```text
/**
   * Set the operation kind (exec vs compact).
   */
```

### L867 · `private handleWarning(params: WarningNotification['params']): AgentEvent[] {`

```text
/**
   * warning 通知 → notice 事件（信息保真 运行期告警不再静默丢弃）。
   */
```

### L881 · `private handleModelRerouted(params: ModelReroutedNotification['params']): AgentE`

```text
/**
   * model/rerouted 通知 → notice 事件（模型重路由必须用户可见）。
   */
```

### L896 · `private handleTurnPlanUpdated(params: TurnPlanUpdatedNotification['params']): Ag`

```text
/**
   * turn/plan/updated 通知 → plan 事件（PlanStep[] 渲染为 markdown 清单）。
   * status 缺省或未知一律按 pending 处理（防御 wire 枚举漂移）。
   */
```

### L1134 · `private beginToolItem(`

```text
/**
   * 工具型 item 的 started 处理（commandExecution / webSearch / mcpToolCall /
   * dynamicToolCall 四个分支同形）：登记「已开始」锚点 + 记录工具身份 meta，
   * 再发一帧空的 turn_diff 把工具块按真实时序插进卡片。
   */
```

### L1241 · `function commandExecutionStatusToToolStatus(status?: string | null): 'ok' | 'err`

```text
/**
 * Map protocol commandExecution item.status to the card tool status.
 * 真实枚举值未在协议 schema 中约束；对已知失败语义做防御性映射，
 * 未知/空值一律视为成功（与旧行为一致）。
 */
```

### L1268 · `function normalizeCommandDecisions(list?: CommandExecutionApprovalDecision[] | n`

```text
/**
 * Normalize the real protocol decision list into canonical string keys plus
 * raw payloads for structured decisions (e.g. acceptWithExecpolicyAmendment).
 * Falls back to the legacy default when the server sends no list.
 */
```

## src/runner/codex/app-server/protocol-types.ts

### L1 · `export type {`

```text
/**
 * Codex App Server JSON-RPC Protocol Types
 *
 * Aligned with the real `codex app-server` protocol (v2, generated via
 * `codex app-server generate-json-schema --experimental`). Method names and
 * field names use the wire format exactly: camelCase paths for methods
 * (`item/agentMessage/delta`) and snake_case only where the server requires it
 * (e.g. permission profile fields).
 *
 * 本文件是上游 schema 的完整镜像，不是"用到什么抄什么"：少数导出类型当前没有
 * consumer，是有意保留（接新通知/新方法时不必回头重抄 schema）。静态扫描再报
 * "零引用导出类型"指的就是这一批，别据此删除。
 */
```

### L124 · `excludeTurns?: boolean;`

```text
/**
   * Skip full-history hydration. Without this, a paginated thread returns every
   * turn as one JSON line; long sessions exceed the transport's 10MB line
   * limit and the connection is dropped as `parse_error`. The bridge never
   * consumes `thread.turns` — history is reachable via `thread/turns/list`.
   */
```

### L610 · `interface ToolRequestUserInputOption {`

```text
/**
 * Codex AskUserQuestion（request_user_input）协议形状。
 * 来源：codex-rs/codex-rs/protocol/src/request_user_input.rs +
 * app-server-protocol v2/item.rs ToolRequestUserInput*（EXPERIMENTAL）。
 * isOther=true → 渲染层提供自定义答案输入；options 为 null/空 → 自由文本题。
 */
```

## src/runner/codex/app-server/runner.ts

### L1 · `import type { AgentKind } from '../../../agent-kinds.js';`

```text
/**
 * CodexAppServerRunner: workspace-lifetime runner using the Codex App Server
 * protocol (`codex app-server`, JSON-RPC over stdio).
 *
 * Flow per run: acquire persistent connection → thread/start or thread/resume
 * → turn/start → consume notifications (agent message deltas, approval server
 * requests, …) until turn/completed → synthesize ResultEvent.
 *
 * Shares the ConnectionBasedRunner base with kimi/opencode: same notification
 * queue + waitResolve pump, forceFinish/stopRequested semantics, turn idle
 * watchdog, and ConnectionLostError respawn-and-retry-once.
 */
```

### L49 · `appServerArgs?: string[];`

```text
/**
   * Args to spawn the app server with. Defaults to `['app-server', '--stdio']`,
   * prefixed with `-c model_provider=…` when `modelProvider` is set.
   */
```

### L69 · `function codexAppServerArgs(modelProvider?: string): string[] {`

```text
/**
 * Spawn args for `codex app-server`.
 *
 * codex resolves a turn's provider against the **process-level** default
 * (`~/.codex/config.toml` `model_provider`, or `-c` overrides), not against the
 * per-thread `modelProvider` we pass to `thread/start`. 0.166–0.173 compare the
 * two before every input and reject the run with `modelProviderMismatch` when
 * they differ (`check_thread_model_provider_for_input`), so a provider picked
 * in `/config` only works while both sides agree. Pinning the spawn-level
 * default to the same id keeps one source of truth, and `-c` is process-scoped
 * — it never rewrites the user's `~/.codex/config.toml`.
 */
```

### L89 · `function buildApprovalResponse(action: string, view: ApprovalView): { decision: `

```text
/**
 * Build the protocol response body for a command/file approval decision.
 * Structured decisions (acceptWithExecpolicyAmendment) carry the payload the
 * server originally offered; if it is missing, fall back to plain accept.
 */
```

### L111 · `function buildRequestUserInputResponse(`

```text
/**
 * 构造 request_user_input 响应。answer → 按问题 id 回编；decline/cancel →
 * 空 answers。answers 值与问题 options 无强校验（Codex 接受任意字符串，
 * 包括自由文本题的自定义答案）。
 */
```

### L167 · `const THREAD_CONFIG_DEFAULT_MODE_REQUEST_USER_INPUT = {`

```text
/**
 * Codex 官方 feature override（thread/start·resume 的 `config` 字段）：
 * 让 `request_user_input` 在 Default 协作模式下也可用，无需改 codex
 * config.toml。协议键与 openai/codex 的 feature registry 一致
 * （key `default_mode_request_user_input`），app-server 官方测试
 * （turn_start.rs）验证同一路径。
 */
```

### L281 · `private installTurnHooks(anchor: TurnAnchor<JsonRpcClient<InitializeResult>>): v`

```text
/**
   * Wire the acquired client's hooks into the turn dispatcher (anchor-guarded).
   * 代际锚点与 ACP/pi 同口径：连接按 workspace 缓存复用，旧 turn 迟到的通知 /
   * server request / onClose 不得进入新轮（此前 codex 缺这层守卫，属补齐漂移）。
   */
```

### L313 · `async *runCompact(_message: string, opts: SpawnOptions): AsyncGenerator<AgentEve`

```text
/**
   * Run a compact operation on the current thread.
   */
```

### L345 · `async respondApproval(requestId: number | string, response: unknown): Promise<vo`

```text
/**
   * Respond to an approval server request. `response` is the bridge
   * ApprovalAction (`{ action: 'accept' | 'accept_for_session' | 'decline' | 'cancel' }`).
   */
```

### L397 · `async updateApprovalMode(settings: {`

```text
/**
   * Unified approval-mode hot-update entry (called by the bridge via duck
   * typing on active runs). Codex's `thread/settings/update` applies the new
   * approval/sandbox policy to subsequent turns, even while the current turn
   * is still active. This lets `/config` take effect without waiting for this
   * workspace-lifetime runner to be recreated/evicted. Local fields are always
   * updated so `/status` reflects the new config immediately; if there is no
   * live thread, the next `thread/start`/`thread/resume` uses the new values
   * anyway.
   */
```

### L465 · `private buildResumeParams(threadId: string, cwd: string): ThreadResumeParams {`

```text
/**
   * `thread/resume` 必须排除全量历史：长会话的 full-history hydration 会把所有
   * turn 塞进单行 JSON（可达 10MB+），超过 transport 的单行上限后连接被判
   * parse_error，run 以 "transport closed" 失败，重拉进程重试仍会复现。桥从不
   * 消费 `thread.turns`，需要历史时改走 `thread/turns/list` 等分页接口。
   */
```

### L534 · `private handleNotification(method: string, params: unknown): void {`

```text
/**
   * Route one server notification into the current turn's translator.
   *
   * App-server 把已知线程的通知全部复用同一条 stdio 连接：agent 用
   * multi-agent v2 派生子 agent 后，子线程的 `turn/started`、`item/*`、
   * `turn/completed`、`thread/tokenUsage/updated` 会与本轮通知交错到达。
   * 一个 turn 只属于一个线程，因此外来线程的通知一律
   * 丢弃——否则子线程的 `turn/started` 会覆盖本轮 threadId，会话写回把子
   * 线程 id 当成顶层会话指针存盘（冷连接 `thread/resume` 直接报
   * "cannot resume an unloaded multi-agent v2 sub-agent"），且子线程的
   * `turn/completed` 会提前结束本轮 run、token 用量也会串台。
   */
```

## src/runner/dsh/daemon.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Global DSH Web Host lifecycle.
 *
 * One machine runs one DSH per `DSH_HOME`. lark-remote reuses an existing
 * process, or starts `dsh web` detached when none is running. The child is
 * deliberately independent: lark-remote exiting must not stop the shared DSH.
 *
 * Authentication is separate. DSH's `/api` and `/api/remote.mux` require a
 * signed browser cookie; lark-remote mints a v1 cookie from the durable
 * `client-connection/browser-session` secret in `$DSH_HOME/.credentials.yaml`,
 * so a DSH restart never needs a copied launch token.
 */
```

### L72 · `export function dshDaemonArgs(baseUrl: string): string[] {`

```text
/**
 * Build `dsh web` arguments for one managed base URL.
 *
 * `--host` takes one concrete IP literal, so `localhost` becomes 127.0.0.1.
 * The port is always explicit: a managed DSH must be reachable at the address
 * lark-remote probes, and `--port 0` would make rediscovery impossible.
 */
```

### L86 · `export class DshDaemon {`

```text
/**
 * One process-wide DSH resolver shared by the DSH runner and startup warmup.
 * Concurrent callers share one in-flight start.
 */
```

### L114 · `async ensure(): Promise<string> {`

```text
/**
   * Return a reachable DSH base URL, starting it when needed.
   *
   * A successful probe always wins. Only a genuinely unreachable loopback
   * address is started, so a DSH already running on the configured port is
   * never duplicated.
   */
```

### L254 · `protected async probe(baseUrl: string): Promise<boolean> {`

```text
/**
   * Probe the API prefix, not `/`: a listening server whose plugin tree has
   * not mounted yet answers 404 there, while a ready DSH answers 401 before
   * dispatch. Any other status still proves the listener is alive.
   *
   * This is process/HTTP liveness only. DSH 0.2.2 can answer `/api/` while
   * `sessionController` is still finishing its async `Service.init`; the
   * runner's `waitForSessionService()` is the business-level gate after
   * `ensure()`.
   */
```

### L277 · `protected spawnDaemon(baseUrl: string): SpawnedDaemon {`

```text
/**
   * Start one detached DSH. stdout is discarded because it carries the
   * tokenized startup URL; stderr goes to a 0600 log for failure diagnosis.
   */
```

## src/runner/dsh/translator.ts

### L1 · `import type { AgentEvent, ResultEvent } from '../types.js';`

```text
/**
 * DshTranslator — maps DSH SessionEvents to AgentEvents.
 *
 * Per-turn stateful: accumulates usage from assistant/message.usage records and
 * converts assistant/chunk deltas to assistant text/thinking events.
 *
 * Mapping (task spec + DSH SessionEventMap):
 *   assistant/chunk {chunk:{type:'text-delta',text}}     → assistant text (incremental)
 *   assistant/chunk {chunk:{type:'reasoning-delta',text}} → assistant thinking (incremental)
 *   assistant/message {usage?}                            → records usage (no event)
 *   turn/end {reason.kind}                                → result:
 *       completed → success; aborted/interrupted → interrupted;
 *       blocked/error/max-tokens → error (errorMessage carries the reason)
 *
 * Token accounting (ccusage 口径): DSH emits ONE usage per model
 * call (per step) — a tool-looping turn has several `assistant/message` events.
 * The result event therefore carries **the sum of the turn's samplings**, not the
 * last one (codex `token_count` has the same shape). `lastUsage` is kept only as
 * the message/stream watermark and as a fallback when no durable message usage
 * was persisted (e.g. an interrupted attempt).
 *
 * DSH TokenUsage: {inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?}
 *   → ResultEvent.usage: input_tokens/output_tokens/cache_read_tokens/
 *     cache_creation_tokens (cacheWrite = cache creation) + total_tokens sum.
 */
```

### L43 · `interface TurnState {`

```text
/**
 * 每个 DshTranslator 实例持有的一份可变 turn 状态。
 * 事件 handler 都是模块级命名函数、显式接收 state：决策点不堆在类方法里，
 * 也不存在 `this` 绑定丢失的风险。
 */
```

### L59 · `lastMessageText?: string;`

```text
/**
   * 本 turn 末条 durable assistant 消息的正文（**完整**、未截断）。
   *
   * live chunk 是逐 delta 拼接、会被状态层的 MAX_TEXT_CHARS 窗口截断；
   * durable `assistant/message` 一次就到齐全文。收 turn 时把它挂在 result 上，
   * 卡片才能渲染完整回答。
   */
```

### L80 · `function recordMessageUsage(state: TurnState, usage: DshTokenUsage): void {`

```text
/**
 * Record durable per-step usage — the accumulation source. assistant/message
 * carries exactly one usage per model call and is seq-deduped by the client,
 * so summing it gives the turn total without double counting.
 */
```

### L94 · `function recordStreamUsage(state: TurnState, usage: DshTokenUsage): void {`

```text
/**
 * Record a live usage chunk. Never summed: the same step also arrives as a
 * durable assistant/message.usage, so summing both would double count. It only
 * refreshes the watermark and covers a turn whose messages never persisted.
 */
```

### L304 · `function parseToolArguments(raw: unknown): unknown {`

```text
/**
 * Parse a `tool/call.arguments` payload (a JSON string on the wire) into the
 * object shape the card renderer consumes. Non-JSON arguments (a truncated or
 * provider-mangled payload) are kept verbatim so the header can still show
 * something instead of silently rendering an empty summary.
 */
```

### L321 · `function messageText(message: unknown): string {`

```text
/**
 * 取 `assistant/message.message.content` 里的正文（type==='text' 的块）。
 *
 * 只收 text 块：reasoning 走独立面板（且另有 4000 字符窗口），tool-call 由
 * `tool/call` 事件承载。块之间直接拼接、不插分隔符——同一条消息里的多个 text
 * 块本来就是一段连续回答。
 */
```

### L340 · `function toolResultText(content: unknown, error?: unknown): string {`

```text
/**
 * Flatten a `tool/result.message.content` block list into display text.
 *
 * DSH content is a block array (`{type:'text',text}` / `{type:'image',...}`),
 * the same shape the LLM sees. Images collapse to a marker: the card cannot
 * render them and the raw base64 would blow the byte budget.
 */
```

## src/runner/dsh/errors.ts

### L13 · `export function isDshTransientAvailabilityError(error: unknown): error is DshErr`

```text
/**
 * DSH 启动期的可重试失败：端点已经存在，但它的 service/context 还在激活
 * （0.2.2 的 HTTP 层先于异步 Service.init 就绪），或宿主启动期的传输/5xx
 * 失败。
 *
 * gateway code 只认 `service-unavailable` / `context-unavailable`，不认
 * `gateway/invocation-unavailable` / `definition-unavailable`：后者可能
 * 意味着旧宿主根本不提供该端点。调用方拿到未知错误必须放行，不能让就绪
 * 探测把旧宿主挡在门外。
 */
```

## src/runner/dsh/approval.ts

### L1 · `import { getLogger } from '../../logger/index.js';`

```text
/**
 * Correlate DSH's durable approval audit with its live answer waterfall.
 *
 * `session/follow` carries `approval/asked` / `approval/decided`; `$events`
 * carries the answerable `approval/request` waterfall. The audit id is the
 * stable identity shown on the Feishu card; the waterfall contributes the
 * ephemeral `eventId` + `clientId` needed to answer it. Both are correlated by
 * `callId`, with an order-independent pairing so either transport may arrive
 * first.
 */
```

### L199 · `async waitForBinding(`

```text
/**
   * Wait for a waterfall to arrive after the audit card was rendered. The
   * audit is appended before the waterfall is dispatched, so this window is
   * normally tiny; the bound keeps a fast button click from failing.
   */
```

## src/runner/dsh/exit-cancel.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Synchronous `session/cancel` for the process-exit path.
 *
 * A DSH turn does not live in a local child process: it runs inside the shared
 * `dsh web` host (`DshDaemon`). So the usual "kill my spawned child" exit
 * cleanup does nothing for it, and a bridge that exits mid-turn leaves the
 * turn running with no subscriber — an orphan turn that keeps consuming tokens
 * and mutating the workspace invisibly, potentially for hours after the bridge
 * died.
 *
 * `process.on('exit')` cannot await, so this path uses the same synchronous
 * curl transport the session reader already uses: bounded by `timeoutMs` and
 * never throws.
 */
```

## src/runner/dsh/mux-stream.ts

### L57 · `function describeSocketError(event: unknown): string | undefined {`

```text
/**
 * onerror 的事件对象在 ws 实现之间形态不一（{message} / {error} / {type}）。
 * 尽力取出可读描述；取不到就不追加，别拿 '[object Object]' 充数。
 */
```

## src/runner/dsh/client.ts

### L187 · `const DEFAULT_SERVICE_READY_TIMEOUT_MS = 30_000;`

```text
/**
 * session 服务就绪探测的默认预算。
 *
 * 0.2.2 的 HTTP/gateway 先于 `sessionController` 的异步 Service.init 就绪；
 * daemon 的端口探针看到的是「HTTP 已响应」，不是「session RPC 可用」。
 * 这段等待发生在 run 启动、任何 prompt 入队之前，宁可多等几秒也不能把
 * 启动竞态误报成 provider 配置错误。
 */
```

### L201 · `const DEFAULT_STREAM_DISCONNECT_TIMEOUT_MS = 90_000;`

```text
/**
 * run 期间 session/follow 连续断开的上限。超过后以明确错误终止本轮，
 * 而不是像 0.2.2 升级那次一样挂 39 分钟等 idle 看门狗。
 *
 * 只统计「已断开且重连失败」的时间；连接正常但模型长时间不出帧不算。
 */
```

### L218 · `export function reconnectBackoffMs(attempt: number): number {`

```text
/**
 * 第 `attempt` 次重连（0 起）前的等待时长：200ms 起指数翻倍，封顶 5s。
 * attempt 在收到任何一帧数据后归零（连接恢复即恢复正常节奏）。
 */
```

### L227 · `const GOAL_ACTIVATION_PROBE_TIMEOUT_MS = 1_500;`

```text
/**
 * `goals/get` 的探测预算。
 *
 * 它只是给 goal 状态补一维进程内 activation：宿主侧是一次内存读，正常毫秒级；
 * 慢或不可用时留空（渲染层按"可能续跑"保守处理），不能拖住 run 的启动/收尾。
 */
```

### L250 · `const IN_TURN_EVENT_TYPES = new Set([`

```text
/**
 * 只在 turn 内部落盘的会话事件类型：看到它们说明 turn 还没结束。
 * 名单刻意保守——`user/message`（压缩 checkpoint 会以 turn:null 落盘）、
 * `job/*`（后台任务可在 turn 外结算）、`turn/end`、`command/*` 等都不算，
 * 判不出来时宁可放行，让 DSH 自己拒绝。
 */
```

### L267 · `function inboxItemsOf(values: Record<string, unknown>): DshInboxItem[] {`

```text
/**
 * Parse the `inbox` projection into the pending items this repo consumes.
 *
 * The projection's items are wire data (typed `{}` by the server schema); keep
 * this defensive: one malformed row must not hide the others.
 */
```

### L302 · `function projectionChangesOf(frame: {`

```text
/**
 * 一帧 `session/control` projection 展开成逐 key 变更。
 *
 * 0.2.2 起宿主把同一次提交里变更的多个 key 合成一帧
 * `{type:'projection', sessionId, seq, changes:[{key,val}]}`；0.2.1 及更早是
 * 一帧一个 key（`{sessionId, key, value, seq}`）。两种形态都收：只认旧形态时
 * 所有增量帧都被静默丢掉，卡片停在订阅瞬间的 baseline（新会话就是「0 步」，
 * 首个 usage 采样之前也没有上下文百分比）。
 */
```

### L616 · `token?: string;`

```text
/**
   * Optional DSH Web launch token. Accepts either the bare token or the full
   * URL printed by `dsh web` (the `token` query parameter is extracted).
   */
```

### L621 · `credentialsFile?: string;`

```text
/**
   * DSH credentials file containing the durable browser-session signing
   * secret. Defaults to `$DSH_HOME/.credentials.yaml` or
   * `~/.dsh/.credentials.yaml`. When readable, this is preferred over the
   * per-process launch token and survives `dsh web` restarts.
   */
```

### L636 · `requestTimeoutMs?: number;`

```text
/**
   * Unary request timeout. DSH accepts the HTTP connection but may never answer
   * (e.g. a stuck `session/prompt`); without a timeout the run generator stays
   * parked in `await unary()` forever, so /stop and the idle watchdog cannot
   * release the bridge's workspace queue.
   */
```

### L643 · `streamDisconnectTimeoutMs?: number;`

```text
/**
   * Live `sessionEvents` streams fail after this long of continuous disconnect
   * (measured from the first failed reconnect, reset by any received frame).
   * 0 disables. A connected-but-silent model turn is not affected.
   */
```

### L681 · `private async authCookie(force = false, signal?: AbortSignal): Promise<string | `

```text
/**
   * Resolve a DSH browser cookie. The durable credentials file is re-read only
   * when its (mtime, size) fingerprint changes — an unchanged file reuses the
   * cached secret, so a rotated signing secret is still picked up without
   * restarting lark-remote while steady-state requests cost a single `stat`
   * instead of stat+read+YAML.parse. Token bootstrap remains a fallback for
   * hosts without that file; unlike `/connect`, the index handshake mints a v1
   * cookie that DSH accepts for API and WebSocket requests across its own
   * restarts.
   */
```

### L739 · `private async cookieFromCredentials(): Promise<string | undefined> {`

```text
/**
   * Mint a v1 browser cookie from DSH's durable signing secret.
   *
   * secret 走 (mtime, size) 指纹缓存：凭据文件由 DSH 独占写入（轮换 = 重写文件
   * → mtime 必变 → 下次调用自动重读），命中时省掉 read + YAML.parse。一次 run
   * 的几十上百个 unary + mux（重）连原本每次都要完整读盘解析，现在各付一次 stat。
   */
```

### L784 · `async unary(`

```text
/**
   * Perform a unary POST and return the ok value; throws DshError on failure.
   *
   * `signal` aborts the request when the run is stopped; a timeout (default
   * `requestTimeoutMs`) guards against a server that accepted the connection
   * but never answers. Both are composed into the request's AbortSignal.
   */
```

### L935 · `async waitForSessionService(`

```text
/**
   * Wait until the Host accepts session RPCs.
   *
   * 0.2.2 mounts the HTTP gateway before `sessionController` finishes its
   * asynchronous `Service.init`: `/api/` is already authenticated while
   * `session/*` calls still answer `gateway/service-unavailable`. The daemon
   * probe only proves HTTP liveness, so the first session RPC must be gated on
   * this business-level probe instead.
   *
   * Compatibility: retry only errors that prove the endpoint exists but its
   * service/context is still starting (or a boot-time transport/timeout/5xx
   * failure). Any other failure is inconclusive — log and proceed — so an
   * older Host is never blocked by a probe it does not implement.
   */
```

### L1022 · `async executeCommand(`

```text
/**
   * Execute one slash command against a session (commands/execute).
   *
   * This is the only way to run a DSH command: `session/prompt` turns the text
   * into an ordinary user message and never routes it through the command
   * registry, so `/compact` sent as a prompt would just be model input.
   *
   * The RPC settles when the handler settles, not when it is accepted: DSH's
   * `/compact` waits for the compaction to finish. Callers therefore must pass
   * an explicit `timeoutMs` (0 = no unary budget) and rely on their own
   * cancellation/watchdog instead of the 60s default.
   */
```

### L1084 · `async latestEventSeq(`

```text
/**
   * Return the highest event `seq` currently persisted for the session.
   *
   * `session/projections` is the unary watermark (the old `session.history`
   * high-water scan is gone in 0.2.x). The caller snapshots this before
   * `session/prompt` so a follow snapshot can skip already-completed turns.
   */
```

### L1118 · `async projectionSnapshot(`

```text
/**
   * Read the session's exact projection values.
   *
   * Returns `null` when the host has no projections for the session (e.g. it was
   * deleted). A failed unary still throws — callers that only need a
   * best-effort probe catch it themselves.
   */
```

### L1143 · `async goalState(`

```text
/**
   * Read the session's current goal (authoritative at call time).
   *
   * 收尾判定必须用宿主状态：本轮 turn 结束不代表任务结束——goal 仍 active 且
   * armed 时 driver 会在 quiescence 立刻起下一轮。`known:false` 表示读不到，
   * 调用方不得据此断言"已完成"（探测失败降级为收尾，正是"任务还在跑却写完成"
   * 的来源）。
   *
   * `phase` 来自 durable 投影，`activation` 来自 `goals/get`（进程内状态，投影
   * 故意不持久化）：宿主重启、`/stop`、agent error 之后 goal 仍是 active 但
   * disarmed，driver 不再起轮——这种卡片的会话是空闲的，Compact 必须可用。
   * activation 读不到时留空（调用方按"可能续跑"保守处理），不影响 known。
   */
```

### L1183 · `private async goalActivation(`

```text
/**
   * Best-effort read of the process-local goal activation.
   *
   * `goals/get` 是 agent 维度的实时视图；agent 不在线（run 已收尾、宿主刚
   * 重启）时会失败。这里返回 undefined 表示"读不到"，绝不让它把整个 goal
   * 探测降级成 unknown——phase 仍是权威的。
   */
```

### L1217 · `async findPendingPrompt(`

```text
/**
   * Find this run's prompt if it is still sitting in the host's inbox.
   *
   * DSH 的 prompt 受理后先进入 inbox，被 turn 取走（claim）就不再出现；停止
   * 时用它区分“还没开始 → 可以从队列里撤掉”和“已经在跑 → 只能 cancel”。
   * `source.rpcId` 是 `session/prompt` 的 requestId，归属不会认错。
   */
```

### L1342 · `private async *muxStream(`

```text
/**
   * One logical stream over `/api/remote.mux`. The WebSocket must carry the
   * same auth cookie as unary calls. Ends on the server's `end` frame, socket
   * close, error, or `signal` abort.
   */
```

### L1380 · `async *approvalEvents(`

```text
/**
   * Consume the Gateway-owned `$events` stream. The stream is owner-only and
   * answer-capable; each waterfall for another session is delegated with
   * `next` so a different lark-remote workspace cannot park it.
   */
```

### L1450 · `async *sessionEvents(`

```text
/**
   * Per-session subscription: yields session events, assistant stream chunks
   * and approval notices for `sessionId`, auto-reconnecting on stream
   * drop/error and replaying the follow snapshot (dedup by seq). Terminates on
   * the run's own turn/end or `signal` abort.
   *
   * `promptRequestId` binds the stream to this run's prompt. `mode:'queue'`
   * prompts are accepted while the agent is mid-turn and start a turn only
   * later, so the first `turn/end` after `initialSeq` can belong to that OTHER
   * turn. Everything recorded before the prompt's own durable `user/message`
   * (whose source echoes the request id as `rpcId`) is foreign: dropping it
   * keeps the card "running" until this run's turn actually finishes.
   */
```

### L1542 · `async replaySnapshotGap(`

```text
/**
   * 快照缺口回填（经 DSH 源码验证后实现）。
   *
   * follow 开场快照按**消息**截取：host 的 paginate 只数 user/assistant
   * message（工具事件随所在消息组搭车进快照，不占预算），`maxMessages` 内
   * 装不下的更早前缀被截掉并以 `hasMore: true` 标记。断连期间积压超过
   * FOLLOW_MAX_MESSAGES 条消息时，`lastSeq` 与快照起点之间的缺口若不补，
   * 这些事件对本次 follow 永久缺失（卡片丢中段工具行；seq 去重只防重放
   * 不补缺）。`session/page` 的 `throughSeq` 游标正是服务端为此设计的回填
   * 通道——从缺口尾部向前翻页直到盖住 lastSeq、翻到日志头或达到页数上限。
   *
   * best-effort：翻页失败保留已取回的部分（缺口剩余与旧行为一致地丢失，
   * 但只发生在超出 BACKFILL_MAX_PAGES×PAGE_MESSAGES 条消息的极端断连）。
   * 返回 seq 升序的完整回放序列（回填 + 快照记录；与 lastSeq 重叠的条目
   * 由回放循环的 seq 去重兜住）。
   */
```

### L1604 · `async *controlFrames(signal: AbortSignal): AsyncGenerator<DshProjectionItem> {`

```text
/**
   * Host-wide live projection stream (`session/control`).
   *
   * 一份 baseline（当前所有活跃 session 的完整投影值）+ 之后每个投影的变化帧。
   * 调用方按 sessionId 过滤：这是 DSH 上唯一"服务端变一次推一次"的通道，
   * 不需要轮询 `session/projections`。
   *
   * 失败必须降级为"没有状态条"，不能影响 run：控制流是增强通道，断了运行
   * 照常（异常在此吞掉并记日志，不向 merge 抛）。
   */
```

### L1678 · `async jobRows(`

```text
/**
   * One session's current background-job roster (snapshot).
   *
   * "此刻有哪些任务在跑"只需要第一帧：文档明确首帧就是当前真相，取到即断开，
   * 不长期持有连接。失败返回 undefined（与"没有任务"区分）：拿不到就别在卡片
   * 上写"0 个后台任务"。
   */
```

### L1725 · `export function dshQuestionsOf(request: Record<string, unknown>): DshQuestion[] `

```text
/**
 * Read the questions of one `user-questions/request` waterfall.
 *
 * Returns undefined when the batch cannot be answered through the Feishu card:
 * malformed fields, or duplicate question texts — the approval coordinator
 * keys answers by question text, so duplicates would answer the wrong one.
 * The caller delegates such a batch back to the DSH Web UI.
 */
```

### L1792 · `export function isTimedQuestionRequest(request: Record<string, unknown>): boolea`

```text
/**
 * True for a timed (`askTimed`) request — `wait.timed` in the projected payload.
 *
 * Timed asks settle at their own foreground deadline and then close the
 * waterfall, so an answer sent outside that window can never land. Such a
 * request belongs to the client that claims the wait (`attachWait`) and renders
 * its countdown, i.e. the DSH Web UI; the card must not offer answers that expire
 * silently on the server side.
 */
```

## src/runner/dsh/catalog-probe.ts

### L1 · `import type {`

```text
/**
 * DSH 服务端目录探测（/config 卡片动态清单用）。
 *
 * 接口只声明卡片预取需要的三个 RPC 方法；具体传输客户端的构造（含 token
 * 解析路径）收在本模块——router 只依赖接口，不持有 DshClient。
 */
```

## src/runner/dsh/runner.ts

### L1 · `import type { AgentSessionReader } from '../../session-contract.js';`

```text
/**
 * DshRunner — workspace-lifetime runner bridging to the DSH Web Host
 * (DeepSeek Harness) over plain HTTP. No local subprocess is spawned.
 *
 * Flow per run: session/create(cwd) (when no sessionId) → model/permission
 * alignment → synthetic system/init (DSH has no init event) → session/prompt
 * (mode:'queue') → consume `session/follow` + `$events` until turn/end.
 * While the session goal is armed the run keeps following the host-driven
 * next rounds (same card); the terminal result is emitted only when the goal
 * stops or stops advancing.
 *
 * stop() → session/cancel + abort the mux subscription. killOrphan is a no-op
 * (no local process); registerExitHandlers cancels the in-flight turn
 * synchronously on process exit, because the turn lives in the shared host and
 * would otherwise keep running with no subscriber. DSH approvals are
 * two-channel: durable `approval/asked` / `approval/decided` drive the Feishu
 * card, while the answerable `$events` waterfall supplies eventId/clientId.
 * `ask_user_question` prompts arrive only as a `user-questions/request`
 * waterfall (no durable event); they are rendered as a `kind:'question'`
 * approval on the same card. If `$events` is unavailable, the runner falls
 * back to the Web UI prompt.
 */
```

### L64 · `const DSH_MODEL_PROVIDER = 'deepseek-official';`

```text
/**
 * Legacy provider for configs written before `agents.dsh.provider` existed.
 * New configs pin the provider explicitly; the card reads the live catalog.
 */
```

### L73 · `const DSH_QUESTION_TIMEOUT_MS = 30 * 60 * 1000;`

```text
/**
 * 飞书提问卡的有效窗口。
 *
 * DSH 的 legacy `ask_user_question` 会无限等待（`timed:false`），Web UI 那侧
 * 也一直在等。飞书卡超时后只把这一路的应答权交回（outcome `next`），不取消
 * turn，所以窗口比审批默认的 5 分钟给得宽：用户通常要先读完上一条长回答。
 * 超时后问题仍可在 DSH Web UI 回答；之后由 idle 看门狗兜底（默认 15 分钟
 * 静默，见 `config.idle.watchdogMinutes`，等待提问期间暂停计时）。
 */
```

### L84 · `function isCardMultiSelect(question: DshQuestion): boolean {`

```text
/**
 * 卡片上实际生效的多选语义：无选项的 multiSelect 没有可勾内容，共享渲染层把它
 * 当自由文本题，coordinator 的 answerCustom 又拒绝 multiSelect——所以按单选处理，
 * 视图与答案编码必须用同一个判定，否则会编码出错答案。
 */
```

### L93 · `function buildQuestionAnswers(questions: DshQuestion[], response: unknown): DshQ`

```text
/**
 * 把 coordinator 回传的「问题文本 → 答案」映射成 DSH 的 `{id, selected,
 * custom}` 批次。
 *
 * 契约见 `UserQuestion`：答案按问题文本回传；本函数按 id 回编。单选且文本
 * 不等于任何选项 label 时，按 DSH Web UI 的语义记为自由答案（`selected: []`
 * + `custom`）。
 */
```

### L155 · `inflightPath?: string;`

```text
/**
   * 在途 prompt 的持久化记录文件（启动对账用）。省略 = 不记录（测试、临时实例）。
   */
```

### L159 · `goalQuiescenceMs?: number;`

```text
/**
   * goal 轮次之间的静默窗口（ms）。turn/end 后 driver 正常在毫秒级起下一轮；
   * 窗口内没有新的 turn/start 就收尾，避免 armed goal 卡住整个 run。
   */
```

### L164 · `serviceReadyTimeoutMs?: number;`

```text
/**
   * 等待 DSH session 服务激活的上限（ms）；0 关闭。生产取 `dsh.startTimeoutMs`。
   * 只在注入了 daemon 时生效：daemon 是共享宿主的生产路径，测试里的 fake
   * host 默认已就绪。
   */
```

### L186 · `const GOAL_PROBE_TIMEOUT_MS = 5_000;`

```text
/**
 * goal 探测的预算。goal 是"增强信息"：读不到就按没有（known:false）继续跑，
 * 但绝不允许一次慢投影把整个 run 的启动/收尾拖住。
 */
```

### L191 · `const DEFAULT_GOAL_QUIESCENCE_MS = 10_000;`

```text
/**
 * 一轮结束后等待 goal 下一轮启动的静默窗口。
 *
 * DSH 的 goal-round-driver 在 turn/end 后毫秒级起下一轮；等不到就说明 driver
 * 没在续跑（disarmed 但读不到 activation、或宿主异常），必须收尾。
 */
```

### L270 · `function attachContextLimit(ev: AgentEvent, limit: number | undefined): AgentEve`

```text
/**
 * Attach the context window to the result usage.
 *
 * DSH 的会话读取端只产出占用、不产出窗口上限，终态卡因此只能显示绝对量；
 * 控制流拿到的 `contextWindow` 是唯一的百分比来源。已有上限（未来 DSH 自带）
 * 时不覆盖。
 */
```

### L296 · `function interruptedResult(sessionId: string): ResultEvent {`

```text
/**
 * 用户 stop 的终态结果（run() 的 5 个中止点各 yield 同一形状）。
 *
 * 必须 yield result 而不是裸 return：调用方靠 result 收尾 run 卡，否则卡片
 * 停留在「运行中」（见 run() 内 startup abort 注释）。
 */
```

### L326 · `type GoalRoundOutcome =`

```text
/**
 * 一轮 goal follow 的收束方式（runGoalRound 各出口；见各分支注释）。
 * continue 之外的出口都结束 run：stream-error / quiescence-* / goal-complete
 * 已产出或不需要终态（terminalEmitted=true），abort / no-result 交给 run()
 * 的收尾兜底按 abort 语义产出终态（terminalEmitted=false）。
 */
```

### L347 · `function goalCanContinue(goal: GoalState): boolean {`

```text
/**
 * 一轮结束后是否继续跟随 goal 的下一轮。
 *
 * `known=false`（读不到）不能当成"没有目标"，但也不能让所有普通 run 都多等
 * 一个静默窗口：只有已经观测到 active 目标时才继续等下一轮；从未观测到目标
 * 时按既有行为收尾（卡片写「目标未确认」，不冻结整个桥）。
 */
```

### L482 · `readonly lifetime = 'workspace' as const;`

```text
/**
   * Session identity lives in the DSH Web Host (server-side), not in a local
   * process, so a finished run is still addressable — the same property the
   * bridge uses before recording a run as compactable. Without it the Compact
   * button renders (capability is declared) but every click answers
   * 「该任务已结束或不属于当前会话」.
   */
```

### L510 · `private pendingStopGate: Promise<void> | null = null;`

```text
/**
   * Releases the next run's prompt only after this stop's withdraw/cancel has
   * been applied. Aborting the local mux lets the queue advance immediately;
   * without the gate the successor's prompt can reach the host before the
   * cancel, and a session-scoped cancel would then hit the *new* turn.
   */
```

### L520 · `private readonly alignedSessions = new Set<string>();`

```text
/**
   * 已对齐模型的 session 集合：同一 session 二次 run 不再重发 selectModel
   * （session/selectModel 会写服务端全局默认，每次 run 都写是写放大）。
   * configuredModel / configuredProvider 在实例生命周期内不变（/config 改动
   * 会 clearRunners 重建实例），故「每 session 对齐一次」足以覆盖配置变化。
   */
```

### L531 · `private readonly pendingQuestions = new Map<`

```text
/**
   * eventId → 待回答的 DSH `ask_user_question` waterfall。
   *
   * 提问没有 durable 审计事件，eventId 本身就是卡片 requestId；这里保存应答
   * 所需的 clientId 与题面（DSH 回编按题目 id）。每轮 run 清空。
   */
```

### L603 · `private async resolveModelSelection(signal: AbortSignal): Promise<DshModelSelect`

```text
/**
   * Resolve the configured provider/model pair.
   *
   * A model-only config keeps the legacy `deepseek-official` route, so
   * existing configs behave exactly as before. A provider-only config asks
   * the live catalog for that provider's default (or first) model.
   */
```

### L648 · `private async acquireSessionId(cwd: string, signal: AbortSignal): Promise<string`

```text
/**
   * 新建 DSH session 并取回 sessionId；run 在挂起期间被 stop 时返回 undefined。
   *
   * 红线：不把 run 的 abort signal 直接交给 create —— abort 掉请求会丢掉刚创建的
   * sessionId，服务端若已完成创建就留下一个无法 cancel 的孤儿 session。改为 abort
   * 时立即放行 run（队列不被挂起），create 后台落定后再补 cancel。
   */
```

### L791 · `private async *ensureStartupSession(`

```text
/**
   * 启动阶段（run 的第一段）：宿主就绪守护（daemon.ensure + 业务级
   * waitForSessionService）→ session 获取 → 启动期 abort 检查 → yield init。
   *
   * 返回 sessionId；返回 null 表示启动期已被 stop 收尾（interrupted result
   * 已在本段内 yield），调用方直接结束本 run。
   */
```

### L942 · `private async *runGoalRound(`

```text
/**
   * 消费一轮 turn（goal 轮次循环的单轮体，原 run() 的 while 循环体）：
   * roundAbort 与主 stop 联动、quiescence 超时计时（仅 continuation 轮）、
   * 流错误三分支（rethrow / 静默收尾 / error result）、轮后四出口检查。
   */
```

### L1013 · `private armRoundAbort(`

```text
/**
   * 本轮自己的 abort 控制器：主 stop 与 quiescence 超时都能打断它，但只有
   * quiescence 超时会走「正常收尾」，主 stop 仍走 interrupted。计时只在
   * continuation 轮武装，首个 turn/start 到达即解除。
   */
```

### L1191 · `private async withReadinessRetry<T>(`

```text
/**
   * 只重试「宿主仍在启动」的瞬时失败；provider/model、命令语义错误保持
   * 单次失败。对齐调用都是幂等的（selectModel 写同一选择、/permission 同一
   * preset），重试不会产生额外副作用。
   */
```

### L1225 · `private async *runTurn(`

```text
/**
   * Consume one turn from both transports. `session/follow` owns transcript
   * events; `$events` owns the answerable approval waterfall. The merged
   * stream keeps either transport from starving the other.
   *
   * `initialSeq` is the watermark to resume from. The first call passes the
   * prompt's water mark; goal-continuation rounds pass the previous turn's
   * last durable seq and no promptRequestId (the host, not a prompt, started
   * that turn).
   *
   * 事件源分派：projection（goal + 状态条）→ handleProjectionItem；
   * $events waterfall（审批/提问）→ handleApprovalWaterfallItem；
   * assistant-stream 直转发（translator 持有本 turn 的 usage 累计状态）；
   * session/follow 事件 → handleSessionEvent（含 result 收尾的 jobs + goal 复核）。
   */
```

### L1346 · `private handleProjectionItem(`

```text
/**
   * 事件源 handler：Host-wide 投影（goal + 状态条）。
   * 返回要回放的事件（可能为空——未变化/非本 session 的帧不产事件）。
   */
```

### L1376 · `private handleApprovalWaterfallItem(`

```text
/**
   * 事件源 handler：$events 审批/提问 waterfall（channel 状态、审批 waterfall
   * 登记、提问卡、cancel 回流、审批卡）。
   * 返回要回放的事件；channel 状态类帧（ready/unavailable/request）只改内部
   * 状态、不产事件。
   */
```

### L1482 · `async collectBackgroundJobs(sessionId: string, signal: AbortSignal): Promise<Age`

```text
/**
   * 收尾时仍在跑的后台任务。
   *
   * 只保留非终态（running/stopping）：已完成的任务由 agent 自己的 output 呈
   * 现，卡片列出来只会误导"还没跑完"。`job/list` 拿不到时返回空数组——没有
   * 任务列表不等于有任务在跑。
   */
```

### L1508 · `async *watchJobs(`

```text
/**
   * 订阅本 session 的后台任务名单（跨 turn 生命周期）。
   *
   * 卡片收尾后仍要靠它把「任务结束了」推给用户：run 的事件流在 result 就关了，
   * 而后台任务可能再跑半小时。名单是整份替换，消费方自己做 diff。
   */
```

### L1576 · `async respondApproval(requestId: number | string, response: unknown): Promise<vo`

```text
/**
   * Answer one DSH approval or `ask_user_question` prompt.
   *
   * Approvals: `accept` / `decline` are the only user decisions exposed by the
   * DSH Web UI; `cancel` stops the turn through session/cancel.
   *
   * Questions: `answer` / `decline`（跳过回答）resolve the `user-questions/request`
   * waterfall with an answer batch; `cancel`（飞书卡超时）只把这一路交回
   * `next`，让 DSH Web UI 仍可回答，不取消 turn。
   */
```

### L1697 · `private buildQuestionRequested(`

```text
/**
   * Render one `user-questions/request` waterfall as a `kind:'question'`
   * approval area. The card renderer is agent-agnostic: it draws options,
   * the Other input, multi-select submit and skip from this view alone.
   */
```

### L1770 · `async *runCompact(_message: string, opts: SpawnOptions): AsyncGenerator<AgentEve`

```text
/**
   * Compact the session through DSH's `/compact` command.
   *
   * Commands are a separate RPC from turns (`commands/execute`, idle-only), so
   * this never prompts the model and never waits for a `turn/end`: the RPC
   * itself settles when the compaction finishes, which is why the unary budget
   * is disabled here (stop + the idle watchdog bound it instead). DSH reports
   * expected refusals (busy / nothing to compact / summary failure) as
   * `kind:'error'` values rather than RPC errors — those must become an error
   * result, not a success card.
   */
```

### L1900 · `private async awaitOrAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise`

```text
/**
   * Resolve with the promise's value, or `undefined` as soon as `signal` aborts.
   * The underlying promise keeps running (its own timeout still applies) — the
   * caller decides what to do with a late settlement.
   */
```

### L2192 · `private async findPendingPromptWithin(`

```text
/**
   * Locate this run's unclaimed prompt.
   *
   * An already-admitted prompt is visible immediately. A request still in
   * flight can be admitted after stop aborted it, so poll the inbox briefly —
   * that is the only client-side protection against a late orphan turn.
   */
```

### L2227 · `private async withdrawPendingPromptAfterCancel(`

```text
/**
   * cancel 确认 closed 后的收尾：cancel 是 keepInbox，prompt 可能仍在 inbox。
   * 在则撤回（防被下一个 turn 隐形认领），确认不在（已被本 turn 消费）或
   * 撤回成功才清 inflight 标记；探测/撤回失败保留标记，交给下次启动的
   * reconcile（findPendingPrompt 落空即自然清除，无副作用）。
   */
```

### L2327 · `registerExitHandlers(): void {`

```text
/**
   * 退出前取消在途 turn。
   *
   * turn 跑在常驻共享的 `dsh web` host 里，不在本进程的子进程树上；所以
   * "杀自己的子进程"这套退出清理对它无效，桥接一退出，turn 继续无人接收地跑
   * （孤儿 turn 在桥接死后可能再跑数小时）。
   * 这里复用进程级退出分发器，用同步 curl 发一次 `session/cancel`。
   */
```

## src/runner/dsh/merge.ts

### L1 · `interface MergeAsyncOptions {`

```text
/**
 * Merge independent async iterables into one consumer stream.
 *
 * DSH delivers a turn over `session/follow` and approvals over `$events`.
 * Both must feed one runner loop without assuming which transport emits first.
 * Source failures are rethrown to the consumer; normal source completion does
 * not end the merged stream until every source has completed.
 */
```

## src/runner/dsh/inflight.ts

### L121 · `export async function reconcileInflightDshRuns(`

```text
/**
 * Reconcile entries left by a previous process.
 *
 * Only entries for the currently configured host are considered; entries for
 * another host are kept untouched. On a transport failure the remaining
 * entries are left in the file so a later startup can retry.
 */
```

## src/runner/bash/runner.ts

### L81 · `export class BashProcessRunner implements BashRunner {`

```text
/**
 * Lightweight bash executor for `!` commands.
 * Spawns `bash -c "<command>"` and yields stdout/stderr/exit as events.
 *
 * Output streaming is event-driven: the run loop races the next stdout/stderr
 * `data` event against process `exit`/`error`, so it wakes instantly on either
 * (no `setTimeout` busy-wait polling). This drops exit latency from ~100ms
 * (the previous poll granularity) to ~0 and avoids periodic CPU wakeups while
 * a long command produces no output. Each stream has a single `data` handler
 * that logs, enqueues, and wakes the loop.
 */
```

### L94 · `private readonly queueHighWater: number;`

```text
/**
   * 背压高水位/低水位（层④，参照 jsonl-stream.ts 的 pauseThreshold/
   * resumeThreshold）。stdout/stderr 队列超过高水位时 pause 流（内存有界），
   * 消费者 drain 到低水位后 resume。构造可注入以便测试用小水位。
   */
```

### L260 · `cleanupOnExit(): void {`

```text
/**
   * called by the process-level exit dispatcher on SIGINT/SIGTERM/exit.
   * Kills the whole process group (leader + background children) via
   * Terminator, matching agent-runner cleanupOnExit semantics.
   */
```

## src/runner/types.ts

### L1 · `import type { AgentKind } from '../agent-kinds.js';`

```text
/**
 * Runner 模块类型定义
 *
 * 本文件包含所有 Agent 相关的类型定义，从 runner/index.ts 提取。
 * 所有下游模块应从本文件 import 类型，而非直接依赖实现。
 * （例外：`AgentKind` 住在 `src/agent-kinds.ts`，见文件底部说明。）
 */
```

### L43 · `timeoutMs?: number;`

```text
/**
   * Per-request 审批超时覆盖（毫秒）。由 runner 在翻译时填入
   * （Codex autoResolutionMs），coordinator 优先使用；
   * 缺省回落 run 级默认超时。放在事件上而非桥按 agentKind 分支，
   * 保证公共层无 agent 分支。
   */
```

### L139 · `allowNote?: boolean;`

```text
/**
   * 是否渲染「补充说明（可选）」输入（Codex user_note；数据驱动无 agent 分支）。
   * note 是选项之外的附加文本，随答案提交，不单独构成答案。
   */
```

### L146 · `selected?: string[];`

```text
/**
   * 当前已选选项 label（卡片渲染与多选切换用；单选在协调器内即时提交）。
   * 与 permissions.items.selected 同模式：协调器原地更新后以
   * approval_view_updated 重新渲染。
   */
```

### L163 · `intro?: string;`

```text
/**
   * 提问卡顶部概要行（数据驱动，无 agent 分支）：Kimi elicitation form 的
   * 题面只在 form 级 message 里合并出现，逐字段 title 可能只是短 header，
   * 概要行用于展示完整题干。
   */
```

### L176 · `toolName?: string;`

```text
/**
   * 被审批的工具名（kind === 'tool' 时展示，如 ExitPlanMode）。非命令工具的
   * 权限请求（plan 退出/通知型工具）input 无 command 语义，用工具名 + reason
   * 表达审批内容，避免落入 command 槽位显示无意义 `{}`。
   */
```

### L182 · `plan?: string;`

```text
/**
   * 计划全文（kind === 'tool' 且 toolName === 'ExitPlanMode' 时存在）。
   * 来源：control_request input.plan（CLI normalizeToolInput 从磁盘注入，
   * 非稳定）→ 计划文件读取（input.planFilePath / 会话内 Write/Edit 跟踪）。
   */
```

### L190 · `planFeedback?: string;`

```text
/**
   * 用户已填写的计划修改意见（ExitPlanMode 反馈输入框；coordinator
   * planFeedback 回流，卡片回显）。供「拒绝并附意见」/「批准并采纳修改」
   * 两个决策复用。
   */
```

### L212 · `deliveryError?: string;`

```text
/**
   * 最近一次响应发送失败的原因。协调器失败后回滚 pending 并写回
   * 该字段，卡片据此渲染「提交失败，可重试」，不再让用户误以为已提交。
   */
```

### L222 · `itemId?: string;`

```text
/**
   * 思考块身份。同一 itemId 的连续 `thinking` 内容是**同一块的增量**，run-state
   * 逐字拼接（不插入任何分隔符）；itemId 变化才开启新块。缺省表示"续写当前块"
   * （块生产者必须显式给 id，避免与上一块粘连）。
   *
   * 来源：opencode `agent_thought_chunk.messageId`（`<msg>:reasoning:<ordinal>`）、
   * DSH `reasoning-delta` 的 attemptId+index、pi 每条消息的块序号。
   */
```

### L243 · `summary?: string;`

```text
/**
   * 工具原始 title（ACP kind 映射后与 name 不同时保存；渲染层做面板副标题）。
   */
```

### L266 · `export interface FinalAnswerEvent {`

```text
/**
 * Authoritative final answer from an agent protocol.
 *
 * This is deliberately separate from ordinary assistant text: progress
 * narration and tool-loop messages have lower display priority than the answer
 * the user actually asked for. Agents without an explicit protocol marker
 * promote their last text block when the turn finishes.
 */
```

### L296 · `finalAnswerText?: string;`

```text
/**
   * 本 run 的权威最终回答全文（runner 手里有一份完整文本时才填）。
   *
   * 为什么必须由 runner 带过来：状态层对进度正文有 `MAX_TEXT_CHARS`（12000
   * 字符）存储窗口，最终回答超过窗口时 blocks 里只剩尾部 + `…（前 N 字符已
   * 省略）` 标记——渲染层再怎么「回答优先」也找不回被丢掉的头部。runner 在
   * 收 turn 时拿到的是**完整** assistant 文本（一条消息，不是逐 delta 拼接），
   * 把它挂在 result 上，`promoteFinalAnswer` 用它建立 finalAnswer，回答因此
   * 不再被进度窗口截断。
   */
```

### L308 · `input_tokens: number;`

```text
/** Non-cached input tokens. For codex this is raw `input_tokens` minus
     *  `cached_input_tokens`; for pi/claude/opencode the raw value is already
     *  non-cached. Aligns with ccusage's displayed-input semantics. */
```

### L326 · `authFailure?: boolean;`

```text
/**
   * 上游明确报告认证失效（HTTP 401 / Authentication required），由 translator
   * 打标。runner 用它释放常驻连接，bridge 用它清目录缓存 + 持久会话 +
   * runner 槽位。这是 runner 自愿声明的事实，渲染层只透传错误文本、不推断。
   */
```

### L334 · `export type TokenUsage = NonNullable<ResultEvent['usage']>;`

```text
/** TokenUsage = ResultEvent['usage'] without the optional wrapper.
 *
 *  Usage sites that have already checked `event.usage` is present can type the
 *  value as `TokenUsage` to avoid repeated `!` assertions.
 */
```

### L365 · `export interface RunStatusEvent {`

```text
/**
 * 运行期状态投影（上下文水位 / 会话累计统计）。
 *
 * 不是内容块：卡片把它渲染在状态行（statusRow），不进内容流，因此不参与
 * blocks 分组与 MAX_BLOCKS 裁剪。字段缺省表示该维度本次未变。
 *
 * 数据源是 agent 服务端自己算好的投影（DSH `session/control` 的
 * contextPressure / sessionStats），bridge 不重算口径——百分比只在两端都
 * 有值时才渲染。
 */
```

### L391 · `export interface GoalView {`

```text
/**
 * 会话级长期目标（DSH `goal` 投影的渲染快照）。
 *
 * 为什么卡片需要它：goal 是**跨 turn** 的自动续跑单元。本轮 turn 结束不等于
 * 任务结束——`goal-round-driver` 会在 quiescence 立刻起下一轮。缺这一维，
 * 卡片只能在"这一轮结束了"时收尾，于是出现"任务还在跑、卡片却写完成"
 * （turn/end 后宿主立刻起 goal round 2，用户点 Compact 被拒）。
 */
```

### L411 · `activation?: GoalActivation;`

```text
/**
   * 进程内续跑资格（宿主 `goals/get` 的 `activation`，投影里没有）。
   *
   * `phase='active'` 只说明目标在 durable 状态上还活着：宿主重启、`/stop`
   * 或 agent error 会把 activation 置 `disarmed`，此后 driver 不再自动起轮，
   * 会话就是空闲的。缺省 = 读不到，渲染层按「可能自动续跑」保守处理。
   */
```

### L421 · `export function goalWillAutoContinue(goal: GoalView | null | undefined): boolean`

```text
/**
 * goal 是否会自动续跑下一轮。
 *
 * Compact 按钮与 goal 区块的文案共用这一条判据：只有"宿主马上会起下一轮"时
 * 会话才不空闲、压缩才会被拒，按钮才不能给；disarmed 的 active goal 不续跑，
 * 会话是空闲的，卡片照常给 Compact。
 *
 * 读不到（缺省）按会续跑处理：宁可少给一个按钮，也不在任务还会继续时
 * 说「不会自动续跑」。
 */
```

### L435 · `export interface GoalStateEvent {`

```text
/**
 * 一次 goal 状态观测（seed / 变更事件 / 收尾复核共用）。
 *
 * `known=false` 表示**读不到**，与"明确没有 goal"（`goal=null`）是两件事。
 * 把探测失败降级成"没有 goal"会退回旧行为（goal 还在跑、卡片却收尾），
 * 所以两者必须分开表达。
 */
```

### L451 · `export interface BackgroundJobRoster {`

```text
/**
 * 后台任务名单里的一行（宿主侧权威数据）。
 *
 * `status` 保留宿主原词（running / stopping / completed / failed …）——各
 * agent 的终态词表不同，桥侧只按「是不是 running/stopping」二分，不在这里
 * 维护一份会漂移的枚举。桥侧自己产出的 `ended` / `unknown` 见
 * `BackgroundJobStatus`（card/run-state）。
 */
```

### L466 · `export interface BackgroundJobsEvent {`

```text
/**
 * 运行结束后仍在后台运行的任务（终态卡展示 + 逐个停止入口）。
 *
 * 为什么必须出现在 run 卡片上：后台任务的生命周期跨 turn（`bash
 * run_in_background` 起的东西能活过 run 结束），卡片收尾时如果不说，用户就
 * 以为这一轮真的结束了——机器上却还在跑。
 */
```

### L498 · `itemId: string;`

```text
/**
   * Thread item id this snapshot belongs to (app-server item-scoped stream).
   * Each content item (reasoning / agentMessage / commandExecution / plan /
   * fileChange) is tracked independently, so interleaved items keep their
   * real chronology and update their own block instead of a shared one.
   */
```

### L515 · `complete?: boolean;`

```text
/**
   * Authoritative completion snapshot (item/completed or turn/completed).
   * The reducer finalizes the block in place: thinking/plan active=false,
   * tool status ok, completedAt stamped. Never reorders blocks.
   */
```

### L521 · `refreshTimestamp?: boolean;`

```text
/**
   * Kimi ACP snapshot semantics: replace the existing block's anchor
   * timestamp with THIS diff's timestamp on every update (text/reasoning).
   * Kimi's `'text'`/`'thinking'` are whole-turn accumulators that keep
   * receiving late deltas while tools run, so a first-sight timestamp makes
   * the header (and its position after move-to-bottom) look stale. Other
   * snapshot streams (codex app-server) keep the first-sight timestamp by
   * contract — this flag stays false/undefined for them.
   */
```

### L580 · `attachments?: SpawnAttachment[];`

```text
/**
   * Inbound attachments for this turn. ACP runners with
   * `promptCapabilities.image` embed images as native content blocks; every
   * other runner keeps relying on the `<attachments>` text block.
   */
```

### L618 · `export interface HostStopOutcome extends StopOutcome {`

```text
/**
 * DSH-only: a host-side turn can be cancelled by session id even when this
 * bridge instance did not start it. The goal dimensions are best-effort —
 * the goal-round-driver pauses/disarms the goal when its turn is aborted,
 * but the pause event may land just after the session reports idle.
 */
```

### L629 · `export interface Runner {`

```text
/**
 * Seam (§3): the contract any agent runner (claude/codex/opencode/pi/kimi/dsh)
 * must satisfy for the router/bridge.
 * Declared here so callers depend on the interface, not the concrete
 * runner classes — test stubs satisfy this structurally.
 */
```

### L652 · `unregisterExitHandlers?(): void;`

```text
/**
   * Remove the runner from the process-level exit dispatcher. Called by
   * the bridge when the (cwd, kind) cache slot is evicted so the instance is
   * not retained by the singleton dispatcher. Optional so test stubs that only
   * satisfy `registerExitHandlers` remain structurally valid.
   */
```

### L665 · `export const COMPACT_CAPABILITY: Readonly<Record<AgentKind, boolean>> = {`

```text
/**
 * Compact 能力声明（运行时门控的能力清单，编译期强制完整）。
 *
 * 键集就是 `AgentKind`：新增 agent 时缺一项 = TypeScript 报错，必须显式回答
 * 「这个 agent 能不能压缩」。历史教训：能力只由 runner 上有没有 `runCompact`
 * 这个鸭子方法隐式决定，dsh 接入时漏了实现，run 卡片直接不渲染按钮——没有
 * 报错、没有置灰、没有日志，用户只能看到一个缺失的按钮。
 *
 * 声明与实现的唯一性由 `src/runner/runner-structure.test.ts` 的矩阵用例保证：
 * 每个 kind 的声明值必须等于对应 runner 类是否实现 `runCompact`。bridge 侧
 * 仍按「声明 && 实现」双重门控（fail closed），不一致时打 error 日志。
 */
```

### L693 · `export interface AgentRunner extends Runner {`

```text
/**
 * AgentRunner extends Runner with agent identity and a session reader.
 * Bridge/Router depend on this interface so adding a new agent is
 * "implement AgentRunner + register" with zero upstream changes.
 */
```

### L705 · `usesLiveResultEvents?(): boolean;`

```text
/**
   * 该 runner 的 result 事件是否具备 live 语义（pre-init result 处理与
   * session 写回）。与用量来源分开：ACP live 只有 context，用量来源是
   * jsonl，但 result 事件仍需按 live 语义处理。
   * 未实现 = 按 getUsageAuthority() === 'live' 兼容旧行为。
   */
```

### L712 · `respondApproval?(requestId: number | string, response: unknown): Promise<void>;`

```text
/**
   * 回传审批决策（codex thread/permissions、ACP elicitation、DSH approval
   * resolve）。未实现的 agent 由协调器按「无人应答」超时收尾。
   */
```

### L717 · `killJob?(sessionId: string, jobId: string): Promise<boolean>;`

```text
/**
   * 停止 agent 侧的一个后台任务（DSH 的 background job）。只有支持后台任务的
   * agent 实现；调用方按能力存在与否门控。
   */
```

### L722 · `watchJobs?(`

```text
/**
   * 订阅一个 session 的后台任务名单（整份替换），直到 `signal` abort 或宿主
   * 关闭流。只有支持后台任务的 agent 实现；调用方按能力存在与否门控。
   *
   * 必须在 run 结束之后仍然可用：后台任务的生命周期跨 turn，收尾那一刻的快照
   * 只能画一张会过期的卡。
   */
```

### L733 · `updateApprovalMode?(settings: Record<string, unknown>): Promise<void>;`

```text
/**
   * 热更审批模式/权限预设（config.save 后推给在跑的 runner，不必重启会话）。
   * 各家 settings 词表不同（codex: approvalPolicy/sandbox；kimi: permissionMode；
   * opencode: mode；dsh: permissionPreset），故为开放载荷。
   */
```

## src/runner/pi/rpc/translator.ts

### L359 · `function mergeConsecutiveThinking(content: AssistantContent[]): AssistantContent`

```text
/**
 * 合并同一消息内连续的 thinking 块（块间用 '\n'），保留其余内容顺序。
 * 与 c0e1fb7 的“避免碎片化思考面板”决定一致。
 */
```

## src/runner/pi/rpc/client.ts

### L1 · `import type { JsonlRpcTransport } from '../../common/jsonrpc/transport.js';`

```text
/**
 * PiRpcClient: JSON-lines client for pi's `--mode rpc` protocol.
 *
 * Reuses the shared JsonlRpcTransport (spawn + line read/write + graceful
 * close) but speaks pi's own framing — commands `{type,id,...}` on stdin,
 * responses `{id,type:"response",command,success,...}` and bare events on
 * stdout — rather than JSON-RPC. There is no initialize handshake: the server
 * starts streaming events immediately after spawn.
 *
 * Response correlation is by command id; every non-response line is forwarded
 * as an event to the active hooks (the runner's translator).
 */
```

### L22 · `interface PiRpcClientHooks {`

```text
/** Per-run hooks set by the runner. Accepts a superset so the base class's
 *  respawnAfterConnectionLost({onNotification,onServerRequest,onClose})
 *  detach call stays type-compatible. */
```

### L99 · `async request(command: PiRpcCommand, timeoutMs?: number): Promise<PiRpcResponse>`

```text
/**
   * Send a command and await its response (correlated by id).
   * `timeoutMs` overrides the default (defaults to requestTimeoutMs).
   */
```

## src/runner/pi/rpc/runner.ts

### L202 · `async *runCompact(_message: string, opts: SpawnOptions): AsyncGenerator<AgentEve`

```text
/**
   * Compact the current session. The `compact` command returns a response at
   * completion (the completion signal); `compaction_*` events stream meanwhile.
   */
```

## src/runner/common/jsonl-stream.ts

### L12 · `pauseThreshold?: number;`

```text
/**
   * Pause stdout once `lineQueue` exceeds this depth (backpressure).
   * Default 100 (matches production; tests may pass a smaller value).
   */
```

### L17 · `resumeThreshold?: number;`

```text
/**
   * Resume stdout once `lineQueue` drains to or below this depth. Must be
   * <= `pauseThreshold`. Only meaningful when `pauseThreshold > 0`.
   */
```

## src/runner/common/connection-based-runner.ts

### L57 · `protected turnGeneration = 0;`

```text
/**
   * 单调递增的轮次代际。每轮 executeTurn 开始
   * 自增；该轮安装的所有回调（prompt settle / notification / server request）
   * 捕获当轮代际 + client，事件落地前校验归属。`_isRunning` / `stopRequested`
   * 是可变跨轮字段，重置于下一轮开始——旧轮迟到的回调会在新轮看到
   * `stopRequested === false` 并通过唯一检查，把旧 session 的 result 灌进新轮。
   */
```

### L73 · `private orphaned = false;`

```text
/** 缓存层除名标记（evictRunnerSlot → markOrphaned）。置位后 run 结束时主动
   *  dispose 全部连接而不是挂 idle timer：被除名实例上创建的连接无人托管，
   *  不主动收会残留进程至 idle TTL（30 分钟），期间持有 agent 侧会话写锁。 */
```

### L152 · `async *run(message: string, opts: SpawnOptions): AsyncGenerator<AgentEvent> {`

```text
/**
   * Run a message. Delegates to executeTurn() with the standard setup.
   */
```

### L159 · `protected async *executeTurn(`

```text
/**
   * Shared turn lifecycle used by run() and runCompact(): isRunning guard →
   * resetRunState → setupFn (with connection-lost respawn-and-retry-once) →
   * deferred stop → synthetic init → consumeTurn; catch yields synthetic init
   * + error result; finally resets flags + notifyIdle.
   *
   * `setupFn` performs the turn-specific setup (acquire, session new/resume,
   * prompt, etc.) and may push events into the notification queue.
   */
```

### L241 · `async stop(_opts?: { immediate?: boolean }): Promise<void> {`

```text
/**
   * Stop the current turn by cancelling it. Shared skeleton: if the turn/start
   * or prompt has not yet resolved (shouldDeferStop), mark stopRequested and
   * unblock; otherwise cancel now via cancelCurrentTurn().
   */
```

### L276 · `async dispose(): Promise<void> {`

```text
/**
   * Dispose the runner: release the connection.
   */
```

### L287 · `markOrphaned(): void {`

```text
/**
   * Mark this runner as evicted from the bridge's runner cache while a run may
   * still be holding/creating connections on it (queue-advance race during
   * interruptCurrentRun's await window). The active run's finally
   * disposes connections eagerly instead of arming the idle TTL timer —
   * otherwise the agent server process lingers for up to 30 minutes holding
   * its session write lock (codex: "thread already has an active writer").
   * One-way by design: an evicted instance never returns to the cache.
   */
```

### L325 · `protected async *consumeTurn(): AsyncGenerator<AgentEvent> {`

```text
/**
   * Consume the notification queue until a result event arrives or the turn
   * times out / is interrupted. forceFinish drains the queue first (the
   * deferred cancel's own events may still be in it) before yielding the
   * interrupted result.
   */
```

### L416 · `protected isCurrentTurn(generation: number, client: TClient | null): boolean {`

```text
/**
   * 归属校验：事件/回调是否仍属于当前轮次。旧轮迟到的 prompt 结果、通知、
   * server request 一律只记 debug，不得进入共享 notificationQueue。
   */
```

### L446 · `protected forCurrentTurn<A extends unknown[]>(`

```text
/**
   * Wrap a per-turn callback with the isCurrentTurn guard: events from a
   * finished turn are dropped with a debug log and never reach the turn
   * dispatcher. 6 处守卫原有的日志粒度不一（ACP setupTurn 记 debug，其余静默），
   * 统一为最详细版本：dropped 一律 debug，便于事后追溯。
   */
```

## src/runner/common/jsonrpc/connection-manager.ts

### L1 · `import { JsonlRpcTransport } from './transport.js';`

```text
/**
 * ConnectionManager: manages agent-server connections per cwd, shared by
 * all workspace-lifetime JSON-line runners (codex app-server, kimi acp,
 * opencode acp, and pi rpc).
 *
 * Each cwd gets its own connection (transport + client). Connections are
 * created on demand via `acquire()`, cached for reuse, and released after an
 * idle timeout (30 minutes default).
 *
 * The manager is protocol-agnostic over the concrete client. The default
 * `clientFactory` builds a JsonRpcClient with the `initialize` handshake (the
 * ACP-style reference protocol); protocols that are NOT JSON-RPC (pi's
 * `--mode rpc`, which has no handshake and binds the session at spawn) inject
 * their own `clientFactory` + `buildArgs` + `shouldReuse` + `bindSession`.
 */
```

### L55 · `args?: string[];`

```text
/**
   * Args to spawn the server with. Defaults to `[]` — each protocol's runner
   * injects its own default (e.g. codex `['app-server', '--stdio']`, kimi
   * `['acp']`).
   */
```

### L72 · `initializeParams?: object;`

```text
/**
   * Initialize handshake params for the default JsonRpcClient path. Ignored
   * when `clientFactory` is provided.
   */
```

### L77 · `clientFactory?: (ctx: ClientFactoryContext) => TClient;`

```text
/**
   * Build + wire a concrete protocol client. Defaults to a JsonRpcClient with
   * the initialize handshake. Non-JSON-RPC protocols inject their own client.
   */
```

### L82 · `shouldReuse?: (ctx: {`

```text
/**
   * Whether an existing (cached) connection can be reused for a request.
   * Defaults to `client.ready && client.healthy`. Session-bound protocols (pi)
   * additionally require the requested session id to match the bound one.
   */
```

### L130 · `stopper?: (ctx: { pid: number; client: TClient }) => AgentStopper | undefined;`

```text
/**
   * 协议停止通道工厂：连接建立后按 pid 登记到 AgentStopperRegistry，
   * 供 Terminator 在**优雅**停止时回调（win32 上没有可拦截的 SIGTERM，只能靠
   * 协议通道让 agent 自己收摊）。返回 undefined = 该协议无通道。
   *
   * 做成「构造后赋值的字段」而不是构造选项：kimi/opencode 的 manager 建在
   * `super(...)` 的实参里，那时 `this` 尚不可用，runner 无法把
   * cancelCurrentTurn 塞进选项——只能等 super() 返回后赋值。
   */
```

### L167 · `async acquire(cwd: string, req: AcquireRequest = {}): Promise<TClient> {`

```text
/**
   * Acquire a connection for the given cwd.
   * Creates a new connection if one does not exist or the previous one was lost
   * (or, for session-bound protocols, bound to a different session).
   * Serializes creation so concurrent calls share the same connection.
   *
   * 替换旧连接时必须先等 dispose 完成。旧实现
   * `disposeSlot(cwd)` 不 await 就创建新连接，新旧两个 agent server 会重叠；
   * codex 会报 "thread already has an active writer"（同一 workspace 写锁）。
   * 现在的顺序：等旧连接真正 dispose → 重新读 slot（并发 acquire 可能已建好
   * 新连接，直接复用/等它）→ 才进入创建。创建期间 slot 被 release/disposeAll
   * 删掉时，新连接立即 dispose 并重试，不返回无人托管的连接。
   */
```

### L265 · `bindSession(cwd: string, sessionId: string): void {`

```text
/**
   * Record the session id a fresh connection actually bound to (e.g. discovered
   * via a protocol `get_state` after a fresh spawn). This lets a subsequent run
   * resume the SAME session on the live connection instead of respawning it.
   */
```

### L275 · `async release(cwd: string): Promise<void> {`

```text
/**
   * Release (dispose) a connection for the given cwd.
   */
```

### L282 · `async disposeAll(): Promise<void> {`

```text
/**
   * Dispose all connections.
   */
```

### L290 · `notifyActivity(cwd: string): void {`

```text
/**
   * Notify that the cwd is active — disarm the idle timer.
   */
```

### L300 · `notifyIdle(cwd: string): void {`

```text
/**
   * Notify that the cwd is idle — arm the idle timer.
   *
   * `idleTtlMs: 0` = 不回收（与 claude 会话层的 `armIdleTimer` 同口径；按 0
   * setTimeout 会秒删刚建好的连接，等于每条消息重起一次进程）。
   *
   * 定时器回调带 **slot 身份校验**：武装之后 slot 可能已被替换——进程自退走
   * baseOnClose（删 slot 但不经过 disposeSlot）、或同 cwd 已 acquire 了新连接。
   * 这两种情况下本定时器都已过期，不得回收「当时恰好挂在该 cwd 上」的连接：
   * 一条泄漏的过期 TTL 会杀掉继任连接的在途 turn，卡片误报
   * "Codex app-server connection closed"。
   */
```

### L377 · `private async disposeSlot(cwd: string): Promise<boolean> {`

```text
/**
   * Dispose the slot for `cwd`. Returns false when the underlying client's
   * dispose failed — callers replacing a connection must abort the replacement
   * rather than let two agent servers overlap.
   */
```

## src/runner/common/jsonrpc/types.ts

### L1 · `export interface JsonRpcRequest {`

```text
/**
 * JSON-RPC 2.0 base types shared by all JSON-line-RPC agent protocols
 * (codex app-server, kimi acp, and future ACP-style integrations).
 *
 * Protocol-specific method/params types live in each protocol's own
 * protocol-types.ts; only the wire envelope lives here.
 */
```

## src/runner/common/jsonrpc/client.ts

### L1 · `import type { JsonlRpcTransport } from './transport.js';`

```text
/**
 * Generic JSON-RPC client for JSON-line-RPC agent servers
 * (codex app-server, kimi acp, and future ACP-style integrations).
 *
 * Manages the handshake, request/response matching, notification dispatch,
 * and timeout handling over a JsonlRpcTransport. The `initialize` params
 * shape is protocol-specific and injected by the caller (constructor arg);
 * the default is the ACP handshake shape (ACP is the reference protocol).
 */
```

### L81 · `async function disposeRpcClient<K, V extends RpcPendingEntry>(`

```text
/**
 * Shared dispose sequence: no-op when already disposed, else mark
 * disposed + not-ready, reject pending, and close the transport. The pi RPC
 * client reuses this; only the disposed error message differs per client.
 */
```

### L95 · `interface RpcClientLifecycle {`

```text
/**
 * Dispose a client instance from its shared lifecycle shape. JsonRpcClient and
 * PiRpcClient both delegate here so the dispose sequence has a single
 * implementation; only the pending map and the disposed message differ.
 */
```

### L170 · `setHooks(hooks: ClientHooks): void {`

```text
/**
   * Replace the per-run hooks (used by the runner to bridge
   * notifications/server requests into the active turn's translator).
   * Connection-layer hooks (slot cleanup / onConnectionLost) are preserved:
   * an overwrite here previously silenced onClose slot cleanup,
   * leaving dead slots behind after the server process was killed.
   */
```

### L185 · `get healthy(): boolean {`

```text
/**
   * Whether the underlying transport is still alive (not disposed and not
   * closed). Used by the connection manager to avoid handing out a cached
   * client whose child process was killed externally.
   */
```

### L203 · `async connect(): Promise<InitializeResult> {`

```text
/**
   * Connect and perform the initialize handshake.
   * Returns the InitializeResult on success.
   */
```

### L242 · `async request<P, R>(method: string, params?: P, timeoutMs?: number): Promise<R> `

```text
/**
   * Send a JSON-RPC request and wait for the response.
   * `timeoutMs` overrides the default request timeout — turn-scoped requests
   * (e.g. session/prompt) hold their response open for the whole turn, so
   * callers pass the turn idle timeout (bounded by the runner's turn idle
   * watchdog, not the control-plane request timeout).
   */
```

### L292 · `notify(method: string, params?: unknown): void {`

```text
/**
   * Send a JSON-RPC notification (no response expected).
   */
```

### L305 · `respond(id: number | string, result: unknown): void {`

```text
/**
   * Respond to a server request (success).
   */
```

### L317 · `respondError(id: number | string, code: number, message: string): void {`

```text
/**
   * Respond to a server request (error).
   */
```

### L329 · `dispose(): Promise<void> {`

```text
/**
   * Dispose the client: cancel pending requests and close transport.
   */
```

## src/runner/common/jsonrpc/transport.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * JSONL-RPC transport shared by JSON-line-RPC agent servers
 * (codex app-server, kimi acp, and future ACP-style integrations).
 *
 * Wraps a child process with JSON-line-based bidirectional communication:
 * each line on stdout is a JSON message from the server; each `write()`
 * sends a JSON line to stdin.
 */
```

### L38 · `function inspectCwd(cwd: string): string | null {`

```text
/**
 * spawn 前检查 cwd 可用性。posix 上「cwd 不存在/不可访问」与「二进制不存在」
 * 都表现为 spawn ENOENT/ENOTDIR；不先分辨就会把挂载盘掉线误报成 binary
 * missing。返回 null 表示可用，否则返回可直接展示/落日志的原因。
 */
```

### L94 · `stopper?: (pid: number) => AgentStopper | undefined;`

```text
/**
     * 协议停止通道工厂：spawn 成功后按 pid 建通道并登记到
     * AgentStopperRegistry，进程退出/关闭时注销。返回 undefined = 无通道。
     */
```

### L133 · `async start(events: TransportEvents): Promise<void> {`

```text
/**
   * Spawn the child process and start reading its stdout.
   * Resolves once the process has spawned and listeners are wired — it does
   * NOT wait for the process to close（关闭经 events.onClose 上报）。
   */
```

### L320 · `write(msg: object): void {`

```text
/**
   * Write a JSON message as a single line to the process's stdin.
   * On EPIPE, triggers onClose('epipe') without throwing.
   */
```

### L373 · `async close(): Promise<void> {`

```text
/**
   * Gracefully stop the child process: SIGTERM → grace → SIGKILL.
   * Idempotent — safe to call multiple times.
   */
```

## src/runner/common/spawn-heartbeat.ts

### L3 · `export class SpawnHeartbeat {`

```text
/**
 * Spawn-stage heartbeat: warns when a spawned process emits no stdout within
 * a configured window. Covers the gap between spawn and the first stdout
 * chunk (OAuth prompt, stdio fd misroute, cwd not reachable) where the
 * idle watchdog has not started yet.
 *
 * Extracted from ClaudeRunner and CodexRunner which had identical patterns
 * (field trio + setTimeout + three clearTimeout call sites).
 *
 * Only logs a WARN — never auto-stops. Spawn-stage issues usually need user
 * intervention (re-login OAuth), so killing automatically would confuse users.
 */
```

### L24 · `start(ctx: { pid: number; binary: string; cwd: string }): void {`

```text
/**
   * Start the heartbeat timer. If no stdout is observed within `ms`,
   * log a WARN with the spawn context. Safe to call again after `clear()`
   * (e.g. across multiple runs).
   */
```

## src/runner/common/synthetic-events.ts

### L3 · `export function syntheticInitEvent(sessionId = ''): AgentEvent {`

```text
/**
 * Build a synthetic system.init event for pre-spawn failure paths.
 *
 * When the runner exits before spawning a process (e.g. ENOENT spawn failure),
 * no real system.init arrives from stdout. Without a
 * synthetic init, the bridge's pre-init result guard (§9.22) and the run-state
 * reducer's sessionId check would silently drop the error result, leaving the
 * card showing "输出流已结束，但未收到 result 事件" instead of the actual
 * error message. The synthetic init satisfies both guards so the real error
 * result is processed normally.
 */
```

### L25 · `export function setupErrorEvent(errorMessage: string, sessionId = ''): AgentEven`

```text
/**
 * Build a standardized setup-failure result event for yield.
 *
 * Used when setup fails before a turn can run — process spawn errors
 * (e.g. ENOENT), not-logged-in, or session creation failure. Produces a
 * `result`/`error` event so the bridge can render a card instead of crashing.
 */
```

## src/runner/common/turn-started.ts

### L17 · `export function produceTurnStartedEvent(`

```text
/**
 * 自产 turn_started 事件的完整序列：先让调用方记录 per-turn 状态，再构造事件。
 *
 * ACP（`BaseAcpTranslator`）与 pi（`PiRpcTranslator`）的 `produceTurnStarted`
 * 曾是逐字同形的两段；唯一差异是记录的字段（currentTurnId / sessionId），
 * 由 `recordState` 注入，共同序列收编在此，避免两处方法体漂移。
 */
```

## src/runner/common/spawning-runner.ts

### L23 · `/** Max bytes of stderr retained for the result-event error message. */`

```text
/**
 * Magic-number constants (Clean Code G25 Replace Magic Numbers with
 * Named Constants). Centralized here so the truncation budgets are visible
 * and adjustable in one place rather than scattered as raw literals.
 */
```

### L32 · `/**`

```text
/**
 * 进程级退出监听单例分发。
 *
 * 背景：各 agent runner 的 registerExitHandlers 曾是同构复制，每个实例
 * process.on('exit'|'SIGINT'|'SIGTERM') 注册 3 个永不移除的闭包（捕获整个
 * runner 实例 + sessionReader + pidFilePath）。Bridge 每次 run 结束淘汰
 * (cwd, kind) 槽位、下次 run cache miss 新建实例再注册 → 约第 4 个 run 起
 * MaxListenersExceededWarning 刷屏，历史实例被闭包永久持有，内存无界增长。
 *
 * 现在：进程级监听只注册一次，内部 Set 管理注册实例；registerExitHandlers()
 * 只把实例加入集合（幂等），桥接层在淘汰槽位时调 unregisterExitHandlers()
 * 移除实例，让 runner 可被 GC。SIGINT/SIGTERM 语义保持原样：cleanup 全部
 * 已注册实例后 exit 130/143。
 */
```

### L46 · `interface ExitCleanupHandler {`

```text
/**
 * Exit-cleanup contract: anything that spawns a child process group and wants
 * process-level cleanup (agent runners via SpawningRunner, and BashProcessRunner
 * for `!` commands) registers with the singleton dispatcher.
 */
```

### L84 · `export function isChildProcessRunning(proc: ChildProcess | null): boolean {`

```text
/**
 * 子进程存活性判定（SpawningRunner 与 BashProcessRunner 的 `isRunning` 共用）。
 * 抽到共同依赖模块，避免两边漂移。
 */
```

### L92 · `function fnv1aHex(text: string): string {`

```text
/**
 * FNV-1a 32 位哈希（hex，平台无关确定性）：pid 文件后缀的消歧段。
 */
```

### L104 · `export function pidFileSuffix(cwd: string): string {`

```text
/**
 * pid 文件名的 workspace 后缀：`-<消毒 cwd>-<cwd hash>`。
 *
 * 消毒段（非字母数字 → `_`）只是可读性；不同 cwd 可能消毒出同一段
 * （`/w/a+b` 与 `/w/a_b`），而 killOrphan 的身份校验只比对二进制名——
 * 不掺 hash 时两个 workspace 会共用同一个 pid 文件，启动时的孤儿回收
 * 可能误杀对方 workspace 存活的同名 agent。hash 段按**原始 cwd** 计算，
 * 与消毒无关，消除碰撞。消毒段截到 96 字符，深路径下给 MAX_PATH 留余量。
 *
 * 导出给测试/anchor 复用：任何「手工构造 runner 会写出的 pid 文件路径」的
 * 代码都必须走这里，自己拼一份就是自造半迁移。
 */
```

### L153 · `protected readonly logTag: string;`

```text
/**
   * Log prefix used in all operational log lines emitted by this runner
   * (spawn, pid file, non-zero exit, stderr, killOrphan, stop cleanup) and
   * as the SpawnHeartbeat label. Subclasses pass their own tag (e.g.
   * 'claude-runner') so operators can grep agent-specific logs.
   */
```

### L160 · `protected stoppedByUser: boolean = false;`

```text
/**
   * Whether the current run was interrupted by user-initiated stop().
   * Set to true by stop() when a running process is being terminated;
   * subclasses reset it at the start of a turn and read it when building
   * the terminal result event (interrupted vs error precedence).
   */
```

### L167 · `protected commandNotFoundSeen = false;`

```text
/**
   * win32 command-not-found 嗅探嫌疑标记：stderr 命中特征行时置位，
   * 但**不**立即杀进程——agent 正常输出可能引用该错误文本（调试 Windows
   * 报错场景），见行即杀会误杀 run。定性走双条件：子类收尾时「标记在 +
   * 非零退出」才判 command-not-found；真挂起由既有 grace/超时兜底。
   */
```

### L174 · `protected readonly agent?: string;`

```text
/**
   * 本 runner 的 agent key（'claude'/…）：win32 上既是 Terminator 查协议停止
   * 通道的键，也是这里登记通道的键。undefined = 无通道（如 `!` bash）。
   */
```

### L187 · `pidFilePrefix?: string;`

```text
/**
     * Filename prefix for the pid file. Defaults to 'spawning'. Each
     * subclass should pass its own prefix (e.g. 'claude', 'codex') so
     * multiple runners sharing the same pidDir do not clobber each
     * other's pid files.
     */
```

### L194 · `logTag?: string;`

```text
/**
     * Log prefix for operational log lines and the SpawnHeartbeat label.
     * Defaults to 'spawning-runner'. Subclasses pass their own tag (e.g.
     * 'claude-runner') so operators can grep agent-specific logs and the
     * spawn-stage-stalled WARN identifies the right agent.
     */
```

### L201 · `agent?: string;`

```text
/**
     * 当前 run 所属 agent（'claude'/'kimi'/…）：win32 上按这个 key 查协议停止
     * 通道。缺省 undefined = 无通道（Terminator 会显式记录后走树杀，不空等）。
     */
```

### L228 · `protected getStdio(): ('ignore' | 'pipe')[] {`

```text
/**
   * stdio config for spawn. Default: stdin ignored (agents pass the prompt
   * via argv).
   */
```

### L236 · `protected createStreamReader(stdout: Readable): AsyncGenerator<unknown> {`

```text
/**
   * Create an async iterator over the child's stdout. Default: createJSONLStream
   * withbackpressure enabled (pauseThreshold=100).
   */
```

### L250 · `protected async spawnChild(opts: SpawnOptions): Promise<ChildProcess> {`

```text
/**
   * Spawn the agent binary with the subclass's argv and run the shared spawn
   * lead-in: pid-undefined check, pid-file write, heartbeat start, and stderr
   * accumulation (tail-capped).
   *
   * Throws a `SpawnChildError` (carrying the user-facing spawn failure
   * message) when the process fails to spawn (binary missing / pid undefined).
   * On success returns the spawned child.
   */
```

### L342 · `protected registerStopper(proc: ChildProcess): void {`

```text
/**
   * 登记本进程的协议停止通道：win32 上没有可拦截的跨进程
   * SIGTERM，「优雅停止」只能经 agent 自有通道请求对方自行退出。stdio 型 agent
   * CLI 的通道就是关 stdin（cc-connect 已验证 claude：关 stdin → 干净退出并跑
   * Stop hooks）。
   *
   * 只在子进程真的挂了 stdin 管道时登记：stdin 为 'ignore' 的子类若照登一条空
   * 通道，优雅段会从「无通道 → 显式跳过 + 直接树杀」退化成「空转满 grace 再
   * 树杀」——照样能停，但白等一个不会被消费的请求。
   */
```

### L373 · `async stop(opts?: { immediate?: boolean }): Promise<void> {`

```text
/**
   * Stop the current process if one is running. Delegates the actual
   * posix SIGTERM → grace → SIGKILL / win32 协议通道 → grace → taskkill 序列
   * 给 `this.terminator.stop(proc, { immediate })`（见
   * `src/platform/terminator.ts`），`immediate` 在这里收敛成显式 boolean，
   * 所有子类继承同一套停止语义。
   */
```

### L472 · `registerExitHandlers(): void {`

```text
/**
   * Register this runner with the process-level exit dispatcher (singleton).
   * Process listeners are installed at most once; subsequent calls only add
   * the instance to the internal Set (idempotent — no listener accumulation).
   * Bridge evicts the (cwd, kind) slot after each run; call
   * `unregisterExitHandlers()` there so the instance can be GC'd.
   */
```

### L483 · `unregisterExitHandlers(): void {`

```text
/**
   * Remove this runner from the process-level exit dispatcher. Called when
   * the bridge evicts the runner cache slot (finalizeRun / interruptCurrentRun
   * / clearRunners) so the instance is no longer retained by the dispatcher.
   */
```

### L492 · `static getRegisteredExitHandlerCount(): number {`

```text
/**
   * Current number of runners registered with the process-level exit
   * dispatcher. Diagnostics / test-support introspection (asserts
   * the count returns to baseline after bridge eviction).
   */
```

### L501 · `cleanupOnExit(): void {`

```text
/**
   * Shared process-exit cleanup: SIGTERM the still-running child process and
   * remove the pid file. Called by the singleton dispatcher for every
   * registered runner; previously duplicated verbatim in the runner
   * subclasses.
   */
```

## src/runner/common/acp/acp-approval.ts

### L1 · `import type { ApprovalView } from '../../types.js';`

```text
/**
 * ACP approval/permission mapping and lifecycle shared by the kimi and
 * opencode ACP runners.
 *
 * Extracted from runner.ts and translator.ts to avoid duplication.
 * Shape source: approval.ts:28-29 — optionId is opaque, echo back as-is.
 */
```

### L13 · `function findOptionIdByKind(`

```text
/**
 * Find an option by matching its `kind` against a list of candidate values,
 * and return the `optionId` to echo back in the approval response.
 * ACP option kind values vary between kimi versions; this handles both
 * the documented names and the observed real names.
 */
```

### L61 · `export function buildAcpPermissionOutcome(`

```text
/**
 * 把 bridge 审批动作（accept/accept_for_session/decline/cancel）映射为 ACP
 * request_permission 响应：按 kind 候选表查 optionId 回显；找不到一律
 * cancelled（安全兜底——服务端视为拒绝，不会悬挂）。
 */
```

### L86 · `export function deriveAcpAvailableDecisions(options: PermissionOption[]): string`

```text
/**
 * 从服务端 options kind 派生审批决定列表：accept/decline/cancel 恒有；
 * 带 always 类 option（kimi approve_always / opencode allow_always）才提供
 * acceptForSession（「本会话总是允许」）。kimi/opencode 两侧共用。
 */
```

### L111 · `export interface AcpPendingApproval {`

```text
/**
 * 待审批请求登记（requestId → 登记，runner 持 Map）。
 * kimi 的提问分叉额外带 proto 来源标记。
 */
```

### L123 · `export function respondAcpApproval(opts: {`

```text
/**
 * respondApproval 共用骨架：取 pending → 构建 ACP 响应 → respond + 清除 + 日志。
 * buildOutcome 由调用方注入（kimi question 走 elicitation 回编，其余走
 * buildAcpPermissionOutcome）。client 缺失或 requestId 未知时静默丢弃。
 */
```

### L148 · `export async function sendAcpSetMode(opts: {`

```text
/**
 * updateApprovalMode 共用尾段：本地缓存已由调用方按各自语义更新，会话在连时
 * 重发 session/set_mode。失败非致命（下一次 setupTurn 会重新套用缓存模式）。
 */
```

## src/runner/common/acp/capabilities.ts

### L1 · `export interface AcpAgentCapabilities {`

```text
/**
 * ACP agent capability snapshot (initialize result → typed, gated).
 *
 * Why a separate module: optional wire features (image prompt blocks,
 * embedded context, additionalDirectories) must be gated by what the server
 * actually advertised in `initialize`. Calling an unadvertised method either
 * hangs or returns -32601. Parsing the raw result once keeps that decision in
 * one place and lets tests pin the shape.
 *
 * Shape sources (live `initialize` handshakes, 2026-11):
 *   kimi 2.8.0      sessionCapabilities{list,resume,close,delete,fork,
 *                   additionalDirectories}, promptCapabilities.image
 *   opencode 2.4.2  same session set + promptCapabilities.image,
 *                   `_meta['opencode/child-session-updates']`
 * Unknown/absent flags are false (fail closed).
 */
```

## src/runner/common/acp/prompt-error.ts

### L1 · `import type { SessionPromptResult } from './protocol-types.js';`

```text
/**
 * ACP prompt-response error text.
 *
 * ACP's PromptResponse only carries a coarse `stopReason`; the real provider
 * error is out-of-band. CodeBuddy reports every non-special failure as
 * `stopReason:'refusal'` and puts the real error in
 * `_meta['codebuddy.ai/errorMessage']` (JSON `{code,message,data}`); the ACP
 * schema also allows a top-level `error` variant.
 *
 * Rule: surface the upstream message verbatim when present; otherwise state
 * only what is known (the stopReason). Never invent a cause — a wrong cause is
 * worse than "unknown", because it sends the user down the wrong path.
 */
```

### L16 · `const STOP_REASON_HINTS: Record<string, string> = {`

```text
/**
 * stopReasons whose meaning is defined by the protocol itself. `refusal` is
 * deliberately absent: some servers use it as a catch-all for provider errors
 * (CodeBuddy does), so interpreting it would reintroduce the guess.
 */
```

### L64 · `export function isPromptAuthenticationFailure(result: SessionPromptResult): bool`

```text
/**
 * Classify a whole prompt response. Three accepted signals, all upstream:
 * human-readable `401 + auth phrase`, structured `code|status: 401`, or
 * `data.category: 'auth'` plus an auth phrase. The last one covers the
 * unauthenticated-ACP case (real capture 2026-11-09: `code:-32000`,
 * `message:'Authentication required'`, `data.category:'auth'`), which carries
 * no 401 anywhere. Still conservative: a bare auth category without an auth
 * phrase is not enough, because a false positive drops the user's session.
 */
```

### L146 · `function errorMessageOf(value: unknown): string | undefined {`

```text
/**
 * Normalize an error value to a readable message. Accepts a plain string, a
 * JSON string, or an object shaped like `{code, message, data:{message|details}}`.
 */
```

## src/runner/common/acp/protocol-types.ts

### L109 · `export type AcpMode = 'default' | 'plan' | 'auto' | 'yolo' | 'build';`

```text
/**
 * ACP mode ids (what the server accepts in session/set_mode).
 * kimi exposes default/auto/yolo (plan not exposed in v1);
 * opencode uses agent names build/plan.
 */
```

### L157 · `export type SessionPromptContentBlock =`

```text
/**
 * ACP prompt content blocks. Text is the only required channel; image is
 * advertised through `promptCapabilities.image` (kimi/opencode/codebuddy/
 * qoder handshakes all report true). Other block types are passed through
 * untouched when we have nothing better to do with them.
 */
```

### L172 · `_meta?: Record<string, unknown>;`

```text
/**
   * Vendor metadata. The real provider error may live here when `stopReason`
   * is only a coarse terminal state (CodeBuddy:
   * `_meta['codebuddy.ai/errorMessage']`).
   */
```

### L247 · `messageId?: string;`

```text
/**
   * 思考块身份。opencode acp/event.ts 用
   * `${assistantMessageID}:reasoning:${ordinal}` 标识每个 reasoning part；
   * 同 id 的连续 chunk 是同一块的 delta（loadSession 回放时该通道发整块全文）。
   */
```

### L420 · `isQuestion?: boolean;`

```text
/** Question elicitation marker: true when this is a question rather than
   *  a tool approval (§5.4). Identified by absence of toolCall and/or presence
   *  of options with Skip semantics. */
```

## src/runner/common/acp/base-translator.ts

### L1 · `import type {`

```text
/**
 * BaseAcpTranslator: shared skeleton for the kimi / opencode ACP translators.
 *
 * Both agents' session/update notification envelopes, prompt-response
 * stopReason mapping, tool_call/tool_call_update normalization, usage_update
 * occupancy bookkeeping and self-produced turn_started events live here.
 * What genuinely diverges is the content channel:
 * kimi accumulates wire deltas into turn_diff snapshots (snapshot semantics,
 * see KimiAcpTranslator header), opencode / codebuddy forward `assistant`
 * deltas directly — that is the DEFAULT handleAgentMessageChunk here; kimi
 * overrides it. thought chunks use one default delta handler; codebuddy only
 * overrides the block id (from `_meta['codebuddy.ai/messageId']`).
 *
 * Extension points (all no-op or passthrough by default):
 *   handleAgentMessageChunk  — assistant text delta (default; kimi overrides)
 *   handleAgentThoughtChunk  — thinking delta (default; kimi overrides)
 *   handleRequestPermission  — approval rendering (abstract)
 *   handleOtherServerRequest                          — extra reverse RPC (kimi: elicitation)
 *   extractToolResultContent                          — tool_result content (default: rawOutput)
 *   extractToolCallArgsText                           — streaming-args source
 *                                                       (opencode/codebuddy/qoder: none)
 *   buildToolUseUpdate                                — tool_use patch from tool_call_update
 *   onUsageSample                                     — extra usage bookkeeping (opencode: cost)
 */
```

### L83 · `const PLAN_STATUS_ICONS = {`

```text
/**
 * Plan 条目 status → 渲染图标。未知/缺省 status 一律按 pending 渲染——
 * 两处调用点（ACP handlePlan / codex handleTurnPlanUpdated）注释都点名防
 * wire 枚举漂移，新增枚举值时只改这张表。
 */
```

### L96 · `export function renderPlanMarkdown(`

```text
/**
 * Plan entries → 「图标 + 标题」markdown 清单（每行一条，`\n` join）。
 * ACP 与 codex 双抄收编（R5）；subtitle 拼接、trim、空清单语义等差异留在
 * 各自调用点。
 */
```

### L115 · `function extractToolCallContentText(content: unknown[] | undefined): string | un`

```text
/**
 * Join the text payloads of a tool_call(/_update) content array
 * (`[{type:'content', content:{type:'text', text}}]` entries). Returns
 * undefined when no text entry exists (diff/terminal-only content).
 */
```

### L134 · `function acpChunkText(content: unknown): string | undefined {`

```text
/**
 * agent_message_chunk / agent_thought_chunk 的 content 文本提取。
 *
 * 契约形状是对象 `{type:'text', text}`。CodeBuddy 的 compact 广播
 * （`_meta['codebuddy.ai/isCompactInternal']`）把 content 发成数组
 * `[{type:'text', text}]`——translator 直接取 `.text` 得到 undefined，
 * 进 run-state 后成为 `content: undefined` 的 text 块，卡片截断层
 * `Buffer.byteLength(undefined)` 抛 TypeError 并经 fatal 通道退出进程。
 * 不符合契约的帧一律丢弃。
 */
```

### L150 · `export function acpStringify(value: unknown): string {`

```text
/**
 * Best-effort stringify for tracked rawInput objects (never throws).
 * 导出供各 translator 的审批 reason 复用。
 */
```

### L163 · `export function questionFromDescription(title: string, prop: ElicitationProperty`

```text
/**
 * elicitation 题面：完整题干在 description 首行；与 title 相同时用 title。
 * opencode / qoder 共用（两者只在选项 label / description 透传上有差异）。
 */
```

### L192 · `export function textFromRawOutput(rawOutput: unknown): unknown {`

```text
/**
 * tool_result rawOutput 的文本提取兜底链：对象取 `.text` 字符串、字符串原样、
 * 其余空串。codebuddy/qoder 的 tool_result 形状口径（qoder 沿用 codebuddy
 * 已验证的链）。
 */
```

### L219 · `export function approvalCommandFrom(`

```text
/**
 * 审批卡片 command 候选回退链 + 300 字截断（codebuddy/qoder 同款）。
 * 真机形状：Bash rawInput={command,description}、Read rawInput={file_path,limit}；
 * 卡片 command 列优先真实命令/文件路径（title 是带反引号的 shell 呈现串），
 * qoder 无 toolName 兜底（传 undefined 即可）。
 */
```

### L239 · `function trackBounded(map: Map<string, string>, key: string, value: string): voi`

```text
/**
 * 记录最新值并给 map 封顶（删最老 key，近似 LRU）。
 */
```

### L258 · `interface AcpLiveUsage {`

```text
/**
 * Live usage snapshot from usage_update. The ACP wire carries context
 * occupancy (`used`) and the model context window (`size`) — there is NO
 * input/output token split. input_tokens/output_tokens stay undefined so the
 * bridge falls back to per-agent transcript readback for cumulative stats.
 */
```

### L291 · `private availableCommands: AvailableCommand[] = [];`

```text
/**
   * Agent-advertised slash commands (available_commands_update). Kept off the
   * content stream: slash-command forwarding reads it, the card does not.
   */
```

### L299 · `private toolCallArgsByCallId = new Map<string, string>();`

```text
/**
   * Latest streaming-args text per tool call (keyed by wire toolCallId).
   * kimi ACP sends the permission request BEFORE tool.call.started (verified
   * against kimi 0.42.0): the request_permission toolCall
   * carries only title + a truncated summary in content, NO rawInput — the
   * full args only ever reach the client as accumulated text in the
   * tool_call/tool_call_update streaming deltas. Tracking them here lets the
   * approval handler correlate by toolCallId and recover the real command.
   */
```

### L310 · `private toolCallNameByCallId = new Map<string, string>();`

```text
/**
   * tool_use name recorded at tool_call time (kind mapping wins, else title).
   * A later tool_call_update may carry only a title (opencode's completed
   * update has neither kind nor rawInput); pairing it with the recorded name
   * lets a tool_use patch render the original title as a subtitle.
   */
```

### L318 · `handleNotification(method: string, params: unknown): AcpTranslatorEvent[] {`

```text
/**
   * Handle a notification from the ACP server and return translated events.
   * Wire envelope: {sessionId, update: {sessionUpdate: '<kind>', ...}} — the
   * discriminator is `update.sessionUpdate`.
   */
```

### L383 · `private handleSessionInfoUpdate(info: SessionInfoUpdateEvent): AcpTranslatorEven`

```text
/**
   * 会话标题更新 → session_info 事件（title 缺省时不发，避免空事件噪声）。
   * opencode 把 cancelled/failed 的 compaction 也发在这个通道上
   * （`_meta['opencode/compaction']`），先按 compaction 处理。
   */
```

### L445 · `protected handleCompactionUpdate(event: CompactionUpdateEvent): AcpTranslatorEve`

```text
/**
   * opencode compaction progress (client announced session.compaction).
   * Settled states become notices; in_progress is intentionally silent so a
   * long compaction does not add a permanent line to the card.
   */
```

### L480 · `handleServerRequest(id: number | string, method: string, params: unknown): AcpTr`

```text
/**
   * Handle a server request (reverse RPC from the ACP server). Subclasses
   * hook additional methods via handleOtherServerRequest.
   */
```

### L491 · `protected handleOtherServerRequest(`

```text
/**
   * Hook for server requests other than session/request_permission.
   * 默认只路由 elicitation/create（AskUserQuestion form）；其他扩展方法
   * （codebuddy 的 `_codebuddy.ai/*` 等）由子类整体覆写本钩子处理。
   */
```

### L507 · `protected handleElicitationCreate(`

```text
/**
   * elicitation/create（AskUserQuestion form）默认不处理：返回空数组交还
   * runner 自动兜底（不悬挂服务端）。支持 form 的 agent（kimi/qoder）覆写
   * 本钩子，用 buildElicitationQuestionEvent 承载公共脚手架。
   */
```

### L519 · `protected buildElicitationQuestionEvent(`

```text
/**
   * elicitation form 公共脚手架（kimi/qoder 仅属性解析器与日志前缀不同）：
   * requestedSchema.properties 按顺序经 toQuestion 解析
   * 为 UserQuestion[]，解析失败的逐题 warn 跳过；全失败返回 []（交还
   * runner 自动兜底）；form 级 message 作为卡片概要行（view.intro）透传，
   * 单题且 message 与题面相同时不重复。isOther=false 由各 parser 决定
   * （form 只接受声明选项，卡片隐藏自定义答案输入）。
   */
```

### L553 · `protected elicitationPropertyToQuestion(`

```text
/**
   * elicitation property → UserQuestion 的公共形状：title 必填作 header，
   * type:array → 多选，选项在 oneOf / items.anyOf 的 `const`。各 agent 只在
   * 「题面取 title 还是 description 首行」「选项是否透传 description / 用哪个
   * label」上有差异，通过参数表达；无题面/无选项返回 null（调用方逐题 warn）。
   */
```

### L592 · `produceTurnStarted(sessionId: string, turnId: string): AcpTurnStartedEvent {`

```text
/**
   * Produce a turn_started event. Called by the runner when session/prompt
   * is sent (no wire notification for this — self-produced).
   */
```

### L621 · `handlePromptResponse(sessionId: string, result: SessionPromptResult): AgentEvent`

```text
/**
   * Translate a prompt response into a result event.
   * stopReason: end_turn → success; cancelled → interrupted (independent
   * terminal state, must NOT merge into error); anything else
   * (max_tokens / refusal / …) → error.
   *
   * Error text comes from the upstream payload when the server forwarded one
   * (`error` / `_meta`), otherwise from the stopReason itself. See
   * prompt-error.ts for why no cause is inferred.
   */
```

### L660 · `private logPromptError(result: SessionPromptResult, detail: PromptErrorDetail): `

```text
/**
   * One warn line per failed prompt: the raw stopReason plus whether the server
   * forwarded a real message. Without it the card is the only record of a
   * failure, and a wrong card text cannot be traced back.
   */
```

### L673 · `produceErrorResult(sessionId: string, errorMessage: string): AgentEvent {`

```text
/**
   * Produce an error result event (for JSON-RPC errors during prompt).
   */
```

### L688 · `setOperationKind(kind: 'turn' | 'compact'): void {`

```text
/**
   * Set the operation kind (turn vs compact).
   */
```

### L699 · `protected handlePlan(event: AcpPlanEvent): AcpTranslatorEvent[] {`

```text
/**
   * plan update → PlanEvent（信息保真 不再显式丢弃）。
   * ACP PlanEntry: { content, priority, status }（status: pending/in_progress/
   * completed）。基类具体方法：kimi/opencode wire 结构相同，直接复用。
   */
```

### L717 · `protected handleToolCall(event: ToolCallEvent, _sessionId: string): AcpTranslato`

```text
/**
   * tool_call → assistant/tool_use. rawInput normalization is contractual:
   * missing → {} (lazy-create tool_call carries no rawInput field), string →
   * JSON.parse (older agents send JSON strings) — keeps the card from
   * crashing on undefined input.
   *
   * 信息保真 kind 命中 KIND_TO_TOOL 时用映射名渲染结构化面板；
   * title 与 name 不同时把 title 存到 content block 的 summary 字段
   * （渲染层做面板副标题）。
   */
```

### L829 · `protected getTrackedToolCallArgs(toolCallId: string): string | undefined {`

```text
/**
   * Latest tracked streaming-args text for a tool call (undefined when never
   * seen or already terminated). Approval handlers correlate
   * request_permission's toolCall.toolCallId against this to recover the real
   * command (see toolCallArgsByCallId).
   */
```

### L844 · `protected toolNameFromKind(kind: string | undefined): string | undefined {`

```text
/**
   * kind → canonical tool name (信息保真). Shared by the initial tool_call
   * handler and the tool_call_update patch builder so both agree on the name.
   */
```

### L852 · `protected extractToolCallArgsText(`

```text
/**
   * Streaming-args text carried by a tool_call/_update notification.
   *
   * Default: the notification's content text — kimi's events-map.ts encodes the
   * accumulated args there (toolCallDeltaToSessionUpdate: content.text =
   * accumulator.args), and the approval handler relies on it.
   *
   * opencode/codebuddy/qoder disable `toolArgsFromContent`: their content may
   * be an output snapshot, never args. Treating that output as args would
   * corrupt approval command recovery.
   */
```

### L869 · `protected readonly toolArgsFromContent: boolean = true;`

```text
/**
   * Whether tool args may be read from `content` text. Agents whose update
   * content is an output snapshot (not args) set this to false; args then come
   * from `rawInput` only.
   */
```

### L876 · `protected buildToolUseUpdate(_event: ToolCallUpdateEvent): AgentEvent | null {`

```text
/**
   * tool_call_update → optional tool_use patch event. When an update carries
   * richer identity than the initial tool_call did (opencode emits the
   * tool_call while args are still streaming, then delivers the real title /
   * rawInput in later updates), the returned `assistant`/`tool_use` block is
   * merged into the existing tool block by the card reducer (matched by id)
   * instead of creating a duplicate panel.
   *
   * Default: null (kimi self-produces its Bash tool_use from terminal/create
   * with the real command, so it needs no patch). opencode overrides.
   */
```

### L901 · `protected extractToolResultContent(event: ToolCallUpdateEvent): unknown {`

```text
/**
   * tool_result content extraction. Default: rawOutput passthrough (kimi
   * semantics). opencode overrides — its rawOutput is an OBJECT
   * ({output} / {error}).
   */
```

### L910 · `protected emitToolResultForNonTerminalUpdate(content: unknown): boolean {`

```text
/**
   * 非终态 tool_call_update 是否附带 tool_result。默认 true（opencode seam
   * 契约：in-progress 的输出快照随 tool_result 进面板）。kimi 覆写为
   * 「有内容才发」——它的 in-progress 只带流式 args，空 tool_result 会让
   * reducer 把运行中的工具提前置 ✅ + 空输出（终态丢失时面板停在错误的
   * 「已完成」）。
   */
```

### L922 · `protected handleUsageUpdate(event: UsageUpdateEvent): AcpTranslatorEvent[] {`

```text
/**
   * usage_update → context occupancy bookkeeping. The wire shape is
   * {used, size} (+ opencode: cost:{amount}) — context occupancy, not
   * cumulative tokens.
   */
```

### L940 · `protected liveUsageSnapshot(): ResultEvent['usage'] {`

```text
/**
   * ResultEvent.usage requires input_tokens/output_tokens: number, but the
   * ACP wire has no such split — the live snapshot is context occupancy only.
   * Cast is deliberate: consumers must tolerate undefined input/output.
   */
```

### L953 · `protected handleAgentMessageChunk(`

```text
/**
   * wire `content.text` → assistant 增量通道。opencode / codebuddy 语义相同
   * （delta 直通，无累积、无 turn_diff）；kimi 有自己的累积语义，覆写本方法。
   */
```

### L970 · `protected handleAgentThoughtChunk(`

```text
/**
   * Thinking delta → assistant thinking block. Default appends one delta;
   * agents that need snapshot semantics (kimi) override the whole handler.
   */
```

### L1006 · `protected handleRawInputPermission(`

```text
/**
   * codebuddy/qoder 同款审批视图：rawInput 取 command/reason，options 派生
   * availableDecisions。无 toolCall 时返回 []，由 runner 回 cancelled。
   */
```

### L1033 · `function compactionSummaryText(summary: unknown): string | undefined {`

```text
/**
 * opencode 的 compaction summary 是 `[{type:'text', text:'…'}]`；旧版/其他
 * agent 可能给纯字符串。只接受这两种形状，其他一律视为无摘要，避免把对象
 * 插值成 `[object Object]`。
 */
```

## src/runner/common/acp/base-acp-runner.ts

### L89 · `protected authFailureCwd: string | null = null;`

```text
/**
   * 本轮 cwd。上游 401 时要按 cwd 丢掉 ConnectionManager 里的常驻连接：
   * 长驻 ACP 子进程持有旧登录态，不释放的话后续 turn 复用同一条连接，
   * 用户重新登录后仍会持续 401（/restart 也救不回来）。
   */
```

### L136 · `protected captureInitializeResult(result: unknown): void {`

```text
/**
   * Record the initialize result (call from each subclass's `onConnected`).
   * Kept in the base so every gated operation reads the same snapshot.
   */
```

### L183 · `protected abstract applyTurnSettings(client: JsonRpcClient, sessionId: string): `

```text
/**
   * Apply turn-scoped settings on a fresh session: configured model and
   * permission/mode. kimi sends both unconditionally (fresh ACP sessions
   * always start in 'default'), opencode skips when the cached value already
   * matches. Failures are non-fatal (warn only).
   */
```

### L191 · `protected sessionSetupRetryDelaysMs(): number[] {`

```text
/**
   * session/new|resume retry policy. Default: no retry. Agents whose ACP
   * server sits behind a separately-starting service (opencode v2) override
   * this to absorb a transient `ServiceUnavailableError` without failing the
   * whole turn.
   */
```

### L211 · `protected turnSessionPlan(`

```text
/**
   * 本轮会话决策（setupTurn / runCompact 共用）。默认沿用既有语义：带
   * sessionId → session/resume，否则 session/new。
   *
   * 'reuse' = 会话已在当前连接上 open（如 qoder 长驻连接上一轮的会话保持
   * active，再发 session/resume 会被 CLI 拒绝 "already open (state=active)"
   * ，2026-11-07 真机实测），跳过建会话 RPC 直接 prompt。子类按各自 CLI 的
   * 语义覆写；默认恒不 reuse，kimi/opencode/codebuddy 行为不变。
   */
```

### L227 · `protected onCompactPromptFired(`

```text
/**
   * Dispatch the compact prompt result once fired. Default = 同步结算
   * （opencode / codebuddy 的 /compact 都在 prompt 结算前完成，无后台观察通道）：
   * 标准 prompt-settle 翻译 + 代际捕获。kimi 的压缩是后台任务，覆写本方法
   * 轮询 wire.jsonl 的新终态记录（§5.2）。
   */
```

### L282 · `private async setupSessionWithRetry<T>(cwd: string, fn: () => Promise<T>): Promi`

```text
/**
   * 建立会话（session/new|resume），重试耗尽后丢弃该 cwd 缓存的连接。
   *
   * 「服务端未就绪」类错误（isRetryableSessionSetupError）说明这个 agent server
   * 自身半死：opencode v2 的 location 在每轮拉起的 `opencode acp` 子进程里 boot，
   * boot 期间后台服务不可用会让它长期停在未激活，后续轮次复用同一连接只会重复
   * 失败——用户重启 opencode service 也治不好，因为连接缓存在本进程里
   * （4 次重试全失败，重启服务与 lark-remote 都无效）。丢掉连接
   * 后下一轮重新 spawn，拿到的是新进程的新状态。
   *
   * 只对声明为可重试的错误生效：kimi 等沿用默认 `isRetryableSessionSetupError`
   * = false，行为不变（session id 不存在之类的确定性失败不踢连接）。
   */
```

### L320 · `private applySessionRootParams(params: {`

```text
/**
   * Attach configured extra roots to session/new|resume. Only agents that
   * advertise `sessionCapabilities.additionalDirectories` get the field —
   * sending it to a server that did not advertise it can fail the whole
   * session setup (strict zod schemas reject unknown keys in some versions).
   */
```

### L408 · `async respondApproval(requestId: number | string, response: unknown): Promise<vo`

```text
/**
   * Respond to an approval server request. `response` is the bridge
   * ApprovalAction (`{ action: 'accept' | 'decline' | 'cancel' }`).
   */
```

### L426 · `protected buildApprovalOutcome(`

```text
/**
   * Agent-specific outcome encoding. 默认实现按 approvalKinds 把 bridge 动作
   * 映射为 permission optionId；kimi 的 question 桥另有形态，覆写本方法。
   */
```

### L477 · `protected handlePromptRejected(`

```text
/**
   * Standard prompt-settle translation: on resolve → result event (unless
   * stopRequested); on reject → error result (or warn when already stopped).
   * `context` only decorates the stopRequested warn line.
   */
```

### L512 · `private maybeHandleAuthenticationFailure(resultEvent: AgentEvent): void {`

```text
/**
   * translator 打标的 401 是身份失效信号：先丢掉本 cwd 的长驻连接，让下一轮
   * acquire 用磁盘上的新登录态重新 spawn。目录缓存 / 持久会话 / runner 槽位
   * 由 bridge 在消费这个 result 事件时一并清理（它同时持有这三份状态）。
   */
```

### L574 · `private buildPromptBlocks(text: string, opts?: SpawnOptions): SessionPromptConte`

```text
/**
   * User text plus native image blocks when the agent advertises
   * `promptCapabilities.image`. The `<file path>` reference from the text
   * prompt stays in place: it remains the stable handle for non-image files
   * and for agents without the capability.
   *
   * Reading is best-effort: a missing/oversized/unreadable image logs a warn
   * and is skipped, never failing the turn (the text path still works).
   */
```

### L775 · `protected dispatchNotification(method: string, params: unknown): void {`

```text
/**
   * Shared notification dispatch: translate, push, and refresh the
   * control-plane snapshots (advertised commands, /status config). Subclasses with
   * extra filtering call this after their own guard.
   */
```

### L801 · `protected handleServerRequest(id: number | string, method: string, params: unkno`

```text
/**
   * 默认 server-request 编排：translator 产出事件 → 登记审批 + 推流；
   * 无事件 → respondError(METHOD_NOT_FOUND)，否则服务端会一直挂着等回信。
   * kimi 覆写（terminal/* 反向 RPC + question elicitation 特判）。
   */
```

### L842 · `protected unparseableElicitationResponse(): unknown | undefined {`

```text
/**
   * 解析不出的 elicitation/create 的兜底响应；`undefined` 表示不支持表单的
   * agent 走默认 METHOD_NOT_FOUND。opencode / qoder 覆写为 `{action:'cancel'}`。
   */
```

## src/runner/common/result-usage.ts

### L13 · `interface NormalizedResultUsage {`

```text
/** Normalized, camelCase view of a `TokenUsage` payload.
 *
 *  **Naming rule** — canonical field names (`cache_read_tokens`,
 *  `cache_creation_tokens`) take priority over Anthropic native naming
 *  (`cache_read_input_tokens`, `cache_creation_input_tokens`). When both are
 *  present the canonical value wins; when only the native name exists it is
 *  used as a fallback.
 *
 *  **contextLength rule** — `total_tokens` (the agent-declared total) takes
 *  priority. When absent, contextLength is reconstructed as
 *  `input + cacheRead + cacheCreation + output` (missing cache components
 *  default to 0).
 */
```

## src/runner/common/await-spawn-error.ts

### L6 · `export function awaitSpawnError(`

```text
/**
 * Await the spawn `error` event when `proc.pid === undefined`.
 *
 * Node guarantees `error` for ENOENT/EACCES, but some binaries fail silently.
 * The timeout keeps the caller from hanging forever (and blocking the queue).
 */
```

## src/runner/codebuddy/acp/translator.ts

### L1 · `import type { UserQuestion } from '../../types.js';`

```text
/**
 * CodebuddyAcpTranslator: translates CodeBuddy ACP session/update notifications
 * and session/request_permission server requests into AgentEvents.
 *
 * Extends BaseAcpTranslator (shared envelope dispatch, prompt-response
 * stopReason mapping, tool_call normalization, usage occupancy). Content
 * channel: agent_message_chunk / agent_thought_chunk 的 `content.text` 是
 * 增量 delta（与 opencode 同语义），直接走 assistant 增量通道——无累积、
 * 无 turn_diff 快照。
 *
 * CodeBuddy 私有扩展（Agent Teams 成员消息/团队状态）不在这里处理：runner 的
 * handleNotification 先按 `_meta['codebuddy.ai/*']` 过滤（§9.28 同源教训——
 * 子线程/成员事件不得污染主会话时间线），进到 translator 的就是标准 ACP 事件。
 *
 * 工具事件：基类 rawInput 归一化 + kind→常用工具名映射；tool_result 内容从
 * rawOutput 对象取 `.text`（真机形状）。真量 token 在 usage_update 的
 * `_meta.usage`（`used/size` 恒 0），按 turn 累加后随 result 事件折叠。
 *
 * AskUserQuestion：CodeBuddy 2.181 在 ACP 下先发标准 `session/request_permission`
 * 做工具审批（options 仍是 allow/deny），题目放在 toolCall.rawInput.questions；
 * 真正的答案由客户端调 `_codebuddy.ai/resolveInterruption` 回传（interruption
 * 广播只发给 Web UI，stdio 连接被排除）。translator 在 request_permission 里
 * 识别 AskUserQuestion 并翻译成 kind:'question'；答案由 runner 回编。
 * `_codebuddy.ai/question` 扩展方法是另一条（Web UI / 未来版本）通道，保留兼容。
 */
```

### L59 · `protected override handleOtherServerRequest(`

```text
/**
   * CodeBuddy 私有扩展方法：AskUserQuestion 的结构化提问。
   * 入参：`{sessionId, toolCallId, inputType:'question', schema:{questions:[…]}}`，
   * 每题带 id（q_0…）、题干、header、options 与 multiSelect。翻译成公共
   * question 审批事件后，答案由 runner 按 q_{index} 回编。
   */
```

### L91 · `protected override extractToolResultContent(event: ToolCallUpdateEvent): unknown`

```text
/**
   * tool_result 内容提取：CodeBuddy 的 rawOutput 是对象
   * `{type:'text', text:'Stdout: …'}`（真机 2.142.0 实测），直接透传会把
   * 对象整个塞进卡片——取 `.text`；字符串原样（kimi 语义兜底）。
   */
```

### L100 · `protected override onUsageSample(event: UsageUpdateEvent): void {`

```text
/**
   * usage_update 的真量提取：CodeBuddy 的 `used/size` 恒为 0，token 明细在
   * `_meta.usage`（OpenAI 风格，真机实测）。一 turn 有多次模型请求 = 多条
   * usage_update，translator 按 turn 新建实例 → 实例内累加即为本 turn flow
   * （§9.21：多步 run 只取末条会低报）。口径：input = cache_miss（未命中
   * 缓存的输入）、cacheRead = cache_hit、output = completion（含 reasoning）。
   */
```

### L140 · `export function usageFromMeta(metaUsage: Record<string, unknown>): TurnFlow {`

```text
/**
 * E8：`_meta.usage`（OpenAI 风格）归一化成本 turn 一条 flow。口径：input =
 * cache_miss、cacheRead = cache_hit、output = completion。cache_miss 缺字段时
 * 按 prompt − cacheHit 兜底；cache_hit 缺字段时按
 * prompt_tokens_details.cached_tokens 兜底。字段缺失一律按 0，不抛。
 */
```

### L184 · `export function codebuddyQuestionPermissionContext(params: RequestPermissionPara`

```text
/**
 * `session/request_permission` 里的 AskUserQuestion 识别。
 *
 * CodeBuddy 2.181 的 ACP 服务端不会发 `_codebuddy.ai/question`：它把题目放在
 * 工具审批的 `toolCall.rawInput.questions` 里，答案必须由客户端另调
 * `_codebuddy.ai/resolveInterruption`。只有真名/title 命中、题目可解析且
 * sessionId + toolCallId 齐全时才返回上下文；否则按普通命令审批处理，
 * 避免渲染一张无法回传答案的假提问卡。
 */
```

### L238 · `function codebuddyQuestionsFromArray(raw: unknown): UserQuestion[] {`

```text
/**
 * 解析题目数组为公共 UserQuestion[]；缺题干/非对象的条目跳过。
 * CodeBuddy 的提问 UI 恒带自由文本输入，故不设 `isOther=false`（渲染层默认
 * 提供 Other 输入）。答案 key 由 runner 按问题序号编码成 q_0…q_n。
 */
```

## src/runner/codebuddy/acp/runner.ts

### L64 · `export const CODEBUDDY_RESOLVE_INTERRUPTION_METHOD = '_codebuddy.ai/resolveInter`

```text
/**
 * CodeBuddy 的 AskUserQuestion 答案回传扩展方法（client → server）。
 * 服务端把题目放在 request_permission 的 toolCall.rawInput 里，答案只能走
 * 这个通道；interruption 广播只发给 Web UI，stdio 连接收不到。
 */
```

### L104 · `interface SessionConfigOption {`

```text
/**
 * 会话配置回读（纯函数）。model 主通道是 `models.currentModelId`，
 * configOptions 的 `model` 仅在主通道缺席时兜底；sandbox 的 wire 值是
 * 'true'/'false' 字符串。未知字段保持缺失 → applyTurnSettings 按需下发
 * （fail open）。
 */
```

### L148 · `private sessionCurrent?: SessionCurrent;`

```text
/**
   * 会话当前配置（session/new|resume 的 configOptions 回读）。长驻连接跨 turn
   * 复用，三个 set_config_option 只在「目标 ≠ 会话当前」时下发；未回读到
   * （字段缺失）按需下发（fail open）。set_mode 不在此列——无条件下发。
   */
```

### L155 · `private readonly questionContexts = new Map<`

```text
/**
   * AskUserQuestion 的 request_permission 上下文：requestId → sessionId +
   * toolCallId。答案必须经 `_codebuddy.ai/resolveInterruption` 回传，不能只
   * 回 permission 的 optionId。
   */
```

### L199 · `protected override onSessionEstablished(result: SessionResumeResult | SessionNew`

```text
/**
   * 回读会话当前配置（session/new|resume 都带 configOptions，真机实测字段
   * 为 currentValue；model 另有 models.currentModelId）。未知字段保持缺失
   * → applyTurnSettings 按需下发（fail open）。
   */
```

### L212 · `private configOptionTargets(): Array<{`

```text
/**
   * model / thought_level / sandbox 三段 set_config_option 的同构目标表。
   * 语义：目标未配置（undefined）→ 跳过；会话当前已等于目标 → 跳过；
   * 失败仅告警不阻断（fail open，下一轮重试）。sandbox 的官方 option value
   * 是字符串 'true'/'false'，故单独给 toWire。
   */
```

### L289 · `protected override buildApprovalOutcome(`

```text
/**
   * `_codebuddy.ai/question` 扩展方法通道的回编（Web UI / 未来版本）：
   * bridge 的 `{问题文本: 答案}` → `{outcome:'submitted', answers:{q_0:…}}`。
   * 2.181 的 stdio 实际走 request_permission + resolveInterruption，由
   * respondApproval 拦截，不会进到这里。
   */
```

### L393 · `async updateApprovalMode(settings: { permissionMode?: string }): Promise<void> {`

```text
/**
   * Hot-apply a permission-mode change to the live ACP session.
   * 本地缓存始终更新（/s 立即反映新值）；会话在连时重发 session/set_mode。
   * 失败非致命：下一次 setupTurn 会重新套用缓存模式。
   */
```

### L411 · `protected override handleServerRequest(`

```text
/**
   * AskUserQuestion 的 extMethod 请求必须回信，否则服务端一直挂起等客户端。
   * 帧无法解析成问题时回 `{outcome:'cancelled'}`（工具侧按「用户拒绝回答」
   * 继续 turn），而不是默认的 METHOD_NOT_FOUND。
   */
```

### L475 · `function isCodebuddyMetaNoise(params: unknown): boolean {`

```text
/**
 * CodeBuddy 私有扩展噪声判定：`update._meta` 带 `codebuddy.ai/teamUpdate`
 * （团队状态推送）、`codebuddy.ai/memberEvent`（成员消息标记）或
 * `codebuddy.ai/isCompactInternal`（compact 广播）即不进主事件流。
 *
 * compact 广播不走标准 ACP 形状：`agent_message_chunk.content` 是数组
 * `[{type:'text', text:'<conversation_history_summary>…'}]`，且正文是内部
 * 摘要标记，不应作为回答正文渲染。
 */
```

### L497

```text
/**
 * bridge 的 `{问题文本: 答案}` → CodeBuddy `answers{q_0…q_n}`。
 * 未答题不补空值（与 Kimi elicitation 同口径）；多选保留数组，服务端
 * 在 callAskUserQuestion 里自行 join。key 固定用序号——服务端按
 * `q_${index}` 回查题面，与请求里的 id 同源。
 */
```

## src/runner/registry.ts

### L4 · `export class AgentRegistry {`

```text
/**
 * Registry of agent factories, keyed by `AgentKind`. `src/wiring/runners.ts` registers one
 * factory per available agent at startup; `Bridge.getRunner(cwd)` looks
 * up `config.defaultAgent` here to pick the concrete runner.
 *
 * Singleton caching: the factory MAY cache its instance internally. All
 * local-subprocess agents (claude/codex/opencode/pi/kimi) are
 * workspace-lifetime (long-lived session); dsh is HTTP+WS direct connection
 * (no local subprocess). Each factory returns a runner per call.
 *
 * Dynamic config reload: factories read the latest config through the
 * registry, enabling runtime config changes to take effect.
 */
```

## src/runner/question-common.ts

### L19 · `export function makeQuestionApprovalEvent(`

```text
/**
 * 构造标准 question approval_requested 事件。
 * availableDecisions 恒为空数组：提问只能作答或跳过（decline/cancel 是
 * coordinator 的通用安全兜底），不允许 accept/decline 按钮混入提问卡。
 */
```

### L49 · `export function mapAnswersByIndex(`

```text
/**
 * 按问题顺序把 coordinator 回传的 {问题文本: 值} 展开成索引对齐数组。
 * 未作答的问题对应 undefined，由各 runner 决定协议编码（跳过/空 answers）。
 */
```

### L60 · `export function encodeAnswersByIndex(`

```text
/**
 * 按问题顺序把答案编码成协议载荷，键名由 keyFor 决定（各 agent 协议不同）：
 * 多选题值过滤空串后回数组（全空则整题跳过），单选题取首个字符串。
 * 未作答（undefined）与空值整题跳过，不产生空键。
 */
```

## src/runner/qoder/acp/translator.ts

### L56 · `protected override handleElicitationCreate(`

```text
/**
   * Qoder elicitation form 的属性解析：字段 title 是短 header
   * （`header || question`），完整题干在 description 第一行（后续行是
   * `label: description` 的选项说明），因此 question 取 description 首行，
   * header 取 title；两者相同时直接用 title。选项在 oneOf / items.anyOf 的
   * `const`。form 只接受声明选项 → isOther=false（卡片隐藏自定义答案输入）。
   * 公共脚手架（顺序解析 / 逐题 warn / intro 透传）在基类。
   */
```

## src/runner/qoder/acp/runner.ts

### L106 · `private connectionSessionId: string | null = null;`

```text
/**
   * 当前连接上已 open 的会话（1.1.84 真机：turn 结束后会话保持 active，对其
   * 再发 session/resume 会被拒 "already open (state=active)"）。连接重建
   * （onConnected）或断开（onConnectionClosed）时清零。
   */
```

### L153 · `protected async applyTurnSettings(client: JsonRpcClient, sessionId: string): Pro`

```text
/**
   * 权限模式下发：无条件发（含 'default'，防止长驻连接滞留旧模式——codebuddy
   * 同源教训）。失败非致命（warn only，下一轮 setupTurn 重试）。
   */
```

### L195 · `protected override turnSessionPlan(`

```text
/**
   * 同连接同会话直接复用（跳过 session/resume）：qoder 对已 open 的会话再
   * resume 会报 "already open (state=active)"（2026-11-07 真机）。连接重建/
   * 断开时记录已清零，冷连接照常 resume。
   */
```

## src/runner/kimi/acp/translator.ts

### L1 · `import type { ApprovalView, UserQuestion } from '../../types.js';`

```text
/**
 * KimiAcpTranslator: translates ACP session/update notifications and
 * session/request_permission server requests into AgentEvents.
 *
 * Extends BaseAcpTranslator (shared envelope dispatch, prompt-response
 * stopReason mapping, tool_call normalization, usage occupancy). Kimi's
 * divergence from opencode is the content channel: per-turn stateful —
 * accumulates text/thinking deltas and emits turn_diff snapshots (NOT
 * assistant deltas — see handleAgentMessageChunk), plus question elicitation.
 *
 * Wire envelope (source: kimi-code packages/acp-server/src/events-map.ts,
 * verified against kimi 0.36.0):
 *   session/update params = {sessionId, update: {sessionUpdate: '<kind>', ...}}
 *   — the discriminator is `update.sessionUpdate`, NOT a nested `event.type`.
 *
 * Event mapping:
 *   agent_message_chunk   → turn_diff text snapshot (content.text accumulation)
 *   agent_thought_chunk   → turn_diff reasoning snapshot (content.text accumulation)
 *   tool_call / tool_call_update / usage_update / plan / control-plane noise →
 *                         base class (BaseAcpTranslator)
 *   prompt stopReason:'end_turn'   → result success
 *   prompt stopReason:'cancelled'  → result interrupted (独立终态)
 *   prompt other stopReason/error  → result error
 *   turn_started (self-produced)   → operationKind 'turn'/'compaction'
 *   session/request_permission     → approval_requested（含 question 桥）
 *   elicitation/create             → question approval event
 */
```

### L44 · `const TEXT_ITEM_ID = 'text';`

```text
/**
 * Fixed snapshot item ids: ACP has exactly one text stream and one thinking
 * stream per turn (no itemId on the wire), so turn_diff snapshots use these
 * stable ids for in-place block replacement.
 */
```

### L59 · `protected override emitToolResultForNonTerminalUpdate(content: unknown): boolean`

```text
/**
   * 非终态 tool_call_update 不附带空 tool_result：kimi 非 Bash 工具的
   * in-progress 只带流式 args（rawOutput 缺省 → content ''），空 tool_result
   * 会让 reducer 把运行中的工具提前置 ✅ + 空输出（终态到达后自愈，但终态
   * 丢失时面板停在错误的「已完成」）。opencode 走基类默认 true（其
   * in-progress 带输出快照，seam 契约钉死要发）。
   */
```

### L111 · `private appendTurnDiffSnapshot(`

```text
/**
   * delta→snapshot 公共机制（text / reasoning 两通道共用）：按 itemId 累积
   * wire delta，emit 整段 turn_diff 快照（reducer 原地替换而非追加）。
   * refreshTimestamp 把卡片块锚点刷新为本次 diff 时间——整轮累积流在工具
   * 间隙仍会续写，首见时间会让标题与 move-to-end 后的位置看起来“乱序”。
   */
```

### L201 · `protected override handleElicitationCreate(`

```text
/**
   * Kimi elicitation form 的属性解析：type:array → 多选；oneOf/anyOf const →
   * 选项 label；title → header??question。form 会丢弃非声明选项值 →
   * isOther=false（卡片隐藏自定义答案输入）。公共脚手架（顺序解析 / 逐题
   * warn / form 级 message 作 view.intro 透传——题面完整文本只在 form 级
   * message 里合并出现）在基类。
   */
```

### L217 · `private handlePermissionQuestion(`

```text
/**
   * request_permission 兜底桥（elicitation/create 失败或旧版 kimi）：
   * 选项为 q{n}_opt_{i}（allow_once，label 直取 name）+ q{n}_skip（reject_once，
   * 跳过语义）。单题单选、无 Other（kimi 桥丢弃非声明值）。
   */
```

### L284 · `function extractPermissionSummaryText(content: unknown): string | undefined {`

```text
/**
 * request_permission toolCall.content 里的摘要文本（kimi 0.42：
 * "Requesting approval to Running: <cmd>…"，约 64 字符截断）。无文本返回
 * undefined。
 */
```

## src/runner/kimi/acp/runner.ts

### L88 · `thinkingEffort?: string;`

```text
/**
   * 思考强度（`low`|`high`|`max`，取值由 `KIMI_THINKING_EFFORTS` 校验）。
   * 经 `session/set_config_option {configId:'thinking'}` 下发；不下发则跑
   * kimi 服务端默认档（配置卡片存了也不生效）。
   */
```

### L163 · `createCompactionRecordTracker?(`

```text
/**
   * 增量追踪器（kimi reader 实现）：轮询期间免全量重读。可选——未实现时
   * 回退一次性 readCompactionRecords（每秒全量读 + 全量 parse 的旧口径）。
   */
```

### L173 · `function toAcpMode(mode: 'manual' | 'auto' | 'yolo'): AcpMode {`

```text
/**
 * Map user-facing permission mode to ACP mode id.
 *
 * ACP layer mode ids (acp-server/src/modes.ts:49):
 *   default → permission manual
 *   auto    → permission auto
 *   yolo    → permission yolo
 *   plan    → not exposed in v1
 *
 * This is not self-invented naming — both are official enums at their
 * respective layers. The mapping happens only at the ACP boundary.
 */
```

### L329 · `private compactBaselineRecords: CompactionRecordLike[] = [];`

```text
/**
   * §5.2 compaction baseline: wire.jsonl records sampled by compactBaseline()
   * BEFORE the compact prompt fires (reset per compact run). onCompactPromptFired
   * derives both the terminal-count baseline and the total-count probe from it.
   */
```

### L345 · `private bashToolCallIds = new Set<string>();`

```text
/**
   * kimi 服务端对 Bash 工具的 tool_call/tool_call_update 通知（title='Bash'）。
   * Bash 的真实执行走 terminal/* reverse RPC 下放客户端，tool 事件由本 runner
   * 自产（tool_use 带命令、tool_result 带本地输出）；这些通知必须过滤，否则
   * 卡片出现双份 Bash 面板（通知版无 rawInput、terminal embed 无 rawOutput，
   * 只能渲染「_无输出_」）。收集到的 toolCallId 用于过滤对应的 update。
   */
```

### L360 · `private readonly shell: ShellBackend = createShellBackend();`

```text
/**
   * shell seam：terminal/create 的可执行解析走这里。kimi 的
   * ACP 服务端固定要 `bash -c`，win32 上没有 Git Bash 时必须在 seam 里变成
   * 明确错误，而不是一个语焉不详的 spawn ENOENT。
   */
```

### L483 · `protected override compactBaseline(sessionId: string, opts: SpawnOptions): numbe`

```text
/**
   * §5.2: compaction is a BACKGROUND task — the prompt settles before the
   * wire.jsonl terminal record lands. Baselines are captured BEFORE the
   * compact prompt fires (see compactBaseline override — a begin record
   * landing after the fire must count as new activity, not baseline), then
   * wait for a NEW terminal (complete/apply → completed; cancel → cancelled)
   * before producing the result. There is NO total timeout — silence beyond
   * compactIdleTimeoutMs yields 'unknown' (never a fake success). Keeps the
   * connection alive while the background compaction finishes — otherwise
   * dispose/exit kills it and the record never lands.
   */
```

### L583 · `private awaitCompactionOutcome(input: {`

```text
/**
   * 语义等待在 prompt 触发的那一刻武装。引擎静默超过 compactIdleTimeoutMs
   * 就给出 compact 语义终态，不等 session/prompt 结算——否则挂住的 prompt 会把
   * 用户拖到通用 turnIdleTimeout（默认 30min），拿到的还是一个语义泛化的 turn
   * 超时，而不是「压缩状态未知 / 可重试」。
   */
```

### L628 · `protected override get approvalKinds(): AcpApprovalKinds {`

```text
/**
   * kimi 的 question 桥形态不同，覆写默认的 permission 映射。getter 仅用于
   * 满足 BaseAcpRunner 的抽象契约（本类实际走 override，不会消费它）。
   */
```

### L657 · `async updateApprovalMode(settings: {`

```text
/**
   * Hot-apply a permission-mode change to the live ACP session.
   *
   * The local cache is always updated so `getStatusInfo()` (and therefore
   * `/s`) reflects the new mode immediately. When a session is connected,
   * re-sends `session/set_mode` so the running session picks up the new mode
   * without waiting for the runner to be evicted/recreated. Failure is
   * non-fatal: the next setupTurn re-applies the cached mode unconditionally.
   */
```

### L679 · `private async waitForCompactionTerminal(`

```text
/**
   * §5.2: 等 wire.jsonl 出现 NEW 压缩终态记录，返回判别结果而非 void。
   *
   * 压缩是完整 LLM 请求（引擎 ≤5 次重试 + overflow 收缩重试），时长无上限；
   * 旧「固定 30s 超时 = 成功」已删除。出口：
   *   completed — 观察到 full_compaction.complete / context.apply_compaction；
   *   cancelled — 观察到 full_compaction.cancel（API 失败/abort 与用户取消共用，
   *               绝不当成功）；
   *   stopped   — 等待中 stop()/forceFinish（consumeTurn 产 interrupted 兜底）；
   *   unknown   — 距上次观察到任何新 compaction 记录（begin/terminal）超过
   *               compactIdleTimeoutMs（沉默超时，压缩可能仍在后台进行）。
   * 观察到新记录即重置沉默时钟，并顺带重置 turn idle 时钟（lastEventAt +
   * wakeWaiters），避免数分钟的压缩被 consumeTurn 滚动空闲看门狗误杀。
   */
```

### L831 · `private async handleTerminalRequest(`

```text
/**
   * Handle a kimi terminal/* reverse RPC by spawning a one-shot local process.
   *
   * 契约（kimi-code acp-terminal/acpTerminalRunner.ts）：
   *   create → 立即回 {terminalId}，进程异步跑，不阻塞 RPC；
   *   output → 回累计 stdout（非增量，服务端按 emitted 偏移切片）；
   *   wait_for_exit → 未退出则等 exit 再回 {exitCode, signal}；
   *   kill/release → 杀进程并回 {}。
   */
```

### L939 · `private spawnTerminalProcess(`

```text
/**
   * 走 shell seam：argv 逐 token 保留，只把「可执行文件在哪」收口——win32 上
   * Git Bash 缺失时在这里抛 ShellUnavailableError，由 handleTerminalRequest 转成
   * 明确的 Terminal request failed 回执，而不是一个语焉不详的 spawn ENOENT。
   */
```

### L991 · `private wireTerminalExit(`

```text
/**
   * 退出/错误收尾管线：tool_result 必须先入队，再放行 `wait_for_exit`。
   */
```

### L1080 · `private requireTerminal(id: number | string, terminalId: string): TerminalHandle`

```text
/**
   * 取 terminal handle；不存在时回 INVALID_PARAMS 错误并返回 undefined，
   * 调用方直接 return（terminal/output、wait_for_exit、kill、release 四个
   * handler 共用的 get+respondError 守卫）。
   */
```

## src/runner/opencode/acp/translator.ts

### L64 · `protected override extractToolResultContent(event: ToolCallUpdateEvent): unknown`

```text
/**
   * opencode rawOutput is an OBJECT (tool.ts): completed →
   * {output, metadata?}; failed → {error, metadata}; in_progress →
   * content[] with shell output snapshot.
   */
```

### L90 · `/**`

```text
/**
   * opencode tool args always arrive as rawInput (`XC`/`BP`), never as content
   * text. A tool_call_update's content is the shell OUTPUT snapshot (`WP`), so
   * inheriting the base args-tracking would record output as if it were the
   * command — the corruption this override prevents. Return undefined: nothing
   * to track from content (rawInput tracking in the base still applies).
   */
```

### L180 · `protected override handleElicitationCreate(`

```text
/**
   * AskUserQuestion form (initialize declared `elicitation.form`). opencode
   * uses the standard schema: enum values in `oneOf[].const` /
   * `items.anyOf[].const`, `title` as the short header. When a description is
   * present its first line is the full question (qoder/kimi shape); otherwise
   * the title is the question. Unparseable forms are answered `cancel` by the
   * runner.
   */
```

## src/runner/opencode/acp/error-monitor.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * OpencodeLogErrorMonitor: watches opencode's own log file for LLM stream
 * errors of the active ACP session and reports them immediately.
 *
 * Why this exists: opencode ACP (v1.18.x and v2.0.x) does NOT forward retry/error state
 * to the client over the ACP protocol. Its session/update notifications are
 * limited to content deltas (agent_message_chunk / agent_thought_chunk /
 * tool_call / tool_call_update), usage and available-commands updates — there
 * is no error/retry/status event type, and session/list carries no status.
 * When a retryable provider error hits (e.g. opencode-go "Weekly usage limit
 * reached"), the session enters a retry backoff (often the full reset time,
 * ~1h) and session/prompt stays pending with zero events, so the client would
 * hang until its own idle watchdog.
 *
 * The only channel that carries the real error is opencode's own log file
 * (`$XDG_DATA_HOME/opencode/log/opencode.log`), where every LLM stream
 * failure is written as `message="stream error" ... session.id=<id>
 * small=false ... error.error="<reason>"`.
 *
 * This monitor tails the log (delta from the turn-start offset), scoped to
 * the active sessionId + `small=false` (main turn; the `small=true` title
 * stream must not kill the turn). Only limit/quota-class errors trigger the
 * callback — they are the ones opencode backs off for a long time; transient
 * 5xx/network errors retry in seconds and must be left to opencode's own
 * retry loop (the idle watchdog remains the fallback for silent hangs).
 */
```

### L50 · `export function resolveOpencodeLogPath(): string {`

```text
/**
 * Resolve opencode's log file path from the XDG data dir
 * (`$XDG_DATA_HOME/opencode/log/opencode.log`, default
 * `~/.local/share/opencode/log/opencode.log`). Matches opencode's own
 * data-dir layout (verified against v1.18.x and v2.0.32 `debug paths`).
 */
```

### L115 · `private noteIoError(err: unknown): void {`

```text
/**
   * 监视器自身读不到日志时留痕（同一条最多每分钟一次）。ENOENT 通常是日志
   * 还没生成，属正常空态，不记。
   */
```

## src/runner/opencode/acp/runner.ts

### L58 · `acpArgs?: string[];`

```text
/** Args to spawn the ACP server with. Defaults to `['acp']`. Note: no
   *  explicit `--cwd` — opencode acp defaults --cwd to the process cwd, which
   *  the transport already sets to the cwd (cli/cmd/acp.ts:13-17). */
```

### L159 · `private startErrorMonitor(sessionId: string): void {`

```text
/**
   * Start watching opencode's own log for LLM stream errors of the active
   * session. opencode ACP does not surface retry/error state to the client
   * (no error/status notification type, session/list has no status field), so
   * the log is the only channel that carries the real provider error. Without
   * this, a quota error (e.g. opencode-go weekly limit) leaves session/prompt
   * pending for the full retry-after backoff (~1h) and the Feishu card hangs
   * until the idle watchdog.
   */
```

### L227 · `protected override buildApprovalOutcome(`

```text
/**
   * AskUserQuestion replies: the form channel expects
   * `{action:'accept', content:{q0..qn}}`; decline/cancel/超时 map to the
   * corresponding action. Non-question approvals keep the optionId mapping.
   */
```

### L248 · `protected override sessionSetupRetryDelaysMs(): number[] {`

```text
/**
   * opencode 2 is ACP client → shared background daemon. The daemon can be
   * starting or still activating location plugins when the first session is
   * created; both surface as a JSON-RPC internal error. Retry a few times
   * before failing the turn.
   *
   * 单次 attempt 自身还要等 opencode 侧超时（~10s），所以真实窗口 ≈ Σdelay +
   * 每次的等待。daemon 刚重启时 `/api/model` 会因模型目录拉取
   * 超时连续 503 约 7 分钟，旧退避 0.5/1.5/3s（合计 ~45s）全落在这段里，4 次
   * 重试无一成功。现在铺到 ~75s + 每次超时 ≈ 2 分钟，覆盖一次冷启动窗口，
   * 又不至于让真故障的用户干等太久。
   */
```

### L271 · `protected override enrichSessionSetupError(err: unknown): Error {`

```text
/**
   * 用户可见文案。这里刻意**不**建议 `opencode service restart`：卡住的是
   * opencode 的模型目录/位置服务冷启动，重启只会清掉刚热好的状态、重新回到
   * 同一个窗口（照提示重启两次仍然失败，等几分钟自己好了）。
   */
```

### L298 · `async updateApprovalMode(settings: { mode?: 'build' | 'plan' }): Promise<void> {`

```text
/**
   * Hot-apply a mode change to the live ACP session.
   *
   * opencode's session/set_mode sends no notification — the client refreshes
   * the local mode view itself. The local mode is always updated so
   * `getStatusInfo()` (and therefore `/s`) reflects the new value
   * immediately; when a session is connected, also re-sends session/set_mode
   * so the running session picks up the new mode without waiting for the
   * runner to be evicted/recreated. Failure is non-fatal: the next setupTurn
   * re-applies the cached mode when it differs from the session's current
   * mode.
   */
```

### L322 · `private trackConfigOptions(result: { configOptions?: unknown }): void {`

```text
/**
   * Track the current session mode and model from a session/new|resume
   * result's configOptions (opencode buildModeSelectOption/buildModelSelectOption:
   * {id, category, currentValue}).
   */
```

### L371 · `private handleChildSessionUpdate(params: unknown): void {`

```text
/**
   * opencode subagent activity (declared via
   * `_meta['opencode/child-session-updates']`). Child tool calls are forwarded
   * into the parent card with the child id prefixed, so a subagent's work is
   * visible without polluting the parent transcript; text deltas are ignored
   * (they belong to the child transcript). The first frame of each child adds
   * one notice line so the panel has a title.
   */
```

## src/platform/identity.ts

### L126 · `export async function queryProcessIdentity(`

```text
/**
 * 查询进程身份；进程不存在或查询失败返回 null。
 */
```

### L162 · `export function tokenizeCommandLine(commandLine: string): string[] {`

```text
/**
 * 引号感知的命令行 tokenizer：双引号段不按空白拆分。CIM 的 CommandLine 里
 * "C:\Program Files\nodejs\node.exe" 这类含空格路径必须整段保留，朴素
 * split(/\s+/) 会切碎 token 导致身份假阴性。
 */
```

### L190 · `export function binaryName(token: string, platform: NodeJS.Platform = currentPla`

```text
/**
 * 取命令行 token 的「去掉扩展名的 basename」，用于与期望二进制名比较。
 *
 * 导出是给「自己记录进程名」的调用方（InstanceLock 写锁文件）复用同一口径：
 * 记录值与比较口径若各写一份，锁会永远判「名字不符 → 陈旧」，自造一次新的
 * half-migration。win32 上 `.cmd` 垫片（`node_modules/.bin/claude.cmd`）也靠
 * 这里的去扩展名把 `claude.cmd` 归一成 `claude`。
 */
```

### L272 · `function decideIdentity(`

```text
/**
 * 身份快照 → 判定。async/sync 两条取快照的路径共用这一处比较逻辑：口径若各写
 * 一份，迟早会因为「只在一个路径上收紧规则」而分裂成两种身份语义。
 */
```

### L297 · `export function verifyPidIdentityVerdictSync(`

```text
/**
 * 同步版判定，给无法 await 的调用方（`SpawningRunner.killOrphan`——Bridge.getRunner
 * 是同步方法，异步化会级联整个 runner 接口）。
 *
 * posix 用 `execFileSync('ps', ...)`，与 `queryProcessIdentity` 的 posix 分支是
 * 同一条命令、同一个超时；win32 **恒返回 `unknown`**——CIM 必须经 PowerShell
 * 收 stdout，没有同步形态。`unknown` 在 killOrphan 的 fail-closed 语义下就是
 * 「不杀 + 清陈旧 pid 文件」，与异步路径一致，因此不是能力缺失而是正确的降级。
 *
 * 严禁在这里退回「跳过身份校验直接 kill(pid, 0)」的旧行为：那正是本次迁移
 * 要堵的洞（pid 被系统回收给无关进程时会误杀）。
 */
```

## src/platform/path.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * PathKit — 跨平台路径语义。
 *
 * 所有 cwd 相等性判断、会话目录编码、pid 文件名后缀、spawn cwd 前统一走本模块。
 * 语义映射：
 *   samePath(a, b):   win32/darwin 默认大小写不敏感 + 分隔符不敏感；linux 严格相等
 *   displayName(p):   path.basename（win32 原生认识 \ 与 /）
 *
 * 全部函数接受显式 `platform` 参数（默认 currentPlatform），使 win32 语义
 * 可在任意宿主的单元测试中验证。
 */
```

### L20 · `export function safeRealpath(cwd: string, onFailure?: (err: unknown) => void): s`

```text
/**
 * realpath 归一（macOS `/tmp` → `/private/tmp`），失败回退原样输入。
 *
 * 各 session reader 此前有三种口径：静默回退（opencode）、回退 + warn（kimi
 * 单会话读）、裸调让一次 ENOENT 把整张会话列表清掉（kimi list）。统一成
 * 「回退优先于丢结果」，失败原因交给调用方记日志（`onFailure`），因为
 * ENOENT（陈旧 cwd）是正常空态、EACCES/EBUSY 才需要留痕。
 */
```

### L69 · `export function encodeProjectDirName(cwd: string, opts?: PathOptions): string {`

```text
/**
 * cwd → 会话项目目录名（Claude/qoder 的 on-disk 编码，lossy N-to-N）。
 *
 * 只可用于**定位**目录，绝不可反解回 cwd——cwd 必须从 JSONL 内容读取
 * （否则 /resume & /cd 路径会错乱）。
 *
 * posix：`/` → `-`（`_` 同样归一，与 Claude Code 一致）。
 * win32：`\` 与 `/` **都是**分隔符、`:` 是非法文件名字符，三者都必须归一，
 * 否则 `C:\Users\x\proj` 会原样拼进目录名，mkdir/stat 必然失败。
 * 反过来，posix 上 `:` 是**合法**文件名字符，不能动——否则既有目录定位不到。
 *
 * 注意：pi 的落盘规则**不同**（保留 `_`、只归一 `/ \ :`），pi reader 自带
 * 编码，不走本函数——勿把两套约定合并。
 */
```

## src/platform/cwd.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * 进程 cwd 可用性探测（spawn 前置校验）。
 *
 * 长驻进程的 cwd 是外部可变状态：启动目录被删除/改名/卷卸载后，进程仍持有
 * 旧目录 inode，但路径已不可解析。Bun 的 spawn 会把缓存的 cwd 原样传给
 * posix_spawn —— 未显式指定 cwd 的子进程因此全部 ENOENT（Node 不传 cwd 时
 * 走 AT_FDCWD，不受影响）。所有缺省 cwd 的 spawn 都必须先过本模块，失效就
 * 回退 home，避免一个被删的启动目录拖垮目录探测、/restart、/update 等全部
 * 子进程链路。
 */
```

## src/platform/select.ts

### L1 · `export const currentPlatform: NodeJS.Platform = process.platform;`

```text
/**
 * 平台选择的唯一入口。
 *
 * `process.platform` 的读取只允许发生在本文件；其余模块一律导入
 * `currentPlatform` / `isWin32`，或接受显式 platform 参数（便于在任意
 * 宿主上单测 win32 语义）。
 */
```

## src/platform/cli-command.ts

### L1 · `import { spawnProcess, spawnProcessSync } from './spawn.js';`

```text
/**
 * 跑一个 CLI 子命令并收集 stdout —— agent 配置探测（codex `debug models`、
 * pi `--list-models`）的共用实现。
 *
 * 必须经 platform/spawn（cross-spawn）而非裸 execFileSync：agent CLI 多为 npm
 * 全局安装的 .cmd 垫片，win32 上 execFileSync 不做 PATHEXT 解析 —— 裸名会被
 * 解析到无扩展名的 sh 脚本（给 Git Bash/WSL 用的那份），Windows 原生执行直接
 * 失败（bun 下 exit 1「系统找不到指定的路径」，node 下 ENOENT）；而
 * execFileSync('x.cmd') 又因 execFile 不经 shell 直接 EINVAL。cross-spawn 与
 * runner spawn 走同一垫片执行路径（posix 直通）。
 *
 * stderr 参与 pipe：失败信息带 stderr 片段，避免只留一句无诊断价值的
 * "Command failed"（历史教训：真因只存在于被丢弃的 stderr 里）。
 */
```

### L54 · `export function runTextCommandAsync(`

```text
/**
 * 异步跑完一条命令，流式收集 stdout。与同步路径同超时 / 输出上限；
 * stdout 超上限主动 kill（对齐 execFile maxBuffer 语义）。
 */
```

## src/platform/spawn.ts

### L29 · `export function spawnProcess(`

```text
/**
 * cross-spawn 包装：posix 直通，win32 PATHEXT + 垫片 cmd.exe 受控执行。
 *
 * 默认注入 `windowsHide: true`：win32 上 .cmd/.bat 垫片经 cmd.exe 执行时，
 * 不加该选项会闪控制台窗口（测试批量拉起 mock agent 时尤其明显）。该选项
 * 在 posix 上被 Node 直接忽略（Windows-only），因此默认值零跨平台影响；
 * 调用方显式传 `windowsHide: false` 仍可覆盖。
 */
```

### L54 · `export function mergeProcessEnv(`

```text
/**
 * env 覆盖合并：先按不区分大小写删除 base 中的同名旧键，再设新值。
 * Windows env 键大小写不敏感，`{...process.env, PATH:x}` 会产生 `PATH`/`Path`
 * 双键。注意 posix 上并非普通 spread：base 中大小写不同名的键（如
 * `Path`）也会被删除，而非与 `PATH` 并存——可接受（posix 语义键为全大写
 * `PATH`，大小写变体本身就不是语义键），但语义与 spread 不同，勿混淆。
 */
```

### L80 · `export function useDetachedProcessGroup(platform: NodeJS.Platform = currentPlatf`

```text
/**
 * 是否需要为子进程建独立进程组（`spawn` 的 `detached: true`）。
 *
 * posix：Terminator 的组杀用负 PID（`kill(-pgid)`），子进程必须是组长，
 * 否则 kill 抛 ESRCH 被吞，停止/清理链路全失效。
 *
 * win32：组杀已由 terminator 的 `taskkill /PID <pid> /T /F` 树杀替代，不需要
 * 进程组；而 `detached: true` 会让 **`.cmd` 垫片丢掉父进程的 stdio 管道** ——
 * Windows 上 `DETACHED_PROCESS` 下 cmd.exe 另建控制台并重绑标准句柄，于是
 * 子进程（npm 安装的 agent 全是 `.cmd` 垫片）的 stdout/stderr 永不抵达父进程，
 * 表现为 agent 全程静默、turn 超时。实测 `windowsHide: true` 不能改善，
 * 因此 「保留 detached + windowsHide」的假设据此修正为「win32 不
 * detached」。调用方应同时传 `windowsHide: true`，避免 cmd.exe 闪控制台窗口。
 */
```

### L98 · `export function isWindowsCommandNotFoundLine(`

```text
/**
 * win32 command-not-found 行嗅探：命中即视为「命令缺失」失败而非
 * 普通非零退出。platform 注入使其在任意宿主可测。
 */
```

## src/platform/terminator-win32.ts

### L92 · `async function cooperativeStop(`

```text
/**
 * 优雅停止：协议通道 → grace 等待 → 仍存活则树杀。
 * 调用前已确认进程存活且有 pid。
 */
```

## src/platform/types.ts

### L1 · `/**`

```text
/**
 * 平台 seam 纯类型。
 */
```

### L5 · `export interface LaunchSpec {`

```text
/**
 * spawn 发现规格 —— resolveExecutable 的产出（仅探测/诊断用）。
 * v2 收窄：.cmd 垫片命中即报告垫片路径本身，不再解析内容定位入口；
 * 执行统一走 platform/spawn.ts 的 cross-spawn 包装。
 */
```

## src/platform/shell.ts

### L36 · `spawn(command: string, opts: { cwd: string; options?: SpawnOptions }): ChildProc`

```text
/**
   * 执行 command。`options` 透传给底层 spawn（如 stdio/detached）；
   * win32 会强制附加 `windowsHide: true`，调用方无法覆盖。
   */
```

### L108 · `const spawnArgv: ShellBackend['spawnArgv'] = (file, args, opts = {}) => {`

```text
/**
   * argv 路径与「`!` 用哪个 shell」无关：ACP 的 terminal/create 要的是 bash
   * 本身，因此三种后端的 spawnArgv 共用同一套语义（shell 名 → Git Bash，
   * 其余按 PATH/PATHEXT 透传）。
   */
```

## src/platform/terminator.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * 平台终止器 seam 的接口层。
 *
 * Windows 没有可拦截的跨进程 SIGTERM、负 PID 无效，因此把「进程组 + 信号」
 * 换成「协议停止通道 + 进程树杀」。本文件只放接口与平台分发，实现见
 * terminator-posix.ts / terminator-win32.ts。
 */
```

## src/platform/terminator-posix.ts

### L40 · `function signalGroup(pgid: number, signal: NodeJS.Signals): string | null {`

```text
/**
 * 向进程组发一个信号；返回失败原因，null 表示已送达或无需送达。
 *
 * ESRCH 有两种完全不同的语义：① 进程组随子进程退出而消失（真成功）；
 * ② 子进程压根没建独立进程组（未 detached，pgid ≠ pid），组信号从没命中过。
 * 把两者都当成功会让「非组长」的子进程静默残留，因此 ESRCH 时退回单 pid
 * 信号：能送达就杀掉，仍 ESRCH 才说明进程确实没了。正常路径零额外 kill 调用。
 */
```

## src/platform/command.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * resolveExecutable —— 可执行文件发现。
 *
 * 职责收窄为「探测/诊断」：报告 agent 装在哪、装没装（可用性探测 probe.ts、
 * 自更新安装源检测 update/install.ts）。**执行**统一走 platform/spawn.ts 的
 * cross-spawn 包装（PATHEXT 解析 + .cmd 经 cmd.exe 受控执行），本模块不再
 * 解析 .cmd/.bat 垫片内容——垫片格式是 npm/pnpm 的上游实现细节（历史变过、
 * pnpm 生成形态不同），手写解析器等于耦合该细节。
 *
 * posix：PATH 目录顺序 + X_OK（现状语义迁移）。
 * win32：PATH 目录顺序 × PATHEXT(.exe/.cmd/.bat) 解析，.cmd 命中即报告垫片
 * 路径本身（执行时由 cross-spawn 处理），结果按 (platform, pathEnv, name) 缓存。
 *
 * 分隔符/join 全部跟随注入 platform（win32 为 `;` + path.win32.join），
 * 不读宿主 path——posix 宿主模拟 win32 的测试才保真。
 */
```

### L26 · `const WSL_BASH_PARENT_DIRS = ['system32', 'syswow64'];`

```text
/**
 * win32 的「假 bash」：`%SystemRoot%\system32\bash.exe`（SysWOW64 同理）不是
 * Git Bash，而是 WSL 启动器（wsl.exe 的 bash 别名）。PATH 里 system32 通常
 * 排在 Git\cmd 之前，按目录顺序命中它会把整条 `!` 命令丢进 WSL 发行版执行：
 * 工作目录变成 /mnt/d/...、node 变成 WSL 里装的那个版本。实测本机 WSL node
 * 为 v12，加载 dist/index.js 的 ES2022 语法（?? / ?.）直接
 * `SyntaxError: Unexpected token '?'`，`!lark-remote -v` 因此失败。
 *
 * 因此解析 `bash` 时必须跳过它，继续在 PATH 中找真正的 Git Bash。
 *
 * 判定只看两层目录名（`<...>\system32\bash.exe`）：Git Bash 装在
 * `<Git>\bin` / `<Git>\usr\bin`，不会叫 system32；反过来把真正的 Git Bash
 * 装在名为 system32 的目录里也可以忽略。
 */
```

### L55 · `const RESOLVE_CACHE_TTL_MS = 60_000;`

```text
/**
 * 缓存 TTL：probe 层（runner/probe.ts）5 分钟，本层更短——lark-remote 运行期间
 * 用户新装/卸载 agent（典型场景：按 /config 不可用提示去安装）后，最迟
 * TTL 过期即可被重新探测到，不必重启。null（未找到）结果同样过期重查。
 */
```

### L97 · `function existsWin32(file: string): string | null {`

```text
/**
 * win32 join：真实 win32 宿主产出原生反斜杠路径；posix 宿主模拟 win32 的
 * 测试里 dir 是 posix 风格路径，win32 join 会把分隔符归一成 `\` 而宿主 fs
 * 读不到——回退正斜杠形态再探测一次（Windows fs 本身两种分隔符都认）。
 */
```

### L109 · `function resolveBashFromGitCmdDir(pathEnv: string): LaunchSpec | null {`

```text
/**
 * Git for Windows 只把 `Git\cmd` 放进 PATH（里面没有 bash.exe），真正的
 * bash 在 `Git\bin\bash.exe` / `Git\usr\bin\bash.exe`。PATH 里只暴露 cmd
 * 目录时，从 cmd 反推安装根再找 bash。
 */
```

## src/platform/sleep-blocker.ts

### L51 · `const ES_FLAGS_UINT32 = (0x80000000 | 0x00000001) >>> 0;`

```text
/**
 * ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001)。
 *
 * **必须按无符号 32 位取值**：`0x80000001` = 2147483649 超出 Int32 正数上界
 * （2147483647），而 PowerShell 的数字字面量按 Int32 解析 —— 十六进制写法一旦
 * 进了脚本就会被解析成 **-2147483647**，传给 P/Invoke 声明的 `uint` 形参时抛
 * `MethodArgumentConversionInvalidCastArgument`。
 */
```

### L61 · `const WIN32_ES_FLAGS_LITERAL = String(ES_FLAGS_UINT32);`

```text
/**
 * 插入 PowerShell 脚本的 ES flags 字面量，**十进制**（`2147483649`）。
 *
 * 上面那个异常是**非终止错误**：PowerShell 不中断脚本，后面的看门循环照跑 ——
 * 于是 helper 进程一直活着、`SetThreadExecutionState` 却从未被调用，防休眠彻底
 * 失效，而「helper 退出」这条唯一的告警通道恰好不触发（日志里只剩一句 `active`，
 * 系统照记 Kernel-Power id=42 / System Idle 睡眠）。十进制字面量走
 * Int64 → UInt32 转换，可安全传递。
 */
```

### L72 · `export function win32SleepBlockerScript(parentPid: number): string {`

```text
/**
 * PowerShell 托管脚本：声明 P/Invoke → 设置持续唤醒 → 轮询父 pid 直至父进程消失。
 * 单字符串经 `-Command` 传入（不经 shell，内嵌双引号安全）；父 pid 是 number，插值安全。
 *
 * 首句 `$ErrorActionPreference = 'Stop'` 把非终止错误**升级为终止错误**：P/Invoke
 * 声明或调用一旦出问题，helper 立刻退出，从而走到 startSleepBlocker 的 `exit`
 * 告警路径。否则「进程活着但 execution state 没设置上」属于静默态，日志里查不出来。
 * 看门循环自带 `-ErrorAction SilentlyContinue`，不受该设置影响（父进程消失本就是
 * 正常结束路径）。
 */
```

## src/workspace/index.ts

### L20 · `export class WorkspaceStore {`

```text
/**
 * Persistent named-alias store for cwd directories.
 *
 * Atomic write (§9.10): writes a temp file then `fs.rename` so a crash
 * mid-write cannot leave a truncated JSON file. On load, a corrupt file
 * is treated as empty (with a warning) so the lark-remote can still start.
 *
 * lastUsedAt 语义：保存（save）与使用（use/touch）
 * 都会把时间戳更新为当前时间。save 内部调用 touch，保证「最近使用」排序
 * 对新保存的 cwd 同样生效（新条目应排在列表最前，而非沉底）。
 * 同一毫秒内连续操作时 touch 会用 max+1 保证严格递增，避免 Date.now 相同
 * 导致最近排序退化为字母序。
 *
 * Data migration: old format `{ alias: "path" }` is normalized to
 * `{ alias: { path, lastUsedAt: 0 } }` on first load and persisted.
 */
```

### L110 · `touch(name: string): void {`

```text
/**
   * Update lastUsedAt to now for the given alias and persist.
   * No-op if the alias does not exist.
   *
   * To keep "recent" ordering stable even for rapid successive saves/uses in
   * the same millisecond, never allow another entry to share the same
   * timestamp while this entry is being touched. If a peer already has a
   * timestamp at or after the current wall-clock time, use max+1 so the
   * touched entry always becomes the most recently used.
   */
```

### L135 · `list(): WorkspaceEntry[] {`

```text
/**
   * List all cwd entries in insertion order.
   * Sorting is the caller's responsibility (view concern).
   */
```

## src/cli.ts

### L28 · `const MIN_NODE_MAJOR = 18;`

```text
/**
 * 最低支持的 Node 主版本。package.json engines 写的是 >=20，这里放宽一档到
 * 18 —— 守卫的目的是把「node 太老」变成一句人话，而不是把边界再收紧一次。
 */
```

## src/dsh/types.ts

### L58 · `origin?: string;`

```text
/**
   * `'subagent'` for a session derived by delegation; absent for top-level
   * sessions. Present since DSH 0.2.x, which lists subagent sessions next to
   * their parent (same cwd, bare-uuid id, `updatedAt` = delegation end).
   */
```

### L77 · `export interface DshInboxItem {`

```text
/**
 * One pending inbox occurrence from the `inbox` projection.
 *
 * DSH 在 prompt 被受理但还没被 turn 取走时，把它记录成 `inbox.next-turn[]`
 * 的一项；`source.rpcId` 回显 `session/prompt` 的 requestId，因此调用方可以
 * 精确找到“我这条还没开始的消息”。`session/updateQueue` 用 `id` 删除它。
 */
```

### L305 · `export interface DshCommandResult {`

```text
/**
 * Normalized `commands/execute` result.
 *
 * DSH's wire value is `CommandExecution { commandId, result: CommandResult }`.
 * The client flattens that envelope so every caller (compact, permission
 * alignment) sees one stable shape. The RPC settles only after the command
 * handler finishes — for `/compact` that means after the compaction completes.
 * `kind:'error'` is an expected outcome (idle-only violation, no compactable
 * history, summary failure), not a transport failure, so callers must surface
 * `text` instead of throwing. `undefined` means the line was not admitted as a
 * known command at all (admission miss logs nothing and runs nothing).
 */
```

### L337 · `export interface DshProjectionItem {`

```text
/**
 * One finished projection value from the Host-wide `session/control` stream.
 *
 * DSH 的 `session/control` 是唯一的"服务端变一次推一次"通道：连接先收到一份
 * baseline（覆盖当前所有活跃 session 的全部投影值），之后每个投影变化推一帧
 * `{type:'projection', sessionId, key, value, seq}`。调用方按 sessionId 过滤。
 */
```

## src/dsh/protocol.ts

### L1 · `/** Extract the `token` query parameter from a pasted `dsh web` URL. */`

```text
/**
 * DSH 远程调用的线格式助手（中立层，runner 与 session 共用）。
 *
 * 这两个函数原先住在 `runner/dsh/client.ts`，于是 session/dsh 为了拼一个
 * `args` 信封要 import 上层 runner —— 与 AgentSessionReader 同一类反向依赖。
 */
```

### L27 · `const DSH_ARGS_KEY: Record<string, string | null | true> = {`

```text
/**
 * Remote methods take named parameters. Most session methods call their single
 * argument `request`; `session/list` reserves `_request`; catalog methods take
 * no arguments. `commands/execute`, `$events/result`, and `goals/get` receive
 * wire-shaped payloads (for example `agentId`, `clientId`/`eventId`/`outcome`),
 * so those payloads pass through unchanged.
 * The gateway rejects any other `args` shape.
 */
```

## src/dsh/auth.ts

### L1 · `import { createHash, createHmac } from 'node:crypto';`

```text
/**
 * Persistent DSH browser authentication.
 *
 * `dsh web` rotates its process launch token on every restart. The signed
 * browser cookie is different: it is verified with the durable
 * `client-connection/browser-session` secret in `$DSH_HOME/.credentials.yaml`
 * and does not identify a process-local operator peer. DSH accepts that cookie
 * for both `/api/*` and `/api/remote.mux`, so minting a fresh v1 cookie from
 * the persisted secret survives a DSH restart without copying a new token.
 */
```

### L32 · `export function resolveDshCredentialsFile(`

```text
/**
 * Resolve DSH's credentials file using the same `$DSH_HOME` convention.
 * A configured home (agents.dsh.dshHome) wins over the environment so the
 * file matches the `DSH_HOME` lark-remote passes to a process it starts.
 */
```

### L115 · `export function mintDshBrowserCookie(`

```text
/**
 * Mint a v1 browser cookie accepted by DSH's `/api` admission path.
 *
 * DSH verifies `v1.<base64url(payload)>.<base64url(hmac-sha256(body))>` with
 * the durable browser-session secret. The short default lifetime is refreshed
 * on the next request, so no cookie is persisted by lark-remote.
 */
```

## src/restart.ts

### L8 · `/** Env var telling a replacement child which parent pid to wait for before acqu`

```text
/**
 * Self-restart without an external watchdog/cron: the only process that can
 * reliably start the successor is the dying lark-remote itself. The old process
 * spawns a detached replacement (same executable + argv, hence same
 * --config-dir), then exits cleanly. The child learns the old pid via env
 * and waits for it to die before acquiring the instance lock, so the lock
 * file stays the single source of truth for the handoff.
 */
```

### L67 · `export function spawnReplacementBridge(logsDir: string, cwd: string): number {`

```text
/**
 * Spawn a detached replacement lark-remote with the same executable and argv
 * (including --config-dir) and return its pid. The caller is expected to
 * exit right after. stdio is redirected to restart-child.log so early
 * startup failures (before the file logger initializes) are not lost.
 */
```

### L86 · `export async function waitForPreviousInstance(): Promise<void> {`

```text
/**
 * On startup, if this process was spawned as a restart replacement, wait for
 * the previous lark-remote process to exit (and release the instance lock) before
 * continuing. No-op for normal starts. On timeout, proceed anyway — lock
 * acquisition remains the authority.
 */
```

## src/model-catalog.ts

### L1 · `/** 模型 ID → alias 映射。 */`

```text
/**
 * Claude 模型 ID ↔ CLI alias 的双向表。
 *
 * 中立层（谁都不许反向依赖它）：config 要写默认值、runner/claude 要把 alias 传给
 * CLI、router/config 要把 alias 显示给用户。此前这张表住在 config/，于是
 * 「地基层被 runner 反向 import」；挪到这里后三方共同引用同一份。
 *
 * 表内容来自 Claude CLI 的模型别名（alias 是 CLI 侧的稳定名字，model ID 会随
 * 版本变），新增一行只改 MODEL_ID_TO_ALIAS，反向表自动派生。
 */
```

## src/session-contract.ts

### L1 · `/** Unified session descriptor returned by every AgentSessionReader. */`

```text
/**
 * 会话读取契约：`AgentSessionReader` 与其数据类型。
 *
 * 中立模块——runner 与 session 两侧都只是它的实现方/消费方。此前住在
 * `runner/types.ts` 里，于是 session/* 有十一处为了一个类型反向 import 上层
 * runner（runner ↔ session 双向循环的一半）；挪到这里后两边同向依赖它。
 */
```

### L16 · `title?: string;`

```text
/**
   * 服务端投影已有的会话标题（DSH `projections.values.title`）。
   *
   * 与 `summary` 的区别：`summary` 是「首条用户输入」的兜底口径（claude /
   * codex / pi / kimi 无标题字段），`title` 是 agent 自己起的标题。列表卡
   * 用它决定标签文案（标题 / 会话摘要），缺省时回退 `summary`。
   */
```

### L24 · `lastUserMessage?: string;`

```text
/**
   * 最后一轮用户输入（服务端投影，单行预览）。
   *
   * 只给「列表响应里已顺带返回」的 reader 用（DSH 的 `turnOutline` 末条），
   * 目的是让列表卡不必为每行做一次全量内容读取。
   */
```

### L40 · `title?: string;`

```text
/**
   * 面板标题（可选，覆盖 reader 的默认标签）。
   *
   * 折叠面板默认只显示标题：工具调用这种"标题即全部信息"的事件必须把
   * `bash — npm test` 这类摘要放进标题，否则折叠态只剩 `🔧 工具调用`。
   */
```

### L80 · `export type UsageSnapshot = Partial<AgentSessionUsage>;`

```text
/**
 * 一张 run 卡的用量快照：`AgentSessionUsage` 的可选形态。桥侧记账、reducer
 * 写入 RunState、渲染层格式化都吃这一份——字段清单原先手抄在 6 个 interface
 * 里（§9.21「五处一致」靠人记），新增一个 usage 字段要同步改 6 处，漏一处
 * 就是卡片少一行。
 *
 * 中立层：card / bridge / runner / router 都引用它，谁也不向上依赖。
 */
```

### L97 · `error?: string;`

```text
/**
   * 读取失败原因。为空 = 读取成功（`events: []` 表示确实没有可展示内容）。
   * 调用方必须区分两者：把失败渲染成「未找到 session」会误导用户去 /cd 或换 id。
   */
```

### L104 · `export interface SessionSummary {`

```text
/**
 * Lightweight session summary used by `/resume` list prefetch.
 *
 * Carries only the display fields (title / recap / usage) — **no `events`
 * array**. Readers that can extract these without constructing the full event
 * list (e.g. codex, which would otherwise JSON.parse every response_item and
 * build an `events[]` that the prefetch immediately discards) implement the
 * optional `readSessionSummary` on `AgentSessionReader`.
 */
```

### L118 · `lastUserMessage?: string;`

```text
/**
   * 末轮的用户输入与最终输出。列表行本身可能不带（DSH 0.2.2 起把
   * `turnOutline` 移出列表摘要，只在 `session/projections` 里有），
   * 由 prefetch 单独取回；调用方把两者视为可缺省的展示字段。
   */
```

### L138 · `export interface AgentSessionReader {`

```text
/**
 * Reads an agent's session history. Each agent implements its own (Claude reads
 * `~/.claude/projects/`, Codex calls `thread/list`, OpenCode calls `GET /session`).
 *
 * Q-C decision: `projectsDir` and other agent-specific path config live on the
 * concrete reader's constructor, NOT on these method opts. The router/bridge
 * depend only on this interface and never pass path config.
 */
```

### L147 · `listSessions(`

```text
/**
   * List sessions for a cwd, newest first by mtime.
   *
   * `sessions` is the page `[offset, offset+limit)` of the full set ordered
   * by mtime desc, with same-mtime ties broken by a deterministic secondary
   * key (sessionId/file path) so ordering is stable across calls. When
   * `limit` is omitted, codex/pi/kimi return their default-sized page
   * (default 20); claude/opencode return the full remaining set from
   * `offset`. `total` is ALWAYS the size of the full cwd-matched set before
   * pagination — never the truncated page length. A negative `offset` is
   * clamped to 0 (first page).
   */
```

### L165 · `readSessionSummary?(sessionId: string, cwd: string): SessionSummary;`

```text
/**
   * Optional lightweight summary for list-prefetch.
   *
   * Returns only the display fields (aiTitle/recap/displayTitle/usage) without
   * constructing the full `events` array. When absent, callers fall back to
   * `readSessionContent` and take the needed fields.
   */
```

### L186 · `readCompactionState?(sessionId: string, cwd: string): CompactionState;`

```text
/**
   * 手动压缩是否已在途（只有把压缩写成 wire 状态机的 agent 能提供，目前 kimi）。
   * 未实现 = 该 agent 没有这个概念，调用方按「不在途」处理。
   */
```

### L191 · `supportsCompactCount?: boolean;`

```text
/**
   * `readSessionContent` 是否产出 `compactCount`。opencode 的 export 没有
   * 压缩计数；compact 收尾的重试不能把「不支持」误判成「还没落盘」。
   * 未声明 = 支持（保持既有 reader 行为）。
   */
```

## src/agent-kinds.ts

### L1 · `export const AGENT_KINDS = [`

```text
/**
 * Agent 名单单源（运行时数组 + 类型同源，二者不可能漂移）。
 *
 * 中立层：config（校验 defaultAgent）、session（按 agent 存 sessionId）、card
 * （显示名）、router（解析用户输入）、runner（实现各家 runner）都要用这个名字，
 * 谁都不该为了拿它去 import 别层的模块 —— 名单原先住在 runner/types.ts 时，
 * 地基层 config 就得反向 import 上层 runner。
 *
 * 历史上这份名单被手抄成多份（router 的 VALID_AGENTS、bridge 的 resume.compact
 * 校验、各 agent 的 config builder…），漂移过：dsh 加入后 bridge 的
 * resume.compact 仍只有 5 个，带 dsh 的 resume 卡片会静默退回 defaultAgent。
 * 新增 agent 只改这里。
 */
```

### L44 · `export function resolveAgentKind(value: unknown, fallback: AgentKind): AgentKind`

```text
/**
 * 解析用户给出的 agent 名，未知/缺省时回退 `fallback`。
 *
 * 判定此前抄了三份（router 的两处 resume 分支 + commands/resume.ts）；名单与
 * 判定同源才有意义——`resume.compact` 曾因手抄名单漏掉 dsh 而静默退回
 * defaultAgent（见 `AGENT_KINDS` 头注）。
 */
```

## src/wiring/runners.ts

### L250 · `export const RUNNER_FACTORIES: Record<AgentKind, (deps: RunnerFactoryDeps, ws: s`

```text
/**
 * agent → runner 构造。`Record<AgentKind, …>` 让新增 agent 在类型层就要求补齐
 * 这一处，而不是靠两份手抄名单互相对齐。
 */
```

### L311 · `export function createRunnerWiring(opts: {`

```text
/**
 * 装配 runner 注册表与 session reader 注册表（不启动后台预热）。
 *
 * 预热（模型目录探测）属于启动期副作用，留在入口由调用方决定何时触发；
 * 这里的产物可以直接单测。
 */
```

## src/common/fs.ts

### L5 · `export function bestEffortUnlink(path: string): void {`

```text
/**
 * Unlink a file, swallowing errors instead of throwing to the caller.
 *
 * Use for cleanup paths (pid files, temp files, stale locks) where the
 * file may already be gone or was never created — a missing file is not
 * an error worth propagating. Not truly silent: gives up on busy files
 * with a warning log (see below).
 */
```

### L36 · `const BUSY_CODES = new Set(['EPERM', 'EBUSY']);`

```text
/**
 * win32 句柄占用重试：rename/unlink 目标被
 * 其他句柄持有时报 EPERM/EBUSY（共享冲突），短暂退避后重试通常即可成功。
 * 仅 win32 启用重试：posix 上这两个错误码不是「占用瞬态」语义（如 NFS 权限
 * 问题），立即失败——避免忙等阻塞单线程 lark-remote 的事件循环。
 */
```

### L44 · `const BASE_RETRY_DELAY_MS = 25;`

```text
/**
 * 退避参数（取参照项目上线验证值）：
 * 最多 5 次，第 n 次失败后睡 BASE_RETRY_DELAY_MS × n——总阻塞上界 ~250ms。
 * Windows 上杀毒/索引器持锁更久，窗口比短退避更稳。
 */
```

### L72 · `export function withBusyRetry<T>(op: () => T, opts?: BusyRetryOptions): T {`

```text
/**
 * 对 sync 文件操作套占用退避重试：win32 上遇 EPERM/EBUSY 按退避序列重试，
 * 其他错误或重试耗尽后抛最后一个错误；posix 上占用错误不重试、立即失败。
 * `onGiveUp` 仅在「占用导致的放弃」时回调（告警/保留现场）；非占用错误
 * （如 EXDEV）不走回调、直接透传，避免误触发调用方的占用善后逻辑。
 */
```

### L95 · `export function isDirectoryPath(p: string): boolean {`

```text
/**
 * 目标路径存在且是目录；任何 stat 异常（不存在/权限/竞态删除）按 false 处理。
 * 目录探测的统一兜底形态（pick-dir 与 codex rollout reader 原各有一份逐字
 * 相同的本地实现）。
 */
```

## src/common/text-width.ts

### L1 · `/**`

```text
/**
 * 文本的**显示宽度**工具（半角 1 / 全角与 emoji 2）。
 *
 * 为什么单列一个模块：卡片标题、状态行、resume 卡片标题都要按"手机上能放几行"
 * 来收敛，而卡片层（`src/card/`）与会话读取层（`src/session/`）都要用——放在
 * 任何一侧都会让另一侧反向依赖。
 */
```

### L9 · `export function truncateToDisplayWidth(text: string, maxUnits: number): string {`

```text
/**
 * 按**显示宽度**截断（半角 1 / 全角与 emoji 2）。
 *
 * markdown 的 `**` 与 emoji 都要按视觉宽度算：只按字符数截断时，一行 34 个
 * CJK 就是 34 个字宽，手机上必然折行。
 */
```

### L78 · `export function truncateMiddleToDisplayWidth(text: string, maxUnits: number): st`

```text
/**
 * 中间省略截断：保留开头与结尾，只在中间打 `…`。
 *
 * 标题里的路径/URL 必须保留**结尾**才有信息量（`~/code/notes-app/.../notes/
 * release-notes.md` 里真正有用的是文件名），尾部省略会把文件名
 * 整个切掉；纯尾部截断只适合"开头即结论"的句子（命令）。
 */
```

## src/common/tool-summary.ts

### L1 · `import { truncate } from './truncate.js';`

```text
/**
 * 工具调用参数 → 一行人话摘要（`bash — npm test`、`read — src/a.ts`）。
 *
 * 为什么要抽到 common：run 卡的面板标题（`src/card/tool-render.ts`）和
 * resume 卡的「🔧 工具调用」标题（`src/session/<agent>/sessions.ts`）都要同一套口径；
 * 各写一份必然漂移（同一个 `glob` 在一处显示 pattern、另一处显示目录）。
 *
 * 只做"取哪个字段"，不做 agent 分支：工具名与参数名的对应表就是这张 switch。
 */
```

### L16 · `type ToolKind =`

```text
/**
 * 工具别名 → 渲染类别。run 卡面板（`card/tool-render.ts`）与摘要
 * （本文件）共用这一张表，新增别名只改这里，避免两处 switch 漂移。
 */
```

### L205 · `const NAME_SUMMARY = new Map<string, SummaryPicker>([`

```text
/**
 * 工具名 → 摘要器。用 Map 而非对象字面量：`constructor` / `toString` 这类
 * 工具名会命中 Object.prototype，查表会拿到非函数值。
 */
```

## src/common/guards.ts

### L1 · `/**`

```text
/**
 * Type guards and safe value extractors for untyped (usually JSON-parsed)
 * data coming from external sources such as LSP messages, API responses,
 * or child-process stdout.
 *
 * Every function is intentionally tiny and side-effect-free so it can be
 * inlined by the bundler and reasoned about at a glance.
 */
```

### L10 · `export function isRecord(v: unknown): v is Record<string, unknown> {`

```text
/**
 * Returns `true` when `v` is a non-null object (including arrays).
 * Used as a prerequisite before accessing string-keyed properties.
 */
```

### L18 · `export function stringValue(v: unknown): string | undefined {`

```text
/**
 * Returns the string value when `v` is a `string`, otherwise `undefined`.
 */
```

## src/common/turn-failure.ts

### L1 · `/** 服务方内容审核截断的报文特征：`Provider finish_reason: content_filter`。 */`

```text
/**
 * Agent turn 失败原因的判据（卡片渲染与自动续跑共用）。
 *
 * 上游把 `finish_reason: content_filter` 归一到普通 error（DSH 侧 code 为
 * `PI_AI_ERROR`）：它既不是限流也不是故障，而是模型输出被服务方安全策略截断，
 * 多数是误报。桥接若把它混进「运行出错」，用户看到的是英文内部报文、不知道
 * 该做什么；桥侧也就无从判断该不该自动续跑。
 *
 * 判据只留一处：渲染层（换文案）与桥接层（自动续跑一次）必须同一个口径，
 * 否则改文案和改重试语义会各自漂移。
 */
```

## src/common/truncate.ts

### L1 · `/** Default truncation suffix, shared across all consumers for UX consistency. *`

```text
/**
 * Shared text truncation primitives.
 *
 * Centralizes the two truncation utilities previously split across the card
 * layer (`card-shared.ts` char-based `truncate` and `card/text-truncate.ts`
 * byte-safe `truncateUtf8`). Session readers import from here instead of the
 * card layer (fixing the layer inversion), and the card layer re-exports for
 * backward compatibility.
 */
```

### L14 · `export const FRONT_OMISSION_MARKER_RE = /^…（前 (\d+) 字符已省略）\n/;`

```text
/**
 * Front-omission marker emitted by the store-time tail window (`keepTailMarked`).
 * Single source of truth: the card store builds it, the card renderer parses it,
 * so the wording cannot drift between the two layers.
 */
```

### L26 · `export const TOOL_RESULT_MAX_BYTES = 4000;`

```text
/**
 * Max byte budget for a single session `tool_result` event's content when
 * replaying an opencode session (pre-fold). Pre-folding here bounds the
 * in-memory `events[]` array and the intermediate card JSON so a single
 * pathological tool_result never inflates the replay payload to megabytes.
 */
```

### L34 · `function fitUtf8(value: string, maxBytes: number, fromEnd = false): string {`

```text
/**
 * Fit a UTF-8 string into `maxBytes` by iterating Unicode codepoints, never
 * splitting a multi-byte sequence. When `fromEnd` is true, keeps the TAIL
 * (useful for logs/tails); otherwise keeps the HEAD.
 */
```

### L64 · `export function truncateUtf8(`

```text
/**
 * Truncate a UTF-8 string to fit within `maxBytes`, appending `suffix`
 * (default `…（已截断）`) when truncation occurs. When `fromEnd` is true, keeps
 * the tail and prepends the suffix (useful for "show the most recent N bytes").
 */
```

### L83 · `export function truncateUtf8WithOmissionMarker(value: string, maxBytes: number):`

```text
/**
 * Render-time truncation that respects an existing front-omission marker.
 *
 * The storage layer keeps the TAIL of long blocks and prefixes them with a
 * front-omission marker. Head-truncating such content again would keep the
 * marker plus the OLDEST kept text and append a contradictory trailing
 * `…（已截断）`. Instead, when a marker is present and the content still
 * exceeds `maxBytes`, drop more from the FRONT (increase the omitted count)
 * and never add a tail marker. Content without a marker falls back to plain
 * head truncation (`truncateUtf8`), preserving existing behavior.
 */
```

## src/inbound/prompt.ts

### L1 · `import type { InboundTurn } from './turn.js';`

```text
/**
 * prompt 组装（结构化 `<attachments>` 标签块，设计依据见
 * `docs/zh/architecture/inbound-unified-input-design.md`）。
 *
 * 输出形态：用户文本（按到达顺序、原样）+ 空行 + 附件块。
 *
 *   <用户文本，原样>
 *
 *   <attachments>
 *     <file path="/abs/x.png" kind="image"/>
 *     <file path="/abs/a.mp4" kind="video" duration="80.9s" name="a.mp4"/>
 *   </attachments>
 *
 * 约定：无附件时 prompt 就是纯文本（与旧行为兼容，缩小回归面）；**绝不输出 file_key**
 * （对 agent 无意义，且是敏感凭据）。
 */
```

## src/inbound/receipt.ts

### L53 · `export function buildReceipt(input: ReceiptInput): string | undefined {`

```text
/**
 * 生成回执文案；没有任何需要告知的内容时返回 undefined（调用方不发消息）。
 */
```

## src/inbound/turn-assembler.ts

### L140 · `async flush(userId: string, chatId: string, reason: CommitReason = 'flush'): Pro`

```text
/**
   * 强制提交窗口内已装配的内容（命令到达、退出前冲刷）。
   * 仍有 in-flight 下载时先等它落定（避免丢掉附件路径）。
   */
```

### L209 · `private trackMediaOutcome(`

```text
/**
   * 登记一次 in-flight 媒体下载：落定后合并结果，并在窗口已到期时触发 commit。
   * 下载异常（含超时）记入 rejected，不阻断本 turn 的其它内容。
   */
```

## src/inbound/event.ts

### L1 · `import type { PlaceholderKind } from './placeholder.js';`

```text
/**
 * 装配器事件（设计依据见 `docs/zh/architecture/inbound-unified-input-design.md`）。
 *
 * 早期的媒体事件形态是「下载完成后的 attachments/failures」。实际链路里
 * 下载是异步的（`message-handlers.ts` 先过 owner/enabled 闸门再下载），若等下载完成才投递事件，
 * 「先图后文」在慢下载下会先提交一个只含文本的 turn（正是要修的症状）。因此媒体事件
 * 携带一个 **outcome promise**：装配器立刻知道「本 turn 还有 in-flight 下载」，
 * 窗口到期后等它落定再 commit（§5.2）。
 */
```

## src/inbound/turn.ts

### L1 · `/** 附件种类（命名/展示语义）。与下载语义 `InboundMediaItem.type` 分离（§5.3）。 */`

```text
/**
 * 统一入站回合（InboundTurn）模型。
 *
 * 设计依据：`docs/zh/architecture/inbound-unified-input-design.md` §4。
 * 核心不变量：**一个用户意图 = 一个 turn**，且任何进 agent 的内容都必须已落到本地路径。
 */
```

## src/inbound/placeholder.ts

### L107 · `const UNKNOWN_SELF_CLOSING_RE = /<([a-z][a-z0-9_]*)\s[^<>]*\/>/g;`

```text
/**
 * 未知标签兜底：只在「有属性」或「成对闭合」时才剥离。
 * 要求有属性可显著降低误伤——用户正文里的 `<3`、`a < b`、`<div>` 不会被吃掉。
 *
 * 成对标签**只剥标签、保留内文本**（与 `AT_TAG_RE`、`FORWARDED_TAG_RE` 同口径）：
 * 内文本是用户打出来的正文（`<b>重点</b>`、`<info>disk full</info>`），整块吃掉
 * 会让 coding agent 拿到残缺输入，而用户完全无从察觉。
 */
```

## src/acp-protocol.ts

### L1 · `/**`

```text
/**
 * ACP 协议常量（src/ 根中立模块）。
 *
 * 为什么住在这里：`CODEBUDDY_CLIENT_CAPABILITIES` 同时被 `config` 层的
 * 目录探针和 `runner` 层的 ConnectionManager 使用。`tests/misc/import-direction.test.ts`
 * 禁止 `config/** → runner/**`，所以常量不能放在
 * `runner/common/acp/protocol-types.ts`（那里是 ACP 类型层，但仍属 runner 层）。
 * 本模块无 import、无行为，任何层都可以依赖，与 `agent-kinds.ts` /
 * `session-contract.ts` / `model-catalog.ts` 同一约定。
 */
```

### L12 · `export const CODEBUDDY_CLIENT_CAPABILITIES = {`

```text
/**
 * CodeBuddy 的 clientCapabilities：fs/terminal 均不声明 → 服务端本地自执行
 * （官方 ACP 集成文档的工具代理条款；声明 true 会改发 fs/*、terminal/*
 * reverse RPC，客户端未实现该面）。探针（config/codebuddy-catalog.ts）与
 * runner 共用这一份，改能力声明只需改这里。
 *
 * `_meta['codebuddy.ai'].question = true` 打开 AskUserQuestion：CLI 的
 * AskUserQuestionTool.isEnabled 在 ACP 模式下只认这个标记，未声明时工具
 * 直接不出现在模型工具列表里。声明后服务端以 `_codebuddy.ai/question`
 * 扩展方法下发结构化问题（见 CodebuddyAcpTranslator）。
 */
```

### L29 · `export const QODER_CLIENT_CAPABILITIES = {`

```text
/**
 * Qoder 的 clientCapabilities：fs/terminal 均不声明 → 工具由 CLI 本地自执行
 * （客户端未实现 fs/*、terminal/* reverse RPC 面）。1.1.84 `qodercn --acp`
 * initialize 握手实测通过。
 *
 * `elicitation.form` 打开 AskUserQuestion：Qoder 的能力门控只认
 * `elicitation.form` 为真（`form === null` / 缺省视为不支持，不支持时把
 * `AskUserQuestion` 加入 deny 集合），题目经 `elicitation/create` 下发
 * （见 QoderAcpTranslator）。必须用空对象 `{}` 而不是 `true`——ACP SDK 的
 * zod schema 是对象，布尔 true 会被服务端静默丢弃（kimi 同款坑）。
 */
```

## src/persistence/atomic-write.ts

### L46 · `export function atomicWrite(`

```text
/**
 * Atomically write content (string or binary Buffer) to a file via tmp + rename.
 * Falls back to copy+unlink when rename fails with EXDEV (cross-device).
 * rename 目标被占用（win32 EPERM/EBUSY）时短暂退避重试；重试耗尽后
 * 保留 tmp 现场并告警，再抛出原错误。
 */
```

### L98 · `export function atomicWriteJson(filePath: string, data: unknown): void {`

```text
/**
 * Atomically write JSON data to a file via tmp + rename.
 * Ensures a crash mid-write cannot leave a truncated file.
 */
```

### L106 · `export function atomicMoveFile(srcPath: string, destPath: string): void {`

```text
/**
 * 把已写好的文件原子移动到目标位置（rename 同设备即原子；EXDEV 跨设备
 * 回退 copy + unlink）。失败时抛出，由调用方负责清理源文件（best-effort）。
 * 用于入站媒体：下载已流式写入临时文件，落盘只需一次 move，不再复制进内存。
 */
```

## src/connector/file-limits.ts

### L1 · `export const MAX_FILE_UPLOAD_SIZE = 30 * 1024 * 1024; // 30MB`

```text
/**
 * File upload size limit constant.
 *
 * Aligned with Feishu im/v1/files API limit (30MB for file_type=stream).
 * Single source of truth — router and connector both import from here.
 */
```

## src/connector/index.ts

### L39 · `const INBOUND_DOWNLOAD_CONCURRENCY = 3;`

```text
/**
 * 入站媒体并行下载的并发上限。资源间无依赖，串行会让多图消息的总等待时间
 * 线性叠加（单资源超时 5 分钟）；限 3 路兼顾延迟与对端带宽/限流，逐资源的
 * 失败归属与结果顺序保持不变。
 */
```

### L130 · `export interface InboundMediaItem {`

```text
/**
 * 入站媒体（image/file 消息的 resource）下载结果，交给 bridge 落盘。
 * media 为通过大小限制、可落盘的项；failures 为下载失败或超限的项
 * （bridge 负责把这些失败提示回用户）。
 */
```

### L189 · `function withTimeout<T>(`

```text
/**
 * 给没有超时的 SDK 调用套一层超时。**超时只是不再等它，底层操作照跑**
 * （`downloadResourceToFile` 没有 abort 入参），所以 onLateSettle 在操作自己
 * 结束时补做清理：此刻 unlink 在 win32 会被句柄占用挡到放弃、在 posix 只删掉
 * 目录项把空间留给未关闭的 fd，两种平台都可能留下孤儿文件。
 */
```

### L247 · `type CardActionHandler = (`

```text
/**
 * CardAction handler may return a CardActionResponse (e.g. `{ toast: {...} }`)
 * to give the clicking user native immediate feedback. The SDK passes the
 * return value back to Feishu as the callback response. Returning void/undefined
 * means "no immediate response" (original behavior).
 */
```

### L294 · `interface PatchableMessageService {`

```text
/**
 * Narrow interface for the feishu message.patch API used by the observability probe.
 * Isolates the deep optional-chain cast into one place so the constructor stays
 * readable and future SDK structural changes break at this type boundary.
 */
```

### L306 · `export const PATCH_MAX_RETRIES = 3;`

```text
/**
 * 卡片 patch 的重试上限。含义：1 次原始尝试 + 最多 PATCH_MAX_RETRIES 次重试。
 */
```

### L332 · `function isRetryablePatchError(err: unknown): boolean {`

```text
/**
 * 卡片 patch 是否值得重试：传输层瞬态失败 + 5xx。
 * 4xx（业务拒绝/请求构造错误）不重试 —— 重试只会得到同样的结果。
 */
```

### L343 · `const FEISHU_TOKEN_INVALID_CODE = 99991663;`

```text
/**
 * 飞书的「tenant_access_token 无效」业务码（HTTP 200 + body code）。
 * appSecret 在后台被重置后，此前签发的 token 立刻落到这个码。
 */
```

### L369 · `async function readUploadPayload(resp: Response): Promise<Record<string, string>`

```text
/**
 * 读取上传接口响应：业务码优先（HTTP 4xx 也可能带 code），
 * 无业务码的非 2xx 抛 FeishuHttpError。
 */
```

### L384 · `function isAccessTokenRejected(err: unknown): boolean {`

```text
/**
 * 这次失败是否等于「缓存里的 token 已失效」：body code 99991663 或 HTTP 401。
 * 判定发生在内层 try 抓到的原始错误上，外层 `${label} failed: …` 包装在其之后。
 */
```

### L438 · `function tryGetPatchService(channel: LarkChannel): PatchableMessageService | und`

```text
/**
 * Safely extract the im.v1.message.patch service from a LarkChannel.
 * Returns undefined when the channel mock omits rawClient (unit tests).
 */
```

### L588 · `private async handleInboundMediaDetected(msg: NormalizedMessage): Promise<void> `

```text
/**
   * 上报媒体消息到达（轻量，不含下载内容）。上层认证/配置闸门通过后
   * 再调 downloadInboundMedia。
   */
```

### L626 · `async downloadInboundMedia(`

```text
/**
   * 下载消息里的全部资源（流式写临时文件，避免大文件全量进堆内存）。
   * 逐资源 try/catch：单个失败不影响其他资源；超限项不进入 media（不落盘）。
   * 下载失败/超限都随 failures 交给 bridge 提示用户（对齐"发送文件失败"文案风格）。
   * 调用方必须已通过 owner/配置闸门（message-handlers.ts）；maxFileSizeMb 由调用方从
   * 当前配置传入（避免 connector 持有过期的 config 快照）。
   */
```

### L741 · `async sendWithRetry(`

```text
/**
   * Send a message with automatic rate-limit retry (§9.5).
   * Encounters rate_limited / feishuCode 99991400|99991401（SDK 归类为
   * permission_denied）→ sleep 200ms → retry once.
   */
```

### L795 · `async updateCard(messageId: string, card: object): Promise<void> {`

```text
/**
   * 原地替换已发消息的卡片内容。
   *
   * 走 `rawClient.im.v1.message.patch` 而不是 `channel.updateCard()`，唯一目的就是
   * 拿到返回值：飞书的业务码拒绝以 HTTP 200 + `{code!=0}` 返回，SDK 的 `patchCard`
   * 把返回值丢了，调用方于是拿到假成功（卡片定格在被打回的那一帧，用户却收到
   * 「已保存」）。抛出去让 `bridge.updateCardInPlace()` 的 catch 走 sendResult 兜底。
   * `rawClient` 缺失（测试 mock）时回退 SDK 入口，行为退化为「看不见业务码」。
   */
```

### L844 · `async removeReactionByEmoji(messageId: string, emoji: string): Promise<void> {`

```text
/**
   * Remove a reaction by emoji (e.g. retract the Typing indicator).
   * The SDK resolves the reaction id internally; missing reaction is a no-op.
   */
```

### L856 · `private checkUploadable(filePath: string, noun: string): void {`

```text
/**
   * sendFile/sendImage 共用：校验文件存在与大小上限（30MB，对齐飞书
   * im/v1 上传 API）。noun 是消息里的小写名词（'file'/'image'）。
   */
```

### L879 · `private async uploadAndSendMedia(`

```text
/**
   * sendFile/sendImage 共用骨架：token → 上传 → 发送媒体消息。上传端点 / form
   * 字段 / 响应 key / msg_type 的差异由调用方以 uploadUrl + buildForm + keyField +
   * msgType 表达；超时与错误包装在此单源。label 是对外错误前缀与日志标签
   * （'sendFile' | 'sendImage'）。
   */
```

### L970 · `private async uploadMedia(`

```text
/**
   * 上传媒体（multipart），返回 file_key / image_key。
   *
   * 刻意走 fetch 而不是 axios + form-data 流：Bun 的 node:http 兼容层在经
   * CONNECT 代理隧道发送 multipart 流时会漏发请求体尾部，对端按 Content-Length
   * 等满 ~30s 后关闭连接，调用方只拿到 ECONNRESET（直连、curl、Bun fetch 均正常）。
   * 文件上限 30MB，整体读入内存的代价可接受。
   */
```

### L997 · `async sendFile(chatId: string, filePath: string): Promise<string> {`

```text
/**
   * Upload a file to Feishu and send it to the specified chat.
   * Uses the im/v1/files upload API.
   */
```

### L1020 · `async sendImage(chatId: string, filePath: string): Promise<string> {`

```text
/**
   * Upload a local image file to Feishu and send it as an image message
   * (im/v1/images + msg_type=image). Used by the clone wizard to deliver the
   * scan-to-create QR code inline instead of as a downloadable file.
   */
```

### L1043 · `private cachedToken: string | null = null;`

```text
/**
   * Cached tenant_access_token for sendFile. The token is valid ~2h;
   * fetching it on every file send wastes a round-trip and an unguarded fetch
   * could return data.code != 0 with an undefined token. Cache with expiry and
   * validate the response code.
   *
   * 缓存的两条失效路径：到期（下面 expire）与被服务端判 token 无效
   * （invalidateTenantToken）。
   */
```

## src/error-classification.ts

### L15 · `const TRANSIENT_TRANSPORT_CODES = new Set([`

```text
/**
 * 传输层瞬态错误码（Node errno + axios 包装码）。
 *
 * 这些错误代表"这次请求没送出去/连接断了"，重试或忽略都是安全的；
 * 它们不携带任何"程序状态损坏"的信息。典型场景：本地 mitmdump 代理重启
 * （ECONNREFUSED）、Wi-Fi 抖动（ENOTFOUND/EAI_AGAIN）、对端关连接
 * （ECONNRESET/EPIPE/ERR_SOCKET_CLOSED）。
 */
```

### L37 · `export function isTransientTransportError(reason: unknown): boolean {`

```text
/**
 * Whether `reason` is a transient transport failure (connection/socket level).
 *
 * Exported because the card-patch retry path needs the same judgement:
 * one definition, so "retry" and "don't kill the process" never drift apart.
 */
```

## src/index.ts

### L299 · `async function handleCliEarlyExit(cliArgs: ReturnType<typeof parseCliArgs>): Pro`

```text
/**
 * CLI 早期退出分支：--help / --version / --update。
 *
 * 红线：三者都必须在 config 加载与单例锁之前完成——--help/--version 是纯信息
 * 查询，另一实例在跑、或还没有 config 时也必须能应答；--update 不是守护类命令，
 * 等锁只会误报 "already running"。返回 true 表示进程应停止。
 */
```

### L472 · `async function restoreLastSession(app: WiredApp): Promise<void> {`

```text
/**
 * Auto-restore: resume the persisted sessionId if available.
 * 非关键启动优化：发送失败只告警（logger 已初始化），不允许经
 * main().catch → process.exit(1) 拖垮整个桥接。
 */
```

### L552 · `async function checkUpdateOnStartupNotify(app: WiredApp): Promise<void> {`

```text
/**
 * 启动时静默检查版本（由 checkUpdateOnStartup 控制，默认关闭）。
 * 抽成模块级 async 函数（原为 main 内的 fire-and-forget IIFE）；失败只告警，
 * 不允许经 main().catch → process.exit(1) 拖垮整个桥接。
 */
```

### L575 · `function reconcileDshInflightOnStartup(app: WiredApp): void {`

```text
/**
 * 上次进程可能死在 DSH turn 中途：清掉残留的待执行 prompt，并对仍在跑的
 * turn 提示 owner（不自动 cancel——它可能是 Web UI 的 turn）。清理不依赖是否
 * 已绑定；没有收件人时只是不发提示。
 */
```

## src/startup-contact.ts

### L15 · `interface ContactCache {`

```text
/**
 * 已解析联系人的读缓存：按 (mtimeMs, size) 指纹复用。
 *
 * getContact 在每条入站消息 / 每个卡片动作的 owner 判定上都会被调用，原先每次
 * 都是 existsSync + readFileSync + JSON.parse。文件由本程序独占写入（save；
 * 外部改动 = 删文件重绑，文档约定需重启），指纹一致时直接返回缓存，把每消息
 * 成本压到一次 statSync。外部改写文件（测试/手工修复）mtime 必然变化，下一次
 * 调用自动重读，语义不变。
 */
```

## src/instance-lock.ts

### L63 · `verifyIdentity?: LockIdentityVerifier;`

```text
/**
   * 注入身份判定（测试用）。缺省走真实查询；win32 上一次查询要拉起
   * PowerShell（冷启动约 1s），但只在「锁文件已存在」（陈旧锁/取锁竞态）
   * 这条路径上发生，不在正常启动路径上。
   */
```

### L83 · `async acquire(): Promise<void> {`

```text
/**
   * 取锁。**异步**是接口的一部分：身份校验走 platform/identity（win32 侧是
   * 异步 CIM 查询），调用方必须 await——漏 await 会在校验完成前就放行第二条
   * 实例（这正是锁要防的事）。
   */
```

### L175 · `private lockContents(pid: number): string {`

```text
/**
   * Lock file stores `pid\nbinaryName`, the owning process's executable name
   * captured at acquire time. `binaryName(process.execPath)` 是唯一在
   * posix/win32 都稳定可比的口径：win32 没有 ps，而 execPath（`C:\...\node.exe`）
   * 与 CIM CommandLine 首 token 归一后必然一致（bun/node 垫片场景亦然）。
   */
```

### L185 · `private tryCreate(): boolean {`

```text
/**
   * 原子创建锁文件；已存在返回 false，其它 IO 错误向上抛。
   *
   * 先写完整临时文件再 `link()`：`open(wx)` 与 `write` 之间存在微秒级「空文件」
   * 窗口，并发进程在该窗口读到的锁是「空 → 损坏 → 陈旧」，rename 夺走后双方
   * 各持一份（A 的 fd 写进已被删掉的 inode、B 建了自己的锁 → 双实例）。
   * link() 创建即含全部内容，窗口不存在；文件系统不支持 hardlink 时退回 wx
   * 直建（该类 FS 上保留既有行为，竞态面收窄到该类文件系统）。
   */
```

### L232 · `private restoreQuarantine(quarantine: string): void {`

```text
/**
   * 把夺来的活锁放回原位。优先 `link`（目标已存在会失败，不会覆盖更新的锁），
   * 再删 quarantine。目标已被更新锁占据时放弃恢复——此时当前锁文件属于一个
   * 活实例，拒绝取锁仍然是对的。
   */
```

## src/session/claude/session-reader.ts

### L10 · `export class ClaudeSessionReader implements AgentSessionReader {`

```text
/**
 * Adapter that exposes Claude Code's session-reading functions through the
 * unified `AgentSessionReader` interface. This lets `SessionReaderRegistry`
 * treat Claude / Codex / OpenCode uniformly.
 *
 * Q-C decision: `projectsDir` lives on the reader (not the router). The router
 * injects a reader configured with its test `projectsDir`; production code
 * uses the default (`~/.claude/projects/`).
 *
 * All methods are thin wrappers around `sessions.ts` exports — zero
 * behavior change. Router and bridge reach session data exclusively through
 * this reader (via `SessionReaderRegistry`); the underlying functions remain
 * exported for tests and the reader itself.
 */
```

## src/session/claude/session-index.ts

### L32 · `platform?: NodeJS.Platform;`

```text
/**
   * 平台注入（测试用）；默认当前宿主。cwd 判等键（pathKey）按它取归一口径，
   * win32 语义（大小写 + `\`/`/` 分隔符不敏感）可在任意宿主上单测。
   */
```

### L49 · `export function isTaskNotificationText(text: string): boolean {`

```text
/**
 * Detect Claude CLI sub-agent completion notification text.
 * Claude CLI injects a `type:"user"` record with string content starting
 * with `<task-notification>` when a sub-agent (Agent tool) finishes.
 * These must be excluded from displayTitle/summary — they are machine
 * injections, not real user input. Primary criterion: extracted text
 * starts with `<task-notification` (works for both string and array
 * content since `extractText` is called first). Secondary (optional):
 * `origin.kind === 'task-notification'` (not all CLI versions write it).
 */
```

### L63 · `export function extractText(content: unknown): string | null {`

```text
/**
 * Extract first text from a user message.
 * Used by parseSessionJsonl and sessions.ts readSessionContent.
 */
```

### L77 · `export function titleFromRow(obj: Record<string, unknown>): string | undefined {`

```text
/**
 * 用户可见标题行 → 标题文本。qoder 的 `custom-title`（-n / rename 落盘）复用
 * claude 内核，claude 自身只有 `ai-title`；行类型与字段名只在这里定义，两个
 * 消费点（`parseSessionJsonl` / `sessions.collectAiTitle`）都走本函数。
 * 显式命名会 trim；自动摘要（`ai-title`）保留原值。
 */
```

### L99 · `title?: string;`

```text
/**
   * 用户可见的会话命名行（qoder 的 `custom-title`，`-n` / rename 落盘；
   * claude 文件没有此行 → undefined）。取最后一次命名（可重命名）。
   */
```

### L106 · `export function parseSessionJsonl(filePath: string): ParsedSession {`

```text
/**
 * Unified parser: single streaming scan of a JSONL file producing both
 * the complete set of cwd values AND the first real user message summary.
 * Replaces the split readCwdFromJsonl (first-cwd) + fileContainsCwd (any-cwd).
 */
```

### L170 · `export function buildFingerprint(filePath: string): string {`

```text
/**
 * Build a fingerprint string from file stat metadata.
 * Uses `size + mtimeNs + ctimeNs + dev + ino` (bigint stat).
 * `size`/`mtime` are required; the rest are best-effort.
 */
```

### L222 · `export class SessionIndex {`

```text
/**
 * In-memory session index with three query views:
 *   byPath:      path → entry
 *   bySessionId: sessionId → Set<path>
 *   byCwd:       cwd → Set<path>
 *
 * Build once, refresh on demand (throttled). Single-file parse failure
 * doesn't affect other files; readdir failure preserves old index.
 */
```

### L255 · `get lastScanError(): unknown {`

```text
/**
   * 最近一次全量扫描的非 ENOENT 失败（undefined = 上次扫描正常）。
   * list 路径用它把「读不到」与「真的没有」区分开。
   */
```

### L283 · `listByCwd(cwd: string): SessionIndexEntry[] {`

```text
/**
   * 该 cwd 的全部会话（newest first）。分页不在这里：`listSessions` 的
   * offset/limit 契约由 reader 用共享 `paginate()` 完成，索引只负责有序全集。
   */
```

### L490 · `private pruneMissing(currentPaths: Set<string>, unreadableDirs: Set<string>): vo`

```text
/**
   * 删除已不存在的文件条目；读取失败的目录除外——本轮没读到不代表文件已删除。
   */
```

## src/session/codex/rollout-reader.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Codex rollout JSONL reader (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 * Handles both the legacy user_message/agent_message vocabulary and the
 * event_msg → item_completed spelling.
 */
```

## src/session/common/content-blocks.ts

### L15 · `export function truncateToolInput(inputStr: string): string {`

```text
/**
 * Truncate a serialized tool-input string to 200 chars, collapsing newlines.
 * Shared by content-block extraction and standalone wire-event readers (kimi
 * tool.call) so the resume card never exceeds its 28KB budget on pathological
 * args (e.g. whole-file writes / long prompts).
 */
```

## src/session/common/pagination.ts

### L1 · `/** Default page size for listSessions. */`

```text
/**
 * Shared pagination / truncation helpers for agent session readers.
 *
 * The six readers (claude/codex/opencode/pi/kimi/dsh) all implement the same
 * offset-clamp + slice + total pattern for `listSessions`, and the same
 * maxEvents tail-cap for `readSessionContent`. These were duplicated (and had
 * drifted on the default limit). Centralized here so the contract is defined
 * once: default page limit is 20, matching the majority of readers.
 */
```

### L14 · `export function paginate<T>(`

```text
/**
 * Paginate a (already-ordered) full item list by offset + limit.
 * Clamps negative offset to 0; caps limit to the remaining items.
 */
```

### L30 · `export function capEvents<T>(events: T[], maxEvents?: number): T[] {`

```text
/**
 * Apply the maxEvents tail-cap shared by readSessionContent:
 * keep the LAST N events; maxEvents <= 0 returns [] (guards the
 * `slice(-0) === slice(0)` full-array trap).
 */
```

## src/session/common/jsonl.ts

### L251 · `export function fileContainsCwd(filePath: string, cwd: string): boolean {`

```text
/**
 * cwd guard：按目录编码定位到的会话文件必须真的属于请求的 cwd（编码有损，
 * N-to-N）。搬迁会话含多个 cwd 值，任一行匹配即通过；早停扫描保持单遍解析
 * 计数锚点。claude / codebuddy 两种项目目录编码都走这里。
 */
```

## src/session/common/usage-accumulator.ts

### L1 · `/** Components of a single usage record. Optional fields default to 0. */`

```text
/**
 * Token usage accumulator for session readers.
 *
 * Aggregates per-turn token component records into cumulative totals
 * and exposes the last record for "current turn" semantics.
 * Public getters return readonly views: readers consume them immediately and
 * never mutate, so copying every snapshot is pure overhead.
 */
```

### L58 · `add(record: TokenComponents): void {`

```text
/**
   * Add a usage record. Optional fields default to 0.
   * The `total` field is **not** summed — the caller decides how to
   * derive it (cumulative sum of parts vs. last-declared vs. max).
   * Here we simply store the per-record total (overwriting previous).
   */
```

### L81 · `bumpCompact(): void {`

```text
/**
   * Record a compact/compaction event.
   * Call once per compact_boundary / compaction line encountered.
   */
```

### L90 · `export function contextWindowOccupancy(l: {`

```text
/**
 * 统一契约：上下文窗口占用 = 末轮 input + output + cacheRead + cacheCreation。
 *
 * 口径以 design.md §9.13/§9.21 为准（文档在 6 处钉死该公式）：上下文占用衡量
 * 「本轮结束后窗口里有多少 token」，末轮 output 已进入历史、下一个 prompt 会
 * 全量携带；与 max() 另一侧的 compact postTokens（含全部内容的压缩后水位）
 * 语义对齐。此前实现漏加 output（长收尾 turn 可低估数千~3 万 token），且
 * compact 会话与非 compact 会话两口径不可比。
 */
```

## src/session/common/throw-session-list-error.ts

### L3 · `export function throwSessionListError(agent: string, err: unknown): never {`

```text
/**
 * session list 故障路径的统一出口：error 日志 + 抛契约文案 + cause 保留。
 *
 * 契约红线：错误文案固定为 `<agent> session list 读取失败: <msg>`（逐字节），
 * router 靠它展示「列表失败」——静默 [] 会让用户误以为没有 session，
 * 与真空不可区分。
 *
 * 各家 ENOENT → 优雅空态的分支是正常路径，留在调用点，不经过这里。
 */
```

## src/session/common/constants.ts

### L1 · `/**`

```text
/**
 * Session-related constants shared across agent session readers.
 */
```

### L5 · `export const STALE_MS = 60 * 60 * 1000;`

```text
/**
 * Threshold (in milliseconds) after which a session is considered inactive.
 *
 * Set to 1 hour — well above the typical 15-minute idle watchdog, so a
 * legitimately paused session is not prematurely marked stale. A file whose
 * mtime is older than this threshold cannot be from a running process.
 */
```

### L14 · `export function isStale(timestampMs: number, now: number = Date.now()): boolean `

```text
/**
 * A session file is stale (cannot be from a running process) when its
 * timestamp is older than STALE_MS. All readers share this single
 * comparison — previously it was re-derived per reader as
 * `Date.now() - mtimeMs > STALE_MS` (or its `< STALE_MS` negation).
 */
```

## src/session/common/recency.ts

### L1 · `import type { AgentSessionReader } from '../../session-contract.js';`

```text
/**
 * Session-list ordering invariant shared by every reader: newest first,
 * with a deterministic id tie-break so index rebuilds / walk-order changes
 * never reorder a page (codex red line: never break out of a partial order).
 */
```

### L17 · `export function newestOf(reader: Pick<AgentSessionReader, 'listSessions'>, cwd: `

```text
/**
 * 列表首项 = 最新会话（`getNewestSession` 的唯一实现，此前 5 个 reader 逐字各抄一遍）。
 * 「newest first」是 `AgentSessionReader.listSessions` 的契约，这里只取第一页第一条。
 */
```

## src/session/common/session-kernel.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Shared JSONL session kernel.
 *
 * Every local agent stores history as JSONL, but each schema answers the same
 * six questions in its own vocabulary: which line starts a turn, which line
 * carries usage, where the display tail begins, what the title/recap is, which
 * files belong to a cwd, and whether the file looks active. This module owns
 * the scan/list/active machinery; an agent supplies a `parse` callback that
 * maps one raw line to that vocabulary.
 *
 * Keeping the pass-1/tail-pass split here means each reader gets the same
 * memory bound (O(tail) parsed objects, no whole-file string array) and the
 * same last-N-events contract without re-implementing `two-pass.ts`.
 */
```

### L53 · `tail?: true;`

```text
/**
   * Move the display tail to the line AFTER this one. Separate from `user`:
   * Claude advances the tail on every user-role record (including tool
   * results), while CodeBuddy only advances it on a real prompt.
   */
```

## src/session/common/two-pass.ts

### L1 · `import { scanJsonlLines, readJsonlLinesFromOffset } from './jsonl.js';`

```text
/**
 * Two-pass scan skeleton shared by the claude / pi session readers (
 * lineage): pass 1 STREAMS the whole file once via `scanJsonlLines`
 * (no `string[]` materialized), parsing each line exactly once to collect
 * scalars (usage, tail offset, title) while retaining NO parsed objects; pass
 * 2 re-reads ONLY the tail from the recorded offset and re-parses it for
 * content events — O(tail) memory for both raw line strings and parsed
 * objects, instead of O(whole file).
 *
 * Parse ratio: ≈1.0–1.5× line count when a user message exists (streaming
 * full-file scan + tail re-parse of the usually-short post-user lines). When
 * the session has NO user message, tailOffset stays -1 and the tail IS the
 * whole file → scan(N) + tail(N) = 2.0× — the known asymptotic upper bound of
 * the two-phase design.
 */
```

### L20 · `export function tailOffsetAfter(line: string, offset: number): number {`

```text
/**
 * Byte offset where the tail begins: the start of the line AFTER `line`.
 * `offset` is the byte offset of `line` itself; +1 accounts for the trailing
 * '\n'.
 */
```

### L29 · `export function scanJsonlOnce(`

```text
/**
 * Pass 1: stream the file once, parse each line exactly once (broken lines
 * skipped), and feed the parsed object + raw line + byte offset to `handle`.
 * `handle` may mutate closure state to collect scalars and track the tail
 * offset (via tailOffsetAfter on user lines).
 */
```

### L50 · `export function scanTailEvents(`

```text
/**
 * Pass 2: re-read only the tail (lines after `tailOffset`; the whole file
 * when tailOffset is -1) and map each parsed line to content events via
 * `mapLine` (return an array — possibly empty — of events; returning null
 * skips the line entirely). `maxEvents` keeps the LAST N events
 * (`maxEvents <= 0` → [], guarding the `slice(-0)` full-array trap).
 */
```

## src/session/codebuddy/usage-log.ts

### L74 · `function codebuddyLogFileName(cwd: string): string {`

```text
/**
 * CodeBuddy 日志文件名：`<cwd basename>__<md5(cwd)>.log`（真机实测命名）。
 * 同一项目同一天的所有进程 append 到同一个文件。
 */
```

### L106 · `function parseCallRow(line: string, sessionId: string): CodebuddyCallRow | undef`

```text
/**
 * 从一行日志解析调用记录。只有完整 JSON 且 `conversation_id` 命中目标
 * session 才返回；半写入行、旧格式、其他 session 的行一律跳过。
 */
```

### L145 · `export function readCodebuddyLogUsage(`

```text
/**
 * 汇总某个会话的逐请求用量。日志跨日期目录读取；全部文件都读不到时返回
 * undefined。`turn` 取日志里最后出现的 `conversation_request_id`（同一会话
 * 的 turn 串行，日志顺序即时间顺序）。
 */
```

## src/session/codebuddy/session-reader.ts

### L11 · `export class CodebuddySessionReader implements AgentSessionReader {`

```text
/**
 * Adapter that exposes CodeBuddy's session-reading functions through the
 * unified `AgentSessionReader` interface. Same shape as ClaudeSessionReader —
 * path config（configDir）住在 reader 构造器，router/bridge 只见契约接口。
 */
```

### L23 · `private readonly listCache = new TtlCache<string, AgentSession[]>(10_000);`

```text
/**
   * cwd → 会话全集（mtime 倒序）缓存。listCodebuddySessions 每次全量
   * readdir + stat + 逐文件 cwd 早停扫描，无 claude 式索引；TTL 窗口内的
   * /resume 翻页与 getNewest 复用同一份快照（opencode reader 同款口径）。
   */
```

## src/session/codebuddy/sessions.ts

### L1 · `import path from 'node:path';`

```text
/**
 * CodeBuddy JSONL sessions: `~/.codebuddy/projects/<encoded-cwd>/<id>.jsonl`.
 * Assistant usage lives on the last message of each turn; the per-request log
 * is preferred when present because it captures every model call.
 */
```

## src/session/registry.ts

### L3 · `export class SessionReaderRegistry {`

```text
/**
 * Registry of `AgentSessionReader` instances, keyed by `AgentKind`. Mirrors
 * `AgentRegistry` but for session-history reads. `src/wiring/runners.ts` registers one
 * reader per available agent at startup; router/bridge look up readers here
 * instead of importing `sessions.ts` directly.
 */
```

## src/session/session-store.ts

### L6 · `export function logNonEnoentDebug(err: unknown, message: (errText: string) => st`

```text
/**
 * session reader 共用的失败留痕（claude stat / kimi realpath）：ENOENT 是两次
 * 查询之间的正常竞态，静默；其余 errno 必须 debug 留痕，否则「文件不可读」
 * 会被误判成「会话不活跃」。文案由调用方按场景给出，逐字保持。
 */
```

### L32 · `type SessionIdMapKey = 'sessions' | 'sessionCwds' | 'previousSessions' | 'arriva`

```text
/**
 * per-agent 字符串 Map 的字段名：sessions / sessionCwds / previousSessions /
 * arrivalSessions。四类 getter 的方法体原本完全重复，唯一差异就是读/写
 * 哪一个 Map；合并成单一实现后用这个键显式选择，行为（空串归一、agent
 * 隔离、落盘）逐项保持。
 */
```

### L149 · `private agentEpochs = new Map<string, number>(); // key: userId agent`

```text
/**
   * 进程内会话代际（防 /new 被在途 run init 写回撤销）：
   * 每次「用户意图移动 session 指针」+1。system.init 写回通道不 bump。
   * Bridge 在 run 启动时快照 epoch，init 写回前比较——不一致说明 /new、
   * /cd、/resume 等在 run 在途时移动了指针，该 run 的写回是 stale 的，丢弃。
   * 不持久化：重启后无在途 run，stale 写回不可能发生。
   * 独立 Map 而非 SessionEntry 字段：entry 有 ~10 处整体重构点，字段易漏传。
   */
```

### L188 · `private static readonly PERSIST_DEBOUNCE_MS = 1_500;`

```text
/**
   * run 生命周期写回（system.init / turn_started / result）的落盘去抖窗口。
   * 一次 run 至少 3 次写回，每次都是带 fsync 的全量原子写（mkdir+write+fsync+
   * rename+unlink 六个同步 syscall）；窗口内合并为一次。用户命令（/new、/cd、
   * /resume、/config 切换）不经过此路径，仍即时落盘。
   */
```

### L208 · `flushPendingPersist(): void {`

```text
/**
   * 立即落盘尚在去抖窗口内的写回（幂等；无 pending 时是 no-op）。
   * 进程退出路径（index.ts 的 'exit' 钩子）调用，防止最近一次指针更新丢失；
   * SIGKILL/断电场景丢失最近 ≤1.5s 的指针更新是已接受的损耗——指针只是
   * 恢复便利，agent 会话本身已持久化。
   */
```

### L232 · `private mutateEntry(`

```text
/**
   * Clone the user's entry, apply `mutate` to it, and store the result.
   * Creates a fresh empty entry when the user has none. All the per-field
   * setters (clearSessionId / setPreviousSessionId / setArrivalSessionId /
   * setCwd / setSessionId / setSessionIdAndCwd / setSessionIdAndSessionCwd)
   * use this to avoid each re-spelling the "clone entry, tweak one Map" dance.
   */
```

## src/session/qoder/sessions.ts

### L1 · `import path from 'node:path';`

```text
/**
 * Qoder 会话读取内核：jsonl 与 Claude Code 同构
 * （parentUuid/uuid/type:user|assistant/message/sessionId/cwd/version +
 * Qoder 私有行类型 workspace-directories/runtime-config/attachment/
 * task_reminder/skill_listing），因此 list/read/active 直接复用 claude 的
 * 函数内核（src/session/claude/sessions.ts），只差异目录：
 *
 *   `<configDir>/projects/<encodeProjectDirName(cwd)>/<sessionId>.jsonl`
 *
 * configDir 缺省按 ~/.qoder-cn（CN 版）→ ~/.qoder（国际版）顺序探测
 * （resolveQoderConfigDir）。目录编码与 claude 同款（前导 `-`、`_`→`-`）。
 *
 * claude 内核对未知行类型（Qoder 私有行）一律按「无 content blocks 的元数据
 * 行」处理，不会误进事件流；Qoder 私有行是否携带终态标记（影响
 * isSessionActive 的末行判定）待真机验证，v1 沿用 claude 的终态集合。
 *
 * 复用处的错误文案重打 qoder 标签：claude 内核抛「claude session list 读取
 * 失败」，qoder 侧原样透传会让用户误以为在读 claude 的会话。
 */
```

### L76 · `export class QoderSessionReader implements AgentSessionReader {`

```text
/**
 * Adapter that exposes Qoder's session-reading functions through the unified
 * `AgentSessionReader` interface. Thin wrapper over `sessions.ts` exports —
 * same shape as ClaudeSessionReader（projectsDir 换成 Qoder 的 configDir 探测）。
 */
```

## src/router/path-validation.ts

### L11 · `export function statPath(target: string): StatResolution {`

```text
/**
 * Inspect a path without a preceding existsSync call.
 *
 * stat already distinguishes missing paths from files/directories and closes
 * the exists→stat race. Permission and other IO failures stay distinguishable
 * from a normal missing path so callers can keep their user-facing messages.
 */
```

## src/router/config/codebuddy.ts

### L1 · `import { loadCodebuddyConfig, type CodebuddyConfigResult } from '../../config/co`

```text
/**
 * CodeBuddy（纯 ACP）/config 卡。模型可用性以 model-state 学到的账号清单
 * 为准，未学到才用 ACP 目录探针兜底；目录只提供展示名/费率。都不可用时模型
 * 回退文本输入、档位回退静态清单；沙箱为官方两态。
 */
```

### L42 · `function modelField(cbCfg: CodebuddyConfigResult, configured: string): ConfigFie`

```text
/**
 * 模型：目录可用 → 下拉（展示名 + 费率），否则文本输入。
 *
 * 选项文本不带 id：目录里多数 id 只是展示名的重复（`Deepseek-V4.1-Flash`
 * 与 `deepseek-v4.1-flash`）。同名模型的费率通常不同（实测
 * `deepseek-v4.1-flash` x0.00 / `deepseek-v4.1-flash-sg` x0.03），仍可区分；
 * 只有「名称 + 费率」完全相同的极端情况才补 `（id）`，避免下拉里出现两个
 * 一模一样的选项。
 */
```

### L90 · `function regionField(current: string | undefined): ConfigField {`

```text
/**
 * 区域手动锁定：写 `agents.codebuddy.env.CODEBUDDY_INTERNET_ENVIRONMENT`。
 * `auto` 删除该键（自动判定）；internal / external 锁定对应端点。保存后
 * router 的 codebuddy identity 失效逻辑会清 runner / session，下一条消息生效。
 */
```

## src/router/config/kimi.ts

### L1 · `import {`

```text
/**
 * Kimi config builder — builds fields and handles field changes for Kimi agent.
 *
 * Kimi is pure ACP mode: permissionMode (manual/auto/yolo) and the ACP
 * sub-config fields are always shown.
 */
```

## src/router/config/opencode.ts

### L1 · `import { loadOpencodeConfig, loadOpencodeConfigAsync } from '../../config/openco`

```text
/**
 * OpenCode config builder — builds fields and handles field changes for OpenCode agent.
 */
```

## src/router/config/types.ts

### L15 · `type: 'select' | 'input' | 'note';`

```text
/**
   * 控件形态，`common/render.ts` 一一对应：select=下拉、input=文本框、
   * note=纯说明行。没有 boolean——卡片只放配得了的控件，未上卡的键走 YAML。
   */
```

## src/router/config/pi.ts

### L1 · `import {`

```text
/**
 * Pi config builder — builds fields and handles field changes for Pi agent.
 */
```

## src/router/config/common/permission-mode.ts

### L3 · `export function permissionModeField(`

```text
/**
 * 权限模式下拉：两个 builder 只有 key 与枚举清单不同，控件形态一致。
 * 放在 common 以免各自拆出的 per-field helper 长成逐字重复。
 */
```

## src/router/config/common/render.ts

### L1 · `import { getConfigValue, type AppConfig } from '../../../config/index.js';`

```text
/**
 * Shared config card rendering logic.
 *
 * Builds CardKit 2.0 elements for config fields (select dropdown, input, note).
 * Used by all agent config builders and the shared tabs (idle, logging).
 *
 * 控件形态只有 `ConfigField.type` 里那三种，且每种在本文件都有对应 builder：
 * 渲染端与处理端（router 的 `config.set` / `config.input`）必须一一对应，
 * 「渲染得出按钮、点了没人处理」是禁止状态（守卫见 config-card-controls.test.ts）。
 */
```

### L123 · `function refreshButtonRow(): object {`

```text
/**
 * 刷新按钮行：与表单行同构（左列 weight 2 + 右列 weight 3），与上方控件列
 * 左右对齐、同宽。裸 `body` 级 button 占满整行。左列放一个空格 `plain_text`
 * 占位，不用空 `lark_md`（空内容未验证过）。
 */
```

## src/router/config/common/model-patch.ts

### L1 · `/**`

```text
/**
 * Shared field-change patch helpers for agent config cards.
 *
 * `resetModelPatch` captures the "provider changed → reset model to the new
 * provider's first model" behavior that opencode/pi/codex config builders were
 * duplicating.
 */
```

## src/router/config/claude.ts

### L1 · `import {`

```text
/**
 * Claude config builder — builds fields and handles field changes for Claude agent.
 */
```

### L28 · `const PERMISSION_MODE_OPTIONS = CLAUDE_PERMISSION_MODES.filter((m) => m !== 'man`

```text
/**
 * 下拉不展示 manual：CLI 认这个值（claude --help），但它和 'default' 是两个不同的
 * 配置口径（显式传参 vs 省略参数），并列展示用户无从分辨取舍，所以只留 'default'。
 * 代价：配置里手写的 manual 在卡片上按 'default' 显示，改动其它项保存时会被写回
 * 'default'（见 buildFields 的 displayedPermissionMode）。
 */
```

## src/router/config/codex.ts

### L1 · `import {`

```text
/**
 * Codex config builder — builds fields and handles field changes for Codex agent.
 */
```

## src/router/config/index.ts

### L1 · `import type { AgentKind } from '../../agent-kinds.js';`

```text
/**
 * Config card builder registry — provides getConfigBuilder(agent) factory.
 *
 * Each agent implements AgentConfigCardBuilder in its own file.
 * Adding a new agent = add a file + register here (no upstream changes needed).
 */
```

### L19 · `export const DEFAULT_AGENT_ORDER: readonly AgentKind[] = [`

```text
/**
 * 首次启动默认展示的 Coding Agent 顺序：Codex → Claude → OpenCode → Pi → Kimi
 * → DSH → CodeBuddy → Qoder。未安装（availability === false）的 agent 在展示时
 * 排到后面（见 sortAgentsForDisplay），同组内保持本顺序。
 */
```

### L67 · `export function sortAgentsForDisplay(`

```text
/**
 * 按展示规则排序 agent 列表：明确未安装（availability === false）的排后，
 * 已安装/未知的在前；同组内保持传入顺序（canonical order）。
 * Array.prototype.sort 是稳定排序，因此按可用性分组不会打乱组内顺序。
 */
```

## src/router/config/qoder.ts

### L1 · `import { loadQoderConfig, refreshQoderConfig } from '../../config/qoder-config.j`

```text
/**
 * Qoder（`qodercn --acp`）/config 卡。模型来自 `--list-models`（宽松解析），
 * 档位来自 CLI 校验报错（qoder-config.ts）；探测失败均回退文本输入。权限
 * 模式用 ACP 原生词汇，旧 snake_case 值显示前归一。
 */
```

### L46 · `function effortField(effortOptions: string[], current: string): ConfigField {`

```text
/**
 * 推理强度：有探测档位 → 下拉（首项 'default' = 不传 --reasoning-effort，
 * 跟随 Qoder 自己的 settings.json）；探测不成立 → 文本输入（旧口径）。
 * 现配置值不在探测清单里时追加为可选项（input 时代存下的自由文本，避免空选）。
 */
```

### L74 · `function contextWindowFields(contextWindow: number | undefined): ConfigField[] {`

```text
/**
 * 上下文窗口：预设下拉（1M/500K）+ 自定义输入，双字段写同一个 key（同 codex
 * 模型字段的「下拉 + 自定义」口径）。'default'（自造值）= 不传
 * --context-window 跟随 CLI/模型（实测默认即 1M，但不钉死，CLI 改默认不漂移）；
 * 自定义值追加进下拉，避免空选。CLI 侧校验只有「正整数」（实测任意正整数
 * 静默通过），预设档只是快捷方式，不是枚举。
 */
```

## src/router/config/dsh.ts

### L1 · `import type { AgentConfigCardBuilder, ConfigField, SelectOption } from './types.`

```text
/**
 * DSH（HTTP-only）/config 卡。token 只走 YAML，不渲染。
 *
 * 目录在打开卡前由 `prefetch()` 拉取，失败/离线回退固定兜底，卡不依赖 DSH
 * 在线。preset/permission/model/effort 用 `'default'` 哨兵表示跟随服务端
 * 默认（save 时删键）；不能用空串——飞书 select 会把空 initial_option 当
 * 「未选择」，选中态无法回显。provider 无哨兵，缺省按 `deepseek-official`
 * 生效，清单来自服务端目录。
 */
```

## src/router/card-action-feedback.ts

### L1 · `/** 只转发这两类；success/info/loading 由原地刷新的卡片表达。 */`

```text
/**
 * 非直返 card action 的异步回执判定（入口层的出站侧）。
 *
 * `src/message-handlers.ts` 的 card action 分发只有两类出口：`DIRECT_RETURN_CMDS` 同步
 * return 给飞书回调（toast 能弹），其余走 `bridge.enqueueImmediate` /
 * `bridge.enqueue`。即时动作带 `card` 的响应由入口层原样回给飞书；不带 `card`
 * 的响应（以及串行队列路径）里，handler 返回的 toast 无处可去，本模块给出要
 * 转发的文案：失败/告警换成一条持久文本消息（卡片只承载成功态，失败在刷新后
 * 的卡片上完全看不出来），成功类不回执（逐次回执会把聊天刷成日志）。
 */
```

### L15 · `export function actionFeedbackText(res: unknown): string | undefined {`

```text
/**
 * 从 `router.handleCardAction` 的返回值里取出应异步回给用户的文本。
 *
 * 返回 undefined = 无需回执。结构不合期望时同样返回 undefined（判定函数不得
 * 成为 fire-and-forget 任务里新的抛错源）。
 */
```

## src/router/order-exec-dispatch.ts

### L6 · `export async function dispatchOrderExecForQueue(args: {`

```text
/**
 * Dispatch an `order.exec` card action as an equivalent queued user message
 * (Plan A): resolve the order text at the enqueue boundary, then enqueue it
 * through `router.handle(orderText)` — the same path a hand-typed message
 * takes. The real text flows as the queue `messagePreview` (→ queue card
 * display + edit default_value) and as the forwarded content; a unique
 * internal key is used as the queue dedup key instead of the Feishu card
 * messageId (one order card is clickable N times, so the card messageId is
 * 1:N with enqueue actions and must not be reused).
 *
 * Extracted from `src/index.ts` so the enqueue-time contract is unit-testable
 * without wiring up the full `main()` graph. Returns a short status string
 * for the caller to log; performs its own error feedback via `bridge.sendResult`.
 */
```

## src/router/actions/session-actions.ts

### L19 · `export async function handleResumeUse(`

```text
/**
 * resume.use: 从 /resume 列表卡切换到所选会话。
 */
```

### L136 · `export async function handleCardStop(`

```text
/**
 * Handle stop card action: interrupt current run.
 */
```

### L186 · `export async function handleJobKill(`

```text
/**
 * Handle a terminal card's 「停止」 on one background job.
 *
 * 任务跨 run 生命周期，所以卡片按钮是唯一入口；失败必须给出可读原因
 * （任务已自行结束、服务重启后快照被回收），不能点了没反应。
 */
```

### L210 · `export async function handleStopSession(`

```text
/**
 * Resume-card 「终止」: cancel the host turn and replace the clicked card with
 * its post-cancel rendering. The callback is awaited by the entry layer, so the
 * rebuilt card must ride the response; a bare PATCH would be undone by Feishu's
 * pre-click snapshot.
 */
```

## src/router/actions/config-render.ts

### L45 · `export function rememberConfigCard(host: CommandRouter, messageId: string | unde`

```text
/**
 * 记住一张 config 卡片 messageId（有界：超限丢最早的一张）。
 * 无 messageId 的调用（测试/文本路径）不登记。
 */
```

### L59 · `export function budgetConfigCard(card: object, where: 'inline' | 'patch'): objec`

```text
/**
 * 配置卡的单一预算出口：inline 响应体与兄弟卡 PATCH 必须走同一套口径。
 *
 * 飞书对单卡「带 tag 节点 ≤ 200」（`MAX_CARD_COMPONENTS` 保守到 190）的限制在
 * send 与 patch 两条路径上都成立。只在一处裁剪会让另一条路径被 `11310` 拒绝，
 * 而 `patchCard` 失败会把该卡从 `configCardIds` 永久剔除——多卡同步静默失效，
 * 表面症状是「只有刚点的那张卡有新值」。
 */
```

### L77 · `async function refreshConfigCards(host: CommandRouter, excludeMessageId?: string`

```text
/**
 * 把当前草稿刷到所有已知 config 卡片上（仅后台渲染队列调用）。
 *
 * **不在这里登记卡片**：登记是调度时刻的事（scheduleConfigRender 同步完成，
 * `/c` 文本命令通过 skipRemember 排除）。之前把「是否登记」存进合并后的 pending
 * 再传给本函数，合并时字段一丢就会把用户文本消息 id 登记成 config 卡，之后每次
 * config.set 都会把那条聊天消息 PATCH 成配置卡。职责拆开后这类事故不可能再出现。
 *
 * `excludeMessageId` 是刚被响应体替换的那张，跳过避免同消息重复 PATCH 触发
 * 飞书 230429。注意：它同时意味着这张卡不会拿到本轮刷新后的目录（如 DSH 新增
 * provider），下一次点击会补齐——最终一致，不做二次 PATCH。`config.refresh`
 * 是例外：它不回 inline 卡片，让所有卡（含被点击那张）统一走这一条 PATCH 路径。
 */
```

### L106 · `export function scheduleConfigRender(host: CommandRouter, req: ConfigRenderReque`

```text
/**
 * 调度一次后台渲染。同步返回，不等待任何网络写。
 * 多次调用在窗口内合并：保留最后一次的 ctx 与 inlineMessageId。
 */
```

## src/router/actions/config-actions.ts

### L49 · `export function captureCatalogSignature(host: CommandRouter): string {`

```text
/**
 * 目录基线：编码「当前卡片上用户能看到的全部下拉选项」+ 探测失败状态。
 *
 * 在后台探测**点火之前**取一次、落地之后取一次，两者一致就不补刷卡片。
 * 取的是 `buildFields()` 的字段描述符，不是渲染后的卡片 JSON：不受
 * `enforceCardBudget` 裁剪影响，也不含 CLI 输出顺序与内部时间戳。
 */
```

### L63 · `async function applyConfigFieldChange(`

```text
/**
 * 把一次字段变更交给当前 agent 的 config builder（处理 provider→model 这类
 * 依赖关系），逐条写进草稿。`config.set`（下拉）与 `config.input`（输入框提交）
 * 共用同一套应用逻辑。
 *
 * apply 段全是内存操作（+ 目录 SWR 同步读），不含网络写；卡片渲染交给后台队列。
 */
```

### L103 · `export function enqueueConfigAction(`

```text
/**
 * 串行化 config.* 卡片回调的**内存草稿** apply（修复连击卡死 bug）。
 *
 * 与旧版的区别：链里只有内存读写 + 建卡，没有网络写；卡片 PATCH 由独立的
 * 后台渲染队列串行合并。因此不再 `await host.configSaveTail`——旧版等后台 tail
 * 会让一次慢收尾传染给后续每一次点击（日志里连点后接超时的形态）。
 */
```

### L226 · `async function sendSwitchNotice(`

```text
/**
 * 切换 Agent 的持久化通知：仍在回调内发送，但给一个响应预算。
 *
 * 锚定契约要求它是**持久消息**（成功不回 toast、失败才回退 info toast），所以
 * 不能直接丢进后台渲染队列。但这是整条回调里唯一剩下的网络写：写盘与运行时
 * 传播已经完成，若网络长尾（重试、限流）把它拖过飞书 3 秒上限，用户看到的是
 * 「目标服务器超时未响应」而配置其实已保存——最坏的误导。
 *
 * 超预算时通知转后台继续发；后台也失败才补一条文本回执，保证用户最终仍能
 * 看到「切到哪个 agent」，只是不在同一次回调里。
 */
```

### L278 · `function invalidateAgentSessionState(host: CommandRouter, userId: string, agent:`

```text
/**
 * Identity-bound sessions cannot be restored after an identity or service
 * boundary changes. This clears current, previous, arrival, and per-agent cwd
 * slots while preserving the user's main cwd.
 */
```

### L619 · `export function buildConfigSwitchCard(`

```text
/**
 * Build card for config.save agent switch.
 * When the new agent has a restored session, renders a Resume card (shared
 * body via buildResumeLikeCard) with session history + stop/new buttons.
 * When the session was cleared, renders a compact notice card instead.
 */
```

## src/router/actions/shared.ts

### L34 · `root?: string;`

```text
/**
   * `/ls` 浏览起点（本次 `/ls <dir>` 指定的目录；省略时 = cwd）。
   * 卡片上的「返回」按钮回到这里，而不是回到会话工作目录。
   */
```

### L39 · `trail?: Array<{ path: string; offset: number }>;`

```text
/**
   * `/ls` 浏览痕：上级目录的原页码（只记录离开时不在第 1 页的目录）。
   * 「上级」/「返回」据此回到进入子目录时所在的那页。服务端零状态，随卡片
   * callback value 传递。
   */
```

### L51 · `q?: string;`

```text
/**
   * /ws 与 /ls 列表的关键词筛选（空/缺省 = 无筛选）。服务端零状态：只随卡片
   * callback value 传递，且仅在非空时注入，旧卡片 payload 形态不变。
   */
```

### L56 · `clearQuery?: boolean;`

```text
/**
   * 「清除筛选」按钮标记。按钮 callback 不带 input_value，但显式标记比依赖
   * 「读不到输入值」更稳（部分客户端可能把输入框残值一并回传）。
   */
```

### L80 · `export interface CardActionResponse {`

```text
/**
 * Response a cardAction handler may return to give the clicking user native
 * immediate feedback (mirrors the SDK's CardActionResponse, passed through by
 * the connector). `toast` gives transient feedback; `card` replaces the
 * clicked card in place. Returning void/undefined means "no immediate
 * response" (original behavior). The index signature keeps it assignable to
 * the SDK's loose `Record<string, unknown>`.
 */
```

### L98 · `export function responseWithCard(`

```text
/**
 * 构造携带重建卡的回调响应。飞书用响应体里的 `card` 原地替换 pre-click 卡；
 * 只调 `updateCardInPlace` 而不把卡放进响应时，空响应会让飞书恢复点击前的
 * 快照——列表翻页/筛选表现为「闪一下又回到原页」。
 */
```

### L113 · `export function normalizePageArgs(`

```text
/**
 * 归一化卡片分页参数：clamp pageSize 到 [1,maxPageSize]，offset 归整为
 * 非负整数并对齐到页边界。非数字 payload（如 'abc'）不得产生 NaN slice。
 *
 * 「跳转页码」输入框（paginationBar 内置）的提交值优先于 offset；非法输入
 * 返回 `error` 文案，调用方应回错误 toast 且不刷新卡片。
 *
 * resume.page / active.page 共用，避免两处重复实现分页归一化。
 */
```

### L152 · `export function searchQueryFrom(value: CardActionPayload): string | undefined {`

```text
/**
 * 搜索框提交值单源读取：`inputValue` 主路（CardKit 2.0 input 提交（键盘回车/
 * 完成键）经 raw `action.input_value` 回传，SDK normalizer 会丢弃
 * `action.input_value`，依赖 connector 的 includeRawEvent）+
 * `formValue[searchInput]` 回退。空串/纯空白一律归一为 undefined = 清除筛选，
 * 不是报错也不是无操作。「清除筛选」按钮带 `clearQuery`，直接短路为 undefined。
 */
```

### L180 · `function workspaceLine(sessionStore: SessionStore, userId: string): string {`

```text
/**
 * 回执里的工作区行（`📁 <cwd>`，无 cwd 落 `(未设置)` 占位）。「下一条消息
 * 从哪儿开新对话」类回执（/new 与 agent 切换的清空分支）共用此格式，避免
 * 两处各写一份文案后漂移。
 */
```

### L192 · `export function applyNewSession(`

```text
/**
 * 「开新会话」的统一入口（/new 命令与 run 卡「✨ 新会话」按钮共用）：
 * 清当前 agent 的会话绑定（含 per-agent sessionCwd；主 cwd 保留——/new 后
 * /resume 仍能用原工作目录），返回带工作区的回执文案。
 *
 * 两条触发路径必须走这里，回执不允许再分叉（§9.19：按操作语义分类，
 * 不按触发方式分类）。
 */
```

### L209 · `export const MAX_CONFIG_CARDS = 5;`

```text
/**
 * 记住并同步刷新的 config 卡片数上限。一次 /config 会话里用户实际会交互的
 * 卡片只有最近一两张，5 张足够覆盖；无上限会让长跑进程的 Set 随卡片数增长。
 */
```

### L221 · `export const CONFIG_SWITCH_NOTICE_BUDGET_MS = 1_200;`

```text
/**
 * `config.save` 切换 Agent 的持久化通知在回调内发送的上限（ms）。
 *
 * 这条通知是本回调里唯一的网络写（锚定契约要求它是持久消息，不走后台渲染
 * 队列）。没有预算时，网络长尾会把回调拖过飞书 3 秒上限——而写盘已经完成，
 * 用户看到的是「超时未响应」。超时后通知转后台补发（见 sendSwitchNotice）。
 */
```

### L238 · `export async function deliverFileToFeishu(`

```text
/**
 * 校验并发送本地文件到飞书（≤30MB）。成功返回 null（文件已发出），失败返回
 * 错误 CommandResult 由调用方展示。
 *
 * `/download` 与 `ls.file` 卡片按钮共用，避免两处重复 30MB/存在性校验。
 */
```

### L272 · `function touchesAgentConfig(keys: readonly string[], kind: string): boolean {`

```text
/**
 * 本次改动是否触及某个 agent 的配置——两种键形态都要认：现行 `agents.<kind>[.*]`
 * 与历史的顶层 `<kind>[.*]`（claude 至今是顶层键）。判定曾抄在三处（agent 变更检测 /
 * approval 热推），每加一个 agent 都得记得改两遍，与 AGENT_KINDS 名单漂移是
 * 同一种事故，这里收成一处。
 */
```

### L305 · `export function applyDefaultAgentSwitch(`

```text
/**
 * defaultAgent 切换时的 session 迁移（Step 0-3）。抽为模块级命名函数，
 * 避免其内部分支与判定闭包计入外层 propagateConfigSave 的 CC。
 */
```

### L370 · `export function parkDshSessionBoundaryNotice(`

```text
/**
 * DSH 会话边界变更（preset/host）共用的 notice 计算。返回更新后的 notice；
 * 条件不满足时原样返回 currentNotice，等价于原闭包「不修改」的语义。
 */
```

## src/router/actions/command-actions.ts

### L297 · `export async function cmdUpdate(`

```text
/**
 * /update: check for newer version and upgrade if available.
 * /update check: only check, don't upgrade.
 *
 * Flow: check version → if newer, install → report success (no auto-restart).
 */
```

### L349 · `export async function cmdClone(`

```text
/**
 * /clone [name] — 复制分身：进入 clone 状态机（发二维码、等扫码、自动绑定）。
 * 全程由 CloneSession 自己经 connector 发消息（含二维码图片），故返回 null。
 */
```

### L425 · `export async function cmdDownload(`

```text
/**
 * `/download <path>`（别名 `/d`）：把本地文件直接发送到飞书。
 *
 * 路径解析与 `/ls` 一致：`~` 展开到 home；相对路径基于当前 cwd（无 cwd 时
 * 必须给绝对路径）。成功时文件本身即回复，返回 null（不额外发文本）。
 */
```

### L563 · `hostRunning: boolean;`

```text
/**
   * 会话在宿主侧仍有在途 turn（仅 DSH 的 isSessionActive 是服务端 running
   * 事实）。与 isActive（本进程 activeRun）分开：宿主 turn 没有本地 runId，
   * 不能渲染 stop，但压缩同样会被拒，必须据此隐藏 Compact。
   */
```

### L572 · `activeRunRunId?: string;`

```text
/** runId of the in-process activeRun, when activeRunning is true.
   * Used to bind the stop button to the real UUID runId (not sessionId),
   * since bridge.interruptCurrentRun matches on active.runId. */
```

### L692 · `export function buildResumeLikeCard(`

```text
/**
 * Shared body of the two "resume-like" cards（cwd 切换后的 auto-resume 与
 * config.save 换 agent）：两者都是同一序列 readSessionDisplayState →
 * buildResumeActionButtons → buildSessionHistoryCard，差异仅 4 处——
 * Compact 按钮（仅 auto-resume，canCompactSession 门控）、标题文案、
 * headerText 的「已恢复…会话」行与可选尾部行、空会话占位——全部参数化，
 * 共享序列只留一份（Clean Code DRY）。
 */
```

### L782 · `function canCompactSession(host: CommandRouter, agentKind: string, cwd?: string)`

```text
/**
 * Whether a session of the given agent kind can be compacted from a resume
 * card. duck-typing — check if the runner has `runCompact`
 * (codex app-server, kimi acp), instead of hardcoding agentKind === 'codex'.
 */
```

### L849 · `export function dshPresetMismatch(`

```text
/**
 * DSH /resume preset 一致性校验：返回 mismatch 详情，或 undefined（一致/不可判定）。
 *
 * session 的 preset 在创建时固定（§2.1）。通过 listSessions 拿到目标 session 的
 * agentPreset 与当前配置比对：不一致时不静默复用（返回提示），一致或查询失败
 * （无法判定）时不阻断，避免 DSH 离线导致 /resume 完全不可用。
 */
```

### L879 · `export function buildActiveCardFromMemory(`

```text
/**
 * Build CardKit 2.0 /active card from bridge memory (not file system).
 * Shows only runs that were started by THIS bridge process.
 * Paginates with ACTIVE_PAGE_SIZE (default 20) items per page.
 */
```

### L985 · `function appendActiveCardSection<T extends { runId: string; cwd: string; termina`

```text
/**
 * Render one section of the /active（/ps）card — the agent-runs and
 * bash-runs sections are the same loop (title line → per-entry rows →
 * stop button → trailing hr) and differ only in the title and the two
 * per-entry content rows, which the caller supplies via `renderRows`.
 *
 * Cross-section offset accounting (caller threads `remaining`/`skipped`
 * through the returned value): entries rendered decrement `remaining` and
 * consume the offset (`skipped` → 0, so the next section renders from its
 * own head); a section the offset/page has moved past deducts its full size
 * from `skipped` instead, so agent runs eat the offset before bash runs do.
 */
```

## src/router/actions/queue-actions.ts

### L23 · `export async function handleQueueCancel(`

```text
/**
 * Handle queue.cancel: remove this message from the queue.
 */
```

### L48 · `function registerEditedReplacement(`

```text
/**
 * 把「执行编辑后的内容」注册成原队列槽位的一次性 replacement（复用入队时
 * 捕获的 binding + 恢复 lane cwd，否则编辑后重跑的 run 会丢 cwd 与绑定）。
 *
 * 重新入队不行：`enqueue` 只能追加到 promise 链尾部，会把编辑任务甩到
 * 后来者后面，违背「立即执行 = 下一个就跑」。三个调用点都必须在任何 await
 * 之前注册——begin 路径消费 replacement 的时机不可预测（见
 * handleQueueImmediate 步骤 1.5 的竞态说明）。
 */
```

### L224 · `async function reportImmediateOutcome(`

```text
/**
 * `queue.immediate` 的终态反馈（唯一出口）。
 *
 * 承诺必须与真实调度一致：目标只有确实是停止后的下一个，才可以把它的卡翻成
 * 「执行中」并说「将立即执行」；在途接跑/被撤销/被抢先/远程停止未确认四种状态
 * 各给各的文案（把没发生的事说成发生了，比沉默更糟——用户会据文案决定要不要重发）。
 */
```

### L297 · `export async function handleQueueDiagnose(`

```text
/**
 * Handle queue.diagnose: show diagnostic info for why message is queuing.
 */
```

### L394 · `export async function handleQueueEdit(`

```text
/**
 * Handle queue.edit: show input field for editing the queued message.
 */
```

### L464 · `export async function handleQueueInput(`

```text
/**
 * Handle queue.input: update the queued message with new content.
 * Returns a CardActionResponse carrying both a toast (immediate feedback,
 * no separate message sent) and a `card` field so Feishu renders the
 * updated queue card in place, closing the edit form. A toast-only response
 * leaves the card stuck in the edit state (Feishu keeps the pre-click card
 * when the callback response has no `card` field).
 */
```

### L546 · `export function mintQueueTaskKey(host: CommandRouter, kind: string, id?: string)`

```text
/**
 * 铸造一个排队条目身份 key（唯一铸造点）。
 *
 * 调用方：order.exec 文本钩子（resolveOrderExecForQueue）与入口层
 * （message-handlers.ts）的非即时卡片动作入队。卡片 messageId 只能当「回复目标」
 * （`taskMeta.feishuReplyTo`），不得当队列 key —— 理由见
 * `queueTaskKeyCounter` 字段注释。
 */
```

## src/router/actions/ls-actions.ts

### L13 · `function readTrail(value: CardActionPayload): LsTrailEntry[] {`

```text
/**
 * 解析卡片回传的 trail（外部输入）：只收字符串 path + 有限 offset。
 * 旧卡片 / 手写 payload 没有该字段 → []，行为退回「上级回第 1 页」。
 */
```

### L30 · `export function pagingOffset(`

```text
/**
 * 分页卡动作的 offset 解析：优先读取「跳转页码」输入框（paginationBar 内置
 * 的 CardKit 2.0 input），未输入则回退 `payload.offset`（上一页/下一页按钮）。
 * 非法页码返回 `{ error }`，调用方应回错误 toast 且不刷新卡片。
 */
```

### L47 · `export async function handleLsSwitch(`

```text
/**
 * Handle ls.switch: switch cwd to target directory after path validation.
 */
```

### L98 · `export async function handleLsRefresh(`

```text
/**
 * Handle ls.refresh: reload current directory.
 */
```

### L118 · `async function refreshLsCard(`

```text
/**
 * ls 卡片动作的统一出口：命令返回 card 时原地刷新；只返回 text（目录读取
 * 失败等）时必须把文案发给用户，不能对 `card.card!` 传 undefined——那样
 * updateCardInPlace 失败后 sendResult({card:undefined}) 也直接返回 false，
 * 用户点了按钮没有任何反馈、真实错误被吞掉。
 */
```

### L137 · `export async function handleLsPage(`

```text
/**
 * Handle ls.page: paginate to a specific offset.
 */
```

### L174 · `export async function handleLsFilter(`

```text
/**
 * Handle ls.filter: 按搜索框提交的关键词重新渲染当前目录卡。
 *
 * offset 恒重置为 0（新筛选从第 1 页开始）。路径校验与 TOCTOU 兜底照
 * handleLsPage——校验失败只回错误 toast，绝不动卡片（否则用户看到一张空卡）。
 * ls.browse / ls.switch 的 value 里刻意不带 q，换目录即清除筛选。
 */
```

### L214 · `export async function handleLsBrowse(`

```text
/**
 * Handle ls.browse: browse directory without switching cwd.
 */
```

### L254 · `export async function cardLsFile(`

```text
/**
 * `ls.file` card button: send file to Feishu, rejecting if > 30MB.
 */
```

## src/router/actions/order-actions.ts

### L19 · `export function resolveOrderExecForQueue(`

```text
/**
 * Resolve an order's text at the enqueue boundary so order.exec can enter
 * the serial queue as an equivalent user message (Plan A) — the same path a
 * hand-typed message takes. message-handlers.ts calls this before bridge.enqueue and
 * uses the returned `orderText` as the queue messagePreview / edit
 * default_value, and `internalKey` as the queue dedup key.
 *
 * Why an internal key instead of the Feishu card messageId: one order card
 * can be clicked many times, so the card messageId is 1:N with enqueue
 * actions. Reusing it collides queuedTasks / queueCardMessages lookups.
 * Each call therefore mints a unique key (the Feishu messageId still flows
 * through ctx for replies/reactions — the two concerns are separate).
 *
 * `updateUsedAt` runs here, at resolve time, so the usage timestamp
 * survives even an immediate crash before the queued task ever runs
 * (preserves the H3 crash-safe property previously held by handleOrderExec,
 * which recorded it right before forwardToClaude).
 *
 * Returns null when the order no longer exists; message-handlers.ts surfaces the error.
 */
```

### L52 · `function rebuildListCard(`

```text
/**
 * 单源：重建 order/ws 列表卡（不投递，card 进 callback 响应体用）。
 * `q` 只服务 ws 卡的关键词筛选；order 卡无此功能，不透传。
 */
```

### L67 · `async function refreshListCard(`

```text
/**
 * 单源：「重建列表卡 → updateCardInPlace」原地刷新骨架（列表卡删除/
 * 翻页/移除/排序/筛选动作共用）。返回重建后的卡片；无卡时返回 undefined 且跳过更新。
 */
```

### L83 · `async function mutateOrderAndRefreshCard(`

```text
/**
 * 单源：order 三个 input handler（aliasInput/aliasRemove/textInput）
 * 的公共骨架——校验 orderId → reload+find → mutate → 成功后 toast + raw 卡。
 * mutate 返回 error 时仅回 error toast，不重渲染。
 * 注意：本 helper 只服务「toast + card 进响应体」语义（飞书需用响应体原地
 * 替换 pre-click 编辑卡）；updateCardInPlace 原地刷新走 refreshListCard。
 */
```

### L116 · `export async function handleOrderDelete(`

```text
/**
 * Handle order.delete: remove the order and update card in place.
 */
```

### L162 · `async function showOrderEditCard(`

```text
/**
 * order 编辑卡公共骨架：payload 校验 → 查指令 → 构造 input 编辑卡 → 原地更新。
 * handleOrderAliasEdit / handleOrderTextEdit 原先各持一份 ~90% 相同的 4 段结构。
 */
```

### L265 · `export async function handleOrderAliasInput(`

```text
/**
 * Handle order.aliasInput: 提交别名（绑/改/解绑），随后重渲染 /order 列表卡。
 * 留空 = 解绑；非空按命名规则 + 全局唯一校验，失败仅 toast 不重渲染。
 */
```

### L326 · `export async function handleOrderTextEdit(`

```text
/**
 * Handle order.textEdit: 展示指令文本编辑卡（input，回车/完成键提交）。
 * 预填当前 text（完整内容，不截断——input 组件有自有滚动条）；
 * 提交 `order.textInput` 处理（trim + 长度校验 + OrderStore.updateText）。
 * 完全镜像 handleOrderAliasEdit 的 4 段结构（reload → find → 构造 editCard →
 * updateCardInPlace）。
 */
```

### L353 · `export async function handleOrderTextInput(`

```text
/**
 * Handle order.textInput: 提交指令文本编辑。校验 orderId → OrderStore.updateText
 * （store 内部统一 trim + 空/超长校验）。成功 toast + 原地重渲染列表卡（同
 * handleOrderAliasInput 语义：toast-only 响应会让飞书停留在 pre-click 编辑卡，
 * 必须把 card 放进 callback 响应体）；失败仅 error toast。
 * 保留 usedAt / alias / createdAt（OrderStore.updateText 只动 text 字段）。
 */
```

### L393 · `export async function handleWsUse(`

```text
/**
 * Handle ws.use card action: switch to the cwd, then refresh the /ws
 * list card in place so "recent" sort order is immediately visible.
 *
 * Unlike the command-line `/ws use` (which returns text), the card action
 * uses toast + inplace refresh for a cleaner UX (matching ws.remove/ws.sort).
 * If auto-resume produces a card, it is sent as a separate reply.
 */
```

### L441 · `export async function handleWsRemove(`

```text
/**
 * Handle ws.remove: remove the cwd alias and refresh the /ws list card
 * in place (mirrors handleOrderDelete). Without this the stale alias would
 * remain visible on the card the user just clicked.
 */
```

### L490 · `export async function handleWsFilter(`

```text
/**
 * Handle ws.filter: 按搜索框提交的关键词重新渲染列表卡。
 * offset 恒重置为 0（新筛选从第 1 页开始）；提交空串 = 清除筛选。
 */
```

### L507 · `export async function handleWsSort(`

```text
/**
 * Handle ws.sort: toggle sort preference and refresh the /ws list card.
 * Sort preference is memory-only (not persisted); restart resets to 'recent'.
 */
```

## src/router/config-diff.ts

### L1 · `import type { AppConfig } from '../config/index.js';`

```text
/**
 * Config diff / nested-value helpers. Pure functions — no router state.
 */
```

## src/router/commands/ls.ts

### L21 · `export interface LsTrailEntry {`

```text
/**
 * `/ls` 浏览痕：记录「从哪个目录的哪一页进入子目录」。
 *
 * 「上级」/「返回」要回到离开父目录时所在的那页，但卡片动作是服务端零状态
 * 的，页码只能随卡片 callback value 传递。只记录 offset > 0 的目录——第 1 页
 * 是查不到时的默认值，写进每张卡片只会让 payload 无谓膨胀。
 */
```

### L143 · `function lsScanEntries(targetDir: string): { dirs: string[]; files: string[] } {`

```text
/**
 * readdirSync 分类，返回已排序的 dirs / 文件名。
 *
 * 分类只信 Dirent（isDirectory/isFile），仅对两者都为 false 的条目（符号链接、
 * d_type 未知的文件系统）statPath 兜底——主流文件系统零 stat。文件大小不在这里
 * 取：分页只展示 30 条，size 由 lsCard 在分页后只对当前页文件补 stat，万级
 * 目录不再每次交互付出全量 statSync。
 */
```

## src/router/commands/resume.ts

### L167 · `export function buildResumeSessionCard(`

```text
/**
 * Render the session-detail card without binding the session.
 *
 * `stop.session` needs to refresh the card it was clicked on after cancelling
 * the host turn; binding the session there would silently switch the user's
 * current session as a side effect of pressing stop.
 */
```

### L265 · `function prefetchResumeMeta(`

```text
/**
 * 行级预览字段缺失时才预取，且只预取前 5 条。
 *
 * 有 `readSessionSummary` 的 reader（codex / dsh）读摘要很便宜，按「末轮预览
 * 缺不缺」判断：DSH 0.2.2 起列表行只带标题，`turnOutline` 要单独取。没有该
 * 能力的 reader 保持原判据（有任何展示字段就跳过），否则会退化成整段历史读取。
 */
```

### L296 · `function needsPreviewPrefetch(session: AgentSession, cheapSummary: boolean): boo`

```text
/**
 * 这一行要不要预取末轮预览。
 *
 * 没有 `readSessionSummary` 的 reader 只能退化成读整段历史（贵），所以行上有
 * 任何展示字段就跳过，保持原判据；有便宜摘要能力时只看末轮预览缺不缺。
 */
```

## src/router/index.ts

### L44 · `/**`

```text
/** Max events to read for auto-resume and /resume cards.
 * Limits events at the read stage so enforceCardBudget rarely needs to truncate.
 * Chosen to be under the 28KB card budget for typical events (~2KB each). */
```

### L48 · `function sleepUnref(ms: number): Promise<void> {`

```text
/**
 * 可 unref 的 sleep：用于「等一件事做完，但不让进程为了等它而多活着」。
 * 与 `src/common/sleep.ts` 的差别只在 unref——退出路径上冲刷已落地时，
 * 普通 setTimeout 会把进程多钉住整个预算。
 */
```

### L60 · `const EXIT_DRAIN_BUDGET_MS = 1_000;`

```text
/**
 * /exit、/restart 等待入站装配与已提交队列工作的上限。长 run 不该把退出
 * 无限期拖住：预算内没做完的工作随进程终止，回复与卡片冲刷仍按各自预算先行。
 */
```

### L66 · `function findMergedCommandTail(message: string): string | null {`

```text
/**
 * 飞书会把极短间隔连发的多条消息合并成一条换行分隔的消息：用户侧看是两条消息，
 * 本端收到的却是 `/a\n/b`。命令执行是「一条消息一条」，首行之外的内容不会作为
 * 独立命令执行。命中时返回首行之外的原始内容（即被忽略的部分），未命中返回 null。
 * 绝对路径参数（如 `/cd /tmp`）与命令同处首行，不会误判。
 */
```

### L86 · `/**`

```text
/**
 * /order 列表页大小；指令超过此数量时显示分页导航栏。
 * 实测：每行 2 个元素（div + column_set，行间 hr），20 行 + 分页栏
 * = 61 个 body 元素，触发飞书 ErrCode 11310 "element exceeds the limit"
 * （21+ 条指令时第 1 页必炸）。改为 15 行：3*15 - 1 + 2 = 46 个元素，留足余量。
 * 别名并卡后每行变 3 个元素（文本 div + 操作 column_set + hr），
 * 从 15 降为 8：3*8 - 1 + 2 = 25 个元素，仍在余量内，同时保证手机窄屏
 * 每条指令的操作控件（执行/别名/删除）不被挤压。
 */
```

### L95 · `/** /resume 列表页内全量预取（readSessionContent）的行数上限；其余行用轻量 summary 兜底。 */`

```text
/**
 * /ws 列表页大小。从 15 降为 5：头部 2 + 5 行 × 3（div + column_set + hr）+
 * 底栏排序 1 + 分页栏 2 ≈ 20 个 body 元素，远低于单卡 60 元素上限（ErrCode 11310），
 * 留足余量。
 */
```

### L102 · `/**`

```text
/**
 * Reader summary 占位符（trim 后匹配）。各 reader 在"无 user 消息"时返回的
 * 兜底文案不同（claude/pi `(无摘要)`、codex `(no user message)`、kimi
 * `New Session`、空串），都不是真实输入，不得渲染成行标题。
 */
```

### L107 · `/**`

```text
/**
 * 列表卡单行预览：压平空白、去掉反引号，再按字符截断。
 *
 * 为什么去反引号：agent 的输出里 `code` 很常见，截断点落在一对反引号中间时
 * 后半张卡片的 markdown 会被当成代码块渲染（lark_md 不闭合就不回退）。
 */
```

### L114 · `export function isImmediateAction(cmd: string): boolean {`

```text
/**
 * Card-action commands that must run with enqueue({ immediate: true }).
 * These bypass the serial queue and execute immediately.
 *
 * ws.use   — /ws list card "使用 <name>"
 * ws.page  — /ws list card "上一页/下一页"
 * queue.immediate — queue card "立即执行" button (§9.6)
 * queue.cancel    — queue card "撤销" button
 * queue.diagnose  — queue card "诊断" button
 *
 * §9.19: Extended to cover all control-only actions that never spawn Claude:
 * new-session — clear sessionId only
 * stop        — interrupt current run
 * ls.file     — send file only
 * ws.page     — paginate /ws list only
 * ws.remove   — delete cwd alias only
 * resume.use  — set sessionId + agent for correct reader routing
 * help.*      — read-only help commands
 * order.delete — delete order only
 * order.exec is intercepted by message-handlers.ts at the enqueue boundary
 * (resolveOrderExecForQueue → router.handle), never reaching this dispatcher.
 */
```

### L145 · `interface ApprovalActionSpec {`

```text
/**
 * 审批卡片动作表驱动（cmd → 必填校验/bridge 调用/成功与失败 toast）。
 * 原先 7 段同构的「校验→try→bridge 调用→成功 toast→catch→失败 toast」收敛于此。
 */
```

### L346 · `export const SESSION_MUTATING_ACTION_CMDS: ReadonlySet<string> = new Set([`

```text
/**
 * 会话 / cwd / agent 变更类卡片动作（单源）。这些动作会改写 sessionStore 的
 * sessionId / cwd / defaultAgent，必须与入站装配器的 700ms 静默窗口定序：
 * 控制层（message-handlers.ts）在执行它们之前先 flush 该 user/chat 的装配窗口，保证窗口内
 * 先到的文本消息在本动作之前 commit（绑定动作前的旧状态）。否则窗口内消息会
 * 漂移到动作之后的新状态（输入「重新构建」后立即点「新会话」，
 * 消息落到新会话）。
 *
 * 文本命令（/new、/cd、/resume、/config）已由 message-handlers.ts 命令分支先 flush，
 * 不在此列——只有卡片动作绕过了该分支。
 */
```

### L365 · `export const COMPACT_ACTION_CMDS: ReadonlySet<string> = new Set(['compact', 'res`

```text
/**
 * 会产生压缩工作的卡片动作（单源）。这类条目占用 lane 时必须自报身份：
 * 排队卡写明「正在执行: 🗜 Compact」而不是「前面还有 0 条」，并且期间禁用
 * 「立即执行」——该按钮走 interruptCurrentRun，会连带中断正在跑的压缩
 * （Compact 占 lane 期间新消息的排队卡自相矛盾，且按钮
 * 一点就会杀掉压缩）。同时它们也不允许编辑（预览不是用户文本）。
 */
```

### L496 · `restartSpawner?: () => number;`

```text
/**
   * Spawns the detached replacement bridge process (same argv/config dir) and
   * returns its pid. Injected from index.ts; /restart is unavailable without it.
   */
```

### L501 · `flushInbound?: () => Promise<void>;`

```text
/**
   * 冲刷装配器窗口内未提交的入站 turn（/exit、/restart 干净退出前调用，
   * 避免静默期窗口内的内容丢失）。index.ts 注入。
   */
```

### L525 · `configRenderState = createConfigRenderState();`

```text
/**
   * /config 后台渲染队列状态（合并窗口 + 串行 tail）。回调链不等待它：
   * 被点击的卡由回调响应体原地替换，兄弟卡 PATCH 在这里串行合并。
   */
```

### L530 · `pendingConfigOpenRefresh: ConfigOpenRefreshSlot | undefined;`

```text
/**
   * `/c` 打开时目录预取超预算转后台的那条 Promise（链式保留）。
   * 卡片发送（拿到 messageId 并登记）之后才接上刷卡片：否则预取先落地时，
   * 新卡还没登记，后台渲染会漏掉它——DSH 新增 provider 后打开 `/c` 看不到新目录。
   *
   * 链式而不是覆盖：正常路径上槽位在卡片发出后立刻就被消费，但在发送抛异常等
   * 失败路径上槽位会跨命令留存，此时新的预取不得把旧的挤掉（挤掉只是少一次补刷，
   * 但「谁被丢掉」不可预测）。
   */
```

### L540 · `configCardIds = new Set<string>();`

```text
/**
   * 已见过的 /config 卡片 messageId（有界，最近的在最后）。
   *
   * 草稿（pendingConfig）是全局一份：/config 文本命令重开卡片时沿用同一份草稿
   * （这是既有语义，不改）。但**视图**是每张卡一份 —— 只刷新被点击的那张，其余
   * 卡片就停在旧视图上：用户在旧卡上看到的和点保存实际提交的是两套内容。
   * 这里记住所有交互过的 config 卡，任何一次编辑/保存
   * 后把草稿刷到每张卡，保证「看到的就是会保存的」。
   */
```

### L550 · `queueTaskKeyCounter = 0;`

```text
/**
   * 排队条目身份 key 的唯一铸造计数器（order.exec 与卡片动作共用）。
   *
   * 一张飞书卡片可以被点击 N 次，卡片 messageId 与入队动作是 1:N；而排队
   * 条目的身份必须与「一次入队动作」1:1（queuedTasks 的定位、queueCardMessages
   * 的卡片更新、begin 路径的取消判据全部按这个 key 做 lookup）。复用卡片 id
   * 会让同 key 的多条任务互相顶替：位置显示与撤销都命中最早那条兄弟，卡片更新
   * 互相覆盖（连点 Compact 三次 → 三张排队卡都显示「第 1 位」，撤销/执行态
   * 落到错误条目）。
   *
   * Date.now() 不够（两次同步调用可落在同一毫秒）；计数器与时间无关，恒唯一。
   */
```

### L563 · `wsSortPreference = new Map<string, 'recent' | 'alpha'>();`

```text
/**
   * Per-user sort preference for /ws list (memory-only, not persisted).
   * Default 'recent' (most recently used first), can toggle to 'alpha'.
   */
```

### L568 · `/** Session reader 注册中心（public：测试注入/读取，替代 as unknown as）。 */`

```text
/**
   * Session reader registry for multi-agent path. Resolves the right
   * reader by `config.defaultAgent` (and per-agent override params).
   * NOTE: `/config` card's `defaultAgent` selector does NOT use this —
   * it uses `listRegisteredAgents()` from `router/config/index.ts` (the
   * config-builder registry), which mirrors the agents with a config card.
   */
```

### L577 · `configActionQueue: Promise<void> = Promise.resolve();`

```text
/**
   * 串行化 config.* 卡片回调。
   * CardKit 2.0 input/button 回调经 `enqueueImmediate` 分发，**不进串行队列**，
   * 多次快速点击下拉/文本框会并发读写 `pendingConfig` 并同时调
   * `updateCardInPlace` → Feishu API 乱序到达，控件卡死在某个状态。
   * 此 Promise chain 把所有 config.* 动作串成一个执行链，保证后到的动作
   * 等前一个动作的卡片 patch 完成后再读 `pendingConfig`。
   */
```

### L641 · `get sessionReader(): AgentSessionReader {`

```text
/**
   * Resolve the active session reader for the current defaultAgent.
   * The reader is fetched from the registry each time to reflect config changes.
   */
```

### L649 · `setInboundFlusher(flush: () => Promise<void>): void {`

```text
/**
   * 注入入站装配器的冲刷回调（/exit、/restart 干净退出前调用，
   * 避免静默期窗口内未提交的 turn 丢失）。index.ts 在构造后接线。
   */
```

### L662 · `async handle(`

```text
/**
   * Route a message: if it starts with /, handle as command; if it starts with !, execute as bash; otherwise forward to Claude.
   *
   * 命令识别前置条件（`inbound-unified-input-design.md` §5.6）：
   * 裸前缀判定会被结构占位符命中 —— SDK 把富文本里的图片渲染成 `![image](img_v3_…)`，
   * 首字符恰好是 `!`，整段用户消息被当 shell 命令执行（`executeBash "[image](img_v3_…"`）。
   * 因此命令前缀只在「调用方声明纯文本 + 剥离占位符后非空且无占位符 + 首字符是 / 或 !」
   * 三条同时成立时生效，其余一律按文本转发。
   */
```

### L756 · `expandAliasMessage(message: string): string {`

```text
/**
   * 一次别名展开：bridge 收到用户消息后、命令分发前调用。
   * 仅 `$name` 开头的消息可能被展开；未知别名 / 非 `$` 消息原样返回。
   * 别名来自 order 的 `alias` 字段（1 条指令 = 1 个别名），展开文本即指令文本。
   */
```

### L769 · `async handleCardAction(`

```text
/**
   * Handle a CardKit card button click (§6.2).
   * Validates payload and dispatches to the corresponding command.
   */
```

### L794 · `async handleHelpAction(value: CardActionPayload, ctx: CommandContext): Promise<v`

```text
/**
   * Help card buttons: help.<cmd> → execute /<cmd>.
   * /exit、/restart 等命令通过 pendingExit 表达"回复送达后退出"。
   * handle() 在 sendResult 后消费它；help.* 按钮点击走 handleCardAction，
   * 必须同样消费，否则点击 /restart 按钮 spawn 成功后旧进程不退出，
   * 新进程撞单例锁退出 → 重启两头落空（2026-08-01 红绿 anchor 锁定）。
   */
```

### L839 · `/** 答案类操作的统一失败反馈：重复投递（同一 nonce 第二次点击）是已生效的`

```text
/**
   * Handle approval-related card actions.
   * Routes to the appropriate bridge method based on value.cmd.
   * Returns a toast response for immediate user feedback.
   */
```

### L878 · `trackConfigOpenRefresh(prefetch: Promise<unknown>, before: string): void {`

```text
/**
   * 登记一次 `/c` 的后台目录预取：预取落地且卡片已发出后再补刷一次。
   * 多次登记链在一起，不会互相覆盖。
   */
```

# 行内注释归档（第二轮）

> 由 `scripts/code-halving/relocate-comments.ts` 生成，勿手工编辑。
> 源码只保留首行摘要与关键不变量；长说明原文按文件与原始行号归档在这里。

## src/clone.ts

### L13 · `type CloneState = 'idle' | 'awaiting_scan' | 'finalizing';`

```text
/**
 * 复制分身（/clone）状态机。
 *
 * 在当前 lark-remote 进程内引导用户扫码创建一个新飞书应用，并生成一份"分身"
 * 配置目录：除 feishu.appId/appSecret 来自新应用外，其余配置原样复制；
 * 创建完成后用新应用拿到的用户 openId 直接写好绑定（owner 无需再输入
 * 任意内容认领），并 detached 拉起指向新配置目录的新实例——启动后新
 * 实例自己会向新应用发送启动通知，即完成"在新应用主动触达用户"。
 *
 * 状态机（仅在原始应用内运行）：
 * - idle：未进入流程。`/clone [name]` 进入 awaiting_scan。
 * - awaiting_scan：二维码已发出，SDK 后台轮询等扫码。此阶段用户的一切
 *   消息不转发 coding agent：「重发」重新生成二维码，/Q 取消，其余输入
 *   回引导文案。
 * - finalizing：扫码成功，正在写配置/绑定/拉起，短暂过渡态，输入被婉拒。
 *
 * 注册生命周期用「代际判定」管理：runRegistration 捕获本轮 AbortController，
 * then 分支先比对 this.abortController —— /Q 取消或「重发」都会替换/清空
 * controller，过期代际的 resolve/reject 一律静默，防止旧凭证覆盖新一轮。
 *
 * 安全边界：流程由已绑定 owner 在私聊里发起（router 入口已过 OwnerBinder
 * 闸门），新配置目录写入本机，不涉及对外暴露。
 */
```

### L413 · `private async finalize(result: RegisterAppResult, ctx: CloneContext): Promise<vo`

```text
/**
   * 扫码成功后的自动绑定落地：
   * 1. 复制当前 config.yaml，仅替换 feishu.appId/appSecret；
   * 2. 同步 cwd / 常用指令 / 会话状态（session 按 openId 重绑）；
   * 3. 用 registerApp 返回的新应用 openId 写 startup-contact.json（免认领绑定）；
   * 4. detached 拉起指向新目录的新实例（启动后自动向新应用发启动通知）；
   * 5. 在原应用回执「绑定完成 + 配置目录」，退出流程。
   */
```

## src/card/text-truncate.ts

### L105 · `export function truncateMarkdownTables(`

```text
/**
 * Truncate markdown tables in a string to at most `maxTables`, keeping the **newest** (last) tables and
 * removing the olde… — 飞书 11310 数的是**整卡**，表分散在多个字段时必须走 `card-budget.ts`
 * 的整卡预算，不能逐字段调用本函数。
 */
```

## src/card/approval-render.ts

### L262 · `function renderPlanApproval(approval: ApprovalView, expired?: boolean, runId?: s`

```text
/**
 * ExitPlanMode 计划审批区：
 * - 计划全文（input.plan 或计划文件读取）折叠展示，反引号中和 + 表格限数 +
 *   字节预算截断；
 * - 计划文件路径（有则展示，含模型写错目录的退化场景）；
 * - 修改意见输入框（approval.planFeedback → coordinator 回流回显），供
 *   「拒绝并附意见」/「批准并采纳修改」复用；
 * - 决策按钮由 renderDecisionButtons 按 availableDecisions 渲染。
 */
```

### L548 · `function renderQuestionApproval(`

```text
/**
 * 渲染 Claude AskUserQuestion 选项卡（审批区复用）。
 *
 * - 单选问题：点击选项即选中（协调器在全部问题答完后自动提交）。
 * - 多选问题：点击切换勾选，勾选后出现「提交答案」按钮。
 * - 已选状态经 approval_view_updated 回流（view.questions[].selected）。
 */
```

## src/card/run-renderer.ts

### L933 · `function renderContentGroups(`

```text
/**
 * 正常路径内容循环，时间线卡（buildChronologicalContent）与答案优先卡的进度后缀（buildFinalAnswerPriorityCard）
 * 共用：notices 作为普通消息按到达时间插入内容流（有内容时不再沉到 s… — prepared
 * 的键是组对象引用：传入的组数组必须保持元素引用（slice 可以，重建数组会让 prepared.get 永远
 * miss，退化为二次截断）。
 */
```

### L1176 · `function buildBackgroundJobsSection(state: RunState): object[] {`

```text
/**
 * 后台任务小节：命令独占一行，停止按钮单独一行。
 *
 * 布局约束（手机端）：
 * - 命令 + 按钮不再并排（grow + auto）：窄屏下 auto 列会被挤成「🟥…」，
 *   命令也被截断。按钮现在独占一个单列 column_set，宽度由按钮自身决定。
 * - 命令不 truncate：短命令/单行直接内联；中等长度的多行命令用代码块
 *   整段展示；只有超长命令（> 180 显示宽度或 > 6 行）才进折叠面板。
 *   面板折叠只影响视觉，JSON 里始终带全文。
 * - 含反引号的命令不走行内代码（无法安全包含反引号），改走代码块；
 *   围栏长度按内容自动加长，命令原文不改写。
 *
 * 按钮 payload 只带 runId/jobId：sessionId 与 cwd 由 bridge 的快照解析，卡片
 * 上少放一个可变字段就少一处不一致。
 */
```

## src/card/card-helpers.ts

### L83 · `export function parseJumpOffset(inputValue: unknown, pageSize: number): number |`

```text
/**
 * 解析分页卡「跳转页码」输入框的提交值。
 *
 * 三态返回：
 * - `undefined` — 未输入（空串/非字符串），调用方应回退到 `offset`（上一页/下一页）
 * - `null`      — 输入非法（非正整数），调用方应回错误 toast 且不刷新卡片
 * - `number`    — 页码换算出的 offset（页码从 1 开始）
 */
```

## src/card/run-state.ts

### L728 · `function reduceResultEvent(state: RunState, event: ResultEvent): RunState {`

```text
/** Handle result event - transition to finalizing (non-terminal).
 *
 *  进程退出是唯一终态触发源。result 事件只暂存 resultSubtype +
 *  errorMsg（终态判定必需），不暂存 usage（由 bridge 局部变量捕获）。
 *  合并语义：多个 result 事件（agent 自身 + SpawningRunner.buildResultEvent 合成）
 *  - resultSubtype: error 优先（任一为 error 即 error）
 *  - errorMsg: 首个非 undefined 胜出（agent 的更具体）
 */
```

### L871 · `/** 单个已跟踪 job 与 roster 行的对账（原 tracked.map 回调）。 */`

```text
/**
 * 收尾后把宿主推来的整份任务名单同步进终态卡状态。
 *
 * 与 reducer 的分工：reducer 处理的是"收尾那一刻的名单"，只在 run 还在消费
 * 事件时有效；终态之后 `reduceRunState` 直接早退（终态幂等），名单只能由
 * 这里更新。
 *
 * 三条规则：
 * - 名单里消失 = 宿主已结算（`job/list` 是整份替换，摘掉即结束）→ `ended`；
 * - 名单里还在、宿主却给了终态词 → `ended`（有些宿主会把已结束的行留在名单里）；
 * - `ended` 是终态，不回退成 running —— 同一个 job id 不会重新开始跑。
 *
 * 无变化时返回**同一个 state 引用**：bridge 靠它跳过无谓的卡片 patch。
 */
```

### L1086 · `function mergeToolUse(existing: ToolEntry, incoming: ToolEntry): ToolEntry {`

```text
/**
 * Merge a same-id tool_use patch into the existing tool block. Only fields the
 * patch can legitimately enrich are overwritten:
 *   - `input`/`parsedInput` — replaced only when the patch carries a non-empty
 *     object (an empty `{}` patch must not erase a command already rendered);
 *   - `summary` — replaced only when the patch supplies one;
 *   - `name` — kept from first sight (a completed opencode update has no kind,
 *     so its patch cannot know the mapped name).
 * Everything else (`status`, `output`, `completedAt`, `toolHint`) is preserved,
 * so an out-of-order patch after the tool_result cannot reset status to running.
 */
```

## src/card/bash-renderer.ts

### L119 · `export function renderBashCard(state: BashState, _options: BashRenderOptions = {`

```text
/**
 * Render a bash command output card (CardKit 2.0).
 *
 * 自带 stringify 级预算保护（与 renderRunCard 对称）：
 * - 正常路径：output/stderr 各 ≤ OUTPUT_MAX_BYTES，组装后检查总卡字节
 * - 超限 → degraded：output/stderr 各截到 DEGRADED_OUTPUT_BYTES 重新组装
 * - 仍超限 → extreme：省略 output/stderr，保留 command + exitCode + 提示
 * 所有返回路径保证 ≤ CARD_BUDGET_BYTES 且保留 command 与 exitCode（终态）。
 */
```

## src/card/usage-format.ts

### L13 · `export function formatTokenK(n: number): string {`

```text
/**
 * Format number to human-readable unit string.
 * - >= 999_500: M with at most one decimal (e.g., 999_600 → 1M, 1200000 → 1.2M,
 *   25000000 → 25M)
 * - >= 1K: rounded to nearest integer K (e.g., 1500 → 2K, 120000 → 120K)
 * - < 1K: as-is (e.g., 500 → "500")
 *
 * 千位边界取 M 档：999_500 起按 K 四舍五入会得到 "1000K"，直接按 M 档展示。
 * 此前 run-renderer 另有一份 formatTokens 只在这边带此边界护栏，两处已收敛
 * 到本函数（run-renderer 的状态行 `📊 N` 也走这里）。
 */
```

### L48 · `sessionCard?: boolean;`

```text
/**
   * 会话历史卡模式：用量是"历史快照"而非一次 run 的完成报告。
   * - 不输出 `✅ 已完成` 首行（会话卡没有"本轮完成"这一事实）；
   * - 末轮四项流量全 0 但存在历史累计/上下文时，标注"末轮未产生模型调用"，
   *   避免把真实零消耗误读成数据没读出来。
   * run 卡不传此项，行为不变。
   */
```

## src/logger/index.ts

### L65 · `export class Logger {`

```text
/**
 * File-based logger with daily rotation.
 *
 * - Each day gets its own subdirectory: `<dir>/YYYY-MM-DD/`.
 * - Log files are named `<prefix>-<pid>.log` inside the daily subdirectory.
 * - When the calendar date changes (across midnight), a new directory and file
 *   are created automatically, so each file never spans two days.
 * - Nothing is written to stdout/stderr; all output goes to the file.
 * - Writes are synchronous (fs.appendFileSync) — log volume is low and this
 *   guarantees ordering without leaving dangling file handles on exit.
 */
```

## src/update/install.ts

### L29 · `function execViaSpawnProcess(`

```text
/**
 * execFile 回调风格适配 cross-spawn（platform/spawn.ts）。
 *
 * npm/pnpm 在 Windows 是 .cmd 垫片，execFile 不经 shell 无法执行——Node 自
 * CVE-2024-27980 收紧后对无 shell 启动 .cmd 直接抛错，win32 上 /update 会
 * 永远失败。执行统一走 spawnProcess（cross-spawn 处理 PATHEXT + .cmd 经
 * cmd.exe 受控执行），错误/退出码语义对齐 execFile：
 * - 非 0 退出 → err.message 为 execFile 同款 "Command failed: ..." 形态
 *   （含 stderr 首段，EACCES 提示逻辑依赖它）；
 * - 'error' 事件（ENOENT 等）→ 原样回调。
 */
```

### L103 · `export function detectPackageManager(scriptPath?: string): PackageManager | null`

```text
/**
 * Detect which package manager to use for global install.
 *
 * Priority:
 * 1. Environment variable override (LARK_REMOTE_MANAGED_BY)
 * 2. Install location of the running script (upgrades must target the same
 *    copy that is actually running — a different PM would install a second
 *    copy and leave the running one stale)
 * 3. `which` availability: npm → bun → pnpm
 */
```

## src/config/bot-info.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * 飞书应用名解析（配置目录选择器用）。
 *
 * config.yaml 只存 appId/appSecret，应用名必须问飞书：
 *   GET /open-apis/bot/v3/info（Bearer tenant_access_token）→ bot.app_name。
 * 结果按目录缓存在 `bot-info.json`，选择器优先读缓存，缺失/过期才联网。
 *
 * 纪律：
 * - 这里只读 config.yaml，**不调用 loadConfig**（后者失败会 process.exit）。
 * - 缓存文件只写 appId/appName/fetchedAt，绝不落 appSecret。
 * - 全程 best-effort：任何失败都返回 undefined，选择器回退显示 appId 尾号。
 */
```

## src/config/wizard.ts

### L109 · `export async function ensureConfig(configPath: string): Promise<void> {`

```text
/**
 * Ensure a usable config exists before `loadConfig` is called.
 *
 * - If credentials are already present, do nothing.
 * - In an interactive terminal with missing credentials, run the QR-code
 *   registration wizard and write the resulting credentials back to the
 *   config file so startup can proceed.
 * - In a non-interactive context, do nothing here; `loadConfig` will then
 *   generate its template and exit with instructions (preserving the
 *   original behavior for tests and headless setups).
 */
```

## src/config/codebuddy-config.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * CodeBuddy config loader
 *
 * 模型清单有两个来源，权威性不同：
 * - 账号可用清单（`codebuddy-model-state.ts`，学自上游 400 的
 *   `Currently supported models for your account:`）——只有它代表这个账号
 *   真正能跑的模型；
 * - ACP 目录（`codebuddy-catalog.ts` 一次性探针）——CLI 内置静态清单，
 *   不按权益过滤、不区分区域，只用来提供展示名与积分费率。
 *
 * 还没学到账号清单时才用目录清单兜底渲染（否则下拉会空）；两者都没有就
 * 回退 `~/.codebuddy/settings.json` 的当前模型，卡片渲染成文本输入。
 */
```

## src/config/kimi-config.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * Kimi config loader Dynamically reads available models from `kimi provider list --json`, provides dynamic
 * dropdown optio… — 同步读走统一 SWR 快照（`SyncCatalog`）：TTL 过期返回旧清单 +
 * 后台异步刷新，不再在卡片构建路径上同步 spawn（上限 10s，会卡住整个事件循环）。
 */
```

## src/binder.ts

### L7 · `export class OwnerBinder {`

```text
/**
 * Owner 绑定器：首次私聊发送任意消息完成"认领"，此后仅该 userId 可用。
 *
 * 设计依据：lark-remote 进程持有用户本机完整权限，唯一合法主体是 owner 本人。
 * 飞书自建应用的私聊入口本身就是 owner 掌控的（应用只有 owner 能看到/使用，
 * 分享出去属于 owner 的主动行为），因此首次消息即绑定，不再要求输入 PIN。
 * 本类复用已有 startup-contact.json，不新增配置字段。
 *
 * 状态机：
 * - 未绑定：第一条私聊消息（任意内容）即完成绑定 -> 写入 startup-contact.json。
 * - 已绑定：仅 userId === bound.userId 的消息放行；其余静默丢弃（计数 + debug）。
 *
 * cardAction 同样校验 operator.openId（飞书 SDK 字段，值即 userId）=== bound.userId；
 * 未绑定也视为非 owner。
 */
```

### L47 · `authorize(userId: string, chatId: string): BindDecision {`

```text
/**
   * 对入站私聊消息做绑定/授权判定，含副作用：
   * - `owner`：放行，调用方继续正常处理
   * - `rejected`：已绑定但非 owner，静默丢弃（计数 + debug）
   * - `bind_success`：未绑定收到首条消息，写入绑定（任意消息均可）
   */
```

## src/bridge/queue-manager.ts

### L693 · `async updateQueueCardToExecuting(`

```text
/**
   * Update queue card to "started executing" status when task begins. — When `started` is false
   * (queue.immediate mark path), a membership guard re-checks the task right before the card update: if the
   * task was removed/cancelled while the send was in fl…
   */
```

### L896 · `private decrementExecutingCount(cwd: string, slotId: number): void {`

```text
/**
   * Decrement `pendingOrExecutingCount` for a cwd, honoring per-slot
   * interrupt bookkeeping.
   *
   * Called from the queue chain's `.then()`/`.catch()` settle with the slot
   * id minted at enqueue time. Three cases:
   *
   * 1. The slot is the workspace's current executing slot → its execution
   *    period ends (`executingInfo` record removed).
   * 2. The slot is in `interruptedSlots` (its task was interrupted by
   *    `resetExecutingCount`) → skip the decrement: the reset already zeroed
   *    the count, so a stale decrement could wrongly zero it again while a
   *    newer task (enqueued after the reset) is still running.
   * 3. Otherwise → normal decrement.
   */
```

## src/bridge/inbound-media.ts

### L15 · `/** 文件名最长字节数（macOS/APFS 单组件上限 255 字节，留余量用 240）。 */`

```text
/**
 * 入站媒体落盘。
 *
 * 核心设计：
 * - 存储「到达即存」：每个 media 立即原子写入
 *   `<cwd>/.lark-remote-temp/<YYYYMMDDHHmm>/`，不等待合批窗口；
 * - 只负责「落盘 + 报告结果」：把落盘路径与失败原因交回装配器
 *   （`InboundTurnAssembler`），由装配器决定注入 prompt 还是发回执。
 *   时间语义统一由装配器的静默期窗口负责（取代旧的
 *   500ms 合批提示窗口 ——「现有合批窗口由 700ms 装配窗口取代」）。
 */
```

### L231 · `function buildFileName(item: InboundMediaItem, index: number, receivedAt: Date):`

```text
/**
 * 生成落盘文件名：
 * - image：`image_<HHmmss>_<n>.<ext>`（ext 按 MIME/魔数）；
 * - 其它有原名的资源（file/video/audio/sticker）：保留原名（已 sanitize）；
 * - 无原名的资源：`<kind>_<HHmmss>_<n>.<ext>`，ext 按 MIME/魔数
 *   （旧实现落成无扩展名的 `file_HHmmss_n`，mp4/opus/gif 都不可识别）。
 */
```

## src/bridge/bash-run.ts

### L21 · `interface BashRunLifecycleDeps {`

```text
/**
 * `!` bash 命令执行：建卡、事件流消费、终态装配
 * 与 runId 登记表。
 *
 * 红线（§9.6 / §9.18）：
 * - bash **绝不 re-chain 到 QueueManager**——enqueue 队列 promise 未 settle 时
 *   re-chain 会自等待死锁（外层 promise 等内层、内层排在外层后面）。
 * - bash 用独立 runId 空间、独立登记表，不进 activeRuns，/stop 不会误杀。
 * - 中断卡的 `cardSession.finish('interrupted')` 不传 exitCode（保持 null），
 *   bash-renderer 的「已手动终止」文案依赖它。
 *
 * 依赖显式注入（与 ApprovalActions / CompactLifecycle / JobWatchLifecycle
 * 同一模式）。
 */
```

## src/bridge/job-watch.ts

### L15 · `interface JobWatchLifecycleDeps {`

```text
/**
 * 终态卡后台任务订阅与停止。
 *
 * run 的卡片在 `result` 那一帧就关闭了，但后台任务（DSH/kimi 的宿主后台作业）
 * 的生命周期跨 run：job.kill 停止、名单订阅、PATCH 串行链全部收在这里，与
 * 卡片快照（bridge 侧 runCardSnapshots）按 runId 对齐。
 *
 * 依赖显式注入（与 ApprovalActions / CompactLifecycle 同一模式）。两张核心
 * 状态表都归本类所有：
 * - `jobWatches`：runId → 中止句柄。与卡片快照同生命周期——快照被淘汰、任务
 *   全结束、patch 失败时退订。上限天然受 RUN_CARD_SNAPSHOT_MAX 约束（一张卡
 *   最多一条流）。
 * - `jobCardPatches`：同一张卡的 patch 串行链（runId → 链尾）。「停止按钮」和
 *   「订阅帧」都会改同一张终态卡：不串行化时两条 PATCH 并发，后发先至的那条
 *   会把卡片写回旧内容（任务又变回「运行中」）。
 */
```

## src/bridge/compact.ts

### L70 · `interface CompactLifecycleDeps {`

```text
/**
 * Compact 生命周期：可压缩 run 记账、终态卡 /
 * resume 卡两条 Compact 入口、kimi 在途检测与压缩流式卡。
 *
 * 依赖全部显式注入（与 ApprovalActions / InboundMediaHandler 同一模式）：
 * - `activeRuns` 是与普通 run **共用的同一张 cwd 槽位表**——压缩注册前先确认
 *   槽位空闲，否则会覆盖在跑 run 的记录、`/stop` 停错对象；压缩自己不设
 *   per-call 超时（DSH 的 runCompact RPC 关闭 unary 预算），卡住时由
 *   `/stop` + §9.12 空闲看门狗兜底。
 * - 记账上限 per-cwd `MAX_COMPACTABLE_RUNS_PER_CWD`，超出按插入序淘汰最旧。
 */
```

### L498 · `async handleResumeCompact(`

```text
/**
   * Handle resume.compact card action — compact a session directly from a resume card (auto-resume / `/resume
   * <id>`), witho… — Validation: the session must exist in the current cwd (same rule as cmdResume /
   * resume.use) and the runner must implement runCompact.
   */
```

## src/bridge/approval-coordinator.ts

### L1 · `import type {`

```text
/**
 * ApprovalCoordinator: tracks and manages approval requests for a single run.
 *
 * Handles the lifecycle of command/file/permissions approval requests:
 * - onRequested: add to tracking, arm timeout timer
 * - onResolved: update state, clear timer
 * - submit: validate → atomic state transition → async respond
 * - togglePerm: flip permission item selection
 * - onTurnEnded: mark all as expired
 */
```

### L242 · `async toggleAnswer(`

```text
/**
   * Claude AskUserQuestion 选项点击。
   *
   * - 单选：点击即选中该选项；全部问题答完时自动通过 responder 提交答案。
   * - 多选：切换 selected 并推 approval_view_updated 重渲染，等待
   *   submitAnswers() 显式提交。
   */
```

## src/bridge/index.ts

### L297 · `export class Bridge {`

```text
/**
 * Bridge owns the per-workspace serial processing queue (§9.6) and the single-card streaming forwarding loop
 * (§9.12 watch… — Serial processing is enforced per cwd by `enqueue`: each cwd has its own Promise chain, so
 * at most one agent process runs per cwd at a time, while different workspaces run in para…
 */
```

### L747 · `hasTaskBegan(messageId: string): boolean {`

```text
/**
   * Whether a task with the given messageId has begun executing and has not settled yet. — Lets
   * handleQueueImmediate's final feedback distinguish a target that was cancelled from one that began while
   * the interrupt was in flight (the latter is already running, so the toa…
   */
```

### L1147 · `async updateCardInPlace(card: object, ctx: CommandContext): Promise<boolean> {`

```text
/**
   * Update an existing card in place (原地更新) instead of sending a new one.
   *
   * Used by /config cardAction handlers (config.set/input/save) so the
   * user sees the card refresh on the same message bubble rather than getting
   * a new card per click — same-message-bubble update pattern.
   *
   * Falls back to `sendResult` (which sends a new card as reply) when:
   *   - `messageId` is missing (caller didn't pass ctx.messageId)
   *   - `connector.updateCard` throws (card was deleted, network error, etc.)
   *
   * Returns true if the in-place update succeeded, false if it fell back.
   */
```

## src/bridge/approval-actions.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * 审批卡动作分发（Bridge 的终态卡动作侧）。
 *
 * 每个方法只做一件事：按 runId 找到那次 run 的 `ApprovalCoordinator`，把卡片
 * payload 翻成一次 coordinator 调用。原先这 7 个 handler 连同「找不到
 * coordinator 怎么回答」的公共前缀平铺在 Bridge 里，占了 160 行却不碰任何
 * Bridge 状态——只碰 `approvalCoordinators` 这一张表。
 *
 * 语义红线（保留原位，别在调用方重新实现）：
 * - run 已结束（coordinator 已释放）时点审批按钮必须给用户明确反馈，不能静默；
 *   router 把这个异常转成 error toast。
 * - `nonce` 原样透传给 coordinator：飞书会重投递同一个按钮回调，去重靠它
 *   （见 approval-coordinator.ts 的状态机注释）。
 */
```

## src/runner/claude/session.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * ClaudeSession: 长驻交互式 Claude Code 会话（stream-json 双向通道）。
 *
 * 协议（本机 claude 2.1.233 真实 spike 验证）：
 * - spawn 参数：
 *     --output-format stream-json --input-format stream-json
 *     --permission-prompt-tool stdio --replay-user-messages [--verbose]
 *     [--permission-mode <mode>] [--resume <sessionId>]
 * - 用户消息（stdin）：
 *     {"type":"user","message":{"role":"user","content":"..."}}
 * - 压缩（stdin）：content 为 "/compact" 时 CLI 本地拦截为 slash 命令（不会
 *   作为模型提示词），压缩 turn 以普通 result 收尾（真实 claude 2.1.233 实测）。
 * - 权限请求（stdout）：
 *     {"type":"control_request","request_id":"...","request":{
 *       "subtype":"can_use_tool","tool_name":"Bash","input":{...}}}
 * - 审批响应（stdin）：
 *     {"type":"control_response","response":{"subtype":"success",
 *       "request_id":"...","response":{"behavior":"allow","updatedInput":{...}}}}
 *   deny 时 response={"behavior":"deny","message":"..."}
 * - AskUserQuestion 走同一通道（tool_name="AskUserQuestion"），选项在
 *   input.questions[]；答案回填 input.answers 后 allow。
 * - result 事件 subtype 为 compact/compaction 是 turn 中途压缩，不是 turn 结束；
 *   其余 subtype（success/error/...）才是 turn 终态。
 *
 * 生命周期：一个 cwd 一个长驻进程（lifetime='workspace'）。每次
 * run(message) = 写一条 user 消息 + 消费 stdout 事件直到本 turn 的 result；
 * 进程在 turn 之间保持存活（stdin 不关闭），/stop / /new / /cd / 看门狗超时
 * 时经 Terminator 组杀，下条消息按 SessionStore 的 sessionId --resume。
 */
```

### L757 · `private async resolvePlanContent(`

```text
/**
   * ExitPlanMode 计划解析，优先级：
   * 1. control_request input.plan（CLI normalizeToolInput 从磁盘注入，非稳定）；
   * 2. input.planFilePath 指向的文件；
   * 3. 会话内 Write/Edit 跟踪到的计划文件。
   * 全部落空时返回空对象，渲染层展示「未获取到计划文件内容」兜底。
   */
```

## src/runner/claude/runner.ts

### L18 · `export class ClaudeRunner implements AgentRunner {`

```text
/**
 * Claude Agent Runner（长驻交互模式）。
 *
 * 权限模式（permissionMode）在 spawn 时经 --permission-mode 生效：
 * - 默认 auto：低风险操作自动放行，高风险操作的 control_request 上抛 →
 *   bridge ApprovalCoordinator → run 卡审批区；
 * - bypassPermissions：claude 内部全部放行，无 control_request（无审批卡）。
 */
```

## src/runner/probe.ts

### L1 · `import { resolveExecutable } from '../platform/command.js';`

```text
/**
 * Agent availability probe — detect whether each CLI binary is installed
 * via a pure-Node PATH lookup (platform seam `resolveExecutable`).
 *
 * Why a PATH lookup over `<binary> --help`:
 * - `--help` starts a full Node.js process per agent (2–8 s on
 *   resource-constrained devices like Raspberry Pi). Under startup load
 *   (auto-resume spawns, CPU contention) probes time out and installed
 *   agents are falsely reported as unavailable.
 * - A PATH lookup is lightweight (<10 ms), immune to CPU contention.
 * - "Installed but broken" cases surface at run time via SpawningRunner's
 *   ENOENT/error handling (src/runner/common/spawning-runner.ts), which
 *   shows a friendly error card instead of a startup-time mislabel.
 *
 * Why the platform seam over spawning `which`:
 * - `which` is not POSIX-guaranteed and does not exist on Windows; the seam
 *   does PATH + X_OK on posix (same semantics) and PATH × PATHEXT on win32,
 *   with no child process at all.
 */
```

## src/runner/codex/app-server/runner.ts

### L505 · `private belongsToActiveThread(method: string, params: unknown): boolean {`

```text
/**
   * 线程归属闸门：通知是否属于本轮 turn 的线程。
   *
   * - 无 threadId 的通知（如部分 warning）没有线程维度可用，放行；
   * - `serverRequest/resolved` 保持线程无关：审批按 requestId 关联（桥侧
   *   ApprovalCoordinator 跟踪），子 agent 的审批同样必须能结算，否则卡片
   *   上的审批条目会一直挂在 pending。
   */
```

## src/runner/dsh/daemon.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * Global DSH Web Host lifecycle. — DSH's `/api` and `/api/remote.mux` require a signed browser cookie;
 * lark-remote mints a v1 cookie from the durable `client-connection/browser-session` secret in
 * `$DSH_HOME/.creden…
 */
```

## src/runner/dsh/client.ts

### L1 · `import { randomUUID } from 'node:crypto';`

```text
/**
 * DshClient — HTTP/WebSocket client for the DSH Web Host.
 *
 * DSH 0.2.x guardrails:
 *  1. `/api/*` and `/api/remote.mux` require a signed `dsh-auth-*` cookie.
 *     We mint the v1 cookie from DSH's durable browser-session secret; the
 *     launch token remains a fallback via `GET /?token=<launch token>`.
 *  2. Unary calls are POST `/api/<namespace>/<method>` envelopes whose
 *     `payload` is `{args:<request>}`.
 *  3. Live session data is a logical stream over `/api/remote.mux`:
 *     `{type:'open',streamId,endpoint:'session/follow',payload}` →
 *     `{type:'item',streamId,value}` / `{type:'end',streamId}`.
 *     The Gateway-owned `$events` stream carries answerable waterfalls:
 *     `approval/request` (tool permissions) and `user-questions/request`
 *     (`ask_user_question`); answers go back through `$events/result`.
 *
 * The client is stateless apart from the base URL and auth cookie: each
 * `run()` opens its own remote mux subscription and closes it on terminal.
 * `sessionEvents()` adds per-session filtering, reconnect + follow-snapshot
 * replay, and seq-based dedup.
 */
```

### L1193 · `private async probeOpenTurnByEvents(`

```text
/**
   * Fallback probe: the newest durable event's type tells whether a turn is open.
   *
   * 只在拿不到 `running` 时用。名单刻意保守——`job/*`（后台任务可在 turn 外
   * 结算）、`turn/end` 都不算，判不出来就报告 `unknown`。
   *
   * 落盘顺序已从 DSH 源码验证（packages/core/agent-loop：agent.ts 的 turn()/
   * step() + inbox.ts 的 mutate()）：prompt 提交只落 `agent/inbox/spliced`，
   * `turn/start` 由 turn() 在认领前 append，`user/message` 在 step() 认领时才
   * append——顺序是 spliced → turn/start → user/message。两个边界：
   *
   * - 尾部 `agent/inbox/spliced` → closed 是**对的**：turn 尚未打开，cancel
   *   空闲 session 无害，随后 withdraw 探测会撤走排队 prompt；
   * - 尾部 `user/message` → **unknown**：step() 里 user/message append 后要等
   *   一整个 LLM 往返才有下一条 durable 事件（assistant 流帧是 process-local
   *   的），这个秒级窗口内 turn 已打开；且压缩 checkpoint 也以 turn:null 落
   *   user/message——两种解释并存时只能报 unknown（stop 按 unconfirmed 处理，
   *   不假报已停止）。此前报 closed 会让一个 LLM 往返宽的窗口假报干净停止。
   */
```

## src/runner/dsh/runner.ts

### L1 · `import type { AgentSessionReader } from '../../session-contract.js';`

```text
/**
 * DshRunner — workspace-lifetime runner bridging to the DSH Web Host (DeepSeek Harness) over plain HTTP. —
 * killOrphan is a no-op (no local process); registerExitHandlers cancels the in-flight turn synchronously on
 * process exit, because the turn lives in the shared host and would otherw…
 */
```

### L584 · `private async submitPrompt(`

```text
/**
   * 把本轮消息交给 DSH 的排队收件箱，返回本轮的身份与起始水位。
   *
   * 三条不变量（都关系到「迟到/抢先的 stop 能否被正确撤销」）：
   * - 起始水位取 prompt **之前**的 latestEventSeq：session/page 返回整个会话，
   *   从 0 开始会把首轮已完成 turn 在每次后续消息时重放一遍。
   * - 身份（requestId）在请求发出**之前**就公布：stop 可能落在 session/prompt 的
   *   在途窗口里，那时它必须知道宿主受理后该撤销哪个收件项。
   * - `promptAdmitted` 只在宿主接受后置真：撤销路径据此区分「还没进去」与「已排队」。
   */
```

### L761 · `private async *submitAndDriveRounds(`

```text
/**
   * 提交 prompt 并驱动 goal 轮次循环（run 的主体阶段）。
   *
   * 返回 { promptRequestId, terminalEmitted }：terminalEmitted=true 表示本段
   * 已产出终态（error result 或静默收尾），调用方不再补终态；false 表示走
   * abort / 无 result 出口，由 run() 的收尾兜底按 abort 语义产出终态。
   *
   * 错误边界：
   * - 轮内流错误在 runGoalRound 自行转 error result（'DSH stream error'）；
   * - submitPrompt / 轮间推进错误由本段 catch 转 error result（'DSH run failed'）；
   * - abort 引发的 rethrow 被本段吞掉（不产出），交 run() 收尾兜底 interrupted。
   */
```

### L1016 · `private async prepareTurn(sessionId: string, abort: AbortController): Promise<Pr`

```text
/**
   * 准备一个 turn（run() 的准备阶段）：模型对齐 + 权限预设对齐 + goal seed 探测。
   *
   * 红线（逐条保留）：
   * - 对齐失败 fail closed：显式配置 provider 时 selectModel 失败必须 throw
   *   （静默回退到其他 provider 会让用户以为切换成功，实际模型与账单都错）；
   *   权限预设失败由 alignPermissionPreset throw（用户明确选了安全策略，不能在
   *   错误的权限下继续跑 prompt）。
   * - 准备期间被 stop（abort）→ 返回 { ok:false }，由调用方 yield interrupted
   *   result 收尾。
   * - goal seed 只探测不推断：读不到按 unknown 上报，不冒充「没有 goal」。
   */
```

### L1337 · `private async handleSessionEvent(`

```text
/**
   * 事件源 handler：`session/follow` 会话事件。
   * - goal/change：权威变更，不等投影直接更新；
   * - tool/call：先记账（审批卡命令展示用）再落入 translator（卡片工具行来源）；
   * - approval/decided：审批回流，清审批卡；
   * - 其余事件经 translator 翻译；result 事件先做收尾（后台任务名单 + goal
   *   复核）再随 result 一起返回。
   */
```

### L1794 · `async stop(_opts?: { immediate?: boolean }): Promise<StopOutcome> {`

```text
/**
   * Stop this run's work in the shared host.
   *
   * Two distinct things can be running, and DSH needs a different call for each:
   *
   * 1. A prompt that was accepted but not claimed yet still sits in the host
   *    inbox. `session/cancel` would NOT drop it (`keepInbox`), so the turn would
   *    start later with no subscriber — an orphan. Withdraw it by `rpcId` via
   *    `session/updateQueue` instead, and leave the (foreign) active turn alone.
   * 2. An already-claimed turn (or a compact) can only be stopped with
   *    `session/cancel`. Since that request is session-scoped and only an
   *    acknowledgement, verify the session went idle before reporting success.
   *
   * The gate is held until the host-side action has landed. For a cancel that
   * includes the verification (and possible retry), because a retry cancel is
   * session-scoped and would otherwise hit the successor's new turn.
   */
```

### L1940 · `async cancelHostTurn(sessionId: string): Promise<HostStopOutcome> {`

```text
/**
   * Cancel a turn that runs in the shared DSH host but was not started by this
   * runner instance (resumed session, previous bridge instance, DSH Web UI).
   *
   * 本地 run 仍走 stop()（要撤回未认领 prompt、持有 activeAbort）；这里只拿
   * sessionId：
   * 1. openTurnState 预检：closed 直接 noop，不把空闲会话报成"已停止"；
   * 2. cancelWithRetry + waitForClosed，closed 才算 cancelled；
   * 3. 期间持 per-session stop gate，重试 cancel 不会打到继任 turn；
   * 4. 取消成功后 best-effort 读 goal：goal-round-driver 在 goal turn 被
   *    aborted 后会 pause goal（非 goal turn 则 disarm），结果交给调用方展示。
   */
```

## src/runner/dsh/inflight.ts

### L1 · `import path from 'node:path';`

```text
/**
 * Durable record of DSH prompts that may outlive the bridge process.
 *
 * A DSH turn runs inside the shared `dsh web` host, not in a child process. If
 * the bridge dies (SIGKILL, crash) the turn keeps running with no subscriber —
 * one orphaned turn kept going for hours after its bridge exited. The
 * runner writes one entry when it submits a prompt and removes it once the run
 * (or a verified stop) accounts for that prompt; the next startup reconciles
 * anything left behind:
 *
 *  1. a still-pending prompt (identified by `source.rpcId`) is removed from the
 *     host inbox, so it can never start a turn nobody is watching;
 *  2. a session that still reports an open turn is reported to the owner once —
 *     we deliberately do not cancel it, because the open turn may belong to the
 *     DSH Web UI rather than to the dead bridge.
 *
 * This is a best-effort safety net, never a correctness dependency: every
 * method swallows storage errors so a broken state file cannot block a run.
 */
```

## src/runner/types.ts

### L101 · `export interface UserQuestion {`

```text
/**
 * AskUserQuestion 公共契约（Agent 无关）的单个问题。
 *
 * 接入约定（新 agent 接入 AskUserQuestion 时在这里扩展，禁止在 coordinator /
 * renderer / router 里写 agent 分支）：
 * 1. 各 agent runner 把协议提问翻译为 `ApprovalView{ kind:'question', questions }`；
 * 2. 用户回答经 ApprovalCoordinator 收集，以 `ApprovalAction{action:'answer',
 *    answers:{问题文本: string|string[]}}` 回传 runner；
 * 3. runner 侧把文本 key 答案翻译回自己协议的 shape（Claude 直接用文本 key；
 *    Codex 需按问题 id 映射）。
 */
```

### L471 · `type StopStatus = 'withdrawn' | 'cancelled' | 'unconfirmed' | 'noop';`

```text
/**
 * What a stop request actually achieved.
 *
 * Local-process runners (`claude`/`codex`/…) can answer this from the kill
 * itself and keep returning `void`. DSH turns live in the shared Web Host, so
 * its stop is a session-scoped request: the outcome is the only way callers can
 * tell "the turn is gone" apart from "we asked, but it is still running".
 *
 * - `withdrawn`   — the prompt had not started yet and was removed from the
 *                   host's inbox; no turn was cancelled.
 * - `cancelled`   — the active turn (or maintenance job) was cancelled and the
 *                   host reported the session idle.
 * - `unconfirmed` — the cancel was rejected/lost, or the session still reports
 *                   an open turn afterwards. A turn may still be running.
 * - `noop`        — there was no session to stop (e.g. stop during setup).
 */
```

## src/runner/pi/rpc/translator.ts

### L1 · `import type {`

```text
/**
 * PiRpcTranslator: maps pi RPC events into AgentEvents for the PiRpcRunner.
 *
 * Content mapping accumulates pi's incremental message_start/update/end events
 * into assistant/user events with text/thinking/tool content, and drives the
 * turn lifecycle differently:
 *   - `prompt` is fire-and-ack, so the runner produces a `result` on the
 *     `agent_settled` event (turn completion), not on a prompt response.
 *   - `compact` returns a response at completion; the runner produces the
 *     `result` from that response.
 *   - `agent_settled` is ignored for compaction turns (no double result).
 */
```

## src/runner/pi/rpc/protocol-types.ts

### L1 · `export type PiRpcCommand =`

```text
/**
 * Pi RPC protocol types.
 *
 * pi's `--mode rpc` is a headless JSON-lines protocol over stdio (NOT JSON-RPC):
 *   - client → stdin:  commands `{ type, id, ... }`
 *   - server → stdout: responses `{ id, type:"response", command, success, data|error }`
 *                     and events (session lifecycle / message / compaction) as bare
 *                     JSON objects (no envelope).
 *
 * Turn semantics (verified against pi 0.84.1):
 *   - `prompt` returns an ack (`success:true`) immediately; the turn then streams
 *     events and completes with an `agent_settled` event.
 *   - `compact` runs synchronously and returns its response at completion; it also
 *     streams `compaction_start` / `compaction_end` events.
 *   - `abort` cancels the current operation.
 *   - `get_state` returns the bound session id (`data.sessionId`) — pi binds the
 *     session at spawn via `--session-id`, so this is how a new session's id is
 *     discovered.
 */
```

## src/runner/pi/rpc/runner.ts

### L1 · `import type { AgentSessionReader } from '../../../session-contract.js';`

```text
/**
 * PiRpcRunner: workspace-lifetime runner driving pi in `--mode rpc`
 * (JSON-lines protocol over stdio).
 *
 * Flow per run: acquire persistent connection → resolve session id (via
 * `get_state`, or the spawn-bound `--session-id`) → synthetic init → send
 * `prompt` (fire-and-ack) → consume pi events until `agent_settled` → result.
 *
 * Compact flow: acquire → `compact` command → consume `compaction_*` events →
 * result from the compact response (completion signal).
 *
 * Structurally aligned with KimiAcpRunner / OpencodeAcpRunner via the shared
 * ConnectionBasedRunner base (notification queue, forceFinish/stopRequested,
 * turn idle watchdog, connection-lost retry). Differences:
 *   - pi binds the session at spawn via `--session-id` (no RPC resume-by-id);
 *     the PiRpcConnectionManager respawns when the requested session changes.
 *   - pi，极简风格，没有 Ask User question。
 *   - `prompt` ack ≠ turn completion; the turn ends on `agent_settled`.
 */
```

## src/runner/common/jsonl-stream.ts

### L165 · `export function createJSONLStream(`

```text
/**
 * Parse JSONL (newline-delimited JSON) from a readable stream.
 *
 * Handles:
 * - Partial lines at buffer boundaries
 * - Trailing incomplete lines (flush on stream end/close)
 * - JSON parse errors: when `options.onParseError` is provided, bad lines are
 *   forwarded to the callback; otherwise a warning is logged via getLogger().warn
 *   and the line is skipped.
 * - Optional backpressure: when `pauseThreshold` is set, stdout is
 *   paused once the parsed-line queue exceeds the threshold and resumed once
 *   the consumer drains it back below `resumeThreshold`, bounding memory in
 *   long runs where the producer (agent stdout) outpaces the consumer (card
 *   rendering + SDK patch).
 *
 * This is the core stream parsing logic shared by Claude, Pi, and other
 * agents that emit JSONL output.
 *
 * Note: timestamp generation is delegated to each runner's translate method
 * (统一方案：所有 runner 自己生成 timestamp).
 */
```

## src/runner/common/connection-based-runner.ts

### L1 · `import type { AgentKind } from '../../agent-kinds.js';`

```text
/**
 * ConnectionBasedRunner: abstract base class for workspace-lifetime JSON-RPC
 * agent runners (codex app-server / kimi acp / opencode acp).
 *
 * Encapsulates the shared connection-based turn machinery the three runners
 * were duplicating (and had drifted apart on):
 *   - notification queue + waitResolve pump (consumeTurn / waitForEvents)
 *   - forceFinish / stopRequested / deferred-stop semantics
 *   - connection-lost respawn-and-retry-once in run()
 *   - turn idle watchdog (nextTurnIdleDeadline)
 *   - dispose / killOrphan / registerExitHandlers / getUsageAuthority no-ops
 *
 * Subclasses keep the protocol-specific parts (setupTurn, runCompact,
 * handleNotification/handleServerRequest, respondApproval, pendingApprovals,
 * updateApprovalMode, getStatusInfo) and provide the small abstract hooks below.
 */
```

### L104 · `protected buildCooperativeStop(client: TClient): AgentStopper {`

```text
/**
   * 本连接的协议停止通道。
   *
   * win32 上「优雅停止」没有可拦截的跨进程 SIGTERM，只能经 agent 自有协议通道
   * 请求对方收摊。子类把这个方法的结果交给 ConnectionManager.stopper，由后者按
   * `agent + pid` 登记到 AgentStopperRegistry，Terminator 停进程时按 pid 取回。
   *
   * 两件事，顺序不能反：
   *   1. 若本连接就是当前在途 turn 的连接，先发协议取消（codex turn/interrupt /
   *      ACP session/cancel / pi abort）。**归属判定不能省**：runner 实例按 agent
   *      维度共享（一个实例管多条 cwd 连接），无条件调用
   *      `cancelCurrentTurn()` 会用它自己的 currentClient/activeSessionId 去打断
   *      **另一个 cwd** 正在跑的 turn；
   *   2. 关 stdin。stdio 型 agent server 在 stdin EOF 后自行退出——只发协议取消
   *      不会让进程退出，优雅段会空转到 grace 超时后照样树杀，等于通道白注册。
   */
```

### L269 · `markOrphaned(): void {`

```text
/**
   * Mark this runner as evicted from the bridge's runner cache while a run may still be holding/creating
   * connections on it… — The active run's finally disposes connections eagerly instead of arming the idle TTL
   * timer — otherwise the agent server process lingers for up to 30 minutes holding its session wr…
   */
```

## src/runner/common/spawning-runner.ts

### L95 · `export abstract class SpawningRunner {`

```text
/**
 * Abstract base class encapsulating the spawn lifecycle shared by agent
 * runners: spawn lead-in (pid-undefined check, pid file write, heartbeat,
 * stderr tail accumulation), user-initiated stop, orphan kill with pid
 * identity verification, and process-exit cleanup registration.
 *
 * The sole production subclass is ClaudeSession (src/runner/claude/session.ts),
 * a long-lived interactive session that overrides `run()` with its own
 * per-turn consumption loop and reads `spawnStderr` / `stoppedByUser` /
 * `commandNotFoundSeen` to build its terminal result events.
 *
 * Subclasses override:
 *   - buildArgv(opts) → agent-specific CLI flags (required)
 *
 * Optional hooks (with sensible defaults):
 *   - getStdio()                 → stdio config (default ['ignore','pipe','pipe'])
 *   - createStreamReader(stdout) → JSONL or readline parser (default createJSONLStream)
 */
```

### L324 · `killOrphan(): void {`

```text
/**
   * 杀掉上一次崩溃留下的孤儿 agent 进程。**身份校验是动手的前置条件**：
   * pid 文件里的 pid 可能已被系统回收给无关进程，`kill(pid, 0)` 存活探测分不出来。
   *
   * 判定单源 = `platform/identity`（posix `ps -o command=` / win32 CIM），三态：
   *   - match    → 杀整个进程组（detached:true 下 agent 是组长，与 Terminator
   *                posix 路径的 kill(-pid) 同语义，子进程不孤儿化）；
   *   - mismatch → pid 已被无关进程占用：绝不杀，文件是陈旧垃圾，清除自愈；
   *   - unknown  → 查不到身份（ps 不可用/超时/CIM 被拒）：同样不杀，清文件。
   * 统一原则：只有身份匹配才杀，验证失败一律不杀（fail-closed）。
   *
   * 同步实现是有意为之：调用方（Bridge.getRunner）是同步方法，改成异步会级联
   * 整个 runner 接口。posix 上的成本是一次 execFileSync ps；
   * **win32 上同步路径恒返回 `unknown`**（CIM 必须经 PowerShell 收 stdout，没有同步
   * 形态）→ 落到 fail-closed 分支「不杀 + 清文件」，语义正确而不是能力缺失。
   */
```

## src/runner/common/acp/protocol-types.ts

### L1 · `export type {`

```text
/**
 * ACP (Agent Client Protocol) JSON-RPC Protocol Types — shared layer.
 *
 * Aligned with the real `kimi acp` protocol (kimi-code/packages/acp-server).
 * Method names and field names use the wire format exactly.
 * Only covers the methods and events needed for the integration
 * (§4 event mapping table + §5 approval + §6 compact).
 *
 * ============================================================================
 * 事件契约（translator 共享规范 —— 文档不是抽象，各家 translator 仍各自实现）
 * ============================================================================
 *
 * lark-remote 内部事件流对 ACP 系 agent（kimi acp、后续 opencode acp）的约定：
 *
 * 1. `assistant/text` 与 `assistant/thinking` 是**增量通道**：run-state 收到后
 *    向对应 item **逐字追加**文本，绝不插入分隔符。thinking 必须携带 `itemId`
 *    （wire 的 `messageId` 等块身份）：同一 itemId = 同一思考块的下一段 delta，
 *    itemId 变化才开新块。块生产者（pi）自己决定块内段落分隔。
 * 2. `turn_diff` 是**快照通道**：run-state 按 itemId **原地替换**全文（kimi ACP
 *    文本/思考固定 itemId `'text'`/`'thinking'`）。
 * 3. kimi wire 的 `content.text`（agent_message_chunk / agent_thought_chunk）
 *    是**增量 delta**（来源：kimi-code events-map.ts
 *    `assistantDeltaToSessionUpdate`）。translator 必须把 delta 累积成全文后
 *    以 `turn_diff` 快照发出——禁止把 delta 直接当快照或把全文当增量重复追加。
 * 4. `tool_call` 事件可能**没有 rawInput**（工具 lazy-create，参数在后续
 *    tool_call_update 才补齐）；translator 必须归一化为 `{}`，不得因缺失崩溃。
 * 5. `session/request_permission` 的 toolCall **不一定带 rawInput**（kimi 实测：
 *    审批门先于 tool.call.started，只有 title + content 截断摘要）；完整命令
 *    需按 toolCallId 关联审批前的流式 args 文本恢复（BaseAcpTranslator 追踪）。
 */
```

### L386 · `toolCall?: {`

```text
/**
   * Approval target. Divergence by server:
   *  - kimi 0.42: {toolCallId, title: toolName, content: [truncated summary
   *    text]} — NO rawInput; the approval gate fires BEFORE tool.call.started,
   *    so the full args only exist in the pre-approval tool_call/_update
   *    streaming deltas (correlate by toolCallId, see BaseAcpTranslator).
   *  - opencode: {toolCallId, title: full command for bash/shell, rawInput:
   *    full input object} — title/rawInput are directly usable.
   */
```

## src/runner/common/acp/base-acp-runner.ts

### L1 · `import { AGENT_DISPLAY_NAMES, type AgentKind } from '../../../agent-kinds.js';`

```text
/**
 * BaseAcpRunner: shared turn machinery for the kimi / opencode ACP runners.
 *
 * Both runners extend ConnectionBasedRunner; session/resume→set_config→
 * turn_started→prompt orchestration, compact orchestration, approval response
 * dispatch, cancel/clear/release plumbing and the pendingApprovals registry
 * live here. What stays in subclasses:
 *   - applyTurnSettings: mode/model下发 semantics differ (kimi unconditional,
 *     opencode conditional on cached values)
 *   - onCompactPromptFired: default is synchronous settlement (opencode /
 *     codebuddy); kimi overrides to poll wire.jsonl compaction records (§5.2,
 *     background compaction)
 *   - shouldDeferStop: kimi defers while prompt unsettled, opencode defers
 *     until the prompt has been SENT (deliberately narrower window)
 *   - handleNotification: agent-specific filtering (kimi: terminal-backed Bash)
 *   - handleServerRequest: default is translator dispatch + METHOD_NOT_FOUND
 *     fallback; kimi overrides to serve terminal/* reverse RPC and question
 *     elicitation
 *   - buildApprovalOutcome: default parameterised by `approvalKinds`; kimi
 *     overrides for its question bridge
 *   - getStatusInfo / updateApprovalMode: agent-specific extras & mode vocab
 */
```

## src/runner/codebuddy/acp/translator.ts

### L1 · `import type { UserQuestion } from '../../types.js';`

```text
/**
 * CodebuddyAcpTranslator: translates CodeBuddy ACP session/update notifications and session/request_permission
 * server req… — CodeBuddy 私有扩展（Agent Teams 成员消息/团队状态）不在这里处理：runner 的 handleNotification
 * 先按 `_meta['codebuddy.ai/*']` 过滤（§9.28 同源教训——子线程/成员事件不得污染主会话时间线），进到 translator
 * 的就是标准 ACP 事件。
 */
```

## src/runner/codebuddy/acp/runner.ts

### L1 · `import type { AgentKind } from '../../../agent-kinds.js';`

```text
/**
 * CodebuddyAcpRunner: workspace-lifetime runner using CodeBuddy's ACP mode
 * (`codebuddy --acp`, JSON-RPC over stdio). Registered as the codebuddy
 * agent's runner.
 *
 * Flow per run: acquire persistent connection → session/new or session/resume
 * → applyTurnSettings → session/prompt → consume session/update notifications
 * until prompt settles → result event.
 *
 * Turn/connection/compact/approval orchestration lives in BaseAcpRunner;
 * CodeBuddy-specific parts:
 * - clientCapabilities 只声明 fs:false / terminal:false：官方文档明确「客户端
 *   声明 fs/terminal 能力时代理到客户端执行」——我们不实现该面，声明 false
 *   让 CodeBuddy 本地自执行（同 opencode 的口径）。
 * - AskUserQuestion：额外声明 `_meta['codebuddy.ai'].question=true`（ACP 下
 *   工具可见性的唯一开关）。2.181 的实际通道是 request_permission 携带题目 +
 *   `_codebuddy.ai/resolveInterruption` 回传答案（interruption 广播排除
 *   stdio-main）；translator 把 permission 识别成 kind:'question'，runner 在
 *   respondApproval 里同时投递答案并结算工具审批。
 * - 私有扩展过滤：`_meta` 带 `codebuddy.ai/teamUpdate`（团队状态）、
 *   `codebuddy.ai/memberEvent`（成员消息）或 `codebuddy.ai/isCompactInternal`
 *   （compact 广播）的事件不进主事件流（§9.28 子线程污染的同源教训）。
 * - /compact 按 opencode 的同步口径处理（prompt 结算即结果；CodeBuddy 的
 *   压缩后台态无类似 kimi wire.jsonl 的观察通道，待真机验证后再加）。
 * - 用量：ACP `usage_update` 的 `_meta.usage` 带每次模型请求的 input/output，
 *   translator 按 turn 累加（`used/size` 恒为 0，只作上下文水位兜底）；flow
 *   走 live（getUsageAuthority()='live'），context/cumulative 走 reader。
 */
```

### L279 · `override async respondApproval(requestId: number | string, response: unknown): P`

```text
/**
   * AskUserQuestion 在 permission 通道的答案回传：先把答案/跳过投递给
   * `_codebuddy.ai/resolveInterruption`，再结算原来的 permission 请求。
   *
   * 两条链路不能只做一条：
   * - 只回 permission 的 allow（旧行为）→ AskService 收不到答案，10 分钟后
   *   超时，模型看到 "User declined"；
   * - 只调 resolveInterruption → permission 请求仍挂着，工具审批不结算。
   *
   * 跳过/超时用 decision:'deny'（服务端走 skip_question，而不是拒绝 turn）；
   * 工具审批仍回 allow，让工具执行并消费刚投递的 skip 答案。
   */
```

## src/runner/question-common.ts

### L1 · `import type { ApprovalRequestedEvent, ApprovalView, UserQuestion } from './types`

```text
/**
 * AskUserQuestion 公共工厂与映射（agent 无关）。
 *
 * 接入约定（types.ts UserQuestion 注释的落点）：
 * - 各 runner 用 makeQuestionApprovalEvent 构造标准 question 审批事件，
 *   避免四处手拼事件形状（claude/codex/kimi/pi 共用）；
 * - 用户答案经 ApprovalCoordinator 以 {问题文本: 值} 回传 runner 后，
 *   用 mapAnswersByIndex 按问题顺序展开，再做协议级编码
 *   （Codex 问题 id、Kimi q{i}、Pi 单题取值）。
 */
```

## src/runner/index.ts

### L1 · `export { ClaudeRunner } from './claude/runner.js';`

```text
/**
 * Runner 模块入口
 *
 * 本文件负责：
 * 1. re-export 所有类型（从 types.ts）
 * 2. re-export AgentRunner 实现（从各 agent 目录）
 * （共享工具由消费方直接 import `common/*` 具体模块，不走 barrel）
 */
```

## src/runner/qoder/acp/translator.ts

### L1 · `import type {`

```text
/**
 * QoderAcpTranslator: translates Qoder ACP session/update notifications,
 * session/request_permission server requests and elicitation/create forms into
 * AgentEvents.
 *
 * Extends BaseAcpTranslator (shared envelope dispatch, prompt-response
 * stopReason mapping, tool_call normalization, usage occupancy). Content
 * channel: agent_message_chunk / agent_thought_chunk 的 `content.text` 是增量
 * delta，走基类默认直通。
 *
 * qoder ACP 的 wire 细节（thinking 块身份、tool content 语义、usage_update
 * 形状）尚未真机验证（2026-11-07 后端对新会话故障，验证被阻塞），因此全部按
 * 保守口径处理：
 * - tool content 不当 args（同 codebuddy 的防污染理由，基类兜底用 rawInput）；
 * - thinking 块身份只用 wire 自带的 messageId；
 * - tool_result 取对象 `.text` / 字符串透传（codebuddy 同款兜底）。
 * 真机验证后如出现 codebuddy 式 `_meta` 标记，再按实测形状补提取。
 *
 * AskUserQuestion 走 elicitation form（initialize 声明 `elicitation.form` 后
 * Qoder 才保留工具）：字段 `title = header || question`，完整题干与选项描述
 * 合并在 `description`（首个换行前是题干），选项在 `oneOf` / `items.anyOf`
 * 的 `const` 里。
 */
```

## src/runner/qoder/acp/runner.ts

### L1 · `import type { AgentSessionReader } from '../../../session-contract.js';`

```text
/**
 * QoderAcpRunner: workspace-lifetime runner using Qoder's ACP mode
 * (`qodercn --acp`, JSON-RPC over stdio；1.1.84 initialize 握手实测通过).
 *
 * Flow per run: acquire persistent connection → session/new or session/resume
 * → applyTurnSettings（session/set_mode）→ session/prompt → consume
 * session/update notifications until prompt settles → result event.
 *
 * Turn/connection/compact/approval orchestration lives in BaseAcpRunner;
 * Qoder-specific parts:
 * - clientCapabilities 与 CodeBuddy 同口径（fs/terminal false → CLI 本地自执行，
 *   见 acp-protocol.ts），另声明 `elicitation.form` 打开 AskUserQuestion。
 * - AskUserQuestion 经 `elicitation/create` form 下发（translator 解析为
 *   question 审批事件），答案按 `q0..qn` 回编 `{action:'accept', content}`；
 *   无法解析的 form 自动回 `{action:'cancel'}`，不让服务端悬挂。
 * - model / reasoningEffort / contextWindow 无 ACP 协议内通道（session/new 的
 *   configOptions 只见 mode），沿用 stream-json 时代验证过的 spawn 旗标随连接
 *   下发；/config 变更后 runner 实例由桥重建（clearRunners），新连接生效。
 * - 权限模式走 session/set_mode（无条件下发，codebuddy 的「热切回 default 不
 *   下发会滞留旧模式」教训同源）；配置词汇兼容 stream-json 时代的 snake_case
 *   旧值（normalizeQoderPermissionMode 归一）。
 * - /compact 按 codebuddy/opencode 的同步口径（prompt 结算即结果；qoder ACP
 *   是否拦截 slash 命令待真机验证）。
 * - 审批 option kind 未真机验证，按 ACP 标准词汇（allow_once/allow_always/
 *   reject_once，与 mock-acp-server 同形）。
 */
```

## src/runner/kimi/acp/runner.ts

### L1 · `import type { AgentKind } from '../../../agent-kinds.js';`

```text
/**
 * KimiAcpRunner: workspace-lifetime runner using the Kimi ACP protocol
 * (`kimi acp`, JSON-RPC over stdio).
 *
 * Flow per run: acquire persistent connection → session/new or session/resume
 * → synthetic init → session/prompt → consume session/update notifications
 * until prompt settles → result event.
 *
 * Turn/connection/compact/approval orchestration lives in BaseAcpRunner.
 * Kimi-specific parts:
 * - compaction is a BACKGROUND task: after the compact prompt settles, poll
 *   wire.jsonl for a NEW terminal compaction record (§5.2, never fake success)
 * - terminal/* reverse RPC: kimi delegates Bash execution to the client —
 *   this runner spawns one-shot local bash processes (handleTerminalRequest)
 * - terminal-backed Bash tool notifications are filtered (bashToolCallIds) so
 *   the run card doesn't get duplicate output-less Bash panels
 * - AskUserQuestion flows through elicitation forms + a request_permission
 *   question bridge (buildQuestionResponse)
 */
```

### L297 · `function buildQuestionResponse(`

```text
/**
 * AskUserQuestion 回编（kind === 'question'）：
 * - elicitation form：answer → {action:'accept', content:{q0..qn}}（多选数组/
 *   单选字符串，key 按问题顺序）；decline → {action:'decline'}；cancel →
 *   {action:'cancel'}。
 * - request_permission 兜底桥：answer → 按 label 回显 q0_opt_{i} optionId；
 *   decline → q0_skip optionId（无则 cancelled）；cancel → cancelled。
 * 答案以 {问题文本: 值} 回传，先按问题顺序展开再协议编码。
 */
```

### L679 · `private filterBashNotifications(params: unknown): boolean {`

```text
/**
   * Filter kimi's own Bash tool notifications so the run card doesn't get a
   * duplicate, output-less Bash panel alongside the runner-produced one.
   *
   * - tool_call title='Bash' → remember the toolCallId, drop the notification
   *   (the tool_use comes from terminal/create with the real command).
   * - tool_call_update for a remembered id → drop (streaming args deltas and
   *   the terminal embed final update; the tool_result is emitted locally).
   * Returns true when the notification should be swallowed.
   */
```

## src/runner/opencode/acp/translator.ts

### L84 · `protected override buildToolUseUpdate(event: ToolCallUpdateEvent): AgentEvent | `

```text
/**
   * opencode emits the tool_call while args are still streaming: the part is
   * created with `state:{status:'pending',input:{}}` (decompiled acp service),
   * so the initial title falls back to the tool name (e.g. `bash`) and the card
   * shows no command. The real identity arrives in later tool_call_updates:
   *   - running (`BP`): full rawInput + title = command/path
   *   - completed (`HP`): title only (no kind, no rawInput)
   * Emit a tool_use patch when either carries usable data; the reducer merges
   * it into the existing block by id. Name resolves from kind (`BP`) or the
   * name recorded at tool_call time (`HP`).
   */
```

## src/runner/opencode/acp/error-monitor.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * OpencodeLogErrorMonitor: watches opencode's own log file for LLM stream errors of the active ACP session and
 * reports th… — This monitor tails the log (delta from the turn-start offset), scoped to the active sessionId
 * + `small=false` (main turn; the `small=true` title stream must not kill the turn).
 */
```

## src/runner/opencode/acp/runner.ts

### L1 · `import type { AgentKind } from '../../../agent-kinds.js';`

```text
/**
 * OpencodeAcpRunner: workspace-lifetime runner using opencode's ACP mode
 * (`opencode acp`, JSON-RPC over stdio). Registered as the opencode agent's
 * runner.
 *
 * Flow per run: acquire persistent connection → session/new or session/resume
 * → synthetic init → session/prompt → consume session/update notifications
 * until prompt settles → result event.
 *
 * Turn/connection/compact/approval orchestration lives in BaseAcpRunner;
 * opencode-specific parts:
 * - session/set_mode applies the configured mode (build/plan; default 'build'
 *   keeps manual approvals flowing); opencode sends no set_mode notification,
 *   so the client refreshes the local mode view itself
 * - no wire.jsonl compaction polling (opencode /compact is synchronous:
 *   service.ts:555-571 summarize completes before the prompt response)
 * - text/thinking go to the assistant incremental channel (opencode wire
 *   deltas), not turn_diff snapshots
 * - OpencodeLogErrorMonitor tails opencode's own log for LLM stream errors
 *   the ACP protocol never forwards
 */
```

### L80 · `const OPENCODE_CLIENT_CAPABILITIES = {`

```text
/**
 * ACP handshake: declare no fs/terminal capabilities — opencode only
 * reads _meta['terminal-auth'] (service.ts:102) and gates edit-apply on
 * the client's fs capability (permission.ts:99-115), which we refuse.
 * elicitation.form opens AskUserQuestion (form === null/absent disables
 * the tool and the server cancels the question).
 */
```

## src/platform/identity.ts

### L1 · `import path from 'node:path';`

```text
/**
 * pid 身份验证。
 *
 * POSIX 现状用 `ps -o command=` 读命令行，Windows 没有 ps，等价物是 CIM：
 * PowerShell `Get-CimInstance Win32_Process` 取 CommandLine。
 *
 * 纪律：
 * - 只在查询失败/身份不匹配时返回 null / false，绝不抛给调用方——调用方
 *   （killOrphan、实例锁陈旧判定）一律「只有身份匹配才动手」；
 * - win32 每次查询要拉起 PowerShell（冷启动约 1s），批量扫 pid 文件的场景
 *   （killOrphan）应按需调用，真机矩阵需实测整体耗时；
 * - platform 显式注入，win32 语义可在任意宿主上单测。
 */
```

### L251 · `export type IdentityVerdict = 'match' | 'mismatch' | 'unknown';`

```text
/**
 * 身份判定三态。`unknown`（查询失败/进程已消失）与 `mismatch`（身份不符）必须
 * 分开：两个调用方对它们的处置**方向相反**——
 *   - killOrphan：两者都不杀（fail-closed，宁可留孤儿也不误杀无辜进程）；
 *   - InstanceLock：`unknown` 退回纯存活探测（不 clobber 无法证伪的锁），
 *     只有 `mismatch` 才判陈旧并接管。
 * 布尔接口无法同时表达这两种语义，因此这里（async + sync 两个 verdict 入口）是
 * 唯一判定源。
 */
```

## src/platform/spawn.ts

### L1 · `import crossSpawn from 'cross-spawn';`

```text
/**
 * spawn 统一收口。
 *
 * 全部子进程拉起必须走本模块，禁止直接 child_process.spawn：
 * - cross-spawn 在 posix 是 child_process.spawn 直通（零行为差异）；win32 上
 *   做 PATHEXT 解析，.cmd/.bat 经 cmd.exe 以正确的引号转义执行——取代 v1 的
 *   手写垫片解析层；
 * - mergeProcessEnv：Windows env 键大小写不敏感，直接 `{...process.env, PATH:x}`
 *   在键为 `Path` 的机器上产生双键、子进程行为未定义——任何 env 覆盖注入点
 *   必须经它合并（先按不区分大小写删旧键再设新值）；
 * - 缺省 cwd 一律经 resolveUsableCwd：进程 cwd 被删/改名/卷卸载后，Bun 会把
 *   缓存的旧路径传给 posix_spawn，未显式指定 cwd 的子进程全部 ENOENT；
 * - isWindowsCommandNotFoundLine：win32 经 cmd 垫片启动失败不是 spawn 的
 *   error 事件 ENOENT，而是子进程往 stderr 打
 *   "'xxx' is not recognized as an internal or external command"（见本文件 command-not-found 嗅探）。
 */
```

## src/platform/terminator-win32.ts

### L1 · `import type { ChildProcess, SpawnOptions } from 'node:child_process';`

```text
/**
 * win32 终止器：协议停止通道 → grace 等待 → taskkill 树杀。
 *
 * 状态机：
 *   1. 进程已退出 → nothing（via='already-exited'）
 *   2. immediate  → taskkill /PID <pid> /T /F
 *   3. 优雅       → AgentStopperRegistry 查协议通道
 *      - 无通道：打日志显式跳过优雅段（不等一个不会来的退出事件）→ 直接树杀
 *      - 有通道：调用后与 exit 事件竞速等 graceMs，仍存活 → 树杀
 *
 * 依赖（spawn / 等待器 / 日志）全部构造注入，win32 语义可在任意宿主上单测。
 */
```

## src/platform/sleep-blocker.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * 阻止系统休眠（sleep-blocker）——lark-remote 的典型场景是「人不在电脑前，飞书远程
 * 连本机」，系统一旦休眠 WebSocket 即断，lark-remote 失效。
 *
 * - darwin：`caffeinate -i -w <pid>`（系统自带）。`-i` 只阻止系统空闲睡眠，不
 *   阻止显示器睡眠；`-w <pid>` 把 power assertion 绑定到 lark-remote 进程生命周期，
 *   lark-remote 退出/崩溃/被 kill -9 时 caffeinate 自动退出释放——零清理、无孤儿
 *   唤醒锁。已知局限：MacBook 合盖（clamshell）睡眠无法阻止。
 * - win32：Windows 没有自带命令行工具能持有 execution state（powercfg 是改全局
 *   电源计划；bun:ffi 在 Windows ARM64 被禁且 bin 入口会回退 node），因此 spawn
 *   一个长寿 powershell.exe 子进程 P/Invoke 调一次
 *   `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` **（flags 必须以
 *   十进制插入脚本：十六进制写法会被 PowerShell 按 Int32 解析成负数，抛的是**非终止
 *   错误**——脚本不中断、API 静默不被调用；详见下方常量注释）**，
 *   随后每 30s
 *   轮询父进程 pid，父进程消失即自行退出（对应 `caffeinate -w` 的自清理机制，
 *   防止 lark-remote 崩溃后留下孤儿永久阻止睡眠；最坏 30s 孤儿窗口只多挡一会儿空闲
 *   睡眠，无正确性影响）。
 *
 *   win32 的释放语义（MSDN「Mobile PC Power Management」明确）：execution state
 *   按**线程**跟踪、系统取所有线程请求的并集，线程消失（正常退出或被杀）即自动
 *   移除该线程的请求——因此**不需要**显式 `SetThreadExecutionState(ES_CONTINUOUS)`
 *   清除（那是同进程优雅退出的等价写法，这里由 helper 线程死亡等价完成）。同理，
 *   ES_SYSTEM_REQUIRED 只挡「空闲」睡眠，挡不住用户合盖/按电源键主动触发
 *   （MSDN 原文：cannot be used to prevent the user from putting the computer to
 *   sleep），与 darwin `-i` 的语义边界一致。
 * - 其他平台：no-op 返回 null。
 *
 * 两平台的 assertion / execution state 都是并集 + 引用计数语义：多实例（多
 * configDir）各起一个 helper 互不冲突，任一存活即阻止睡眠，单个实例退出只释放
 * 自己那份。每个 lark-remote 生命周期只 spawn 一次 helper，无任何周期性命令。
 *
 * best-effort：spawn 失败只记 warn，绝不阻断 lark-remote 启动。
 */
```

## src/platform/agent-stopper.ts

### L1 · `import type { ChildProcess } from 'node:child_process';`

```text
/**
 * 每 agent 的协议停止通道注册表。
 *
 * Windows 没有可拦截的跨进程 SIGTERM，优雅停止只能靠协议通道（claude 的 stdin
 * 控制通道、codex 的 turn interrupt、ACP 的 session/cancel…）。「无通道」是
 * **合法状态**：由 Terminator 显式跳过优雅段并打日志，绝不允许悄悄等一个永远
 * 不会来的退出事件。
 *
 * **键 = agent + pid，不是 agent 单维**。两条理由：
 *   1. 同一 agent 可以同时有多个存活子进程（每个 cwd 一条长驻连接，外加
 *      claude 的进程代际更替）。按 agent 单键索引时后注册的连接会**覆盖**前一个
 *      的通道，Terminator 便拿着 A 工作区的通道去停 B 工作区的进程；
 *   2. Terminator 手上只有 `proc`，只有 pid 能把「这条通道」与「正要停的那个
 *      进程」对上——agent 键圈族，pid 键定归属。
 * 反例（pid 键必要性的现成证据）：kimi 的 `terminal/kill` 复用同一个 agent 键
 * （'kimi'）去停 bash 终端子进程，pid 不同 → 查表落空 → 走树杀，语义正确，
 * 而不是误用 agent 的 turn-cancel 通道。
 *
 * 独立成文件是为了避免 `terminator.ts`（接口 + 分发）与 `terminator-win32.ts`
 * 互相 import 形成循环依赖。
 */
```

## src/cli.ts

### L2 · `import fs from 'node:fs';`

```text
/**
 * CLI 引导层（bootstrap）：在 import 应用模块图之前决定运行时（bun/node）并拉起它。
 *
 * **这是全仓唯一被认可的 spawn 收口例外**（红线：子进程 spawn 只走
 * platform/spawn.ts，此处显式豁免）。三个理由缺一不可：
 *   1. 时序：preflight（Node 版本守卫、-v/-h/--advanced-help）必须在 import 应用
 *      模块图之前跑完——dist/cli.js 刻意不使用 ES2020+ 语法以便在 node 12 上仍
 *      可被解析，而 dist/index.js 是 ES2022；先 import platform/spawn 就等于先把
 *      应用模块图拖进来，守卫当场失效（报错堆栈全落在 Node 内部）。
 *   2. 依赖：platform/spawn.ts 依赖 cross-spawn（应用依赖树的一部分），在「刚
 *      诊断出 Node 太老」的那个时刻并不可加载。
 *   3. 语义：这里 spawn 的是**另一份运行时**（bun 重启自己），不是 agent/工具
 *      子进程，不参与组杀、pid 文件、windowsHide 注入这整套 runner 语义。
 *
 * 结论：不要为了“统一收口”把这里改走 platform/spawn；反过来，除本文件之外
 * 任何地方新增子进程都必须走 platform/spawn.ts。
 */
```

## src/restart.ts

### L18 · `export function spawnDetachedBridge(`

```text
/**
 * Spawn a detached lark-remote process (shared by /restart replacement and /clone
 * new-instance) whose early output — before the child's own file logger
 * initializes — lands on logFilePath. Returns the child pid, or null when
 * spawn failed synchronously / no pid; filesystem errors (unwritable log
 * dir) propagate. Caller picks throw-vs-degrade semantics.
 *
 * Two disciplines live here so every caller inherits them for free:
 * - windowsHide: win32 detached children would flash a console window;
 * - the 'error' handler is attached BEFORE the pid check — a failed spawn
 *   emits 'error' asynchronously (ENOENT/EACCES), and the synchronous pid
 *   check throws/returns first, so attaching after would leave the 'error'
 *   event unhandled → uncaughtException kills the parent.
 * - cwd is explicit: the successor must not inherit the parent's launch cwd.
 *   A deleted/renamed launch directory makes every inherited-cwd spawn fail
 *   under Bun (ENOENT from posix_spawn), including the replacement itself.
 */
```

## src/session-contract.ts

### L123 · `isSessionActive(sessionId: string, cwd: string): boolean;`

```text
/**
   * 这个会话此刻是否还在被使用。**证据强度按 reader 不同，调用方必须知道自己
   * 问的是哪一个**：
   *
   * - DSH：服务端事实（session 有在跑的 turn）。启动自动恢复路径用它，
   *   见 `src/index.ts` 的 `stillRunning` 分支。
   * - claude/codex/opencode/pi/kimi：只有「最近一段时间有写入」这一层文件证据
   *   （mtime + 末行终态标记），拿它当 turn 在跑会每次误报。
   *
   * 「agent 现在忙不忙」的运行时真相仍归 `bridge.isBusyFor(cwd)`（内存态，
   * 见 cmdPs）；本方法是文件/服务端侧的补充探针，不是它的替代品。
   */
```

## src/common/process.ts

### L1 · `export function isPidAlive(pid: number): boolean {`

```text
/**
 * Probe whether a pid is alive.
 *
 * - `process.kill(pid, 0)` returning normally → alive.
 * - ESRCH → dead.
 * - EPERM and any unexpected error → conservatively alive: the process may
 *   exist but be owned by another user, and callers use this to decide
 *   whether a lock can be reclaimed.
 */
```

## src/common/text-width.ts

### L25 · `const WIDE_CODE_POINT_RANGES = new Map<number, number>([`

```text
/**
 * 显示宽度为 2 的码点区间（闭区间，Map 的键 = 下界、值 = 上界）。
 *
 * 用 Map 而非对象字面量：对象字面量的 `constructor` / `toString` 等键会命中
 * Object.prototype，查表会拿到非预期值；数字键的 Map 无此问题。顺序与原 if 链
 * 一致（所有区间都返回同一宽度，遍历早停即等价），逐字保留：
 * - [0x1100,0x115f] Hangul Jamo；U+2329 / U+232A 单独列为单码点区间；
 * - CJK 统一表意文字 / 假名 / 全角标点 / 兼容表意 / 全角 / Hangul 音节；
 * - 常见 emoji（0x1f300–0x1faff）与 Misc Symbols（0x2600–0x27bf）；
 * - Misc Technical 块（U+2300–U+23FF）：⏱⏹⏳⏸⏺ 等计时器/播放器符号在
 *   状态行里实际使用，手机端按 emoji 宽度渲染——按 1 计会系统性低估行宽，
 *   窄屏余量比设计值更小。
 */
```

## src/common/ttl-cache.ts

### L1 · `export class TtlCache<K, V> {`

```text
/**
 * Generic TTL + bounded LRU cache.
 *
 * Consolidates the per-reader memory caches that previously hand-rolled the
 * same "mtime/TTL + entry cap" Map pattern (kimi/pi/opencode session readers).
 * Semantics follow the kimi implementation:
 * - TTL is measured from the cache-write time (defect 2), not key mtime.
 *   Note: ttlMs = 0 effectively disables caching — `Date.now() - at >= 0` is
 *   always true, so every entry expires immediately.
 * - A hit refreshes recency (LRU); eviction removes the least recently
 *   inserted/used entry past `maxEntries` (defect 1: unbounded growth).
 *   The old pi implementation did NOT re-insert on hit (FIFO eviction); the
 *   eviction order for pi therefore changes from FIFO to LRU here.
 */
```

## src/inbound/receipt.ts

### L1 · `import type { PlaceholderKind } from './placeholder.js';`

```text
/**
 * 入站回执文案（`inbound-unified-input-design.md` §5.7）。
 *
 * 两类回执合并成一条：
 * 1. 无文本纯附件（决策 2）：不自动起 turn，只回已保存路径 + 引导语；
 * 2. 拿不到的东西（不支持类型 / 超限 / 下载失败 / 媒体保存已关闭）：明确告知，
 *    而不是把占位符塞给 agent。
 *
 * 命名纪律：用户可见文案指代本程序时只能写 `lark-remote`。
 */
```

## src/inbound/turn-assembler.ts

### L1 · `import { getLogger } from '../logger/index.js';`

```text
/**
 * InboundTurnAssembler：统一静默期窗口 + 合并 + 下载等待 + commit。
 *
 * 设计依据：`docs/zh/architecture/inbound-unified-input-design.md` §4、§5.2。
 *
 * 规则：
 * - 任何事件到达 → **重置** 700ms 定时器（按 `userId:chatId` 分桶），保证图/文任意顺序等价；
 * - 定时器到点 → 若本 turn 仍有 in-flight 下载 → 等待，落定后再 commit；
 * - 下载失败/超时 → 该项进 `rejected`，然后照常 commit；
 * - commit → 构造 prompt（`prompt.ts`）→ `onCommit`；
 * - **无文本且只有附件 → 不 commit**（决策 2），只发 `onReceipt` 回执；
 * - 命令消息由调用方 `flush()` 强制提交，不等窗口。
 */
```

## src/inbound/authorize.ts

### L1 · `import type { OwnerBinder } from '../binder.js';`

```text
/**
 * InboundAuthorizer：入站消息/媒体的统一 owner 授权入口。
 *
 * owner 绑定只发生在文本消息的 `binder.authorize()`
 * 里，媒体入口只做只读 `isOwner()` 检查。新安装用户的第一条消息是纯图片/文件
 * 时，媒体处理被静默丢弃、绑定也永远不完成。文本与媒体现在都走这里：
 *
 *  - `rejected`：已绑定但不是 owner → 调用方静默丢弃；
 *  - `bind_success`：首条入站消息完成绑定 → 触发一次 onboarding（默认 cwd、
 *    欢迎语、帮助卡），媒体调用方继续下载（纯媒体最终走 no-text 回执）；
 *  - `owner`：正常放行。
 *
 * onboarding 用一次性 promise 去重：一条 post 同时带图和文字时，connector 会
 * 先后触发媒体与文本两个入口，两个入口都看到 bind_success 也只跑一次。
 */
```

## src/connector/index.ts

### L63 · `export const DEDUP_TTL_MS = 300;`

```text
/**
 * dedup 缓存 TTL（毫秒）。控制飞书事件去重窗口，全局作用于 message + cardAction。
 *
 * 必须远小于用户连击间隔，否则同一按钮的连续点击会被当成"重复事件"丢弃：
 * - SDK 的 cardAction dedup eventId = `card:{messageId}:{operator.openId}:{actionId}`
 * - actionId = `tag|name|option|JSON.stringify(value)`，不含时间戳/事件序号
 * - config 卡片原地更新（updateCardInPlace），用户在同一张卡上重复触发
 *   固定 value 的按钮（如 config.save）：
 *   messageId / operator / value 三段都相同 → eventId 完全相同 → 第二次点击被
 *   seenCache drop，按钮不可逆（第二次点击静默失效）。
 *
 * SDK 默认 12h 太长；60s 仍会误伤连击。300ms 挡飞书瞬时重投递（<100ms 级），
 * 放过用户连击（慢点两次通常 >500ms）。代价：削弱 message 秒级重投递防护——
 * 飞书 WS 正常连接不重发，重连补发延迟常 >60s 本就挡不住，串行队列（§9.6）
 * 还兜底防并发，影响可接受。
 *
 * 此 bug 无法在 stub connector 测试中复现（测试绕过 SDK safety 层）。
 * 详见 design.md §9.8。原地更新逻辑新增按钮时参考该节去重风险分类。
 */
```

## src/instance-lock.ts

### L1 · `import fs from 'node:fs';`

```text
/**
 * 单实例锁（configDir 粒度）。
 *
 * 锁文件固定两行：`pid\n<进程名>`。进程名用于 pid 复用防护——锁定进程崩溃后
 * pid 可能被系统回收给无关进程，纯 `kill(pid, 0)` 存活探测分不出来。
 *
 * 校验单源 = `platform/identity`（与 killOrphan 同一套判定、同一套名字口径）：
 *   - posix `ps -o command=`（**不用 comm**：bash/垫片包装的进程 comm 只会给
 *     解释器名，拿它比对会假阴性）；
 *   - win32 CIM `Get-CimInstance Win32_Process`（Windows 没有 ps）。
 * 名字两侧都必须过 `binaryName`：记录值与比较口径各写一份就会永远判「名字
 * 不符 → 陈旧」，等于自造一次半迁移。
 *
 * 与 killOrphan 的差异：killOrphan 是 fail-closed（身份不明就不杀进程），
 * 这里是 fail-open（身份不明就认定锁还活着，绝不 clobber 无法证伪的锁）。
 * 两者方向相反，因此身份判定取三态而不是布尔。
 *
 * 陈旧锁接管是「原子改名 + 复核」两步：
 * 旧实现 read→isHeldByLive→unlink→create 四个动作不是原子的，两个进程可以
 * 先后 unlink 掉对方刚创建的锁，双双认为自己持锁。现在改成：
 *   1. `rename(lock → quarantine.<pid>.<rand>)`：rename 是原子的，同一时刻
 *      只有一个进程能把当前锁文件「夺走」；
 *   2. 复核夺到的 quarantine 内容——它可能已经不是刚才读到的陈旧锁（原持有者
 *      恰好释放、其它进程刚创建），活的就原地 link 回去并拒绝；
 *   3. 确认陈旧后才 `open(..., 'wx')` 建新锁；拿到 EEXIST 说明别的进程抢先，
 *      重新读取并按「活锁 → 拒绝 / 陈旧 → 下一轮」处理（有限重试 + 退避）。
 * 任何一步失败都不会直接 unlink 当前锁，避免把别人刚建好的锁删掉。
 */
```

### L260 · `private async isHeldByLiveInstance(pid: number, name: string | undefined): Promi`

```text
/**
   * 锁是否仍由「我们的」实例持有（fail-open 三态）：
   *   - 进程不存在             → false（陈旧）
   *   - 无记录名（老/损坏文件）→ false（无法验证，与迁移前同口径按陈旧处理）
   *   - 身份 match             → true（锁定实例还在跑，拒绝取锁）
   *   - 身份 mismatch          → false（pid 已复用给无关进程，陈旧可接管）
   *   - 身份 unknown           → true（查不到身份，宁可拒绝也不 clobber）
   */
```

## src/session/claude/session-index.ts

### L277 · `findBySessionIdAndCwd(sessionId: string, cwd: string): SessionIndexEntry | undef`

```text
/**
   * Find a session entry by sessionId and cwd.
   * Re-stats the file to verify fingerprint before returning (拍板 3):
   *   - fingerprint unchanged → trust index cwdSet
   *   - fingerprint changed → re-parse that one file, update index, re-check
   * Returns undefined if not found or cwd doesn't match.
   *
   * Note: we re-stat ALL paths for the sessionId regardless of the old cwdSet,
   * because a fingerprint change may have added the target cwd to the set.
   */
```

## src/session/codebuddy/usage-log.ts

### L1 · `import { createHash } from 'node:crypto';`

```text
/**
 * CodeBuddy 逐请求用量读取：`<configDir>/logs/<YYYY-MM-DD>/<basename>__<md5(cwd)>.log`。
 *
 * 会话 jsonl 只在每个 turn 的最后一条 assistant 消息上落 usage（`requests: 1`），
 * 中间模型请求没有采样；只读 jsonl 会把多步 turn 系统性低报。CodeBuddy 的
 * `agent.model_call.completed` 日志行按请求记录 input/output/cache，本模块
 * 按 `conversation_id` 过滤、按 `conversation_request_id` 分 turn 汇总：
 *   - turn   = 末个 turn 内所有请求之和（本 run flow）
 *   - cum    = 整个会话所有请求之和（累计）
 *   - latest = 末条请求（context 水位）
 *
 * 日志是 CodeBuddy 的内部诊断格式：文件缺失/被清理、行解析失败、字段漂移
 * 一律返回 undefined，由 reader 回退 jsonl（只有末次请求，口径是下界）。
 */
```

## src/session/session-store.ts

### L62 · `function sessionMapFromRecord(`

```text
/**
 * 持久化 record → 内存 Map。两种口径：
 * - keepEmpty=false（sessions/previousSessions/sessionCwds）：只保留 truthy 值；
 * - keepEmpty=true（arrivalSessions）：'' 是显式清空基线，必须跨重启存活。
 */
```

### L124 · `export class SessionStore {`

```text
/**
 * Per-user session store. Persists cwd + per-agent sessions to disk so that
 * the last cwd AND the last-used sessionId per agent are restored after
 * a lark-remote restart.
 *
 * Persistence strategy:
 * - Persists `cwd`, `sessions` (per-agent sessionId), `previousSessions`
 *   (parked restore slots for `/config` agent switching), and `arrivalSessions`
 *   (arrival baseline; '' entries are meaningful and must survive restart).
 * - Atomic write (temp + rename) to avoid truncated files on crash
 * - Corrupt files are treated as empty (with a warning)
 *
 * 3: sessions is Map<AgentKind, sessionId> (one session per agent), allowing
 * each agent to maintain its own session context when switching between agents.
 */
```

## src/session/qoder/sessions.ts

### L1 · `import path from 'node:path';`

```text
/**
 * Qoder 会话读取内核：jsonl 与 Claude Code
 * 同构（parentUuid/uuid/type:user|assistant/message/sessionId/cwd/version + Qoder 私有行类型 wor… — claude
 * 内核对未知行类型（Qoder 私有行）一律按「无 content blocks 的元数据行」处理，不会误进事件流；Qoder
 * 私有行是否携带终态标记（影响 isSessionActive 的末行判定）待真机验证，v1 沿用 claude 的终态集合。
 */
```

## src/router/config/kimi.ts

### L71 · `private thinkingEffortPatchForModel(`

```text
/**
   * 切到 newModel 后的档位补丁（参照 codex effortPatchForModel 语义）：
   * - 当前档位仍被新模型支持 → 不产出补丁；
   * - 否则优先 modelEfforts[newModel] 中位 (len-1)/2；
   * - 列表为空才用 modelDefaultEfforts[newModel]；
   * - 两者皆无 → FALLBACK_EFFORTS 中位；仍无则 undefined（router setNestedValue
   *   对 undefined 做键删除）。
   */
```

## src/router/config/common/catalog-signature.ts

### L1 · `import type { ConfigField } from '../types.js';`

```text
/**
 * 目录签名：判断「后台探测后要不要把新清单刷回已发出的 /config 卡」。
 *
 * 判据取 `buildFields()` 产出的字段描述符，而不是渲染后的卡片 JSON：
 * - 只编码 select 的 options，CLI 输出顺序、对象里的时间戳/计数都不进来，
 *   顺序抖动不会造成假变化；
 * - 在 `enforceCardBudget` 裁剪**之前**取，选项被裁掉也不影响判定；
 * - 显示文本也进签名（CodeBuddy 的模型名带积分费率，费率变了用户看到的
 *   就是另一份清单，该刷）。
 *
 * 探测结果与签名一致时一次 PATCH 都不发：稳态下省掉最多 5 张卡的网络写，
 * 也避开飞书单消息更新频限（230429）。
 */
```

## src/router/config/common/model-patch.ts

### L25 · `export function pickMiddleValue<T>(`

```text
/**
 * 取档位列表的中位值（切换模型后当前档位不受支持时的兜底）。
 *
 * 偶数长度的中位口径由调用方显式选择，避免各 builder 各写一套公式后漂移：
 * - `lower`：`(len-1)/2`，kimi/codex 既有口径；
 * - `upper`：`len/2`，DSH 需要偏高的一档（off/low → low）。
 */
```

## src/router/config/codex.ts

### L118 · `private effortPatchForModel(`

```text
/**
   * 按 codex with_model 语义（core/src/session/turn_context.rs:255-269）计算切到
   * newModel 后的档位补丁：
   * - 当前档位仍被新模型支持 → 不产出补丁；
   * - 否则优先 supported_reasoning_levels 中位 (len-1)/2；
   * - 列表为空才用声明 default_reasoning_level；
   * - 两者皆无 → value=undefined（清空档位 = 不传 effort；router setNestedValue
   *   对 undefined 做键删除）。
   */
```

## src/router/card-action-payload.ts

### L18 · `export function buildCardActionFullValue(`

```text
/**
 * Build the full card action payload for router.handleCardAction.
 *
 * - `option`/`formValue`: select/form components deliver the user's choice
 *   out-of-band in `action.option`/`action.formValue`; button callbacks carry
 *   it in the behavior `value` instead (and `action.option` is absent). The
 *   behavior-value field must survive for buttons, so the component field
 *   only wins when it is actually present.
 * - `inputValue`: CardKit 2.0 input submit-icon callbacks deliver the text in
 *   the raw event (`action.raw.action.input_value`); the SDK normalizer drops
 *   `action.action.input_value`.
 * - `options`: reserved for multi-select components (future agent support);
 *   the SDK normalizer drops `input_value`, so it is read from raw.
 */
```

## src/router/order-exec-dispatch.ts

### L6 · `export async function dispatchOrderExecForQueue(args: {`

```text
/**
 * Dispatch an `order.exec` card action as an equivalent queued user message (Plan A): resolve the order text
 * at the enque… — The real text flows as the queue `messagePreview` (→ queue card display + edit
 * default_value) and as the forwarded content; a unique internal key is used as the queue dedup key in…
 */
```

## src/router/actions/config-render.ts

### L1 · `import type { CommandContext } from '../../bridge/index.js';`

```text
/**
 * /config 卡片的后台渲染队列：把「刷新所有已交互卡片」移出飞书回调链。
 *
 * 飞书要求卡片回调 3 秒内响应；被点击的那张卡由回调响应体的 `card` 字段原地
 * 替换（零网络写）。其余兄弟卡的 PATCH 与目录预取放在这里，串行 + 合并窗口执行：
 *
 * - 串行：PATCH 全卡替换必须按序到达，否则后到的旧帧覆盖新帧（连点卡死）。
 * - 合并：连点 N 次草稿变更只扇出 1 次，N-1 次网络写被省掉，也避开飞书
 *   单消息更新频限（230429）。最后一次状态赢：渲染时从最新草稿重新 buildConfigCard，
 *   不缓存构建结果。
 * - 不传染：回调链不等这个队列；下一个 config.* 动作只被纯内存的
 *   configActionQueue 串行化，不再 await 后台 tail。
 *
 * 切换 Agent 的持久化通知**不在此队列**：锚定契约要求它在 config.save 回调内
 * 同步发送（成功不回 toast、失败回退 info toast，且卡片刷新失败不得吞掉通知）。
 *
 */
```

## src/router/actions/config-actions.ts

### L461 · `export async function prefetchConfigCardCatalogs(`

```text
/**
 * 卡片构建前的动态清单预取。
 *
 * - **全 agent**：`force` 时走 builder 的 `refreshCatalogs()`，后台重探 provider /
 *   模型目录；清单没变就不补刷卡片（目录签名见 `catalog-signature.ts`）。
 * - **DSH**：`/config` 打开时强制刷新模型/预设目录，Web UI 刚新增的 provider
 *   立即可见；失败回退固定兜底清单。
 * - **CodeBuddy**：模型清单只随 ACP `session/new` 下发，且目录是
 *   f(登录态, 区域)。这里按账号指纹（`settings.json` 的 mtime+size）决定是否
 *   重探：切换 CodeBuddy 登录后第一次打开 `/config` 就能看到新模型，而不是
 *   等下一条消息 401 才被动重建。指纹/区域变化时顺带重置持久 sessionId 与
 *   runner（它们绑在旧身份上，不重置会在失效端点重放 401）。
 *
 * 预取失败不阻断——两个 builder 内部都有兜底（DSH 固定清单、CodeBuddy 文本输入）。
 */
```

## src/router/actions/shared.ts

### L156 · `export function applyNewSession(`

```text
/**
 * 「开新会话」的统一入口（/new 命令与 run 卡「✨ 新会话」按钮共用）：清当前 agent 的会话绑定（含 per-agent
 * sessionCwd；主 cwd 保留——/new 后/resume 仍能用原工作目录），返回带工作区的… —
 * 两条触发路径必须走这里，回执不允许再分叉（§9.19：按操作语义分类，不按触发方式分类）。
 */
```

## src/router/actions/command-actions.ts

### L623 · `export function switchCwdAndNotify(`

```text
/**
 * Shared logic for switching cwd with user feedback.
 * Used by cmdCd, cmdWs use, and handleLsSwitch to ensure consistent behavior:
 * 1. Set cwd (and clear sessionId per §9.1)
 * 2. Auto-resume newest session if available
 * 3. Return appropriate CommandResult (auto-resume card or plain text)
 */
```

### L771 · `function buildResumeActionButtons(opts: {`

```text
/**
 * Assemble the action buttons for a resume / session-history card.
 * Shared by buildAutoResumeCard, buildConfigSwitchCard, and cmdResume so the
 * button set (stop / compact / new-session) follows one contract instead of
 * drifting per call site.
 *
 * - stop: only when the session has an in-memory active run (isActive), bound
 *   to the real activeRun.runId so bridge.interruptCurrentRun can match.
 * - compact: only when a compact-capable runner applies and the session is
 *   not running (a live run would occupy the runner, so compaction would
 *   fail). The caller passes `compact` only when canCompactSession holds.
 * - new-session: when requested (always shown on resume cards).
 */
```

## src/router/actions/queue-actions.ts

### L190 · `function clearTasksAheadOfTarget(host: CommandRouter, cwd: string, messageId: st`

```text
/**
 * 清掉排在目标之前的所有排队任务，返回实际清除条数。
 *
 * 两条红线：
 * - 目标可能在 interruptCurrentRun 等待期间已经接跑（链并发前进），那时它已不在
 *   快照里，剩下的全部排在它**后面**——清除必须在目标位置之前停下，不得越界删掉
 *   用户没要求清除的任务。
 * - 移除循环必须整体同步：队列链在任何 await 处都会推进（卡片 PATCH 也算），
 *   一旦让出事件循环，用户要求清除的任务可能趁撤销卡还在路上就跑起来了。
 *   撤销卡片由 `removeFromQueue` 统一触发（fire-and-forget）。
 */
```

## src/router/index.ts

### L552 · `async handle(`

```text
/**
   * Route a message: if it starts with /, handle as command; if it starts with !, execute as bash; otherwise
   * forward to Cla… — 命令识别前置条件（`inbound-unified-input-design.md` §5.6）：裸前缀判定会被结构占位符命中
   * —— SDK 把富文本里的图片渲染成 `![image](img_v3_…)`，首字符恰好是 `!`，整段用户消息被当 shell
   * 命令执行（`executeBash "[image](img_v3_…"`）。
   */
```
