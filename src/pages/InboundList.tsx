import { CopyableText } from '../components/ui/CopyableText';
import { usePermission } from '../contexts/PermissionContext';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Button, Input, Select, MessagePlugin, Dialog } from 'tdesign-react';
import { Search, RotateCcw, FileDown, ChevronDown, ChevronUp, RotateCw } from 'lucide-react';
import { InboundRecord, InboundFilters } from '../types';
import { useInbound } from '../hooks/useInbound';
import { useLogs } from '../hooks/useLogs';
import { useStorage } from '../hooks/useStorage';
import { formatDate, getTotalQuantity } from '../utils/format';
import { getCurrentOperatorName } from '../lib/cloudbase';
import { RecordDetail } from '../components/RecordDetail';
import { RecordEdit } from '../components/RecordEdit';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { exportInboundRecordsExcel } from '../utils/recordExcel';
import { RecordExportDialog, type ExportFilterSummaryItem } from '../components/RecordExportDialog';
import { useTabDirty } from '../contexts/TabWorkspaceContext';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTableCard, FilterCard } from '../components/ui/TableCards';
import { StatusPill } from '../components/ui/StatusPill';

export function InboundList() {
  const inbound = useInbound();
  const logs = useLogs();
  const { can, canAccessPage } = usePermission();
  // 与 updateRecord 和 deleteInboundRecord 的 Web 端页面权限回退保持一致。
  const canEditRecord = can('inbound:update') || canAccessPage('/inbound');
  const canDeleteRecord = can('inbound:delete') || canAccessPage('/inbound');
  const deletingRef = useRef(false);
  const exportingRef = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const { notifyRecordChange } = useStorage();
  const dictionaries = useDictionaries();
  const channelTypeOptions = dictionaries.getOptions(DICT_CODES.channelType, { label: '全部', value: '' });

  const [detailVisible, setDetailVisible] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<InboundRecord | null>(null);
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);

  const [filters, setFilters] = useState<InboundFilters>({});
  const [channelTypeFilter, setChannelTypeFilter] = useState('');
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [exportVisible, setExportVisible] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  useTabDirty(editVisible && editDirty, '入库记录');

  useEffect(() => {
    inbound.fetchRecords();
  }, []);

  const handleSearch = () => {
    const searchFilters: InboundFilters = { ...filters };
    // trim 字符串字段，避免前后空格导致查不到
    if (searchFilters.customerName) searchFilters.customerName = searchFilters.customerName.trim();
    if (searchFilters.shopName) searchFilters.shopName = searchFilters.shopName.trim();
    if (searchFilters.trackingNumber) searchFilters.trackingNumber = searchFilters.trackingNumber.trim();
    if (searchFilters.model) searchFilters.model = searchFilters.model.trim();
    if (channelTypeFilter) searchFilters.channelType = channelTypeFilter;
    else delete searchFilters.channelType;
    inbound.fetchRecords(null, searchFilters);
  };

  const handleReset = () => {
    setFilters({});
    setChannelTypeFilter('');
    inbound.fetchRecords(null, {});
  };

  const handleRetry = () => {
    inbound.changePage(inbound.currentPage);
  };

  const handleExport = async (startDate: string, endDate: string, personName: string) => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const exportFilters: InboundFilters = {
        // 沿用列表中已经点击“查询”生效的条件，避免导出混入其他客户或渠道的数据。
        ...inbound.filters,
        customerName: personName || undefined,
        startDate,
        endDate,
      };
      const records = await inbound.fetchAllRecords(exportFilters);
      if (records.length === 0) {
        MessagePlugin.warning('当前筛选条件和所选日期范围内没有入库记录');
        return;
      }
      exportInboundRecordsExcel(
        records,
        startDate,
        endDate,
        value => dictionaries.getLabel(DICT_CODES.channelType, value),
      );
      MessagePlugin.success(`已按当前筛选条件导出 ${records.length} 条入库记录`);
      setExportVisible(false);
    } catch (err) {
      MessagePlugin.error('导出失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const handleDetail = (record: InboundRecord) => {
    setCurrentRecord(record);
    setDetailVisible(true);
  };

  const handleEdit = () => {
    setDetailVisible(false);
    setEditVisible(true);
  };

  const handleSave = async (recordId: string, updateData: Record<string, unknown>) => {
    if (!currentRecord || currentRecord._id !== recordId) return false;
    const success = await inbound.updateRecord(recordId, updateData as Partial<InboundRecord>, {
      expectedPackagePhotos: updateData.packagePhotos ? currentRecord.packagePhotos || [] : undefined,
      expectedPhonePhotos: updateData.phonePhotos ? currentRecord.phonePhotos || [] : undefined,
    });
    if (success) {
      const operator = await getCurrentOperatorName().catch(() => '未知用户');
      const customer = String(updateData.customerName || currentRecord.customerName || '');
      const editsPhotos = updateData.packagePhotos || updateData.phonePhotos;
      const logResult = await logs.saveOperationLog('update', 'inbound', recordId, editsPhotos ? `${customer} · 修改入库照片` : customer, operator);
      await notifyRecordChange('update', 'inbound', { ...currentRecord, ...updateData } as Record<string, unknown>, logResult?._id);
      inbound.changePage(inbound.currentPage);
    }
    return success;
  };

  const handleDelete = async () => {
    if (!currentRecord || deletingRef.current || !canDeleteRecord) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      const success = await inbound.deleteRecord(currentRecord._id);
      if (success) {
        const operator = await getCurrentOperatorName();
        await logs.saveOperationLog('delete', 'inbound', currentRecord._id, currentRecord.customerName, operator);
        await notifyRecordChange('delete', 'inbound', currentRecord as unknown as Record<string, unknown>);
        MessagePlugin.success('删除成功');
        setDeleteConfirmVisible(false);
        setDetailVisible(false);
        void inbound.changePage(inbound.records.length <= 1 ? Math.max(1, inbound.currentPage - 1) : inbound.currentPage);
      } else {
        MessagePlugin.error('删除失败');
      }
    } catch (err) {
      MessagePlugin.error('删除失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  // 按已提交筛选统计折叠区生效条件数；hasIssue === false（正常）与 true 一样计为 1
  const moreFilterCount = useMemo(() => {
    const committed = inbound.filters;
    return [
      Boolean(committed.channelType),
      Boolean(committed.shopName),
      Boolean(committed.model),
      committed.hasIssue !== undefined,
    ].filter(Boolean).length;
  }, [inbound.filters]);

  const exportExtraSummary = useMemo<ExportFilterSummaryItem[]>(() => {
    const committed = inbound.filters;
    const items: ExportFilterSummaryItem[] = [];
    if (committed.trackingNumber) items.push({ label: '快递单号', value: committed.trackingNumber });
    if (committed.channelType) {
      items.push({ label: '渠道类型', value: dictionaries.getLabel(DICT_CODES.channelType, committed.channelType) || committed.channelType });
    }
    if (committed.shopName) items.push({ label: '渠道名称', value: committed.shopName });
    if (committed.model) items.push({ label: '手机型号', value: committed.model });
    if (committed.hasIssue !== undefined) {
      items.push({ label: '异常状态', value: committed.hasIssue ? '有异常' : '正常' });
    }
    return items;
  }, [dictionaries, inbound.filters]);

  const headerSummary = inbound.loading
    ? '正在查询入库记录...'
    : inbound.error
      ? '查询失败，请重试'
      : `当前筛选共 ${inbound.totalRecords} 条入库记录`;

  const paginationTotalText = inbound.loading
    ? '查询中...'
    : inbound.error
      ? '查询失败'
      : `共 ${inbound.totalRecords} 条`;

  const columns = [
    { colKey: 'inboundDate', title: '入库时间', width: 154, cell: ({ row }: { row: InboundRecord }) => formatDate(row.inboundDate, 'record') },
    { colKey: 'customerName', title: '客户名称', width: 120, ellipsis: true },
    {
      colKey: 'salesperson', title: '销售人员', width: 86, ellipsis: true,
      cell: ({ row }: { row: InboundRecord }) => dictionaries.getLabel(DICT_CODES.salesperson, row.salesperson?.trim()) || '—',
    },
    { colKey: 'type', title: '渠道类型', width: 82, cell: ({ row }: { row: InboundRecord }) => dictionaries.getLabel(DICT_CODES.channelType, row.type) || '-' },
    { colKey: 'shopName', title: '渠道名称', width: 110, ellipsis: true },
    { colKey: 'trackingNumber', title: '快递单号', width: 152, cell: ({ row }: { row: InboundRecord }) => <CopyableText label="快递单号" value={row.trackingNumber} /> },
    {
      colKey: 'phoneModels', title: '手机型号', width: 200, ellipsis: true,
      cell: ({ row }: { row: InboundRecord }) => row.phoneModels?.map(m => `${m.model} x${m.quantity}`).join(', ') || '-',
    },
    { colKey: 'totalQuantity', title: '数量', align: 'right' as const, width: 60, cell: ({ row }: { row: InboundRecord }) => getTotalQuantity(row) },
    {
      colKey: 'hasIssue', title: '异常', width: 78,
      cell: ({ row }: { row: InboundRecord }) => (
        <StatusPill theme={row.hasIssue ? 'danger' : 'default'} label={row.hasIssue ? '有异常' : '正常'} />
      ),
    },
    {
      colKey: 'op', title: '操作', width: 80, fixed: 'right' as const,
      cell: ({ row }: { row: InboundRecord }) => (
        <Button variant="text" theme="primary" size="small" onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDetail(row); }}>
          详情
        </Button>
      ),
    },
  ];

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader title="入库记录" summary={headerSummary}>
        <Button variant="outline" className="h-9 rounded-lg" icon={<FileDown size={16} />} onClick={() => setExportVisible(true)}>
          导出 Excel
        </Button>
      </PageHeader>

      {/* 筛选栏 */}
      <FilterCard onSearch={handleSearch}>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)_minmax(15rem,1.4fr)] xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)_minmax(16rem,1.45fr)_auto]">
          <div className="min-w-0">
            <label className="block text-xs text-muted mb-1">客户名称</label>
            <Input
              placeholder="客户名称（支持部分名称）"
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
          <div className="min-w-0 sm:col-span-2 lg:col-span-1">
            <label className="block text-xs text-muted mb-1">入库日期</label>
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
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-3 xl:col-span-1 xl:justify-end xl:flex-nowrap">
            <Button theme="primary" icon={<Search size={16} />} loading={inbound.loading} onClick={handleSearch}>查询</Button>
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
              <label className="block text-xs text-muted mb-1">渠道类型</label>
              <Select
                placeholder="全部渠道类型"
                value={channelTypeFilter}
                onChange={(val) => setChannelTypeFilter(val as string)}
                options={channelTypeOptions}
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">渠道名称</label>
              <Input
                placeholder="请输入渠道名称"
                clearable
                value={filters.shopName || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, shopName: val as string }))}
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">手机型号</label>
              <Input
                placeholder="请输入手机型号"
                clearable
                value={filters.model || ''}
                onChange={(val) => setFilters(prev => ({ ...prev, model: val as string }))}
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">异常状态</label>
              <Select
                placeholder="全部异常状态"
                value={filters.hasIssue === undefined ? '' : String(filters.hasIssue)}
                onChange={(val) => setFilters(prev => ({ ...prev, hasIssue: val === '' ? undefined : val === 'true' }))}
                options={[{ label: '全部', value: '' }, { label: '有异常', value: 'true' }, { label: '正常', value: 'false' }]}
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
              disabled={inbound.loading || inbound.currentPage <= 1}
              onClick={() => inbound.changePage(inbound.currentPage - 1)}
            >
              上一页
            </Button>
            <span className="text-sm tabular-nums text-muted">第 {inbound.currentPage} 页</span>
            <Button
              size="small"
              variant="outline"
              disabled={inbound.loading || !inbound.hasMore}
              onClick={() => inbound.changePage(inbound.currentPage + 1)}
            >
              下一页
            </Button>
            <span className="page-total text-sm tabular-nums text-muted">{paginationTotalText}</span>
          </>
        }
      >
        {inbound.error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F5C2C7] bg-[#FFF7F7] px-4 py-2.5 text-sm text-[#AD3040]">
            <span>查询失败：{inbound.error}</span>
            <Button size="small" variant="outline" theme="danger" icon={<RotateCw size={14} />} onClick={handleRetry}>
              重试
            </Button>
          </div>
        )}
        <Table
          key={JSON.stringify([inbound.filters, inbound.currentPage])}
          data={inbound.records}
          columns={columns}
          size="small"
          loading={inbound.loading}
          empty={inbound.error ? '查询失败，请重试' : '未找到匹配的入库记录'}
          rowKey="_id"
          tableLayout="fixed"
          hover
          stripe
          rowClassName={({ row }: { row: InboundRecord }) => (row.hasIssue ? 'order-row-unreceived' : '')}
        />
      </DataTableCard>

      {/* 详情抽屉 */}
      <RecordDetail
        deleteConfirmVisible={deleteConfirmVisible}
        visible={detailVisible}
        record={currentRecord}
        type="inbound"
        onClose={() => setDetailVisible(false)}
        onEdit={canEditRecord ? handleEdit : undefined}
        onDelete={canDeleteRecord ? () => setDeleteConfirmVisible(true) : undefined}
      />

      {/* 编辑弹窗 */}
      <RecordEdit
        visible={editVisible}
        record={currentRecord}
        type="inbound"
        onClose={() => setEditVisible(false)}
        onSave={handleSave}
        onDirtyChange={setEditDirty}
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
        <p className="text-sm text-ink">确认删除以下入库记录？此操作不可撤销。</p>
        {currentRecord && <p className="mt-3 break-all rounded-lg bg-gray-50 p-3 text-sm tabular-nums text-ink">
          {currentRecord.customerName || '姓名未填写'} · {currentRecord.inboundDate} · {currentRecord.trackingNumber || currentRecord._id}
        </p>}
      </Dialog>

      <RecordExportDialog
        visible={exportVisible}
        recordLabel="入库记录"
        exporting={exporting}
        personFilterLabel="客户姓名"
        initialPersonName={inbound.filters.customerName || ''}
        initialStartDate={inbound.filters.startDate || ''}
        initialEndDate={inbound.filters.endDate || ''}
        extraFilterSummary={exportExtraSummary}
        onClose={() => setExportVisible(false)}
        onExport={handleExport}
      />
    </div>
  );
}
