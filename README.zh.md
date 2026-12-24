# lark-remote

[English](README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![npm](https://img.shields.io/npm/v/lark-remote.svg)](https://www.npmjs.com/package/lark-remote)
[![CI](https://github.com/bungabungawoda/lark-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/bungabungawoda/lark-remote/actions/workflows/ci.yml)

lark-remote 是面向单用户开发者的飞书（Lark）私聊 ↔ 本地 Coding Agent 桥接工具。在飞书里发一条消息，Claude Code、Codex、opencode、pi、Kimi、DSH、CodeBuddy 或 Qoder 就会在你指定的本地目录中读写文件、执行命令，每次运行以一张 CardKit 2.0 卡片实时流式呈现。代码执行和凭据始终留在本机。

本工具面向单用户、p2p 私聊场景设计，不修改 agent 的 system prompt。

## 能力速览

| | |
| --- | --- |
| **适用人群** | 希望通过飞书私聊远程指挥本地 Coding Agent 的个人开发者 |
| **支持的 Agent** | Claude Code、Codex、opencode、pi、Kimi、DSH、CodeBuddy、Qoder |
| **运行平台** | macOS、Linux、Windows 10+（原生 Windows 已真机验证） |
| **运行环境** | Node.js 20+；每个配置目录仅允许一个 `lark-remote` 实例 |
| **交互方式** | 飞书私聊；每次运行使用一张 CardKit 2.0 卡片实时更新 |
| **代码运行位置** | 本机：通过已配置的 Agent CLI 或本地 DSH Web Host |
| **数据边界** | 飞书凭据保存在本地 `config.yaml`；Agent 输出、命令结果、卡片和工作区元数据（路径、分支/worktree 名称）会发送到飞书 |
| **开源协议** | MIT |

## 适用与不适用场景

**适合：**

- 你是个人开发者，希望从飞书私聊远程指挥 Claude Code、Codex 或其他受支持的 Agent。
- 本机保持开机，且对应 Agent CLI 已完成安装和登录。
- 你希望在一个聊天卡片里查看实时进度、处理审批、浏览文件和控制会话。

**不适合：**

- 你需要多人协作、团队 RBAC、审计日志或群聊机器人。
- 你需要不依赖本地开发机的纯云端托管服务。
- 你准备对生产或共享仓库执行无人值守命令。

![流式卡片演示](docs/images/demo.gif)

> 演示录制于较早版本；bot 界面目前为中文，agent 列表现已包含 DSH / CodeBuddy / Qoder。

> **第一次接触本项目？先看 [docs/zh/getting-started.md](docs/zh/getting-started.md)。**

## 前置条件

- 操作系统：macOS / Linux / Windows 10+（原生 Windows 支持已完成真机验证，行为与 macOS/Linux 对齐）
- Node.js 20+（开发时用 [Bun](https://bun.sh/)）
- 飞书自建应用（二选一）：扫码创建（首次启动终端弹二维码，飞书 App 扫码即自动创建并写入凭据）；或手动在开放平台建应用——开启机器人能力，订阅 `im.message.receive_v1` 和 `card.action.trigger`，订阅方式选「长连接」（WebSocket，无需公网地址），权限至少 `im:message`。
- Claude Code CLI：本地安装并在终端完成一次登录（`claude` → 浏览器 OAuth）。使用其他 agent（codex / opencode / pi / kimi / codebuddy / qoder）同理，先装好对应 CLI；DSH 需本地安装 `dsh` CLI，lark-remote 会在 DSH Web Host 未运行时后台拉起它（默认 `http://127.0.0.1:3080`，lark-remote 退出不影响 DSH）。lark-remote 会读取 DSH 的 `$DSH_HOME/.credentials.yaml`（默认 `~/.dsh/.credentials.yaml`）自动签发短期 cookie，`dsh web` 重启后无需重新复制 token；`agents.dsh.token` 仅作为凭据文件不可用时的 YAML 兜底，不在 `/config` 卡片展示。

## 安装

方式一：npm / npx（无需 clone）：

```bash
npx lark-remote          # 直接运行
# 或全局安装
npm install -g lark-remote
lark-remote
```

方式二：从源码安装：

```bash
git clone https://github.com/bungabungawoda/lark-remote.git
cd lark-remote
bun install
bun run build
bun install -g "$(pwd)"  # 全局安装为 lark-remote 命令（相对路径 `.` 会触发 bun unsafe name bug，须绝对路径）
```

## 配置

首次启动若检测不到飞书凭据：交互式终端会进入扫码创建向导（终端打印二维码，飞书 App 扫码即创建应用并写入凭据，随后继续启动）；非交互环境则在 `~/.lark-remote/config.yaml` 生成模板并退出，填写凭据后重启。完整字段见 [`docs/zh/usage.md`](docs/zh/usage.md)，关键项：

```yaml
feishu:
  appId: cli_xxx
  appSecret: xxx

# 默认 agent：claude | codex | opencode | pi | kimi | dsh | codebuddy | qoder，默认 claude
defaultAgent: claude

claude:
  model: claude-opus-4-8
  effort: medium            # low | medium | high | xhigh | max
  permissionMode: auto  # Claude 官方 --permission-mode：default | acceptEdits | auto | bypassPermissions | manual | dontAsk | plan（`/config` 卡片可切换；auto 为默认：低风险放行、高风险审批）
  stopGraceMs: 5000

logging:
  level: info               # debug | info | warn | error

idle:
  watchdogMinutes: 15       # 0 关闭空闲超时自动停止
```

配置目录可用 `-c` / `--config-dir <path>` 覆盖；不带值的 `-c` 会交互选择本机已有配置目录（列出对应飞书应用名）。Claude settings 路径可用 `--settings <path>` 或 `CLAUDE_SETTINGS_PATH` 环境变量覆盖。

## 运行

```bash
lark-remote                                     # 全局安装 / npx 后直接用
bun run dev                                     # 开发（bun 直跑 TS）
bun run build && node dist/index.js             # 编译后运行

# CLI 参数
lark-remote -c                                  # 交互选择本机已有配置目录（显示飞书应用名）
lark-remote --config-dir ~/.lark-remote-test    # 自定义配置目录（同机多实例）
lark-remote --settings ~/.claude/settings.json  # 指定 Claude 配置文件
```

lark-remote 启动后不在终端输出，运行日志写入 `~/.lark-remote/logs/YYYY-MM-DD/lark-remote-<pid>.log`（按日期轮转，每天一个子目录）。同一 `configDir` 只允许一个 `lark-remote` 实例，重复启动会直接报错并提示已有 pid。连接飞书成功后会向最近私聊用户发送启动通知，包含启动时间和进程号。

每次 agent 运行会创建一张 CardKit 2.0 卡片，并在原地实时更新 thinking、正文和工具摘要。
卡片会读取 JSONL 的 `timestamp`，以本地时间 `YYYY-MM-DD HH:mm` 显示 thinking、正文、tool call/result 和会话历史事件。
结束时卡片明确显示完成、出错、中断或空闲超时；运行中的「⏹ 终止」按钮与 `/stop` 等价。
卡片采用有损滚动摘要，超长历史不会完整保留。
你的原消息上会收到表情回应：处理中先打 `Typing`，结束时按终态补打 `Done`（完成）/ `ERROR`（出错）/ `Alarm`（空闲超时）/ `SHHH`（你主动 `/stop`）；`!` bash 命令结束时固定打 `Done`。

## 命令

| 命令 | 别名 | 行为 |
|------|------|------|
| `/help` | `/h` | 命令列表 |
| `/cd <path>` | - | 切换 agent 工作目录（支持 `~`、绝对/相对路径，清空会话） |
| `/ls [dir\|file]` | - | 弹出目录/文件卡片；点击目录切换，点击 30MB 内文件发送到飞书；条目 >30 时支持翻页与直接输入页码跳转，卡片内可按关键词筛选本层条目。传文件路径时直接列出该文件（可下载） |
| `/download <path>` | `/d` | 直接下载（发送）指定文件到飞书（支持 `~`、绝对/相对路径，上限 30MB） |
| `/ws save\|use\|remove` | - | 命名目录别名管理（`/ws` 默认列出，可按名称/路径关键词筛选） |
| `/resume [agent] [N\|id]` | `/r` | 列出/切换当前目录的 agent session（卡片） |
| `/active` | - | 列出所有正在进行中的 session |
| `/new` | - | 清空当前会话（保留工作目录） |
| `/status` | `/s` | 当前目录、session、模型、进程状态 |
| `/stop` | `/t` | 终止当前 agent 进程（SIGKILL） |
| `/ps` | - | 是否有进程在跑 |
| `/restart` | - | 原地自重启 lark-remote（新进程同 config 接管） |
| `/clone [name]` | - | 复制分身：克隆当前配置到新目录并扫码创建新飞书应用，完成后自动绑定、同步状态并拉起新实例 |
| `/update` | `/u` | 查询 npm 最新版本并自升级（`/update check` 只查不装；`--dev` 源码模式不支持自升级） |
| `/config get\|set` | `/c` | 查改运行时配置（agent-aware 卡片） |
| `/order save\|list\|edit\|alias` | `/o` | 收藏常用指令；`/order edit` 修改指令文本（保留别名/使用统计）；`/order alias` 注册快捷别名（输入 `$name` 展开） |
| `!<cmd>` | - | 执行 bash 命令并流式输出到卡片（绕过串行队列） |
| `/exit` | `/e` | 退出 lark-remote |

直接发非 `/` 开头的消息即转发给当前默认 agent。

**复制分身（`/clone`）**：想在另一个项目/机器目录旁跑一个独立 lark-remote 实例时，发 `/clone 名字` 即可——当前配置目录会被克隆为 `<configDir>-<名字>`（除飞书凭据外全部复制），二维码以图片消息发进私聊引导你扫码创建一个全新飞书应用；扫码成功后自动完成绑定，workspace 别名、常用指令、工作目录与会话状态一并迁移，新实例自动拉起并可直接续聊。也可直接点 `/help` 卡片上的「/clone」按钮。详见 [docs/zh/usage.md](docs/zh/usage.md)。

往飞书私聊发**图片/文件**会自动保存到当前目录的 `.lark-remote-temp/<YYYYMMDDHHmm>/`
（建议把 `.lark-remote-temp/` 加进项目 `.gitignore`），文件绝对路径会自动写入 agent 的 prompt，
因此可以直接让 agent 处理刚保存的文件。更多用法见 [docs/zh/usage.md](docs/zh/usage.md)。

## 安全与数据流

- **凭据留在本地。** 飞书应用凭据保存在 `<configDir>/config.yaml`，切勿提交到仓库；DSH 兜底 token 仅存在于 YAML，不会显示在 `/config` 卡片上。
- **命令在本机执行。** lark-remote 会启动你选择的 Agent CLI（或连接本地 DSH Web Host），文件修改与 shell 命令以当前用户权限运行。
- **发送到飞书的内容。** Agent 输出、命令结果、流式卡片，以及路径、分支名、worktree 名等工作区元数据会发送到你的飞书私聊。
- **仅限单用户私聊。** 请勿在群聊或共享账号中使用；审批提示是人工闸门，不是沙箱，`bypassPermissions` 会跳过闸门。
- 完整安全模型与已知风险见 [SECURITY.md](SECURITY.md)。

## 测试

```bash
bun run test          # vitest（单元/集成测试，全部离线可跑）
bun run typecheck     # tsc --noEmit
bun run lint          # eslint

# 真实飞书 API 集成测试（默认跳过，需要 ~/.lark-remote-test 下的有效凭据）
FEISHU_LIVE_TEST=1 bun run test tests/feishu-live/feishu-card-form-error.test.ts
FEISHU_LIVE_TEST=1 bun run test tests/feishu-live/feishu-reaction-emoji-live.test.ts
```

## 文档

按任务选择入口：

- **第一次使用：** [入门指南](docs/zh/getting-started.md) —— 前置条件、扫码创建应用、发送第一条消息与排障。
- **日常使用：** [使用指南](docs/zh/usage.md) —— 安装、配置、完整命令与工作流示例。
- **配置相关：** [Codex 配置卡片指南](docs/zh/guides/codex-config.md) 与 [新增 Agent 接入模板](docs/zh/guides/add-new-agent.md)。
- **架构设计：** [运行原理](docs/zh/architecture/how-it-works.md)、[整体设计](docs/zh/architecture/design.md)、[单卡流式架构](docs/zh/architecture/streaming-card.md)、[Git 感知](docs/zh/architecture/git-awareness.md)、[Token 用量口径](docs/zh/architecture/token-usage-scope.md) 与 [CardKit 2.0 布局指南](docs/zh/cardkit-layout.md)。
- **完整索引：** [docs/](docs/README.md)（中英文文档入口）。
- **外部参考：** [飞书 CardKit 2.0 组件文档](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview)。

> 本包为纯 CLI 工具，不提供编程 API。

## 致谢

本项目受到了 [lark-coding-agent-bridge](https://github.com/zarazhangrui/lark-coding-agent-bridge) 的启发，感谢该项目展示了飞书与本地 Coding Agent 桥接的可行性。

## License

[MIT](LICENSE) © bungabungawoda
