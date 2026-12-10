/**
 * 进程 cwd 可用性探测（spawn 前置校验）。 — 所有缺省 cwd 的 spawn 都必须先过本模块，失效就回退
 * home，避免一个被删的启动目录拖垮目录探测、/restart、/update 等全部子进程链路。
 */
import fs from 'node:fs';
import os from 'node:os';

/** 探测依赖（测试注入；生产路径全部走默认实现）。 */
interface CwdProbeDeps {
  getCwd?: () => string;
  isDirectory?: (path: string) => boolean;
  home?: () => string;
}

/** 返回可用的 cwd：进程 cwd 失效（抛错/已不是目录）时回退 home。 */
export function resolveUsableCwd(deps: CwdProbeDeps = {}): string {
  const getCwd = deps.getCwd ?? (() => process.cwd());
  const isDirectory = deps.isDirectory ?? ((p: string) => fs.statSync(p).isDirectory());
  const home = deps.home ?? (() => os.homedir());

  let cwd: string;
  try {
    cwd = getCwd();
  } catch {
    return home();
  }
  try {
    return isDirectory(cwd) ? cwd : home();
  } catch {
    return home();
  }
}
