export function formatTimestamp(ts: string | number | undefined): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

/** 时钟时间 `HH:mm`（同一张卡内的次要信息用）。 */
export function formatClock(ts: string | number | undefined): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * `MM-DD HH:mm`（面板标题里的历史事件时间）。 — 比 `HH:mm` 多带上日期（跨天/跨周的会话不会误导），比完整
 * `YYYY-MM-DD HH:mm` 省 7 个显示宽度——那 7 个单位在手机上正好是文件名能不能显示出来的差别。
 */
export function formatMonthDayClock(ts: string | number | undefined): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd} ${formatClock(d.getTime())}`;
}

/**
 * 已用时文案：`12s` / `2m13s` / `1h04m` / `2d03h`。 — 有起点才能计时；给了终点就定格
 * （终态重渲染不再增长），没给就按当前时刻算（运行期随卡片刷新更新）。
 */
export function formatElapsed(startedAt?: number, finishedAt?: number): string {
  if (startedAt === undefined) return '';
  const ms = (finishedAt ?? Date.now()) - startedAt;
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m${String(totalSeconds % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d${String(hours % 24).padStart(2, '0')}h`;
}
