/** Git 只读观测的纯解析器：不跑命令、不碰文件系统，输入是 porcelain 文本。 */
import fs from 'node:fs';
import path from 'node:path';
import { isWin32 } from '../platform/select.js';

export type GitError = 'not-a-repo' | 'timeout' | 'unavailable';

export interface GitBranchInfo {
  kind: 'branch' | 'detached' | 'unborn';
  /** 分支名；detached 时为 'detached'。 */
  name: string;
  /** 7 位 HEAD；unborn 为空串。 */
  headShort: string;
  upstream?: string;
  ahead: number;
  behind: number;
}

export interface GitChanges {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
}

export interface GitSnapshot {
  cwd: string;
  repoRoot: string;
  gitDir: string;
  commonDir: string;
  linkedWorktree: boolean;
  worktreeName: string;
  branch: GitBranchInfo;
  changes: GitChanges;
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  observedAt: number;
}

export interface WorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked?: string;
  prunable?: string;
  current: boolean;
}

export interface GitState {
  snapshot: GitSnapshot | null;
  worktrees: WorktreeInfo[];
  worktreesObservedAt?: number;
  error?: GitError;
}

/** 路径等价判断：Git 输出、用户输入与 realpath 可能长短名/分隔符不一致。 */
export function canonicalGitPath(value: string): string {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
}

export function sameGitPath(a: string, b: string): boolean {
  const left = canonicalGitPath(a);
  const right = canonicalGitPath(b);
  return isWin32() ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** 去掉控制字符，避免分支名/路径把卡片排版打断。 */
export function sanitizeLabel(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) out += ch;
  }
  return out.trim();
}

/**
 * 解析 porcelain v2 的 status 输出。
 *
 * 计数口径：`1`/`2` 行的 XY 分别记 staged/unstaged；`u` 记 conflicted；
 * `?` 记 untracked；`!`（ignored）不计数。
 */
export function parseStatusV2(text: string): {
  branch: GitBranchInfo;
  changes: GitChanges;
} {
  let oid = '';
  let head = '';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  let conflicted = 0;

  for (const rawLine of text.split(/\r?\n/u)) {
    if (rawLine === '') continue;
    if (rawLine.startsWith('# ')) {
      const [key, ...rest] = rawLine.slice(2).split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') oid = value;
      else if (key === 'branch.head') head = value;
      else if (key === 'branch.upstream') upstream = value;
      else if (key === 'branch.ab') {
        const match = /^\+(\d+)\s+-(\d+)$/u.exec(value.trim());
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    if (rawLine.startsWith('1 ') || rawLine.startsWith('2 ')) {
      const xy = rawLine.split(' ')[1] ?? '..';
      if (xy[0] && xy[0] !== '.') staged += 1;
      if (xy[1] && xy[1] !== '.') unstaged += 1;
      continue;
    }
    if (rawLine.startsWith('u ')) {
      conflicted += 1;
      continue;
    }
    if (rawLine.startsWith('? ')) {
      untracked += 1;
    }
  }

  const branch = buildBranchInfo(oid, head, upstream, ahead, behind);
  return { branch, changes: { staged, unstaged, untracked, conflicted } };
}

function buildBranchInfo(
  oid: string,
  head: string,
  upstream: string | undefined,
  ahead: number,
  behind: number,
): GitBranchInfo {
  const headShort = /^[0-9a-f]{7,}$/iu.test(oid) ? oid.slice(0, 7) : '';
  const base = {
    headShort,
    upstream: upstream ? sanitizeLabel(upstream) : undefined,
    ahead,
    behind,
  };
  if (head === '(detached)') {
    return { kind: 'detached', name: 'detached', ...base };
  }
  if (oid === '(initial)') {
    return { kind: 'unborn', name: sanitizeLabel(head), headShort: '', ahead, behind };
  }
  return { kind: 'branch', name: sanitizeLabel(head), ...base };
}

/** `git rev-parse --show-toplevel --absolute-git-dir --git-common-dir` 的三行输出。 */
export function parseRevParse(text: string): {
  repoRoot: string;
  gitDir: string;
  commonDir: string;
} | null {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length < 3) return null;
  return { repoRoot: lines[0], gitDir: lines[1], commonDir: lines[2] };
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value);
  return isWin32() ? resolved.toLowerCase() : resolved;
}

/** `git worktree list --porcelain` 的解析；current 按传入的 cwd 标记。 */
export function parseWorktreeList(text: string, currentPath: string): WorktreeInfo[] {
  const current = normalizeForCompare(currentPath);
  const worktrees: WorktreeInfo[] = [];
  let block: WorktreeInfo | null = null;

  const flush = (): void => {
    if (!block) return;
    block.current = normalizeForCompare(block.path) === current;
    worktrees.push(block);
    block = null;
  };

  for (const rawLine of text.split(/\r?\n/u)) {
    if (rawLine === '') {
      flush();
      continue;
    }
    const space = rawLine.indexOf(' ');
    const key = space === -1 ? rawLine : rawLine.slice(0, space);
    const value = space === -1 ? '' : rawLine.slice(space + 1);
    if (key === 'worktree') {
      flush();
      block = { path: value, detached: false, bare: false, current: false };
      continue;
    }
    if (!block) continue;
    if (key === 'HEAD') block.head = value.slice(0, 7);
    else if (key === 'branch') block.branch = sanitizeLabel(value.replace(/^refs\/heads\//u, ''));
    else if (key === 'detached') block.detached = true;
    else if (key === 'bare') block.bare = true;
    else if (key === 'locked') block.locked = sanitizeLabel(value) || 'locked';
    else if (key === 'prunable') block.prunable = sanitizeLabel(value) || 'prunable';
  }
  flush();
  return worktrees;
}
