import { PageHeader } from './ui/PageHeader';
import { useEffect, useState } from 'react';
import { Button, Dialog, Table } from 'tdesign-react';
import { InboundAssignmentDialog } from './InboundAssignmentDialog';
import { useCustomers } from '../hooks/useCustomers';
import type { CustomerSuggestion } from '../types';
import { usePermission } from '../hooks/usePermission';
import { callFunction } from '../lib/cloudbase';

type Filters = { customerName: string; startDate: string; endDate: string };
type Row = { key: string; model: string; inbound: number; outbound: number; difference: number };
type Summary = { version: string; issues: number; rows: Row[] };
type Sheet = Summary & { filters: Filters };
type View = 'all' | 'inbound' | 'outbound' | 'issues';
type Selection = { view: View; modelKey?: string; title: string };
type Detail = {
  id: string; direction: 'inbound' | 'outbound'; date: string; trackingNumber: string;
  orderNumbers?: string[]; customerName?: string; quantity?: number; reason?: string;
};
const inputClass = 'rounded-lg border border-gray-300 px-3 py-2 text-sm';

async function query<T>(filters: Filters, extra = {}): Promise<T> {
  const result = await callFunction<T & { success: boolean; errMsg?: string }>('queryRecords', {
    data: { action: 'customerReconciliation', ...filters, ...extra },
  });
  if (!result.success) throw new Error(result.errMsg || '核对表查询失败');
  return result;
}

function Details({ sheet, selection, close }: { sheet: Sheet; selection: Selection; close: () => void }) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ details: Detail[]; total: number } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setPage(null);
    setError('');
    query<{ details: Detail[]; total: number }>(sheet.filters, {
      version: sheet.version, view: selection.view, modelKey: selection.modelKey, offset,
    }).then(result => { if (current) setPage(result); })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : '单据明细查询失败'); });
    return () => { current = false; };
  }, [sheet, selection, offset]);

  return <Dialog visible header={sheet.filters.customerName + ' · ' + selection.title}
    width="min(960px, 95vw)" footer={false} onClose={close}>
    {error ? <p role="alert" className="text-red-600">{error}</p> : !page ? <p role="status">正在查询单据…</p> : <>
      <Table data={page.details.map(row => ({ ...row, rowKey: row.direction + row.id }))} rowKey="rowKey"
        size="small" maxHeight={420} empty="没有对应单据" columns={[
          { colKey: 'date', title: selection.view === 'inbound' ? '入库日期' : selection.view === 'outbound' ? '出库日期' : '业务日期', width: 110 },
          ...(['all', 'issues'].includes(selection.view) ? [{ colKey: 'direction', title: '方向', width: 65,
            cell: ({ row }: { row: Detail }) => row.direction === 'inbound' ? '入库' : '出库' }] : []),
          { colKey: 'owner', title: selection.view === 'inbound' ? '入库姓名' : selection.view === 'outbound' ? '关联订单号' : '入库姓名 / 关联订单号',
            cell: ({ row }) => row.customerName || row.orderNumbers?.join('、') || '—' },
          { colKey: 'trackingNumber', title: '快递单号', ellipsis: true },
          ...(selection.view === 'issues' ? [{ colKey: 'reason', title: '待核对原因' }] : [{ colKey: 'quantity', title: '台数', width: 65 }]),
        ]} />
      <div className="mt-3 flex items-center justify-end gap-3 text-sm">
        <span>共 {page.total} 条</span>
        {page.total > 50 && <>
          <Button size="small" disabled={!offset} onClick={() => setOffset(offset - 50)}>上一页</Button>
          <span>第 {offset / 50 + 1} 页</span>
          <Button size="small" disabled={offset + 50 >= page.total} onClick={() => setOffset(offset + 50)}>下一页</Button>
        </>}
      </div>
    </>}
  </Dialog>;
}

export function CustomerReconciliation() {
  const { can } = usePermission();
  const canAssign = can('inbound:update');
  const canSuggest = ['customers:read', 'customers:write', 'customers:merge', 'orders:create', 'orders:update'].some(can);
  const { suggestCustomers } = useCustomers();
  const [suggestions, setSuggestions] = useState<CustomerSuggestion[]>([]);
  const [suggestError, setSuggestError] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [filters, setFilters] = useState<Filters>({ customerName: '', startDate: '', endDate: '' });
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [model, setModel] = useState('');
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);

  const [mapping, setMapping] = useState(false);

  const keyword = filters.customerName.trim();
  useEffect(() => {
    setSuggestions([]);
    setSuggestError(false);
    if (!canSuggest || !keyword || !editingName) return;
    let active = true;
    const timer = window.setTimeout(() => {
      suggestCustomers(keyword, '').then(rows => {
        if (active) setSuggestions(rows);
      }).catch(() => { if (active) setSuggestError(true); });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [keyword, editingName, canSuggest, suggestCustomers]);

  function selectName(customerName: string) {
    setFilters(prev => ({ ...prev, customerName }));
    setEditingName(false);
  }

  async function generate(source = filters) {
    if (loading) return;
    setEditingName(false);
    const submitted = { ...source, customerName: source.customerName.trim() };
    setLoading(true);
    setError('');
    setSheet(null);
    setSelection(null);
    try {
      const summary = await query<Summary>(submitted);
      if (!Array.isArray(summary.rows) || !summary.version) throw new Error('核对服务未返回有效汇总，请检查云函数版本');
      setSheet({ ...summary, filters: submitted });
    } catch (e) {
      setError(e instanceof Error ? e.message : '生成核对表失败');
    } finally {
      setLoading(false);
    }
  }

  const sameQuery = sheet && sheet.filters.customerName === filters.customerName.trim() &&
    sheet.filters.startDate === filters.startDate && sheet.filters.endDate === filters.endDate;
  const rows = sheet?.rows.filter(r => (!differencesOnly || r.difference !== 0) && r.model.toLowerCase().includes(model.trim().toLowerCase())) || [];
  const inboundTotal = sheet?.rows.reduce((sum, row) => sum + row.inbound, 0) ?? 0;
  const countButton = (row: Row, view: 'inbound' | 'outbound') => {
    const direction = view === 'inbound' ? '入库' : '出库';
    return row[view] ? <button className="text-blue-600 hover:underline" aria-label={row.model + direction + '明细'}
      onClick={() => setSelection({ view, modelKey: row.key, title: row.model + ' · ' + direction + '明细' })}>{row[view]}</button> : 0;
  };

  return <section className="glass-card space-y-3 p-4 tabular-nums">
    <PageHeader title="客户出入库核对" summary="按下单人和日期核对各型号的出入库差额（台）" />
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void generate(); }}>
      <div className="relative max-w-full" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEditingName(false);
      }} onKeyDown={event => { if (event.key === 'Escape') setEditingName(false); }}>
        <label className="grid gap-1 text-sm">下单人姓名
          <input className={inputClass + ' min-w-0'} value={filters.customerName} required disabled={loading}
            placeholder={canSuggest ? '输入主名称或别名' : '输入完整姓名'} autoComplete="off"
            onFocus={() => setEditingName(true)}
            onChange={e => { setFilters({ ...filters, customerName: e.target.value }); setEditingName(true); }} />
        </label>
        {editingName && suggestions.length > 0 && <div role="group" aria-label="下单人推荐"
          className="absolute left-0 top-full z-20 mt-1 max-h-60 w-72 max-w-[80vw] overflow-auto rounded-lg border bg-white p-2 text-sm shadow-lg">
          {suggestions.map(customer => <div key={customer._id} className="border-b py-1 last:border-0">
            <button type="button" className="block w-full rounded px-2 py-1 text-left hover:bg-blue-50"
              onClick={() => selectName(customer.displayName)}>{customer.displayName} <small className="text-muted">主名称</small></button>
            {customer.aliases.map(alias => <button type="button" key={alias._id}
              className="block w-full rounded px-2 py-1 text-left hover:bg-blue-50" onClick={() => selectName(alias.name)}>
              {alias.name} <small className="text-muted">别名 {alias.salesChannel}</small>
            </button>)}
          </div>)}
        </div>}
      </div>
      <label className="grid gap-1 text-sm">开始日期
        <input className={inputClass} type="date" max={filters.endDate || undefined} value={filters.startDate} disabled={loading}
          onChange={e => setFilters({ ...filters, startDate: e.target.value })} />
      </label>
      <label className="grid gap-1 text-sm">结束日期
        <input className={inputClass} type="date" min={filters.startDate || undefined} value={filters.endDate} disabled={loading}
          onChange={e => setFilters({ ...filters, endDate: e.target.value })} />
      </label>
      <Button type="submit" theme="primary" loading={loading} disabled={!filters.customerName.trim()}>{sameQuery ? '重新生成' : '生成核对表'}</Button>
    </form>
    {suggestError && <p role="status" className="text-sm text-amber-700">客户推荐暂不可用，可手动输入完整姓名。</p>}
    <p className="text-sm text-muted">按下单人完整姓名匹配，同名记录会一起统计。主名称和别名请分别核对。{!sheet && '生成核对表后，可按快递单号查找代寄的入库单。'}</p>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {sheet && <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">{sheet.filters.customerName} · {sheet.filters.startDate || sheet.filters.endDate
          ? (sheet.filters.startDate || '最早') + ' 至 ' + (sheet.filters.endDate || '今') : '全部历史'}</h3>
        <div className="flex flex-wrap items-center gap-3">
          <input className={inputClass} aria-label="筛选型号" placeholder="筛选型号" value={model} onChange={e => setModel(e.target.value)} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={differencesOnly}
            onChange={e => setDifferencesOnly(e.target.checked)} />只看有差额</label>
        </div>
      </div>
      <p className="text-sm text-gray-600">本表合计 · 入库 {inboundTotal} 台 · 出库 {sheet.rows.reduce((s, r) => s + r.outbound, 0)} 台 · 差额 {sheet.rows.reduce((s, r) => s + r.difference, 0)} 台</p>
      <aside aria-label="入库核对提示" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4">
        <div className="flex-1 basis-72">
          <p className="font-medium text-gray-800">请核对是否还有以其他姓名登记的入库单</p>
          <p className="mt-1 text-sm text-gray-600">同名入库单自动计入。{canAssign
            ? '如果是他人代寄，或入库姓名带有备注，可按快递单号或原入库姓名查找，勾选并确认后计入本表。'
            : '如果是他人代寄，或入库姓名带有备注，可按快递单号或原入库姓名查找，再请有入库编辑权限的同事确认归属。'}</p>
        </div>
        <Button theme="primary" onClick={() => setMapping(true)}>{canAssign ? '查找并勾选入库单' : '查找入库单'}</Button>
      </aside>
      {mapping && <InboundAssignmentDialog name={sheet.filters.customerName} close={() => setMapping(false)}
        saved={() => { setMapping(false); void generate(sheet.filters); }} />}
      {sheet.issues > 0 && <button className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 hover:underline"
        onClick={() => setSelection({ view: 'issues', title: '待核对单据' })}>有 {sheet.issues} 张单据待核对，尚未计入汇总 · 查看单据</button>}
      <Table data={rows} rowKey="key" stripe hover empty={sheet.rows.length ? '没有符合筛选条件的型号' : '没有可计入的出入库记录'}
        columns={[
          { colKey: 'model', title: '手机型号' },
          { colKey: 'inbound', align: 'right', title: '入库（台）', cell: ({ row }) => countButton(row, 'inbound') },
          { colKey: 'outbound', align: 'right', title: '出库（台）', cell: ({ row }) => countButton(row, 'outbound') },
          { colKey: 'difference', align: 'right', title: '差额（出库 − 入库）', cell: ({ row }) =>
            <button className="hover:underline" aria-label={row.model + '出入库流水'}
              onClick={() => setSelection({ view: 'all', modelKey: row.key, title: row.model + ' · 出入库流水' })}>
              {row.difference > 0 ? '+' + row.difference + '（多出）' : row.difference < 0 ? row.difference + '（多入）' : '0（持平）'}
            </button> },
        ]} />
      {selection && <Details sheet={sheet} selection={selection} close={() => setSelection(null)} />}
    </>}
  </section>;
}
