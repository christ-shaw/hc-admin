import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, Popconfirm } from 'tdesign-react';
import { usePermission } from '../contexts/PermissionContext';
import { callFunction } from '../lib/cloudbase';
import type { OrderRecord, SaleReturn, SaleReturnException } from '../types';

type View = { products: { key: string; model: string; available: number }[]; records: SaleReturn[]; notice?: string };
const field = 'rounded border border-gray-300 px-2 py-1.5 text-sm';
const failure = (e: unknown) => e instanceof Error ? e.message : String(e);
const parseNumbers = (value: string) => value.trim().split(/[\s,;，；、]+/u).filter(Boolean);

export function canRegisterReturn(order: OrderRecord) {
  return ['rental2', '租赁2'].includes(order.orderAttribute)
    && ['newBusiness', '新增业务', '新业务'].includes(order.orderType)
    && !order.afterSaleSourceOrderId && !order.afterSaleCaseId && !order.renewalSourceOrderId
    && !['manual-after-sale', 'hc-order-assist-after-sale'].includes(order.importSource || '')
    && (!order.cancellationState || order.cancellationState === 'active');
}

export function orderReturnProgress(records: SaleReturn[]) {
  const active = records.filter(r => r.status !== '已取消');
  if (!active.length) return '已取消';
  let expected = 0;
  let received = 0;
  for (const record of active) {
    for (const line of record.lines) {
      expected += line.quantity;
      received += line.received;
    }
  }
  const status = received === expected ? '已全部入库' : received > 0 ? '部分入库' : '待核对';
  const pending = active.some(r => r.exceptions?.length || (r.shortage && !r.shortage.confirmedAt));
  return `${status} · ${received}/${expected} 台${pending ? ' · 异常待确认' : ''}`;
}

async function request<T>(action: string, orderId: string, data: Record<string, unknown> = {}) {
  const result = await callFunction<T & { success: boolean; errMsg?: string }>('manageAfterSaleOrders', { data: { action, orderId, ...data } });
  if (!result.success) throw new Error(result.errMsg || '退货操作失败');
  return result;
}

function ExceptionCheck({ issue, canEdit, busy, onConfirm }: {
  issue: SaleReturnException; canEdit: boolean; busy: boolean; onConfirm: (amounts: number[]) => void;
}) {
  const [amounts, setAmounts] = useState(issue.items.map(i => i.maximum));
  return <div className="rounded border border-amber-200 bg-amber-50 p-3 space-y-2">
    <p><strong>待确认异常</strong> · {issue.reason}</p>
    <p>入库日期 {issue.date || '待核实'}</p>
    {issue.items.map((item, i) => <div className="flex items-center flex-wrap gap-2" key={i}>
      <span>{item.model} · 实际入库 {item.quantity} 台{item.issue && ` · ${item.issue}`}</span>
      {canEdit && item.maximum > 0 && <label>本次计入 <input aria-label={item.model + '异常计入数量'}
        className={field + ' w-20'} type="number" min={0} max={item.maximum} step={1} value={amounts[i]}
        disabled={busy} onChange={e => setAmounts(amounts.map((v, idx) => i === idx ? Number(e.target.value) : v))} /> 台</label>}
    </div>)}
    {canEdit && <Button size="small" disabled={busy} onClick={() => onConfirm(amounts)}>
      确认异常 · 计入 {amounts.reduce((sum, n) => sum + n, 0)} 台</Button>}
  </div>;
}

function SupplementTracking({ busy, onSave }: { busy: boolean; onSave: (numbers: string[], done: () => void) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) return <Button size="small" variant="outline" disabled={busy} onClick={() => setDraft('')}>补寄单号</Button>;
  const numbers = parseNumbers(draft);
  return <fieldset disabled={busy} className="space-y-2">
    <label className="block">补寄快递单号<textarea className={field + ' mt-1 block w-full'} value={draft}
      onChange={e => setDraft(e.target.value)} placeholder="每行一个单号，也可用逗号分隔" /></label>
    <div className="flex gap-2"><Button size="small" theme="primary" disabled={busy || !numbers.length}
      onClick={() => onSave(numbers, () => setDraft(null))}>保存补寄单号</Button>
      <Button size="small" variant="outline" disabled={busy} onClick={() => setDraft(null)}>取消</Button></div>
  </fieldset>;
}

export function SaleReturnDialog({ order, onClose, onChanged }: { order: OrderRecord; onClose: () => void; onChanged: () => void }) {
  const { can } = usePermission();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [creating, setCreating] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [numbers, setNumbers] = useState('');
  const storageKey = 'hc-return-request:' + order._id;
  const mayEdit = can('orders:update');
  const read = () => request<View>(mayEdit ? 'reconcileReturns' : 'getReturns', order._id);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const revision = useRef(0);
  const lastRecords = useRef(JSON.stringify(order.afterSaleReturns || []));
  function show(v: View) {
    setView(v);
    setError(v.notice || '');
    const next = JSON.stringify(v.records);
    if (next !== lastRecords.current) { lastRecords.current = next; onChangedRef.current(); }
  }
  useEffect(() => {
    let active = true;
    async function load(initial: boolean) {
      if (lock.current) return;
      const version = ++revision.current;
      try {
        const v = initial ? await read() : await request<View>('getReturns', order._id);
        if (active && revision.current === version) show(v);
      } catch (e) { if (active && revision.current === version) setError(failure(e)); }
    }
    void load(true);
    const timer = window.setInterval(() => { if (!document.hidden) void load(false); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [order._id, mayEdit]);
  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    revision.current++; lock.current = true; setBusy(true); setError('');
    try { await operation(); } catch (e) { setError(failure(e)); } finally { lock.current = false; setBusy(false); }
  }
  const save = () => run(async () => {
    const trackingNumbers = parseNumbers(numbers);
    const lines = (view?.products || []).filter(p => quantities[p.key] && Number(quantities[p.key]) !== 0)
      .map(p => ({ key: p.key, quantity: Number(quantities[p.key]) }));
    if (!trackingNumbers.length || !lines.length) throw new Error('请填写退货数量和快递单号');
    const signature = JSON.stringify([lines, trackingNumbers]);
    const previous = sessionStorage.getItem(storageKey);
    const pending = previous ? JSON.parse(previous) : null;
    const id = pending?.signature === signature ? pending.id : crypto.randomUUID();
    sessionStorage.setItem(storageKey, JSON.stringify({ signature, id }));
    const v = await request<View>('registerReturn', order._id, { requestId: id, lines, trackingNumbers });
    sessionStorage.removeItem(storageKey);
    show(v); setCreating(false); setQuantities({}); setNumbers('');
  });
  const confirm = (record: SaleReturn, issue: SaleReturnException, quantities: number[]) => run(async () => {
    show(await request<View>('confirmReturnException', order._id, {
      returnId: record.id, inboundId: issue.inboundId, token: issue.token, quantities,
    }));
  });
  return <Dialog visible header={`原订单 #${order.serialNumber} · 退货登记`} width="760px" footer={false}
    closeOnOverlayClick={false} onClose={() => { if (!busy) onClose(); }}>
    <div className="max-h-[72vh] overflow-y-auto space-y-4 text-sm">
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {!view && (error ? <Button disabled={busy} onClick={() => void run(async () => setView(await read()))}>重新加载</Button> : <p>正在读取退货登记…</p>)}
      {view && <>
        <div className="flex items-center justify-between gap-2"><span>入库自动核对，有差异时在对应单号下确认。</span>
          <Button size="small" variant="text" disabled={busy} onClick={() => void run(async () => show(await read()))}>刷新进度</Button></div>
        {!creating && can('orders:update') && <Button theme="primary" disabled={busy || !view.products.some(p => p.available > 0)}
          onClick={() => setCreating(true)}>新增退货登记</Button>}
        {creating && <fieldset disabled={busy} className="rounded border p-4 space-y-3">
          {view.products.map(p => <label key={p.key} className="flex flex-wrap items-center gap-3">{p.model} · 可登记 {p.available} 台
            <input type="number" aria-label={p.model + '退货数量'} min={0} max={p.available} step={1} className={field + ' w-20'} placeholder="数量"
              disabled={p.available <= 0} value={quantities[p.key] || ''} onChange={e => setQuantities({ ...quantities, [p.key]: e.target.value })} />
          </label>)}
          <label className="block">退货快递单号<textarea className={field + ' mt-1 block w-full'} value={numbers} onChange={e => setNumbers(e.target.value)}
            placeholder="每行一个单号，也可用逗号分隔" /></label>
          <div className="flex gap-2"><Button theme="primary" loading={busy} onClick={() => void save()}>保存退货登记</Button>
            <Button variant="outline" onClick={() => { setCreating(false); setQuantities({}); setNumbers(''); }}>取消</Button></div>
        </fieldset>}
        {!view.records.length && <p className="text-gray-500">暂无退货登记</p>}
        {[...view.records].reverse().map(r => {
          const cancelled = r.status === '已取消';
          const editable = mayEdit && !cancelled;
          return <section key={r.id} className="rounded border p-4 space-y-2">
            <div className="flex justify-between"><strong>{r.status}</strong><span>{new Date(r.createdAt).toLocaleDateString()}</span></div>
            {cancelled && r.cancelledAt && <p>取消时间 {new Date(r.cancelledAt).toLocaleString()} · 操作人 {r.cancelledBy}</p>}
            {r.lines.map(l => <p key={l.key}>{l.model} · {cancelled ? `原登记 ${l.quantity} 台 · 取消前已核对 ${l.received} 台`
              : `应退 ${l.quantity} 台 · 已入库 ${l.received} 台 · 待收 ${l.quantity - l.received} 台`}</p>)}
            {editable && r.lines.every(l => l.received === 0) && <Popconfirm
              content="取消这条登记后，将停止核对其快递单号，退货数量可重新登记。"
              confirmBtn="确认取消登记" cancelBtn="保留登记"
              onConfirm={() => void run(async () => show(await request<View>('cancelReturn', order._id, { returnId: r.id })))}>
              <Button size="small" theme="danger" variant="text" disabled={busy}>取消退货登记</Button>
            </Popconfirm>}
            {editable && r.lines.some(l => l.received < l.quantity) && <SupplementTracking busy={busy}
              onSave={(trackingNumbers, done) => void run(async () => {
                show(await request<View>('appendReturnTracking', order._id, { returnId: r.id, trackingNumbers }));
                done();
              })} />}
            {r.trackingNumbers.map(n => {
              const checks = r.checks.filter(c => c.trackingNumber === n);
              const exceptions = (r.exceptions || []).filter(e => e.trackingNumber === n);
              const received = checks.reduce((total, c) => total + c.items.reduce((sum, i) => sum + i.confirmed, 0), 0);
              return <div key={n} className="space-y-2 border-t pt-2">
                <p>{n} · {cancelled ? '核对已停止' : exceptions.length ? '有异常待确认' : checks.length ? `已处理 · 已核对 ${received} 台` : '等待入库'}</p>
                {checks.map(c => <p key={c.inboundId} className="text-xs text-gray-600">
                  {c.method === 'auto' ? '自动核对' : c.method === 'user' ? '用户已确认异常' : '已核对'} · {c.date} · {c.reason && c.reason + ' · '}
                  {c.items.map(i => `${i.model}：入库 ${i.quantity} 台，计入 ${i.confirmed} 台`).join('；')}</p>)}
                {exceptions.map(e => cancelled ? <p key={e.inboundId}>取消前异常 · {e.reason} · {e.items.map(i => `${i.model} ${i.quantity} 台`).join('、')}</p>
                  : <ExceptionCheck key={e.inboundId + e.token} issue={e} canEdit={editable} busy={busy}
                  onConfirm={q => void confirm(r, e, q)} />)}
              </div>;
            })}
            {r.shortage && <div className="rounded bg-amber-50 p-3">
              {r.shortage.confirmedAt ? '已确认少收' : cancelled ? '取消前少收' : '少收待确认'} · {r.shortage.detail}
              {editable && !r.shortage.confirmedAt && <Button size="small" disabled={busy} onClick={() => void run(async () =>
                show(await request<View>('acknowledgeShortage', order._id, { returnId: r.id, token: r.shortage!.token })))}>
                确认少收，保留待收数量</Button>}
            </div>}
            {r.pastShortages?.map(s => <p key={s.token} className="text-xs text-gray-600">
              {new Date(s.confirmedAt).toLocaleDateString()} 已确认少收 · {s.detail}</p>)}
          </section>;
        })}
      </>}
    </div>
  </Dialog>;
}
