import { CopyableText } from '../components/ui/CopyableText';
import { usePermission } from '../contexts/PermissionContext';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Button, Input, MessagePlugin, Dialog, Select } from 'tdesign-react';
import { Search, RotateCcw, FileDown, ChevronDown, ChevronUp, RotateCw } from 'lucide-react';
import { OutboundRecord, OutboundFilters } from '../types';
import { OUTBOUND_STATUS_MAP } from '../data/dict';
import { useOutbound } from '../hooks/useOutbound';
import { useLogs } from '../hooks/useLogs';
import { useStorage } from '../hooks/useStorage';
import { formatDate, getOutboundRecipientName, getTotalQuantity } from '../utils/format';
import { getCurrentOperatorName } from '../lib/cloudbase';
import {
  RecordDetail,
  getNormalizedOutboundStatus,
  getOutboundStatusPillTheme,
} from '../components/RecordDetail';
import { RecordEdit } from '../components/RecordEdit';
import { exportOutboundRecordsExcel } from '../utils/recordExcel';
import { RecordExportDialog, type ExportFilterSummaryItem } from '../components/RecordExportDialog';
import { useTabDirty, useTabWorkspace } from '../contexts/TabWorkspaceContext';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTableCard, FilterCard } from '../components/ui/TableCards';
import { StatusPill } from '../components/ui/StatusPill';

/** 仅允许删除无业务关联的手工待出库记录；缺少状态的历史单按已出库处理。 */
function canDeleteOutboundRecord(record: OutboundRecord | null): boolean {
  if (!record) return false;
  if (getNormalizedOutboundStatus(record) !== 'pending') return false;
  if (record.completedAt || record.completedDate) return false;
  if (record.trackingNumber && record.trackingNumber.trim() !== '') return false;
  if (record.source === 'order') return false;
  if ((record.orderIds?.length || 0) > 0) return false;
  if ((record.orderLines?.length || 0) > 0) return false;
  if (record.linkedOrderId || record.orderId) return false;
  if (record.afterSaleCaseId || record.afterSaleLinked) return false;
  if (record.cancellationTaskId) return false;
  if (record.sfExpressOrderRecordId) return false;
  return true;
}

export function OutboundList() {
  const { openTab } = useTabWorkspace();
  const outbound = useOutbound();
  const logs = useLogs();
  const { can, canAccessPage } = usePermission();
  // 与 updateRecord 和 deleteOutboundRecord 的 Web 端页面权限回退保持一致。
  const canViewOrders = canAccessPage('/orders');
  const canEditRecord = can('outbound:update') || canAccessPage('/outbound');
  const canDeleteRecord = can('outbound:delete') || canAccessPage('/outbound');
  const deletingRef = useRef(false);
  const exportingRef = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const { notifyRecordChange } = useStorage();

  const [detailVisible, setDetailVisible] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<OutboundRecord | null>(null);
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [filters, setFilters] = useState<OutboundFilters>({});
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [exportVisible, setExportVisible] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  useTabDirty(editVisible && editDirty, '出库记录');

  useEffect(() => {
    outbound.fetchRecords();
  }, []);

  const handleSearch = () => {
    const searchFilters: OutboundFilters = { ...filters };
    // trim 字符串字段，避免前后空格导致查不到
    if (searchFilters.customerName) searchFilters.customerName = searchFilters.customerName.trim();
    if (searchFilters.trackingNumber) searchFilters.trackingNumber = searchFilters.trackingNumber.trim();
    if (searchFilters.model) searchFilters.model = searchFilters.model.trim();
    outbound.fetchRecords(null, searchFilters);
  };

  const handleReset = () => {
    setFilters({});
    outbound.fetchRecords(null, {});
  };

  const handleRetry = () => {
    outbound.changePage(outbound.currentPage);
  };

  const handleExport = async (startDate: string, endDate: string, personName: string) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const exportFilters: OutboundFilters = {
        // 与当前列表使用同一组已生效筛选条件，再应用导出日期范围。
        ...outbound.filters,
        customerName: personName || undefined,
        startDate,
        endDate,
      };
      const records = await outbound.fetchAllRecords(exportFilters);
      if (records.length === 0) {
        MessagePlugin.warning('当前筛选条件和所选日期范围内没有出库记录');
        return;
      }
      exportOutboundRecordsExcel(records, startDate, endDate);
      MessagePlugin.success(`已按当前筛选条件导出 ${records.length} 条出库记录`);
      setExportVisible(false);
    } catch (err) {
      MessagePlugin.error('导出失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const handleDetail = (record: OutboundRecord) => {
    setCurrentRecord(record);
    setDetailVisible(true);
  };

  const viewLinkedOrders = (record: OutboundRecord) => {
    if (!canViewOrders) return;
    const outboundRecordId = record._id?.trim();
    if (!outboundRecordId) {
      MessagePlugin.warning('出库记录缺少编号，无法查询关联订单');
      return;
    }
    setDetailVisible(false);
    openTab('/orders', { state: { filter: { outboundRecordId } } });
  };

  const handleEdit = () => {
    setDetailVisible(false);
    setEditVisible(true);
  };

  const handleSave = async (recordId: string, updateData: Record<string, unknown>) => {
    if (!currentRecord || currentRecord._id !== recordId) return false;
    const success = await outbound.updateRecord(recordId, updateData as Partial<OutboundRecord>,
      updateData.phonePhotos ? currentRecord.phonePhotos || [] : undefined);
    if (success) {
      const operator = await getCurrentOperatorName().catch(() => '未知用户');
      const customer = String(updateData.customerName || currentRecord.customerName || '');
      const logResult = await logs.saveOperationLog('update', 'outbound', recordId, updateData.phonePhotos ? `${customer} · 修改出库照片` : customer, operator);
      await notifyRecordChange('update', 'outbound', { ...currentRecord, ...updateData } as Record<string, unknown>, logResult?._id);
      outbound.changePage(outbound.currentPage);
    }
    return success;
  };

  const handleDelete = async () => {
    if (!currentRecord || deletingRef.current || !canDeleteRecord || !canDeleteOutboundRecord(currentRecord)) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      const success = await outbound.deleteRecord(currentRecord._id);
      if (success) {
        const operator = await getCurrentOperatorName();
        await logs.saveOperationLog('delete', 'outbound', currentRecord._id, currentRecord.customerName, operator);
        await notifyRecordChange('delete', 'outbound', currentRecord as unknown as Record<string, unknown>);
        MessagePlugin.success('删除成功');
        setDeleteConfirmVisible(false);
        setDetailVisible(false);
        void outbound.changePage(outbound.records.length <= 1 ? Math.max(1, outbound.currentPage - 1) : outbound.currentPage);
      } else {
        setDeleteConfirmVisible(false);
        MessagePlugin.error('删除失败');
      }
    } catch (err) {
      // 服务端因跨集合反向关联拒绝删除时保留记录并展示返回原因
      setDeleteConfirmVisible(false);
      MessagePlugin.error('删除失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const moreFilterCount = useMemo(() => {
    return outbound.filters.model ? 1 : 0;
  }, [outbound.filters]);

  const exportExtraSummary = useMemo<ExportFilterSummaryItem[]>(() => {
    const committed = outbound.filters;
    const items: ExportFilterSummaryItem[] = [];
    if (committed.trackingNumber) items.push({ label: '快递单号', value: committed.trackingNumber });
    if (committed.outboundStatus) {
      items.push({
        label: '出库状态',
        value: (OUTBOUND_STATUS_MAP as Record<string, string>)[committed.outboundStatus] || committed.outboundStatus,
      });
    }
    if (committed.model) items.push({ label: '手机型号', value: committed.model });
    return items;
  }, [outbound.filters]);

  const headerSummary = outbound.loading
    ? '正在查询出库记录...'
    : outbound.error
      ? '查询失败，请重试'
      : `当前筛选共 ${outbound.totalRecords} 条出库记录`;

  const paginationTotalText = outbound.loading
    ? '查询中...'
    : outbound.error
      ? '查询失败'
      : `共 ${outbound.totalRecords} 条`;

  const columns = [
    { colKey: 'outboundDate', title: '出库时间', width: 154, cell: ({ row }: { row: OutboundRecord }) => formatDate(row.outboundDate, 'record') },
    {
      colKey: 'outboundStatus', title: '状态', width: 92,
      cell: ({ row }: { row: OutboundRecord }) => {
        const st = getNormalizedOutboundStatus(row);
        return <StatusPill theme={getOutboundStatusPillTheme(st)} label={OUTBOUND_STATUS_MAP[st]} />;
      },
    },
    { colKey: 'customerName', title: '收件人', width: 140, ellipsis: true, cell: ({ row }: { row: OutboundRecord }) => getOutboundRecipientName(row) },
    { colKey: 'trackingNumber', title: '快递单号', width: 152, cell: ({ row }: { row: OutboundRecord }) => <CopyableText label="快递单号" value={row.trackingNumber} /> },
    {
      colKey: 'phoneModels', title: '手机型号', width: 200, ellipsis: true,
      cell: ({ row }: { row: OutboundRecord }) => row.phoneModels?.map(m => `${m.model} x${m.quantity}`).join(', ') || '-',
    },
    { colKey: 'totalQuantity', title: '数量', align: 'right' as const, width: 60, cell: ({ row }: { row: OutboundRecord }) => getTotalQuantity(row) },
    {
      colKey: 'hasIssue', title: '异常', width: 78,
      cell: ({ row }: { row: OutboundRecord }) => (
        <StatusPill theme={row.hasIssue ? 'danger' : 'default'} label={row.hasIssue ? '有异常' : '正常'} />
      ),
    },
    {
      colKey: 'op', title: '操作', width: canViewOrders ? 160 : 80, fixed: 'right' as const,
      cell: ({ row }: { row: OutboundRecord }) => (
        <div className="flex items-center" onClick={e => e.stopPropagation()}>
          <Button variant="text" theme="primary" size="small" onClick={() => handleDetail(row)}>详情</Button>
          {canViewOrders && (
            <Button variant="text" theme="primary" size="small" onClick={() => viewLinkedOrders(row)}>
              查看关联订单
            </Button>
          )}
        </div>
      ),
    },
  ];

  const currentStatus = currentRecord ? getNormalizedOutboundStatus(currentRecord) : null;
  const allowEdit = canEditRecord && currentStatus !== 'cancelled' && !currentRecord?.cancellationTaskId;
  const allowDelete = canDeleteRecord && canDeleteOutboundRecord(currentRecord);

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader title="出库记录" summary={headerSummary}>
        <Button variant="outline" className="h-9 rounded-lg" icon={<FileDown size={16} />} onClick={() => setExportVisible(true)}>
          导出 Excel
        </Button>
      </PageHeader>

      {/* 筛选栏 */}
      <FilterCard onSearch={handleSearch}>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[148px_minmax(0,1fr)_116px] xl:grid-cols-[148px_minmax(12.5rem,1.4fr)_112px_minmax(15rem,1.35fr)_auto]">
          <div className="min-w-0">
            <label className="block text-xs text-muted mb-1">收件人</label>
            <Input
              placeholder="收件人姓名"
              clearable
              value={filters.customerName || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, customerName: val as string }))}
            />
          </div>
          <div className="min-w-0">
            <label className="block text-xs text-muted mb-1">快递单号</label>
            <Input
              placeholder="请输入快递单号"
              clearable
              value={filters.trackingNumber || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, trackingNumber: val as string }))}
            />
          </div>
          <div className="min-w-0">
            <label className="block text-xs text-muted mb-1">出库状态</label>
            <Select
              placeholder="全部状态"
              clearable
              value={filters.outboundStatus || ''}
              onChange={(val) => setFilters(prev => ({ ...prev, outboundStatus: (val as string) || '' }))}
              options={[
                { label: '全部', value: '' },
                { label: OUTBOUND_STATUS_MAP.pending, value: 'pending' },
                { label: OUTBOUND_STATUS_MAP.completed, value: 'completed' },
                { label: OUTBOUND_STATUS_MAP.cancelled, value: 'cancelled' },
              ]}
            />
          </div>
          <div className="min-w-0 sm:col-span-2 lg:col-span-2 xl:col-span-1">
            <label className="block text-xs text-muted mb-1">出库日期</label>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1">
              <input
                type="date"
                aria-label="开始日期"
                className="order-filter-date-input w-full min-w-0 px-3 border border-gray-300 text-sm tabular-nums focus:outline-none focus:border-primary"
                value={filters.startDate || ''}
                onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))}
              />
              <span className="px-1 text-xs text-muted">至</span>
              <input
                type="date"
                aria-label="结束日期"
                className="order-filter-date-input w-full min-w-0 px-3 border border-gray-300 text-sm tabular-nums focus:outline-none focus:border-primary"
                value={filters.endDate || ''}
                onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-1 xl:justify-end xl:flex-nowrap">
            <Button theme="primary" icon={<Search size={16} />} loading={outbound.loading} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
            <Button variant="text" theme="primary" onClick={() => setShowMoreFilters(v => !v)}>
              <span className="inline-flex items-center gap-1">
                更多筛选{moreFilterCount > 0 ? ` (${moreFilterCount})` : ''}
                {showMoreFilters ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </span>
            </Button>
          </div>
        </div>

        {showMoreFilters && (
          <div className="mt-3 pt-3 border-t border-[#EEF0F2] grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 [&>*]:min-w-0">
            <div>
              <label className="block text-xs text-muted mb-1">手机型号</label>
              <Input
                placeholder="请输入手机型号"
                clearable
                value={filters.model || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, model: val as string }))}
              />
            </div>
          </div>
        )}
      </FilterCard>

      {/* 表格 */}
      <DataTableCard
        pagination={
          <>
            <Button
              size="small"
              variant="outline"
              disabled={outbound.loading || outbound.currentPage <= 1}
              onClick={() => outbound.changePage(outbound.currentPage - 1)}
            >
              上一页
            </Button>
            <span className="text-sm tabular-nums text-muted">第 {outbound.currentPage} 页</span>
            <Button
              size="small"
              variant="outline"
              disabled={outbound.loading || !outbound.hasMore}
              onClick={() => outbound.changePage(outbound.currentPage + 1)}
            >
              下一页
            </Button>
            <span className="page-total text-sm tabular-nums text-muted">{paginationTotalText}</span>
          </>
        }
      >
        {outbound.error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F5C2C7] bg-[#FFF7F7] px-4 py-2.5 text-sm text-[#AD3040]">
            <span>查询失败：{outbound.error}</span>
            <Button size="small" variant="outline" theme="danger" icon={<RotateCw size={14} />} onClick={handleRetry}>
              重试
            </Button>
          </div>
        )}
        <Table
          key={JSON.stringify([outbound.filters, outbound.currentPage])}
          data={outbound.records}
          columns={columns}
          size="small"
          loading={outbound.loading}
          empty={outbound.error ? '查询失败，请重试' : '未找到匹配的出库记录'}
          rowKey="_id"
          tableLayout="fixed"
          hover
          stripe
          rowClassName={({ row }: { row: OutboundRecord }) => (row.hasIssue ? 'order-row-unreceived' : '')}
        />
      </DataTableCard>

      {/* 详情抽屉 */}
      <RecordDetail
        deleteConfirmVisible={deleteConfirmVisible}
        visible={detailVisible}
        record={currentRecord}
        type="outbound"
        onClose={() => setDetailVisible(false)}
        onViewLinkedOrders={canViewOrders && currentRecord ? () => viewLinkedOrders(currentRecord) : undefined}
        onEdit={allowEdit ? handleEdit : undefined}
        onDelete={allowDelete ? () => setDeleteConfirmVisible(true) : undefined}
      />

      {/* 编辑弹窗 */}
      <RecordEdit
        visible={editVisible}
        record={currentRecord}
        type="outbound"
        onClose={() => setEditVisible(false)}
        onSave={handleSave}
        onDirtyChange={setEditDirty}
        onSyncFromOrders={async () => {
          if (!currentRecord?._id) return { success: false, errMsg: '出库记录不存在' };
          const result = await outbound.syncModelsFromOrders(currentRecord._id);
          if (result.success && result.phoneModels) {
            setCurrentRecord(prev => prev?._id === currentRecord._id ? {
              ...prev,
              phoneModels: result.phoneModels || prev.phoneModels,
              remark: result.remark ?? prev.remark,
            } : prev);
            void outbound.changePage(outbound.currentPage);
          }
          return result;
        }}
        onEditLinkedOrders={canViewOrders && currentRecord ? () => viewLinkedOrders(currentRecord) : undefined}
      />

      {/* 删除确认 */}
      <Dialog
        className="order-form-dialog"
        header="确认删除"
        visible={deleteConfirmVisible}
        confirmBtn={{ content: '确认删除', theme: 'danger', loading: deleting }}
        cancelBtn={{ content: '取消', disabled: deleting }}
        closeOnEscKeydown={!deleting}
        closeOnOverlayClick={!deleting}
        onClose={() => { if (!deletingRef.current) setDeleteConfirmVisible(false); }}
        onConfirm={handleDelete}
      >
        <p className="text-sm text-ink">确认删除以下出库记录？此操作不可撤销。</p>
        {currentRecord && <p className="mt-3 break-all rounded-lg bg-gray-50 p-3 text-sm tabular-nums text-ink">
          {getOutboundRecipientName(currentRecord) || '姓名未填写'} · {currentRecord.outboundDate} · {currentRecord.trackingNumber || currentRecord._id}
        </p>}
      </Dialog>

      <RecordExportDialog
        visible={exportVisible}
        recordLabel="出库记录"
        exporting={exporting}
        personFilterLabel="收件人"
        initialPersonName={outbound.filters.customerName || ''}
        initialStartDate={outbound.filters.startDate || ''}
        initialEndDate={outbound.filters.endDate || ''}
        extraFilterSummary={exportExtraSummary}
        onClose={() => setExportVisible(false)}
        onExport={handleExport}
      />
    </div>
  );
}
