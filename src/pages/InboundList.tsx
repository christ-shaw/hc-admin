import { useEffect, useState } from 'react';
import { Table, Button, Input, Select, MessagePlugin, Dialog } from 'tdesign-react';
import { Search, RotateCcw, FileDown } from 'lucide-react';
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
import { RecordExportDialog } from '../components/RecordExportDialog';
import { useTabDirty } from '../contexts/TabWorkspaceContext';

export function InboundList() {
  const inbound = useInbound();
  const logs = useLogs();
  const { notifyRecordChange } = useStorage();
  const dictionaries = useDictionaries();
  const channelTypeOptions = dictionaries.getOptions(DICT_CODES.channelType, { label: '全部', value: '' });

  const [detailVisible, setDetailVisible] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<InboundRecord | null>(null);
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);

  const [filters, setFilters] = useState<InboundFilters>({});
  const [channelTypeFilter, setChannelTypeFilter] = useState('');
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
    inbound.fetchRecords(null, searchFilters);
  };

  const handleReset = () => {
    setFilters({});
    setChannelTypeFilter('');
    inbound.fetchRecords(null, {});
  };

  const handleExport = async (startDate: string, endDate: string, personName: string) => {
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
    const success = await inbound.updateRecord(recordId, updateData as Partial<InboundRecord>);
    if (success) {
      const operator = await getCurrentOperatorName();
      const logResult = await logs.saveOperationLog('update', 'inbound', recordId, updateData.customerName as string, operator);
      await notifyRecordChange('update', 'inbound', { ...currentRecord, ...updateData } as Record<string, unknown>, logResult?._id);
      inbound.fetchRecords(null, inbound.filters);
    }
    return success;
  };

  const handleDelete = async () => {
    if (!currentRecord) return;
    try {
      const success = await inbound.deleteRecord(currentRecord._id);
      if (success) {
        const operator = await getCurrentOperatorName();
        await logs.saveOperationLog('delete', 'inbound', currentRecord._id, currentRecord.customerName, operator);
        await notifyRecordChange('delete', 'inbound', currentRecord as unknown as Record<string, unknown>);
        MessagePlugin.success('删除成功');
        setDeleteConfirmVisible(false);
        setDetailVisible(false);
        inbound.fetchRecords(null, inbound.filters);
      } else {
        MessagePlugin.error('删除失败');
      }
    } catch (err) {
      MessagePlugin.error('删除失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const columns = [
    { colKey: 'inboundDate', title: '入库时间', width: 180, cell: ({ row }: { row: InboundRecord }) => formatDate(row.inboundDate, 'record') },
    { colKey: 'customerName', title: '客户名称', width: 120, ellipsis: true },
    { colKey: 'type', title: '渠道类型', width: 90, cell: ({ row }: { row: InboundRecord }) => dictionaries.getLabel(DICT_CODES.channelType, row.type) || '-' },
    { colKey: 'shopName', title: '渠道名称', width: 100, ellipsis: true },
    { colKey: 'trackingNumber', title: '快递单号', width: 120, ellipsis: true },
    { colKey: 'phoneModels', title: '手机型号', width: 180, cell: ({ row }: { row: InboundRecord }) =>
      row.phoneModels?.map(m => `${m.model} x${m.quantity}`).join(', ') || '-'
    },
    { colKey: 'totalQuantity', title: '数量', width: 60, cell: ({ row }: { row: InboundRecord }) => getTotalQuantity(row) },
    { colKey: 'hasIssue', title: '异常', width: 60, cell: ({ row }: { row: InboundRecord }) =>
      row.hasIssue ? <span className="text-danger">是</span> : <span className="text-gray-400">否</span>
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
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-800">入库记录</h1>
          <p className="text-gray-500 mt-1">管理所有入库记录</p>
        </div>
        <Button variant="outline" icon={<FileDown size={16} />} onClick={() => setExportVisible(true)}>导出 Excel</Button>
      </div>

      {/* 筛选栏 */}
      <div className="glass-card p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 items-end [&>*]:min-w-0">
          <Input placeholder="客户名称（支持部分名称）" clearable value={filters.customerName || ''} onChange={(val) => setFilters(prev => ({ ...prev, customerName: val as string }))} onEnter={handleSearch} />
          <Select
            placeholder="渠道类型"
            value={channelTypeFilter}
            onChange={(val) => setChannelTypeFilter(val as string)}
            options={channelTypeOptions}
          />
          <Input placeholder="渠道名称" value={filters.shopName || ''} onChange={(val) => setFilters(prev => ({ ...prev, shopName: val as string }))} />
          <Input placeholder="快递单号" value={filters.trackingNumber || ''} onChange={(val) => setFilters(prev => ({ ...prev, trackingNumber: val as string }))} />
          <Input placeholder="手机型号" value={filters.model || ''} onChange={(val) => setFilters(prev => ({ ...prev, model: val as string }))} />
          <Select
            placeholder="异常状态"
            value={filters.hasIssue === undefined ? '' : String(filters.hasIssue)}
            onChange={(val) => setFilters(prev => ({ ...prev, hasIssue: val === '' ? undefined : val === 'true' }))}
            options={[{ label: '全部', value: '' }, { label: '有异常', value: 'true' }, { label: '正常', value: 'false' }]}
          />
          <input type="date" className="w-full min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" placeholder="开始日期" value={filters.startDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))} />
          <input type="date" className="w-full min-w-0 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" placeholder="结束日期" value={filters.endDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))} />
        </div>
        <div className="flex gap-2 mt-3">
          <Button theme="primary" icon={<Search size={16} />} loading={inbound.loading} onClick={handleSearch}>查询</Button>
          <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
        </div>
      </div>

      {/* 表格 */}
      <div className="glass-card min-w-0 overflow-hidden">
        {inbound.error && <div role="alert" className="p-4 text-sm text-danger">查询失败：{inbound.error}。请重新查询。</div>}
        <div className="max-w-full overflow-x-auto">
          <Table
            key={JSON.stringify([inbound.filters, inbound.currentPage])}
            data={inbound.records}
            columns={columns}
            loading={inbound.loading}
            empty={inbound.error ? '查询失败，请重试' : '未找到匹配的入库记录'}
            rowKey="_id"
            tableLayout="fixed"
            hover
            stripe
          />
        </div>
        {/* 分页 */}
        <div className="flex justify-center items-center gap-2 py-4 border-t border-gray-100">
          <Button size="small" variant="outline" disabled={inbound.loading || inbound.currentPage <= 1}
            onClick={() => inbound.changePage(inbound.currentPage - 1)}>
            上一页
          </Button>
          <span className="text-sm text-gray-500">第 {inbound.currentPage} 页</span>
          <Button size="small" variant="outline" disabled={inbound.loading || !inbound.hasMore}
            onClick={() => inbound.changePage(inbound.currentPage + 1)}>
            下一页
          </Button>
          <span className="text-sm text-gray-400">共 {inbound.totalRecords} 条</span>
        </div>
      </div>

      {/* 详情弹窗 */}
      <RecordDetail
        visible={detailVisible}
        record={currentRecord}
        type="inbound"
        onClose={() => setDetailVisible(false)}
        onEdit={handleEdit}
        onDelete={() => setDeleteConfirmVisible(true)}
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
        header="确认删除"
        visible={deleteConfirmVisible}
        onClose={() => setDeleteConfirmVisible(false)}
        onConfirm={handleDelete}
      >
        <p>确定要删除这条入库记录吗？此操作不可撤销。</p>
      </Dialog>

      <RecordExportDialog
        visible={exportVisible}
        recordLabel="入库记录"
        exporting={exporting}
        personFilterLabel="客户姓名"
        initialPersonName={inbound.filters.customerName || ''}
        onClose={() => setExportVisible(false)}
        onExport={handleExport}
      />
    </div>
  );
}
