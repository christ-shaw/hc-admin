import { beijingRange, monthPresets, presets, validRange, type Preset } from './financeDates';

const defaults = { overview: '近7天', day: '近30天', month: '近12个月' } as const;
export type IncomeMode = keyof typeof defaults;

export function incomeFilterKey(userId: string, companyId: string, mode: IncomeMode) {
  return userId ? 'hc:income:' + JSON.stringify([userId, companyId, mode]) : '';
}

export function initialIncomeFilter(key: string, mode: IncomeMode, now = Date.now()) {
  const options: readonly Preset[] = mode === 'month' ? monthPresets : presets;
  let saved: string | null = null;
  try {
    if (key) saved = localStorage.getItem(key);
  } catch {
    // Private browsing may disallow storage. In-page switching still works.
  }
  const preset = options.find((name) => name === saved) ?? defaults[mode];
  const range = beijingRange(preset, now);
  if (validRange(range)) return { options, preset, range, fallback: false };
  // On the first Beijing day of a month, 本月 through yesterday is empty.
  const fallback = defaults[mode];
  return { options, preset: fallback, range: beijingRange(fallback, now), fallback: true };
}

export function saveIncomePreset(key: string, preset: Preset | null) {
  if (!key) return;
  try {
    if (preset) localStorage.setItem(key, preset);
    else localStorage.removeItem(key);
  } catch {
    // Preferences are optional. A failed write must not prevent a report query.
  }
}
