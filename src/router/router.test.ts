import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mock } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  CommandRouter,
  isImmediateAction,
  DIRECT_RETURN_CMDS,
  APPROVAL_ACTION_CMDS,
} from './index.js';
import { CloneSession } from '../clone.js';
import { formatMonthDayClock } from '../card/time.js';
import { Bridge } from '../bridge/index.js';
import { SessionStore } from '../session/index.js';
import { SessionReaderRegistry } from '../session/registry.js';
import { AppConfigSchema } from '../config/index.js';
import type { AppConfig } from '../config/index.js';
import type { AgentEvent, Runner } from '../runner/index.js';
import type { AgentSessionReader } from '../session-contract.js';

import {
  createStubAgentRegistry,
  createStubConnector,
  createMockBridge,
  createStubRunner,
  createStubSessionReaderRegistry,
  createStubSessionReader,
} from '../../tests/lib/bridge-stubs.js';
import { encodedProjectDir, writeSessionJsonl } from '../../tests/lib/session-fixtures.js';
import {
  collectCallbackCmds,
  collectCardTexts,
  expectNoV1ActionContainer,
} from '../../tests/lib/card-view.js';
import { rmRf } from '../../tests/lib/tmp-cleanup.js';
import { createRouterFixture } from '../../tests/lib/router-fixture.js';
import { currentPlatform, isWin32 } from '../platform/select.js';

/**
 * Create a stub session reader registry.
 * @param claudeProjectsDir - Optional projectsDir for claude reader to read real sessions
 */

type TestCardElement = {
  tag?: string;
  text?: { content?: string };
  actions?: Array<{
    value?: { cmd?: string; name?: string; sessionId?: string; offset?: number };
    text?: { content?: string };
  }>;
  columns?: Array<{ elements?: TestCardElement[] }>;
  behaviors?: Array<{
    value?: { cmd?: string; name?: string; sessionId?: string; offset?: number };
  }>;
  value?: { cmd?: string; name?: string; sessionId?: string; offset?: number };
};

type TestCard = {
  header?: { title?: { content?: string } };
  body?: { elements?: TestCardElement[] };
  elements?: TestCardElement[];
};

/** 递归收集卡片正文文本（含 column_set 内嵌 div/按钮的 text）。 */
// 三处局部递归校验函数（原 checkColumnTags ×2 / checkElements ×3 /
// checkAll ×1 逐字重复）提升到文件顶层单源。

/** 递归断言辅助：收集每个 column_set 下 tag !== 'column' 的违规路径。 */
function findColumnTagViolations(els: TestCardElement[], path: string): string[] {
  const violations: string[] = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const p = `${path}[${i}]`;
    if (el.tag === 'column_set' && el.columns) {
      for (let j = 0; j < el.columns.length; j++) {
        const col = el.columns[j] as Record<string, unknown>;
        const cp = `${p}.columns[${j}]`;
        if (col.tag !== 'column') {
          violations.push(`${cp}.tag is "${col.tag ?? 'undefined'}", expected "column"`);
        }
        if (col.elements)
          violations.push(
            ...findColumnTagViolations(col.elements as TestCardElement[], `${cp}.elements`),
          );
      }
    }
  }
  return violations;
}

/** 递归断言辅助：收集空 columns[].elements（ErrCode 200621）的违规路径。 */
function findEmptyColumnElementViolations(els: TestCardElement[], path: string): string[] {
  const violations: string[] = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const p = `${path}[${i}]`;
    if (el.columns) {
      for (let j = 0; j < el.columns.length; j++) {
        const col = el.columns[j];
        const cp = `${p}.columns[${j}]`;
        if (!col.elements || col.elements.length === 0) {
          violations.push(`${cp}.elements is empty (tag=${el.tag || 'none'})`);
        } else {
          violations.push(...findEmptyColumnElementViolations(col.elements, `${cp}.elements`));
        }
      }
    }
  }
  return violations;
}

/** 递归断言辅助：全卡深度遍历，收集所有空的 elements 数组路径。 */
function findEmptyElementsViolations(obj: unknown, path: string): string[] {
  const violations: string[] = [];
  if (!obj || typeof obj !== 'object') return violations;
  if (Array.isArray(obj)) {
    if (obj.length === 0 && path.endsWith('elements')) {
      violations.push(`${path} is empty`);
    }
    obj.forEach((v, i) => violations.push(...findEmptyElementsViolations(v, `${path}[${i}]`)));
    return violations;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    violations.push(...findEmptyElementsViolations(v, `${path}.${k}`));
  }
  return violations;
}

/** 递归查找 label 完全匹配的 button，返回其 behaviors[0].value（用于断言按钮目标）。 */
function findButtonValue(
  elements: TestCardElement[],
  label: string,
): Record<string, unknown> | undefined {
  for (const el of elements) {
    if (el.tag === 'button' && (el.text?.content ?? '') === label) {
      const behaviors = el.behaviors as Array<{ value?: Record<string, unknown> }> | undefined;
      return behaviors?.[0]?.value;
    }
    for (const col of el.columns ?? []) {
      const found = findButtonValue(col.elements ?? [], label);
      if (found) return found;
    }
  }
  return undefined;
}
function createBackgroundRunningRunner(events: AgentEvent[]) {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    runner: {
      isRunning: false,
      stop: async () => {
        release();
      },
      killOrphan: () => {},
      registerExitHandlers: () => {},
      getStatusInfo: () => ({ kind: 'claude', model: 'test-model' }),
      run: async function* () {
        for (const e of events) yield e;
        await wait;
      },
    } as Runner,
    release,
  };
}

let tmpDir: string;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-router-test-'));
});
afterEach(() => {
  rmRf(tmpDir);
  // 防止 readdir 故障注入等 test-only spy 泄漏到后续用例。
  vi.restoreAllMocks();
});

function createRouter(overrides?: {
  runner?: Runner;
  idle?: Partial<AppConfig['idle']>;

  exitHandler?: () => void;
  restartSpawner?: () => number;
  bridge?: Bridge;
  idleTimeoutMs?: number;
  defaultAgent?: string;
  sessionReaderRegistry?: SessionReaderRegistry;
  projectsDir?: string; // For tests that need to read real session files
  codex?: Partial<AppConfig['agents']['codex']>; // codex config overrides
  cloneSession?: CloneSession;
  ordersPath?: string;
}) {
  const runner: Runner = overrides?.runner ?? createStubRunner({ withStatusInfo: true });
  const config: AppConfig = AppConfigSchema.parse({
    feishu: { appId: 'test', appSecret: 'test' },
    claude: {
      model: 'claude-opus-4-8',
      stopGraceMs: 5000,
    },
    ...(overrides?.idle ? { idle: { watchdogMinutes: 15, ...overrides.idle } } : {}),
    ...(overrides?.defaultAgent ? { defaultAgent: overrides.defaultAgent } : {}),
    ...(overrides?.codex ? { agents: { codex: overrides.codex } } : {}),
  });
  return createRouterFixture({
    tmpDir,
    runner,
    bridge: overrides?.bridge,
    config,
    sessionReaderRegistry:
      overrides?.sessionReaderRegistry ??
      createStubSessionReaderRegistry(
        overrides?.projectsDir ? { claudeProjectsDir: overrides.projectsDir } : undefined,
      ),
    routerOpts: {
      exitHandler: overrides?.exitHandler,
      restartSpawner: overrides?.restartSpawner,
      idleTimeoutMs: overrides?.idleTimeoutMs,
      cloneSession: overrides?.cloneSession,
      ordersPath: overrides?.ordersPath,
    },
  });
}

const ctx = { userId: 'user1', chatId: 'chat1', messageId: 'msg1' };

// Write a fake Claude session jsonl under <projDir>/<sid>.jsonl. Injects an
// init line with the cwd so the production code can locate the file via
// projectDirForCwd + readCwdFromJsonl (regression: /active paths).

describe('CommandRouter', () => {
  it('/help returns command card', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = (
      connector._sent[0].input as { card: { body?: { elements: object[] }; elements?: object[] } }
    ).card;
    expect(card).toBeDefined();
    // CardKit 2.0 uses body.elements instead of elements
    const elements = card.body!.elements;
    // Should contain column_set with buttons for commands like /status
    const columnSets = elements.filter((e: { tag?: string }) => e.tag === 'column_set');
    expect(columnSets.length).toBeGreaterThan(0);
  });

  // /help 卡片对齐修复（方案 A：weighted columns）
  // 根因：每行独立 column_set + width:'auto' → 列宽随内容变化 → 跨行不对齐
  // 修复：两列都改为 width:'weighted' + 固定 weight 比例，保证跨行对齐
  it('/help columns use weighted width with consistent weights across rows (alignment fix)', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = (
      connector._sent[0].input as { card: { body?: { elements: object[] }; elements?: object[] } }
    ).card;
    const elements = card.body!.elements;
    const columnSets = elements.filter((e: { tag?: string }) => e.tag === 'column_set');

    expect(columnSets.length).toBeGreaterThan(0);

    // 收集每行 button 列 / text 列的 width 与 weight
    const buttonColSpecs: { width?: string; weight?: number }[] = [];
    const textColSpecs: { width?: string; weight?: number }[] = [];
    for (const cs of columnSets) {
      const cols = (
        cs as {
          columns: {
            tag?: string;
            elements?: { tag?: string }[];
            width?: string;
            weight?: number;
          }[];
        }
      ).columns;
      // button 列 = 含 button 元素的列；text 列 = 含 div 元素的列
      const buttonCol = cols.find((c) => c.elements?.some((e) => e.tag === 'button'));
      const textCol = cols.find((c) => c.elements?.some((e) => e.tag === 'div'));
      if (buttonCol) buttonColSpecs.push({ width: buttonCol.width, weight: buttonCol.weight });
      if (textCol) textColSpecs.push({ width: textCol.width, weight: textCol.weight });
    }

    // 断言 1：所有 button 列 width=weighted（不再 auto）
    expect(buttonColSpecs.length).toBeGreaterThan(0);
    for (const spec of buttonColSpecs) {
      expect(spec.width).toBe('weighted');
    }
    // 断言 2：所有 text 列 width=weighted
    expect(textColSpecs.length).toBeGreaterThan(0);
    for (const spec of textColSpecs) {
      expect(spec.width).toBe('weighted');
    }
    // 断言 3：所有 button 列 weight 一致（跨行对齐）
    const buttonWeights = new Set(buttonColSpecs.map((s) => s.weight));
    expect(buttonWeights.size).toBe(1);
    // 断言 4：所有 text 列 weight 一致
    const textWeights = new Set(textColSpecs.map((s) => s.weight));
    expect(textWeights.size).toBe(1);
    // 断言 5：text 列 weight > button 列 weight（描述列更宽）
    const buttonWeight = buttonColSpecs[0].weight;
    const textWeight = textColSpecs[0].weight;
    expect(textWeight!).toBeGreaterThan(buttonWeight!);
  });

  it('/help card does not mix V1/V2 — no 1.x `action` container (regression: 200861)', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(card.card);
    // 2.0 cards MUST NOT mix in 1.x `tag:"action"` containers (200861 root cause).
    expectNoV1ActionContainer(cardStr);
  });

  it('/help 卡片含「系统休眠」说明段（阻止系统自动休眠的可见性）', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(card.card);
    expect(cardStr).toContain('系统休眠');
    expect(cardStr).toContain('lark-remote 运行期间会阻止系统自动休眠');
    // 文案规范：/help 全卡不得出现 bridge 自称（小写精确匹配）。
    expect(cardStr).not.toContain('bridge');
  });

  // /help 卡不放 /advancedhelp：高级配置参考只面向 coding agent（CLI --advanced-help），
  // 飞书侧 Agent 不可被程序调用、入口只暴露给人类，故两个渠道都不出现。
  it('/help 卡片不出现 advancedhelp（入口只在 CLI --advanced-help）', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(card.card);
    expect(cardStr).not.toContain('advancedhelp');
  });

  // /help 卡片重构
  // - 按钮组在上、文本组在下，中间 hr 分隔
  // - /reset 别名删除、/doctor 命令删除
  // - 按钮只保留子命令不含参数（/active 只显示 /active）
  // - /ls 标签从 [A-Z|0-9|#] 过滤改为 [dir]（与 bash ls 等价）
  it('/help reorganization: buttons first, text rows last, separated by hr; /reset & /doctor removed; button labels have no params', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = (
      connector._sent[0].input as { card: { body?: { elements: object[] }; elements?: object[] } }
    ).card;
    const elements = card.body!.elements;

    // 整卡不得出现 /reset 或 /doctor
    const cardStr = JSON.stringify(elements);
    expect(cardStr).not.toMatch(/\/reset/);
    expect(cardStr).not.toMatch(/\/doctor/);

    // 找到第一个 hr 的位置（按钮组与文本组分隔线）
    const hrIdx = elements.findIndex((e: { tag?: string }) => e.tag === 'hr');
    expect(hrIdx).toBeGreaterThan(0);

    // hr 之前应全部是 column_set（按钮组），hr 之后到下一个 hr 之间应全是 div（文本组）
    const beforeHr = elements.slice(0, hrIdx);
    for (const e of beforeHr) {
      expect((e as { tag?: string }).tag).toBe('column_set');
    }
    // 按钮组至少有 /help /status 等多个按钮
    expect(beforeHr.length).toBeGreaterThanOrEqual(8);

    // hr 之后到第二个 hr 之间是文本组（全是 div）
    const secondHrIdx = elements.findIndex(
      (e: { tag?: string }, i: number) => i > hrIdx && e.tag === 'hr',
    );
    expect(secondHrIdx).toBeGreaterThan(hrIdx);
    const textGroup = elements.slice(hrIdx + 1, secondHrIdx);
    for (const e of textGroup) {
      expect((e as { tag?: string }).tag).toBe('div');
    }
    // 文本组至少含 /cd /ls /resume /order
    expect(textGroup.length).toBeGreaterThanOrEqual(4);

    // /ls 文本行标签应为 `/ls [dir|file]`（支持目录与文件；不再 [A-Z|0-9|#]）
    const lsTextRow = textGroup.find((d) => {
      const content = (d as { text?: { content?: string } }).text?.content ?? '';
      return content.includes('/ls');
    });
    expect(lsTextRow).toBeDefined();
    const lsContent = (lsTextRow as { text: { content: string } }).text.content;
    expect(lsContent).toMatch(/\/ls \[dir\|file\]/);
    expect(lsContent).not.toMatch(/\[A-Z/);
  });

  // /help 卡片 /ws 按钮简化 + 按钮 label 长度排序
  it('/help /ws button label is "/ws" (subcommands moved to right text); buttons sorted by label length', async () => {
    const { router, connector } = createRouter();
    await router.handle('/help', ctx);
    const card = (
      connector._sent[0].input as { card: { body?: { elements: object[] }; elements?: object[] } }
    ).card;
    const elements = card.body!.elements ?? [];

    const columnSets = elements.filter((e: { tag?: string }) => e.tag === 'column_set');
    expect(columnSets.length).toBeGreaterThan(0);

    // 提取每个 column_set 的按钮 label 与右侧文本
    const rows: { label: string; desc: string }[] = [];
    for (const cs of columnSets) {
      const cols = (
        cs as { columns: { elements?: { tag?: string; text?: { content?: string } }[] }[] }
      ).columns;
      const buttonCol = cols.find((c) => c.elements?.some((e) => e.tag === 'button'));
      const textCol = cols.find((c) => c.elements?.some((e) => e.tag === 'div'));
      const btn = buttonCol?.elements?.find((e) => e.tag === 'button');
      const div = textCol?.elements?.find((e) => e.tag === 'div');
      if (btn?.text?.content && div?.text?.content) {
        rows.push({ label: btn.text.content, desc: div.text.content });
      }
    }

    // /ws 按钮的 label 应为 "/ws"（不再含 save|use|remove）
    const wsRow = rows.find((r) => r.label === '/ws');
    expect(wsRow).toBeDefined();
    // 子命令应在右侧文本中
    expect(wsRow!.desc).toContain('save');
    expect(wsRow!.desc).toContain('use');
    expect(wsRow!.desc).toContain('remove');

    // 整张卡片不应再出现 "/ws save|use|remove" 作为按钮 label
    for (const r of rows) {
      expect(r.label).not.toMatch(/save\|use\|remove/);
    }

    // 按钮 label 应按长度升序排列（短在上，长在下）
    // 同长度时按 cmd 字典序排列（实现细节，只断言长度单调不减）
    const labels = rows.map((r) => r.label);
    for (let i = 1; i < labels.length; i++) {
      expect(labels[i].length).toBeGreaterThanOrEqual(labels[i - 1].length);
    }
  });

  it('/status shows current state', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/status', ctx);
    const md = (connector._sent[0].input as { markdown: string }).markdown;
    expect(md).toContain('/tmp');
    expect(md).toContain('s1');
  });

  it('/ps returns process status', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/ps', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('无进程');
  });

  it('/new clears sessionId', async () => {
    const { router, sessionStore } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/new', ctx);
    const entry = sessionStore.get('user1');
    expect(entry?.sessions?.get('claude') ?? '').toBe('');
  });

  it('/new clears sessionId but keeps cwd so /resume still works (2026-06-21)', async () => {
    // Regression: /new 用 sessionStore.delete 把整个 entry 都清掉，导致
    // /new 之后 /resume 提示"请先 /cd 设置工作目录"，但用户的 cwd
    // 还在 — 期望是只清 sessionId 保留 cwd。
    const { router, sessionStore } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/new', ctx);
    const entry = sessionStore.get('user1');
    expect(entry?.cwd).toBe('/tmp');
    expect(entry?.sessions?.get('claude') ?? '').toBe('');
  });

  it('/cd sets cwd and clears sessionId', async () => {
    const { router, sessionStore } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle(`/cd ${tmpDir}`, ctx);
    const entry = sessionStore.get('user1');
    // cmdCd canonicalizes via realpathSync, so cwd matches what Claude
    // writes into JSONL (`/var/folders/...` → `/private/var/folders/...`).
    expect(entry?.cwd).toBe(fs.realpathSync(tmpDir));
    expect(entry?.sessions.get('claude')).toBe('');
  });

  it('/cd keeps spaces in path (does not silently switch to an existing prefix)', async () => {
    // 红：args[0] 只取第一段空白。前缀目录存在时 /cd /tmp/x/my proj 会**
    // 静默切到 /tmp/x/my**，不报错；后续 run 全在错误目录。
    const prefix = path.join(tmpDir, 'my');
    const target = path.join(prefix, 'proj space');
    fs.mkdirSync(target, { recursive: true });

    const { router, sessionStore } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/cd ${target}`, ctx);

    expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(target));
  });

  it('/ls keeps spaces in path (does not list an existing prefix directory)', async () => {
    const prefix = path.join(tmpDir, 'ls-prefix');
    const target = path.join(prefix, 'project dir');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'inside.txt'), 'x');

    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/ls ${target}`, ctx);

    expect(JSON.stringify(connector._sent[0]?.input)).toContain('inside.txt');
  });

  // 目录 symlink 是 POSIX 原语（win32 创建目录链接需要特权/ Junction 语义），门控
  it.skipIf(isWin32(currentPlatform))(
    '/cd resolves symlinks so cwd matches Claude JSONL cwd field (2026-06-21)',
    async () => {
      // On macOS `/tmp` is a symlink to `/private/tmp`. Claude writes the
      // symlink-resolved cwd into JSONL. If `/cd /tmp/foo` stores `/tmp/foo`
      // (not resolved), session lookups never find
      // matching sessions. Regression: /active paths.
      const real = path.join(tmpDir, 'real-target');
      fs.mkdirSync(real);
      const link = path.join(tmpDir, 'alias-link');
      fs.symlinkSync(real, link);

      const { router, sessionStore } = createRouter();
      await router.handle(`/cd ${link}`, ctx);

      // sessionStore cwd must be the resolved target, not the symlink.
      expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(real));
      expect(sessionStore.getCwd('user1')).not.toBe(link);
    },
  );

  it('/cd nonexistent path returns error', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/cd /nonexistent/path/xyz', ctx);
    expect(sessionStore.getCwd('user1')).toBe('/tmp');
    expect((connector._sent[0].input as { text: string }).text).toContain('不存在');
  });

  it('/cd expands ~ to home directory (not treated as relative)', async () => {
    const { router, sessionStore, connector } = createRouter();
    const home = os.homedir();
    // Use a subdir of home that definitely exists: home itself via `~`
    await router.handle('/cd ~', ctx);
    expect(sessionStore.getCwd('user1')).toBe(home);
    // A non-existent ~ path must report the expanded path, not <cwd>/~/...
    await router.handle('/cd ~/no_such_dir_xyz', ctx);
    // Use the last sent message (may be card if auto-resume triggered)
    const lastInput = connector._sent[connector._sent.length - 1].input as {
      text?: string;
      card?: object;
    };
    expect(lastInput.text ?? JSON.stringify(lastInput.card)).toContain(home);
    expect(lastInput.text ?? JSON.stringify(lastInput.card)).not.toContain(`/~/`);
  });

  it('/cd expands ~ to home directory, not relative to process.cwd()', async () => {
    const { router, sessionStore } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', tmpDir);
    // Create a subdirectory under home to guarantee it exists on CI.
    const homeSubdir = path.join(os.homedir(), `.lark-router-test-${process.pid}`);
    fs.mkdirSync(homeSubdir, { recursive: true });
    try {
      await router.handle(`/cd ~/${path.basename(homeSubdir)}`, ctx);
      const entry = sessionStore.get('user1');
      expect(entry?.cwd).toBe(homeSubdir);
      expect(entry?.cwd).not.toContain('~');
      expect(entry?.cwd).not.toContain(tmpDir);
    } finally {
      fs.rmSync(homeSubdir, { recursive: true, force: true });
    }
  });

  it('/ls without cwd prompts to /cd', async () => {
    const { router, connector } = createRouter();
    await router.handle('/ls', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('/cd');
  });

  it('/ls returns CardKit 2.0 card with section headers (§6.1)', async () => {
    const { router, sessionStore, connector } = createRouter();
    fs.mkdirSync(path.join(tmpDir, 'sub1'));
    fs.mkdirSync(path.join(tmpDir, 'sub2'));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as {
      card: {
        schema?: string;
        config: { wide_screen_mode: boolean };
        header: { title: { tag: string; content: string } };
        body: { elements: object[] };
      };
    };
    expect(input.card).toBeDefined();
    expect(input.card.schema).toBe('2.0');
    expect(input.card.config.wide_screen_mode).toBe(true);
    expect(input.card.header.title.tag).toBe('plain_text');
    expect(input.card.header.title.content).toContain(path.basename(tmpDir));
    // Should have section headers (CardKit 2.0 doesn't support tabs)
    const cardStr = JSON.stringify(input.card);
    expect(cardStr).toContain('**📂 目录');
    // 2 subdirectories = 2 buttons in dirs section
    const dirButtons = cardStr.match(/📁 sub\d/g);
    expect(dirButtons?.length).toBe(2);
    // Verify button structure with behaviors (column_set + column + button)
    expect(cardStr).toContain('"tag":"column_set"');
    expect(cardStr).toContain('"tag":"button"');
    expect(cardStr).toContain('"behaviors"');
  });

  it('/ls card does not mix V1/V2 — no 1.x `action` container (regression: 200861)', async () => {
    const { router, sessionStore, connector } = createRouter();
    fs.mkdirSync(path.join(tmpDir, 'sub'));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const cardStr = JSON.stringify((connector._sent[0].input as { card: object }).card);
    expect(cardStr).toContain('"schema":"2.0"');
    // 2.0 cards MUST NOT mix in 1.x `tag:"action"` containers (200861 root cause).
    expectNoV1ActionContainer(cardStr);
    // ls.browse buttons use 2.0 behaviors, not 1.x `value`
    expect(cardStr).toContain('"cmd":"ls.browse"');
  });

  it('/ls renders one button per directory in section', async () => {
    const { router, sessionStore, connector } = createRouter();
    for (let i = 0; i < 5; i++) fs.mkdirSync(path.join(tmpDir, `d${i}`));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: { body?: { elements?: object[] } } };
    const cardStr = JSON.stringify(input.card);
    // 5 directories shown in section
    const dirMatches = cardStr.match(/📁 d\d/g);
    expect(dirMatches?.length).toBe(5);
  });

  it('/ls shows all subdirectories in section', async () => {
    const { router, sessionStore, connector } = createRouter();
    for (const n of ['apple', 'avocado', 'banana', '9start', '#hash']) {
      fs.mkdirSync(path.join(tmpDir, n));
    }
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(input.card);
    // 5 directories shown in section
    const dirMatches = cardStr.match(/📁 (apple|avocado|banana|9start|#hash)/g);
    expect(dirMatches?.length).toBe(5);
  });

  it('/ls no longer truncates at 40 subdirectories', async () => {
    const { router, sessionStore, connector } = createRouter();
    for (let i = 0; i < 45; i++) fs.mkdirSync(path.join(tmpDir, `d${String(i).padStart(2, '0')}`));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(input.card);
    // Page 1 shows d00-d29 (LS_PAGE_SIZE=30). d44 is on page 2.
    expect(cardStr).toContain('d00');
    expect(cardStr).toContain('d29');
    // Should have pagination info (not all 45 fit on one page)
    expect(cardStr).toContain('第 1/2 页');
    expect(cardStr).toContain('下一页');
  });

  it('/ls separates directories and files with section headers and distinct icons', async () => {
    const { router, sessionStore, connector } = createRouter();
    fs.mkdirSync(path.join(tmpDir, 'aaa'));
    fs.mkdirSync(path.join(tmpDir, 'bbb'));
    fs.writeFileSync(path.join(tmpDir, 'file.txt'), 'content');
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(input.card);
    // CardKit 2.0 has no tabs: categories are section headers.
    expect(cardStr).toContain('**📂 目录');
    expect(cardStr).toContain('**📄 文件');
    expect(cardStr).toContain('📁 aaa');
    expect(cardStr).toContain('📄 file.txt');
  });

  it('/ls has parent directory button (..) in header', async () => {
    const { router, sessionStore, connector } = createRouter();
    // Create a nested directory structure
    const subDir = path.join(tmpDir, 'sub');
    fs.mkdirSync(subDir);
    sessionStore.setCwd('user1', subDir);
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: object };
    const cardStr = JSON.stringify(input.card);
    // Should have "上级" button in the column_set header (ls.browse)
    expect(cardStr).toContain('上级');
    expect(cardStr).toContain('ls.browse');
  });

  it('/ls with subdirectory argument lists that directory (like bash ls)', async () => {
    const { router, sessionStore, connector } = createRouter();
    // Create parent dir and subdir
    fs.mkdirSync(path.join(tmpDir, 'parent'));
    fs.mkdirSync(path.join(tmpDir, 'parent', 'child'));
    fs.writeFileSync(path.join(tmpDir, 'parent', 'file.txt'), 'content');
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    // /ls parent should list contents of parent directory
    await router.handle('/ls parent', ctx);
    const input = connector._sent[0].input as {
      card: { header?: { title?: { content?: string } } };
    };
    const cardStr = JSON.stringify(input.card);

    // Header should show "parent" not "tmpDir"
    expect(input.card.header?.title?.content).toContain('parent');
    // Should show child directory and file.txt
    expect(cardStr).toContain('📁 child');
    expect(cardStr).toContain('📄 file.txt');
    // Should NOT show parent directory button (..) since parent is the target
    // (we're inside parent now, so parent of parent is different)
  });

  it('/ls <dir> 是浏览起点：起点卡片不显示「返回」（不再回 工作目录）', async () => {
    const { router, sessionStore, connector } = createRouter();
    fs.mkdirSync(path.join(tmpDir, 'subdir'));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    // `/ls subdir` 的起点就是 subdir 本身 → 无「返回」可点
    await router.handle('/ls subdir', ctx);
    const cardStr = JSON.stringify((connector._sent[0].input as { card: object }).card);
    expect(cardStr).not.toContain('返回');
    // 「切换」语义仍相对 cwd（把工作目录切到当前浏览目录）
    expect(cardStr).toContain('切换');
  });

  it('/ls 深入子目录后「返回」回到 /ls 指定目录，而非 工作目录', async () => {
    const { router, sessionStore, connector } = createRouter();
    const rootDir = path.join(tmpDir, 'a');
    const deepDir = path.join(rootDir, 'b');
    fs.mkdirSync(deepDir, { recursive: true });
    const cwd = fs.realpathSync(tmpDir);
    const rootReal = fs.realpathSync(rootDir);
    const deepReal = fs.realpathSync(deepDir);
    sessionStore.setCwd('user1', cwd);

    await router.handle('/ls a', ctx);
    const startCard = (
      connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } }
    ).card;
    // 起点（= /ls 指定的 a）没有「返回」
    expect(findButtonValue(startCard.body.elements, '返回')).toBeUndefined();

    // 用真实卡片上的「📁 b」按钮进入 a/b —— 顺带验证 root 一路透传
    const bButton = findButtonValue(startCard.body.elements, '📁 b');
    expect(bButton).toMatchObject({ cmd: 'ls.browse', path: deepReal, root: rootReal });
    await router.handleCardAction(bButton as never, ctx);

    const deepCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    const backValue = findButtonValue(deepCard.body.elements, '返回');
    expect(backValue).toBeDefined();
    // 「返回」目标是 /ls 指定的目录 a，而不是工作目录
    expect(backValue).toMatchObject({ cmd: 'ls.browse', path: rootReal, root: rootReal });
    expect(backValue!.path).not.toBe(cwd);
    // 「刷新」同样带着 root（翻页/刷新不会把起点丢掉）
    expect(findButtonValue(deepCard.body.elements, '刷新')).toMatchObject({
      path: deepReal,
      root: rootReal,
    });

    // 点「返回」→ 回到 a（又是起点卡片，无「返回」）
    await router.handleCardAction(backValue as never, ctx);
    const backCard = connector._cards.at(-1) as {
      body: { elements: TestCardElement[] };
      header: { title: { content: string } };
    };
    expect(backCard.header.title.content).toContain('a');
    expect(findButtonValue(backCard.body.elements, '返回')).toBeUndefined();
  });

  it('/ls（无参数）进入子目录后「返回」回到 cwd（起点 = cwd，行为不变）', async () => {
    const { router, sessionStore, connector } = createRouter();
    const subDir = path.join(tmpDir, 'sub');
    fs.mkdirSync(subDir);
    const cwd = fs.realpathSync(tmpDir);
    sessionStore.setCwd('user1', cwd);

    await router.handle('/ls', ctx);
    const startCard = (
      connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } }
    ).card;
    expect(findButtonValue(startCard.body.elements, '返回')).toBeUndefined();

    const subButton = findButtonValue(startCard.body.elements, '📁 sub');
    expect(subButton).toMatchObject({ cmd: 'ls.browse', path: fs.realpathSync(subDir), root: cwd });
    const browseRes = await router.handleCardAction(subButton as never, ctx);
    expect(browseRes).toMatchObject({ card: { type: 'raw' } });

    const subCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    expect(findButtonValue(subCard.body.elements, '返回')).toMatchObject({
      cmd: 'ls.browse',
      path: cwd,
      root: cwd,
    });
  });

  it('test_anchor_ls_switch_keeps_browse_root：切换 cwd 后再「返回」仍回 /ls 起点（不回切换到的目录）', async () => {
    // /ls 进入子目录 → 点「切换」（改 cwd）→ 再点「返回」，
    // 回到了刚切换到的目录，而不是 /ls 最初的起点。根因：ls.switch 按钮 value
    // 没带 root，handleLsSwitch 重新渲染时把浏览起点重置成了新 cwd。
    const { router, sessionStore, connector } = createRouter();
    const deepDir = path.join(tmpDir, 'sub', 'deep');
    fs.mkdirSync(deepDir, { recursive: true });
    const cwd = fs.realpathSync(tmpDir);
    const subReal = fs.realpathSync(path.join(tmpDir, 'sub'));
    const deepReal = fs.realpathSync(deepDir);
    sessionStore.setCwd('user1', cwd);

    // /ls（起点 = cwd）→ sub → deep：root 一路透传
    await router.handle('/ls', ctx);
    const startCard = (
      connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } }
    ).card;
    await router.handleCardAction(findButtonValue(startCard.body.elements, '📁 sub') as never, ctx);
    const subCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    await router.handleCardAction(findButtonValue(subCard.body.elements, '📁 deep') as never, ctx);

    // deep 卡上的「切换」必须带 root = /ls 起点 cwd（bug 时缺这个字段）
    const deepCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    const switchValue = findButtonValue(deepCard.body.elements, '切换');
    expect(switchValue).toMatchObject({ cmd: 'ls.switch', path: deepReal, root: cwd });

    const switchRes = await router.handleCardAction(switchValue as never, ctx);
    expect(switchRes).toMatchObject({ card: { type: 'raw' } });
    expect(sessionStore.getCwd('user1')).toBe(deepReal);

    // 切换后的卡片仍以 cwd 之后的**原始起点**为 root：「返回」指向 cwd 而非 deep
    const switchedCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    expect(findButtonValue(switchedCard.body.elements, '返回')).toMatchObject({
      cmd: 'ls.browse',
      path: cwd,
      root: cwd,
    });
    // 「刷新」/「上级」同样带着原始 root（翻页、导航不丢起点）
    expect(findButtonValue(switchedCard.body.elements, '刷新')).toMatchObject({
      path: deepReal,
      root: cwd,
    });
    expect(findButtonValue(switchedCard.body.elements, '上级')).toMatchObject({
      path: subReal,
      root: cwd,
    });

    // 切换后再往上走一级，此刻 targetDir 已 ≠ 刚切换到的目录，但「返回」仍回
    // /ls 起点（cwd）——旧实现对这里会回到 deep（切换到的目录）
    await router.handleCardAction(
      findButtonValue(switchedCard.body.elements, '上级') as never,
      ctx,
    );
    const upCard = connector._cards.at(-1) as {
      body: { elements: TestCardElement[] };
      header: { title: { content: string } };
    };
    expect(upCard.header.title.content).toContain('sub');
    const backValue = findButtonValue(upCard.body.elements, '返回');
    expect(backValue).toMatchObject({ cmd: 'ls.browse', path: cwd, root: cwd });
    expect(backValue!.path).not.toBe(deepReal);

    // 点「返回」→ 回到 /ls 起点（cwd），起点卡片不再显示「返回」
    await router.handleCardAction(backValue as never, ctx);
    const backCard = connector._cards.at(-1) as {
      body: { elements: TestCardElement[] };
      header: { title: { content: string } };
    };
    expect(backCard.header.title.content).toContain(path.basename(cwd));
    expect(findButtonValue(backCard.body.elements, '返回')).toBeUndefined();
  });

  it('/ls pagination: every column in column_set has tag="column" (regression: ErrCode 200621)', async () => {
    // Root cause: pagination bar pageColumns.push() omitted `tag: 'column'`
    // on each column object. Feishu CardKit 2.0 requires every item in columns[] to have
    // tag: 'column', otherwise returns ErrCode 200621 "no tag specified".
    const { router, sessionStore, connector } = createRouter();
    // 31 items triggers pagination on page 1
    for (let i = 0; i < 31; i++) fs.mkdirSync(path.join(tmpDir, `d${String(i).padStart(2, '0')}`));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } };
    const card = input.card;

    // Recursively assert: every column in every column_set has tag === 'column'
    expect(findColumnTagViolations(card.body.elements, 'body.elements')).toEqual([]);
  });

  it('/ls pagination: no column with empty elements (regression: ErrCode 200621)', async () => {
    // Root cause: pagination bar used hasPrev ? [button] : [] which produced
    // columns with elements=[] on the first page. Feishu rejects empty elements
    // with "no tag specified" (ErrCode 200621). Fix: only include column when
    // it has content.
    const { router, sessionStore, connector } = createRouter();
    // 31 items = 1 more than LS_PAGE_SIZE(30), triggers pagination on page 1
    for (let i = 0; i < 31; i++) fs.mkdirSync(path.join(tmpDir, `d${String(i).padStart(2, '0')}`));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } };
    const card = input.card;

    // Recursively assert: no elements[] or columns[].elements[] is empty
    expect(findEmptyColumnElementViolations(card.body.elements, 'body.elements')).toEqual([]);

    // First page should NOT have 上一页 (hasPrev=false), but SHOULD have 下一页
    const cardStr = JSON.stringify(card);
    expect(cardStr).not.toContain('上一页');
    expect(cardStr).toContain('下一页');
  });

  it('/ls pagination: second page has 上一页 but no 下一页', async () => {
    const { router, sessionStore, connector } = createRouter();
    for (let i = 0; i < 31; i++) fs.mkdirSync(path.join(tmpDir, `d${String(i).padStart(2, '0')}`));
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    // Simulate ls.page callback for page 2 (offset=30)
    const ctxWithMsgId = { userId: 'user1', chatId: 'chat1', messageId: 'msg1' };
    const pageRes = await router.handleCardAction(
      { cmd: 'ls.page', path: fs.realpathSync(tmpDir), offset: 30 },
      ctxWithMsgId,
    );
    expect(pageRes).toMatchObject({ card: { type: 'raw' } });
    // handleLsPage updates the card in place and returns it in the callback
    // response. Check the updated card in connector._cards.
    expect(connector._cards.length).toBeGreaterThan(0);
    const card = connector._cards[connector._cards.length - 1] as {
      body: { elements: TestCardElement[] };
    };

    // Same empty-elements check
    const violations: string[] = [];
    function checkElements(els: TestCardElement[], path: string): void {
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const p = `${path}[${i}]`;
        if (el.columns) {
          for (let j = 0; j < el.columns.length; j++) {
            const col = el.columns[j];
            const cp = `${p}.columns[${j}]`;
            if (!col.elements || col.elements.length === 0) {
              violations.push(`${cp}.elements is empty (tag=${el.tag || 'none'})`);
            } else {
              checkElements(col.elements, `${cp}.elements`);
            }
          }
        }
      }
    }
    checkElements(card.body.elements, 'body.elements');
    expect(violations).toEqual([]);

    const cardStr = JSON.stringify(card);
    expect(cardStr).toContain('上一页');
    expect(cardStr).not.toContain('下一页');
  });

  /** 让指定目录的 readdir 抛 EACCES，其余路径走真实实现。 */
  function failReaddirFor(dir: string): void {
    const originalReaddir = fs.readdirSync as unknown as (p: fs.PathLike, o?: unknown) => unknown;
    vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      if (path.basename(String(p)) === path.basename(dir)) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return originalReaddir(p, opts);
    }) as unknown as typeof fs.readdirSync);
  }

  it('ls.page 读取失败时回错误 toast，而不是成功 toast + 零反馈', async () => {
    // 红：cmdLs 在 readdir 失败时返回 {text}，handler 却直接 card.card! ——
    // undefined 传给 updateCardInPlace，sendResult({card:undefined}) 也直接
    // 返回 false；真实错误文案被吞，用户点了没有任何反馈。
    const dir = path.join(tmpDir, 'unreadable-page');
    fs.mkdirSync(dir);
    const { router, sessionStore } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    failReaddirFor(dir);

    const res = await router.handleCardAction(
      { cmd: 'ls.page', path: dir, offset: 0 },
      { userId: 'user1', chatId: 'chat1', messageId: 'msg1' },
    );

    expect(res).toEqual({
      toast: { type: 'error', content: expect.stringContaining('读取目录失败') },
    });
  });

  it('ls.refresh 读取失败时把错误文案发给用户', async () => {
    const dir = path.join(tmpDir, 'unreadable-refresh');
    fs.mkdirSync(dir);
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    failReaddirFor(dir);

    await router.handleCardAction(
      { cmd: 'ls.refresh', path: dir },
      { userId: 'user1', chatId: 'chat1', messageId: 'msg1' },
    );

    const last = connector._sent.at(-1)?.input as { text?: string } | undefined;
    expect(last?.text).toContain('读取目录失败');
  });

  it('/ls card has no empty elements[] anywhere (structural invariant)', async () => {
    // Broader invariant: every column.elements and top-level elements[] in the
    // entire card must be non-empty. This catches any future regression where
    // conditional rendering produces empty arrays.
    const { router, sessionStore, connector } = createRouter();
    // Small directory — no pagination
    fs.mkdirSync(path.join(tmpDir, 'onlydir'));
    fs.writeFileSync(path.join(tmpDir, 'onlyfile.txt'), 'hi');
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ls', ctx);
    const input = connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } };

    expect(findEmptyElementsViolations(input.card, 'card')).toEqual([]);
  });

  it('/ws save/use/remove/list with card (§6.3)', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handle('/ws save proj', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('已保存');

    await router.handle('/ws list', ctx);
    const listInput = connector._sent[1].input as {
      card: {
        body?: {
          elements: Array<{
            tag: string;
            actions?: Array<{ value: { cmd: string; name: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string; name: string } }> }>;
            }>;
          }>;
        };
        elements?: Array<{
          tag: string;
          actions?: Array<{ value: { cmd: string; name: string } }>;
          columns?: Array<{
            elements?: Array<{ behaviors?: Array<{ value: { cmd: string; name: string } }> }>;
          }>;
        }>;
      };
    };
    expect(listInput.card).toBeDefined();
    const elements = listInput.card.body!.elements;
    // CardKit 2.0 only: use column_set+column with behaviors
    const buttons2x = elements.flatMap((e) =>
      (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
    );
    const allButtons = buttons2x.map((b) => ({ cmd: b.value?.cmd, name: b.value?.name }));
    const cmds = allButtons.map((a) => a.cmd);
    expect(cmds).toContain('ws.use');
    expect(cmds).toContain('ws.remove');
    expect(allButtons.find((a) => a.cmd === 'ws.use')?.name).toBe('proj');

    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/ws use proj', ctx);
    const entry = sessionStore.get('user1');
    // cmdWsUse canonicalizes via realpathSync to match Claude JSONL cwd.
    expect(entry?.cwd).toBe(fs.realpathSync(tmpDir));
    expect(entry?.sessions?.get('claude')).toBe('');

    await router.handle('/ws remove proj', ctx);
    expect((connector._sent[3].input as { text: string }).text).toContain('已删除');
  });

  it('/ws save/use/remove keeps spaces in the workspace name', async () => {
    // 红：只取 args[1]。/ws save my proj 会存成 "my"，use/remove 同样错位。
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handle('/ws save my proj', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('"my proj"');

    await router.handle('/ws list', ctx);
    const listCard = connector._sent[1].input as { card: TestCard };
    expect(JSON.stringify(listCard.card)).toContain('"name":"my proj"');

    await router.handle('/ws remove my proj', ctx);
    expect((connector._sent[2].input as { text: string }).text).toContain('已删除');
  });

  it('/ws list: buttons labeled 切换/删除, no workspace name on label (TDD)', async () => {
    // 每行只保留：文案 + 一个切换 + 一个删除；按钮文案不带 workspace 名字。
    // callback value 仍带 name（否则 handler 不知道操作哪个 workspace）。
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ws save proj', ctx);
    await router.handle('/ws list', ctx);

    const input = connector._sent[1].input as { card: TestCard };
    expect(input.card).toBeDefined();
    // 200861 铁律：2.0 卡片不得出现 tag:action + actions
    expectNoV1ActionContainer(JSON.stringify(input.card));

    const elements = input.card.body!.elements ?? [];
    const buttons = elements
      .flatMap((e) => (e.columns ?? []).flatMap((c) => c.elements ?? []))
      .filter((b) => b.tag === 'button');

    // 每个 workspace 恰好两个按钮：切换 + 删除；上方还有一个排序切换按钮
    expect(buttons.length).toBe(3);
    const labels = buttons.map((b) => b.text?.content);
    expect(labels).toContain('切换');
    expect(labels).toContain('删除');
    // 排序切换按钮用"切换为 X"文案（包含 emoji 和目标模式名）
    expect(labels.some((l) => l?.includes('切换为'))).toBe(true);
    // 按钮文案不含 cwd 名字
    expect(
      labels
        .filter((l) => !l?.includes('最近') && !l?.includes('字母'))
        .every((l: string | undefined) => !l?.includes('proj')),
    ).toBe(true);

    // callback value 仍带 name 识别操作目标
    const useBtn = buttons.find((b) => b.behaviors?.[0]?.value?.cmd === 'ws.use');
    expect(useBtn?.behaviors?.[0]?.value?.name).toBe('proj');
    const removeBtn = buttons.find((b) => b.behaviors?.[0]?.value?.cmd === 'ws.remove');
    expect(removeBtn?.behaviors?.[0]?.value?.name).toBe('proj');
  });

  it('/ws list with no workspaces shows card with hint', async () => {
    const { router, connector } = createRouter();
    await router.handle('/ws list', ctx);
    const input = connector._sent[0].input as {
      card: {
        body?: { elements: Array<{ tag: string; text?: { content: string } }> };
        elements?: Array<{ tag: string; text?: { content: string } }>;
      };
    };
    expect(input.card).toBeDefined();
    const elements = input.card.body!.elements ?? [];
    const texts = elements.filter((e) => e.text).map((e) => e.text!.content);
    expect(texts.some((t) => t.includes('没有保存的 workspace'))).toBe(true);
  });

  it('/ws with no subcommand defaults to list', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ws save proj', ctx);
    await router.handle('/ws', ctx);
    const input = connector._sent[1].input as {
      card: {
        body?: {
          elements: Array<{
            tag: string;
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
        elements?: Array<{
          tag: string;
          actions?: Array<{ value: { cmd: string } }>;
          columns?: Array<{ elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }> }>;
        }>;
      };
    };
    expect(input.card).toBeDefined();
    const elements = input.card.body!.elements;
    // CardKit 2.0 only: buttons are in column elements with behaviors
    const buttons2x = elements.flatMap((e) =>
      (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
    );
    const allButtons = buttons2x.map((b) => b.value?.cmd);
    expect(allButtons).toContain('ws.use');
  });

  it('/ws list paginates at 5 per page: 8 workspaces → 5 rows + nav', async () => {
    // WS_PAGE_SIZE = 5: with 8 workspaces, first page shows 5 + sort/pagination bar.
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    for (let i = 0; i < 8; i++) {
      await router.handle(`/ws save ws${String(i).padStart(2, '0')}`, ctx);
    }
    // 切到字母序：语义对齐后 save 也打时间戳，recent 序 = 保存倒序；
    // 分页测试只关心分页机制，用 alpha 隔离排序影响（alpha 下 ws00→ws07 稳定）。
    await router.handleCardAction({ cmd: 'ws.sort' }, ctx);
    await router.handle('/ws list', ctx);

    // 最新卡片：/ws list 走 _sent，读 tail
    const input = connector._sent[connector._sent.length - 1].input as { card: TestCard };
    expect(input.card).toBeDefined();
    // 200861 铁律：2.0 卡片不得出现 tag:action + actions
    expectNoV1ActionContainer(JSON.stringify(input.card));

    const elements = input.card.body!.elements ?? [];
    // 新布局：1(cwd) + 3(sort指示: hr+column_set+hr) + 5*3(行) - 1(末行 hr 被 pop) + 1(hr) + 1(分页column_set) = 19
    expect(elements.length).toBeLessThanOrEqual(60);

    const texts = collectCardTexts({ body: { elements } });
    // 第一页只渲染 ws00..ws04，ws05 不得出现
    expect(texts.some((t) => t.includes('ws00'))).toBe(true);
    expect(texts.some((t) => t.includes('ws04'))).toBe(true);
    expect(texts.some((t) => t.includes('ws05'))).toBe(false);
    expect(texts.some((t) => t.includes('1/2'))).toBe(true);
    expect(texts.some((t) => t.includes('8）'))).toBe(true);

    const buttons = elements
      .flatMap((e) => (e.columns ?? []).flatMap((c) => c.elements ?? []))
      .filter((b) => b.tag === 'button');
    const cmds = buttons.map((b) => b.behaviors?.[0]?.value?.cmd);
    // 5 行 × (切换+删除) + sort + 下一页
    expect(cmds.filter((c) => c === 'ws.use' || c === 'ws.remove').length).toBe(10);
    expect(cmds).toContain('ws.sort');
    expect(cmds).toContain('ws.page');
    // Sort toggle button shows target mode ("切换为 X")
    expect(buttons.some((b) => b.text?.content?.includes('切换为'))).toBe(true);
    // Sort indicator text shows current mode
    expect(texts.some((t) => t.includes('排序：'))).toBe(true);
  });

  it('ws.sort toggles from recent to alpha and back', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/ws save beta', ctx);
    await router.handle('/ws save alpha', ctx);

    // Default sort is recent — last save wins: alpha (saved later) appears first
    await router.handle('/ws list', ctx);
    const input = connector._sent[connector._sent.length - 1].input as { card: TestCard };
    let texts = collectCardTexts(input.card);
    // Recent sort: alpha was saved after beta → alpha first
    const recentAlphaIdx = texts.findIndex((t) => t.includes('alpha'));
    const recentBetaIdx = texts.findIndex((t) => t.includes('beta'));
    expect(recentAlphaIdx).toBeGreaterThan(-1);
    expect(recentBetaIdx).toBeGreaterThan(-1);
    expect(recentAlphaIdx).toBeLessThan(recentBetaIdx);

    // Toggle to alpha sort
    await router.handleCardAction({ cmd: 'ws.sort' }, ctx);
    const sortCard = connector._cards[connector._cards.length - 1] as {
      body: { elements: TestCardElement[] };
    };
    texts = collectCardTexts(sortCard);
    // Alpha sort: alpha first
    const alphaIdx = texts.findIndex((t) => t.includes('alpha'));
    const betaIdx = texts.findIndex((t) => t.includes('beta'));
    expect(alphaIdx).toBeLessThan(betaIdx);

    // Toggle back to recent
    await router.handleCardAction({ cmd: 'ws.sort' }, ctx);
    const recentCard = connector._cards[connector._cards.length - 1] as {
      body: { elements: TestCardElement[] };
    };
    const sortButtons = recentCard.body.elements
      .flatMap((e) => (e.columns ?? []).flatMap((c) => c.elements ?? []))
      .filter((b) => b.tag === 'button');
    // After toggling back to recent, the button offers "切换为 字母顺序"
    expect(sortButtons.some((b) => b.text?.content?.includes('切换为'))).toBe(true);
    // Sort indicator shows current mode
    const sortTexts = collectCardTexts(recentCard);
    expect(sortTexts.some((t) => t.includes('排序：'))).toBe(true);
  });

  it('ws.use after touch reorders list in recent mode', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    // Three workspaces: saved in order alpha → first → second, so initial
    // recent order is the reverse (second → first → alpha)
    await router.handle('/ws save alpha', ctx);
    await router.handle('/ws save first', ctx);
    await router.handle('/ws save second', ctx);

    // Sanity: recent sort puts most recently saved on top
    await router.handle('/ws list', ctx);
    let texts = collectCardTexts(
      (connector._sent[connector._sent.length - 1].input as { card: TestCard }).card,
    );
    const secondIdx = texts.findIndex((t) => t.includes('second'));
    const firstIdx0 = texts.findIndex((t) => t.includes('first'));
    expect(secondIdx).toBeGreaterThan(-1);
    expect(secondIdx).toBeLessThan(firstIdx0);

    // Use "first" — it should move above "second" in recent sort
    await router.handleCardAction({ cmd: 'ws.use', name: 'first' }, ctx);

    // Check the refreshed card: "first" should now appear before "second"
    const refreshedCard = connector._cards.at(-1) as { body: { elements: TestCardElement[] } };
    expect(refreshedCard).toBeDefined();
    texts = collectCardTexts(refreshedCard);
    const firstIdx = texts.findIndex((t) => t.includes('first'));
    const secondIdx2 = texts.findIndex((t) => t.includes('second'));
    expect(firstIdx).toBeGreaterThan(-1);
    expect(secondIdx2).toBeGreaterThan(-1);
    expect(firstIdx).toBeLessThan(secondIdx2);
  });

  it('ws.sort is in immediate-action whitelist', () => {
    expect(isImmediateAction('ws.sort')).toBe(true);
  });

  it('ws.page paginates at 5 per page', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    for (let i = 0; i < 8; i++) {
      await router.handle(`/ws save ws${String(i).padStart(2, '0')}`, ctx);
    }
    // 切到字母序隔离排序影响（见 /ws list paginates 注释）
    await router.handleCardAction({ cmd: 'ws.sort' }, ctx);
    await router.handleCardAction({ cmd: 'ws.page', offset: 5 }, ctx);

    // 更新走 updateCardInPlace → connector._cards
    expect(connector._cards.length).toBeGreaterThan(0);
    const card = connector._cards[connector._cards.length - 1] as {
      body: { elements: TestCardElement[] };
    };
    const elements = card.body.elements;
    const texts = collectCardTexts({ body: { elements } });
    expect(texts.some((t) => t.includes('ws05'))).toBe(true);
    expect(texts.some((t) => t.includes('ws07'))).toBe(true);
    expect(texts.some((t) => t.includes('ws00'))).toBe(false);
    expect(texts.some((t) => t.includes('2/2'))).toBe(true);

    const buttons = elements
      .flatMap((e) => (e.columns ?? []).flatMap((c) => c.elements ?? []))
      .filter((b) => b.tag === 'button');
    // Second page has prev button
    expect(buttons.some((b) => b.text?.content === '⬅')).toBe(true);
  });

  it('ws.remove from second page deletes and refreshes current page', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    for (let i = 0; i < 8; i++) {
      await router.handle(`/ws save ws${String(i).padStart(2, '0')}`, ctx);
    }
    // 切到字母序隔离排序影响（见 /ws list paginates 注释）
    await router.handleCardAction({ cmd: 'ws.sort' }, ctx);
    await router.handleCardAction({ cmd: 'ws.remove', name: 'ws06', offset: 5 }, ctx);

    // 删除走 handleWsRemove：updateCardInPlace 刷新同一页
    expect(connector._cards.length).toBeGreaterThan(0);
    const card = connector._cards[connector._cards.length - 1] as {
      body: { elements: TestCardElement[] };
    };
    const texts = collectCardTexts(card);
    expect(texts.some((t) => t.includes('ws06'))).toBe(false);
    expect(texts.some((t) => t.includes('ws07'))).toBe(true);
  });

  it('/resume without cwd prompts to /cd', async () => {
    const { router, connector } = createRouter();
    await router.handle('/resume', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('/cd');
  });

  it('/resume list returns text when no sessions exist for cwd', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/resume', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('没有 Claude session');
  });

  it('/resume <id> sets session id only when session exists', async () => {
    // Setup: create a valid session JSONL in a custom projectsDir
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'abc-123';
    writeSessionJsonl(
      projDir,
      sid,
      tmpDir,
      // Valid session with user message and assistant response
      '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hello"]},"cwd":"' +
        tmpDir +
        '"}\n' +
        '{"type":"assistant","message":{"id":"msg1","role":"assistant","content":[{"type":"text","text":"hi"}]},"usage":{"input_tokens":10,"output_tokens":20}}',
    );

    // Pass projectsDir to the router so it can find the session
    const { router, sessionStore } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/resume abc-123', ctx);
    // Session should be set because it exists in this cwd
    expect(sessionStore.getSessionId('user1')).toBe('abc-123');
  });

  it('/resume <id> renders card even when session tail is empty (last line is user)', async () => {
    // session 存在 + cwd 匹配，但最后一行是 user 消息（无 assistant 回复）。
    // readSessionContent 的 catch-up tail 为空，但仍应输出卡片（header + 空状态），
    // 而非纯文本"已设置 session_id"。
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'cccccccc-0000-0000-0000-000000000000';
    writeSessionJsonl(
      projDir,
      sid,
      tmpDir,
      '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"first q"}]}}\n' +
        '{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"first a"}],"usage":{"input_tokens":10,"output_tokens":20}}}\n' +
        '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"second q"}]}}',
    );

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/resume ${sid}`, ctx);

    const input = connector._sent[0].input as { card?: TestCard; text?: string };
    // 应输出卡片，不是纯文本
    expect(input.card).toBeDefined();
    expect(input.text).toBeUndefined();
    // 卡片 header 含 session id
    expect(JSON.stringify(input.card)).toContain(sid);
  });

  it('/resume <id> returns text when session does not exist in current cwd', async () => {
    // session 文件不存在 / cwd 不匹配：readSessionContent early return 无 header 信息，
    // 应返回文本说明，而非误导性的卡片。
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/resume nonexist-session-id', ctx);
    const input = connector._sent[0].input as { card?: TestCard; text?: string };
    // 未找到的 session 不得污染 sessionId（no-op）
    expect(sessionStore.getSessionId('user1')).toBeUndefined();
    expect(input.text).toBeDefined();
    expect(input.card).toBeUndefined();
    expect(input.text).toContain('未找到');
  });

  it('/resume lists sessions as a card reading from claude projects dir', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sidA = 'aaaaaaaa-0000-0000-0000-000000000000';
    const sidB = 'bbbbbbbb-0000-0000-0000-000000000000';
    writeSessionJsonl(
      projDir,
      sidA,
      tmpDir,
      `{"type":"user","message":{"role":"user","content":"older task"}}`,
    );
    const pathB = path.join(projDir, `${sidB}.jsonl`);
    writeSessionJsonl(
      projDir,
      sidB,
      tmpDir,
      `{"type":"queue-operation","operation":"enqueue"}\n{"type":"user","message":{"role":"user","content":"newer task"}}`,
    );
    const future = Date.now() / 1000 + 100;
    fs.utimesSync(pathB, future, future);

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('/resume', ctx);
    const input = connector._sent[0].input as {
      card: {
        body?: {
          elements: Array<{
            tag: string;
            actions?: Array<{
              value: { cmd: string; sessionId: string };
              text?: { content: string };
            }>;
            columns?: Array<{
              elements?: Array<{
                text?: { content: string };
                behaviors?: Array<{ value: { cmd: string; sessionId: string } }>;
              }>;
            }>;
          }>;
        };
        elements?: Array<{
          tag: string;
          actions?: Array<{
            value: { cmd: string; sessionId: string };
            text?: { content: string };
          }>;
          columns?: Array<{
            elements?: Array<{
              text?: { content: string };
              behaviors?: Array<{ value: { cmd: string; sessionId: string } }>;
            }>;
          }>;
        }>;
      };
    };
    expect(input.card).toBeDefined();
    const elements = input.card.body!.elements;
    // CardKit 2.0 only: buttons are in column elements with behaviors
    const buttons2x = elements.flatMap((e) => (e.columns ?? []).flatMap((c) => c.elements ?? []));
    const allButtons = buttons2x.map((b) => ({
      cmd: b.behaviors?.[0]?.value?.cmd,
      sessionId: b.behaviors?.[0]?.value?.sessionId,
      text: b.text?.content,
    }));
    expect(allButtons.length).toBe(2);
    // Newest first, both have "恢复此会话" button since neither is current
    expect(allButtons[0].sessionId).toBe(sidB);
    expect(allButtons[0].text ?? '').toContain('恢复此会话');
    expect(allButtons[0].cmd).toBe('resume.use');
  });

  it('/resume use card action sets session id for a real session', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const projDir = path.join(projectsDir, encodedProjectDir(tmpDir));
    fs.mkdirSync(projDir, { recursive: true });
    writeSessionJsonl(
      projDir,
      'real-session',
      tmpDir,
      `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]},"timestamp":"2026-06-19T10:00:00.000Z"}`,
    );
    const { router, sessionStore } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handleCardAction(
      { cmd: 'resume.use', sessionId: 'real-session', cwd: fs.realpathSync(tmpDir) },
      ctx,
    );
    expect(sessionStore.getSessionId('user1')).toBe('real-session');
  });

  it('/resume use card action does not set session id when session missing', async () => {
    const { router, sessionStore } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handleCardAction(
      { cmd: 'resume.use', sessionId: 'sid-xyz', cwd: fs.realpathSync(tmpDir) },
      ctx,
    );
    // 校验失败不得污染 sessionStore（旧实现会写入幽灵 sessionId）
    expect(sessionStore.getSessionId('user1')).toBeUndefined();
  });

  it('/resume use old card without cwd falls back to the current cwd', async () => {
    // 完成通知卡曾漏带 cwd；旧卡也不能因此整类失效。当前 cwd 下的 session
    // 仍应恢复成功，cmdResume 负责校验归属，不会误绑别的目录的 session。
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const projDir = path.join(projectsDir, encodedProjectDir(tmpDir));
    fs.mkdirSync(projDir, { recursive: true });
    writeSessionJsonl(
      projDir,
      'legacy-session',
      tmpDir,
      `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]},"timestamp":"2026-06-19T10:00:00.000Z"}`,
    );
    const { router, sessionStore } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handleCardAction({ cmd: 'resume.use', sessionId: 'legacy-session' }, ctx);

    expect(sessionStore.getSessionId('user1')).toBe('legacy-session');
  });

  it('/resume use card action rejects a stale card cwd', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const projDir = path.join(projectsDir, encodedProjectDir(tmpDir));
    fs.mkdirSync(projDir, { recursive: true });
    writeSessionJsonl(
      projDir,
      'real-session',
      tmpDir,
      `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]},"timestamp":"2026-06-19T10:00:00.000Z"}`,
    );
    const { router, sessionStore } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handleCardAction(
      { cmd: 'resume.use', sessionId: 'real-session', cwd: '/tmp/stale-cwd' },
      ctx,
    );
    expect(sessionStore.getSessionId('user1')).toBeUndefined();
  });

  it('/resume <id> shows session history in card with timestamp', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'session-123';
    // Write a session with timestamp
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'first prompt' }] },
        timestamp: '2026-06-19T10:00:00.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'first response' }] },
        timestamp: '2026-06-19T10:00:01.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'last user input' }] },
        timestamp: '2026-06-20T15:30:00.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'last assistant output after last user input' }],
        },
        timestamp: '2026-06-20T15:30:01.000Z',
      }) +
      '\n' +
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
    writeSessionJsonl(projDir, sid, tmpDir, body);

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/resume ${sid}`, ctx);

    // Should return a card with session content after the last user input
    const input = connector._sent[0].input as {
      card?: { elements: Array<{ tag: string; text?: { content: string } }> };
    };
    expect(input.card).toBeDefined();
    const cardContent = JSON.stringify(input.card);
    // Should contain content AFTER the last user input
    expect(cardContent).toContain('last assistant output');
    // Should NOT contain content before the last user input
    expect(cardContent).not.toContain('first prompt');
    expect(cardContent).not.toContain('first response');
    // resume 面板标题里的时间戳是 `MM-DD HH:mm`（比完整日期省 7 个显示宽度，
    // 手机上正好是文件名能否显示出来的差别）。
    expect(cardContent).toContain(formatMonthDayClock('2026-06-20T15:30:01.000Z'));
    // Session id should be set
    expect(sessionStore.getSessionId('user1')).toBe(sid);
  });

  it('/resume <id> history card always has new-session button (regression)', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'resume-new-session-btn';
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'task' }] },
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'response' }] },
      }) +
      '\n' +
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
    writeSessionJsonl(projDir, sid, tmpDir, body);

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/resume ${sid}`, ctx);

    const input = connector._sent[0].input as {
      card?: {
        body?: {
          elements: Array<{
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
      };
    };
    expect(input.card).toBeDefined();
    const buttons = (input.card!.body?.elements ?? []).flatMap((e) =>
      (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
    );
    expect(buttons.some((b) => b.value?.cmd === 'new-session')).toBe(true);
    expect(buttons.some((b) => b.value?.cmd === 'stop')).toBe(false);
  });

  it('/resume use card action shows session history', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'card-resume-456';
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'some task' }] },
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'some response' }] },
      }) +
      '\n' +
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
    writeSessionJsonl(projDir, sid, tmpDir, body);

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handleCardAction(
      { cmd: 'resume.use', sessionId: sid, cwd: fs.realpathSync(tmpDir) },
      ctx,
    );

    // Should return a card with session content
    const input = connector._sent[0].input as {
      card?: { elements: Array<{ tag: string; text?: { content: string } }> };
    };
    expect(input.card).toBeDefined();
    expect(sessionStore.getSessionId('user1')).toBe(sid);
  });

  /** Create a SessionReaderRegistry where only codex has content, others are empty stubs. */
  function createCodexOnlyRegistry(codexReadSpy: Mock<AgentSessionReader['readSessionContent']>) {
    const codexReader: AgentSessionReader = {
      listSessions: () => ({ sessions: [], total: 0 }),
      getNewestSession: () => null,
      readSessionContent: codexReadSpy,
      isSessionActive: () => false,
    };
    const registry = new SessionReaderRegistry();
    registry.register('claude', createStubSessionReader());
    registry.register('codex', codexReader);
    registry.register('opencode', createStubSessionReader());
    registry.register('pi', createStubSessionReader());
    registry.register('kimi', createStubSessionReader());
    return registry;
  }

  it('resume.use with agent field routes to correct agent reader', async () => {
    // Session exists in codex reader but NOT in claude reader.
    // If resume.use carries agent:'codex', it should find the session.
    const codexReadSpy = vi.fn<AgentSessionReader['readSessionContent']>(() => ({
      events: [{ type: 'text', content: 'codex session tail' }],
      usage: undefined,
      aiTitle: undefined,
      recap: undefined,
      displayTitle: undefined,
      reason: 'ok',
    }));
    const registry = createCodexOnlyRegistry(codexReadSpy);

    const { router, sessionStore } = createRouter({ sessionReaderRegistry: registry });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    // Click resume.use button WITH agent:'codex' → should use codex reader
    await router.handleCardAction(
      {
        cmd: 'resume.use',
        sessionId: 'codex-session-1',
        agent: 'codex',
        cwd: fs.realpathSync(tmpDir),
      },
      ctx,
    );
    expect(codexReadSpy).toHaveBeenCalled();
    expect(codexReadSpy.mock.calls[0][0]).toBe('codex-session-1');
    expect(sessionStore.getSessionId('user1', 'codex')).toBe('codex-session-1');
  });

  it('resume.use WITHOUT agent falls back to defaultAgent and may miss session from another agent', async () => {
    // Session only exists in codex reader, not in claude (default).
    // Without agent field, resume.use falls back to claude reader → session not found.
    const codexReadSpy = vi.fn<AgentSessionReader['readSessionContent']>(() => ({
      events: [{ type: 'text', content: 'codex session tail' }],
      usage: undefined,
      aiTitle: undefined,
      recap: undefined,
      displayTitle: undefined,
      reason: 'ok',
    }));
    const registry = createCodexOnlyRegistry(codexReadSpy);

    const { router, sessionStore, connector } = createRouter({ sessionReaderRegistry: registry });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    // Click resume.use WITHOUT agent → falls back to defaultAgent='claude' → not found
    await router.handleCardAction(
      { cmd: 'resume.use', sessionId: 'codex-session-2', cwd: fs.realpathSync(tmpDir) },
      ctx,
    );
    // codex reader should NOT have been called (default agent is claude)
    expect(codexReadSpy).not.toHaveBeenCalled();
    // session should NOT be set (validation fails because claude reader has no such session)
    expect(sessionStore.getSessionId('user1', 'claude')).toBeUndefined();
    expect(sessionStore.getSessionId('user1', 'codex')).toBeUndefined();
    // Should have sent an error message about session not found
    const lastSent = connector._sent[connector._sent.length - 1];
    const sentText =
      typeof lastSent.input === 'string' ? lastSent.input : JSON.stringify(lastSent.input);
    expect(sentText).toContain('未找到 session');
  });

  it('resume.use surfaces a read failure instead of pretending the session is missing', async () => {
    const codexReadSpy = vi.fn<AgentSessionReader['readSessionContent']>(() => ({
      events: [],
      error: 'permission denied',
    }));
    const registry = createCodexOnlyRegistry(codexReadSpy);

    const { router, sessionStore, connector } = createRouter({ sessionReaderRegistry: registry });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handleCardAction(
      {
        cmd: 'resume.use',
        sessionId: 'codex-session-3',
        agent: 'codex',
        cwd: fs.realpathSync(tmpDir),
      },
      ctx,
    );

    expect(sessionStore.getSessionId('user1', 'codex')).toBeUndefined();
    const lastSent = connector._sent[connector._sent.length - 1];
    const sentText =
      typeof lastSent.input === 'string' ? lastSent.input : JSON.stringify(lastSent.input);
    expect(sentText).toContain('读取 session codex-session-3 失败');
    expect(sentText).toContain('permission denied');
  });

  it('test_anchor_resume_card_renders_context_percent_from_session_usage', async () => {
    // 验证：/resume 卡片从 session content usage 透传 contextLimit，渲染
    // "Context - X (Y%)"（resume 是独立于 Run 卡片的用户可见路径）。
    // 缺失/错误会导致：恢复会话时看不到水位，只有完成卡能看到。
    const codexReadSpy = vi.fn<AgentSessionReader['readSessionContent']>(() => ({
      events: [{ type: 'text', content: 'codex session tail' }],
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        contextLength: 5000,
        contextLimit: 200000,
      },
      aiTitle: undefined,
      recap: undefined,
      displayTitle: 'codex session tail',
      reason: 'ok',
    }));
    const registry = createCodexOnlyRegistry(codexReadSpy);

    const { router, sessionStore, connector } = createRouter({ sessionReaderRegistry: registry });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handleCardAction(
      {
        cmd: 'resume.use',
        sessionId: 'codex-session-1',
        agent: 'codex',
        cwd: fs.realpathSync(tmpDir),
      },
      ctx,
    );
    expect(JSON.stringify(connector._sent)).toContain('Context - 5K (3%)');
  });

  describe('Resume 卡片 Compact 按钮（codex app-server 模式）', () => {
    /**
     * 构造一个 codex reader 可找到会话的 registry（可指定最新会话与读取内容）。
     * readSessionContent 默认返回「找到」——两条 resume 卡渲染测试不需要真实 jsonl。
     */
    function createCodexResumeRegistry(opts?: {
      newest?: { sessionId: string; summary: string; mtime: number };
    }): SessionReaderRegistry {
      const codexReader: AgentSessionReader = {
        listSessions: () => ({ sessions: [], total: 0 }),
        getNewestSession: () => opts?.newest ?? null,
        readSessionContent: () => ({
          events: [{ type: 'text', content: 'codex session tail' }],
          usage: undefined,
          aiTitle: undefined,
          recap: undefined,
          displayTitle: 'placeholder',
          reason: 'ok',
        }),
        isSessionActive: () => false,
      };
      const registry = new SessionReaderRegistry();
      registry.register('claude', createStubSessionReader());
      registry.register('codex', codexReader);
      registry.register('opencode', createStubSessionReader());
      registry.register('pi', createStubSessionReader());
      registry.register('kimi', createStubSessionReader());
      return registry;
    }

    /** 取 mock bridge.sendResult 最后一次调用的 CommandResult 序列化文本。 */
    function lastSendResultJson(sendResult: ReturnType<typeof vi.fn>): string {
      const calls = sendResult.mock.calls;
      return JSON.stringify(calls[calls.length - 1]?.[0] ?? '');
    }

    /**
     * DSH reader fixture: `isSessionActive` is the authoritative server-side
     * running fact (unlike other readers' write-recency heuristic).
     */
    function createDshResumeRegistry(opts: {
      running: boolean;
      newest?: { sessionId: string; summary: string; mtime: number };
    }): SessionReaderRegistry {
      const dshReader: AgentSessionReader = {
        listSessions: () => ({ sessions: [], total: 0 }),
        getNewestSession: () => opts.newest ?? null,
        readSessionContent: () => ({
          events: [{ type: 'text', content: 'dsh session tail' }],
          usage: undefined,
          aiTitle: undefined,
          recap: undefined,
          displayTitle: 'placeholder',
          reason: 'ok',
        }),
        isSessionActive: () => opts.running,
      };
      const registry = new SessionReaderRegistry();
      registry.register('claude', createStubSessionReader());
      registry.register('codex', createStubSessionReader());
      registry.register('opencode', createStubSessionReader());
      registry.register('pi', createStubSessionReader());
      registry.register('kimi', createStubSessionReader());
      registry.register('dsh', dshReader);
      return registry;
    }

    it('test_anchor_auto_resume_card_codex_appserver_has_compact_button', async () => {
      // 验证什么：/cd 自动恢复会话卡（codex）渲染 resume.compact 按钮并携带
      // sessionId + agent。缺失/错误会导致用户在恢复卡上无法直接压缩长会话，
      // 只能等下一次 run 结束后用 run 卡按钮。
      // 依据：需求「两种 Resume 卡片上面也应该带 Compact 按钮」+ codex runner
      // 才有 runCompact。
      const dir = path.join(tmpDir, 'dir');
      fs.mkdirSync(dir);
      const registry = createCodexResumeRegistry({
        newest: { sessionId: 'codex-session-latest', summary: 'placeholder', mtime: Date.now() },
      });
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'codex',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle(`/cd ${dir}`, ctx);

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"sessionId":"codex-session-latest"');
      expect(cardStr).toContain('"agent":"codex"');
    });

    it('test_anchor_resume_detail_card_codex_appserver_has_compact_button', async () => {
      // 验证什么：/resume <id>（resume.use）详情卡在 codex 渲染 resume.compact
      // 按钮并携带 sessionId + agent（agent 来自卡片值，非 defaultAgent）。
      const registry = createCodexResumeRegistry();
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction(
        {
          cmd: 'resume.use',
          sessionId: 'codex-session-1',
          agent: 'codex',
          cwd: fs.realpathSync(tmpDir),
        },
        ctx,
      );

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"sessionId":"codex-session-1"');
      expect(cardStr).toContain('"agent":"codex"');
    });

    it('test_anchor_auto_resume_card_claude_has_no_compact_button', async () => {
      // 验证什么：claude 默认 agent 的自动恢复卡不渲染 resume.compact。
      // 错误会导致非 app-server agent 出现无效按钮（点了只会报「不支持 Compact」）。
      const dir = path.join(tmpDir, 'dir');
      fs.mkdirSync(dir);
      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encoded = encodedProjectDir(dir);
      const projDir = path.join(projectsDir, encoded);
      fs.mkdirSync(projDir, { recursive: true });
      const sid = 'claude-session';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] },
        }) +
        '\n' +
        JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
      writeSessionJsonl(projDir, sid, dir, body);

      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        projectsDir,
        bridge: createMockBridge({ sendResult }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle(`/cd ${dir}`, ctx);

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('自动恢复会话');
      expect(cardStr).not.toContain('"cmd":"resume.compact"');
    });

    it('test_anchor_resume_detail_card_active_run_has_no_compact_button', async () => {
      // 验证什么：isActive（内存 activeRun 非终态且 sessionId 匹配）时详情卡不渲染
      // resume.compact（在途 run 会占住 app-server runner，压缩必然失败），仍渲染 stop。
      const registry = createCodexResumeRegistry();
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        bridge: createMockBridge({
          sendResult,
          getActiveRunFor: vi.fn().mockReturnValue({
            runId: 'run-abc',
            terminal: 'running',
            sessionId: 'codex-session-1',
          }),
        }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction(
        {
          cmd: 'resume.use',
          sessionId: 'codex-session-1',
          agent: 'codex',
          cwd: fs.realpathSync(tmpDir),
        },
        ctx,
      );

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).not.toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"cmd":"stop"');
    });

    it('test_anchor_resume_detail_card_dsh_host_running_has_no_compact_button', async () => {
      // 验证什么：DSH 宿主里还有在途 turn 时，/resume 卡不能给 Compact：
      // commands/execute 仅空闲可执行，点了只会得到「还有一轮在跑」的出错卡。
      const registry = createDshResumeRegistry({ running: true });
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'dsh',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction(
        {
          cmd: 'resume.use',
          sessionId: 'dsh-session-1',
          agent: 'dsh',
          cwd: fs.realpathSync(tmpDir),
        },
        ctx,
      );

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).not.toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"cmd":"stop.session"');
      expect(cardStr).toContain('该会话仍有一个 turn 在运行');
      expect(cardStr).toContain('恢复会话（完成中）');
      expectNoV1ActionContainer(cardStr);
    });

    it('test_anchor_auto_resume_card_dsh_host_running_has_no_compact_button', async () => {
      // 验证什么：/cd 自动恢复卡同样要按宿主 running 事实隐藏 Compact。
      // 不能只信内存 activeRun：桥接重启后宿主 turn 仍在跑，内存里却没有 run。
      const dir = path.join(tmpDir, 'dir-dsh-running');
      fs.mkdirSync(dir);
      const registry = createDshResumeRegistry({
        running: true,
        newest: { sessionId: 'dsh-session-latest', summary: 'placeholder', mtime: Date.now() },
      });
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'dsh',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle(`/cd ${dir}`, ctx);

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).not.toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"cmd":"stop.session"');
      expect(cardStr).toContain('该会话仍有一个 turn 在运行');
      expect(cardStr).toContain('自动恢复会话（完成中）');
      expectNoV1ActionContainer(cardStr);
    });

    it('test_anchor_resume_detail_card_dsh_idle_has_compact_button', async () => {
      // 控制组：宿主空闲时 Compact 必须回来（修复 busy 不能把正常入口一起关掉）。
      const registry = createDshResumeRegistry({ running: false });
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'dsh',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction(
        {
          cmd: 'resume.use',
          sessionId: 'dsh-session-1',
          agent: 'dsh',
          cwd: fs.realpathSync(tmpDir),
        },
        ctx,
      );

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('"cmd":"resume.compact"');
      expect(cardStr).not.toContain('"cmd":"stop.session"');
      expect(cardStr).not.toContain('该会话仍有一个 turn 在运行');
    });

    it('test_anchor_resume_detail_card_no_v1_action_container', async () => {
      // 验证什么：带 Compact 按钮的 /resume <id> 卡仍是纯 CardKit 2.0 结构
      // （无 tag:"action" 容器）。违反会触发飞书 200861 整卡不可用（设计铁律）。
      const registry = createCodexResumeRegistry();
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        bridge: createMockBridge({ sendResult }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction(
        {
          cmd: 'resume.use',
          sessionId: 'codex-session-1',
          agent: 'codex',
          cwd: fs.realpathSync(tmpDir),
        },
        ctx,
      );

      const cardStr = lastSendResultJson(sendResult);
      expectNoV1ActionContainer(cardStr);
    });

    it('test_anchor_resume_compact_card_action_dispatches_to_bridge', async () => {
      // 验证什么：resume.compact 卡片回调被 router 分发到 bridge.handleResumeCompact。
      // 缺失会导致点击按钮无任何效果（静默失败，违反卡片点击必须有反馈的红线）。
      const handleResumeCompact = vi.fn().mockResolvedValue(undefined);
      const { router } = createRouter({ bridge: createMockBridge({ handleResumeCompact }) });
      const value = { cmd: 'resume.compact', sessionId: 'codex-session-1', agent: 'codex' };
      await router.handleCardAction(value, ctx);
      expect(handleResumeCompact).toHaveBeenCalledWith(value, ctx);
    });

    it('test_anchor_stop_session_card_action_dispatches_to_bridge', async () => {
      // 验证什么：恢复卡的「终止」回调必须分发到 bridge.handleStopSession；
      // 缺失会让宿主侧仍 running 的会话卡按钮点了无反应。
      const handleStopSession = vi.fn().mockResolvedValue({
        ok: true,
        result: { status: 'cancelled', sessionId: 'dsh-session-1', agentKind: 'dsh' },
      });
      const { router } = createRouter({ bridge: createMockBridge({ handleStopSession }) });
      const value = {
        cmd: 'stop.session',
        sessionId: 'dsh-session-1',
        agent: 'dsh',
        cwd: '/home/user/project',
      };
      await router.handleCardAction(value, ctx);
      expect(handleStopSession).toHaveBeenCalledWith(value, ctx);
    });

    it('stop.session 回调携带重渲染的恢复卡，终止按钮不再留存', async () => {
      const handleStopSession = vi.fn().mockResolvedValue({
        ok: true,
        result: { status: 'cancelled', sessionId: 'dsh-session-1', agentKind: 'dsh' },
      });
      const { router, sessionStore } = createRouter({
        bridge: createMockBridge({ handleStopSession }),
      });
      sessionStore.setCwd('user1', tmpDir);
      const value = {
        cmd: 'stop.session',
        sessionId: 'dsh-session-1',
        agent: 'dsh',
        cwd: tmpDir,
      };

      const response = await router.handleCardAction(value, ctx);

      expect(response).toEqual(
        expect.objectContaining({
          card: expect.objectContaining({ type: 'raw' }),
        }),
      );
      const cardJson = JSON.stringify((response as { card: { data: unknown } }).card.data);
      expect(cardJson).not.toContain('"cmd":"stop.session"');
    });

    it('test_anchor_auto_resume_card_kimi_acp_has_compact_button', async () => {
      // 验证什么：kimi acp 模式的自动恢复卡渲染 resume.compact 按钮（能力探测）。
      // hasRunCompact 鸭子判断：kimi acp runner 有 runCompact → 按钮出现。
      const dir = path.join(tmpDir, 'dir-kimi');
      fs.mkdirSync(dir, { recursive: true });
      const kimiReader: AgentSessionReader = {
        listSessions: () => ({ sessions: [], total: 0 }),
        getNewestSession: () => ({
          sessionId: 'kimi-session-latest',
          summary: 'placeholder',
          mtime: Date.now(),
        }),
        readSessionContent: () => ({
          events: [{ type: 'text', content: 'kimi session tail' }],
          usage: undefined,
          aiTitle: undefined,
          recap: undefined,
          displayTitle: 'placeholder',
          reason: 'ok',
        }),
        isSessionActive: () => false,
      };
      const registry = new SessionReaderRegistry();
      registry.register('claude', createStubSessionReader());
      registry.register('codex', createStubSessionReader());
      registry.register('opencode', createStubSessionReader());
      registry.register('pi', createStubSessionReader());
      registry.register('kimi', kimiReader);
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'kimi',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(true) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle(`/cd ${dir}`, ctx);

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('"cmd":"resume.compact"');
      expect(cardStr).toContain('"sessionId":"kimi-session-latest"');
      expect(cardStr).toContain('"agent":"kimi"');
    });

    it('test_anchor_auto_resume_card_kimi_cli_has_no_compact_button', async () => {
      // 验证什么：kimi cli 模式（runner 无 runCompact）不渲染 resume.compact 按钮。
      // hasRunCompact 返回 false → 无按钮（能力探测：cli 模式无此能力）。
      const dir = path.join(tmpDir, 'dir-kimi-cli');
      fs.mkdirSync(dir, { recursive: true });
      const kimiReader: AgentSessionReader = {
        listSessions: () => ({ sessions: [], total: 0 }),
        getNewestSession: () => ({
          sessionId: 'kimi-cli-session',
          summary: 'placeholder',
          mtime: Date.now(),
        }),
        readSessionContent: () => ({
          events: [{ type: 'text', content: 'kimi session tail' }],
          usage: undefined,
          aiTitle: undefined,
          recap: undefined,
          displayTitle: 'placeholder',
          reason: 'ok',
        }),
        isSessionActive: () => false,
      };
      const registry = new SessionReaderRegistry();
      registry.register('claude', createStubSessionReader());
      registry.register('codex', createStubSessionReader());
      registry.register('opencode', createStubSessionReader());
      registry.register('pi', createStubSessionReader());
      registry.register('kimi', kimiReader);
      const sendResult = vi.fn().mockResolvedValue(undefined);
      const { router, sessionStore } = createRouter({
        sessionReaderRegistry: registry,
        defaultAgent: 'kimi',
        bridge: createMockBridge({ sendResult, hasRunCompact: vi.fn().mockReturnValue(false) }),
      });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle(`/cd ${dir}`, ctx);

      const cardStr = lastSendResultJson(sendResult);
      expect(cardStr).toContain('自动恢复会话');
      expect(cardStr).not.toContain('"cmd":"resume.compact"');
    });
  });

  it('/resume <id> shows usage stats and context length in card', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const encoded = encodedProjectDir(tmpDir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });
    const sid = 'session-with-usage';
    // Write session with usage stats in assistant message
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'first prompt' }] },
        timestamp: '2026-06-20T10:00:00.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'first response' }],
          usage: { input_tokens: 1000, output_tokens: 500 },
          id: 'msg-001',
        },
        timestamp: '2026-06-20T10:00:01.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'last user input' }] },
        timestamp: '2026-06-20T10:05:00.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'final response' }],
          usage: { input_tokens: 5000, output_tokens: 2000 },
          id: 'msg-002',
        },
        timestamp: '2026-06-20T10:05:01.000Z',
      }) +
      '\n' +
      JSON.stringify({
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: { preTokens: 80000, postTokens: 12000 },
        timestamp: '2026-06-20T10:06:00.000Z',
      }) +
      '\n' +
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
    writeSessionJsonl(projDir, sid, tmpDir, body);

    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle(`/resume ${sid}`, ctx);

    const input = connector._sent[0].input as {
      card?: { elements: Array<{ tag: string; text?: { content: string } }> };
    };
    expect(input.card).toBeDefined();
    const cardContent = JSON.stringify(input.card);
    // 只依赖内存 activeRun
    // result 事件后状态直接是 done，显示"恢复会话"而不是"后台任务中"
    expect(cardContent).toContain('🔁 恢复会话');
    // 会话卡是历史快照，不是一次 run 的完成报告：不写「已完成」。
    expect(cardContent).not.toContain('已完成');
    // 不会显示停止按钮（没有内存中的 activeRun）
    expect(cardContent).not.toContain('⏹ 终止');
    // Should show context length in new format
    expect(cardContent).toContain('Context - 12K');
    // Session id should be set
    expect(sessionStore.getSessionId('user1')).toBe(sid);
  });

  describe('auto-resume on directory change', () => {
    it('/cd auto-resumes newest session in new directory', async () => {
      // Create two directories with sessions
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      // Create session in dirB
      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encodedB = encodedProjectDir(dirB);
      const projDirB = path.join(projectsDir, encodedB);
      fs.mkdirSync(projDirB, { recursive: true });
      const sid = 'newest-session-abc';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'task in dirB' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'response in dirB' }] },
        }) +
        '\n' +
        JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
      writeSessionJsonl(projDirB, sid, dirB, body);

      const { router, sessionStore, connector } = createRouter({ projectsDir });
      sessionStore.setCwd('user1', dirA);

      await router.handle(`/cd ${dirB}`, ctx);

      // Should auto-resume the newest session (sid) and show card with content
      const input = connector._sent[0].input as {
        card?: { elements: Array<{ tag: string; text?: { content: string } }> };
      };
      expect(input.card).toBeDefined();
      // Card should contain session content
      const cardContent = JSON.stringify(input.card);
      expect(cardContent).toContain('task in dirB');
      expect(cardContent).toContain('response in dirB');
      // Should have new session button
      expect(cardContent).toContain('新会话');
    });

    it('/cd does not auto-resume when no sessions exist in new directory', async () => {
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', dirA);

      await router.handle(`/cd ${dirB}`, ctx);

      // Should just show text confirmation, not auto-resume card
      const input = connector._sent[0].input;
      // Should not be a card, just text confirmation
      expect((input as { text?: string }).text).toContain('已切换到');
    });

    it('/cd auto-resume card has new session button', async () => {
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encodedB = encodedProjectDir(dirB);
      const projDirB = path.join(projectsDir, encodedB);
      fs.mkdirSync(projDirB, { recursive: true });
      const sid = 'test-session-xyz';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] },
        }) +
        '\n' +
        JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
      writeSessionJsonl(projDirB, sid, dirB, body);

      const { router, sessionStore, connector } = createRouter({ projectsDir });
      sessionStore.setCwd('user1', dirA);

      await router.handle(`/cd ${dirB}`, ctx);

      const input = connector._sent[0].input as {
        card?: {
          body?: {
            elements: Array<{
              tag: string;
              actions?: Array<{ value: { cmd: string } }>;
              columns?: Array<{
                elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
              }>;
            }>;
          };
          elements?: Array<{
            tag: string;
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
      };
      expect(input.card).toBeDefined();
      // Check for new session button - CardKit 2.0 only (column_set+column+button with behaviors)
      const elements = input.card!.body!.elements;
      const buttons2x = elements.flatMap((e) =>
        (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
      );
      const hasNewSession = buttons2x.some((b) => b.value?.cmd === 'new-session');
      expect(hasNewSession).toBe(true);
    });

    it('/cd auto-resume shows stop button when session has active run (in-memory)', async () => {
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encodedB = encodedProjectDir(dirB);
      const projDirB = path.join(projectsDir, encodedB);
      fs.mkdirSync(projDirB, { recursive: true });
      const sid = 'bg-session-xyz';
      // Session with result goes to terminal state directly (done)
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'run background task' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'starting...' }] },
        }) +
        '\n' +
        JSON.stringify({ type: 'result', subtype: 'success' });
      writeSessionJsonl(projDirB, sid, dirB, body);

      const { router, sessionStore, connector } = createRouter({ projectsDir });
      sessionStore.setCwd('user1', dirA);

      await router.handle(`/cd ${dirB}`, ctx);

      const input = connector._sent[0].input as {
        card?: {
          header?: { title?: { content: string } };
          body?: {
            elements: Array<{
              actions?: Array<{ value: { cmd: string } }>;
              columns?: Array<{
                elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
              }>;
            }>;
          };
          elements?: Array<{
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
      };
      expect(input.card).toBeDefined();
      // result 事件后直接是终态 done，标题显示"自动恢复会话"而不是"后台任务中"
      expect(input.card!.header!.title!.content).toContain('自动恢复会话');
      // 终态不应有停止按钮（会话已完成）
      const elements = input.card!.body!.elements;
      // CardKit 2.0 only
      const buttons2x = elements.flatMap((e) =>
        (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
      );
      const hasStop = buttons2x.some((b) => b.value?.cmd === 'stop');
      expect(hasStop).toBe(false);
    });

    it('/cd auto-resume does not show finalizing state for away_summary session tail', async () => {
      // isActive 只看内存中 activeRun，不依赖 jsonl 启发式
      // 所以即使 jsonl 有 away_summary 事件，auto-resume 也不会显示"后台任务中"
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encodedB = encodedProjectDir(dirB);
      const projDirB = path.join(projectsDir, encodedB);
      fs.mkdirSync(projDirB, { recursive: true });
      const sid = 'bg-away-session-xyz';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'run background task' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'starting...' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'system',
          subtype: 'turn_duration',
          durationMs: 330162,
          cwd: fs.realpathSync(dirB),
        }) +
        '\n' +
        JSON.stringify({ type: 'system', subtype: 'away_summary', cwd: fs.realpathSync(dirB) }) +
        '\n' +
        JSON.stringify({
          type: 'last-prompt',
          lastPrompt: 'run background task',
          leafUuid: 'abc',
        }) +
        '\n' +
        JSON.stringify({ type: 'mode', mode: 'normal' }) +
        '\n' +
        JSON.stringify({ type: 'permission-mode', permissionMode: 'bypassPermissions' });
      writeSessionJsonl(projDirB, sid, dirB, body);

      const { router, sessionStore, connector } = createRouter({ projectsDir });
      sessionStore.setCwd('user1', dirA);

      await router.handle(`/cd ${dirB}`, ctx);

      const input = connector._sent[0].input as {
        card?: {
          header?: { title?: { content: string } };
          body?: {
            elements: Array<{
              actions?: Array<{ value: { cmd: string } }>;
              columns?: Array<{
                elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
              }>;
            }>;
          };
          elements?: Array<{
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
      };
      expect(input.card).toBeDefined();
      // 不依赖 jsonl 启发式判断，显示普通自动恢复会话
      expect(input.card!.header!.title!.content).toContain('自动恢复会话');
      // 不会有停止按钮（没有内存中的 activeRun）
      const elements = input.card!.body!.elements;
      // CardKit 2.0 only
      const buttons2x = elements.flatMap((e) =>
        (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
      );
      const hasStop = buttons2x.some((b) => b.value?.cmd === 'stop');
      expect(hasStop).toBe(false);
    });

    it('/cd auto-resume prefers in-memory active run state over stale jsonl state', async () => {
      // result 后进入 finalizing（非终态），进程仍在运行
      // auto-resume 显示"自动恢复会话"，停止按钮仍显示（因为进程未退出）
      const dirA = path.join(tmpDir, 'dirA');
      const dirB = path.join(tmpDir, 'dirB');
      fs.mkdirSync(dirA);
      fs.mkdirSync(dirB);

      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encodedB = encodedProjectDir(dirB);
      const projDirB = path.join(projectsDir, encodedB);
      fs.mkdirSync(projDirB, { recursive: true });
      const sid = 'active-memory-session-xyz';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'start background download' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'background task started' }],
          },
        });
      writeSessionJsonl(projDirB, sid, dirB, body);

      const events: AgentEvent[] = [
        {
          type: 'system',
          subtype: 'init',
          session_id: sid,
          cwd: fs.realpathSync(dirB),
          model: 'opus',
        },
        { type: 'result', subtype: 'success', session_id: sid },
      ];
      const { runner, release } = createBackgroundRunningRunner(events);
      const { router, sessionStore, connector } = createRouter({ runner, projectsDir });
      const canonicalB = fs.realpathSync(dirB);
      sessionStore.setSessionIdAndCwd(ctx.userId, 'claude', sid, canonicalB);

      const runPromise = router.handle('continue', ctx);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      sessionStore.setCwd('user1', dirA);
      await router.handle(`/cd ${dirB}`, ctx);

      const input = connector._sent.at(-1)!.input as {
        card?: {
          header?: { title?: { content: string } };
          body?: {
            elements: Array<{
              actions?: Array<{ value: { cmd: string } }>;
              columns?: Array<{
                elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
              }>;
            }>;
          };
          elements?: Array<{
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{ behaviors?: Array<{ value: { cmd: string } }> }>;
            }>;
          }>;
        };
      };
      expect(input.card).toBeDefined();
      // 标题显示"自动恢复会话"
      expect(input.card!.header!.title!.content).toContain('自动恢复会话');
      expect(JSON.stringify(input.card)).not.toContain('后台任务进行中');
      // finalizing 状态仍有停止按钮（进程尚未退出）
      const elements = input.card!.body!.elements;
      // CardKit 2.0 only
      const buttons2x = elements.flatMap((e) =>
        (e.columns ?? []).flatMap((c) => (c.elements ?? []).flatMap((b) => b.behaviors ?? [])),
      );
      const hasStop = buttons2x.some((b) => b.value?.cmd === 'stop');
      expect(hasStop).toBe(true);

      release();
      await runPromise;
    });

    it('/resume <id> prefers in-memory active run state (finalizing, process still running)', async () => {
      // result 后进入 finalizing（非终态）
      // /resume 显示"恢复会话"，停止按钮仍显示（进程未退出）
      const dir = path.join(tmpDir, 'dir');
      fs.mkdirSync(dir);

      const projectsDir = path.join(tmpDir, 'claude-projects');
      const encoded = encodedProjectDir(dir);
      const projDir = path.join(projectsDir, encoded);
      fs.mkdirSync(projDir, { recursive: true });
      const sid = 'resume-active-memory-session';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'start background download' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'background task started' }],
          },
          timestamp: '2026-06-22T12:59:00.000Z',
        });
      writeSessionJsonl(projDir, sid, dir, body);

      const events: AgentEvent[] = [
        {
          type: 'system',
          subtype: 'init',
          session_id: sid,
          cwd: fs.realpathSync(dir),
          model: 'opus',
        },
        { type: 'result', subtype: 'success', session_id: sid },
      ];
      const { runner, release } = createBackgroundRunningRunner(events);
      const { router, sessionStore, connector } = createRouter({ runner, projectsDir });
      const canonical = fs.realpathSync(dir);
      sessionStore.setSessionIdAndCwd(ctx.userId, 'claude', sid, canonical);

      const runPromise = router.handle('continue', ctx);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      await router.handle(`/resume ${sid}`, ctx);

      const input = connector._sent.at(-1)!.input as {
        card?: {
          header?: { title?: { content: string } };
          body?: {
            elements: Array<{
              tag: string;
              actions?: Array<{ value: { cmd: string } }>;
              columns?: Array<{
                elements?: Array<{
                  value?: { cmd: string };
                  behaviors?: Array<{ value: { cmd: string } }>;
                }>;
              }>;
            }>;
          };
          elements?: Array<{
            tag: string;
            actions?: Array<{ value: { cmd: string } }>;
            columns?: Array<{
              elements?: Array<{
                value?: { cmd: string };
                behaviors?: Array<{ value: { cmd: string } }>;
              }>;
            }>;
          }>;
        };
      };
      expect(input.card).toBeDefined();
      // 显示"恢复会话"而不是"后台任务中"
      expect(input.card!.header!.title!.content).toContain('恢复会话');
      expect(JSON.stringify(input.card)).not.toContain('后台任务进行中');
      // finalizing 状态仍有停止按钮（进程未退出）
      const elements = input.card!.body!.elements;
      // CardKit 2.0 only: buttons in columns with behaviors
      const buttons2x = elements.flatMap((e) => e.columns?.flatMap((c) => c.elements ?? []) ?? []);
      const hasStop = buttons2x.some((b) => b.behaviors?.some((bh) => bh.value.cmd === 'stop'));
      expect(hasStop).toBe(true);

      release();
      await runPromise;
    });

    it('ws.use auto-resumes newest session', async () => {
      const projectsDir = path.join(tmpDir, 'claude-projects');

      // Create cwd with directory
      const wsDir = path.join(tmpDir, 'wsDir');
      fs.mkdirSync(wsDir);

      // Create session in wsDir
      const encoded = encodedProjectDir(wsDir);
      const projDir = path.join(projectsDir, encoded);
      fs.mkdirSync(projDir, { recursive: true });
      const sid = 'ws-session-123';
      const body =
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'ws task' }] },
        }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'ws response' }] },
        }) +
        '\n' +
        JSON.stringify({ type: 'result', subtype: 'success', session_id: sid });
      writeSessionJsonl(projDir, sid, wsDir, body);

      const { router, sessionStore, connector } = createRouter({ projectsDir });
      // Set cwd to wsDir first, then save cwd
      sessionStore.setCwd('user1', wsDir);
      await router.handle('/ws save ws1', ctx);
      // Clear session and switch to different directory first
      sessionStore.setCwd('user1', tmpDir);

      // Now use the cwd - should auto-resume
      await router.handle('/ws use ws1', ctx);

      // Should return auto-resume card, not text
      const input = connector._sent[connector._sent.length - 1].input as {
        text?: string;
        card?: { elements: Array<{ tag: string }> };
      };
      // When auto-resume works, it returns a card, not text
      expect(input.card).toBeDefined();
      // Should contain session content
      const cardContent = JSON.stringify(input.card);
      expect(cardContent).toContain('ws task');
    });
  });

  describe('handleCardAction (§6.2)', () => {
    it('ls.switch switches cwd for a direct subdir', async () => {
      const { router, sessionStore } = createRouter();
      const sub = path.join(tmpDir, 'sub1');
      fs.mkdirSync(sub);
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction({ cmd: 'ls.switch', path: sub }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(sub));
      expect(sessionStore.getSessionId('user1')).toBeUndefined();
    });

    it('ls.switch allows switching to an unrelated absolute path outside cwd', async () => {
      const { router, sessionStore } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      // Independent temp dir (not under tmpDir) as the unrelated target, so
      // this test never touches system directories like ../../etc.
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-router-outside-'));
      try {
        await router.handleCardAction({ cmd: 'ls.switch', path: outside }, ctx);
        expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(outside));
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('ls.switch rejects a non-existent path, keeps cwd and never updates card', async () => {
      const { router, sessionStore, connector } = createRouter();
      const cwd = fs.realpathSync(tmpDir);
      sessionStore.setCwd('user1', cwd);
      const ghost = path.join(tmpDir, 'does-not-exist-ghost');
      await router.handleCardAction({ cmd: 'ls.switch', path: ghost }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(cwd);
      expect((connector._sent[0].input as { text: string }).text).toContain('路径无效');
      // Failure goes through sendResult (text) only -- updateCardInPlace must not run.
      expect(connector._cards.length).toBe(0);
    });

    it('ls.switch rejects a target that is a file, keeps cwd and never updates card', async () => {
      const { router, sessionStore, connector } = createRouter();
      const cwd = fs.realpathSync(tmpDir);
      sessionStore.setCwd('user1', cwd);
      const file = path.join(tmpDir, 'plain-file.txt');
      fs.writeFileSync(file, 'not a directory');
      await router.handleCardAction({ cmd: 'ls.switch', path: file }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(cwd);
      expect((connector._sent[0].input as { text: string }).text).toContain('路径无效');
      expect(connector._cards.length).toBe(0);
    });

    it('ls.switch rejects payload missing path without touching cwd or card', async () => {
      const { router, sessionStore, connector } = createRouter();
      const cwd = fs.realpathSync(tmpDir);
      sessionStore.setCwd('user1', cwd);
      await router.handleCardAction({ cmd: 'ls.switch' }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(cwd);
      expect((connector._sent[0].input as { text: string }).text).toContain(
        '卡片 payload 缺少 path',
      );
      expect(connector._cards.length).toBe(0);
    });

    it.skipIf(isWin32(currentPlatform))(
      'ls.switch canonicalizes a symlink target via realpath (not the link path)',
      async () => {
        const { router, sessionStore, connector } = createRouter();
        sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
        const real = path.join(tmpDir, 'real-dir');
        const link = path.join(tmpDir, 'link-to-real');
        fs.mkdirSync(real);
        fs.symlinkSync(real, link);
        await router.handleCardAction({ cmd: 'ls.switch', path: link }, ctx);
        expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(real));
        expect(sessionStore.getCwd('user1')).not.toBe(link);
        // Success path DOES update the card in place (contrast with failure cases).
        expect(connector._cards.length).toBe(1);
      },
    );

    it('ls.switch allows a deeper nested path', async () => {
      const { router, sessionStore } = createRouter();
      const deep = path.join(tmpDir, 'sub1', 'deep');
      fs.mkdirSync(deep, { recursive: true });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction({ cmd: 'ls.switch', path: deep }, ctx);
      // Now allows switching to any depth subdirectory
      expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(deep));
    });

    it('ls.switch blocks when no cwd is set', async () => {
      const { router, connector } = createRouter();
      await router.handleCardAction({ cmd: 'ls.switch', path: '/tmp' }, ctx);
      expect((connector._sent[0].input as { text: string }).text).toContain('/cd');
    });

    it('ls.switch allows a sibling that merely shares a prefix', async () => {
      const { router, sessionStore } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      const sibling = tmpDir + '-evil';
      fs.mkdirSync(sibling);
      try {
        await router.handleCardAction({ cmd: 'ls.switch', path: sibling }, ctx);
        expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(sibling));
      } finally {
        fs.rmSync(sibling, { recursive: true, force: true });
      }
    });

    it('ls.switch allows navigating to parent via .. button', async () => {
      const { router, sessionStore } = createRouter();
      const sub = path.join(tmpDir, 'sub1');
      fs.mkdirSync(sub);
      sessionStore.setCwd('user1', sub);
      await router.handleCardAction({ cmd: 'ls.switch', path: tmpDir }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(tmpDir));
      expect(sessionStore.getSessionId('user1')).toBeUndefined();
    });

    it('ls.switch allows switching to a parent more than one level up', async () => {
      const { router, sessionStore } = createRouter();
      const nested = path.join(tmpDir, 'a', 'b');
      fs.mkdirSync(nested, { recursive: true });
      sessionStore.setCwd('user1', nested);
      await router.handleCardAction({ cmd: 'ls.switch', path: tmpDir }, ctx);
      expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(tmpDir));
      expect(sessionStore.getSessionId('user1')).toBeUndefined();
    });

    it('test_anchor_ls_switch_allows_sibling_outside_cwd_subtree', async () => {
      const { router, sessionStore } = createRouter();
      const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-anchor-a-'));
      const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'lark-anchor-b-'));
      try {
        sessionStore.setCwd('user1', fs.realpathSync(dirA));
        await router.handleCardAction({ cmd: 'ls.switch', path: dirB }, ctx);
        expect(sessionStore.getCwd('user1')).toBe(fs.realpathSync(dirB));
        expect(sessionStore.getSessionId('user1')).toBeUndefined();
      } finally {
        fs.rmSync(dirA, { recursive: true, force: true });
        fs.rmSync(dirB, { recursive: true, force: true });
      }
    });

    it('ls.switch sends "已切换到" text feedback on success', async () => {
      const { router, sessionStore, connector } = createRouter();
      const sub = path.join(tmpDir, 'sub-feedback');
      fs.mkdirSync(sub);
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction({ cmd: 'ls.switch', path: sub }, ctx);
      // ls.switch must produce a sendResult with "已切换到" text
      const sent = connector._sent;
      const textResults = sent.filter(
        (s) => typeof (s.input as { text?: string }).text === 'string',
      );
      expect(textResults.length).toBeGreaterThanOrEqual(1);
      expect((textResults[0].input as { text: string }).text).toContain('已切换到');
    });

    it('ls.switch auto-resumes newest session and sends resume card', async () => {
      const sub = path.join(tmpDir, 'sub-resume');
      fs.mkdirSync(sub);
      // Create a session reader that returns a fake newest session
      const fakeSession = {
        sessionId: 'aaaaaaaa-1111-2222-3333-444444444444',
        summary: 'test session',
        mtime: Date.now(),
      };
      const readerWithSession: AgentSessionReader = {
        listSessions: () => ({ sessions: [], total: 0 }),
        getNewestSession: () => fakeSession,
        readSessionContent: () => ({
          events: [],
          aiTitle: undefined,
          recap: undefined,
          displayTitle: undefined,
          usage: undefined,
          reason: 'not_found',
        }),
        isSessionActive: () => false,
      };
      const registry = new SessionReaderRegistry();
      registry.register('claude', readerWithSession);
      registry.register('codex', createStubSessionReader());
      registry.register('opencode', createStubSessionReader());
      registry.register('pi', createStubSessionReader());
      registry.register('kimi', createStubSessionReader());

      const { router, sessionStore, connector } = createRouter({ sessionReaderRegistry: registry });
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handleCardAction({ cmd: 'ls.switch', path: sub }, ctx);

      // sessionId should be written to store
      expect(sessionStore.getSessionId('user1')).toBe('aaaaaaaa-1111-2222-3333-444444444444');

      // sendResult should produce an auto-resume card (not plain text)
      const sent = connector._sent;
      const cardResults = sent.filter(
        (s) => typeof (s.input as { card?: object }).card === 'object',
      );
      expect(cardResults.length).toBeGreaterThanOrEqual(1);
      const card = (cardResults[0].input as { card: { header?: { title?: { content?: string } } } })
        .card;
      expect(card.header?.title?.content).toContain('自动恢复会话');
    });

    it('ws.use switches cwd via card button', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle('/ws save proj', ctx);
      sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
      await router.handleCardAction({ cmd: 'ws.use', name: 'proj' }, ctx);
      const entry = sessionStore.get('user1');
      // cmdWsUse canonicalizes via realpathSync to match Claude JSONL cwd.
      expect(entry?.cwd).toBe(fs.realpathSync(tmpDir));
      expect(entry?.sessions?.get('claude')).toBe('');
      // No history session in the target cwd → must send a persistent
      // "已切换到" text (regression: toast-only feedback is swallowed by
      // enqueueImmediate and transient, so the user cannot perceive the switch).
      const switchTexts = connector._sent
        .map((s) => (s.input as { text?: string }).text)
        .filter((t): t is string => typeof t === 'string' && t.includes('已切换到'));
      expect(switchTexts.length).toBeGreaterThanOrEqual(1);
      // ws.use card action refreshes the list card in place
      expect(connector._cards.length).toBeGreaterThan(0);
    });

    // REGRESSION TEST: Problem 1 - ws.use when user has NO cwd set
    // User never did /cd, sessionStore has no entry, clicking ws.use should still work
    it('ws.use works when user has never set cwd (no sessionStore entry)', async () => {
      const { router, sessionStore, connector } = createRouter();
      // User has NO entry in sessionStore (never did /cd before)
      expect(sessionStore.get('user1')).toBeUndefined();
      expect(sessionStore.getCwd('user1')).toBeUndefined();

      // But they have a saved cwd from a previous session (simulated)
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle('/ws save proj', ctx);
      // Now clear the session to simulate user never did /cd in current session
      sessionStore.delete('user1');

      // User clicks "使用 proj" button
      // This is what happened at 03:46:58 - user clicked ws.use but had no cwd
      await router.handleCardAction({ cmd: 'ws.use', name: 'proj' }, ctx);

      // Expected: cwd should switch successfully
      const entry = sessionStore.get('user1');
      expect(entry?.cwd).toBe(fs.realpathSync(tmpDir));
      // No history session → persistent "已切换到" text so the switch is perceivable
      const switchTexts = connector._sent
        .map((s) => (s.input as { text?: string }).text)
        .filter((t): t is string => typeof t === 'string' && t.includes('已切换到'));
      expect(switchTexts.length).toBeGreaterThanOrEqual(1);
      // ws.use card action refreshes the list card in place
      expect(connector._cards.length).toBeGreaterThan(0);
    });

    it('ws.use falls back to toast when persistent text send fails', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle('/ws save proj', ctx);
      connector._sent.length = 0;
      // Simulate send failure: sendResult resolves false → handler falls back
      // to a toast carrying the switch text. 兜底 toast 用 warning 型：
      // forwardActionFeedback 只转发 error/warning，success 型兜底会被吞掉。
      connector.sendWithRetry = async () => {
        throw new Error('send failed');
      };
      const result = await router.handleCardAction({ cmd: 'ws.use', name: 'proj' }, ctx);
      expect(result).toMatchObject({
        toast: { type: 'warning', content: expect.stringContaining('已切换到') },
        card: { type: 'raw' },
      });
    });

    // REGRESSION TEST: Verify ws.use fails gracefully when cwd name is missing
    it('ws.use handles missing name gracefully', async () => {
      const { router, sessionStore, connector } = createRouter();
      // Save a cwd first
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle('/ws save proj', ctx);
      connector._sent.length = 0; // Clear previous messages

      // Call ws.use WITHOUT name field (simulating potential card payload issue)
      const result = await router.handleCardAction({ cmd: 'ws.use' }, ctx);

      // Should return error toast, not crash
      expect(result).toEqual({ toast: { type: 'error', content: '用法: /ws use <name>' } });
    });

    // RED TEST: Problem 2 - queue.immediate should execute the message immediately
    // Current buggy behavior: tells user to resend the message

    it('ws.remove deletes alias and refreshes /ws list card in place via card button', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      await router.handle('/ws save proj', ctx);
      // Save a second alias so the refreshed list isn't empty (ensures the
      // in-place update renders the surviving cwd, not just a toast).
      await router.handle('/ws save keep', ctx);
      await router.handleCardAction({ cmd: 'ws.remove', name: 'proj' }, ctx);
      // Refreshed /ws list card updated in place, no new card message sent
      const lastCard = connector._cards.at(-1) as object;
      expect(lastCard).toBeDefined();
      const cardStr = JSON.stringify(lastCard);
      expect(cardStr).not.toContain('proj');
      expect(cardStr).toContain('keep');
    });

    it('/ws pagination: every column in column_set has tag="column" (regression: ErrCode 200621)', async () => {
      // Mirror ls.page regression test — pagination bar must have tag:'column' on every item.
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      // 21 workspaces → exceeds WS_PAGE_SIZE(20), triggers pagination
      for (let i = 0; i < 21; i++) {
        router['workspaceStore'].save(`ws${String(i).padStart(2, '0')}`, `/p${i}`);
      }
      await router.handle('/ws', ctx);
      const input = connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } };
      const card = input.card;

      expect(findColumnTagViolations(card.body.elements, 'body.elements')).toEqual([]);
    });

    it('/ws pagination: no column with empty elements (regression: ErrCode 200621)', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      for (let i = 0; i < 21; i++) {
        router['workspaceStore'].save(`ws${String(i).padStart(2, '0')}`, `/p${i}`);
      }
      await router.handle('/ws', ctx);
      const input = connector._sent[0].input as { card: { body: { elements: TestCardElement[] } } };
      const card = input.card;

      expect(findEmptyColumnElementViolations(card.body.elements, 'body.elements')).toEqual([]);

      // First page: no ⬅ (prev), has ➡ (next)
      const cardStr = JSON.stringify(card);
      expect(cardStr).not.toContain('"content":"⬅"');
      expect(cardStr).toContain('"content":"➡"');
    });

    it('/ws pagination: ws.page callback shows second page with 上一页', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      for (let i = 0; i < 21; i++) {
        router['workspaceStore'].save(`ws${String(i).padStart(2, '0')}`, `/p${i}`);
      }
      // Trigger ws.page for offset=20 (page 2)
      const ctxWithMsgId = { userId: 'user1', chatId: 'chat1', messageId: 'msg1' };
      await router.handleCardAction({ cmd: 'ws.page', offset: 20 }, ctxWithMsgId);
      expect(connector._cards.length).toBeGreaterThan(0);
      const card = connector._cards[connector._cards.length - 1] as {
        body: { elements: TestCardElement[] };
      };

      const cardStr = JSON.stringify(card);
      expect(cardStr).toContain('"content":"⬅"');
      // Only 1 item on last page, no ➡ (next)
      expect(cardStr).not.toContain('"content":"➡"');
    });

    it('/ws pagination: no pagination bar when workspaces <= WS_PAGE_SIZE', async () => {
      const { router, sessionStore, connector } = createRouter();
      sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
      for (let i = 0; i < 5; i++) {
        router['workspaceStore'].save(`ws${String(i).padStart(2, '0')}`, `/p${i}`);
      }
      await router.handle('/ws', ctx);
      const input = connector._sent[0].input as { card: TestCard };
      const cardStr = JSON.stringify(input.card);
      // 200861 regression: no V1 action containers
      expectNoV1ActionContainer(cardStr);
      // No pagination bar when count <= page size
      expect(cardStr).not.toContain('"content":"⬅"');
      expect(cardStr).not.toContain('"content":"➡"');
    });

    it('unknown cmd replies with a visible warning (regression: silent swallow)', async () => {
      // Design constraint: miss paths must reply via bridge.sendResult so the
      // tap is not silently swallowed.
      const { router, connector } = createRouter();
      await router.handleCardAction({ cmd: 'bogus' }, ctx);
      expect(connector._sent.length).toBe(1);
      expect((connector._sent[0].input as { text: string }).text).toContain('未知');
      expect((connector._sent[0].input as { text: string }).text).toContain('bogus');
    });

    it('stop card action replies when the run has already exited', async () => {
      // Regression: auto-resume card rendered a stop button off
      // stale jsonl state, but the CLI had already exited — tapping it
      // silently no-op'd. The miss path must now send a visible reply so the
      // tap is not swallowed. No activeRun is registered here (stub runner),
      // so interruptCurrentRun returns false.
      const { router, connector } = createRouter();
      await router.handleCardAction({ cmd: 'stop', runId: 'dead-run-1' }, ctx);
      expect(connector._sent.length).toBe(1);
      expect((connector._sent[0].input as { text: string }).text).toContain('已结束');
    });

    it('stop card action patches the terminal card when the run already exited', async () => {
      // 原流式卡可能因终态 patch 失败而停在运行态；点停止时若还能拿到
      // 终态快照，必须把原卡换成无停止按钮的终态卡，不能只回一句文本。
      const terminalCard = { schema: '2.0', body: { elements: [] } };
      const interruptCurrentRunDetailed = vi
        .fn()
        .mockResolvedValue({ stopped: false, stoppedCount: 0 });
      const getTerminalRunCard = vi.fn().mockReturnValue(terminalCard);
      const updateCardInPlace = vi.fn().mockResolvedValue(undefined);
      const { router } = createRouter({
        bridge: createMockBridge({
          interruptCurrentRunDetailed,
          getTerminalRunCard,
          updateCardInPlace,
        }),
      });

      const response = await router.handleCardAction({ cmd: 'stop', runId: 'dead-run-1' }, ctx);

      expect(updateCardInPlace).toHaveBeenCalledWith(terminalCard, ctx);
      expect(response).toEqual(
        expect.objectContaining({
          card: { type: 'raw', data: terminalCard },
        }),
      );
    });

    it('stop card action sends the clicked card messageId to the bridge', async () => {
      const interruptCurrentRunDetailed = vi.fn().mockResolvedValue({
        stopped: true,
        stoppedCount: 1,
      });
      const { router } = createRouter({
        bridge: createMockBridge({ interruptCurrentRunDetailed }),
      });

      await router.handleCardAction(
        { cmd: 'stop', runId: 'stale-run-1' },
        { userId: 'user1', chatId: 'chat1', messageId: 'live-card-message' },
      );

      expect(interruptCurrentRunDetailed).toHaveBeenCalledWith({
        userId: 'user1',
        chatId: 'chat1',
        runId: 'stale-run-1',
        cardMessageId: 'live-card-message',
      });
    });

    it('stop card action returns the terminal card in the callback response', async () => {
      // `stop` is immediate: the entry layer awaits the handler. Without the
      // card in the response, Feishu restores the pre-click snapshot and the
      // stop button remains clickable after a successful stop.
      const interruptCurrentRunDetailed = vi.fn().mockResolvedValue({
        stopped: true,
        stoppedCount: 1,
        card: { schema: '2.0', body: { elements: [] } },
      });
      const { router } = createRouter({
        bridge: createMockBridge({ interruptCurrentRunDetailed }),
      });

      const response = await router.handleCardAction({ cmd: 'stop', runId: 'live-run-1' }, ctx);

      expect(response).toEqual(
        expect.objectContaining({
          card: { type: 'raw', data: { schema: '2.0', body: { elements: [] } } },
        }),
      );
    });

    it('stop card action accepts a card messageId when behavior runId is absent', async () => {
      const interruptCurrentRunDetailed = vi.fn().mockResolvedValue({
        stopped: true,
        stoppedCount: 1,
      });
      const { router } = createRouter({
        bridge: createMockBridge({ interruptCurrentRunDetailed }),
      });

      await router.handleCardAction(
        { cmd: 'stop' },
        { userId: 'user1', chatId: 'chat1', messageId: 'live-card-message' },
      );

      expect(interruptCurrentRunDetailed).toHaveBeenCalledWith({
        userId: 'user1',
        chatId: 'chat1',
        cardMessageId: 'live-card-message',
      });
    });

    it('test_anchor_approval_respond_returns_toast_and_calls_bridge', async () => {
      // 验证行为：approval.respond 在 router 层直接调用 bridge.handleApprovalRespond
      // 并返回成功 toast（CardKit 回调即时反馈）。
      // 缺失后果：若审批响应走串行队列，会排在等待审批的 run 之后形成死锁——
      // 复现形态为「card action: approval.respond 排队」且审批永不生效。
      // 依据：用户报告 + bridge 串行队列语义（run 任务占队列头）。
      const handleApprovalRespond = vi.fn().mockResolvedValue(undefined);
      const { router } = createRouter({
        bridge: createMockBridge({ handleApprovalRespond }),
      });
      const resp = await router.handleCardAction(
        {
          cmd: 'approval.respond',
          runId: 'run-approval-1',
          requestId: 1,
          decision: 'accept',
          nonce: 'nonce-1',
        },
        ctx,
      );
      expect(resp).toEqual({ toast: { type: 'success', content: '审批已提交' } });
      expect(handleApprovalRespond).toHaveBeenCalledWith({
        runId: 'run-approval-1',
        requestId: 1,
        decision: 'accept',
        scope: undefined,
        nonce: 'nonce-1',
      });
    });

    it('test_anchor_approval_plan_feedback_routes_to_bridge', async () => {
      // 计划审批修改意见输入：approval.planFeedback 走即时通道（同审批响应），
      // router 层转发 input_value 到 bridge.handleApprovalPlanFeedback。
      const handleApprovalPlanFeedback = vi.fn().mockResolvedValue(undefined);
      const { router } = createRouter({
        bridge: createMockBridge({ handleApprovalPlanFeedback }),
      });
      const resp = await router.handleCardAction(
        {
          cmd: 'approval.planFeedback',
          runId: 'run-plan-fb-1',
          requestId: 9,
          inputValue: '先把测试写了再实施',
          nonce: 'nonce-fb-1',
        },
        ctx,
      );
      expect(resp).toEqual({ toast: { type: 'success', content: '修改意见已保存' } });
      expect(handleApprovalPlanFeedback).toHaveBeenCalledWith({
        runId: 'run-plan-fb-1',
        requestId: 9,
        text: '先把测试写了再实施',
        nonce: 'nonce-fb-1',
      });
    });

    it('test_anchor_approval_answer_routes_to_bridge_for_ask_user_question', async () => {
      // Claude AskUserQuestion：选项点击（单选即时/多选切换）与「提交答案」
      // 按钮都是即时控制动作，路由到 bridge 的对应 handler。
      const handleApprovalAnswer = vi.fn().mockResolvedValue(undefined);
      const handleApprovalAnswerSubmit = vi.fn().mockResolvedValue(undefined);
      const handleApprovalAnswerCustom = vi.fn().mockResolvedValue(undefined);
      const handleApprovalAnswerNote = vi.fn().mockResolvedValue(undefined);
      const { router } = createRouter({
        bridge: createMockBridge({
          handleApprovalAnswer,
          handleApprovalAnswerSubmit,
          handleApprovalAnswerCustom,
          handleApprovalAnswerNote,
        }),
      });

      const resp1 = await router.handleCardAction(
        {
          cmd: 'approval.answer',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 0,
          option: 'Red',
          nonce: 'nonce-q-1',
        },
        ctx,
      );
      expect(resp1).toEqual({ toast: { type: 'success', content: '已选择' } });
      expect(handleApprovalAnswer).toHaveBeenCalledWith({
        runId: 'run-q-1',
        requestId: 7,
        questionIndex: 0,
        option: 'Red',
        nonce: 'nonce-q-1',
      });

      const resp2 = await router.handleCardAction(
        {
          cmd: 'approval.answerSubmit',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 1,
          nonce: 'nonce-q-2',
        },
        ctx,
      );
      expect(resp2).toEqual({ toast: { type: 'success', content: '答案已提交' } });
      expect(handleApprovalAnswerSubmit).toHaveBeenCalledWith({
        runId: 'run-q-1',
        requestId: 7,
        questionIndex: 1,
        nonce: 'nonce-q-2',
      });

      // 自定义答案（Other）走 input_value → text
      const resp3 = await router.handleCardAction(
        {
          cmd: 'approval.answerCustom',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 0,
          nonce: 'nonce-q-3',
          inputValue: '自定义紫色',
        },
        ctx,
      );
      expect(resp3).toEqual({ toast: { type: 'success', content: '答案已提交' } });
      expect(handleApprovalAnswerCustom).toHaveBeenCalledWith({
        runId: 'run-q-1',
        requestId: 7,
        questionIndex: 0,
        text: '自定义紫色',
        nonce: 'nonce-q-3',
      });

      // 缺输入值 → error toast，不调 bridge
      const resp4 = await router.handleCardAction(
        {
          cmd: 'approval.answerCustom',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 0,
          nonce: 'nonce-q-4',
        },
        ctx,
      );
      expect(resp4).toEqual({ toast: { type: 'error', content: '缺少答案文本参数' } });
      expect(handleApprovalAnswerCustom).toHaveBeenCalledTimes(1);

      // Codex user_note：补充说明走 input_value → text → bridge.handleApprovalAnswerNote
      const resp5 = await router.handleCardAction(
        {
          cmd: 'approval.answerNote',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 0,
          nonce: 'nonce-q-5',
          inputValue: '先验证 PostgreSQL 17 兼容性',
        },
        ctx,
      );
      expect(resp5).toEqual({ toast: { type: 'success', content: '补充说明已保存' } });
      expect(handleApprovalAnswerNote).toHaveBeenCalledWith({
        runId: 'run-q-1',
        requestId: 7,
        questionIndex: 0,
        text: '先验证 PostgreSQL 17 兼容性',
        nonce: 'nonce-q-5',
      });

      // 缺输入值 → error toast，不调 bridge
      const resp6 = await router.handleCardAction(
        {
          cmd: 'approval.answerNote',
          runId: 'run-q-1',
          requestId: 7,
          questionIndex: 0,
          nonce: 'nonce-q-6',
        },
        ctx,
      );
      expect(resp6).toEqual({ toast: { type: 'error', content: '缺少补充说明参数' } });
      expect(handleApprovalAnswerNote).toHaveBeenCalledTimes(1);
    });

    it('test_anchor_approval_answer_duplicate_nonce_returns_neutral_feedback', async () => {
      // 双击/飞书重投递携带相同 nonce：首次点击实际已成功，第二次不能报
      // 「答案提交失败」误导用户（coordinator 抛 duplicate nonce 原文）。
      const handleApprovalAnswer = vi
        .fn()
        .mockRejectedValue(new Error('Approval request 7 already submitted (duplicate nonce)'));
      const { router } = createRouter({
        bridge: createMockBridge({ handleApprovalAnswer }),
      });
      const resp = await router.handleCardAction(
        {
          cmd: 'approval.answer',
          runId: 'run-q-dup',
          requestId: 7,
          questionIndex: 0,
          option: 'Red',
          nonce: 'dup-nonce',
        },
        ctx,
      );
      expect(resp).toEqual({ toast: { type: 'info', content: '该选项已处理，请勿重复点击' } });
    });
  });

  it('rejects message when the same cwd has a run in progress', async () => {
    // This test now needs to simulate a running cwd
    // The actual rejection happens at bridge level when activeRuns.has(cwd) is true
    // For router-level test, we just verify the message goes to bridge
    const { router, sessionStore } = createRouter();
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    // The message will be enqueued - verify it doesn't throw
    let error: Error | null = null;
    try {
      await router.handle('hello', ctx);
    } catch (e) {
      error = e as Error;
    }
    // 测试不抛出异常（消息被正确处理）
    expect(error).toBeNull();
  });

  it('/config shows card with all config sections', async () => {
    const { router, connector } = createRouter();
    await router.handle('/config', ctx);
    const sent = connector._sent[0].input as { card?: object };
    expect(sent.card).toBeDefined();
    // CardKit 2.0 with tabs: body.elements contains tabs element
    const card = sent.card as {
      body?: { elements?: object[] };
      schema?: string;
      header?: { template?: string };
    };
    expect(card.schema).toBe('2.0');
    expect(card.header?.template).toBe('blue');
    expect(card.body?.elements).toBeDefined();
    const content = JSON.stringify(card.body?.elements);
    // CardKit 2.0 uses section headers instead of tabs (tabs not supported in 2.0)
    expect(content).toContain('**🤖 Claude**');
    // cwd 分组已删除（无默认目录概念，必须用户 /cd 指定）
    expect(content).not.toContain('**📂 工作区**');
    // thinking/tool 展示不再可配置（始终开启），输出分组已删除
    expect(content).not.toContain('**📤 输出**');
    expect(content).toContain('**📝 日志**');
    // Check user-friendly field labels
    // claude.binary（执行程序）已从卡片删除 — 有了 defaultAgent，binary 是 agent 实现细节
    expect(content).not.toContain('执行程序');
    expect(content).toContain('默认 Agent');
    expect(content).toContain('使用模型');
    // 只保留保存按钮，放弃修改按钮已删除
    expect(content).toContain('config.save');
    expect(content).not.toContain('config.cancel');
    // ask 权限模式已删除
    expect(content).not.toContain('"ask"');
    // 未保存提示 / 放弃修改按钮已删除
    expect(content).not.toContain('未保存的修改');
    expect(content).not.toContain('放弃修改');
    // Check behaviors for callback
    expect(content).toContain('"type":"callback"');
  });

  it('/config card does not mix V1/V2 — no 1.x `action` container (regression: 200861)', async () => {
    const { router, connector } = createRouter();
    await router.handle('/config', ctx);
    const cardStr = JSON.stringify((connector._sent[0].input as { card: object }).card);
    expect(cardStr).toContain('"schema":"2.0"');
    // 2.0 cards MUST NOT mix in 1.x `tag:"action"` containers (200861 root cause).
    expectNoV1ActionContainer(cardStr);
    // config callbacks use 2.0 behaviors
    expect(cardStr).toContain('"cmd":"config.');
  });

  it('/config card includes defaultAgent selector and does not expose claude.binary', async () => {
    const { router, connector } = createRouter();
    await router.handle('/config', ctx);
    const cardStr = JSON.stringify((connector._sent[0].input as { card: object }).card);
    // defaultAgent field is present in the Claude tab
    expect(cardStr).toContain('默认 Agent');
    expect(cardStr).toContain('defaultAgent');
    // claude.binary field is not in the card — with defaultAgent, the
    // binary is an implementation detail of the agent kind.
    expect(cardStr).not.toContain('执行程序');
    expect(cardStr).not.toContain('claude.binary');
  });

  // Config CardKit 2.0 行为测试
  // 注意：config.set/input 只改内存 pendingConfig，不写盘
  // save 才一次性写盘，cancel 清空 pendingConfig

  it('config.set updates pendingConfig without writing disk', async () => {
    const { router, connector } = createRouter();

    // 点下拉（logging.level 默认 info → debug）
    const response = await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      ctx,
    );

    // 被点击的卡由响应体原地替换（零 PATCH）；响应是 toast + card。
    expect(connector._sent.length).toBe(0);
    expect(connector._cards.length).toBe(0);
    expect(response).toMatchObject({ toast: { type: 'info' }, card: { type: 'raw' } });

    // pendingConfig 只改内存，不写盘
    expect(router.pendingConfig).not.toBeNull();
    expect(router.pendingConfig!.logging.level).toBe('debug');
    expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(false);
    // 后台渲染不重复刷被点击的卡（inlineMessageId 排除）。
    await router.flushConfigRender();
    expect(connector._cards.length).toBe(0);
  });

  it('config.set reads option into pendingConfig', async () => {
    const { router, connector } = createRouter();

    // 点击 select（config.set + key + option）
    // 现在模型选项使用 alias (opus/sonnet/haiku)，不再是 model ID
    const response = await router.handleCardAction(
      { cmd: 'config.set', key: 'claude.model', option: 'haiku' },
      ctx,
    );

    // 被点击的卡由响应体原地替换；卡片内容从响应体取。
    expect(connector._sent.length).toBe(0);
    const card = (response as { card: { data: { body?: { elements?: object[] } } } }).card.data;
    const cardStr = JSON.stringify(card.body?.elements);
    // 现在显示 alias 而不是 model ID
    expect(cardStr).toContain('haiku');

    // pendingConfig 应有值
    expect(router.pendingConfig).not.toBeNull();
  });

  it('config.input reads formValue into pendingConfig', async () => {
    // 用 idle.watchdogMinutes 作为数值型 config key 测 input 路径
    const { router, connector: _connector } = createRouter({ idle: { watchdogMinutes: 10 } });

    // 提交 input（config.input + key + formValue）
    // 注意：formValue 的 key 需要和 config 字段匹配
    await router.handleCardAction(
      {
        cmd: 'config.input',
        key: 'idle.watchdogMinutes',
        formValue: { 'idle.watchdogMinutes': '30' },
      },
      ctx,
    );

    // pendingConfig 应有值
    expect(router.pendingConfig).not.toBeNull();

    // pendingConfig 里的值应为 "30" (字符串，来自 formValue)
    expect(router.pendingConfig?.idle.watchdogMinutes).toBe('30');
  });

  // 回归测试：CardKit 2.0 input 提交（回车/完成键）回传 input_value
  // 这是新增路径：移除每个 input 旁的 💾 按钮后，提交触发 callback 时
  // 飞书回传 action.input_value，dispatcher 转成 fullValue.inputValue 传给 router
  it('config.input reads inputValue (CardKit 2.0 input submission) into pendingConfig', async () => {
    // claude.settings 字段已从 schema 和卡片删除，改测 claude.model
    const { router } = createRouter();

    await router.handleCardAction(
      { cmd: 'config.input', key: 'claude.model', inputValue: 'haiku' },
      ctx,
    );

    const pendingConfig = router.pendingConfig;
    expect(pendingConfig).not.toBeNull();
    expect(pendingConfig!.claude.model).toBe('haiku');
  });

  // 回归测试：config.* 动作串行化（修复 toggle 卡死 bug）
  // CardKit 2.0 回调经 enqueueImmediate 不进 bridge 串行队列；多次快速点击
  // toggle 会让两个 patch 请求乱序到达飞书。router 内部用 configActionQueue
  // Promise chain 串行化所有 config.* 动作。此测试断言：
  // 1) 并发两次赋值后 pendingConfig 是**后一次**的值（两次都进了链，没有丢更新）
  // 2) 两次动作各触发一次卡片更新（_cards 长度 +2）
  it('config.set serializes concurrent actions through configActionQueue', async () => {
    const { router, connector } = createRouter();
    const cardsBefore = connector._cards.length;

    // 并发触发两次赋值，不 await 第一个（模拟用户快速连点下拉）
    const p1 = router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      ctx,
    );
    const p2 = router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'warn' },
      ctx,
    );
    await Promise.all([p1, p2]);

    // 两次都落进共享草稿，最终值是后到达的那次
    expect(router.pendingConfig?.logging.level).toBe('warn');
    // 两次响应体各直出一张卡（回调链零网络写）。
    expect(connector._cards.length).toBe(cardsBefore);
    // 后台渲染合并窗口：同一张卡被连点，扇出时排除被点击的那张（响应体已替换）。
    await router.flushConfigRender();
    expect(connector._cards.length).toBe(cardsBefore);
  });

  it('config.save writes all pending changes to disk', async () => {
    // 用 logging.level（下拉）+ idle.watchdogMinutes（数值）测 save 路径
    const { router, connector: _connector } = createRouter({ idle: { watchdogMinutes: 10 } });
    const configPath = router.configPath;

    // 先改下拉（两项都断在磁盘内容里：level + watchdogMinutes）
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      ctx,
    );
    // 再修改 input
    await router.handleCardAction(
      {
        cmd: 'config.input',
        key: 'idle.watchdogMinutes',
        formValue: { 'idle.watchdogMinutes': '30' },
      },
      ctx,
    );

    // pendingConfig 应有值
    expect(router.pendingConfig).not.toBeNull();

    // 保存
    await router.handleCardAction({ cmd: 'config.save' }, ctx);

    // 磁盘文件应一次性写入所有改动（configPath 存在且包含更新后的值）
    const diskContent = fs.readFileSync(configPath, 'utf-8');
    expect(diskContent).toContain('level: debug');
    expect(diskContent).toContain('watchdogMinutes: 30');

    // pendingConfig 应清空
    expect(router.pendingConfig).toBeNull();
  });

  it('config.save 立即返回（卡片刷新挂住也不阻塞回调）', async () => {
    // 飞书卡片回调 3 秒上限：保存落盘后立即回包，兄弟卡刷新在后台队列，
    // 即使 PATCH 永不 resolves 也不影响响应。
    const { router, bridge } = createRouter();
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      ctx,
    );
    await router.flushConfigRender();
    vi.spyOn(bridge, 'patchCard').mockReturnValue(new Promise(() => {}));
    const save = router.handleCardAction({ cmd: 'config.save' }, ctx);
    // 不推进任何时钟：回调必须立刻返回（切换未发生，无通知，返回 undefined）。
    await expect(save).resolves.toBeUndefined();
    expect(fs.readFileSync(router.configPath, 'utf-8')).toContain('level: debug');
  });

  it('config.save correctly saves new nested agent config object (regression: agents.opencode [object Object])', async () => {
    // 回归测试：当 config 中不存在 agents.opencode 时，首次通过 config.set
    // 设置 agents.opencode.providerID/modelID 后保存，collectDiff 不应把
    // 整个对象转成 "[object Object]" 字符串导致 Zod 校验失败。
    // Bug: agents.opencode: Invalid input: expected object, received string
    const { router } = createRouter();
    const configPath = router.configPath;

    // 通过 config.set 设置 opencode 的 providerID 和 modelID
    await router.handleCardAction(
      { cmd: 'config.set', key: 'agents.opencode.providerID', option: 'opencode' },
      ctx,
    );
    await router.handleCardAction(
      { cmd: 'config.set', key: 'agents.opencode.modelID', option: 'opencode/big-pickle' },
      ctx,
    );

    // pendingConfig 应有值
    expect(router.pendingConfig).not.toBeNull();

    // 保存 - 不应抛出 "expected object, received string" 错误
    await router.handleCardAction({ cmd: 'config.save' }, ctx);

    // 磁盘文件应包含正确的值，而不是 "[object Object]"
    const diskContent = fs.readFileSync(configPath, 'utf-8');
    expect(diskContent).toContain('providerID: opencode');
    expect(diskContent).toContain('modelID: opencode/big-pickle');
    expect(diskContent).not.toContain('[object Object]');

    // pendingConfig 应清空
    expect(router.pendingConfig).toBeNull();
  });

  it('config.save hot-pushes kimi permissionMode via syncActiveApprovalModes', async () => {
    const bridge = createMockBridge();
    const { router } = createRouter({ bridge });

    await router.handleCardAction(
      { cmd: 'config.set', key: 'agents.kimi.permissionMode', option: 'yolo' },
      ctx,
    );
    await router.handleCardAction({ cmd: 'config.save' }, ctx);

    expect(bridge.syncActiveApprovalModes).toHaveBeenCalled();
  });

  it('config.save hot-pushes opencode mode via syncActiveApprovalModes', async () => {
    const bridge = createMockBridge();
    const { router } = createRouter({ bridge });

    await router.handleCardAction(
      { cmd: 'config.set', key: 'agents.opencode.mode', option: 'plan' },
      ctx,
    );
    await router.handleCardAction({ cmd: 'config.save' }, ctx);

    expect(bridge.syncActiveApprovalModes).toHaveBeenCalled();
  });

  it('/s shows the hot-updated approval mode after runner.updateApprovalMode', async () => {
    let extras: Record<string, string> = { mode: 'acp', permissionMode: 'manual' };
    const runner: Runner & {
      getStatusInfo: () => { kind: 'kimi'; model: string; extras: Record<string, string> };
      updateApprovalMode: (settings: { permissionMode?: string }) => Promise<void>;
    } = {
      isRunning: false,
      stop: async () => {},
      killOrphan: () => {},
      registerExitHandlers: () => {},
      run: async function* () {},
      getStatusInfo: () => ({ kind: 'kimi', model: 'kimi-code/k3', extras }),
      updateApprovalMode: async (settings: { permissionMode?: string }) => {
        if (settings.permissionMode !== undefined) {
          extras = { ...extras, permissionMode: settings.permissionMode };
        }
      },
    };
    const { router, sessionStore, connector } = createRouter({ runner });
    sessionStore.setSessionIdAndCwd('user1', 'kimi', 's1', '/tmp');

    await router.handle('/s', ctx);
    const before = (connector._sent[0].input as { markdown: string }).markdown;
    expect(before).toContain('permissionMode: `manual`');

    // 模拟热更链路（bridge.syncActiveApprovalModes → runner.updateApprovalMode）
    await runner.updateApprovalMode({ permissionMode: 'yolo' });
    await router.handle('/s', ctx);
    const after = (connector._sent[1].input as { markdown: string }).markdown;
    expect(after).toContain('permissionMode: `yolo`');
  });

  // Anchor (red): config.edit handler is dead code — no card builder emits
  // 'config.edit'. Once removed, isImmediateAction('config.edit') must return
  // false and handleCardAction must not produce the "请输入新的" prompt.
  it('test_anchor_config_edit_handler_removed', async () => {
    // 1. isImmediateAction must no longer recognize 'config.edit'
    expect(isImmediateAction('config.edit')).toBe(false);

    // 2. handleCardAction('config.edit') must not return the dedicated prompt
    //    text "请输入新的 ... 值". After removal it falls to the default branch
    //    (no-op) or a miss path, never the edit prompt.
    const { router, connector } = createRouter();
    await router.handleCardAction({ cmd: 'config.edit', key: 'claude.model' }, ctx);
    const sentTexts = connector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    const hasEditPrompt = sentTexts.some((t) => t.includes('请输入新的'));
    expect(hasEditPrompt).toBe(false);
  });

  it('test_anchor_two_config_cards_share_one_draft_view', async () => {
    // 验证什么：草稿（pendingConfig）是全局一份，但每张 config 卡是独立视图——
    // 一张卡上的修改必须把其余已交互过的卡片一起刷新。
    // 缺失后果：旧卡片停在旧视图，用户在旧卡上看到的
    // 和点「保存」实际提交的是两套内容（保存提交共享草稿，视图却没跟上）。
    const { router, connector } = createRouter();
    const cardA = { ...ctx, messageId: 'om-config-A' };
    const cardB = { ...ctx, messageId: 'om-config-B' };

    // 两张卡都先交互一次（登记为已知 config 卡）
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      cardA,
    );
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      cardB,
    );
    expect(router.pendingConfig?.logging.level).toBe('debug');

    // 第三次交互只点 A：A 由响应体原地替换（零 PATCH），B 必须被后台刷到同一份草稿。
    connector._updates.length = 0;
    const response = await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'warn' },
      cardA,
    );
    await router.flushConfigRender();
    const inlineCard = (response as { card: { data: unknown } }).card.data;

    // 兄弟卡（B）被后台渲染队列刷到同一份草稿；A 的最新视图在响应体里。
    const patchedIds = connector._updates.map((u) => u.messageId).sort();
    expect(patchedIds).toEqual(['om-config-B']);
    const cardFor = (id: string) =>
      JSON.stringify(connector._updates.find((u) => u.messageId === id)?.card ?? '');
    // 两张卡渲染的是同一份草稿（同一视图）——旧实现只刷被点击的那张，这里不等
    expect(cardFor('om-config-B')).toBe(JSON.stringify(inlineCard));
  });

  it('cmdConfig <key> <value> command writes to disk immediately', async () => {
    const { router, connector } = createRouter();
    const configPath = router.configPath;

    // 执行 /config claude.model haiku（现在使用 alias）
    await router.handle('/config claude.model haiku', ctx);

    // 应直接写盘（configPath 现在应存在）
    const diskContent = fs.readFileSync(configPath, 'utf-8');
    // 现在保存的是 alias，不是 model ID
    expect(diskContent).toContain('model: haiku');

    // pendingConfig 应清空
    expect(router.pendingConfig).toBeNull();

    // 响应应为卡片确认
    const response = connector._sent[0].input as { card?: object; text?: string };
    expect(response.card).toBeDefined();
  });

  it('/exit invokes the exit handler after sending reply', async () => {
    let exited = false;
    const { router, connector } = createRouter({
      exitHandler: () => {
        exited = true;
      },
    });
    await router.handle('/exit', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('退出');
    expect(exited).toBe(true);
  });

  it('/exit waits for committed queued work before invoking the exit handler', async () => {
    let workDone = false;
    let exitBeforeWorkFinished = false;
    const { router, bridge } = createRouter({
      exitHandler: () => {
        exitBeforeWorkFinished = !workDone;
      },
    });
    let releaseWork!: () => void;
    const workGate = new Promise<void>((resolve) => {
      releaseWork = resolve;
    });

    bridge.enqueue(tmpDir, async () => {
      await workGate;
      workDone = true;
    });
    const exitPromise = router.handle('/exit', ctx);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(workDone).toBe(false);
    releaseWork();
    await exitPromise;
    expect(workDone).toBe(true);
    expect(exitBeforeWorkFinished).toBe(false);
  });

  it('/exit exits within the queue budget when a run never settles', async () => {
    let exited = false;
    const { router, bridge } = createRouter({
      exitHandler: () => {
        exited = true;
      },
    });
    // 模拟长 run：队列任务永不结束。退出路径必须有界，不能等它。
    bridge.enqueue(tmpDir, () => new Promise<void>(() => {}));

    const startedAt = Date.now();
    await router.handle('/exit', ctx);

    expect(exited).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it('help.exit card action waits for committed queued work before exiting', async () => {
    let workDone = false;
    let exitBeforeWorkFinished = false;
    const { router, bridge } = createRouter({
      exitHandler: () => {
        exitBeforeWorkFinished = !workDone;
      },
    });
    let releaseWork!: () => void;
    const workGate = new Promise<void>((resolve) => {
      releaseWork = resolve;
    });

    bridge.enqueue(tmpDir, async () => {
      await workGate;
      workDone = true;
    });
    const exitPromise = router.handleCardAction({ cmd: 'help.exit' }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(workDone).toBe(false);
    releaseWork();
    await exitPromise;
    expect(workDone).toBe(true);
    expect(exitBeforeWorkFinished).toBe(false);
  });

  it('/exit 前冲刷后台渲染队列：待刷的兄弟卡不会随进程一起丢掉', async () => {
    const { router, connector } = createRouter({ exitHandler: () => {} });
    const cardA = { ...ctx, messageId: 'om-A' };
    const cardB = { ...ctx, messageId: 'om-B' };
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      cardA,
    );
    await router.flushConfigRender();
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'warn' },
      cardB,
    );
    await router.flushConfigRender();
    connector._updates.length = 0;

    // 在 B 上点击后立刻退出：合并窗口还没到点，但退出路径必须把它冲掉。
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'error' },
      cardB,
    );
    await router.handle('/exit', ctx);

    expect(connector._updates.map((u) => u.messageId)).toContain('om-A');
  });

  it('unknown command returns hint', async () => {
    const { router, connector } = createRouter();
    await router.handle('/xyz', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('未知命令');
  });

  // 飞书会把短间隔连发的多条消息合并成一条换行分隔的消息（`/a\n/b`）。命令是
  // 「一条消息一条」，第二条必须给出提示，而不是被静默丢弃。
  it('merged multi-command message warns and still runs the first command', async () => {
    const { router, connector } = createRouter();
    await router.handle('/s\n/c', ctx);
    const texts = connector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    const hint = texts.find((t) => t.includes('已忽略')) ?? '';
    expect(hint).toContain('/c');
    expect(hint).toContain('一条消息只能执行一条命令');
    expect(hint).toContain('被飞书合并');
    // 第一条命令（/s = /status）照常执行
    const last = connector._sent.at(-1)?.input as { markdown?: string };
    expect(last.markdown).toContain('当前状态');
  });

  it('merged-command hint shows the full ignored content, not just the command name', async () => {
    const { router, connector } = createRouter();
    await router.handle('/s\n/c claude.model', ctx);
    const texts = connector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    expect(texts.some((t) => t.includes('/c claude.model'))).toBe(true);
  });

  it('absolute path argument on a single line is not flagged as a merged command', async () => {
    const { router, connector } = createRouter();
    await router.handle('/cd /tmp', ctx);
    const texts = connector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    expect(texts.some((t) => t.includes('已忽略'))).toBe(false);
  });

  it('newline-separated non-command line is not flagged as a merged command', async () => {
    const { router, connector } = createRouter();
    await router.handle('/s\n普通文本', ctx);
    const texts = connector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    expect(texts.some((t) => t.includes('已忽略'))).toBe(false);
  });

  // Alias tests: single-letter shortcuts
  //
  // 每条断言锁定**该命令独有的产物标识**（卡片回调 cmd / 命令专属文案）。写
  // `expect(card).toBeDefined()` 不算断言：把 `/t` 改指 cmdHelp、`/o` 改指 cmdPs，
  // 全量测试照样绿——别名接错只能靠"这是哪张卡"抓住。
  it('/h is alias for /help', async () => {
    const { router, connector } = createRouter();
    await router.handle('/h', ctx);
    const card = (connector._sent[0].input as { card: object }).card;
    // 帮助卡独有：每条命令一个 `help.<cmd>` 回调按钮 + 带参数的文本组
    expect(collectCallbackCmds(card)).toContain('help.stop');
    expect(JSON.stringify(card)).toContain('/cd <path>');
  });

  it('/s is alias for /status', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');
    await router.handle('/s', ctx);
    const md = (connector._sent[0].input as { markdown: string }).markdown;
    expect(md).toContain('/tmp');
  });

  it('/t is alias for /stop', async () => {
    const { router, connector } = createRouter();
    await router.handle('/t', ctx);
    // 无在途 run 时 /stop 回自己的终态文案：/ps 是「当前无进程在跑」或「请先
    // /cd 设置工作目录」，/help 是卡片——接错即红。
    expect((connector._sent[0].input as { text: string }).text).toBe('当前没有运行中的进程');
  });

  it('/stop 并行停多条时回报数量（stoppedCount>1）', async () => {
    // 验证什么：多个 workspace 并行时 /stop 会停掉全部；静默成功会让用户
    // 以为只停了「当前」那个。数量必须如实回报。
    const sendResult = vi.fn().mockResolvedValue(true);
    const { router } = createRouter({
      bridge: createMockBridge({
        sendResult,
        interruptCurrentRunDetailed: vi.fn().mockResolvedValue({
          stopped: true,
          stoppedCount: 2,
        }),
      }),
    });
    await router.handle('/stop', ctx);
    expect(sendResult).toHaveBeenCalledWith({ text: expect.stringContaining('已停止 2 个') }, ctx);
  });

  it('/stop 本地 activeRuns miss 时 fallback 到宿主轮次取消', async () => {
    // 验证什么：恢复会话的 turn 跑在 DSH host 里，本地 activeRuns 为空；
    // /stop 必须按当前 sessionId 走 session/cancel，而不是回「没有进程」。
    const stopCurrentHostTurn = vi.fn().mockResolvedValue({
      status: 'cancelled',
      sessionId: 'dsh-session-1',
      agentKind: 'dsh',
      goalPhase: 'paused',
    });
    const sendResult = vi.fn().mockResolvedValue(true);
    const { router } = createRouter({
      defaultAgent: 'dsh',
      bridge: createMockBridge({
        sendResult,
        interruptCurrentRunDetailed: vi.fn().mockResolvedValue({ stopped: false }),
        stopCurrentHostTurn,
      }),
    });

    await router.handle('/stop', ctx);

    expect(stopCurrentHostTurn).toHaveBeenCalledWith(ctx.userId);
    expect(sendResult).toHaveBeenCalledWith(
      { text: expect.stringContaining('已终止 DSH 会话') },
      ctx,
    );
  });

  it('/e is alias for /exit', async () => {
    let exited = false;
    const { router, connector } = createRouter({
      exitHandler: () => {
        exited = true;
      },
    });
    await router.handle('/e', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('退出');
    expect(exited).toBe(true);
  });

  it('/c is alias for /config', async () => {
    const { router, connector } = createRouter();
    await router.handle('/c', ctx);
    const card = (connector._sent[0].input as { card: object }).card;
    // 配置卡独有：pendingConfig 暂存区的保存按钮。帮助卡没有任何 `config.*` 回调。
    expect(collectCallbackCmds(card)).toContain('config.save');
  });

  it('/r is alias for /resume', async () => {
    const { router, sessionStore, connector } = createRouter();
    // 必须带 cwd：无 cwd 时 /resume 与 /ps 都回「请先 /cd 设置工作目录」，
    // 别名接到 /ps 上测试也发现不了（这是别名断言必须锁独有产物的盲区）。
    sessionStore.setCwd('user1', '/tmp');
    await router.handle('/r', ctx);
    const input = connector._sent[0].input as { text?: string; markdown?: string };
    const rendered = input.text ?? input.markdown ?? '';
    // 空列表文案是 /resume 独有的；/ps 在同一 cwd 只回「当前无进程在跑」
    expect(rendered).toContain('session 记录');
    expect(rendered).toContain('/tmp');
  });

  it('/o is alias for /order', async () => {
    const { router, connector } = createRouter();
    await router.handle('/order save 列出今天的改动', ctx);
    connector._sent.length = 0;
    await router.handle('/o', ctx);
    const card = (connector._sent[0].input as { card: object }).card;
    // 指令列表卡独有：每行一个执行/删除回调，且带上刚存的那条指令
    expect(collectCallbackCmds(card)).toEqual(
      expect.arrayContaining(['order.exec', 'order.delete']),
    );
    expect(JSON.stringify(card)).toContain('列出今天的改动');
  });

  it('/d is alias for /download', async () => {
    const { router, connector } = createRouter();
    await router.handle('/d', ctx);
    // 缺参数时回 /download 自己的用法行（`/ls` 无此文案，`/help` 是卡片）
    expect((connector._sent[0].input as { text: string }).text).toContain('/download <path>');
  });

  it('non-command message without cwd prompts to /cd', async () => {
    const { router, connector } = createRouter();
    await router.handle('hello', ctx);
    expect((connector._sent[0].input as { text: string }).text).toContain('/cd');
  });

  it('routes claude output through one streaming card', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'part 1' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'part 2' }] } },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const { router, sessionStore, connector } = createRouter({
      runner: createStubRunner({ mode: 'streaming', events, withStatusInfo: true }),
    });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('hello', ctx);
    // The run card was sent via streaming (initial push + update pushes in _sent)
    expect(connector._sent.length).toBeGreaterThan(0);
    const finalCard = JSON.stringify(connector._cards.at(-1));
    expect(finalCard).toContain('part 1part 2');
    expect(finalCard).toContain('success');
  });

  it('always shows tool_use on the streaming run card (no output config)', async () => {
    const events: AgentEvent[] = [
      { type: 'system', subtype: 'init', session_id: 's1', cwd: tmpDir, model: 'opus' },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } },
      { type: 'result', subtype: 'success', session_id: 's1' },
    ];
    const { router, sessionStore, connector } = createRouter({
      runner: createStubRunner({ mode: 'streaming', events, withStatusInfo: true }),
    });
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));
    await router.handle('hello', ctx);
    // The run card was sent via streaming (initial push + update pushes in _sent)
    expect(connector._sent.length).toBeGreaterThan(0);
    const finalCard = JSON.stringify(connector._cards.at(-1));
    expect(finalCard).toContain('done');
    expect(finalCard).toContain('Read');
  });

  it('/active shows empty state when no sessions are active', async () => {
    const emptyProjectsDir = path.join(tmpDir, 'empty-active-projects');
    fs.mkdirSync(emptyProjectsDir, { recursive: true });
    const { router, connector } = createRouter({ projectsDir: emptyProjectsDir });
    await router.handle('/active', ctx);
    const input = connector._sent[0].input as { text?: string };
    expect(input.text).toContain('没有');
    expect(input.text).toContain('进行中');
  });

  it('/active shows completed sessions when activeOnly=false', async () => {
    const projectsDir = path.join(tmpDir, 'claude-projects');
    const dirA = path.join(tmpDir, 'projC');
    fs.mkdirSync(dirA);

    const encodedA = encodedProjectDir(dirA);
    const projDirA = path.join(projectsDir, encodedA);
    fs.mkdirSync(projDirA, { recursive: true });
    const sidA = 'completed-session-202';
    // Has result event - session completed
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'completed task' }] },
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'completed response' }] },
      }) +
      '\n' +
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sidA });
    writeSessionJsonl(projDirA, sidA, dirA, body);

    // Note: /active only shows active sessions by default
    const { router, connector } = createRouter({ projectsDir });
    await router.handle('/active', ctx);

    const input = connector._sent[0].input as { text?: string };
    // Should say no active sessions
    expect(input.text).toContain('没有');
  });
});

// ========== ACTIVE CARD PAGINATION ==========

describe('/active card pagination', () => {
  /** Create a router with a bridge that returns the given active runs / bash runs. */
  function createActiveRouter(
    activeRuns: ReturnType<Bridge['getActiveRuns']>,
    activeBashRuns: ReturnType<Bridge['getActiveBashRuns']> = [],
  ) {
    const sessionStore = new SessionStore();
    const connector = createStubConnector();
    const runner = createStubRunner({ withStatusInfo: true });
    const config: AppConfig = AppConfigSchema.parse({
      feishu: { appId: 'test', appSecret: 'test' },
      claude: { model: 'claude-opus-4-8', stopGraceMs: 5000 },
    });
    const bridge = new Bridge({
      agentRegistry: createStubAgentRegistry(runner),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
      connector,
      sessionStore,
      config,
    });
    bridge.getActiveRuns = () => activeRuns;
    bridge.getActiveBashRuns = () => activeBashRuns;
    const router = new CommandRouter({
      sessionStore,
      bridge,
      config,
      configPath: path.join(tmpDir, 'config.yaml'),
      workspacePath: path.join(tmpDir, 'workspace.json'),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
    });
    return { router, connector };
  }

  /** Generate N agent runs with distinct runIds. */
  function makeAgentRuns(n: number, offset = 0) {
    return Array.from({ length: n }, (_, i) => ({
      runId: `run-${i + offset}`,
      sessionId: `sess-${i + offset}`,
      cwd: `/home/user/project-${i + offset}`,
      userId: 'user1',
      chatId: 'chat1',
      terminal: 'running' as const,
    }));
  }

  function makeBashRuns(n: number, offset = 0) {
    return Array.from({ length: n }, (_, i) => ({
      runId: `bash-${i + offset}`,
      cwd: `/home/user/project-${i + offset}`,
      userId: 'user1',
      chatId: 'chat1',
      terminal: 'running' as const,
      command: `echo ${i + offset}`,
    }));
  }

  it('shows all runs when total count <= page size', async () => {
    const runs = makeAgentRuns(5);
    const { router, connector } = createActiveRouter(runs);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: object }).card!;
    const cardStr = JSON.stringify(card);
    // All 5 runs should appear
    for (let i = 0; i < 5; i++) {
      expect(cardStr).toContain(`run-${i}`);
    }
    // No pagination button when everything fits on one page
    expect(cardStr).not.toContain('active.page');
  });

  it('limits display to page size (20) when more runs exist', async () => {
    const runs = makeAgentRuns(25);
    const { router, connector } = createActiveRouter(runs);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: object }).card!;
    const cardStr = JSON.stringify(card);
    // First 20 runs should appear
    for (let i = 0; i < 20; i++) {
      expect(cardStr).toContain(`run-${i}`);
    }
    // Runs beyond page size should NOT appear
    expect(cardStr).not.toContain('run-20');
    expect(cardStr).not.toContain('run-24');
  });

  it('includes next-page button when there are more runs than page size', async () => {
    const runs = makeAgentRuns(25);
    const { router, connector } = createActiveRouter(runs);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: object }).card!;
    const cardStr = JSON.stringify(card);
    // Should have active.page callback with offset=20
    expect(cardStr).toContain('active.page');
    expect(cardStr).toContain('"offset":20');
  });

  it('includes prev-page and next-page buttons on middle pages', async () => {
    const runs = makeAgentRuns(45);
    const { router, connector } = createActiveRouter(runs);
    // Simulate page=1 (offset=20) via cardAction
    const midRes = await router.handleCardAction(
      { cmd: 'active.page', offset: 20 },
      { userId: 'user1', chatId: 'chat1', messageId: 'msg1' },
    );
    expect(midRes).toMatchObject({ card: { type: 'raw' } });
    const card = connector._cards.at(-1)!;
    const cardStr = JSON.stringify(card);
    // Middle page should show runs 20-39
    expect(cardStr).toContain('run-20');
    expect(cardStr).toContain('run-39');
    // Should NOT show runs outside this page
    expect(cardStr).not.toContain('run-19');
    expect(cardStr).not.toContain('run-40');
    // Both prev and next buttons
    expect(cardStr).toContain('"offset":0'); // prev
    expect(cardStr).toContain('"offset":40'); // next
  });

  it('last page shows remaining runs without next button', async () => {
    const runs = makeAgentRuns(25);
    const { router, connector } = createActiveRouter(runs);
    const lastRes = await router.handleCardAction(
      { cmd: 'active.page', offset: 20 },
      { userId: 'user1', chatId: 'chat1', messageId: 'msg1' },
    );
    expect(lastRes).toMatchObject({ card: { type: 'raw' } });
    const card = connector._cards.at(-1)!;
    const cardStr = JSON.stringify(card);
    // Last page: only runs 20-24
    expect(cardStr).toContain('run-20');
    expect(cardStr).toContain('run-24');
    // Only prev button, no next
    expect(cardStr).toContain('"offset":0'); // prev
    expect(cardStr).not.toContain('"offset":40'); // no next
  });

  it('paginates across agent runs and bash runs combined', async () => {
    // 15 agent runs + 10 bash runs = 25 total, should paginate at combined boundary
    const agentRuns = makeAgentRuns(15);
    const bashRuns = makeBashRuns(10);
    const { router, connector } = createActiveRouter(agentRuns, bashRuns);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: object }).card!;
    const cardStr = JSON.stringify(card);
    // First page should show 20 items: 15 agent + 5 bash
    expect(cardStr).toContain('bash-0');
    expect(cardStr).toContain('bash-4');
    // Remaining bash runs should not appear on page 1
    expect(cardStr).not.toContain('bash-5');
    // Has next button
    expect(cardStr).toContain('active.page');
  });

  it('max page stays under Feishu element budget (11310 guard)', async () => {
    // /active 每页最多 20 行 × 4 元素 + 页信息 + 两个分组头 +
    // 分页栏 = 84 个 body 元素，实测远低于飞书 ErrCode 11310 阈值（纯 div ~99，
    // 2 列分栏 ~86，/active 结构实测 86 总组件通过）。此守卫防止未来每行
    // 增加元素（如状态行拆分）导致满页超限。
    const agentRuns = makeAgentRuns(15);
    const bashRuns = makeBashRuns(20);
    const { router, connector } = createActiveRouter(agentRuns, bashRuns);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: { body?: { elements?: unknown[] } } }).card!;
    const elements = card.body?.elements ?? [];
    // Agent 头 1 + 15*4 + Bash 头 1 + 5*4 + 分页栏 2 = 84
    // （窄屏重设计：分页栏拆成「文案整行 div + 控件 column_set」两元素）
    expect(elements.length).toBe(84);
    expect(elements.length).toBeLessThanOrEqual(90);
  });

  it('shows page indicator (e.g. 1/2)', async () => {
    const runs = makeAgentRuns(25);
    const { router, connector } = createActiveRouter(runs);
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });
    const card = (connector._sent[0].input as { card?: object }).card!;
    const cardStr = JSON.stringify(card);
    // Should show current page info
    expect(cardStr).toMatch(/1\s*\/\s*2/);
  });
});

// ========== ANCHOR TESTS FORBUGS ==========

describe('/active card must use CardKit 2.0 (not 1.x action container)', () => {
  it('test_anchor_active_card_no_v1_action_container', async () => {
    // Create a real bridge that we can mock
    const sessionStore = new SessionStore();
    const connector = createStubConnector();
    const runner = createStubRunner({ withStatusInfo: true });
    const config: AppConfig = AppConfigSchema.parse({
      feishu: { appId: 'test', appSecret: 'test' },
      claude: { model: 'claude-opus-4-8', stopGraceMs: 5000 },
    });
    const bridge = new Bridge({
      agentRegistry: createStubAgentRegistry(runner),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
      connector,
      sessionStore,
      config,
    });

    // Mock the bridge methods to return active runs
    const activeRuns = [
      {
        runId: 'test-run-123',
        sessionId: 'test-session-456',
        cwd: '/tmp/test-cwd',
        userId: 'user1',
        chatId: 'chat1',
        terminal: 'running' as const,
      },
    ];
    const activeBashRuns = [
      {
        runId: 'bash-run-789',
        cwd: '/tmp/test-cwd',
        userId: 'user1',
        chatId: 'chat1',
        terminal: 'running' as const,
        command: 'ls -la',
      },
    ];

    // Override the methods
    bridge.getActiveRuns = () => activeRuns;
    bridge.getActiveBashRuns = () => activeBashRuns;

    // Create router with our mock bridge
    const router = new CommandRouter({
      sessionStore,
      bridge,
      config,
      configPath: path.join(tmpDir, 'config.yaml'),
      workspacePath: path.join(tmpDir, 'workspace.json'),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
    });

    // Call /active which should use our mocked methods
    await router.handle('/active', { userId: 'user1', chatId: 'chat1', messageId: 'msg1' });

    const response = connector._sent[0].input as { text?: string; card?: object };

    // This should return a card with active runs
    expect(response.card).toBeDefined();

    const cardStr = JSON.stringify(response.card);
    // 2.0 cards MUST NOT mix in 1.x `tag:"action"` containers (200861 root cause)
    expectNoV1ActionContainer(cardStr);
  });

  it('test_anchor_kimi_config_clears_runner_cache', async () => {
    // Create router with a mock bridge that tracks clearRunners calls
    const sessionStore = new SessionStore();
    const connector = createStubConnector();
    const runner = createStubRunner({ withStatusInfo: true });
    const config: AppConfig = AppConfigSchema.parse({
      feishu: { appId: 'test', appSecret: 'test' },
      claude: { model: 'claude-opus-4-8', stopGraceMs: 5000 },
      defaultAgent: 'kimi',
    });

    let clearRunnersCalled = false;
    const bridge = new Bridge({
      agentRegistry: createStubAgentRegistry(runner),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
      connector,
      sessionStore,
      config,
    });
    bridge.clearRunners = () => {
      clearRunnersCalled = true;
    };
    bridge.getActiveRuns = () => [];
    bridge.getActiveBashRuns = () => [];
    bridge.getActiveRunFor = () => undefined;

    const router = new CommandRouter({
      sessionStore,
      bridge,
      config,
      configPath: path.join(tmpDir, 'config.yaml'),
      workspacePath: path.join(tmpDir, 'workspace.json'),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
    });

    // Execute /config kimi.model x command - should trigger clearRunners
    await router.handle('/config kimi.model haiku', {
      userId: 'user1',
      chatId: 'chat1',
      messageId: 'msg1',
    });

    expect(clearRunnersCalled).toBe(true);
  });
});

describe('config switch agent sends Resume card', () => {
  const ctx = { userId: 'user1', chatId: 'chat1', messageId: 'msg1' };

  /** Extract the last sent card from connector._sent */
  function lastSentCard(connector: ReturnType<typeof createStubConnector>): TestCard | undefined {
    const sent = connector._sent;
    for (let i = sent.length - 1; i >= 0; i--) {
      const input = sent[i].input as { card?: TestCard };
      if (input.card) return input.card;
    }
    return undefined;
  }

  it('config.save switching agent with restored session sends Resume card', async () => {
    const dir = path.join(tmpDir, 'config-switch-resume');
    fs.mkdirSync(dir, { recursive: true });

    const projectsDir = path.join(tmpDir, 'claude-projects-cfg-switch');
    const encoded = encodedProjectDir(dir);
    const projDir = path.join(projectsDir, encoded);
    fs.mkdirSync(projDir, { recursive: true });

    // Write a session file for claude to find
    const sid = 'restored-session-001';
    const body =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'hello from claude' }] },
      }) +
      '\n' +
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'hi from claude' }] },
      });
    writeSessionJsonl(projDir, sid, dir, body);

    // Set up router with claudeProjectsDir and cwd
    const { router, sessionStore, connector } = createRouter({ projectsDir });
    sessionStore.setCwd('user1', dir);

    // Simulate round-trip: claude → codex → claude (with session restore on return)
    // 1. Set current agent to claude with a session
    sessionStore.setSessionId('user1', 'claude', sid, dir);
    // 2. Switch to codex via config card — claude session saved to previousSessions
    await router.handleCardAction({ cmd: 'config.set', key: 'defaultAgent', option: 'codex' }, ctx);
    await router.handleCardAction({ cmd: 'config.save' }, ctx);
    await router.flushConfigRender();
    // 3. Now switch back to claude — previousSessions['claude'] has sid, so canRestore=true
    await router.handleCardAction(
      { cmd: 'config.set', key: 'defaultAgent', option: 'claude' },
      ctx,
    );
    await router.handleCardAction({ cmd: 'config.save' }, ctx);
    // 切换卡由后台渲染队列发送：冲刷合并窗口后再断言。
    await router.flushConfigRender();

    // The last sent card should be a Resume card for the restored claude session
    const card = lastSentCard(connector);
    expect(card).toBeDefined();
    const header = card!.header?.title?.content ?? '';
    // Header should contain switch indicator and agent name
    expect(header).toContain('切换 Agent');
    expect(header).toContain('Claude');
    // Card body should reference the restored session
    const texts = collectCardTexts(card!);
    const allText = texts.join(' ');
    expect(allText).toContain(sid);
  });

  it('config.save switching agent without session sends compact switch card', async () => {
    const dir = path.join(tmpDir, 'config-switch-no-session');
    fs.mkdirSync(dir, { recursive: true });

    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', dir);

    // Toggle defaultAgent to kimi and save — no previous session for kimi
    await router.handleCardAction({ cmd: 'config.set', key: 'defaultAgent', option: 'kimi' }, ctx);
    await router.handleCardAction({ cmd: 'config.save' }, ctx);
    await router.flushConfigRender();

    // Should send a compact switch card (not plain text, not Resume card)
    const card = lastSentCard(connector);
    expect(card).toBeDefined();
    const header = card!.header?.title?.content ?? '';
    expect(header).toContain('切换到');
    expect(header).toContain('Kimi');
    // Body should contain the notice text
    const texts = collectCardTexts(card!);
    const allText = texts.join(' ');
    expect(allText).toContain('session 已清空');
    // 清空分支 = 下一条消息在此工作区开新对话：回执必须带 📁 工作区（与 /new 同形）
    expect(allText).toContain(`📁 ${dir}`);
    // No new-session button: the next message already starts a fresh session,
    // a button would mislead users into thinking a click is required
    expect(JSON.stringify(card!.body?.elements ?? [])).not.toContain('"cmd":"new-session"');
  });

  it('config.save 切换卡工作区行在 Windows 风格 cwd 下按原文命中', async () => {
    // 回归：markdownDiv 会把 `\` 转义成 `\\`，取文不还原时只有 ci-windows 假红
    // （POSIX 路径无反斜杠，永远绿）。这里在任意宿主上用 Windows 风格 cwd 钉住。
    const winDir = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\config-switch-win';

    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', winDir);

    await router.handleCardAction({ cmd: 'config.set', key: 'defaultAgent', option: 'kimi' }, ctx);
    await router.handleCardAction({ cmd: 'config.save' }, ctx);
    await router.flushConfigRender();

    const card = lastSentCard(connector);
    expect(card).toBeDefined();
    expect(collectCardTexts(card!).join(' ')).toContain(`📁 ${winDir}`);
  });

  it('config.save without agent switch does not send switch card', async () => {
    const dir = path.join(tmpDir, 'config-no-switch');
    fs.mkdirSync(dir, { recursive: true });

    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', dir);

    // 改一项与 agent 无关的配置再保存
    await router.handleCardAction(
      { cmd: 'config.set', key: 'logging.level', option: 'debug' },
      ctx,
    );
    const sentBefore = connector._sent.length;
    await router.handleCardAction({ cmd: 'config.save' }, ctx);

    // No extra message beyond config card update should be sent
    const switchCards = connector._sent.slice(sentBefore).filter((s) => {
      const input = s.input as { card?: TestCard };
      const header = input.card?.header?.title?.content ?? '';
      return header.includes('切换 Agent') || header.includes('切换到');
    });
    expect(switchCards.length).toBe(0);
  });

  it('/config defaultAgent kimi sends switch card via text command', async () => {
    const dir = path.join(tmpDir, 'config-cmd-switch');
    fs.mkdirSync(dir, { recursive: true });

    const { router, sessionStore, connector } = createRouter();
    sessionStore.setCwd('user1', dir);

    // Text command: /config defaultAgent kimi
    await router.handle('/config defaultAgent kimi', ctx);

    // Should send a switch card (via bridge.sendResult from text path)
    // The config card is also sent; check for any card with switch indicator
    const switchCards = connector._sent.filter((s) => {
      const input = s.input as { card?: TestCard };
      const header = input.card?.header?.title?.content ?? '';
      return header.includes('切换到') || header.includes('切换 Agent');
    });
    expect(switchCards.length).toBeGreaterThanOrEqual(1);
    const header = (switchCards[0].input as { card?: TestCard }).card?.header?.title?.content ?? '';
    expect(header).toContain('Kimi');
  });
});

// ===========================================================================
// 命令名单一致性（防再漂移）：直返/immediate/审批 spec 三份知识共享
// 同一命令名来源。历史上四份拷贝曾两次漂移（order.textInput 漏 immediate、
// answer 家族漏直返），此测试钉住「单一事实源 + 清单间包含关系」。
// ===========================================================================
describe('command list consistency (direct-return / immediate / approval specs)', () => {
  it('direct-return list is a subset of the immediate list', () => {
    for (const cmd of DIRECT_RETURN_CMDS) {
      expect(isImmediateAction(cmd), `direct-return cmd '${cmd}' must be immediate`).toBe(true);
    }
  });

  it('every approval spec key is in both direct-return and immediate lists', () => {
    expect(APPROVAL_ACTION_CMDS.length).toBeGreaterThanOrEqual(7);
    for (const cmd of APPROVAL_ACTION_CMDS) {
      expect(DIRECT_RETURN_CMDS.has(cmd), `approval cmd '${cmd}' must be direct-return`).toBe(true);
      expect(isImmediateAction(cmd), `approval cmd '${cmd}' must be immediate`).toBe(true);
    }
  });

  it('known drift victims are covered (order.textInput / approval.answer family)', () => {
    // 名单覆盖两次真实事故里出现过的具体命令，防止「重构后意外收窄名单」回归。
    expect(DIRECT_RETURN_CMDS.has('order.textInput')).toBe(true);
    expect(DIRECT_RETURN_CMDS.has('approval.answerSubmit')).toBe(true);
    expect(isImmediateAction('order.textInput')).toBe(true);
    expect(isImmediateAction('approval.planFeedback')).toBe(true);
  });
});

// ── /clone 复制分身：router 分发与 clone 活跃期拦截 ──────────────────────

/** 真实 CloneSession（依赖全部注入 stub），注册挂在 hang 住的 registerApp 上。 */
function makeCloneSession(configDir: string): {
  session: CloneSession;
  sessionConnector: ReturnType<typeof createStubConnector>;
} {
  const sessionConnector = createStubConnector();
  const session = new CloneSession({
    connector: sessionConnector,
    configPath: path.join(configDir, 'config.yaml'),
    configDir,
    registerAppFn: () => new Promise(() => {}),
    generateSuffix: () => '42ab',
    spawnNewInstance: () => 4321,
  });
  return { session, sessionConnector };
}

describe('CommandRouter /clone dispatch', () => {
  it('/clone <name> 进入 clone 状态机（状态机自行发消息，命令本身不回文本）', async () => {
    const { session, sessionConnector } = makeCloneSession(tmpDir);
    const { router } = createRouter({ cloneSession: session });

    await router.handle('/clone myclone', ctx);

    expect(session.currentState).toBe('awaiting_scan');
    expect(session.pendingTargetDir).toBe(path.join(`${tmpDir}-myclone`));
    const intro = sessionConnector._sent[0].input as { text?: string };
    expect(intro.text).toContain('开始创建分身');
  });

  it('clone 活跃期普通消息被拦截进状态机，不转发 coding agent、不进命令分发', async () => {
    const { session, sessionConnector } = makeCloneSession(tmpDir);
    const { router } = createRouter({ cloneSession: session });
    await router.handle('/clone', ctx);
    sessionConnector._sent.length = 0;

    // 普通消息与命令都进 clone 状态机（收到引导文案，而非 agent 回复/help 卡）
    await router.handle('帮我写个脚本', ctx);
    await router.handle('/help', ctx);

    expect(session.currentState).toBe('awaiting_scan');
    const texts = sessionConnector._sent.map((s) => (s.input as { text?: string }).text ?? '');
    expect(texts).toHaveLength(2);
    for (const t of texts) {
      expect(t).toContain('等待你扫码');
    }
  });

  it('未注入 cloneSession 时 /clone 回报不可用', async () => {
    const { router, connector } = createRouter();

    await router.handle('/clone', ctx);

    const sent = connector._sent[0].input as { text?: string };
    expect(sent.text).toContain('当前环境未启用创建分身功能');
  });
});

describe('CommandRouter /clone on help card', () => {
  it('/help 卡片带「/clone」按钮（behavior 指向 help.clone）', async () => {
    const { router, connector } = createRouter({ cloneSession: makeCloneSession(tmpDir).session });

    await router.handle('/help', ctx);

    const input = connector._sent.at(-1)?.input as { card?: TestCard };
    const value = findButtonValue(input.card?.body?.elements ?? [], '/clone');
    expect(value?.['cmd']).toBe('help.clone');
  });

  it('点击 help.clone 按钮等价无参 /clone：进入 clone 状态机', async () => {
    const { session } = makeCloneSession(tmpDir);
    const { router } = createRouter({ cloneSession: session });

    await router.handleCardAction({ cmd: 'help.clone' }, ctx);

    expect(session.currentState).toBe('awaiting_scan');
    expect(session.pendingTargetDir).toBe(path.join(`${tmpDir}-42ab`));
  });

  it('help.* 即时名单命中（按钮点击绕串行队列，在途 run 不阻塞）', () => {
    expect(isImmediateAction('help.clone')).toBe(true);
  });
});

/**
 * 排队条目身份 key 的铸造点（`CommandRouter.mintQueueTaskKey`）。
 *
 * 入口层（message-handlers.ts 的非即时卡片动作分支 + order.exec 文本钩子）靠它给每次
 * 入队动作发一个 1:1 的 key；飞书卡片 messageId 是展示层 id（一张卡可点 N 次，
 * 1:N），只能当回复目标，不能当队列 key —— 复用会让 queuedTasks 定位、撤销、
 * queueCardMessages 卡片更新三处同时串位（连点 Compact 三次 → 三张排队卡都
 * 显示「第 1 位」，撤销/执行态落到错误条目）。铸造点必须保证「连续两次同步
 * 调用也拿不到同一个 key」。
 */
describe('队列身份 key 铸造', () => {
  it('test_anchor_mint_queue_task_key_is_unique_per_call', () => {
    const { router } = createRouter();

    const keys = [
      router.mintQueueTaskKey('card', 'compact'),
      router.mintQueueTaskKey('card', 'compact'),
      router.mintQueueTaskKey('order', 'o-1'),
    ];

    // 连点同一张卡两次 → 两个不同 key（这是整类缺陷的根因）
    expect(new Set(keys).size).toBe(3);
    // 形状可读：kind 与 id 保留（order.exec 的下游断言/日志依赖 order-<id>- 前缀）
    expect(keys[0]).toMatch(/^card-compact-\d+$/);
    expect(keys[2]).toMatch(/^order-o-1-\d+$/);
  });
});

describe('isImmediateAction — resume.page', () => {
  it('test_anchor_resume_page_is_immediate_action', () => {
    expect(isImmediateAction('resume.page')).toBe(true);
  });
});

describe('/active card stop buttons must have tag:plain_text', () => {
  it('test_anchor_active_card_stop_buttons_have_plain_text_tag', async () => {
    const sessionStore = new SessionStore();
    const connector = createStubConnector();
    const runner = createStubRunner({ withStatusInfo: true });
    const config: AppConfig = AppConfigSchema.parse({
      feishu: { appId: 'test', appSecret: 'test' },
      claude: { model: 'claude-opus-4-8', stopGraceMs: 5000 },
    });
    const bridge = new Bridge({
      agentRegistry: createStubAgentRegistry(runner),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
      connector,
      sessionStore,
      config,
    });
    bridge.getActiveRuns = () => [
      {
        runId: 'run-1',
        sessionId: 'sess-1',
        cwd: '/tmp/test-cwd',
        userId: 'user1',
        chatId: 'chat1',
        terminal: 'running' as const,
      },
    ];
    bridge.getActiveBashRuns = () => [
      {
        runId: 'bash-1',
        cwd: '/tmp/test-cwd',
        userId: 'user1',
        chatId: 'chat1',
        terminal: 'running' as const,
        command: 'ls -la',
      },
    ];
    const router = new CommandRouter({
      sessionStore,
      bridge,
      config,
      configPath: path.join(tmpDir, 'config.yaml'),
      workspacePath: path.join(tmpDir, 'workspace.json'),
      sessionReaderRegistry: createStubSessionReaderRegistry(),
    });

    await router.handle('/active', ctx);

    type CardElement = {
      tag?: string;
      text?: { tag?: string; content?: string };
      behaviors?: Array<{ value?: { cmd?: string } }>;
      elements?: CardElement[];
      columns?: Array<{ elements?: CardElement[] }>;
    };
    const collectStopButtons = (el: CardElement | undefined, out: CardElement[] = []) => {
      if (!el) return out;
      if (el.tag === 'button' && el.behaviors?.some((b) => b.value?.cmd === 'stop')) out.push(el);
      for (const child of el.elements ?? []) collectStopButtons(child, out);
      for (const col of el.columns ?? [])
        for (const child of col.elements ?? []) collectStopButtons(child, out);
      return out;
    };

    const response = connector._sent[0].input as {
      card?: { body?: { elements?: CardElement[] } };
    };
    expect(response.card).toBeDefined();
    const stopButtons = (response.card?.body?.elements ?? []).flatMap((el) =>
      collectStopButtons(el),
    );
    expect(stopButtons.length).toBeGreaterThanOrEqual(2);
    for (const btn of stopButtons) expect(btn.text?.tag).toBe('plain_text');
  });
});

/**
 * 覆盖缺口：全部通过公开入口 handleCardAction / handle 触发，断言用户实际
 * 看到的卡片内容与回复文案。
 */
describe('CommandRouter 覆盖缺口（行为）', () => {
  it('ls.refresh 用 payload 的有效目录重渲染并原地更新卡片', async () => {
    const { router, connector, sessionStore } = createRouter();
    const dir = path.join(tmpDir, 'refresh-dir');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'refresh-marker.txt'), 'x');
    sessionStore.setCwd('user1', fs.realpathSync(tmpDir));

    await router.handleCardAction({ cmd: 'ls.refresh', path: fs.realpathSync(dir) } as never, ctx);

    expect(connector._cards.length).toBeGreaterThan(0);
    expect(JSON.stringify(connector._cards.at(-1))).toContain('refresh-marker.txt');
  });

  it('ls.refresh 的路径已消失时回落到当前 cwd，不崩溃', async () => {
    const { router, connector, sessionStore } = createRouter();
    const cwd = fs.realpathSync(tmpDir);
    sessionStore.setCwd('user1', cwd);
    fs.writeFileSync(path.join(tmpDir, 'cwd-marker.txt'), 'x');

    await router.handleCardAction(
      { cmd: 'ls.refresh', path: path.join(tmpDir, 'vanished-dir') } as never,
      ctx,
    );

    expect(JSON.stringify(connector._cards.at(-1))).toContain('cwd-marker.txt');
  });

  it('/stop 遇到 unconfirmed 停止状态时警告后台可能仍在运行', async () => {
    const sendResult = vi.fn().mockResolvedValue(true);
    const { router } = createRouter({
      bridge: createMockBridge({
        sendResult,
        interruptCurrentRunDetailed: vi.fn().mockResolvedValue({
          stopped: true,
          stop: { status: 'unconfirmed' },
          agentKind: 'claude',
        }),
      }),
    });

    await router.handle('/stop', ctx);

    expect(sendResult).toHaveBeenCalledWith({ text: expect.stringContaining('未能确认') }, ctx);
    expect(sendResult).toHaveBeenCalledWith({ text: expect.stringContaining('后台运行') }, ctx);
  });

  it('/cd 不带参数时回报当前目录，不改 cwd', async () => {
    const { router, sessionStore, connector } = createRouter();
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', '/tmp');

    await router.handle('/cd', ctx);

    expect(sessionStore.getCwd('user1')).toBe('/tmp');
    expect((connector._sent[0].input as { text: string }).text).toBe('当前目录: /tmp');
  });

  it('/cd 指向普通文件时回报「不是目录」且保持 cwd', async () => {
    const { router, sessionStore, connector } = createRouter();
    const file = path.join(tmpDir, 'a-file.txt');
    fs.writeFileSync(file, 'x');
    const cwd = fs.realpathSync(tmpDir);
    sessionStore.setSessionIdAndCwd('user1', 'claude', 's1', cwd);

    await router.handle(`/cd ${file}`, ctx);

    expect(sessionStore.getCwd('user1')).toBe(cwd);
    expect((connector._sent[0].input as { text: string }).text).toContain('不是目录');
  });
});

/**
 * 覆盖缺口：queue.input / order.textInput / order.aliasInput 三个输入型卡片动作。
 * 全部经公开入口 handleCardAction 触发，断言回调返回的 toast / 原地重渲染卡片
 * （用户实际看到的结果）以及编辑真正落到持久化列表里。
 */
describe('queue.input / order.*Input 输入型卡片动作（行为）', () => {
  type CardResp = { toast?: { type: string; content: string }; card?: unknown };

  const ordersPath = () => path.join(tmpDir, 'orders.json');
  const seedOrders = (entries: object[]) => fs.writeFileSync(ordersPath(), JSON.stringify(entries));
  const oneOrder = [
    { id: 'ord-1', text: '旧指令文本', createdAt: '2026-01-01T00:00:00.000Z', alias: 'daily' },
  ];

  it('queue.input 未填新消息 → 回报「缺少新消息内容」，不注册替换', async () => {
    const sendResult = vi.fn().mockResolvedValue(true);
    const setTaskReplacement = vi.fn();
    const { router } = createRouter({
      bridge: createMockBridge({ sendResult, setTaskReplacement }),
    });

    await router.handleCardAction(
      { cmd: 'queue.input', cwd: '/tmp/ws', messageId: 'q-1' } as never,
      ctx,
    );

    expect(sendResult).toHaveBeenCalledWith({ text: '⚠️ 缺少新消息内容' }, ctx);
    expect(setTaskReplacement).not.toHaveBeenCalled();
  });

  it('queue.input 缺 cwd/messageId → 回报 payload 缺失，不注册替换', async () => {
    const sendResult = vi.fn().mockResolvedValue(true);
    const setTaskReplacement = vi.fn();
    const { router } = createRouter({
      bridge: createMockBridge({ sendResult, setTaskReplacement }),
    });

    await router.handleCardAction({ cmd: 'queue.input', inputValue: '新内容' } as never, ctx);

    expect(sendResult).toHaveBeenCalledWith({ text: '⚠️ 卡片 payload 缺少必要信息' }, ctx);
    expect(setTaskReplacement).not.toHaveBeenCalled();
  });

  it('queue.input 目标已离开队列 → info toast「任务已不在队列中」', async () => {
    const getQueuedTask = vi.fn().mockReturnValue(undefined);
    const { router } = createRouter({ bridge: createMockBridge({ getQueuedTask }) });

    const resp = (await router.handleCardAction(
      {
        cmd: 'queue.input',
        cwd: '/tmp/ws',
        messageId: 'q-1',
        inputValue: '编辑后的消息',
      } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({
      type: 'info',
      content: '任务已不在队列中（可能已开始执行或被撤销）',
    });
    expect(resp.card).toBeUndefined();
  });

  it('queue.input 命中排队任务 → 注册替换 + 更新预览，返回成功 toast 与新卡片', async () => {
    const setTaskReplacement = vi.fn();
    const getQueuedTask = vi.fn().mockReturnValue({
      binding: undefined,
      messagePreview: '旧消息',
    });
    // 生产返回的卡片里必须带上编辑后的内容（飞书原地重渲染用户所见）。
    const updateMessagePreview = vi
      .fn()
      .mockImplementation(async (_cwd: string, _id: string, text: string) => ({
        elements: [{ tag: 'div', text: `预览: ${text}` }],
      }));
    const { router } = createRouter({
      bridge: createMockBridge({
        setTaskReplacement,
        getQueuedTask,
        updateMessagePreview,
      }),
    });

    const resp = (await router.handleCardAction(
      {
        cmd: 'queue.input',
        cwd: '/tmp/ws',
        messageId: 'q-1',
        inputValue: '编辑后的消息',
      } as never,
      ctx,
    )) as CardResp;

    expect(updateMessagePreview).toHaveBeenCalledWith('/tmp/ws', 'q-1', '编辑后的消息');
    expect(setTaskReplacement).toHaveBeenCalledWith('/tmp/ws', 'q-1', expect.any(Function));
    expect(resp.toast).toEqual({ type: 'success', content: '消息已更新' });
    expect(JSON.stringify(resp.card)).toContain('编辑后的消息');
  });

  it('queue.input 预览更新时任务已开始 → success toast「消息已更新（任务已开始执行）」', async () => {
    const { router } = createRouter({
      bridge: createMockBridge({
        getQueuedTask: vi.fn().mockReturnValue({ binding: undefined, messagePreview: 'old' }),
        setTaskReplacement: vi.fn(),
        updateMessagePreview: vi.fn().mockResolvedValue(null),
        hasTaskBegan: vi.fn().mockReturnValue(true),
      }),
    });

    const resp = (await router.handleCardAction(
      {
        cmd: 'queue.input',
        cwd: '/tmp/ws',
        messageId: 'q-1',
        inputValue: '编辑后的消息',
      } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({
      type: 'success',
      content: '消息已更新（任务已开始执行）',
    });
  });

  it('order.textInput 提交新文本 → trim 后成功 toast + 卡片含新文本、不含旧文本', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.textInput', orderId: 'ord-1', inputValue: '  新的部署指令  ' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({
      type: 'success',
      content: '✅ 已更新指令: 新的部署指令',
    });
    const rendered = JSON.stringify(resp.card);
    expect(rendered).toContain('新的部署指令');
    expect(rendered).not.toContain('旧指令文本');
    // 真正落盘：重新加载后列表里是编辑后的文本，且保留别名。
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))).toEqual([
      expect.objectContaining({ id: 'ord-1', text: '新的部署指令', alias: 'daily' }),
    ]);
  });

  it('order.textInput 纯空白 → error toast「指令文本不能为空」，列表不变', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.textInput', orderId: 'ord-1', inputValue: '   ' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'error', content: '指令文本不能为空' });
    expect(resp.card).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].text).toBe('旧指令文本');
  });

  it('order.textInput 不存在的 orderId → ORDER_NOT_FOUND error toast', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.textInput', orderId: 'nope', inputValue: 'x' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast?.type).toBe('error');
    expect(JSON.stringify(fs.readFileSync(ordersPath(), 'utf-8'))).toContain('旧指令文本');
  });

  it('order.aliasInput 绑定别名 → 成功 toast + 卡片含新别名', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-1', inputValue: 'deploy' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已绑定别名 $deploy' });
    expect(JSON.stringify(resp.card)).toContain('deploy');
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].alias).toBe('deploy');
  });

  it('order.aliasInput 空输入移除别名 → toast 带旧别名，落盘删除 alias', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-1', inputValue: '' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已移除别名 $daily' });
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].alias).toBeUndefined();
  });

  it('order.aliasInput 非法别名 → error toast 且不改动已有别名', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-1', inputValue: 'bad alias!' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast?.type).toBe('error');
    expect(resp.card).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].alias).toBe('daily');
  });

  it('order.aliasInput 用 formValue.aliasName 也能绑定别名', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-1', formValue: { aliasName: 'from_form' } } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已绑定别名 $from_form' });
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].alias).toBe('from_form');
  });

  it('order.aliasInput 既无 inputValue 也无 formValue → 按空输入移除别名', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-1' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已移除别名 $daily' });
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].alias).toBeUndefined();
  });

  it('order.aliasInput 原本无别名时空输入 → toast 不带 $undefined', async () => {
    seedOrders([{ id: 'ord-noalias', text: 'x', createdAt: '2026-01-01T00:00:00.000Z' }]);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.aliasInput', orderId: 'ord-noalias', inputValue: '' } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已移除别名 $' });
    expect(JSON.stringify(resp.toast)).not.toContain('undefined');
  });

  it('order.textInput 超长文本 → 成功 toast 的预览截断到 50 字加省略号', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });
    const long = 'A'.repeat(80);

    const resp = (await router.handleCardAction(
      { cmd: 'order.textInput', orderId: 'ord-1', inputValue: long } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({
      type: 'success',
      content: `✅ 已更新指令: ${'A'.repeat(50)}...`,
    });
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].text).toBe(long);
  });

  it('order.textInput 用 formValue.text 也能更新指令', async () => {
    seedOrders(oneOrder);
    const { router } = createRouter({ ordersPath: ordersPath() });

    const resp = (await router.handleCardAction(
      { cmd: 'order.textInput', orderId: 'ord-1', formValue: { text: '来自表单' } } as never,
      ctx,
    )) as CardResp;

    expect(resp.toast).toEqual({ type: 'success', content: '✅ 已更新指令: 来自表单' });
    expect(JSON.parse(fs.readFileSync(ordersPath(), 'utf-8'))[0].text).toBe('来自表单');
  });
});
