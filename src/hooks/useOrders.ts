import { useState, useCallback, useRef } from 'react';
import { callFunction } from '../lib/cloudbase';
import { OrderRecord, OrderFilters } from '../types';
import { PAGE_SIZE } from '../utils/constants';
import type { OrderCustomerArchiveResult } from '../components/OrderCustomerArchiveRetry';

interface QueryResult {
  success: boolean;
  errMsg?: string;
  data: OrderRecord[];
  cursor: string | null;
  hasMore: boolean;
  total: number;
}

function validatePage(result: QueryResult, cursor?: string | null) {
  if (!result?.success) throw new Error(result?.errMsg || '查询订单失败');
  if (!Array.isArray(result.data) || !Number.isInteger(result.total) || result.total < result.data.length
    || typeof result.hasMore !== 'boolean' || (result.hasMore && (!result.data.length || !result.cursor || result.cursor === cursor))) {
    throw new Error('订单分页数据异常，请重试');
  }
  return result.data;
}

export interface SaveResult {
  replayed?: boolean;
  success: boolean;
  savedCount?: number;
  failedCount?: number;
  errors?: Array<{ index: number; error: string }>;
  savedIds?: string[];
  customerArchives?: OrderCustomerArchiveResult[];
  errMsg?: string;
}

export interface CreateAfterSaleInput {
  sourceOrderId: string;
  requestId: string;
  afterSaleReturnId?: string;
  products: OrderRecord['products'];
  needsOutbound: boolean;
  consignee: string;
  consigneePhone: string;
  consigneeAddress: string;
  shippingFee: string;
  customerRemark: string;
}

export interface CreateAfterSaleResult {
  success: boolean;
  duplicated?: boolean;
  orderId?: string;
  order?: OrderRecord;
  errMsg?: string;
}

export interface AfterSaleListResult {
  success: boolean;
  source?: OrderRecord | null;
  orders?: OrderRecord[];
  errMsg?: string;
}

export interface AfterSaleRelationResult {
  success: boolean;
  order?: OrderRecord;
  source?: OrderRecord | null;
  sourceSnapshot?: { _id: string; serialNumber: number };
  errMsg?: string;
}

interface OrderState {
  records: OrderRecord[];
  cursor: string | null;
  hasMore: boolean;
  currentPage: number;
  totalRecords: number;
  filters: OrderFilters;
  loading: boolean;
}

export function useOrders() {
  const [state, setState] = useState<OrderState>({
    records: [],
    cursor: null,
    hasMore: true,
    currentPage: 1,
    totalRecords: 0,
    filters: {},
    loading: false,
  });

  const [failed, setFailed] = useState<{ message: string; cursor?: string | null; filters: OrderFilters } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const latestQuery = useRef(0);
  const fetchRecords = useCallback(async (cursor?: string | null, filters?: OrderFilters) => {
    const requestId = ++latestQuery.current;
    const currentFilters = { ...(filters ?? state.filters) };
    // 切换出库单时先清除旧结果，避免加载中或查询失败时误认其他订单。
    if (!cursor && currentFilters.outboundRecordId && currentFilters.outboundRecordId !== state.filters.outboundRecordId) {
      setLoaded(false);
      setFailed(null);
      setState({ records: [], cursor: null, hasMore: false, currentPage: 1, totalRecords: 0, filters: currentFilters, loading: true });
    } else {
      setState(prev => ({ ...prev, loading: true }));
    }

    const requestData: Record<string, unknown> = {
      limit: PAGE_SIZE,
      cursor: cursor ?? null,
      ...currentFilters,
    };

    try {
      const result = await callFunction<QueryResult>('queryOrders', { data: requestData });
      if (requestId !== latestQuery.current) return null;
      const records = validatePage(result, cursor);
      setFailed(null);
      setLoaded(true);
      const nextCursor = result.cursor;
      const hasMore = result.hasMore !== undefined ? result.hasMore : !!nextCursor;

      setState(prev => {
        const newRecords = cursor ? [...prev.records, ...records] : records;
        const totalPages = Math.ceil(newRecords.length / PAGE_SIZE);
        return {
          records: newRecords,
          cursor: nextCursor,
          hasMore,
          currentPage: cursor ? Math.min(prev.currentPage + 1, totalPages) : 1,
          totalRecords: result.total ?? newRecords.length,
          filters: currentFilters,
          loading: false,
        };
      });

      return { records, nextCursor, hasMore };
    } catch (err) {
      if (requestId !== latestQuery.current) return null;
      setFailed({ cursor, filters: currentFilters, message: err instanceof Error ? err.message : '订单查询失败' });
      setState(prev => ({ ...prev, loading: false }));
      return null;
    }
  }, [state.filters]);

  /** 批量导入订单 */
  const importOrders = useCallback(async (orders: OrderRecord[], draftId?: string): Promise<SaveResult> => {
    try {
      const result = await callFunction<SaveResult>('saveOrders', { data: { orders, ...(draftId ? { draftId } : {}) } });
      if (result.success) {
        await fetchRecords(null, state.filters);
      }
      return result;
    } catch (err) {
      console.error('导入订单失败:', err);
      return { success: false, errMsg: String(err) };
    }
  }, [fetchRecords, state.filters]);

  /** 更新订单 */
  const updateOrder = useCallback(async (_id: string, updateData: Partial<OrderRecord>, onError?: (message: string) => void, original?: OrderRecord): Promise<boolean> => {
    try {
      const result = await callFunction<{ success: boolean; data?: Partial<OrderRecord>; errMsg?: string }>('updateOrder', {
        data: { _id, updateData, ...(original && { expectedShipment: {
          status: original.status, needsOutbound: original.needsOutbound, trackingNumber: original.trackingNumber,
          outboundRecordId: original.outboundRecordId, linkedOutboundId: original.linkedOutboundId,
          sfExpressOrderRecordId: original.sfExpressOrderRecordId, shippingFee: original.shippingFee,
          consignee: original.consignee, consigneePhone: original.consigneePhone, consigneeAddress: original.consigneeAddress,
        } }) },
      });
      if (result.success) {
        const savedData = { ...updateData, ...result.data };
        delete savedData.customerSelectionMode;
        delete savedData.customerLinkExpected;
        setState(prev => ({
          ...prev,
          records: prev.records.map(r => r._id === _id ? { ...r, ...savedData } : r),
        }));
        return true;
      }
      onError?.(result.errMsg || '修改失败');
      return false;
    } catch (err) {
      console.error('更新订单失败:', err);
      onError?.(err instanceof Error ? err.message : '修改失败，请重试');
      return false;
    }
  }, []);

  /** 从已发货租赁2订单创建售后订单。 */
  const createAfterSale = useCallback(async (input: CreateAfterSaleInput): Promise<CreateAfterSaleResult> => {
    try {
      return await callFunction<CreateAfterSaleResult>('manageAfterSaleOrders', {
        data: { action: 'create', ...input },
      });
    } catch (err) {
      console.error('创建售后订单失败:', err);
      return { success: false, errMsg: String(err) };
    }
  }, []);

  /** 查询原订单关联的全部售后订单。 */
  const listAfterSales = useCallback(async (sourceOrderId: string): Promise<AfterSaleListResult> => {
    try {
      return await callFunction<AfterSaleListResult>('manageAfterSaleOrders', {
        data: { action: 'listBySource', sourceOrderId },
      });
    } catch (err) {
      console.error('查询售后记录失败:', err);
      return { success: false, orders: [], errMsg: String(err) };
    }
  }, []);

  /** 查询售后订单对应的原订单。 */
  const getAfterSaleRelation = useCallback(async (orderId: string): Promise<AfterSaleRelationResult> => {
    try {
      return await callFunction<AfterSaleRelationResult>('manageAfterSaleOrders', {
        data: { action: 'getRelation', orderId },
      });
    } catch (err) {
      console.error('查询售后来源订单失败:', err);
      return { success: false, errMsg: String(err) };
    }
  }, []);

  /** 由订单生成待出库单（单/多订单合并），成功后回填 outboundRecordId */
  const generateOutbound = useCallback(async (
    orderIds: string[],
    shippingMethod: string,
    remark?: string,
  ): Promise<{ success: boolean; outboundId?: string; errMsg?: string }> => {
    try {
      const result = await callFunction<{ success: boolean; outboundId?: string; errMsg?: string }>('generateOutboundFromOrders', {
        data: { orderIds, shippingMethod, remark: remark || '' },
      });
      if (result.success) {
        setState(prev => ({
          ...prev,
          records: prev.records.map(r => orderIds.includes(r._id)
            ? { ...r, outboundRecordId: result.outboundId || r._id, shippingFee: shippingMethod }
            : r),
        }));
      }
      return result;
    } catch (err) {
      console.error('生成出库单失败:', err);
      return { success: false, errMsg: String(err) };
    }
  }, []);

  const resetFilters = useCallback(() => {
    setState(prev => ({
      ...prev,
      records: [],
      cursor: null,
      hasMore: true,
      currentPage: 1,
      totalRecords: 0,
      filters: {},
    }));
  }, []);

  const setCurrentPage = useCallback((page: number) => {
    setState(prev => ({ ...prev, currentPage: page }));
  }, []);

  const getPageRecords = useCallback((page: number): OrderRecord[] => {
    const start = (page - 1) * PAGE_SIZE;
    return state.records.slice(start, start + PAGE_SIZE);
  }, [state.records]);

  /** 获取所有记录（用于导出） */
  const getAllRecords = useCallback((): OrderRecord[] => {
    return state.records;
  }, [state.records]);

  /** 按条件全量查询订单（用于导出，自动分页获取全部） */
  const fetchAllRecords = useCallback(async (filters: OrderFilters): Promise<OrderRecord[]> => {
    const allRecords: OrderRecord[] = [];
    let skipCount = 0;
    const limit = 100;
    let hasMore = true;

    while (hasMore) {
      const requestData: Record<string, unknown> = {
        limit,
        cursor: String(skipCount),
        ...filters,
      };
      const result = await callFunction<QueryResult>('queryOrders', { data: requestData });
      const records = validatePage(result, String(skipCount));
      allRecords.push(...records);
      skipCount += records.length;
      hasMore = result.hasMore !== undefined ? result.hasMore : (records.length >= limit);
      // 安全上限：最多 10000 条
      if (hasMore && allRecords.length >= 10000) throw new Error('匹配超过 10000 条，请缩小导出范围');
    }

    return allRecords;
  }, []);

  return {
    ...state, loaded, failed,
    fetchRecords,
    importOrders,
    updateOrder,
    createAfterSale,
    listAfterSales,
    getAfterSaleRelation,
    generateOutbound,
    resetFilters,
    getPageRecords,
    setCurrentPage,
    getAllRecords,
    fetchAllRecords,
  };
}
