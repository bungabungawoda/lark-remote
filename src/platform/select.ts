/** 平台选择的唯一入口。 */
export const currentPlatform: NodeJS.Platform = process.platform;

export function isWin32(platform: NodeJS.Platform = currentPlatform): boolean {
  return platform === 'win32';
}
