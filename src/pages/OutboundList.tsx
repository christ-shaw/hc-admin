import { useEffect, useState } from 'react';
import { Table, Button, Input, MessagePlugin, Dialog, Tag, Select } from 'tdesign-react';
import { Search, RotateCcw, FileDown } from 'lucide-react';
import { OutboundRecord, OutboundFilters } from '../types';
import { OUTBOUND_STATUS_MAP } from '../data/dict';
import { useOutbound } from '../hooks/useOutbound';
import { useLogs } from '../hooks/useLogs';
import { useStorage } from '../hooks/useStorage';
import { formatDate, getOutboundRecipientName, getTotalQuantity } from '../utils/format';
import { getCurrentOperatorName } from '../lib/cloudbase';
import { RecordDetail } from '../components/RecordDetail';
import { RecordEdit } from '../components/RecordEdit';
import { exportOutboundRecordsExcel } from '../utils/recordExcel';
import { RecordExportDialog } from '../components/RecordExportDialog';
import { useTabDirty, useTabWorkspace } from '../contexts/TabWorkspaceContext';

export function OutboundList() {
  const { openTab } = useTabWorkspace();
  const outbound = useOutbound();
  const logs = useLogs();
  const { notifyRecordChange } = useStorage();

  const [detailVisible, setDetailVisible] = useState(false);
  const [editVisible, setEditVisible] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<OutboundRecord | null>(null);
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [filters, setFilters] = useState<OutboundFilters>({});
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

  const handleExport = async (startDate: string, endDate: string, personName: string) => {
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
      setExporting(false);
    }
  };

  const handleDetail = (record: OutboundRecord) => {
    setCurrentRecord(record);
    setDetailVisible(true);
  };

  const handleEdit = () => {
    setDetailVisible(false);
    setEditVisible(true);
  };

  const handleSave = async (recordId: string, updateData: Record<string, unknown>) => {
    const success = await outbound.updateRecord(recordId, updateData as Partial<OutboundRecord>);
    if (success) {
      const operator = await getCurrentOperatorName();
      const logResult = await logs.saveOperationLog('update', 'outbound', recordId, updateData.customerName as string, operator);
      await notifyRecordChange('update', 'outbound', { ...currentRecord, ...updateData } as Record<string, unknown>, logResult?._id);
      outbound.fetchRecords(null, outbound.filters);
    }
    return success;
  };

  const handleDelete = async () => {
    if (!currentRecord) return;
    try {
      const success = await outbound.deleteRecord(currentRecord._id);
      if (success) {
        const operator = await getCurrentOperatorName();
        await logs.saveOperationLog('delete', 'outbound', currentRecord._id, currentRecord.customerName, operator);
        await notifyRecordChange('delete', 'outbound', currentRecord as unknown as Record<string, unknown>);
        MessagePlugin.success('删除成功');
        setDeleteConfirmVisible(false);
        setDetailVisible(false);
        outbound.fetchRecords(null, outbound.filters);
      } else {
        MessagePlugin.error('删除失败');
      }
    } catch (err) {
      MessagePlugin.error('删除失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const columns = [
    { colKey: 'outboundDate', title: '出库时间', width: 180, cell: ({ row }: { row: OutboundRecord }) => formatDate(row.outboundDate, 'record') },
    { colKey: 'outboundStatus', title: '状态', width: 80, cell: ({ row }: { row: OutboundRecord }) => {
      const st = row.outboundStatus || 'completed';
      return <Tag theme={st === 'cancelled' ? 'default' : st === 'pending' ? 'warning' : 'success'} variant="light">{OUTBOUND_STATUS_MAP[st]}</Tag>;
    } },
    { colKey: 'customerName', title: '收件人', width: 140, ellipsis: true, cell: ({ row }: { row: OutboundRecord }) => getOutboundRecipientName(row) },
    { colKey: 'trackingNumber', title: '快递单号', width: 140, cell: ({ row }: { row: OutboundRecord }) => row.trackingNumber || '-' },
    { colKey: 'phoneModels', title: '手机型号', width: 200, cell: ({ row }: { row: OutboundRecord }) =>
      row.phoneModels?.map(m => `${m.model} x${m.quantity}`).join(', ') || '-'
    },
    { colKey: 'totalQuantity', title: '数量', width: 70, cell: ({ row }: { row: OutboundRecord }) => getTotalQuantity(row) },
    { colKey: 'hasIssue', title: '异常', width: 60, cell: ({ row }: { row: OutboundRecord }) =>
      row.hasIssue ? <span className="text-danger">是</span> : <span className="text-gray-400">否</span>
    },
    {
      colKey: 'op', title: '操作', width: 80, fixed: 'right' as const,
      cell: ({ row }: { row: OutboundRecord }) => (
        <Button variant="text" theme="primary" size="small" onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDetail(row); }}>
          详情
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-800">出库记录</h1>
          <p className="text-gray-500 mt-1">管理所有出库记录</p>
        </div>
        <Button variant="outline" icon={<FileDown size={16} />} onClick={() => setExportVisible(true)}>导出 Excel</Button>
      </div>

      {/* 筛选栏 */}
      <div className="glass-card p-4">
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 items-end">
          <Input placeholder="收件人（支持部分名称）" clearable value={filters.customerName || ''}
            onChange={(val) => setFilters(prev => ({ ...prev, customerName: val as string }))} onEnter={handleSearch} />
          <Input placeholder="快递单号" value={filters.trackingNumber || ''} onChange={(val) => setFilters(prev => ({ ...prev, trackingNumber: val as string }))} />
          <Input placeholder="手机型号" value={filters.model || ''} onChange={(val) => setFilters(prev => ({ ...prev, model: val as string }))} />
          <Select placeholder="出库状态" clearable value={filters.outboundStatus || ''}
            onChange={(val) => setFilters(prev => ({ ...prev, outboundStatus: (val as string) || '' }))}
            options={[
              { label: '全部', value: '' },
              { label: OUTBOUND_STATUS_MAP.pending, value: 'pending' },
              { label: OUTBOUND_STATUS_MAP.completed, value: 'completed' },
              { label: OUTBOUND_STATUS_MAP.cancelled, value: 'cancelled' },
            ]} />
          <input type="date" className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" placeholder="开始日期" value={filters.startDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))} />
          <input type="date" className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary" placeholder="结束日期" value={filters.endDate || ''} onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))} />
          <div className="flex gap-2">
            <Button theme="primary" icon={<Search size={16} />} loading={outbound.loading} onClick={handleSearch}>查询</Button>
            <Button variant="outline" icon={<RotateCcw size={16} />} onClick={handleReset}>重置</Button>
          </div>
        </div>
      </div>

      {/* 表格 */}
      <div className="glass-card">
        {outbound.error && <div role="alert" className="p-4 text-sm text-danger">查询失败：{outbound.error}。请重新查询。</div>}
        <Table
          key={JSON.stringify([outbound.filters, outbound.currentPage])}
          data={outbound.records}
          columns={columns}
          loading={outbound.loading}
          empty={outbound.error ? '查询失败，请重试' : '未找到匹配的出库记录'}
          rowKey="_id"
          tableLayout="fixed"
          hover
          stripe

        />
        <div className="flex justify-center items-center gap-2 py-4 border-t border-gray-100">
          <Button size="small" variant="outline" disabled={outbound.loading || outbound.currentPage <= 1}
            onClick={() => outbound.changePage(outbound.currentPage - 1)}>
            上一页
          </Button>
          <span className="text-sm text-gray-500">第 {outbound.currentPage} 页</span>
          <Button size="small" variant="outline" disabled={outbound.loading || !outbound.hasMore}
            onClick={() => outbound.changePage(outbound.currentPage + 1)}>
            下一页
          </Button>
          <span className="text-sm text-gray-400">共 {outbound.totalRecords} 条</span>
        </div>
      </div>

      {/* 详情弹窗 */}
      <RecordDetail
        visible={detailVisible}
        record={currentRecord}
        type="outbound"
        onClose={() => setDetailVisible(false)}
        onEdit={currentRecord?.outboundStatus === 'cancelled' ? undefined : handleEdit}
        onDelete={currentRecord?.outboundStatus === 'completed' || currentRecord?.trackingNumber || currentRecord?.source === 'order' || currentRecord?.orderIds?.length || currentRecord?.sfExpressOrderRecordId || currentRecord?.outboundStatus === 'cancelled'
          ? undefined : () => setDeleteConfirmVisible(true)}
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
            setCurrentRecord(prev => prev ? {
              ...prev,
              phoneModels: result.phoneModels || prev.phoneModels,
              remark: result.remark ?? prev.remark,
            } : prev);
            void outbound.fetchRecords(null, outbound.filters);
          }
          return result;
        }}
        onEditLinkedOrders={() => {
          if (!currentRecord?._id || !currentRecord.orderIds?.length) return;
          const linkedOrderIds = currentRecord.orderIds.filter(Boolean);
          const focusOrderId = linkedOrderIds.length === 1 ? linkedOrderIds[0] : '';
          setEditVisible(false);
          openTab('/orders', {
            state: {
              filter: focusOrderId
                ? { orderId: focusOrderId }
                : { outboundRecordId: currentRecord._id },
              focusOrderId,
            },
          });
        }}
      />

      {/* 删除确认 */}
      <Dialog
        header="确认删除"
        visible={deleteConfirmVisible}
        onClose={() => setDeleteConfirmVisible(false)}
        onConfirm={handleDelete}
      >
        <p>确定要删除这条出库记录吗？此操作不可撤销。</p>
      </Dialog>

      <RecordExportDialog
        visible={exportVisible}
        recordLabel="出库记录"
        exporting={exporting}
        personFilterLabel="收件人"
        initialPersonName={outbound.filters.customerName || ''}
        onClose={() => setExportVisible(false)}
        onExport={handleExport}
      />
    </div>
  );
}
