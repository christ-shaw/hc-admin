import { callFunction } from './cloudbase';

export async function request<T>(action: string, params: Record<string, unknown> = {}) {
  const result = await callFunction<{ success: boolean; data: T; errMsg?: string }>(
    'manageZanchenTransactions', { action, ...params },
  ).catch(() => null);
  if (!result?.success) throw new Error(result?.errMsg || '无法连接赞晨财务服务，请稍后重试');
  return result.data;
}
export const displayTime = (time: string) => new Date(time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const channels:Record<string,string> = {'34':'租赁代扣（直付通）','1':'支付宝小程序支付','26':'支付宝商家代扣'};
export const paymentChannel = (code?:string) => channels[code || ''] || code || '—';
export const hcReasons: Record<string,string> = {
  duplicate:'已确认重复收款',
  cancelled:'撤销或作废', late:'截止后录入', unrelated:'非目标货品', mixedProducts:'混合货品',
  invalidProducts:'货品异常', invalidAmount:'金额异常', splitMismatch:'拆分不符', unpaid:'未收款',
  partialUnpaid:'部分未收款', missingSerial:'缺少序号', serialConflict:'序号冲突', invalidTime:'时间异常',
};
export const columns = [
  ['rentReceivedCents','租金收款'], ['rentRefundCents','租金退款'],
  ['platformRentCents','平台收租金'], ['offlineRentCents','线下收租金'], ['paymentCostCents','支付服务费支出'],
  ['bigOrderCostCents','大订单服务费'], ['actualRentCents','实收租金'],
] as const;
export type Period = Record<typeof columns[number][0],number | null> & {
  rentReceivedCount?:number|null; rentRefundCount?:number|null;
  period:string; coveredDays:number; missingDates:string[]; reviewDates:string[]; partialDates:{date:string; coveredUntil:string}[];
  overlapCount:number; overlapCents:number; unmarkedCount:number; dateOnlyCount:number; unsettledCount:number;
};
export type Calculation = {
  bizDate:string; rawVersion:string; status:string; reason?:string; calculationId?:string;
  ruleVersion?:string; activeVersion?:string; issueCount:number; differenceCount:number; updatedAt?:string;
};
export type Overlap = {
  bizDate:string; orderId:string; serialNumber:string; amountCents:number; riskCents:number;
  state:'pending'|'refunded'|'duplicate'|'independent'; note?:string|null;
  matches:{
    orderNo:string; sourceId:string; tradeNo:string; channelType:string; period:string; tradeTime:string;
    amountCents:number; remainingCents:number|null;
    refunds:{sourceId:string;bizDate:string;amountCents:number}[];
  }[];
};
export type Report = {
  exportKey?:string;
  overlaps?:Overlap[];
  calculations?:Calculation[];
  start:string; end:string; granularity:Grain; rows:Period[]; total:Period;
  snapshotId?:string; expiresAt?:string;
};
export type Detail = {
  bizDate:string; sourceId?:string; orderId?:string; description?:string; productName?:string;
  orderNo?:string; serialNumber?:string|number; salesChannel?:string; amountCents:number|null; serviceFeeCents?:number;
  tradeTime?:string; generatedAt?:string; tradeNo?:string; period?:string; settleStatus?:string;
  included:boolean; reason?:string; flags?:string[]; channelType?:string;
};
export type Details = { snapshotId:string; source:Source; start:string; end:string; pageSize:number; rows:Detail[]; page:number; total:number };

export type Grain = 'month' | 'day' | 'range';
export type Source = 'trade' | 'bill' | 'hc';
export type Metric = Exclude<typeof columns[number][0], 'actualRentCents'>;
export const metricSource: Record<Metric,Source> = {
  rentReceivedCents:'trade', rentRefundCents:'trade', platformRentCents:'trade', paymentCostCents:'trade', offlineRentCents:'hc', bigOrderCostCents:'bill',
};
export type Selection = { source:Source; period?:string; metric?:Metric };
export type DetailFilter = Selection & { keyword:string; state:'all'|'included'|'excluded'|'overlap' };
export const pageSize = 20;

export function beijingRange(preset:'本月'|'上月'|'昨日', now = Date.now()) {
  const today = new Date(now + 8*3600000).toISOString().slice(0,10);
  const first = today.slice(0,7)+'-01';
  if (preset === '本月') return { start:first, end:today };
  const end = new Date(Date.parse(preset === '昨日' ? today : first) - 86400000).toISOString().slice(0,10);
  return { start:preset === '昨日' ? end : end.slice(0,7)+'-01', end };
}

function matches(row:Detail, {keyword,state}:DetailFilter) {
  if (state === 'excluded' && row.included) return false;
  if (state === 'included' && !row.included) return false;
  if (state === 'overlap' && !row.flags?.includes('overlap')) return false;
  return !keyword || [row.orderNo,row.tradeNo,row.serialNumber,row.sourceId,row.description,row.productName]
    .some(value => value != null && String(value).toLowerCase().includes(keyword.toLowerCase()));
}

// 普通翻页直接查询云端。需要查单或定位某期时，沿用汇总的快照逐页筛选，不重查汇总。
export async function readDetails(companyId:string, report:Report, filter:DetailFilter, page:number,
  signal:AbortSignal, onProgress:(done:number,total:number)=>void) {
  const {snapshotId,start,end} = report;
  if (!snapshotId) throw new Error('无租金明细权限');
  const {source,state,period,keyword} = filter;
  const metric = state === 'included' ? filter.metric || ({
    trade:'platformRentCents',bill:'bigOrderCostCents',hc:'offlineRentCents',
  } as const)[source] : undefined;
  const read = async (n:number, size:number) => {
    signal.throwIfAborted();
    const data = await request<Details>('list',{companyId,snapshotId,page:n,pageSize:size,
      ...(period && (metric==='rentReceivedCents' || metric==='rentRefundCents') ? {period} : {}),
      ...(metric ? {metric} : {source})});
    signal.throwIfAborted();
    if (data.snapshotId !== snapshotId || data.source !== source || data.start !== start || data.end !== end ||
        data.page !== n || data.pageSize !== size || data.rows.length !== Math.max(0,Math.min(size,data.total-(n-1)*size)))
      throw new Error('明细与汇总版本不一致，请重新查询');
    return data;
  };
  const scoped = period && !(start.startsWith(period) && end.startsWith(period)) ? period : '';
  if (!scoped && !keyword && (state === 'all' || state === 'included')) {
    const result = await read(page,pageSize);
    return {rows:result.rows,total:result.total,local:false};
  }

  const rows:Detail[] = [];
  const size = 100;
  let batch = await read(1,size);
  const total = batch.total;
  const pages = Math.ceil(total / size);
  const key = (r:Detail) => r.bizDate.slice(0,scoped.length);
  // list 按日期、来源编号升序。跳过目标月份或日期之前的整页。
  if (scoped && total && key(batch.rows[batch.rows.length-1]) < scoped) {
    let low = 2, high = pages;
    while (low <= high) {
      const mid = Math.floor((low+high)/2);
      const candidate = await read(mid,size);
      if (key(candidate.rows[candidate.rows.length-1]) < scoped) low = mid+1;
      else { batch = candidate; high = mid-1; }
    }
    if (low > pages) return {rows,total:0,local:true};
  }
  for (;;) {
    if (batch.total !== total) throw new Error('明细笔数发生变化，请重新查询');
    for (const r of batch.rows) {
      if ((!scoped || key(r) === scoped) && matches(r,filter)) rows.push(r);
    }
    if (batch.page >= pages || (scoped && key(batch.rows[batch.rows.length-1]) > scoped)) break;
    onProgress(batch.page,pages);
    batch = await read(batch.page+1,size);
  }
  return {rows,total:rows.length,local:true};
}

export const detailStatus = (row:Detail) => !row.included ? '未计入 · '+(row.reason==='nonRent'?'非租金':hcReasons[row.reason || ''] || '已排除') :
  ['已计入',row.flags?.includes('overlap') && '疑似重合',row.flags?.includes('refunded') && '线上已全退',
    row.flags?.includes('independent') && '已确认独立收款',row.flags?.includes('unmarked') && '缺收款标记'].filter(Boolean).join(' · ');
