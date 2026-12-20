import { getCodebuddySessionKernel } from './sessions.js';
import { KernelSessionReader } from '../common/kernel-session-reader.js';

/**
 * Adapter that exposes CodeBuddy's session-reading functions through the unified `AgentSessionReader`
 * interface.
 */
export class CodebuddySessionReader extends KernelSessionReader {
  constructor(opts: { configDir?: string } = {}) {
    super(getCodebuddySessionKernel(opts.configDir));
  }
}
