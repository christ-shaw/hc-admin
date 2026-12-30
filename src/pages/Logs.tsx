import { StatusPill } from '../components/ui/StatusPill';
import { FilterCard } from '../components/ui/TableCards';
import { PageHeader } from '../components/ui/PageHeader';
import { useEffect, useRef, useState } from 'react';
import { Table, Button, Input, Select, Dialog, Loading } from 'tdesign-react';
import { Search, RotateCcw } from 'lucide-react';
import { OperationLog, LogFilters } from '../types';
import { useLogs } from '../hooks/useLogs';
import { formatDate } from '../utils/format';

const OPERATION_TYPE_MAP: Record<string, { label: string; theme: 'success' | 'info' | 'danger' }> = {
  create: { label: '创建', theme: 'success' },
  update: { label: '更新', theme: 'info' },
  delete: { label: '删除', theme: 'danger' },
};

const LOG_TYPE_MAP: Record<string, { label: string; theme: 'success' | 'danger' }> = {
  inbound: { label: '入库', theme: 'success' },
  outbound: { label: '出库', theme: 'danger' },
};

export function Logs() {
  const { records, hasMore, cursor, appliedFilters, failedRequest, total, loading, error, fetchLogs, fetchRecordHistory } = useLogs();
  const [filters, setFilters] = useState<LogFilters>({});
  const [historyVisible, setHistoryVisible] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyRequest = useRef(0);
  const [historyError, setHistoryError] = useState<OperationLog | null>(null);
  const [historyData, setHistoryData] = useState<unknown[]>([]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const handleSearch = () => {
    fetchLogs(null, filters);
  };

  const handleReset = () => {
    setFilters({});
    fetchLogs(null, {});
  };

  const handleViewHistory = async (log: OperationLog) => {
    if (!log.logId) return;
    const request = ++historyRequest.current;
    setHistoryData([]);
    setHistoryError(null);
    setHistoryVisible(true);
    setHistoryLoading(true);
    const result = await fetchRecordHistory(log.logId);
    if (request !== historyRequest.current) return;
    if (result?.success && Array.isArray(result.data)) {
      setHistoryData(result.data);
    } else {
      setHistoryError(log);
    }
    setHistoryLoading(false);
  };

  function typeBadge(row: OperationLog, field: 'logType' | 'operationType') {
    const config = field === 'logType' ? LOG_TYPE_MAP[row.logType] : OPERATION_TYPE_MAP[row.operationType];
    return config ? <StatusPill theme={config.theme} label={config.label} /> : row[field];
  }

  const columns = [
    { colKey: 'operationTime', title: '时间', width: 140, cell: ({ row }: { row: OperationLog }) => formatDate(row.operationTime) },
    { colKey: 'operator', title: '操作人', width: 100 },
    {
      colKey: 'operationType', title: '操作类型', width: 80,
      cell: ({ row }: { row: OperationLog }) => typeBadge(row, 'operationType'),
    },
    {
      colKey: 'logType', title: '日志类型', width: 80,
      cell: ({ row }: { row: OperationLog }) => typeBadge(row, 'logType'),
    },
    { colKey: 'operationContent', title: '操作内容', ellipsis: true },
    {
      colKey: 'op', title: '操作', width: 100, fixed: 'right' as const,
      cell: ({ row }: { row: OperationLog }) => (
        <Button variant="text" theme="primary" size="small" disabled={!row.logId} onClick={() => handleViewHistory(row)}>
          修改历史
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader title="操作日志" summary="按操作人、类型和日期查找操作记录" />

      {/* 筛选栏 */}
      <FilterCard onSearch={handleSearch}>
        <div className="log-filters grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 items-end">
          <label>操作人
            <Input placeholder="操作人" value={filters.operator || ''} onChange={(val) => setFilters(prev => ({ ...prev, operator: val as string }))} />
          </label>
          <label>操作类型
            <Select
              placeholder="操作类型"
              value={filters.operationType || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, operationType: val as string }))}
              options={[
                { label: '全部', value: '' },
                { label: '创建', value: 'create' },
                { label: '更新', value: 'update' },
                { label: '删除', value: 'delete' },
              ]}
            />
          </label>
          <label>日志类型
            <Select
              placeholder="日志类型"
              value={filters.logType || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, logType: val as string }))}
              options={[
                { label: '全部', value: '' },
                { label: '入库', value: 'inbound' },
                { label: '出库', value: 'outbound' },
              ]}
            />
          </label>
          <label>开始日期
            <input type="date" className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" aria-label="开始日期" value={filters.startDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))} />
          </label>
          <label>结束日期
            <input type="date" className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" aria-label="结束日期" value={filters.endDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))} />
          </label>
          <div className="log-actions flex gap-2">
            <Button theme="primary" icon={<Search size={16} />} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
          </div>
        </div>
      </FilterCard>

      {/* 日志表格 */}
      {error && failedRequest && (
        <p role="alert" className="text-sm text-red-700">
          {error}{records.length > 0 && '（保留已加载的记录）'}{' '}
          <button className="underline" onClick={() => fetchLogs(failedRequest.cursor, failedRequest.filters)}>重试</button>
        </p>
      )}
      <div className="glass-card">
        {records.length > 0 && <ul aria-label="操作记录" className="divide-y divide-slate-100 md:hidden" aria-busy={loading}>
          {records.map(row => <li key={row._id} className="space-y-2 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {typeBadge(row, 'logType')}{typeBadge(row, 'operationType')}
              <button className="ml-auto py-1 text-primary disabled:text-muted" disabled={loading || !row.logId}
                onClick={() => handleViewHistory(row)}>修改历史</button>
            </div>
            <p className="break-words">{row.operationContent}</p>
            <p className="flex flex-wrap justify-between gap-1 break-all text-xs text-muted">
              <span>{row.operator}</span><time>{formatDate(row.operationTime)}</time>
            </p>
          </li>)}
        </ul>}
        <div className={records.length ? 'hidden md:block' : ''}>
          <Table data={records} columns={columns} loading={loading} empty={error ? '加载失败，请重试' : '暂无操作日志'} rowKey="_id" stripe hover />
        </div>
        <div className="flex justify-center items-center gap-3 py-4 border-t border-gray-100">
          <span className="text-sm text-gray-400">已显示 {records.length} / {total} 条</span>
          {hasMore && !error && (
            <Button variant="outline" size="small" disabled={loading} onClick={() => fetchLogs(cursor, appliedFilters)}>加载更多</Button>
          )}
        </div>
      </div>

      {/* 修改历史弹窗 */}
      <Dialog header="修改历史" visible={historyVisible} onClose={() => { historyRequest.current++; setHistoryVisible(false); }} width="700px" footer={null}>
        {historyLoading ? (
          <div className="flex justify-center py-8"><Loading /></div>
        ) : historyError ? (
          <div role="alert" className="flex items-center justify-center gap-3 py-8 text-danger">
            修改历史加载失败
            <Button variant="outline" onClick={() => handleViewHistory(historyError)}>重试</Button>
          </div>
        ) : historyData.length === 0 ? (
          <p className="text-center text-gray-400 py-8">暂无修改历史</p>
        ) : (
          <div className="space-y-4 max-h-[60vh] overflow-auto">
            {(historyData as Array<Record<string, unknown>>).map((item, i) => (
              <div key={i} className="border border-gray-200 rounded-lg overflow-hidden">
                <div className="bg-gray-50 px-4 py-2 text-sm flex gap-4">
                  <span className="text-primary font-medium">#{i + 1}</span>
                  <span className="text-gray-500">{formatDate(item.operationTime as string)}</span>
                  <span className="text-success">{item.operator as string}</span>
                </div>
                {(item.changes as Array<Record<string, unknown>>)?.length > 0 && (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50">
                        <th className="px-3 py-2 text-left">字段</th>
                        <th className="px-3 py-2 text-left">旧值</th>
                        <th className="px-3 py-2 text-left">新值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(item.changes as Array<Record<string, unknown>>).map((change, j) => (
                        <tr key={j} className="border-t">
                          <td className="px-3 py-2 font-medium">{change.field as string}</td>
                          <td className="px-3 py-2 text-danger bg-red-50">
                            <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(change.oldValue, null, 2)}</pre>
                          </td>
                          <td className="px-3 py-2 text-success bg-green-50">
                            <pre className="text-xs whitespace-pre-wrap">{JSON.stringify(change.newValue, null, 2)}</pre>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        )}
      </Dialog>
    </div>
  );
}
