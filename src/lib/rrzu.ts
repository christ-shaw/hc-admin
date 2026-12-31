import { callFunction } from './cloudbase';

export type Scope = { id: string; label: string; detail: boolean; calculate: boolean };
export type Day = {
  day: string;
  status: string;
  version: string | null;
  reviewVersion: string | null;
  net: number | null;
  reason?: string;
  updatedAt: number;
  rule?: string;
};
export const cols = {
  inflow: '结算流入',
  refund: '租金退款',
  settled: '退款后结算额',
  share: '分账扣款',
  returned: '退回分账',
  netShare: '净分账支出',
  beforeCoupon: '不含券净额',
  coupon: '租金券',
  net: '含券净入账',
};
type Period = Record<keyof typeof cols, number> & {
  period: string;
  covered: number;
  pending: number;
  missing: number;
  review: number;
  ledgerCount: number;
  billCount: number;
  excludedCount: number;
  noPeriod: number;
};
export type Summary = { exportKey?: string; total: Period; rows: Period[]; dates: Day[] };
export type Selection = { day: string; version: string; review: boolean; source: 'ledger' | 'bill'; page: number };
export type Line = {
  id: string;
  order: string | null;
  period: string | null;
  createdAt: string;
  description: string;
  account: string;
  amount: number;
  billId: string | null;
  problem: string[];
  kind: string;
  paid: number;
  billed: number;
  settlement: number | null;
  refunded: number;
  payStatus: string;
  refundStatus: string;
};
export type Details = { rows: Line[]; page: number; pageSize: number; total: number };
export const status: Record<string, string> = {
  missing: '未交付',
  pending: '待核算',
  retry: '等待重试',
  running: '核算中',
  review: '待核对',
  published: '已发布',
};
const reasons: Record<string, string> = {
  unknown: '未识别的交易说明',
  account: '未知账户',
  direction: '收支方向异常',
  pair: '流水配对异常',
  association: '订单或期次待核',
  CHANGED: '历史流水发生变化',
  CROSS_DAY: '跨日重复流水',
  INCOMPLETE: '采集凭据不完整',
  DIGEST: '分页校验失败',
  AMOUNT: '金额异常',
  STORAGE: '读写异常',
  TIMEOUT: '执行超时',
  GAP: '分页数量不符',
  ORDER: '关联订单不符',
};
export const reason = (s: string) => reasons[s] || s;
export async function request<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await callFunction<{ success: boolean; data: T; errMsg?: string }>('rrzuFinance', {
    action,
    ...params,
  }).catch(() => null);
  if (!r?.success) throw Error(r?.errMsg || '暂时无法连接人人租财务服务');
  return r.data;
}
