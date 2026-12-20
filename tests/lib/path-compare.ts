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
