/** 测试用路径等价比较：抹平 Windows 8.3 短名、分隔符与大小写差异。 */
import { isWin32 } from '../../src/platform/select.js';
import { canonicalGitPath } from '../../src/git/parse.js';

export function canonicalComparePath(value: string): string {
  const slashed = canonicalGitPath(value).replace(/\\/gu, '/');
  return isWin32() ? slashed.toLowerCase() : slashed;
}

export function samePathLoose(a: string, b: string): boolean {
  return canonicalComparePath(a) === canonicalComparePath(b);
}

/** 文本里是否含某个路径（两边都抹平分隔符与大小写；用于卡片 JSON 断言）。 */
export function containsPathLoose(haystack: string, needle: string): boolean {
  const normalize = (value: string): string => {
    const slashed = value.replace(/\\/gu, '/');
    return isWin32() ? slashed.toLowerCase() : slashed;
  };
  const normalizedHaystack = normalize(haystack);
  const candidates = new Set([needle]);
  // Windows 8.3 短名（RUNNER~1）与长名指向同一目录；卡片里通常是长名。
  candidates.add(canonicalGitPath(needle));
  return [...candidates].some((candidate) => normalizedHaystack.includes(normalize(candidate)));
}
