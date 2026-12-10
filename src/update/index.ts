/** Self-update module for lark-remote. */

export {
  compareVersions,
  checkLatestVersion,
  formatUpdateHint,
  type VersionCheckResult,
} from './version-check.js';
export { runInstallLatest, type InstallResult } from './install.js';
