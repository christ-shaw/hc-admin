import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Drawer, Input, MessagePlugin, Pagination, Switch, Table, Textarea } from 'tdesign-react';
import { Plus, RefreshCw, Search } from 'lucide-react';
import type { CustomerAliasRecord, CustomerDetail, CustomerRecipientProfileRecord } from '../types';
import { useCustomers, type CustomerListItem } from '../hooks/useCustomers';
import { CustomerArchive } from '../components/CustomerArchive';
import { useTabDirty } from '../contexts/TabWorkspaceContext';
import { FilterCard, DataTableCard } from '../components/ui/TableCards';
import { PageHeader } from '../components/ui/PageHeader';
import { StatusPill } from '../components/ui/StatusPill';
import { usePermission } from '../contexts/PermissionContext';

const EMPTY_CUSTOMER = { displayName: '', remark: '' };
const EMPTY_ALIAS = { name: '', salesChannel: '', remark: '' };
const EMPTY_RECIPIENT = { label: '', consignee: '', phone: '', address: '' };

export function Customers() {
  const customerStore = useCustomers();
  const [activeTab, setActiveTab] = useState<'customers' | 'archive'>('customers');
  const { can } = usePermission();
  const canWrite = can('customers:write');
  const [draft, setDraft] = useState('');
  const [archiveVisited, setArchiveVisited] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [page, setPage] = useState(1);
  const [customerVisible, setCustomerVisible] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Pick<CustomerListItem, '_id' | 'displayName' | 'remark'> | null>(null);
  const [customerForm, setCustomerForm] = useState(EMPTY_CUSTOMER);
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [aliasVisible, setAliasVisible] = useState(false);
  const [editingAlias, setEditingAlias] = useState<CustomerAliasRecord | null>(null);
  const [aliasForm, setAliasForm] = useState(EMPTY_ALIAS);
  const [recipientVisible, setRecipientVisible] = useState(false);
  const [editingRecipient, setEditingRecipient] = useState<CustomerRecipientProfileRecord | null>(null);
  const [recipientForm, setRecipientForm] = useState(EMPTY_RECIPIENT);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => customerStore.loadCustomers({ keyword, includeDisabled, page }), [customerStore.loadCustomers, keyword, includeDisabled, page]);
  useEffect(() => { load(); }, [load]);

  const listLoader = useRef(load);
  listLoader.current = load;
  const submitSearch = (value: string) => {
    const next = value.trim();
    if (page === 1 && next === keyword) void load();
    else { setKeyword(next); setPage(1); }
  };
  const session = useRef({ id: '', request: 0 });
  const [detailError, setDetailError] = useState('');
  const writing = useRef(false);
  const customerChanged = customerVisible && (customerForm.displayName !== (editingCustomer?.displayName || '')
    || customerForm.remark !== (editingCustomer?.remark || ''));
  const aliasChanged = aliasVisible && (Object.keys(EMPTY_ALIAS) as (keyof typeof EMPTY_ALIAS)[])
    .some(key => aliasForm[key] !== (editingAlias?.[key] || ''));
  const recipientChanged = recipientVisible && (Object.keys(EMPTY_RECIPIENT) as (keyof typeof EMPTY_RECIPIENT)[])
    .some(key => recipientForm[key] !== (editingRecipient?.[key] || ''));
  useTabDirty(customerChanged || aliasChanged || recipientChanged, '客户管理');
  const closeForm = (changed: boolean, close: (value: boolean) => void) => {
    if (!saving && (!changed || window.confirm('放弃本次客户资料修改？'))) close(false);
  };

  const closeDetail = () => {
    session.current = { id: '', request: session.current.request + 1 };
    setDetailVisible(false);
    setDetail(null);
    setDetailError('');
  };
  const openDetail = async (id: string) => {
    const current = { id, request: session.current.request + 1 };
    session.current = current;
    setDetail(null);
    setDetailError('');
    setDetailVisible(true);
    setDetailLoading(true);
    try {
      const data = await customerStore.getCustomer(id);
      if (data._id !== id) throw new Error('返回的客户信息不匹配');
      if (session.current === current) setDetail(data);
    } catch (error) {
      if (session.current === current) setDetailError(error instanceof Error ? error.message : '加载客户详情失败');
    } finally {
      if (session.current === current) setDetailLoading(false);
    }
  };

  const runMutation = async (action: string, data: Record<string, unknown>, successMessage: string, after?: () => void) => {
    if (!canWrite || writing.current) return;
    const original = session.current;
    writing.current = true;
    setSaving(true);
    try {
      await customerStore.mutate(action, data);
      MessagePlugin.success(successMessage);
      if (!original.id || session.current === original) after?.();
      await listLoader.current();
      if (original.id && session.current === original) await openDetail(original.id);
    } catch (error) {
      MessagePlugin.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };

  const openCreate = () => {
    setEditingCustomer(null);
    setCustomerForm(EMPTY_CUSTOMER);
    setCustomerVisible(true);
  };

  const openEdit = (row: NonNullable<typeof editingCustomer>) => {
    setEditingCustomer(row);
    setCustomerForm({ displayName: row.displayName, remark: row.remark || '' });
    setCustomerVisible(true);
  };

  const saveCustomer = () => {
    if (!customerForm.displayName.trim()) return void MessagePlugin.warning('请填写客户主名称');
    runMutation(editingCustomer ? 'update' : 'create', {
      customerId: editingCustomer?._id,
      displayName: customerForm.displayName.trim(),
      remark: customerForm.remark.trim(),
    }, editingCustomer ? '客户主档案已更新' : '客户主档案已创建', () => setCustomerVisible(false));
  };

  const openAlias = (alias?: CustomerAliasRecord) => {
    setEditingAlias(alias || null);
    setAliasForm(alias ? { name: alias.name, salesChannel: alias.salesChannel || '', remark: alias.remark || '' } : EMPTY_ALIAS);
    setAliasVisible(true);
  };

  const saveAlias = () => {
    if (!detail || !aliasForm.name.trim()) return void MessagePlugin.warning('请填写客户别名');
    runMutation(editingAlias ? 'updateAlias' : 'createAlias', {
      customerId: detail._id,
      aliasId: editingAlias?._id,
      ...aliasForm,
    }, editingAlias ? '客户别名已更新' : '客户别名已添加', () => setAliasVisible(false));
  };

  const openRecipient = (recipient?: CustomerRecipientProfileRecord) => {
    setEditingRecipient(recipient || null);
    setRecipientForm(recipient ? {
      label: recipient.label,
      consignee: recipient.consignee,
      phone: recipient.phone,
      address: recipient.address,
    } : EMPTY_RECIPIENT);
    setRecipientVisible(true);
  };

  const saveRecipient = () => {
    if (!detail || !recipientForm.consignee.trim() || !recipientForm.phone.trim() || !recipientForm.address.trim()) {
      return void MessagePlugin.warning('请完整填写收货人、电话和地址');
    }
    runMutation(editingRecipient ? 'updateRecipient' : 'createRecipient', {
      customerId: detail._id,
      recipientId: editingRecipient?._id,
      ...recipientForm,
    }, editingRecipient ? '收货档案已更新' : '收货档案已添加', () => setRecipientVisible(false));
  };

  const columns = [
    { colKey: 'displayName', title: '客户主名称', width: 200, ellipsis: true },
    { colKey: 'aliasCount', title: '有效别名', width: 90 },
    { colKey: 'recipientCount', title: '收货档案', width: 90 },
    {
      colKey: 'status', title: '状态', width: 90,
      cell: ({ row }: { row: CustomerListItem }) => <StatusPill theme={row.status === 'active' ? 'success' : 'default'} label={row.status === 'active' ? '启用' : '停用'} />,
    },
    { colKey: 'remark', title: '备注', ellipsis: true },
    { colKey: 'updatedAt', title: '最近更新', width: 180, cell: ({ row }: { row: CustomerListItem }) => row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN') : '-' },
    {
      colKey: 'op', title: '操作', width: canWrite ? 220 : 80, fixed: 'right' as const,
      cell: ({ row }: { row: CustomerListItem }) => (
        <div className="flex gap-1">
          <Button size="small" variant="text" theme="primary" onClick={() => openDetail(row._id)}>详情</Button>
          {canWrite && <Button size="small" variant="text" onClick={() => openEdit(row)}>编辑</Button>}
          {canWrite && <Button size="small" variant="text" theme={row.status === 'active' ? 'danger' : 'primary'} onClick={() => (row.status !== 'active' || window.confirm(`确认停用客户「${row.displayName}」吗？`)) && runMutation(row.status === 'active' ? 'disable' : 'enable', { customerId: row._id }, row.status === 'active' ? '客户已停用' : '客户已启用')}>{row.status === 'active' ? '停用' : '启用'}</Button>}
        </div>
      ),
    },
  ];

  return (
    <div className="ui-redesign min-w-0 space-y-4">
      <PageHeader title="客户管理" summary={activeTab === 'archive' ? '统一维护租赁 1 / 租赁 2 客户、别名和多个收货档案' :
        customerStore.loading ? '正在查询客户档案…' : customerStore.loadError ? '客户查询失败' : `共 ${customerStore.total} 个客户主档案，统一维护租赁 1 / 租赁 2 客户、别名和收货档案`}>
        {canWrite && activeTab === 'customers' && <Button theme="primary" icon={<Plus size={16} />} onClick={openCreate}>新增客户</Button>}
      </PageHeader>
      <div className="flex gap-1.5" role="tablist" aria-label="客户管理视图">
        {(['customers', 'archive'] as const).map(tab => <button key={tab} role="tab" aria-selected={activeTab === tab}
          className={`h-9 rounded-lg px-3 text-sm ${activeTab === tab ? 'bg-[#EBF2FF] font-medium text-primary' : 'text-muted hover:bg-white'}`}
          onClick={() => { setActiveTab(tab); if (tab === 'archive') setArchiveVisited(true); }}>
          {tab === 'customers' ? '客户列表' : '待归档'}
        </button>)}
      </div>
      {archiveVisited && <div hidden={activeTab !== 'archive'} id="archive-panel"><CustomerArchive onChanged={load} /></div>}
      <div hidden={activeTab !== 'customers'} className="min-w-0 space-y-4">
        <FilterCard onSearch={() => submitSearch(draft)}>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-[240px] max-w-lg flex-1"><Input clearable value={draft} placeholder="搜索主名称、别名、收货人、电话或地址"
              prefixIcon={<Search size={16} />} onChange={value => setDraft(String(value))} /></div>
            <Button theme="primary" icon={<Search size={16} />} onClick={() => submitSearch(draft)}>查询</Button>
            <Button variant="outline" icon={<RefreshCw size={16} />} onClick={() => { setDraft(''); submitSearch(''); }}>重置</Button>
            <label className="ml-auto flex items-center gap-2 text-sm text-muted">显示停用 <Switch value={includeDisabled} onChange={value => { setIncludeDisabled(!!value); setPage(1); }} /></label>
          </div>
        </FilterCard>
        {customerStore.loadError ? <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{customerStore.loadError}
          <Button variant="text" onClick={() => void load()}>重试</Button></div> :
          <DataTableCard pagination={<Pagination current={page} pageSize={20} total={customerStore.total} showPageSize={false} onCurrentChange={setPage} />}>
            <Table size="small" data={customerStore.customers} columns={columns} loading={customerStore.loading} rowKey="_id" tableLayout="fixed" hover stripe />
          </DataTableCard>}
      </div>

      <Dialog className="order-form-dialog" header={editingCustomer ? '编辑客户主档案' : '新增客户主档案'} visible={customerVisible} width="560px" onClose={() => closeForm(customerChanged, setCustomerVisible)} footer={<div className="flex justify-end gap-2"><Button onClick={() => closeForm(customerChanged, setCustomerVisible)}>取消</Button><Button theme="primary" loading={saving} onClick={saveCustomer}>保存</Button></div>}>
        <div className="space-y-4">
          <div><label className="mb-1 block text-xs font-medium text-muted">客户主名称 <span className="text-red-500">*</span></label><Input value={customerForm.displayName} onChange={value => setCustomerForm(prev => ({ ...prev, displayName: value as string }))} /></div>
          <div><label className="mb-1 block text-xs font-medium text-muted">备注</label><Textarea value={customerForm.remark} onChange={value => setCustomerForm(prev => ({ ...prev, remark: value as string }))} autosize={{ minRows: 3, maxRows: 6 }} /></div>
        </div>
      </Dialog>

      <Drawer header={detail ? `客户详情 · ${detail.displayName}` : '客户详情'} visible={detailVisible} size="min(900px, 96vw)" closeOnEscKeydown={!customerVisible && !aliasVisible && !recipientVisible} onClose={closeDetail} footer={<div className="flex justify-end gap-2">
        <Button variant="outline" onClick={closeDetail}>关闭</Button>
        {canWrite && detail && !detailLoading && !detailError && <Button theme="primary" onClick={() => openEdit(detail)}>编辑客户</Button>}
      </div>}>
        {detailError ? <div role="alert" className="text-red-800">{detailError}
          <Button variant="outline" onClick={() => void openDetail(session.current.id)}>重试读取</Button></div> : detailLoading || !detail ? <div className="py-16 text-center text-muted">正在加载...</div> : (
          <div className="space-y-4 tabular-nums">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg bg-blue-50 p-4 text-sm break-all"><div><span className="text-muted">主名称：</span>{detail.displayName}</div><div><span className="text-muted">关联订单：</span>{detail.linkedOrderCount}</div><div><span className="text-muted">状态：</span><StatusPill theme={detail.status === 'active' ? 'success' : 'default'} label={detail.status === 'active' ? '启用' : '停用'} /></div><div className="sm:col-span-3"><span className="text-muted">客户 ID：</span>{detail._id}</div><div className="sm:col-span-3"><span className="text-muted">备注：</span>{detail.remark || '-'}</div></div>

            <section className="glass-card order-table min-w-0 overflow-hidden p-3">
              <div className="mb-2 flex items-center justify-between"><h3 className="font-medium text-gray-700">客户别名</h3>{canWrite && <Button size="small" variant="outline" icon={<Plus size={14} />} onClick={() => openAlias()}>添加别名</Button>}</div>
              <Table rowKey="_id" tableLayout="fixed" size="small" data={detail.aliases} columns={[
                { colKey: 'name', title: '别名' }, { colKey: 'salesChannel', title: '渠道', width: 140, cell: ({ row }: { row: CustomerAliasRecord }) => row.salesChannel || '不限' }, { colKey: 'remark', title: '说明', ellipsis: true }, { colKey: 'enabled', title: '状态', width: 92, cell: ({ row }: { row: CustomerAliasRecord }) => <StatusPill theme={row.enabled !== false ? 'success' : 'default'} label={row.enabled !== false ? '启用' : '停用'} /> },
                ...(canWrite ? [{ colKey: 'op', title: '操作', width: 130, cell: ({ row }: { row: CustomerAliasRecord }) => <div className="flex gap-1"><Button variant="text" size="small" onClick={() => openAlias(row)}>编辑</Button>{row.enabled !== false && <Button variant="text" theme="danger" size="small" onClick={() => window.confirm(`确认停用别名「${row.name}」吗？`) && runMutation('disableAlias', { aliasId: row._id }, '别名已停用')}>停用</Button>}</div> }] : []),
              ]} />
            </section>

            <section className="glass-card order-table min-w-0 overflow-hidden p-3">
              <div className="mb-2 flex items-center justify-between"><h3 className="font-medium text-gray-700">收货档案</h3>{canWrite && <Button size="small" variant="outline" icon={<Plus size={14} />} onClick={() => openRecipient()}>添加收货档案</Button>}</div>
              <Table rowKey="_id" tableLayout="fixed" size="small" data={detail.recipients} columns={[
                { colKey: 'label', title: '标签', width: 120 }, { colKey: 'consignee', title: '收货人', width: 100 }, { colKey: 'phone', title: '电话', width: 140 }, { colKey: 'address', title: '地址', width: 210, ellipsis: true }, { colKey: 'enabled', title: '状态', width: 92, cell: ({ row }: { row: CustomerRecipientProfileRecord }) => <StatusPill theme={row.enabled !== false ? 'success' : 'default'} label={row.enabled !== false ? '启用' : '停用'} /> },
                ...(canWrite ? [{ colKey: 'op', title: '操作', width: 130, cell: ({ row }: { row: CustomerRecipientProfileRecord }) => <div className="flex gap-1"><Button variant="text" size="small" onClick={() => openRecipient(row)}>编辑</Button>{row.enabled !== false && <Button variant="text" theme="danger" size="small" onClick={() => window.confirm(`确认停用「${row.consignee}」的收货档案吗？`) && runMutation('disableRecipient', { recipientId: row._id }, '收货档案已停用')}>停用</Button>}</div> }] : []),
              ]} />
            </section>

            <section className="glass-card order-table min-w-0 overflow-hidden p-3"><h3 className="mb-2 font-medium text-gray-700">最近关联订单</h3><Table rowKey="_id" tableLayout="fixed" size="small" data={detail.recentOrders} columns={[{ colKey: 'serialNumber', title: '序号', width: 90 }, { colKey: 'date', title: '日期', width: 110 }, { colKey: 'customerName', title: '下单名称', width: 160 }, { colKey: 'consignee', title: '收货人', width: 120 }, { colKey: 'onlineOrderNumber', title: '网店订单号' }]} /></section>
          </div>
        )}
      </Drawer>

      <Dialog className="order-form-dialog" header={editingAlias ? '编辑客户别名' : '添加客户别名'} visible={aliasVisible} width="520px" onClose={() => closeForm(aliasChanged, setAliasVisible)} footer={<div className="flex justify-end gap-2"><Button onClick={() => closeForm(aliasChanged, setAliasVisible)}>取消</Button><Button theme="primary" loading={saving} onClick={saveAlias}>保存</Button></div>}>
        <div className="space-y-3"><div><label className="mb-1 block text-xs font-medium text-muted">别名 <span className="text-red-500">*</span></label><Input value={aliasForm.name} onChange={value => setAliasForm(prev => ({ ...prev, name: value as string }))} /></div><div><label className="mb-1 block text-xs font-medium text-muted">适用销售渠道</label><Input placeholder="留空表示不限渠道" value={aliasForm.salesChannel} onChange={value => setAliasForm(prev => ({ ...prev, salesChannel: value as string }))} /></div><div><label className="mb-1 block text-xs font-medium text-muted">说明</label><Textarea value={aliasForm.remark} onChange={value => setAliasForm(prev => ({ ...prev, remark: value as string }))} /></div></div>
      </Dialog>

      <Dialog className="order-form-dialog" header={editingRecipient ? '编辑收货档案' : '添加收货档案'} visible={recipientVisible} width="600px" onClose={() => closeForm(recipientChanged, setRecipientVisible)} footer={<div className="flex justify-end gap-2"><Button onClick={() => closeForm(recipientChanged, setRecipientVisible)}>取消</Button><Button theme="primary" loading={saving} onClick={saveRecipient}>保存</Button></div>}>
        <div className="grid grid-cols-2 gap-3"><div><label className="mb-1 block text-xs font-medium text-muted">标签</label><Input placeholder="例如：本人 / 公司 / 家人" value={recipientForm.label} onChange={value => setRecipientForm(prev => ({ ...prev, label: value as string }))} /></div><div><label className="mb-1 block text-xs font-medium text-muted">收货人 <span className="text-red-500">*</span></label><Input value={recipientForm.consignee} onChange={value => setRecipientForm(prev => ({ ...prev, consignee: value as string }))} /></div><div><label className="mb-1 block text-xs font-medium text-muted">电话 <span className="text-red-500">*</span></label><Input value={recipientForm.phone} onChange={value => setRecipientForm(prev => ({ ...prev, phone: value as string }))} /></div><div className="col-span-2"><label className="mb-1 block text-xs font-medium text-muted">地址 <span className="text-red-500">*</span></label><Input value={recipientForm.address} onChange={value => setRecipientForm(prev => ({ ...prev, address: value as string }))} /></div></div>
      </Dialog>
    </div>
  );
}
