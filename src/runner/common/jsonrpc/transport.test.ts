import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentPlatform, isWin32 } from '../../../platform/select.js';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonlRpcTransport } from './transport.js';
import { AgentStopperRegistry } from '../../../platform/agent-stopper.js';
import { createTerminator } from '../../../platform/terminator.js';
import { rmRf } from '../../../../tests/lib/tmp-cleanup.js';

function waitForProcessGone(pid: number, timeoutMs = 6000): Promise<void> {
  // pid 0 会让 process.kill(0, 0) 去检查当前进程组（永远成功），
  // 空等满超时才报错；读到无效 pid 就立即失败，别伪装成「进程还活着」。
  if (!Number.isInteger(pid) || pid <= 0) {
    return Promise.reject(new Error(`invalid pid: ${pid}`));
  }
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        process.kill(pid, 0);
      } catch {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`process ${pid} is still alive`));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

// 事件/轮询式同步工具：固定 setTimeout 睡眠无法保证子进程（真实 Node 子进程在
// 并行测试负载下 boot 延迟不可控）已到达所需状态，导致 flaky。改用「轮询可观测
// 信号 + 截止时间」，让测试只依赖状态而非墙钟时长。
function waitForFile(file: string, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (existsSync(file)) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`file ${file} not created in time`));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

function waitForCondition(check: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (check()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error('condition not met in time'));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

/**
 * 等 pid 文件出现**完整内容**再读：`echo $$ > file` 是「先建文件再写内容」，
 * 只等 existsSync 会读到空串（`Number('') === 0`），而 `process.kill(0, 0)`
 * 检查的是当前进程组、永远成功，liveness 轮询会空等到超时才报「still alive」。
 * 要求以换行结尾，顺带排除半截写入。
 */
function waitForPidFile(file: string, timeoutMs = 6000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (/^\d+\n$/.test(raw)) {
        resolve(Number(raw));
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`pid file ${file} did not contain a valid pid in time`));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

/**
 * fixture 平台中立：直接以 `process.execPath` 启动 Node 脚本，不再写 POSIX
 * `#!/bin/sh` wrapper（Windows 既不能执行无扩展名脚本、也不认 shebang →
 * 子进程起不来 → env/文件缺失、exit:1 等假红）。
 */
function nodeLaunch(script: string, extraArgs: string[] = []) {
  return { binary: process.execPath, args: [script, ...extraArgs] };
}

describe('JsonlRpcTransport safety and cleanup', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'lark-transport-'));
  });

  afterEach(() => {
    rmRf(tmpDir);
    delete process.env.SECRET_TEST_VAR;
    delete process.env.OPENAI_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
  });

  it('test_anchor_transport_forwards_full_env_including_provider_keys', async () => {
    // agent 是用户自己的可信二进制，provider 认证靠 OPENAI_API_KEY / 自定义
    // provider 的 env_key，代理环境靠 HTTP(S)_PROXY。此前收窄到 5 键白名单
    // 会打断认证与网络，因此必须全量透传 process.env。回归锚点：白名单收窄
    // 曾导致 provider env key 到不了子进程（认证失败）。
    const dumpFile = join(tmpDir, 'env.txt');
    const script = join(tmpDir, 'env-dump.mjs');
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';\n` +
        `const keys = ['OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'HTTP_PROXY', 'HTTPS_PROXY', 'SECRET_TEST_VAR'];\n` +
        `writeFileSync(${JSON.stringify(dumpFile)}, keys.map((k) => k + '=' + (process.env[k] ?? '')).join('\\n') + '\\n');\n`,
    );
    process.env.OPENAI_API_KEY = 'test-openai-key';
    process.env.DEEPSEEK_API_KEY = 'test-deepseek-key';
    process.env.HTTP_PROXY = 'http://127.0.0.1:7890';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
    process.env.SECRET_TEST_VAR = 'passes-through';

    const transport = new JsonlRpcTransport({ ...nodeLaunch(script), cwd: tmpDir });

    await new Promise<void>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: () => resolve() });
    });

    const lines = readFileSync(dumpFile, 'utf8').split('\n').filter(Boolean);
    const env = Object.fromEntries(lines.map((l) => l.split('=')));
    // provider 认证键（官方 + 自定义 env_key）与代理键必须全部到达子进程
    expect(env.OPENAI_API_KEY).toBe('test-openai-key');
    expect(env.DEEPSEEK_API_KEY).toBe('test-deepseek-key');
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:7890');
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    // 普通 process.env 键同样全量透传
    expect(env.SECRET_TEST_VAR).toBe('passes-through');
  });

  it('test_anchor_transport_env_override_wins_over_process_env', async () => {
    // 调用方显式传入的 env（ConnectionManager → runner opts.env）覆盖
    // process.env 同名键；未传入的键仍来自 process.env 全量透传。
    const dumpFile = join(tmpDir, 'env-override.txt');
    const script = join(tmpDir, 'env-override.mjs');
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';\n` +
        `writeFileSync(${JSON.stringify(dumpFile)}, 'OPENAI_API_KEY=' + (process.env.OPENAI_API_KEY ?? '') + '\\n' + 'PATH=' + (process.env.PATH ?? '') + '\\n');\n`,
    );
    process.env.OPENAI_API_KEY = 'test-process-env';

    const transport = new JsonlRpcTransport({
      ...nodeLaunch(script),
      cwd: tmpDir,
      env: { OPENAI_API_KEY: 'test-caller-override' },
    });

    await new Promise<void>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: () => resolve() });
    });

    const dump = readFileSync(dumpFile, 'utf8');
    expect(dump.trim()).toContain('OPENAI_API_KEY=test-caller-override');
    expect(dump.trim()).toContain('PATH=');
  });

  it('test_anchor_transport_writes_messages_in_order', async () => {
    // write() 走有界队列 + drain 续发，多条消息必须保序到达。
    const outFile = join(tmpDir, 'received.txt');
    const collect = join(tmpDir, 'collect-lines.mjs');
    writeFileSync(
      collect,
      `import { createInterface } from 'node:readline';\nimport { appendFileSync } from 'node:fs';\nconst out = process.argv[2];\nconst rl = createInterface({ input: process.stdin });\nlet count = 0;\nrl.on('line', (line) => {\n  appendFileSync(out, line + '\\n');\n  count++;\n  if (count === 3) process.exit(0);\n});\n`,
    );

    const transport = new JsonlRpcTransport({ ...nodeLaunch(collect, [outFile]), cwd: tmpDir });

    const closed = new Promise<void>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: () => resolve() });
    });
    transport.write({ jsonrpc: '2.0', id: 1, method: 'one' });
    transport.write({ jsonrpc: '2.0', id: 2, method: 'two' });
    transport.write({ jsonrpc: '2.0', id: 3, method: 'three' });
    await closed;

    const lines = readFileSync(outFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.id)).toEqual([1, 2, 3]);
  });

  it.skipIf(isWin32(currentPlatform))(
    'test_anchor_transport_kills_child_on_oversized_line',
    async () => {
      const pidFile = join(tmpDir, 'child.pid');
      const wrapper = join(tmpDir, 'huge-line.sh');
      writeFileSync(
        wrapper,
        `#!/bin/sh\necho $$ > "${pidFile}"\nexec "${process.execPath}" -e 'process.stdout.write("x".repeat(10 * 1024 * 1024 + 1) + "\\n"); setInterval(() => {}, 1000)'\n`,
      );
      chmodSync(wrapper, 0o755);

      const transport = new JsonlRpcTransport({
        binary: wrapper,
        args: [],
        cwd: tmpDir,
      });

      const reason = await new Promise<string>((resolve) => {
        void transport.start({ onMessage: () => {}, onClose: resolve });
      });

      expect(reason).toBe('parse_error');
      const pid = await waitForPidFile(pidFile, 6000);
      await waitForProcessGone(pid, 10000);
    },
    15000,
  );

  it.skipIf(isWin32(currentPlatform))(
    'test_anchor_transport_closes_on_epipe_and_kills_child',
    async () => {
      const pidFile = join(tmpDir, 'epipe-child.pid');
      const readyFile = join(tmpDir, 'epipe-ready.txt');
      const wrapper = join(tmpDir, 'epipe-child.sh');
      // 子进程先关闭 stdin（fd 0），再写 ready 文件作为「已关闭 stdin」的可观测信号。
      // 父进程轮询到 ready 文件后才 write —— 保证 write 时管道读端已关闭，必然 EPIPE，
      // 不再依赖固定 500ms 睡眠（并行负载下子进程 boot 延迟不可控，曾导致 flaky）。
      writeFileSync(
        wrapper,
        `#!/bin/sh\n` +
          `echo $$ > "${pidFile}"\n` +
          `exec "${process.execPath}" -e 'require("fs").closeSync(0); require("fs").writeFileSync(${JSON.stringify(
            readyFile,
          )}, "ready"); setInterval(() => {}, 1000)'\n`,
      );
      chmodSync(wrapper, 0o755);

      const transport = new JsonlRpcTransport({
        binary: wrapper,
        args: [],
        cwd: tmpDir,
      });

      let closeResolve: (reason: string) => void = () => {};
      const closed = new Promise<string>((resolve) => {
        closeResolve = resolve;
      });
      await transport.start({ onMessage: () => {}, onClose: closeResolve });
      await waitForFile(readyFile, 6000);
      transport.write({ method: 'ping' });

      const reason = await closed;
      expect(reason).toBe('epipe');
      const pid = await waitForPidFile(pidFile, 6000);
      await waitForProcessGone(pid, 3000);
    },
    10000,
  );

  it('receives NDJSON messages line by line', async () => {
    const server = join(tmpDir, 'server.mjs');
    writeFileSync(
      server,
      `import { createInterface } from 'node:readline';\nconst rl = createInterface({ input: process.stdin });\nrl.on('line', (line) => {\n  const msg = JSON.parse(line);\n  if (msg.method === 'initialize') {\n    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'kimi-acp', version: '0.36.0' } } }) + '\\n');\n  }\n  if (msg.method === 'ping') {\n    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: 'pong' }) + '\\n');\n    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { event: { type: 'agent_message_chunk', delta: 'hi' } } }) + '\\n');\n  }\n});\n`,
    );

    const transport = new JsonlRpcTransport({ ...nodeLaunch(server), cwd: tmpDir });

    const messages: unknown[] = [];
    await transport.start({
      onMessage: (msg) => messages.push(msg),
      onClose: () => {},
    });

    transport.write({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    transport.write({ jsonrpc: '2.0', id: 2, method: 'ping' });

    // 事件驱动等待：轮询直到两条响应都到达（截止时间内），替代固定 500ms 睡眠——
    // 并行负载下子进程响应延迟不可控，固定睡眠曾导致 flaky。
    await waitForCondition(
      () =>
        messages.some(
          (m) => (m as Record<string, unknown>).id === 1 && 'result' in (m as object),
        ) &&
        messages.some((m) => (m as Record<string, unknown>).id === 2 && 'result' in (m as object)),
      6000,
    );
    await transport.close();

    // Should have received the initialize response, ping response, and notification
    expect(messages.length).toBeGreaterThanOrEqual(2);
    const initResp = messages.find(
      (m) => (m as Record<string, unknown>).id === 1 && 'result' in (m as object),
    );
    expect(initResp).toBeDefined();
    const pongResp = messages.find(
      (m) => (m as Record<string, unknown>).id === 2 && 'result' in (m as object),
    );
    expect(pongResp).toBeDefined();
  }, 10000);

  it('test_anchor_transport_reports_enoint_when_binary_missing', async () => {
    // spawn 早期 ENOENT：二进制缺失时走 pid===undefined 早检路径，
    // 必须以 ENOENT 原因关闭并让调用方接管，而不是抛异常或悬挂。
    const transport = new JsonlRpcTransport({
      binary: join(tmpDir, 'does-not-exist-binary'),
      args: [],
      cwd: tmpDir,
    });

    const reason = await new Promise<string>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: resolve });
    });

    expect(reason).toContain('ENOENT');
    expect(transport.closed).toBe(true);
  }, 10000);

  it('test_anchor_transport_reports_cwd_missing_before_spawn', async () => {
    // posix 上 spawn 的 cwd 不存在与二进制不存在同样返回 ENOENT：必须在
    // spawn 前分辨，否则挂载盘掉线会被误报成 binary missing（真实故障形态）。
    const missingCwd = join(tmpDir, 'unmounted-volume', 'workspace');
    const transport = new JsonlRpcTransport({
      binary: process.execPath,
      args: [],
      cwd: missingCwd,
    });

    const reason = await new Promise<string>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: resolve });
    });

    expect(reason).toBe(`cwd not found: ${missingCwd}`);
    expect(transport.closed).toBe(true);
    expect(transport.pid).toBeUndefined();
  }, 10000);

  it('test_anchor_transport_reports_cwd_not_directory', async () => {
    const fileCwd = join(tmpDir, 'not-a-directory');
    writeFileSync(fileCwd, 'x');
    const transport = new JsonlRpcTransport({
      binary: process.execPath,
      args: [],
      cwd: fileCwd,
    });

    const reason = await new Promise<string>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: resolve });
    });

    expect(reason).toBe(`cwd is not a directory: ${fileCwd}`);
    expect(transport.closed).toBe(true);
  }, 10000);

  // 0o000 chmod 是 POSIX 权限原语；Windows 上 chmod 不拦访问，skipIf 门控
  it.skipIf(isWin32(currentPlatform))(
    'test_anchor_transport_reports_cwd_not_accessible',
    async () => {
      const lockedCwd = join(tmpDir, 'locked');
      mkdirSync(lockedCwd);
      chmodSync(lockedCwd, 0o000);
      try {
        const transport = new JsonlRpcTransport({
          binary: process.execPath,
          args: [],
          cwd: lockedCwd,
        });

        const reason = await new Promise<string>((resolve) => {
          void transport.start({ onMessage: () => {}, onClose: resolve });
        });

        expect(reason).toBe(`cwd not accessible: ${lockedCwd}`);
        expect(transport.closed).toBe(true);
      } finally {
        chmodSync(lockedCwd, 0o755);
      }
    },
    10000,
  );

  it('test_anchor_transport_flushes_complete_json_line_without_trailing_newline_on_exit', async () => {
    // 子进程最后一行不带尾部换行直接退出：onExit 必须 flush 残留 remainder，
    // 否则最后一个完整消息会丢失（无尾换行的末行处理，见 session/common/jsonl.ts 同款约定）。
    const script = join(tmpDir, 'no-trailing-newline.mjs');
    writeFileSync(
      script,
      `process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 9, result: 'final' }));\n`,
    );

    const transport = new JsonlRpcTransport({ ...nodeLaunch(script), cwd: tmpDir });

    const messages: unknown[] = [];
    const closed = new Promise<string>((resolve) => {
      void transport.start({
        onMessage: (msg) => messages.push(msg),
        onClose: resolve,
      });
    });

    const reason = await closed;
    expect(reason).toBe('exit:0');
    const final = messages.find((m) => (m as Record<string, unknown>).id === 9);
    expect(final).toBeDefined();
    expect((final as Record<string, unknown>).result).toBe('final');
  }, 10000);

  it('test_anchor_transport_ignores_trailing_partial_line_on_exit', async () => {
    // 子进程退出时残留的是不完整 JSON 片段：onExit flush 解析失败必须忽略，
    // 不抛异常、仍正常以 exit 原因关闭。
    const script = join(tmpDir, 'trailing-garbage.mjs');
    writeFileSync(script, `process.stdout.write('{"jsonrpc":"2.0');\n`);

    const transport = new JsonlRpcTransport({ ...nodeLaunch(script), cwd: tmpDir });

    const closed = new Promise<string>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: resolve });
    });

    expect(await closed).toBe('exit:0');
    expect(transport.closed).toBe(true);
  }, 10000);

  it.skipIf(isWin32(currentPlatform))(
    'test_anchor_transport_clean_close_terminates_live_child',
    async () => {
      // close() 优雅停机：子进程存活时调用 close()，SIGTERM→grace→SIGKILL 收掉
      // 进程并 end stdin，不留孤儿。
      const pidFile = join(tmpDir, 'close-child.pid');
      const wrapper = join(tmpDir, 'close-child.sh');
      writeFileSync(
        wrapper,
        `#!/bin/sh\necho $$ > "${pidFile}"\nexec "${process.execPath}" -e 'setInterval(() => {}, 1000)'\n`,
      );
      chmodSync(wrapper, 0o755);

      const transport = new JsonlRpcTransport({
        binary: wrapper,
        args: [],
        cwd: tmpDir,
      });

      await transport.start({ onMessage: () => {}, onClose: () => {} });
      const pid = await waitForPidFile(pidFile, 6000);

      await transport.close();
      expect(transport.closed).toBe(true);
      await waitForProcessGone(pid, 10000);
    },
    15000,
  );

  it('test_anchor_transport_registers_cooperative_stop_channel_by_pid', async () => {
    // 接线闭合点：win32 上没有可拦截的跨进程 SIGTERM，优雅停止
    // 只能靠协议通道。注册表此前在生产侧**没有任何注册点**（只出现在
    // terminator.test.ts），win32 上非立即停止恒走 `skipped-no-channel` 后直接
    // 树杀——没有信号可查、也没有报错。
    //
    // 这里注入 win32 终止器，把「优雅段按 pid 查表 → 调通道 → 进程自行退出」
    // 这条链路在 macOS 上真跑一遍（子进程收到 stdin EOF 后退出，等价于真实
    // agent server 的关 stdin 收摊）。
    const script = join(tmpDir, 'stdin-eof-server.mjs');
    writeFileSync(
      script,
      `process.stdin.resume();\nprocess.stdin.on('end', () => process.exit(0));\n`,
    );

    const stoppers = new AgentStopperRegistry();
    const channelCalls: number[] = [];
    const transport = new JsonlRpcTransport({
      ...nodeLaunch(script),
      cwd: tmpDir,
      agent: 'codex',
      stoppers,
      stopper: (pid) => (proc) => {
        channelCalls.push(pid);
        proc.stdin?.end();
      },
      terminator: createTerminator({
        platform: 'win32',
        graceMs: 500,
        agent: 'codex',
        stoppers,
        log: () => {},
      }),
    });

    await transport.start({ onMessage: () => {}, onClose: () => {} });
    const pid = transport.pid;
    expect(pid).toBeGreaterThan(0);
    // spawn 后立刻按 agent+pid 登记
    expect(stoppers.has('codex', pid!)).toBe(true);

    await transport.close();
    // 通道被优雅段消费（不是空等 grace 后树杀），且子进程自己退了
    expect(channelCalls).toEqual([pid]);
    expect(transport.closed).toBe(true);
    await waitForProcessGone(pid!, 6000);
    // 关掉即注销，不留死 pid 条目
    expect(stoppers.has('codex', pid!)).toBe(false);
  }, 15000);

  it('进程自行退出后通道被注销（不留死 pid 条目）', async () => {
    const script = join(tmpDir, 'exit-immediately.mjs');
    writeFileSync(script, `process.exit(0);\n`);

    const stoppers = new AgentStopperRegistry();
    const transport = new JsonlRpcTransport({
      ...nodeLaunch(script),
      cwd: tmpDir,
      agent: 'kimi',
      stoppers,
      stopper: () => () => {},
    });

    const closed = new Promise<string>((resolve) => {
      void transport.start({ onMessage: () => {}, onClose: resolve });
    });
    expect(await closed).toBe('exit:0');
    expect(stoppers.size).toBe(0);
  }, 10000);

  it('未提供通道工厂时不登记任何通道（「无通道」是合法状态，不是空通道）', async () => {
    // 反例防回归：给无通道的 agent 塞一条空通道，会让 win32 优雅段从
    // 「显式跳过 + 直接树杀」退化成「空转满 grace 再树杀」——照样停得掉，
    // 但白等一个不会被消费的请求。
    const script = join(tmpDir, 'no-channel-server.mjs');
    writeFileSync(script, `process.stdin.resume();\nsetInterval(() => {}, 60000);\n`);

    const stoppers = new AgentStopperRegistry();
    const transport = new JsonlRpcTransport({
      ...nodeLaunch(script),
      cwd: tmpDir,
      agent: 'dsh',
      stoppers,
    });

    await transport.start({ onMessage: () => {}, onClose: () => {} });
    expect(transport.pid).toBeGreaterThan(0);
    expect(stoppers.size).toBe(0);

    const pid = transport.pid!;
    await transport.close();
    await waitForProcessGone(pid, 10000);
  }, 15000);
});
