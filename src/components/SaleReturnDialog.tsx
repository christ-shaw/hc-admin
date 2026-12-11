import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Dialog, Popconfirm } from 'tdesign-react';
import { usePermission } from '../contexts/PermissionContext';
import { callFunction } from '../lib/cloudbase';
import { getOrderProducts } from '../utils/orderProducts';
import { cancellationLabel } from './OrderCancellationDialog';
import type {
  OrderRecord,
  PhoneBrand,
  SaleReshipOrder,
  SaleReshipSummary,
  SaleReturn,
  SaleReturnException,
} from '../types';

type View = {
  products: { key: string; model: string; available: number }[];
  records: SaleReturn[];
  reshipments?: SaleReshipOrder[];
  reshipSummary?: SaleReshipSummary;
  notice?: string;
};

type ReshipProductDraft = {
  brand: string;
  productName: string;
  specification: string;
  quantity: number;
};

type ReshipDraft = {
  returnRecord?: SaleReturn;
  maxQuantity: number;
  products: ReshipProductDraft[];
  needsOutbound: boolean;
  autoGenerateOutbound: boolean;
  shippingFee: 'prepaid' | 'cod' | 'pickup';
  consignee: string;
  consigneePhone: string;
  consigneeAddress: string;
  customerRemark: string;
};

const field = 'rounded border border-gray-300 px-2 py-1.5 text-sm bg-white';
const PHONE_PATTERN = /^\d{6,20}$/;
const SHIPPING_OPTIONS: { value: 'prepaid' | 'cod' | 'pickup'; label: string }[] = [
  { value: 'prepaid', label: '包邮（寄付月结）' },
  { value: 'cod', label: '到付（收方付）' },
  { value: 'pickup', label: '自提' },
];
const SHIPPING_LABELS: Record<string, string> = {
  prepaid: '包邮',
  cod: '到付',
  pickup: '自提',
  包邮: '包邮',
  寄付月结: '包邮',
  到付: '到付',
  收方付: '到付',
  自提: '自提',
};

const failure = (e: unknown) => (e instanceof Error ? e.message : String(e));
const parseNumbers = (value: string) => value.trim().split(/[\s,;，；、]+/u).filter(Boolean);
const normalizeModel = (value: string) => value.trim().normalize('NFKC').toLowerCase().replace(/\s*\/\s*/g, '/').replace(/\/默认$/, '').replace(/\s+/g, ' ');

function normalizeShippingFee(value?: string): 'prepaid' | 'cod' | 'pickup' {
  const text = String(value || '').trim();
  if (text === 'cod' || text === '到付' || text === '收方付') return 'cod';
  if (text === 'pickup' || text === '自提') return 'pickup';
  return 'prepaid';
}

function isActiveReship(order: SaleReshipOrder) {
  return order.cancellationState !== 'cancelled' && !order.afterSaleReshipCancellationTaskId;
}

function sumOrderQty(order: OrderRecord) {
  return getOrderProducts(order).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
}

function formatProductLabel(item: { brand?: string; productName?: string; specification?: string }) {
  const parts = [item.brand, item.productName, item.specification === '默认' ? '' : item.specification]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  return parts.join(' / ');
}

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
  if (!result.success) throw new Error(result.errMsg || '售后操作失败');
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

function ReshipmentCard({
  reship,
  busy,
  canGenerateOutbound,
  canCancel,
  onGenerateOutbound,
  onViewOrder,
  onViewOutbound,
  onCancelOrder,
}: {
  reship: SaleReshipOrder;
  busy: boolean;
  canGenerateOutbound: boolean;
  canCancel: boolean;
  onGenerateOutbound: (order: SaleReshipOrder) => void;
  onViewOrder?: (order: OrderRecord) => void;
  onViewOutbound?: (order: OrderRecord) => void;
  onCancelOrder?: (order: OrderRecord) => void;
}) {
  const active = isActiveReship(reship);
  const products = getOrderProducts(reship);
  const totalQty = products.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  const shipped = reship.status === 'shipped' || reship.status === '已发货';
  const noShip = reship.status === 'noShip' || reship.status === '不用发货';
  const trackingNo = reship.trackingNumber || reship.outboundTrackingNumber || '';

  const statusBadge = reship.cancellationState === 'cancelled'
    ? { label: '已撤销', cls: 'bg-gray-100 text-gray-500' }
    : reship.cancellationState === 'cancelling'
      ? { label: '撤销中', cls: 'bg-amber-100 text-amber-700' }
      : reship.afterSaleReshipCancellationTaskId
        ? { label: '补发已取消', cls: 'bg-gray-100 text-gray-500' }
        : shipped
          ? { label: '已发货', cls: 'bg-green-100 text-green-700' }
          : noShip
            ? { label: '不用发货', cls: 'bg-gray-100 text-gray-600' }
            : { label: '待发货', cls: 'bg-blue-100 text-blue-700' };

  const outboundBadge = !active || !reship.needsOutbound
    ? null
    : reship.outboundStatus === 'completed'
      ? { label: '已出库', cls: 'bg-green-50 text-green-700 border border-green-200' }
      : reship.outboundStatus === 'pending'
        ? { label: '待出库', cls: 'bg-amber-50 text-amber-700 border border-amber-200' }
        : reship.outboundStatus === 'cancelled'
          ? { label: '出库已作废', cls: 'bg-gray-50 text-gray-500 border border-gray-200' }
          : reship.outboundRecordId
            ? { label: '已建出库单', cls: 'bg-blue-50 text-blue-700 border border-blue-200' }
            : { label: '未建出库单', cls: 'bg-gray-50 text-gray-600 border border-gray-200' };

  const showGenerateOutbound = active && canGenerateOutbound && reship.needsOutbound && !reship.outboundRecordId && !shipped && !noShip;

  return (
    <div className={`rounded border p-3 space-y-1.5 ${active ? 'border-blue-100 bg-blue-50/40' : 'border-gray-200 bg-gray-50 text-gray-500'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-gray-800">补发单 #{reship.serialNumber}</span>
          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${statusBadge.cls}`}>{statusBadge.label}</span>
          {outboundBadge && <span className={`rounded px-1.5 py-0.5 text-xs ${outboundBadge.cls}`}>{outboundBadge.label}</span>}
          <span className="text-xs text-gray-500">共 {totalQty} 台</span>
        </div>
        <span className="text-xs text-gray-500">{reship.date || '-'}</span>
      </div>

      <div className="text-xs text-gray-700 space-y-0.5">
        {products.map((item, idx) => (
          <div key={idx}>{formatProductLabel(item) || '未命名货品'} × {item.quantity} 台</div>
        ))}
      </div>

      <div className="text-xs text-gray-600 flex flex-wrap gap-x-4 gap-y-1">
        {reship.needsOutbound ? (
          <>
            <span>快递方式：{SHIPPING_LABELS[reship.shippingFee] || reship.shippingFee || '-'}</span>
            {reship.shippingFee !== 'pickup' && (
              <span>收件：{reship.consignee || '-'} {reship.consigneePhone || ''} {reship.consigneeAddress || ''}</span>
            )}
          </>
        ) : (
          <span>无需仓库出库</span>
        )}
        {trackingNo && <span className="text-blue-700 font-medium">补发快递单号：{trackingNo}</span>}
      </div>

      {reship.customerRemark && <p className="text-xs text-gray-500">备注：{reship.customerRemark}</p>}

      <div className="flex flex-wrap gap-2 pt-1">
        {showGenerateOutbound && (
          <Button size="small" theme="primary" variant="outline" disabled={busy} onClick={() => onGenerateOutbound(reship)}>
            生成待出库单
          </Button>
        )}
        {onViewOrder && (
          <Button size="small" variant="text" theme="primary" disabled={busy} onClick={() => onViewOrder(reship)}>
            查看订单
          </Button>
        )}
        {reship.outboundRecordId && onViewOutbound && (
          <Button size="small" variant="text" theme="primary" disabled={busy} onClick={() => onViewOutbound(reship)}>
            查看出库单
          </Button>
        )}
        {canCancel && onCancelOrder && (
          <Button size="small" variant="text" theme={active ? 'danger' : 'default'} disabled={busy} onClick={() => onCancelOrder(reship)}>
            {cancellationLabel(reship)}
          </Button>
        )}
      </div>
    </div>
  );
}

export interface SaleReturnDialogProps {
  order: OrderRecord;
  productModelBrands?: PhoneBrand[];
  onClose: () => void;
  onChanged: () => void;
  onViewOrder?: (order: OrderRecord) => void;
  onViewOutbound?: (order: OrderRecord) => void;
  onCancelOrder?: (order: OrderRecord) => void;
}

export function SaleReturnDialog({
  order,
  productModelBrands = [],
  onClose,
  onChanged,
  onViewOrder,
  onViewOutbound,
  onCancelOrder,
}: SaleReturnDialogProps) {
  const { can } = usePermission();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [creating, setCreating] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [numbers, setNumbers] = useState('');
  const [reshipDraft, setReshipDraft] = useState<ReshipDraft | null>(null);

  const storageKey = 'hc-return-request:' + order._id;
  const reshipStorageKey = 'hc-reship-request:' + order._id;
  const mayEdit = can('orders:update');
  const mayCreateOrder = can('orders:create');
  const mayCreateOutbound = can('outbound:create');
  const mayCancelOrder = can('orders:cancel');

  const read = () => request<View>(mayEdit ? 'reconcileReturns' : 'getReturns', order._id);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const revision = useRef(0);
  const lastSignature = useRef(JSON.stringify([order.afterSaleReturns || [], order.afterSaleReshipOrderIds || []]));

  const physicalBrands = useMemo(
    () => productModelBrands.filter(b => b.enabled !== false && b.brand && b.brand !== '虚拟产品'),
    [productModelBrands],
  );

  function getProductsForBrand(brandName: string) {
    const brand = physicalBrands.find(b => b.brand === brandName);
    if (!brand) return [];
    if (brand.products?.length) return brand.products.filter(p => p.enabled !== false && p.name);
    return (brand.models || []).map(name => ({ name, specs: [{ name: '默认', enabled: true }] }));
  }

  function getSpecsForProduct(brandName: string, productName: string) {
    const product = getProductsForBrand(brandName).find(p => p.name === productName);
    const specs = (product?.specs || []).filter(s => s.enabled !== false && s.name).map(s => s.name);
    return specs.length ? specs : ['默认'];
  }

  function show(v: View) {
    setView(v);
    setError(v.notice || '');
    const reshipSig = (v.reshipments || []).map(r => [
      r._id, r.status, r.outboundRecordId, r.outboundStatus, r.cancellationState, r.afterSaleReshipCancellationTaskId,
    ]);
    const next = JSON.stringify([v.records, reshipSig]);
    if (next !== lastSignature.current) {
      lastSignature.current = next;
      onChangedRef.current();
    }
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
    revision.current++;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await operation(); } catch (e) { setError(failure(e)); } finally { lock.current = false; setBusy(false); }
  }

  const saveReturn = () => run(async () => {
    setNotice('');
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
    show(v);
    setCreating(false);
    setQuantities({});
    setNumbers('');
  });

  const confirm = (record: SaleReturn, issue: SaleReturnException, confirmedQuantities: number[]) => run(async () => {
    setNotice('');
    show(await request<View>('confirmReturnException', order._id, {
      returnId: record.id, inboundId: issue.inboundId, token: issue.token, quantities: confirmedQuantities,
    }));
  });

  function openReshipDraft(returnRecord?: SaleReturn) {
    if (!view?.reshipSummary) return;
    const reshipments = view.reshipments || [];
    const activeReships = reshipments.filter(isActiveReship);
    let maxQuantity = view.reshipSummary.availableQuantity;
    if (returnRecord) {
      const expected = returnRecord.lines.reduce((sum, l) => sum + l.quantity, 0);
      const used = activeReships
        .filter(r => r.afterSaleReturnId === returnRecord.id)
        .reduce((sum, r) => sum + sumOrderQty(r), 0);
      maxQuantity = Math.min(maxQuantity, Math.max(0, expected - used));
    }
    if (maxQuantity <= 0) {
      setError('当前没有剩余可补发台数');
      return;
    }

    const sourcePhysical = getOrderProducts(order).filter(p => p.brand && p.brand !== '虚拟产品' && p.productName);
    const initialProducts: ReshipProductDraft[] = [];
    if (returnRecord) {
      let budget = maxQuantity;
      for (const line of returnRecord.lines) {
        if (budget <= 0) break;
        const matched = sourcePhysical.find(p => normalizeModel(formatProductLabel(p)) === line.key);
        if (matched) {
          const qty = Math.min(line.quantity, budget);
          if (qty > 0) {
            initialProducts.push({
              brand: matched.brand,
              productName: matched.productName,
              specification: matched.specification || '默认',
              quantity: qty,
            });
            budget -= qty;
          }
        }
      }
    }
    if (!initialProducts.length) {
      const first = sourcePhysical[0];
      if (first) {
        initialProducts.push({
          brand: first.brand,
          productName: first.productName,
          specification: first.specification || '默认',
          quantity: Math.min(returnRecord ? maxQuantity : 1, maxQuantity),
        });
      } else {
        const defaultBrand = physicalBrands[0]?.brand || '';
        const defaultProduct = getProductsForBrand(defaultBrand)[0]?.name || '';
        const defaultSpec = getSpecsForProduct(defaultBrand, defaultProduct)[0] || '默认';
        initialProducts.push({ brand: defaultBrand, productName: defaultProduct, specification: defaultSpec, quantity: 1 });
      }
    }

    setCreating(false);
    setError('');
    setNotice('');
    setReshipDraft({
      returnRecord,
      maxQuantity,
      products: initialProducts,
      needsOutbound: true,
      autoGenerateOutbound: mayCreateOutbound,
      shippingFee: normalizeShippingFee(order.shippingFee),
      consignee: order.consignee || '',
      consigneePhone: order.consigneePhone || '',
      consigneeAddress: order.consigneeAddress || '',
      customerRemark: '',
    });
  }

  function updateReshipRow(index: number, patch: Partial<ReshipProductDraft>) {
    setReshipDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        products: prev.products.map((row, idx) => (idx === index ? { ...row, ...patch } : row)),
      };
    });
  }

  function addReshipRow() {
    setReshipDraft(prev => {
      if (!prev) return prev;
      const defaultBrand = physicalBrands[0]?.brand || prev.products[0]?.brand || '';
      const defaultProduct = getProductsForBrand(defaultBrand)[0]?.name || '';
      const defaultSpec = getSpecsForProduct(defaultBrand, defaultProduct)[0] || '默认';
      return {
        ...prev,
        products: [...prev.products, { brand: defaultBrand, productName: defaultProduct, specification: defaultSpec, quantity: 1 }],
      };
    });
  }

  const submitReship = () => run(async () => {
    if (!reshipDraft) return;
    setNotice('');
    const normalizedProducts = reshipDraft.products.map(p => ({
      brand: p.brand.trim(),
      productName: p.productName.trim(),
      specification: (p.specification || '默认').trim(),
      quantity: Number(p.quantity),
      unitPrice: 0,
      amount: 0,
    }));
    if (!normalizedProducts.length) throw new Error('请至少添加一条补发货品');
    for (let i = 0; i < normalizedProducts.length; i++) {
      const p = normalizedProducts[i];
      if (!p.brand || !p.productName || !p.specification) throw new Error(`第 ${i + 1} 条补发货品信息不完整`);
      if (!Number.isSafeInteger(p.quantity) || p.quantity <= 0) throw new Error(`第 ${i + 1} 条补发数量须为正整数`);
    }
    const totalQty = normalizedProducts.reduce((sum, p) => sum + p.quantity, 0);
    if (totalQty > reshipDraft.maxQuantity) {
      throw new Error(`本次补发合计 ${totalQty} 台，不能超过当前可补发上限 ${reshipDraft.maxQuantity} 台`);
    }
    if (reshipDraft.needsOutbound && reshipDraft.shippingFee !== 'pickup') {
      if (!reshipDraft.consignee.trim()) throw new Error('请填写收货人名称');
      if (!PHONE_PATTERN.test(reshipDraft.consigneePhone.trim())) throw new Error('收货人电话须为 6-20 位数字');
      if (!reshipDraft.consigneeAddress.trim()) throw new Error('请填写收货人地址');
    }

    const payload = {
      sourceOrderId: order._id,
      afterSaleReturnId: reshipDraft.returnRecord?.id || '',
      products: normalizedProducts,
      needsOutbound: reshipDraft.needsOutbound,
      consignee: reshipDraft.needsOutbound ? reshipDraft.consignee.trim() : '',
      consigneePhone: reshipDraft.needsOutbound ? reshipDraft.consigneePhone.trim() : '',
      consigneeAddress: reshipDraft.needsOutbound ? reshipDraft.consigneeAddress.trim() : '',
      shippingFee: reshipDraft.needsOutbound ? reshipDraft.shippingFee : '',
      customerRemark: reshipDraft.customerRemark.trim(),
    };
    const signature = JSON.stringify(payload);
    const previous = sessionStorage.getItem(reshipStorageKey);
    const pending = previous ? JSON.parse(previous) : null;
    const requestId = pending?.signature === signature ? pending.id : crypto.randomUUID();
    sessionStorage.setItem(reshipStorageKey, JSON.stringify({ signature, id: requestId }));

    const created = await callFunction<{ success: boolean; duplicated?: boolean; orderId?: string; order?: OrderRecord; errMsg?: string }>(
      'manageAfterSaleOrders',
      { data: { action: 'create', requestId, ...payload } },
    );
    if (!created.success || !created.orderId) throw new Error(created.errMsg || '创建换机补发订单失败');
    sessionStorage.removeItem(reshipStorageKey);

    let successMsg = created.duplicated
      ? `补发订单 #${created.order?.serialNumber || ''} 已创建（未重复提交）`
      : `已创建换机补发订单 #${created.order?.serialNumber || ''}`;

    if (reshipDraft.needsOutbound && reshipDraft.autoGenerateOutbound && !created.order?.outboundRecordId) {
      try {
        const outboundResult = await callFunction<{ success: boolean; outboundId?: string; errMsg?: string }>(
          'generateOutboundFromOrders',
          { data: { orderIds: [created.orderId], shippingMethod: reshipDraft.shippingFee, remark: reshipDraft.customerRemark.trim() } },
        );
        if (outboundResult.success) {
          successMsg += '，并已自动生成待出库单';
        } else {
          successMsg += `，但自动生成待出库单失败（${outboundResult.errMsg || '未知错误'}），可在下方手动点击「生成待出库单」`;
        }
      } catch (err) {
        successMsg += `，但自动生成待出库单失败（${failure(err)}），可在下方手动点击「生成待出库单」`;
      }
    }

    setReshipDraft(null);
    setNotice(successMsg);
    show(await read());
    onChangedRef.current();
  });

  const handleGenerateReshipOutbound = (reship: SaleReshipOrder) => run(async () => {
    setNotice('');
    const method = normalizeShippingFee(reship.shippingFee);
    const result = await callFunction<{ success: boolean; outboundId?: string; errMsg?: string }>(
      'generateOutboundFromOrders',
      { data: { orderIds: [reship._id], shippingMethod: method, remark: reship.customerRemark || '' } },
    );
    if (!result.success) throw new Error(result.errMsg || '生成待出库单失败');
    setNotice(`补发单 #${reship.serialNumber} 已生成待出库单`);
    show(await read());
    onChangedRef.current();
  });

  const reshipments = view?.reshipments || [];
  const reshipSummary = view?.reshipSummary;
  const activeReturns = (view?.records || []).filter(r => r.status !== '已取消');
  const returnExpectedTotal = activeReturns.reduce((sum, r) => sum + r.lines.reduce((s, l) => s + l.quantity, 0), 0);
  const returnReceivedTotal = activeReturns.reduce((sum, r) => sum + r.lines.reduce((s, l) => s + l.received, 0), 0);
  const knownReturnIds = new Set((view?.records || []).map(r => r.id));
  const standaloneReshipments = reshipments.filter(r => !r.afterSaleReturnId || !knownReturnIds.has(r.afterSaleReturnId));
  const reshipDraftTotal = reshipDraft ? reshipDraft.products.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0) : 0;

  return <Dialog visible header={`原订单 #${order.serialNumber} · 退货与换机补发`} width="min(820px, 95vw)" footer={false}
    closeOnOverlayClick={false} onClose={() => { if (!busy) onClose(); }}>
    <div className="max-h-[75vh] overflow-y-auto space-y-4 text-sm">
      {error && <p role="alert" className="rounded bg-red-50 px-3 py-2 text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded bg-green-50 px-3 py-2 text-green-700">{notice}</p>}
      {!view && (error ? <Button disabled={busy} onClick={() => void run(async () => setView(await read()))}>重新加载</Button> : <p>正在读取退货与补发进度…</p>)}
      {view && <>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
          <div>
            <div className="text-xs text-gray-500">旧机退回核对</div>
            <div className="mt-0.5 font-medium text-gray-800">
              {activeReturns.length
                ? `应退 ${returnExpectedTotal} 台 · 已入库 ${returnReceivedTotal} 台 · 待收 ${Math.max(0, returnExpectedTotal - returnReceivedTotal)} 台`
                : '暂未登记退货'}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-500">换机补发进度（可先补发再收旧机）</div>
            <div className="mt-0.5 font-medium text-gray-800">
              {reshipSummary
                ? `原单 ${reshipSummary.sourceTotalQuantity} 台 · 已补发 ${reshipSummary.activeQuantity} 台（已发 ${reshipSummary.shippedQuantity} 台）· 可补发 ${reshipSummary.availableQuantity} 台`
                : '暂无补发统计'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!creating && !reshipDraft && mayEdit && (
              <Button theme="primary" disabled={busy || !view.products.some(p => p.available > 0)}
                onClick={() => { setError(''); setNotice(''); setCreating(true); }}>
                新增退货登记
              </Button>
            )}
            {!creating && !reshipDraft && mayCreateOrder && (
              <Button
                theme="primary"
                variant="outline"
                disabled={busy || !reshipSummary?.canReship || (reshipSummary?.availableQuantity ?? 0) <= 0}
                title={reshipSummary && !reshipSummary.canReship ? reshipSummary.cannotReshipReason : undefined}
                onClick={() => openReshipDraft(undefined)}
              >
                直接换机补发
              </Button>
            )}
            {reshipSummary && !reshipSummary.canReship && (
              <span className="text-xs text-amber-700">{reshipSummary.cannotReshipReason}</span>
            )}
          </div>
          <Button size="small" variant="text" disabled={busy} onClick={() => void run(async () => show(await read()))}>刷新进度</Button>
        </div>

        {creating && <fieldset disabled={busy} className="rounded border p-4 space-y-3 bg-white">
          <div className="font-medium text-gray-800">新增退货登记</div>
          {view.products.map(p => <label key={p.key} className="flex flex-wrap items-center gap-3">{p.model} · 可登记 {p.available} 台
            <input type="number" aria-label={p.model + '退货数量'} min={0} max={p.available} step={1} className={field + ' w-20'} placeholder="数量"
              disabled={p.available <= 0} value={quantities[p.key] || ''} onChange={e => setQuantities({ ...quantities, [p.key]: e.target.value })} />
          </label>)}
          <label className="block">退货快递单号<textarea className={field + ' mt-1 block w-full'} value={numbers} onChange={e => setNumbers(e.target.value)}
            placeholder="每行一个单号，也可用逗号分隔" /></label>
          <div className="flex gap-2"><Button theme="primary" loading={busy} onClick={() => void saveReturn()}>保存退货登记</Button>
            <Button variant="outline" onClick={() => { setCreating(false); setQuantities({}); setNumbers(''); }}>取消</Button></div>
        </fieldset>}

        {reshipDraft && <fieldset disabled={busy} className="rounded border border-blue-200 bg-blue-50/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-gray-800">
              {reshipDraft.returnRecord ? '按退货登记安排换机补发' : '直接安排换机补发（先补发再收旧机）'}
            </div>
            <span className="text-xs text-blue-700">
              本次上限 {reshipDraft.maxQuantity} 台 · 补发单金额固定为 ¥0 · 允许更换型号
            </span>
          </div>
          {reshipDraft.returnRecord && (
            <div className="rounded bg-white px-3 py-2 text-xs text-gray-600 border border-blue-100">
              关联退货登记：{reshipDraft.returnRecord.lines.map(l => `${l.model} 应退 ${l.quantity} 台（已入库 ${l.received} 台）`).join('；')}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-gray-700">补发货品明细</span>
              <Button size="small" variant="outline" disabled={busy} onClick={addReshipRow}>+ 添加型号</Button>
            </div>
            {reshipDraft.products.map((row, idx) => {
              const brandOptions = Array.from(new Set([...physicalBrands.map(b => b.brand), row.brand].filter(Boolean)));
              const productOptions = Array.from(new Set([...getProductsForBrand(row.brand).map(p => p.name), row.productName].filter(Boolean)));
              const specOptions = Array.from(new Set([...getSpecsForProduct(row.brand, row.productName), row.specification].filter(Boolean)));
              return (
                <div key={idx} className="flex flex-wrap items-center gap-2 rounded bg-white p-2.5 border border-gray-200">
                  {brandOptions.length > 0 ? (
                    <select
                      aria-label={`补发货品${idx + 1}品牌`}
                      className={field + ' min-w-[110px]'}
                      value={row.brand}
                      onChange={e => {
                        const nextBrand = e.target.value;
                        const nextProduct = getProductsForBrand(nextBrand)[0]?.name || '';
                        const nextSpec = getSpecsForProduct(nextBrand, nextProduct)[0] || '默认';
                        updateReshipRow(idx, { brand: nextBrand, productName: nextProduct, specification: nextSpec });
                      }}
                    >
                      <option value="">选择品牌</option>
                      {brandOptions.map(b => <option key={b} value={b}>{b}</option>)}
                    </select>
                  ) : (
                    <input className={field + ' w-28'} placeholder="品牌" value={row.brand}
                      onChange={e => updateReshipRow(idx, { brand: e.target.value })} />
                  )}

                  {productOptions.length > 0 ? (
                    <select
                      aria-label={`补发货品${idx + 1}型号`}
                      className={field + ' min-w-[150px] flex-1'}
                      value={row.productName}
                      onChange={e => {
                        const nextProduct = e.target.value;
                        const nextSpec = getSpecsForProduct(row.brand, nextProduct)[0] || '默认';
                        updateReshipRow(idx, { productName: nextProduct, specification: nextSpec });
                      }}
                    >
                      <option value="">选择型号</option>
                      {productOptions.map(p => <option key={p} value={p}>{p}</option>)}
                    </select>
                  ) : (
                    <input className={field + ' flex-1 min-w-[140px]'} placeholder="货品名称" value={row.productName}
                      onChange={e => updateReshipRow(idx, { productName: e.target.value })} />
                  )}

                  {specOptions.length > 0 ? (
                    <select
                      aria-label={`补发货品${idx + 1}规格`}
                      className={field + ' min-w-[100px]'}
                      value={row.specification}
                      onChange={e => updateReshipRow(idx, { specification: e.target.value })}
                    >
                      {specOptions.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  ) : (
                    <input className={field + ' w-24'} placeholder="规格" value={row.specification}
                      onChange={e => updateReshipRow(idx, { specification: e.target.value })} />
                  )}

                  <label className="flex items-center gap-1 text-xs text-gray-600">
                    数量
                    <input
                      type="number"
                      aria-label={`补发货品${idx + 1}数量`}
                      min={1}
                      max={reshipDraft.maxQuantity}
                      step={1}
                      className={field + ' w-16'}
                      value={row.quantity || ''}
                      onChange={e => updateReshipRow(idx, { quantity: Number(e.target.value) })}
                    />
                    台
                  </label>

                  {reshipDraft.products.length > 1 && (
                    <Button size="small" variant="text" theme="danger" disabled={busy}
                      onClick={() => setReshipDraft(prev => prev ? { ...prev, products: prev.products.filter((_, i) => i !== idx) } : prev)}>
                      删除
                    </Button>
                  )}
                </div>
              );
            })}
            <div className={`text-xs ${reshipDraftTotal <= 0 || reshipDraftTotal > reshipDraft.maxQuantity ? 'text-red-600 font-medium' : 'text-gray-600'}`}>
              本次补发合计 {reshipDraftTotal} 台 / 当前上限 {reshipDraft.maxQuantity} 台
              {reshipDraftTotal > reshipDraft.maxQuantity && '（超出可补发数量）'}
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                checked={reshipDraft.needsOutbound}
                onChange={e => setReshipDraft(prev => prev ? { ...prev, needsOutbound: e.target.checked } : prev)}
              />
              <span>需要仓库出库发货</span>
              <span className="text-gray-400">（关闭后订单为「不用发货」，不会生成出库单）</span>
            </label>
            {reshipDraft.needsOutbound && mayCreateOutbound && (
              <label className="flex items-center gap-2 text-xs text-gray-700">
                <input
                  type="checkbox"
                  checked={reshipDraft.autoGenerateOutbound}
                  onChange={e => setReshipDraft(prev => prev ? { ...prev, autoGenerateOutbound: e.target.checked } : prev)}
                />
                <span>创建后自动生成待出库单</span>
                <span className="text-gray-400">（不勾选或生成失败时，可稍后在补发单卡片手动生成）</span>
              </label>
            )}
          </div>

          {reshipDraft.needsOutbound && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="block text-xs text-gray-600">
                快递方式
                <select
                  className={field + ' mt-1 block w-full'}
                  value={reshipDraft.shippingFee}
                  onChange={e => setReshipDraft(prev => prev ? { ...prev, shippingFee: e.target.value as 'prepaid' | 'cod' | 'pickup' } : prev)}
                >
                  {SHIPPING_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              </label>
              {reshipDraft.shippingFee !== 'pickup' && <>
                <label className="block text-xs text-gray-600">
                  收货人
                  <input className={field + ' mt-1 block w-full'} value={reshipDraft.consignee}
                    onChange={e => setReshipDraft(prev => prev ? { ...prev, consignee: e.target.value } : prev)} />
                </label>
                <label className="block text-xs text-gray-600">
                  收货电话
                  <input className={field + ' mt-1 block w-full'} value={reshipDraft.consigneePhone}
                    onChange={e => setReshipDraft(prev => prev ? { ...prev, consigneePhone: e.target.value } : prev)} />
                </label>
                <label className="block text-xs text-gray-600 sm:col-span-3">
                  收货地址
                  <input className={field + ' mt-1 block w-full'} value={reshipDraft.consigneeAddress}
                    onChange={e => setReshipDraft(prev => prev ? { ...prev, consigneeAddress: e.target.value } : prev)} />
                </label>
              </>}
            </div>
          )}

          <label className="block text-xs text-gray-600">
            换机补发备注（选填）
            <input className={field + ' mt-1 block w-full'} placeholder="例如：换新机型、客户急用先补发等" value={reshipDraft.customerRemark}
              onChange={e => setReshipDraft(prev => prev ? { ...prev, customerRemark: e.target.value } : prev)} />
          </label>

          <div className="flex gap-2">
            <Button
              theme="primary"
              loading={busy}
              disabled={busy || reshipDraftTotal <= 0 || reshipDraftTotal > reshipDraft.maxQuantity}
              onClick={() => void submitReship()}
            >
              确认创建换机补发单
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setReshipDraft(null)}>取消</Button>
          </div>
        </fieldset>}

        {!view.records.length && !reshipments.length && <p className="text-gray-500">暂无退货登记与换机补发记录</p>}

        {[...view.records].reverse().map(r => {
          const cancelled = r.status === '已取消';
          const editable = mayEdit && !cancelled;
          const linkedReships = reshipments.filter(item => item.afterSaleReturnId === r.id);
          const activeLinkedReships = linkedReships.filter(isActiveReship);
          const returnExpected = r.lines.reduce((sum, l) => sum + l.quantity, 0);
          const linkedActiveQty = activeLinkedReships.reduce((sum, item) => sum + sumOrderQty(item), 0);
          const linkedRemaining = Math.min(reshipSummary?.availableQuantity ?? 0, Math.max(0, returnExpected - linkedActiveQty));

          return <section key={r.id} className="rounded border p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong>退货登记 · {r.status}</strong>
                {linkedActiveQty > 0 && (
                  <span className="rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-700">
                    已关联补发 {linkedActiveQty}/{returnExpected} 台
                  </span>
                )}
              </div>
              <span className="text-xs text-gray-500">{new Date(r.createdAt).toLocaleDateString()}</span>
            </div>
            {cancelled && r.cancelledAt && <p className="text-xs text-gray-500">取消时间 {new Date(r.cancelledAt).toLocaleString()} · 操作人 {r.cancelledBy}</p>}
            {r.lines.map(l => <p key={l.key}>{l.model} · {cancelled ? `原登记 ${l.quantity} 台 · 取消前已核对 ${l.received} 台`
              : `应退 ${l.quantity} 台 · 已入库 ${l.received} 台 · 待收 ${l.quantity - l.received} 台`}</p>)}

            <div className="flex flex-wrap items-center gap-2">
              {!cancelled && mayCreateOrder && reshipSummary?.canReship && linkedRemaining > 0 && !reshipDraft && !creating && (
                <Button size="small" theme="primary" variant="outline" disabled={busy} onClick={() => openReshipDraft(r)}>
                  安排换机补发（可补 {linkedRemaining} 台）
                </Button>
              )}
              {editable && r.lines.every(l => l.received === 0) && activeLinkedReships.length === 0 && <Popconfirm
                content="取消这条登记后，将停止核对其快递单号，退货数量可重新登记。"
                confirmBtn="确认取消登记" cancelBtn="保留登记"
                onConfirm={() => void run(async () => {
                  setNotice('');
                  show(await request<View>('cancelReturn', order._id, { returnId: r.id }));
                })}>
                <Button size="small" theme="danger" variant="text" disabled={busy}>取消退货登记</Button>
              </Popconfirm>}
              {editable && r.lines.some(l => l.received < l.quantity) && <SupplementTracking busy={busy}
                onSave={(trackingNumbers, done) => void run(async () => {
                  setNotice('');
                  show(await request<View>('appendReturnTracking', order._id, { returnId: r.id, trackingNumbers }));
                  done();
                })} />}
            </div>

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
              {editable && !r.shortage.confirmedAt && <Button size="small" disabled={busy} onClick={() => void run(async () => {
                setNotice('');
                show(await request<View>('acknowledgeShortage', order._id, { returnId: r.id, token: r.shortage!.token }));
              })}>
                确认少收，保留待收数量</Button>}
            </div>}
            {r.pastShortages?.map(s => <p key={s.token} className="text-xs text-gray-600">
              {new Date(s.confirmedAt).toLocaleDateString()} 已确认少收 · {s.detail}</p>)}

            {linkedReships.length > 0 && (
              <div className="border-t pt-3 space-y-2">
                <div className="text-xs font-medium text-gray-600">关联换机补发订单（{linkedReships.length} 单）</div>
                {linkedReships.map(reship => (
                  <ReshipmentCard
                    key={reship._id}
                    reship={reship}
                    busy={busy}
                    canGenerateOutbound={mayCreateOutbound}
                    canCancel={mayCancelOrder}
                    onGenerateOutbound={item => void handleGenerateReshipOutbound(item)}
                    onViewOrder={onViewOrder}
                    onViewOutbound={onViewOutbound}
                    onCancelOrder={onCancelOrder}
                  />
                ))}
              </div>
            )}
          </section>;
        })}

        {standaloneReshipments.length > 0 && (
          <section className="rounded border p-4 space-y-2">
            <div className="flex items-center justify-between">
              <strong>独立 / 先发换机补发（{standaloneReshipments.length} 单）</strong>
              <span className="text-xs text-gray-500">未绑定特定退货登记，旧机可另行登记核对</span>
            </div>
            <div className="space-y-2">
              {standaloneReshipments.map(reship => (
                <ReshipmentCard
                  key={reship._id}
                  reship={reship}
                  busy={busy}
                  canGenerateOutbound={mayCreateOutbound}
                  canCancel={mayCancelOrder}
                  onGenerateOutbound={item => void handleGenerateReshipOutbound(item)}
                  onViewOrder={onViewOrder}
                  onViewOutbound={onViewOutbound}
                  onCancelOrder={onCancelOrder}
                />
              ))}
            </div>
          </section>
        )}
      </>}
    </div>
  </Dialog>;
}
