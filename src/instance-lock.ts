/**
 * 单实例锁（configDir 粒度）。 — 名字两侧都必须过 `binaryName`：记录值与比较口径各写一份就会永远判「名字不符 →
 * 陈旧」，等于自造一次半迁移。
 */
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { bestEffortUnlink } from './common/fs.js';
import { isPidAlive } from './common/process.js';
import { sleep } from './common/sleep.js';
import { getLogger } from './logger/index.js';
import { isWin32 } from './platform/select.js';
import { binaryName, verifyPidIdentityVerdict, type IdentityVerdict } from './platform/identity.js';

export class InstanceAlreadyRunningError extends Error {
  constructor(
    readonly pid: number,
    readonly lockPath: string,
  ) {
    super(`lark-remote is already running for this config: pid ${pid}`);
  }
}

/** 陈旧锁接管的最大轮次（每轮都是「读 → 原子改名 → 复核 → 尝试创建」）。 */
const MAX_ACQUIRE_ATTEMPTS = 10;

/** 每轮退避 5–25ms（含抖动），让并发启动的进程错开而不是持续碰撞。 */
function acquireBackoffMs(): number {
  return 5 + Math.floor(Math.random() * 20);
}

/** 锁持有者身份判定（测试注入点）；默认 = platform/identity 的真实查询。 */
export type LockIdentityVerifier = (
  pid: number,
  expectedBinary: string,
) => Promise<IdentityVerdict>;

interface InstanceLockOptions {
  /** 注入身份判定（测试用）。 */
  verifyIdentity?: LockIdentityVerifier;
}

type LockRead =
  { kind: 'valid'; pid: number; name: string } | { kind: 'missing' } | { kind: 'invalid' };

export class InstanceLock {
  private readonly verifyIdentity: LockIdentityVerifier;

  constructor(
    private readonly lockPath: string,
    opts?: InstanceLockOptions,
  ) {
    this.verifyIdentity =
      opts?.verifyIdentity ??
      ((pid, expectedBinary) => verifyPidIdentityVerdict(pid, { expectedBinary }));
  }

  /**
   * 取锁。 — **异步**是接口的一部分：身份校验走 platform/identity（win32 侧是异步 CIM 查询），调用方必须
   * await——漏 await 会在校验完成前就放行第二条实例（这正是锁要防的事）。
   */
  async acquire(): Promise<void> {
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true });

    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
      // 1) 原子创建：'wx' 在文件已存在时失败，正常路径一步到位。
      if (this.tryCreate()) return;

      // 2) 锁已存在：活的就拒绝，无法证伪也拒绝（fail-closed）。
      const owner = this.readLock(this.lockPath);
      if (owner.kind === 'missing') {
        await sleep(acquireBackoffMs());
        continue;
      }
      if (owner.kind === 'invalid') {
        throw new InstanceAlreadyRunningError(-1, this.lockPath);
      }
      if (await this.isHeldByLiveInstance(owner.pid, owner.name)) {
        throw new InstanceAlreadyRunningError(owner.pid, this.lockPath);
      }

      // 3) 判为陈旧：原子地把当前锁文件改名到 quarantine（不直接 unlink）。
      const quarantine = `${this.lockPath}.stale-${process.pid}-${randomBytes(6).toString('hex')}`;
      try {
        fs.renameSync(this.lockPath, quarantine);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          // 别的进程先一步夺走/释放了锁：重新进入创建竞争。
          await sleep(acquireBackoffMs());
          continue;
        }
        throw err;
      }

      // 4) 复核夺到的锁：读→rename 之间可能已被新实例替换成活锁。
      // 内容与刚才读到的陈旧锁一致 = 同一个文件，直接沿用第 2 步的裁决（陈旧），
      // 不重复查身份（win32 上每次身份查询要拉 PowerShell）。
      const stolen = this.readLock(quarantine);
      if (stolen.kind !== 'valid') {
        this.restoreQuarantine(quarantine);
        throw new InstanceAlreadyRunningError(-1, this.lockPath);
      }
      const unchanged = stolen.pid === owner.pid && stolen.name === owner.name;
      if (!unchanged && (await this.isHeldByLiveInstance(stolen.pid, stolen.name))) {
        this.restoreQuarantine(quarantine);
        throw new InstanceAlreadyRunningError(stolen.pid, this.lockPath);
      }

      // 5) 确属陈旧：创建新锁。失败 = 别的进程在 rename 与 create 之间抢先。
      const created = this.tryCreate();
      bestEffortUnlink(quarantine);
      if (created) return;

      const winner = this.readLock(this.lockPath);
      if (winner.kind === 'invalid') {
        throw new InstanceAlreadyRunningError(-1, this.lockPath);
      }
      if (winner.kind === 'valid' && (await this.isHeldByLiveInstance(winner.pid, winner.name))) {
        throw new InstanceAlreadyRunningError(winner.pid, this.lockPath);
      }
      await sleep(acquireBackoffMs());
    }

    // 有限重试耗尽：仍然拿不到，按「有（可能是陈旧的）锁存在」报错，
    // 不递归、不无界重试（并发启动风暴下宁可失败也不双开）。
    const remaining = this.readLock(this.lockPath);
    throw new InstanceAlreadyRunningError(
      remaining.kind === 'valid' ? remaining.pid : -1,
      this.lockPath,
    );
  }

  release(): void {
    const owner = this.readLock(this.lockPath);
    if (owner.kind === 'valid' && owner.pid === process.pid) {
      bestEffortUnlink(this.lockPath);
    }
  }

  registerExitHandlers(): void {
    process.on('exit', () => this.release());
    process.on('SIGINT', () => {
      this.release();
      process.exit(130);
    });
    process.on('SIGTERM', () => {
      this.release();
      process.exit(143);
    });
    if (!isWin32()) {
      process.on('SIGHUP', () => {
        this.release();
        process.exit(129);
      });
    } else {
      // win32 无 SIGHUP；CTRL_BREAK 退出前也要释放锁（对照 cli.ts 信号转发）
      process.on('SIGBREAK', () => {
        this.release();
        process.exit(149);
      });
    }
  }

  /** Lock file stores `pid\nbinaryName`, the owning process's executable name captured at acquire time. */
  private lockContents(pid: number): string {
    return `${pid}\n${binaryName(process.execPath)}`;
  }

  /** 原子创建锁文件；已存在返回 false，其它 IO 错误向上抛。 */
  private tryCreate(): boolean {
    const tmp = `${this.lockPath}.new-${process.pid}-${randomBytes(6).toString('hex')}`;
    try {
      const fd = fs.openSync(tmp, 'wx');
      try {
        fs.writeSync(fd, this.lockContents(process.pid));
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.linkSync(tmp, this.lockPath);
        return true;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') return false;
        if (code === 'EPERM' || code === 'EOPNOTSUPP' || code === 'ENOSYS' || code === 'EXDEV') {
          // hardlink 不可用（网络/overlay FS）：退回 wx 直建。
          try {
            const direct = fs.openSync(this.lockPath, 'wx');
            try {
              fs.writeSync(direct, this.lockContents(process.pid));
            } finally {
              fs.closeSync(direct);
            }
            return true;
          } catch (err2: unknown) {
            if ((err2 as NodeJS.ErrnoException).code === 'EEXIST') return false;
            throw err2;
          }
        }
        throw err;
      }
    } finally {
      // 成功 link 后 tmp 与 lockPath 同 inode：删 tmp 只去掉多余名字（nlink 2→1）。
      bestEffortUnlink(tmp);
    }
  }

  /** 把夺来的活锁放回原位。 */
  private restoreQuarantine(quarantine: string): void {
    try {
      fs.linkSync(quarantine, this.lockPath);
      bestEffortUnlink(quarantine);
      return;
    } catch (linkErr) {
      // EEXIST：已有更新的锁（不要覆盖）；文件系统不支持 hardlink 时目标通常
      // 仍不存在，退化为 rename 恢复（目标已存在则不碰）。
      if (fs.existsSync(this.lockPath)) {
        bestEffortUnlink(quarantine);
        return;
      }
      try {
        fs.renameSync(quarantine, this.lockPath);
        return;
      } catch (renameErr) {
        // 恢复失败：quarantine 是活锁的唯一副本，不能删；拒绝取锁仍是对的。
        getLogger().warn(
          `[instance-lock] failed to restore quarantined lock ${quarantine} -> ${this.lockPath}: ` +
            `${(renameErr as Error).message} (link: ${(linkErr as Error).message})`,
        );
      }
    }
  }

  /** 读取锁文件内容（无副作用：不再在读取失败时 unlink 当前锁）。 */
  private readLock(file: string): LockRead {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf-8').trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
      getLogger().debug(`[instance-lock] failed to read lock file ${file}:`, err);
      return { kind: 'invalid' };
    }
    const [pidStr, ...nameParts] = raw.split('\n');
    const pid = Number(pidStr);
    const name = nameParts.join('\n') || undefined;
    if (Number.isInteger(pid) && pid > 0 && name) return { kind: 'valid', pid, name };
    return { kind: 'invalid' };
  }

  /**
   * 锁是否仍由「我们的」实例持有（fail-open 三态）：- 进程不存在 → false（陈旧）- 无记录名（老/损坏文件）→
   * false（无法验证，与迁移前同口径按陈旧处理）- 身份 match → true（锁定实例还在跑，拒绝取锁）…
   */
  private async isHeldByLiveInstance(pid: number, name: string | undefined): Promise<boolean> {
    if (!isPidAlive(pid)) return false;
    if (!name) return false;
    // 记录名过 binaryName 归一：老锁文件里存的是 ps comm 的全路径形态，
    // 不归一的话升级后第一次启动会把它误判成「名字不符 → 陈旧」。
    const verdict = await this.verifyIdentity(pid, binaryName(name));
    return verdict !== 'mismatch';
  }
}
