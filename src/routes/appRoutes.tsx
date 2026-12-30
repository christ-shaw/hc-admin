import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  ChartNoAxesCombined,
  BarChart3,
  Building2,
  ClipboardList,
  ReceiptText,
  FileText,
  LayoutDashboard,
  Settings,
  ShoppingCart,
  Smartphone,
  Truck,
  UsersRound,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

function lazyNamed<T extends Record<string, ComponentType<unknown>>>(
  importer: () => Promise<T>,
  name: keyof T,
) {
  return lazy(() => importer().then(module => ({ default: module[name] })));
}

export interface AppRouteMeta {
  path: string;
  label: string;
  Icon: LucideIcon;
  Component: LazyExoticComponent<ComponentType<unknown>>;
  closable: boolean;
}

const Dashboard = lazyNamed(() => import('../pages/Dashboard'), 'Dashboard');
const InboundList = lazyNamed(() => import('../pages/InboundList'), 'InboundList');
const OutboundList = lazyNamed(() => import('../pages/OutboundList'), 'OutboundList');
const Inventory = lazyNamed(() => import('../pages/Inventory'), 'Inventory');
const CustomerReconciliation = lazyNamed(() => import('../components/CustomerReconciliation'), 'CustomerReconciliation');
const RentalTrends = lazyNamed(() => import('../pages/Stats'), 'RentalTrends');
const ModelStats = lazyNamed(() => import('../pages/Stats'), 'ModelStats');
const Logs = lazyNamed(() => import('../pages/Logs'), 'Logs');
const PhoneModels = lazyNamed(() => import('../pages/PhoneModels'), 'PhoneModels');
const Orders = lazyNamed(() => import('../pages/Orders'), 'Orders');
const Customers = lazyNamed(() => import('../pages/Customers'), 'Customers');
const SfExpress = lazyNamed(() => import('../pages/SfShippingWorkspace'), 'SfShippingWorkspace');
const Purchases = lazyNamed(() => import('../pages/Purchases'), 'Purchases');
const PaijitangPurchases = lazyNamed(() => import('../pages/PaijitangPurchases'), 'PaijitangPurchases');
const PaijitangWallet = lazyNamed(() => import('../pages/PaijitangWallet'), 'PaijitangWallet');
const Invoices = lazyNamed(() => import('../pages/Invoices'), 'Invoices');
const ZanchenTransactions = lazyNamed(() => import('../pages/ZanchenTransactions'), 'ZanchenTransactions');
const rrzuEnabled = import.meta.env.VITE_RRZU_FINANCE_ENABLED === '1';
const incomeEnabled = import.meta.env.DEV || import.meta.env.VITE_MOBILE_INCOME_ENABLED === '1';
const Companies = lazyNamed(() => import('../pages/Companies'), 'Companies');
const SettingsPage = lazyNamed(() => import('../pages/Settings'), 'SettingsPage');

export const appRoutes: AppRouteMeta[] = [
  { path: '/', label: '首页', Icon: LayoutDashboard, Component: Dashboard, closable: false },
  { path: '/inbound', label: '入库记录', Icon: ArrowDownCircle, Component: InboundList, closable: true },
  { path: '/outbound', label: '出库记录', Icon: ArrowUpCircle, Component: OutboundList, closable: true },
  { path: '/inventory', label: '库存管理', Icon: Warehouse, Component: Inventory, closable: true },
  { path: '/stats/reconciliation', label: '客户出入库核对', Icon: ClipboardList, Component: CustomerReconciliation, closable: true },
  { path: '/stats/trends', label: '租赁趋势', Icon: BarChart3, Component: RentalTrends, closable: true },
  { path: '/stats/models', label: '手机型号统计', Icon: Smartphone, Component: ModelStats, closable: true },
  { path: '/logs', label: '操作日志', Icon: FileText, Component: Logs, closable: true },
  { path: '/models', label: '型号管理', Icon: Smartphone, Component: PhoneModels, closable: true },
  { path: '/orders', label: '订单管理', Icon: ShoppingCart, Component: Orders, closable: true },
  { path: '/customers', label: '客户管理', Icon: UsersRound, Component: Customers, closable: true },
  { path: '/sf-express', label: '顺丰快递', Icon: Truck, Component: SfExpress, closable: true },
  { path: '/paijitang/purchases', label: '采购记录查询', Icon: ClipboardList, Component: PaijitangPurchases, closable: true },
  { path: '/paijitang/movement', label: '钱包余额', Icon: Wallet, Component: PaijitangWallet, closable: true },
  { path: '/purchases', label: '采购管理', Icon: ClipboardList, Component: Purchases, closable: true },
  { path: '/invoices', label: '开票管理', Icon: FileText, Component: Invoices, closable: true },
  ...(incomeEnabled ? [{
    path: '/finance/mobile-income', label: '收入看板', Icon: ChartNoAxesCombined, closable: true,
    Component: lazyNamed(() => import('../pages/MobileIncomeDashboard'), 'MobileIncomeDashboard'),
  }] : []),
  { path: '/finance/zanchen-transactions', label: '赞晨租金收支', Icon: ReceiptText, Component: ZanchenTransactions, closable: true },
  ...(rrzuEnabled ? [{
    path: '/finance/rrzu-transactions', label: '人人租收支', Icon: ReceiptText, closable: true,
    Component: lazyNamed(() => import('../pages/RrzuFinance'), 'RrzuFinance'),
  }] : []),
  { path: '/companies', label: '公司信息', Icon: Building2, Component: Companies, closable: true },
  { path: '/settings', label: '系统设置', Icon: Settings, Component: SettingsPage, closable: true },
];

const routeMap = new Map(appRoutes.map(route => [route.path, route]));

export function getAppRoute(path: string) {
  const normalized = path !== '/' && path.endsWith('/') ? path.slice(0, -1) : path;
  return routeMap.get(normalized);
}

function route(path: string) {
  return routeMap.get(path)!;
}

export const appNavigation = [
  { label: '工作台', children: [route('/')] },
  { label: '订单履约', children: [route('/orders'), route('/customers'), route('/sf-express')] },
  { label: '仓储库存', children: [route('/inbound'), route('/outbound'), route('/inventory'), route('/models')] },
  { label: '采购', children: [route('/purchases')] },
  { label: '拍机堂', children: [route('/paijitang/movement'), route('/paijitang/purchases')] },
  { label: '财务发票', children: [
    route('/invoices'), ...(incomeEnabled ? [route('/finance/mobile-income')] : []),
    route('/finance/zanchen-transactions'), ...(rrzuEnabled ? [route('/finance/rrzu-transactions')] : []),
    route('/companies'),
  ] },
  { label: '数据与系统', children: [route('/stats/reconciliation'), route('/stats/trends'), route('/stats/models'), route('/logs'), route('/settings')] },
];
