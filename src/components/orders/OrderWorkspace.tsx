import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Columns3 } from 'lucide-react';
import { Popup } from 'tdesign-react';
import { getDictLabel, type OrderRecord } from '../../types';
import { displayOrderAmount, hasUnreceivedPayment } from '../../utils/orderProducts';
import { CopyableText } from '../ui/CopyableText';
import './orders.css';

const views = { compact: '紧凑', standard: '标准', full: '完整字段' } as const;
const optional = { orderType: '类型与属性', quantity: '数量', trackingNumber: '快递单号' };
type View = keyof typeof views;
type Preferences = { view: View; hidden: string[] };
const key = 'hc.ui.orders.columns.v1';

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    if (Object.keys(views).includes(saved.view) && Array.isArray(saved.hidden)) {
      return { view: saved.view, hidden: Object.keys(optional).filter(name => saved.hidden.includes(name)) };
    }
  } catch { /* Use the default when local storage is unavailable. */ }
  return { view: 'compact', hidden: [] };
}

export function useOrderView() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const narrow = width < 920;
  const condensed = !narrow && width < 1360;
  const [preferences, setPreferences] = useState(readPreferences);
  function change(next: Preferences) {
    setPreferences(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Session only. */ }
  }
  const { view, hidden } = preferences;
  return { view, hidden, narrow, condensed, toolbar: (
    <div className="order-view" role="group" aria-label="表格视图">
      {(Object.keys(views) as View[]).map(name =>
        <button type="button" key={name} aria-pressed={view === name} onClick={() => change({ view: name, hidden })}>{views[name]}</button>)}
      {view !== 'full' && <Popup trigger="click" placement="bottom-right" content={
        <fieldset className="grid gap-2 p-2 text-sm">
          <legend>可选列</legend>
          {Object.entries(optional).map(([name, label]) =>
            <label key={name} className="flex items-center gap-2">
              <input type="checkbox" checked={!hidden.includes(name)} onChange={e => change({
                view, hidden: e.target.checked ? hidden.filter(k => k !== name) : [...hidden, name],
              })} />{label}
            </label>)}
        </fieldset>
      }><button type="button" title="列设置" aria-label="列设置"><Columns3 size={15} />{hidden.length || ''}</button></Popup>}
    </div>
  ) };
}

type Cell = { row: OrderRecord };
type Column = { colKey: string; width: number; cell?: (params: Cell) => ReactNode };
export function groupedColumns<T extends Column>(columns: T[], hidden: string[], narrow: boolean, condensed: boolean) {
  const fields = new Map(columns.map(column => [column.colKey, column]));
  const render = (name: string, row: OrderRecord) => fields.get(name)?.cell?.({ row });
  if (narrow) {
    return columns.flatMap((column): T[] => {
      if (column.colKey === 'row-select') return [column];
      if (column.colKey !== 'serialNumber') return [];
      return [{ ...column, title: '订单摘要', width: 228, cell: ({ row }: Cell) => (
        <div className="grid gap-1">
          <div className="flex flex-wrap justify-between"><strong>#{row.serialNumber} · {render('date', row)}</strong>{render('status', row)}</div>
          <CopyableText label="网店订单号" value={row.onlineOrderNumber} />
          <div>{render('customerName', row)}<small>{render('salesChannel', row)} · {render('salesperson', row)}</small></div>
          {!hidden.includes('orderType') && <small>{render('orderType', row)} · {render('orderAttribute', row)} · {render('orderSource', row)}</small>}
          <div>{render('productInfo', row)}</div>
          <strong>{!hidden.includes('quantity') && <>{render('quantity', row)} 台 · </>}{render('amount', row)}</strong>
          {!hidden.includes('trackingNumber') && row.trackingNumber && render('trackingNumber', row)}
          {render('op', row)}
        </div>
      ) }];
    });
  }
  return columns.flatMap((column): T[] => {
    const { colKey } = column;
    if (hidden.includes(colKey)) return [];
    switch (colKey) {
      case 'serialNumber':
        return [{ ...column, title: '订单 / 日期', width: 176, cell: ({ row }: Cell) => <>
          <div className="order-id"><strong>#{row.serialNumber}</strong> <small>{render('date', row)}</small></div>
          <CopyableText label="网店订单号" value={row.onlineOrderNumber} />
          {condensed && !hidden.includes('trackingNumber') && row.trackingNumber && <div>{render('trackingNumber', row)}</div>}
        </> }];
      case 'customerName':
        return [{ ...column, width: 132, title: '客户 / 渠道 · 人员', cell: ({ row }: Cell) => <>
          <strong>{render('customerName', row)}</strong>
          <small>{render('salesChannel', row)} · {render('salesperson', row)}</small>
        </> }];
      case 'orderType':
        if (condensed) return [];
        return [{ ...column, width: 102, title: '类型 / 属性', cell: ({ row }: Cell) => <>
          <div>{render('orderType', row)}</div>
          <small>{render('orderAttribute', row)} · {render('orderSource', row)}</small>
        </> }];
      case 'date': case 'salesChannel': case 'salesperson': case 'orderAttribute': case 'orderSource': case 'onlineOrderNumber':
        return [];
      case 'trackingNumber': return condensed ? [] : [{ ...column, width: 156 }];
      case 'productInfo': return condensed ? [{ ...column, title: '货品 / 订单', width: 144, cell: ({ row }: Cell) =>
        <>{render('productInfo', row)}
          {!hidden.includes('quantity') && <strong>共 {render('quantity', row)} 台</strong>}
          {!hidden.includes('orderType') && <small>{render('orderType', row)} · {render('orderAttribute', row)} · {render('orderSource', row)}</small>}
        </> }] : [{ ...column, width: 136 }];
      case 'quantity': return condensed ? [] : [{ ...column, width: 48, align: 'right' }];
      case 'op': return [{ ...column, width: 132 }];
      case 'status': return [{ ...column, width: 90 }];
      case 'amount': return [{ ...column, width: 110 }];
      default: return [column];
    }
  });
}

export function OrderSplit({ records, current, statuses, needsReturn, onSelect, children }: {
  records: OrderRecord[]; current: OrderRecord; statuses: Record<string, string>;
  needsReturn: (record: OrderRecord) => boolean;
  onSelect: (record: OrderRecord) => void; children: ReactNode;
}) {
  const [keyword, setKeyword] = useState('');
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [current._id]);
  const visible = records.filter(record => [record.serialNumber, record.customerName, record.onlineOrderNumber]
    .some(value => String(value ?? '').toLowerCase().includes(keyword.trim().toLowerCase())));
  return <div className="order-split">
    <aside ref={list} aria-label="本页订单">
      <h3>本页订单 · {visible.length} / {records.length}
        <input type="search" value={keyword} onChange={event => setKeyword(event.target.value)}
          aria-label="筛选本页订单" placeholder="序号、客户、网店订单号" className="mt-2 w-full rounded-md border px-2 py-1 text-sm font-normal" />
      </h3>
      {!visible.length && <p className="p-3 text-sm text-muted">本页无匹配订单</p>}
      {visible.map(record => (
        <button type="button" key={record._id} aria-current={record._id === current._id ? 'true' : undefined}
          onClick={() => onSelect(record)}>
          <strong>#{record.serialNumber}　{record.customerName || '—'}</strong>
          {(!record.cancellationState || record.cancellationState === 'active') && !record.afterSaleReshipCancellationTaskId &&
            <span className="flex gap-2 text-xs font-medium text-red-700">
              {hasUnreceivedPayment(record) && '未收款'} {needsReturn(record) && '未退回'}
            </span>}
          <span>{record.onlineOrderNumber || '—'}</span>
          <span className="flex flex-wrap justify-between gap-1">
            {record.cancellationState === 'cancelled' ? '已撤销' : record.cancellationState === 'cancelling' ? '撤销中' : getDictLabel(statuses, record.status)}
            <b>{displayOrderAmount(record)}</b>
          </span>
        </button>
      ))}
    </aside>
    <div className="order-sheet" key={current._id}>{children}</div>
  </div>;
}
