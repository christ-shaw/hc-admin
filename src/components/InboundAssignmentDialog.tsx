import { useEffect, useState } from 'react';
import { Button, Dialog, Table } from 'tdesign-react';
import { callFunction } from '../lib/cloudbase';
import { usePermission } from '../hooks/usePermission';

type Inbound = {
  id: string; date: string; originalName: string; trackingNumber: string; owner: string;
  models: { model: string; quantity: number }[]; operator: string; time: string; version: string;
};
type Page = { records: Inbound[]; next: string };
async function request<T>(customerName: string, mappingAction: string, data: Record<string, unknown>) {
  const result = await callFunction<T & { success: boolean; errMsg?: string }>('queryRecords', {
    data: { action: 'customerReconciliation', mappingAction, customerName, ...data },
  });
  if (!result.success) throw new Error(result.errMsg || '入库归属查询失败');
  return result;
}

export function InboundAssignmentDialog({ name, close, saved }: { name: string; close: () => void; saved: () => void }) {
  const { can } = usePermission();
  const writable = can('inbound:update');
  const [assigned, setAssigned] = useState(false);
  const [input, setInput] = useState(name);
  const [search, setSearch] = useState(name);
  const [cursors, setCursors] = useState(['']);
  const cursor = cursors[cursors.length - 1];
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState<Inbound[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setPage(null);
    setSelected([]);
    setError('');
    request<Page>(name, assigned ? 'assigned' : 'search', { keyword: search, cursor })
      .then(result => { if (current) setPage(result); })
      .catch(e => { if (current) setError(e.message || '读取入库单失败'); });
    return () => { current = false; };
  }, [name, assigned, search, cursor, revision]);

  async function submit() {
    setSaving(true);
    setError('');
    try {
      await request(name, assigned ? 'revoke' : 'assign', { items: selected.map(({ id, version }) => ({ id, version })) });
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重新查询');
      setSaving(false);
    }
  }

  const totals = new Map<string, number>();
  for (const record of selected) for (const item of record.models) totals.set(item.model, (totals.get(item.model) || 0) + item.quantity);
  const quantity = [...totals.values()].reduce((sum, value) => sum + value, 0);
  return <Dialog visible header={name + ' · 入库单归属'} width="min(1080px, 96vw)" footer={false}
    onClose={() => { if (!saving) close(); }}>
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[false, true].map(value => <Button key={String(value)} disabled={saving} variant={assigned === value ? 'base' : 'outline'}
          theme={assigned === value ? 'primary' : 'default'} onClick={() => { setAssigned(value); setCursors(['']); setRevision(n => n + 1); }}>
          {value ? '已映射单据' : '查找入库单'}</Button>)}
      </div>
      {!assigned && <form className="flex gap-2" onSubmit={e => {
        e.preventDefault(); setSearch(input.trim()); setCursors(['']); setRevision(n => n + 1);
      }}>
        <input aria-label="原入库姓名或快递单号" className="min-w-0 flex-1 rounded-lg border px-3 py-2" placeholder="原入库姓名或快递单号"
          value={input} onChange={e => setInput(e.target.value)} disabled={saving} />
        <Button type="submit" disabled={saving || !input.trim()}>查询</Button>
      </form>}
      <p className="text-sm text-gray-500">这里显示全部日期的入库单。每张单只能归属一个客户，撤销后恢复按原单姓名核对。</p>
      {error && <p role="alert" className="text-red-600">{error} <button className="underline" onClick={() => setRevision(n => n + 1)}>刷新列表</button></p>}
      {page ? <Table rowKey="id" data={page.records} size="small" maxHeight={380} empty={assigned ? '还没有手工映射的入库单' : '没有找到入库单'}
        columns={[
          { colKey: 'selected', title: '勾选', width: 54, cell: ({ row }) => {
            const checked = selected.some(item => item.id === row.id);
            const unavailable = !assigned && (!!row.owner || row.originalName === name || !row.models.length);
            return <input type="checkbox" aria-label={'勾选 ' + (row.trackingNumber || [row.date, row.originalName, '入库记录'].join(' '))} checked={checked}
              disabled={saving || !writable || unavailable} onChange={() => setSelected(old => checked ? old.filter(r => r.id !== row.id) : [...old, row])} />;
          } },
          { colKey: 'date', title: '入库日期', width: 100 },
          { colKey: 'originalName', title: '原入库姓名' },
          { colKey: 'trackingNumber', title: '快递单号', cell: ({ row }) => row.trackingNumber || '—' },
          { colKey: 'models', title: '型号及台数', cell: ({ row }) => row.models.map(i => i.model + ' × ' + i.quantity).join('、') || '型号或数量无效' },
          { colKey: 'owner', title: '核对归属', cell: ({ row }) => row.owner ? <div>{row.owner}<div className="text-xs text-gray-500">{row.operator} · {new Date(row.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</div></div>
            : row.originalName === name ? '已按姓名计入' : '按原姓名' },
        ]} /> : !error && <p role="status">正在读取入库单…</p>}
      {page && (cursor || page.next) && <div className="flex items-center justify-end gap-2">
        <Button size="small" disabled={!cursor || saving} onClick={() => setCursors(old => old.slice(0, -1))}>上一页</Button>
        <span>第 {cursors.length} 页</span>
        <Button size="small" disabled={!page.next || saving} onClick={() => setCursors(old => [...old, page.next])}>下一页</Button>
      </div>}
      {selected.length > 0 && <div className="rounded-lg bg-blue-50 p-3 text-sm" aria-live="polite">
        <strong>{assigned ? '将撤销手工归属' : '将归入' + name} · {selected.length} 张单，共 {quantity} 台</strong>
        <p>{[...totals].map(([model, qty]) => model + ' × ' + qty).join('、')}</p>
      </div>}
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={close}>关闭</Button>
        {writable && <Button theme={assigned ? 'warning' : 'primary'} loading={saving} disabled={!selected.length}
          onClick={submit}>{assigned ? '撤销所选归属' : '确认归属'}</Button>}
      </div>
    </div>
  </Dialog>;
}
