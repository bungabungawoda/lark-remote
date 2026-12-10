/** 每 agent 的协议停止通道注册表。 */
import type { ChildProcess } from 'node:child_process';

export type AgentStopper = (proc: ChildProcess) => void | Promise<void>;

/** agent key → pid → 协议停止通道。测试请自建实例以隔离。 */
export class AgentStopperRegistry {
  private readonly stoppers = new Map<string, Map<number, AgentStopper>>();

  register(agent: string, pid: number, stopper: AgentStopper): void {
    let byPid = this.stoppers.get(agent);
    if (!byPid) {
      byPid = new Map<number, AgentStopper>();
      this.stoppers.set(agent, byPid);
    }
    byPid.set(pid, stopper);
  }

  get(agent: string, pid: number): AgentStopper | undefined {
    return this.stoppers.get(agent)?.get(pid);
  }

  has(agent: string, pid: number): boolean {
    return this.stoppers.get(agent)?.has(pid) === true;
  }

  /**
   * 注销通道。
   *
   * 传 `stopper` 时只在该 pid 上仍是**同一条**通道时才删：重连/进程换代可能让
   * 同一 pid 上已经换了新通道，无脑删等于让新连接裸奔（win32 上退化成直接树杀）。
   *
   * @returns 是否真的删掉了
   */
  unregister(agent: string, pid: number, stopper?: AgentStopper): boolean {
    const byPid = this.stoppers.get(agent);
    const current = byPid?.get(pid);
    if (!byPid || current === undefined) return false;
    if (stopper !== undefined && current !== stopper) return false;
    byPid.delete(pid);
    if (byPid.size === 0) this.stoppers.delete(agent);
    return true;
  }

  clear(): void {
    this.stoppers.clear();
  }

  /** 当前登记的通道条数（诊断 / 测试断言不泄漏用）。 */
  get size(): number {
    let total = 0;
    for (const byPid of this.stoppers.values()) total += byPid.size;
    return total;
  }
}

/** 接线用的进程级单例；runner 在子进程起来时注册自己的停止通道。 */
export const agentStopperRegistry = new AgentStopperRegistry();
