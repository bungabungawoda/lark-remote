import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderBashCard, type BashState } from './bash-renderer.js';
import { expectNoV1ActionContainer } from '../../tests/lib/card-view.js';

function makeState(overrides: Partial<BashState> = {}): BashState {
  return {
    runId: 'bash-run-1',
    terminal: 'running',
    output: '',
    stderr: '',
    exitCode: null,
    command: 'echo hello',
    ...overrides,
  };
}

describe('renderBashCard stop button', () => {
  it('test_anchor_running_bash_card_has_stop_button_bound_to_runId', () => {
    const card = renderBashCard(makeState({ runId: 'bash-run-1' }), {}) as {
      schema?: string;
      body?: {
        elements?: Array<{ tag: string; behaviors?: Array<{ value?: Record<string, string> }> }>;
      };
    };

    // CardKit 2.0: uses schema '2.0' and behaviors callback
    expect(card.schema).toBe('2.0');
    const button = card.body?.elements?.find((element) => element.tag === 'button');
    expect(button?.behaviors?.[0]?.value).toEqual({ cmd: 'stop', runId: 'bash-run-1' });
  });

  it('test_anchor_terminal_bash_card_has_no_stop_button', () => {
    for (const terminal of ['done', 'error', 'interrupted'] as const) {
      const card = renderBashCard(makeState({ terminal }), {}) as {
        body?: {
          elements?: Array<{ tag: string; behaviors?: Array<{ value?: { cmd?: string } }> }>;
        };
      };
      // 2.0: no stop button in terminal state (no button with stop cmd)
      const hasStopButton = card.body?.elements?.some(
        (element) => element.tag === 'button' && element.behaviors?.[0]?.value?.cmd === 'stop',
      );
      expect(hasStopButton).toBe(false);
    }
  });

  it('terminal states map to the correct header titles', () => {
    const expected: Array<[BashState['terminal'], string]> = [
      ['done', '命令执行完成'],
      ['error', '命令执行失败'],
      ['interrupted', '⏹ 已终止'],
    ];
    for (const [terminal, title] of expected) {
      const card = renderBashCard(makeState({ terminal }), {}) as {
        header?: { title?: { content?: string } };
      };
      expect(card.header?.title?.content, `terminal=${terminal}`).toContain(title);
    }
  });
});

// CardKit 2.0 renderer — renderBashCard2 coverage (2.0 path
// is the production default for streaming bash cards).
describe('renderBashCard2 (CardKit 2.0)', () => {
  type Card2 = {
    schema?: string;
    body?: {
      elements?: Array<
        { tag?: string; tabs?: Array<{ id?: string; label?: string }> } & Record<string, unknown>
      >;
    };
  };

  function render2(state: BashState): Card2 {
    return renderBashCard(state) as Card2;
  }

  it('produces schema 2.0 with inline output (no tabs for streaming) and no 1.x action container (regression: 200861)', () => {
    const card = render2(makeState({ output: 'hello', stderr: 'warn' }));
    const json = JSON.stringify(card);
    expect(card.schema).toBe('2.0');
    // No tabs in streaming mode - content is inline
    expect(card.body?.elements?.find((e) => e.tag === 'tabs')).toBeUndefined();
    // 200861 铁律：2.0 卡片禁止混入 1.x `tag:"action"` 容器
    expectNoV1ActionContainer(json);
  });

  it('running card has stop button with 2.0 behaviors bound to runId', () => {
    const json = JSON.stringify(render2(makeState({ runId: 'bash-2-stop' })));
    expect(json).toContain('"cmd":"stop"');
    expect(json).toContain('"runId":"bash-2-stop"');
    expect(json).toContain('"type":"callback"');
  });

  it('terminal (done, exit 0) card has no stop button, status div, and exit-code footer', () => {
    const card = render2(makeState({ terminal: 'done', exitCode: 0, output: 'ok' }));
    const json = JSON.stringify(card);
    expect(json).not.toContain('"cmd":"stop"');
    // Status text uses div + lark_md (not 1.x tag component which is unsupported in 2.0)
    expect(json).toContain('"tag":"div"');
    expect(json).toContain('成功');
    // Exit code footer
    expect(json).toContain('退出码: 0');
  });

  it('interrupted card surfaces 已手动终止', () => {
    const json = JSON.stringify(render2(makeState({ terminal: 'interrupted', exitCode: null })));
    expect(json).toContain('已手动终止');
  });
});

describe('renderBashCard elapsed timing', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function elementsOf(card: object): Array<Record<string, unknown>> {
    return (card as { body?: { elements?: Array<Record<string, unknown>> } }).body?.elements ?? [];
  }

  function statusTextOf(card: object): string {
    const first = elementsOf(card)[0] as
      { tag?: string; text?: { content?: string; text_size?: string } } | undefined;
    expect(first?.tag).toBe('div');
    expect(first?.text?.text_size).toBe('notation');
    return first?.text?.content ?? '';
  }

  it('running card shows elapsed on the status row and keeps the command on its own line', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T04:00:12Z'));
    const card = renderBashCard(
      makeState({
        startedAt: Date.parse('2026-12-06T04:00:00Z'),
        command: 'npm test',
      }),
    );
    const elements = elementsOf(card);
    expect(statusTextOf(card)).toBe('运行中 · ⏱ 12s');
    expect(JSON.stringify(elements[0])).not.toContain('npm test');
    expect((elements[1] as { text?: { content?: string } }).text?.content).toBe('$ npm test');
    // 改卡必须守住 2.0 卡片的 200861 铁律
    expectNoV1ActionContainer(JSON.stringify(card));
  });

  it('freezes elapsed once the command reaches a terminal state', () => {
    const startedAt = Date.parse('2026-12-06T04:00:00Z');
    const finishedAt = startedAt + 133_000;
    const state = makeState({ terminal: 'done', exitCode: 0, startedAt, finishedAt });

    vi.useFakeTimers();
    vi.setSystemTime(finishedAt + 3_600_000);
    expect(statusTextOf(renderBashCard(state))).toBe('成功 · ⏱ 2m13s');
  });

  it('narrow screen: status row stays a single div with short segments', () => {
    const displayUnits = (text: string): number => {
      let units = 0;
      for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        units += code > 0x2e80 ? 1 : 0.5;
      }
      return units;
    };
    const state = makeState({
      startedAt: Date.parse('2026-12-06T04:00:00Z'),
      finishedAt: Date.parse('2026-12-06T06:03:00Z'),
      command: 'bun run build --filter some-quite-long-package-name',
    });
    const line = statusTextOf(renderBashCard(state));
    expect(line).not.toContain('column_set');
    for (const segment of line.split(' · ')) {
      expect(displayUnits(segment), `分段「${segment}」太宽，手机上会自身折行`).toBeLessThanOrEqual(
        8,
      );
    }
    expect(displayUnits(line)).toBeLessThanOrEqual(26);
  });
});
