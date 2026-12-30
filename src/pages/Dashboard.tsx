import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  AlertCircle,
  ArrowUpRight,
  Plus,
  ArrowDownCircle,
  ArrowUpCircle,
  Bell,
  Package,
  RefreshCw,
  Smartphone,
  WalletCards,
} from 'lucide-react';
import { getAppRoute } from '../routes/appRoutes';
import { callFunction } from '../lib/cloudbase';
import { OrderRecord } from '../types';
import { formatDate } from '../utils/format';
import { displayOrderAmount } from '../utils/orderProducts';
import { useTabWorkspace } from '../contexts/TabWorkspaceContext';
import { useDashboardMessages } from '../hooks/useDashboardMessages';
import { usePermission } from '../contexts/PermissionContext';
import { PageHeader } from '../components/ui/PageHeader';
import { AnnouncementCenter } from '../components/AnnouncementCenter';

interface QuickStat {
  title: string;
  path: '/inbound' | '/outbound';
  metric: 'totalInbound' | 'totalOutbound' | 'totalPhones' | 'totalOutboundPhones';
  icon: React.ReactNode;
  color: string;
  bgColor: string;
}

type MessageType = 'return' | 'payment';

interface DynamicMessage {
  id: string;
  type: MessageType;
  title: string;
  detail: string;
  owner: string;
  date: string;
  orderId: string;
}

interface ShipmentTrendItem {
  date: string;
  发货数量: number;
  发货台数: number;
}

interface TopShippedModelItem {
  model: string;
  发货台数: number;
}

interface DailyShipmentStats {
  statDate: string;
  startDate: string;
  endDate: string;
  shipmentTrend: ShipmentTrendItem[];
  topShippedModels: TopShippedModelItem[];
  totalInbound: number;
  totalPhones: number;
  totalOutbound: number;
  totalOutboundPhones: number;
}

const DYNAMIC_MESSAGE_DISPLAY_LIMIT = 20;

const RETURN_STATUS_LABELS: Record<string, string> = {
  returned: '产品已退回入库',
  inTransit: '产品运输途中',
  notReturned: '客户未退回',
};

const DEFAULT_STATS: QuickStat[] = [
  {
    title: '入库记录',
    path: '/inbound',
    metric: 'totalInbound',
    icon: <ArrowDownCircle size={24} />,
    color: 'text-success',
    bgColor: 'bg-success/10',
  },
  {
    title: '出库记录',
    path: '/outbound',
    metric: 'totalOutbound',
    icon: <ArrowUpCircle size={24} />,
    color: 'text-danger',
    bgColor: 'bg-danger/10',
  },
  {
    title: '入库手机数',
    path: '/inbound',
    metric: 'totalPhones',
    icon: <Smartphone size={24} />,
    color: 'text-primary',
    bgColor: 'bg-primary/10',
  },
  {
    title: '出库手机数',
    path: '/outbound',
    metric: 'totalOutboundPhones',
    icon: <Package size={24} />,
    color: 'text-warning',
    bgColor: 'bg-warning/10',
  },
];

const getOrderTime = (order: OrderRecord) => {
  const time = order.date || order.createTime?.$date || '';
  return time;
};

const buildOrderLabel = (order: OrderRecord) => {
  const parts = [
    order.customerName,
    order.onlineOrderNumber ? `订单号 ${order.onlineOrderNumber}` : '',
  ].filter(Boolean);
  return parts.join(' · ') || '未命名订单';
};

const getOwnerName = (order: OrderRecord) => order.salesperson || '-';


export function Dashboard() {
  const navigate = useNavigate();
  const [stats, setStats] = useState<DailyShipmentStats | null>(null);
  const [dailyStatsLoading, setDailyStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState(false);
  const statRequest = useRef(0);
  const shipmentTrend = stats?.shipmentTrend ?? [];
  const topShippedModels = stats?.topShippedModels ?? [];
  const { status: permissionStatus, can, canAccessPage } = usePermission();

  const maxShipped = Math.max(1, ...topShippedModels.map(row => row.发货台数));
  const shortcuts = ['/orders', '/sf-express', '/customers', '/inventory', '/inbound', '/outbound', '/invoices']
    .flatMap(path => {
      const route = getAppRoute(path);
      return route && permissionStatus === 'ready' && canAccessPage(path) ? [route] : [];
    });

  const loadDailyShipmentStats = async () => {
    const id = ++statRequest.current;
    setDailyStatsLoading(true);
    setStatsError(false);
    try {
      const result = await callFunction<{ success?: boolean; data?: DailyShipmentStats | null }>('queryDailyShipmentStats');
      if (id !== statRequest.current) return;
      if (!result?.success) throw new Error('统计请求失败');
      setStats(result.data ?? null);
    } catch (err) {
      console.error('获取日切发货统计失败:', err);
      if (id === statRequest.current) setStatsError(true);
    } finally {
      if (id === statRequest.current) setDailyStatsLoading(false);
    }
  };

  useEffect(() => {
    loadDailyShipmentStats();
  }, []);

  const statsRangeText = dailyStatsLoading ? '正在加载统计…' : statsError && !stats ? '统计加载失败' : stats?.startDate && stats.endDate ? `统计区间：${stats.startDate} 至 ${stats.endDate}` : '等待每日 0 点日切统计生成';

  return (
    <div className="dash space-y-4">
      <PageHeader title="工作台" summary={`${new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })} · ${statsRangeText}`}>
        <button disabled={dailyStatsLoading} onClick={loadDailyShipmentStats} className="dashboard-shortcut">
          <RefreshCw size={15} /> 刷新统计
        </button>
        {canAccessPage('/orders') && can('orders:create') && <button className="dashboard-shortcut !bg-primary !text-white"
          onClick={() => navigate('/orders', { state: { createOrder: true } })}><Plus size={16} />新建订单</button>}
      </PageHeader>
      {statsError && <div role="alert" className="flex items-center gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
        统计读取失败{stats && `，当前显示 ${stats.statDate || stats.endDate} 的快照`}
        <button className="underline" onClick={loadDailyShipmentStats}>重试</button>
      </div>}
      {(canAccessPage('/orders') || shortcuts.length > 0) && (
        <aside className="dash-grid">
          {canAccessPage('/orders') && <OrderTasks />}
          {shortcuts.length > 0 && (
            <section className="glass-card quick">
              <h2>快捷操作</h2>
              <div>
                {shortcuts.map(({ path, Icon, label }) => (
                  <button key={path} onClick={() => navigate(path, path === '/invoices' ? { state: { invoiceView: 'pending' } } : undefined)}>
                    <Icon size={18} />{path === '/invoices' ? '待开票处理' : label}<ArrowUpRight size={14} />
                  </button>
                ))}
              </div>
            </section>
          )}
        </aside>
      )}
      <div className="tiles grid grid-cols-2 gap-3 lg:grid-cols-4">
        {DEFAULT_STATS.map(stat => (
          <button key={stat.title} disabled={!canAccessPage(stat.path)} onClick={() => navigate(stat.path)} className="stat-card text-left enabled:hover:border-primary/40">
            <div className="flex items-center justify-between">
              <div>
                <p className="metric-label">{stat.title}</p>
                {stats?.startDate && stats.endDate && <p className="mt-0.5 text-xs text-muted tabular-nums">
                  {stats.startDate.slice(5)} 至 {stats.endDate.slice(5)}
                </p>}
                {dailyStatsLoading ? (
                  <div className="mt-3 h-10 w-24 animate-pulse rounded-md bg-gray-100" />
                ) : (
                  <p className="metric-value text-[26px] font-bold tabular-nums mt-1 text-ink">{stats?.[stat.metric] ?? '—'}
                    {stats?.[stat.metric] != null && <span className="ml-1 text-xs font-normal text-muted">{stat.metric.includes('Phones') ? '台' : '条'}</span>}</p>
                )}
              </div>
              <div className={`metric-icon shrink-0 flex items-center justify-center ${stat.bgColor} ${stat.color}`}>
                {stat.icon}
              </div>
            </div>
            {canAccessPage(stat.path) && <span className="open-list">打开列表 <ArrowUpRight size={13} /></span>}
          </button>
        ))}
      </div>
      <div className="dash-grid">
        <div className="dash-charts">
          <div className="glass-card p-4">
            <div className="mb-4">
              <h2 className="text-lg font-semibold text-gray-800">近 7 日发货统计</h2>
              <div className="flex gap-4 text-xs text-muted mt-2"><span><span className="text-primary">●</span> 发货单数（单）</span><span><span className="text-[#118777]">●</span> 发货台数（台）</span></div>
              <p className="sr-only">{statsRangeText}</p>
            </div>
            {dailyStatsLoading ? (
              <div className="h-52 animate-pulse rounded-lg bg-gray-50" />
            ) : shipmentTrend.length === 0 ? (
              <div className="flex h-52 items-center justify-center text-sm text-muted">{statsError ? "统计加载失败" : "暂无日切发货统计数据"}</div>
            ) : (
              <ResponsiveContainer width="100%" height={175}>
                <BarChart data={shipmentTrend} barGap={4} barCategoryGap="22%" margin={{ left: -16, right: 4, top: 8 }}>
                  <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="#eef2f7" />
                  <XAxis dataKey="date" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis fontSize={12} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={{ borderRadius: 8, borderColor: '#E7EAF0' }} />
                  <Bar dataKey="发货数量" name="发货单数" fill="var(--hc-primary)" maxBarSize={22} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="发货台数" fill="#22b39e" maxBarSize={22} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            )}
            {!!shipmentTrend.length && <details className="text-xs text-muted"><summary className="cursor-pointer">查看每日明细</summary>
              {shipmentTrend.map(item => <p className="mt-1" key={item.date}>{item.date} · {item.发货数量} 单 · {item.发货台数} 台</p>)}</details>}
          </div>

          <div className="glass-card p-4">
            <div className="mb-4">
              <h2 className="text-lg font-semibold text-gray-800">近 7 日发货型号 TOP 5</h2>
              <p className="sr-only">{statsRangeText}</p>
            </div>
            {dailyStatsLoading ? (
              <div className="h-52 animate-pulse rounded-lg bg-gray-50" />
            ) : topShippedModels.length === 0 ? (
              <div className="flex h-52 items-center justify-center text-sm text-muted">{statsError ? "统计加载失败" : "暂无日切发货型号数据"}</div>
            ) : (
              <ol className="models">
                {topShippedModels.map((item, index) => (
                  <li key={item.model}>
                    <span>{String(index + 1).padStart(2, '0')}</span>
                    <strong>{item.model}</strong>
                    <div aria-hidden="true"><i style={{ width: `${100 * item.发货台数 / maxShipped}%` }} /></div>
                    <b>{item.发货台数} <small>台</small></b>
                  </li>
                ))}
              </ol>
            )}
            {!!topShippedModels.length && <details className="text-xs text-muted"><summary className="cursor-pointer">查看型号明细</summary>
              {topShippedModels.map(item => <p key={item.model} className="mt-1 break-all">{item.model} · {item.发货台数} 台</p>)}</details>}
          </div>
        </div>
      </div>
          <section className="glass-card bulletin flex items-center justify-between gap-2 p-4">
            <h2 className="font-semibold text-ink">系统公告</h2>
            <AnnouncementCenter />
          </section>

    </div>
  );
}

function OrderTasks() {
  const navigate = useNavigate();
  const [category, setCategory] = useState<'all' | MessageType>('all');
  const { activePath } = useTabWorkspace();
  const { summary, loading: messagesLoading, error: messagesError, refresh: loadDynamicMessages } = useDashboardMessages(activePath === '/');
  const returnMessages = (summary?.unreturned.orders || [])
    .map((order): DynamicMessage => ({
      id: `${order._id}-return`,
      type: 'return',
      title: '归还状态待处理',
      detail: `${buildOrderLabel(order)} · ${RETURN_STATUS_LABELS[order.returnStatus || ''] || '未填写归还状态'}`,
      owner: getOwnerName(order),
      date: getOrderTime(order),
      orderId: order._id,
    }));

  const paymentMessages = (summary?.unreceived.orders || [])
    .map((order): DynamicMessage => ({
      id: `${order._id}-payment`,
      type: 'payment',
      title: '订单待收款',
      detail: `${buildOrderLabel(order)} · 订单总额 ${displayOrderAmount(order)}`,
      owner: getOwnerName(order),
      date: getOrderTime(order),
      orderId: order._id,
    }));

  const messages = [...returnMessages, ...paymentMessages]
    .filter(message => category === 'all' || message.type === category)
    .sort((a, b) => (new Date(b.date).getTime() || 0) - (new Date(a.date).getTime() || 0))
    .slice(0, DYNAMIC_MESSAGE_DISPLAY_LIMIT);

  const categories = [
    { key: 'all', label: '全部', count: summary && summary.unreturned.total + summary.unreceived.total },
    { key: 'return', label: '退货', count: summary?.unreturned.total },
    { key: 'payment', label: '未收款', count: summary?.unreceived.total },
  ] as const;
  const total = categories.find(item => item.key === category)?.count;
  return (
    <div className="glass-card tasks overflow-hidden">
      <div className="border-b border-gray-100 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800">
              <Bell size={20} className="text-primary" />
              订单待办
            </h2>
          </div>
          <button title="刷新订单待办" aria-label="刷新订单待办" disabled={messagesLoading} onClick={loadDynamicMessages} className="p-1 text-muted">
            <RefreshCw size={16} className={messagesLoading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1">
          {categories.map(({ key, label, count }) => (
            <button key={key} aria-pressed={category === key} onClick={() => setCategory(key)}
              className={`rounded-lg px-2 py-1 text-xs ${category === key ? 'bg-blue-50 text-primary' : 'text-muted hover:bg-gray-50'}`}>
              {label} <span className="tabular-nums">{count ?? '—'}</span>
            </button>
          ))}
        </div>
      </div>

      {total != null && <p className="task-summary">共 {total} 项{total > messages.length && `，展示最近 ${messages.length} 项`}。同单可有多项提醒，历史订单筛选范围可能不同。</p>}
      {messagesError && (
        <div role="alert" className="px-4 pt-3 text-sm text-red-600">
          {messagesError}{summary ? '（当前显示上次结果）' : ''}
        </div>
      )}
      <div className="task-list min-h-24 overflow-y-auto">
        {messagesLoading && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-muted">正在加载动态消息...</div>
        ) : messagesError && !summary ? (
          <div className="flex h-full items-center justify-center text-sm text-muted">暂时无法获取动态消息</div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted">
            <Bell size={28} />
            暂无需要跟进的订单
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {messages.map(message => (
              <button key={message.id} onClick={() => navigate('/orders', {
                state: { filter: { orderId: message.orderId }, focusOrderId: message.orderId },
              })}
                className="flex w-full items-center gap-2.5 bg-white px-1 py-3 text-left hover:bg-primary/5"
              >
                <div className={`mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg ${
                  message.type === 'return' ? 'bg-orange-50 text-orange-600' : 'bg-red-50 text-red-600'
                }`}>
                  {message.type === 'return' ? <AlertCircle size={16} /> : <WalletCards size={16} />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-medium text-gray-800">{message.title}</p>
                    <span className="flex-shrink-0 text-xs tabular-nums text-muted">{formatDate(message.date, false)}</span>
                  </div>
                  <div className="mt-1 flex min-w-0 items-center gap-2">
                    <span title={message.owner} className="max-w-[40%] truncate rounded-md bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                      责任人 {message.owner}
                    </span>
                    <p title={message.detail} className="min-w-0 flex-1 break-all text-sm text-muted">{message.detail}</p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
      <button className="w-full border-t border-line py-2 text-sm text-primary" onClick={() => navigate('/orders', {
        state: { filter: category === 'all' ? {} : { abnormalStatus: category === 'return' ? 'unreturned' : 'unreceived' } },
      })}>查看{category === 'all' ? '全部' : category === 'return' ? '未退回' : '未收款'}订单</button>
    </div>
  );

}
