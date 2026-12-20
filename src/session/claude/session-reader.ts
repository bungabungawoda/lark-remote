import { getClaudeSessionKernel } from '../../session/claude/sessions.js';
import { KernelSessionReader } from '../common/kernel-session-reader.js';

/**
 * Adapter that exposes Claude Code's session-reading functions through the unified `AgentSessionReader`
 * interface.
 */
export class ClaudeSessionReader extends KernelSessionReader {
  constructor(opts: { projectsDir?: string } = {}) {
    super(getClaudeSessionKernel(opts.projectsDir));
  }
}
