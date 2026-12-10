/** Agent 名单单源（运行时数组 + 类型同源，二者不可能漂移）。 */
export const AGENT_KINDS = [
  'claude',
  'codex',
  'opencode',
  'pi',
  'kimi',
  'dsh',
  'codebuddy',
  'qoder',
] as const;

export type AgentKind = (typeof AGENT_KINDS)[number];

/** 用户可见 agent 显示名单源：启动注册与无 registry 的回退路径共用。 */
export const AGENT_DISPLAY_NAMES: Record<AgentKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'Opencode',
  pi: 'Pi',
  kimi: 'Kimi',
  dsh: 'DSH',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder',
};

/** 任意输入（卡片 payload / 命令行参数）是否是一个已知 agent 名。 */
export function isAgentKind(value: unknown): value is AgentKind {
  return AGENT_KINDS.includes(value as AgentKind);
}

/** 解析用户给出的 agent 名，未知/缺省时回退 `fallback`。 */
export function resolveAgentKind(value: unknown, fallback: AgentKind): AgentKind {
  return isAgentKind(value) ? value : fallback;
}
