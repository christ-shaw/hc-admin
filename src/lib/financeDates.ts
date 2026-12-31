export type FinanceGrain = 'day' | 'month' | 'range';
export type FinanceRange = { start: string; end: string };
export const presets = ['昨日', '近7天', '近30天', '本月', '上月', '近3个月'] as const;
export const monthPresets = ['近3个月', '近6个月', '近12个月'] as const;
export type Preset = (typeof presets)[number] | (typeof monthPresets)[number];

// Do all calendar arithmetic on Beijing date labels, independent of the browser's time zone.
export function beijingRange(preset: Preset, now = Date.now()): FinanceRange {
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const day = (from: string, offset: number) =>
    new Date(Date.parse(from) + offset * 86400000).toISOString().slice(0, 10);
  const first = today.slice(0, 7) + '-01';
  const yesterday = day(today, -1);
  if (preset === '本月') return { start: first, end: yesterday };
  if (preset === '上月') {
    const end = day(first, -1);
    return { start: end.slice(0, 7) + '-01', end };
  }
  if (preset === '近3个月' || preset === '近6个月' || preset === '近12个月') {
    const months = { 近3个月: 3, 近6个月: 6, 近12个月: 12 }[preset];
    const start = new Date(yesterday.slice(0, 7) + '-01');
    start.setUTCMonth(start.getUTCMonth() - months + 1);
    return { start: start.toISOString().slice(0, 10), end: yesterday };
  }
  const days = { 昨日: 1, 近7天: 7, 近30天: 30 }[preset];
  return { start: day(today, -days), end: yesterday };
}

export function validRange({ start, end }: FinanceRange) {
  return (
    [start, end].every(
      (d) =>
        /^20\d\d-\d\d-\d\d$/.test(d) &&
        Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().slice(0, 10) === d,
    ) &&
    start <= end &&
    Date.parse(end) - Date.parse(start) < 366 * 86400000
  );
}
