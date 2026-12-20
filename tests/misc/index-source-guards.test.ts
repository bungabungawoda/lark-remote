/**
 * 入口装配线的源码级守卫（单文件收口）。
 *
 * 这些契约都发生在 main() 的不可注入接线处（进程级异常处理器），无法用行为测试
 * 覆盖，只能钉源码形态。ConfigDir 派生路径已抽成纯函数并由行为测试覆盖；agent
 * 工厂的字段映射与 cwd 透传也已由 `src/wiring/runners.test.ts` 覆盖。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const indexSource = fs.readFileSync(path.join(import.meta.dirname, '../../src/index.ts'), 'utf-8');

describe('index.ts 全局异常处理器', () => {
  it('注册 uncaughtException 处理器', () => {
    expect(indexSource).toMatch(/process\.on\(['"]uncaughtException['"]/);
  });

  it('注册 unhandledRejection 处理器', () => {
    expect(indexSource).toMatch(/process\.on\(['"]unhandledRejection['"]/);
  });
});
