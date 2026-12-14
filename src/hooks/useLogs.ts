import { useState, useCallback } from 'react';
import { callFunction } from '../lib/cloudbase';
import { OperationLog, LogFilters } from '../types';

interface LogsState {
  records: OperationLog[];
  cursor: string | null;
  hasMore: boolean;
  total: number;
  loading: boolean;
  error: string;
}

export function useLogs() {
  const [state, setState] = useState<LogsState>({
    records: [],
    cursor: null,
    hasMore: false,
    total: 0,
    loading: false,
    error: '',
  });

  const fetchLogs = useCallback(async (cursor?: string | null, filters?: LogFilters) => {
    setState(prev => ({ ...prev, loading: true, error: '' }));

    const requestData: Record<string, unknown> = { limit: 20 };
    if (cursor) requestData.cursor = cursor;
    if (filters) {
      if (filters.operationType) requestData.operationType = filters.operationType;
      if (filters.logType) requestData.logType = filters.logType;
      if (filters.operator) requestData.operator = filters.operator;
      if (filters.startDate) requestData.startDate = filters.startDate;
      if (filters.endDate) requestData.endDate = filters.endDate;
    }

    try {
      const result = await callFunction<{
        success?: boolean;
        errMsg?: string;
        data: OperationLog[];
        cursor: string | null;
        hasMore: boolean;
        total: number;
      }>('getOperationLogs', requestData);

      if (result.success === false) throw new Error(result.errMsg || '查询操作日志失败');
      const nextRecords = Array.isArray(result.data) ? result.data : [];

      setState(prev => ({
        records: cursor ? [...prev.records, ...nextRecords] : nextRecords,
        cursor: result.cursor || null,
        hasMore: !!result.hasMore,
        total: Number(result.total) || 0,
        loading: false,
        error: '',
      }));

      return result;
    } catch (err) {
      console.error('查询操作日志失败:', err);
      setState(prev => ({ ...prev, loading: false, error: err instanceof Error ? err.message : '查询操作日志失败' }));
      return null;
    }
  }, []);

  const fetchRecordHistory = useCallback(async (recordId: string) => {
    try {
      const result = await callFunction<{
        success: boolean;
        data: Array<{
          _id: string;
          operationType: string;
          operator: string;
          operationTime: string;
          changes: Array<{ field: string; oldValue: unknown; newValue: unknown }>;
        }>;
        total: number;
      }>('getRecordHistory', { data: { recordId } });
      return result;
    } catch (err) {
      console.error('查询修改历史失败:', err);
      return null;
    }
  }, []);

  const saveOperationLog = useCallback(async (
    operationType: string,
    logType: string,
    logId: string,
    operationContent: string,
    operator: string
  ) => {
    try {
      const result = await callFunction<{ success: boolean; _id?: string }>('saveOperationLog', {
        operationType, logType, logId, operationContent, operator,
      });
      return result;
    } catch (err) {
      console.error('保存操作日志失败:', err);
      return { success: false };
    }
  }, []);

  return { ...state, fetchLogs, fetchRecordHistory, saveOperationLog };
}
