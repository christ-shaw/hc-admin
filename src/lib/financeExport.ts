import * as rrzu from './rrzu';
import * as zanchen from './zanchen';

export type FinanceQuery =
  | { platform: 'rrzu'; scope: rrzu.Scope; query: { start: string; end: string; grain: string }; report: rrzu.Summary }
  | { platform: 'zanchen'; companyId: string; report: zanchen.Report; merchantName: (code?: string) => string };

export function describeQuery(data: FinanceQuery) {
  const { start, end } = data.platform === 'rrzu' ? data.query : data.report;
  const grain = data.platform === 'rrzu' ? data.query.grain : data.report.granularity;
  const missing: string[] = [], notes: string[] = [];
  if (data.platform === 'rrzu') {
    for (const d of data.report.dates) {
      if (!d.version) missing.push(d.day);
      if (d.status !== 'published' && d.status !== 'missing') {
        notes.push(d.day + ' ' + (rrzu.status[d.status] || d.status) + (d.version ? '（沿用已发布版）' : ''));
      }
    }
  } else {
    const total = data.report.total;
    missing.push(...total.missingDates);
    for (const d of total.partialDates) notes.push(d.date + ' 部分覆盖至 ' + zanchen.displayTime(d.coveredUntil));
    for (const d of total.reviewDates) notes.push(d + ' 待复核' + (missing.includes(d) ? '' : '（沿用已发布版）'));
  }
  const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
  const covered = data.platform === 'rrzu' ? data.report.total.covered : data.report.total.coveredDays;
  return {
    start, end, grain, missing, notes, coverage: '已覆盖 ' + covered + '/' + days + ' 天',
    title: data.platform === 'rrzu' ? '人人租收支' : '赞晨租金收支',
    owner: data.platform === 'rrzu' ? data.scope.label : data.companyId,
    grouping: grain === 'day' ? '按日' : grain === 'month' ? '按月' : '区间合计',
  };
}

type Progress = (message: string) => void;
type Batch<T> = { total: number; rows: T[]; page: number; pageSize: number };
const changed = () => new Error('明细分页或版本发生变化，请重新查询后导出');

async function readAll<T>(
  load: (page: number) => Promise<Batch<T>>,
  identify: (row: T) => string | undefined,
  signal: AbortSignal,
) {
  const rows: T[] = [], ids = new Set<string>();
  let total: number | undefined, size: number | undefined;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const batch = await load(page);
    signal.throwIfAborted();
    total ??= batch.total;
    size ??= batch.pageSize;
    if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(size) || size < 1 ||
        batch.total !== total || batch.page !== page || batch.pageSize !== size ||
        !Array.isArray(batch.rows) || batch.rows.length !== Math.min(size, total - rows.length)) throw changed();
    for (const row of batch.rows) {
      const id = identify(row);
      if (!id || ids.has(id)) throw changed();
      ids.add(id);
      rows.push(row);
    }
    if (rows.length === total) return rows;
  }
}

export type DatedLine = rrzu.Line & { day: string };
export type ExportRows =
  | { platform: 'rrzu'; ledger: DatedLine[]; bill: DatedLine[] }
  | { platform: 'zanchen'; trade: zanchen.Detail[]; bill: zanchen.Detail[]; hc: zanchen.Detail[] };

async function readRrzu(data: Extract<FinanceQuery, { platform: 'rrzu' }>, signal: AbortSignal, progress: Progress) {
  const result: ExportRows = { platform: 'rrzu', ledger: [], bill: [] };
  const days = data.report.dates.filter(d => d.version);
  for (const [index, { day, version }] of days.entries()) {
    for (const source of ['ledger', 'bill'] as const) {
      const rows = await readAll<rrzu.Line>(async page => {
        progress(day + (source === 'ledger' ? ' 收支流水' : ' 分期账单') + ' · 第 ' + page + ' 页（' + (index + 1) + '/' + days.length + ' 天）');
        const batch = await rrzu.request<rrzu.Details & { day: string; version: string; source: string }>(
          'exportPage', { scope: data.scope.id, day, version, source, page, withDetails: true },
        );
        if (batch.day !== day || batch.version !== version || batch.source !== source) throw changed();
        return batch;
      }, row => row.id, signal);
      // A bill may legitimately appear in snapshots on several different days.
      for (const row of rows) result[source].push({ ...row, day });
    }
  }
  const { ledgerCount, billCount } = data.report.total;
  if (result.ledger.length !== ledgerCount || result.bill.length !== billCount) throw changed();
  return result;
}

async function readZanchen(data: Extract<FinanceQuery, { platform: 'zanchen' }>, signal: AbortSignal, progress: Progress) {
  const { start, end, snapshotId, exportKey } = data.report;
  const result: ExportRows = { platform: 'zanchen', trade: [], bill: [], hc: [] };
  const labels = { trade: '交易流水', bill: '技术服务费', hc: '线下订单' };
  for (const source of ['trade', 'bill', 'hc'] as const) {
    result[source] = await readAll<zanchen.Detail>(async page => {
      progress(labels[source] + ' · 第 ' + page + ' 页');
      const batch = await zanchen.request<zanchen.Details>('exportPage', {
        companyId: data.companyId, withDetails: true, snapshotId, exportKey, source, page, pageSize: 100,
      });
      if (batch.snapshotId !== snapshotId || batch.start !== start || batch.end !== end || batch.source !== source) throw changed();
      return batch;
    }, row => {
      const id = source === 'hc' ? row.orderId : row.sourceId;
      return id && row.bizDate >= start && row.bizDate <= end ? row.bizDate + '/' + id : undefined;
    }, signal);
  }
  return result;
}

export async function exportFinance(
  data: FinanceQuery, withDetails: boolean, signal: AbortSignal, progress: Progress,
) {
  const { exportKey } = data.report;
  if (!exportKey) throw new Error('导出授权已失效，请重新查询');
  async function verify(action: 'exportStart' | 'exportFinish') {
    signal.throwIfAborted();
    const params = { withDetails, exportKey };
    const checked = data.platform === 'rrzu'
      ? await rrzu.request<{ exportKey: string }>(action, { ...params, scope: data.scope.id, ...data.query })
      : await zanchen.request<{ exportKey: string }>(action, {
          ...params, companyId: data.companyId, start: data.report.start, end: data.report.end,
          granularity: data.report.granularity, snapshotId: withDetails ? data.report.snapshotId : undefined,
        });
    signal.throwIfAborted();
    if (checked.exportKey !== exportKey) throw changed();
  }
  await verify('exportStart');
  const rows = !withDetails ? undefined : data.platform === 'rrzu'
    ? await readRrzu(data, signal, progress) : await readZanchen(data, signal, progress);
  progress('正在核对数据并生成 Excel…');
  const { saveFinanceExcel } = await import('../utils/financeExcel');
  await verify('exportFinish');
  saveFinanceExcel(data, rows);
}
