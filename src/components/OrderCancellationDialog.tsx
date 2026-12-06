import { useEffect, useState } from 'react';
import { Button, Dialog, Textarea } from 'tdesign-react';
import { callFunction } from '../lib/cloudbase';
import type { OrderRecord } from '../types';

export function cancellationLabel(order: OrderRecord) {
  if (order.cancellationTaskId) return '查看撤销记录';
  if (order.afterSaleReshipCancellationTaskId) return '查看补发取消记录';
  return ['postRentalShip', 'postRentalReturn', '租后发货', '售后发货', '租后退货'].includes(order.orderType) &&
    ['returned', '产品已退回入库'].includes(order.returnStatus || '') ? '取消补发' : '撤销订单';
}

interface Preview {
  scope?: 'order' | 'reshipment';
  allowed: boolean;
  reasons: string[];
  orderIds: string[];
  outboundIds: string[];
  waybills: string[];
  sfIds: string[];
  quantity: number;
  previewVersion: string;
}
interface Task {
  scope?: 'order' | 'reshipment';
  stage: string;
  reason: string;
  operatorName?: string;
  completedAt: string;
  outboundIds: string[];
}
interface Result { success: boolean; preview?: Preview; task?: Task; code?: string; errMsg?: string }
const request = (data: Record<string, unknown>) => callFunction<Result>('manageOrderCancellation', { data });

export function OrderCancellationDialog({ order, onClose, onComplete, viewOrder, viewOutbound }: {
  order: OrderRecord;
  onClose: () => void;
  onComplete: () => void;
  viewOrder: (id: string) => void;
  viewOutbound: (id: string) => void;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [preview, setPreview] = useState<Preview>();
  const [task, setTask] = useState<Task>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const taskId = order.cancellationTaskId || order.afterSaleReshipCancellationTaskId;
  const reship = (task || preview)?.scope === 'reshipment';
  useEffect(() => {
    let active = true;
    const data = taskId
      ? { action: 'getOrderCancellation', taskId }
      : { action: 'previewOrderCancellation', orderId: order._id };
    setPreview(undefined);
    setError('');
    request(data).then(result => {
      if (!active) return;
      if (!result.success) throw new Error(result.errMsg || '读取撤销记录失败');
      setPreview(result.preview);
      setTask(result.task);
    }).catch(e => { if (active) setError(String(e.message || e)); });
    return () => { active = false; };
  }, [order._id, taskId, revision]);

  async function submit() {
    if (!preview?.allowed || !reason.trim() || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await request({ action: reship ? 'cancelReshipment' : 'cancelOrder', orderId: order._id, requestId, reason, previewVersion: preview.previewVersion });
      if (!result.success || !result.task) {
        if (result.code === 'STALE_PREVIEW' || result.code === 'REVIEW_REQUIRED') setPreview(undefined);
        throw new Error(result.errMsg || '撤销失败');
      }
      setTask(result.task);
      onComplete();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  return <Dialog header={task || taskId ? '操作记录' : cancellationLabel(order)} visible width="min(560px, 94vw)"
    onClose={() => { if (!saving) onClose(); }} footer={<div className="flex justify-end gap-2">
      <Button disabled={saving} onClick={onClose}>关闭</Button>
      {!task && error && !preview && <Button onClick={() => setRevision(v => v + 1)}>重新读取</Button>}
      {!task && preview?.allowed && <Button theme="danger" loading={saving} disabled={!reason.trim() || saving} onClick={submit}>{reship ? '确认取消补发' : '确认整单撤销'}</Button>}
    </div>}>
    <div className="space-y-3 text-sm break-words" aria-live="polite">
      <p>订单 #{order.serialNumber} · {order.customerName}</p>
      {order.sourceOrderItemNo?.startsWith('rrzu:') && <p>人人租订单号　{order.onlineOrderNumber}（仅撤销 HC 导入单）</p>}
      {task ? <>
        <p>{task.scope === 'reshipment' ? '补发已取消' : task.stage === 'completed' ? '已撤销' : '撤销处理中'}　{task.completedAt && new Date(task.completedAt).toLocaleString('zh-CN')}</p>
        <p>原因　{task.reason}</p>
        {task.operatorName && <p>经办人　{task.operatorName}</p>}
        {task.outboundIds.length > 0 && <div>
          <p>已作废 {task.outboundIds.length} 张出库单</p>
          {task.outboundIds.map((id, index) => <Button key={id} variant="text" theme="primary" onClick={() => viewOutbound(id)}>
            {task.outboundIds.length === 1 ? '查看出库单' : `查看第 ${index + 1} 张出库单`}
          </Button>)}
        </div>}
      </> : preview ? <>
        <p>本单涉及 {preview.quantity} 件商品。</p>
        {reship && <p>取消补发后，售后单和原入库记录均保留。</p>}
        {preview.outboundIds.map((id, index) => <div key={id}>{preview.allowed ? '将作废出库单' : '关联出库单'}　<Button variant="text" theme="primary" onClick={() => viewOutbound(id)}>
          {preview.outboundIds.length === 1 ? '查看出库单' : `查看第 ${index + 1} 张出库单`}
        </Button></div>)}
        {preview.orderIds.filter(id => id !== order._id).map(id => <div key={id}>关联订单　<Button variant="text" onClick={() => viewOrder(id)}>{id}</Button></div>)}
        {preview.waybills.length > 0 && <p>运单号　{preview.waybills.join('、')}</p>}
        {preview.sfIds.length > 0 && <p>顺丰申请　{preview.sfIds.join('、')}</p>}
        {preview.allowed ? <label className="block">撤销原因<Textarea value={reason} maxlength={500} disabled={saving} onChange={setReason} placeholder={reship ? '填写取消补发的原因' : '填写本次整单撤销的原因'} /></label>
          : <><p>{reship ? '暂不能取消补发' : '暂不能自动撤销'}</p><ul className="list-disc pl-5">{preview.reasons.map(r => <li key={r}>{r}</li>)}</ul></>}
      </> : !error && <p>正在核对订单和关联单据…</p>}
      {error && <p role="alert" className="text-red-600">{error}</p>}
    </div>
  </Dialog>;
}
