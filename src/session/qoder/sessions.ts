/**
 * Qoder 会话读取内核：jsonl 与 Claude Code
 * 同构（parentUuid/uuid/type:user|assistant/message/sessionId/cwd/version + Qoder 私有行类型 wor…
 */

import path from 'node:path';
import { getClaudeSessionKernel } from '../claude/sessions.js';
import { resolveQoderConfigDir } from '../../config/qoder-config.js';
import { KernelSessionReader } from '../common/kernel-session-reader.js';

interface QoderReaderOptions {
  /** Qoder 配置根目录；缺省自动探测（~/.qoder-cn → ~/.qoder）。 */
  configDir?: string;
}

/** projectsDir = `<configDir>/projects`；未显式给 configDir 时自动探测。 */
function qoderProjectsDir(configDir?: string): string {
  return path.join(resolveQoderConfigDir(configDir), 'projects');
}

export class QoderSessionReader extends KernelSessionReader {
  constructor(opts: QoderReaderOptions = {}) {
    super(getClaudeSessionKernel(qoderProjectsDir(opts.configDir)));
  }

  listSessions(
    cwd: string,
    opts?: { limit?: number; offset?: number },
  ): ReturnType<KernelSessionReader['listSessions']> {
    try {
      return super.listSessions(cwd, opts);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`qoder session list 读取失败: ${message}`, { cause: err });
    }
  }

  getNewestSession(cwd: string): ReturnType<KernelSessionReader['getNewestSession']> {
    return this.listSessions(cwd, { limit: 1 }).sessions[0] ?? null;
  }
}
