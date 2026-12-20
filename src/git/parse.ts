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

export interface GitLineChanges {
  additions: number;
  deletions: number;
}

export interface GitSnapshot {
  worktreeRoot: string;
  gitDir: string;
  commonDir: string;
  linkedWorktree: boolean;
  branch: GitBranchInfo;
  changes: GitChanges;
  /** 仅在工作树改动可完整统计时存在；二进制、冲突等不可计条目会使其缺席。 */
  lineChanges?: GitLineChanges;
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';
  observedAt: number;
}

export interface GitState {
  snapshot: GitSnapshot | null;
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

/**
 * 解析 `git diff --numstat -z`。
 *
 * 二进制记录与不完整输出返回 null，避免把“不可统计”显示成零行变更。
 */
export function parseNumstat(text: string): GitLineChanges | null {
  let additions = 0;
  let deletions = 0;
  const fields = text.split('\0');
  for (let index = 0; index < fields.length; index += 1) {
    const record = fields[index];
    if (record === '') continue;
    const firstTab = record.indexOf('\t');
    const secondTab = record.indexOf('\t', firstTab + 1);
    if (firstTab < 0 || secondTab < 0) return null;
    const rawAdditions = record.slice(0, firstTab);
    const rawDeletions = record.slice(firstTab + 1, secondTab);
    const pathPart = record.slice(secondTab + 1);
    if (!/^\d+$/u.test(rawAdditions) || !/^\d+$/u.test(rawDeletions)) return null;
    additions += Number(rawAdditions);
    deletions += Number(rawDeletions);
    if (pathPart === '') {
      if (index + 2 >= fields.length || fields[index + 1] === '' || fields[index + 2] === '') {
        return null;
      }
      index += 2;
    }
  }
  return { additions, deletions };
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
  worktreeRoot: string;
  gitDir: string;
  commonDir: string;
} | null {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length < 3) return null;
  return { worktreeRoot: lines[0], gitDir: lines[1], commonDir: lines[2] };
}
