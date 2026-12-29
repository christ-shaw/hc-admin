import { callFunction } from './cloudbase';

export type IncomeQuery = {
  companyId: string;
  start: string;
  end: string;
  granularity: 'day' | 'month';
};

export type IncomeState = 'complete' | 'partial' | 'review' | 'missing';

export type IncomeMetrics = {
  state: IncomeState;
  onlineRentCents: number | null;
  costCents: number | null;
  onlineNetCents: number | null;
  offlineRentCents: number | null;
  /** May include flagged receipts or only part of the requested range. */
  knownNetCents: number | null;
  /** Confirmed only when all requested dates are complete. */
  actualRentCents: number | null;
  completeDays: number;
  partialDays: number;
  reviewDays: number;
  missingDays: number;
  includedCount: number;
  reviewCount: number;
  overlapCount: number;
  overlapCents: number;
  sameOrderCount: number;
  unmarkedCount: number;
};

export type IncomePeriod = {
  period: string;
  start: string;
  end: string;
  days: number;
  zanchen: IncomeMetrics;
  rrzu: IncomeMetrics;
  combined: IncomeMetrics;
};

type PlatformCoverage = {
  state: IncomeState;
  status: 'published' | 'pending' | 'running' | 'retry' | 'review' | 'missing';
  published: boolean;
};

export type IncomeReport = IncomeQuery & {
  rows: IncomePeriod[];
  total: IncomePeriod;
  dates: { day: string; state: IncomeState; zanchen: PlatformCoverage; rrzu: PlatformCoverage }[];
};

type Response<T> = { success: true; data: T } | { success: false; code: string; errMsg: string };

async function request<T>(params: Record<string, unknown>): Promise<T> {
  const result = await callFunction<Response<T>>('mobileIncomeDashboard', params).catch(() => null);
  if (!result) throw new Error('无法连接跨平台收入查询服务，请稍后重试');
  if (!result.success) throw Object.assign(new Error(result.errMsg), { code: result.code });
  return result.data;
}

export const getIncomeScopes = () => request<{ companies: string[] }>({ action: 'scopes' });
export const queryMobileIncome = ({ companyId, start, end, granularity }: IncomeQuery) =>
  request<IncomeReport>({ action: 'summary', companyId, start, end, granularity });
