/**
 * 入口装配线的源码级守卫（单文件收口）。
 *
 * 这些契约都发生在 main() 的不可注入接线处（进程级异常处理器、ConfigDir 派生
 * 路径），无法用行为测试覆盖，只能钉源码形态。agent 工厂的字段映射与 cwd 透传
 * 已抽到 `src/wiring/runners.ts`，由 `src/wiring/runners.test.ts` 行为覆盖。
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

describe('index.ts CommandRouter 的 ordersPath', () => {
  it('ordersPath 必须由 configDir 派生（缺省会回落到 ~/.lark-remote/orders.json）', () => {
    expect(
      indexSource,
      'index.ts must pass ordersPath: path.join(configDir, "orders.json") to CommandRouter',
    ).toMatch(/ordersPath\s*:\s*path\.join\s*\(\s*configDir\s*,\s*["']orders\.json["']\s*\)/);
  });
});
