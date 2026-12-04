import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ConfigProvider, Loading } from 'tdesign-react';
import { Truck } from 'lucide-react';
import { usePermission } from '../hooks/usePermission';
import { getSfWorkspaceAccess } from '../utils/sfWorkspace';

const Orders = lazy(() => import('./SfExpress').then(m => ({ default: m.SfExpress })));
const Direct = lazy(() => import('./DirectShipping').then(m => ({ default: m.DirectShipping })));
type Tab = 'orders' | 'direct';
export function SfShippingWorkspace() {
  const location = useLocation();
  const { pagePermissions, actionPermissions } = usePermission();
  const access = getSfWorkspaceAccess(pagePermissions, actionPermissions);
  const requested = (location.state as { shippingTab?: Tab; filter?: unknown } | null)?.shippingTab;
  const [selected, setSelected] = useState<Tab>(requested === 'direct' || !access.orders ? 'direct' : 'orders');
  const active: Tab = access[selected] ? selected : access.orders ? 'orders' : 'direct';
  const [visited, setVisited] = useState({ orders: active === 'orders', direct: active === 'direct' });
  useEffect(() => {
    if (location.pathname !== '/sf-express') return;
    const state = location.state as { shippingTab?: Tab; filter?: unknown } | null;
    if (state?.filter && access.orders) setSelected('orders');
    else if (state?.shippingTab && access[state.shippingTab]) setSelected(state.shippingTab);
  }, [location.key, location.pathname, location.state, access.orders, access.direct]);
  useEffect(() => { setVisited(previous => ({ ...previous, [active]: true })); }, [active]);
  const tabs = [{ key: 'orders' as const, label: '订单寄件' }, { key: 'direct' as const, label: '直接寄件' }].filter(t => access[t.key]);
  if (!tabs.length) return <p>暂无顺丰寄件访问权限。</p>;
  return <div className="space-y-5">
    <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-800"><Truck size={24} />顺丰快递</h1>
    <div role="tablist" aria-label="寄件类型" className="flex gap-1 border-b border-gray-200">
      {tabs.map((tab, index) => <button key={tab.key} type="button" role="tab" id={`sf-tab-${tab.key}`} aria-selected={active === tab.key}
        aria-controls={`sf-panel-${tab.key}`} tabIndex={active === tab.key ? 0 : -1}
        onClick={() => setSelected(tab.key)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
          if (next < 0) return;
          event.preventDefault(); setSelected(tabs[next].key); document.getElementById(`sf-tab-${tabs[next].key}`)?.focus();
        }} className={`border-b-2 px-5 py-3 text-sm font-medium transition-colors ${active === tab.key ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>{tab.label}</button>)}
    </div>
    {tabs.map(tab => <section key={tab.key} id={`sf-panel-${tab.key}`} role="tabpanel" aria-labelledby={`sf-tab-${tab.key}`} hidden={active !== tab.key}>
      <div id={`sf-portal-${tab.key}`} />
      {(visited[tab.key] || active === tab.key) && <ConfigProvider globalConfig={{ attach: `#sf-portal-${tab.key}` }} notSet>
        <Suspense fallback={<Loading loading text="加载寄件列表..." />}>
          {tab.key === 'orders' ? <Orders embedded /> : <Direct embedded />}
        </Suspense>
      </ConfigProvider>}
    </section>)}
  </div>;
}
