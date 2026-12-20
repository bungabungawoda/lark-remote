import type { AgentSessionReader } from '../../session-contract.js';
import type { SessionKernel } from './session-kernel.js';

export class KernelSessionReader implements AgentSessionReader {
  constructor(private readonly kernel: SessionKernel) {}

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): ReturnType<AgentSessionReader['listSessions']> {
    return this.kernel.listSessions(cwd, opts);
  }

  getNewestSession(cwd: string): ReturnType<AgentSessionReader['getNewestSession']> {
    return this.kernel.getNewestSession(cwd);
  }

  readSessionContent(
    sessionId: string,
    cwd: string,
    opts?: { maxEvents?: number },
  ): ReturnType<AgentSessionReader['readSessionContent']> {
    return this.kernel.readSessionContent(sessionId, cwd, opts);
  }

  isSessionActive(sessionId: string, cwd: string): boolean {
    return this.kernel.isSessionActive(sessionId, cwd);
  }
}
