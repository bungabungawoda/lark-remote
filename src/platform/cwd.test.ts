import { describe, it, expect } from 'vitest';
import { resolveUsableCwd } from './cwd.js';

const home = (): string => '/home/u';

describe('resolveUsableCwd（spawn 缺省 cwd 兜底）', () => {
  it('cwd 仍可解析时原样返回', () => {
    expect(resolveUsableCwd({ getCwd: () => '/work', isDirectory: () => true, home })).toBe(
      '/work',
    );
  });

  it('process.cwd() 抛错（cwd 被删）时回退 home', () => {
    const deps = {
      getCwd: () => {
        throw new Error('ENOENT: uv_cwd');
      },
      isDirectory: () => true,
      home,
    };
    expect(resolveUsableCwd(deps)).toBe('/home/u');
  });

  it('cwd 路径已不是目录时回退 home', () => {
    expect(resolveUsableCwd({ getCwd: () => '/gone', isDirectory: () => false, home })).toBe(
      '/home/u',
    );
  });

  it('stat 抛错时回退 home', () => {
    const deps = {
      getCwd: () => '/gone',
      isDirectory: () => {
        throw new Error('ENOENT');
      },
      home,
    };
    expect(resolveUsableCwd(deps)).toBe('/home/u');
  });
});
