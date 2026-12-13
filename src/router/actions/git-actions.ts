// Run 卡「切换 worktree」动作：只做 /cd 的快捷方式，不执行任何写 Git 命令。
import path from 'node:path';
import type { CommandRouter } from '../index.js';
import { resolveDirectory } from '../path-validation.js';
import type { CardActionPayload, CardActionResponse } from './shared.js';
import * as commandActions from './command-actions.js';
import type { CommandContext } from '../../bridge/index.js';
import { sameGitPath } from '../../git/index.js';

export async function handleGitUseWorktree(
  host: CommandRouter,
  value: CardActionPayload,
  ctx: CommandContext,
): Promise<CardActionResponse | void> {
  const target = value.path;
  if (!target) {
    await host.bridge.sendResult({ text: '卡片 payload 缺少 path' }, ctx);
    return;
  }
  const cwd = host.sessionStore.getCwd(ctx.userId);
  if (!cwd) {
    await host.bridge.sendResult({ text: '请先使用 /cd <path> 设置工作目录' }, ctx);
    return;
  }
  const resolvedTarget = path.resolve(target);
  const resolution = resolveDirectory(resolvedTarget);
  if (!resolution.ok) {
    await host.bridge.sendResult({ text: `worktree 路径无效: ${resolvedTarget}` }, ctx);
    return;
  }

  const state = await host.bridge.git.state(cwd);
  const known = state.worktrees.some(
    (worktree) => !worktree.prunable && sameGitPath(worktree.path, resolution.canonical),
  );
  if (!known) {
    await host.bridge.sendResult(
      { text: `worktree 不在当前仓库清单中或已失效: ${resolvedTarget}` },
      ctx,
    );
    return;
  }

  const result = commandActions.switchCwdAndNotify(host, ctx.userId, resolution.canonical, ctx);
  await host.bridge.sendResult(result, ctx);
  return { toast: { type: 'success', content: '已切换 worktree' } };
}
