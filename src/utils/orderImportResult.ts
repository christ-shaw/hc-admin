import type { SaveResult } from '../hooks/useOrders';
import type { OrderRecord } from '../types';

export type ImportOutcome =
  | { status: 'complete'; saved: number }
  | { status: 'partial'; saved: number; failures: { order: OrderRecord; reason: string }[] }
  | { status: 'unconfirmed'; message: string };

export function getImportOutcome(orders: OrderRecord[], result: SaveResult): ImportOutcome {
  const { savedCount, failedCount, errors = [] } = result;
  if (result.success && savedCount === orders.length && !failedCount && !errors.length) {
    return { status: 'complete', saved: savedCount };
  }

  // 接口索引指向合并货品后的本次提交数组，不能当作 Excel 行号或下次重试的索引。
  const unique = new Set(errors.map(item => item.index));
  if (savedCount != null && Number.isInteger(savedCount) && savedCount >= 0
    && failedCount === orders.length - savedCount && failedCount > 0
    && errors.length === failedCount && unique.size === failedCount
    && errors.every(item => Number.isInteger(item.index) && orders[item.index])) {
    return {
      status: 'partial',
      saved: savedCount,
      failures: errors.map(item => ({ order: orders[item.index], reason: item.error || '保存失败' })),
    };
  }

  // 超时或缺少逐单结果时，不能假定整批均未落库。
  return {
    status: 'unconfirmed',
    message: result.errMsg || '未收到完整的逐单保存结果',
  };
}
