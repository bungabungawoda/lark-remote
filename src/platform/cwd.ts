/**
 * 进程 cwd 可用性探测（spawn 前置校验）。
 *
 * 长驻进程的 cwd 是外部可变状态：启动目录被删除/改名/卷卸载后，进程仍持有
 * 旧目录 inode，但路径已不可解析。Bun 的 spawn 会把缓存的 cwd 原样传给
 * posix_spawn —— 未显式指定 cwd 的子进程因此全部 ENOENT（Node 不传 cwd 时
 * 走 AT_FDCWD，不受影响）。所有缺省 cwd 的 spawn 都必须先过本模块，失效就
 * 回退 home，避免一个被删的启动目录拖垮目录探测、/restart、/update 等全部
 * 子进程链路。
 */
import fs from 'node:fs';
import os from 'node:os';

/** 探测依赖（测试注入；生产路径全部走默认实现）。 */
export interface CwdProbeDeps {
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
