import { useState, useEffect, useRef } from 'react';
import { Dropdown, Layout as TLayout, MessagePlugin } from 'tdesign-react';
import {
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  User,
  ChevronDown,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { getCurrentUser, signOut, callFunction } from '../lib/cloudbase';
import { usePermission } from '../contexts/PermissionContext';
import { appNavigation } from '../routes/appRoutes';
import { useTabWorkspace } from '../contexts/TabWorkspaceContext';

const { Header, Content, Aside } = TLayout;

function getUserDisplayName(user: { id?: string; user_metadata?: { username?: string; nickName?: string } } | null) {
  return user?.user_metadata?.nickName || user?.user_metadata?.username || user?.id?.slice(0, 8) || '';
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const {
    tabs,
    activePath,
    openTab,
    closeTab,
    closeOtherTabs,
    closeRightTabs,
    closeAllTabs,
    isTabDirty,
  } = useTabWorkspace();
  const { status: permissionStatus, canInitialize, canAccessPage } = usePermission();
  const [collapsed, setCollapsed] = useState(false);
  const sidebarToggleLabel = collapsed ? '展开侧边栏' : '收起侧边栏';
  const activeTabButton = useRef<HTMLButtonElement>(null);
  const [currentUser, setCurrentUser] = useState<{ id?: string; user_metadata?: { username?: string; nickName?: string } } | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const [tabMenu, setTabMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const currentUserName = getUserDisplayName(currentUser);

  useEffect(() => {
    getCurrentUser().then(user => {
      if (user) setCurrentUser(user);
    });
  }, []);

  const canViewInvoices = permissionStatus === 'ready' && canAccessPage('/invoices');
  useEffect(() => {
    setPendingCount(0);
    if (!canViewInvoices) return;
    let active = true;
    let sequence = 0;
    const refresh = async () => {
      const id = ++sequence;
      try {
        const result = await callFunction<{ success?: boolean; total: number }>('countPendingInvoices');
        if (active && id === sequence) setPendingCount(result?.success && Number.isInteger(result.total) ? result.total : 0);
      } catch {
        if (active && id === sequence) setPendingCount(0);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    return () => { active = false; window.clearInterval(timer); };
  }, [canViewInvoices]);

  useEffect(() => {
    activeTabButton.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePath]);

  const handleLogout = async () => {
    const dirty = tabs.filter(tab => isTabDirty(tab.path)).map(tab => tab.title);
    if (dirty.length && !window.confirm(`以下页面有未保存的修改：${dirty.join('、')}。确认放弃并退出登录？`)) return;
    await signOut();
    MessagePlugin.success('已退出登录');
    navigate('/login', { replace: true });
  };

  const visibleGroups = appNavigation.map(group => ({
    ...group,
    children: group.children.filter(({ path }) => permissionStatus === 'uninitialized'
      ? canInitialize && path === '/settings'
      : permissionStatus === 'ready' && canAccessPage(path)),
  })).filter(group => group.children.length);

  useEffect(() => {
    if (!tabMenu) return;
    menuBox.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const closeMenu = () => setTabMenu(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMenu();
      menuTrigger.current?.focus();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('click', closeMenu);
    window.addEventListener('resize', closeMenu);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, [tabMenu]);

  return (
    <TLayout className="h-screen">
      {/* 侧边栏 */}
      <Aside
        className="!bg-white border-r border-line"
        width={collapsed ? '64px' : '216px'}
      >
        <div className="flex flex-col h-full">
          {/* Logo */}
          <div className="flex items-center gap-3 px-4 h-[50px] shrink-0 border-b border-line">
            <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center flex-shrink-0">
              <Package size={18} className="text-white" />
            </div>
            {!collapsed && (
              <span className="text-ink font-semibold text-base whitespace-nowrap">
                租赁综合管理
              </span>
            )}
          </div>

          {/* 导航列表 */}
          <nav aria-label="业务导航" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            {visibleGroups.map(group => (
              <section key={group.label} aria-label={group.label} className="mt-3">
                {collapsed ? <hr className="mx-3 mb-2 border-line" /> :
                  <h2 className="mb-1 px-3 text-[11px] font-medium text-muted">{group.label}</h2>}
                {group.children.map(({ path, label, Icon }) => (
                  <button key={path} type="button" onClick={() => openTab(path, path === '/invoices' ? { state: { invoiceView: 'all' } } : undefined)}
                    aria-current={activePath === path ? 'page' : undefined}
                    title={collapsed ? label : undefined} aria-label={label}
                    className={`sidebar-item ${activePath === path ? 'sidebar-item-active' : ''} ${collapsed ? 'justify-center' : ''}`}>
                    <Icon size={17} />
                    {!collapsed && <span className="grow text-left">{label}</span>}
                    {!collapsed && path === '/invoices' && pendingCount > 0 && (
                      <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums ${
                        activePath === path ? 'bg-white/20 text-white' : 'bg-[#EBF2FF] text-primary'
                      }`}>{pendingCount}</span>
                    )}
                  </button>
                ))}
              </section>
            ))}
          </nav>
        </div>
      </Aside>

      <TLayout className="min-h-0 min-w-0">
        {/* 顶栏 */}
        <Header className="!bg-white border-b border-line !h-[50px] shrink-0 flex min-w-0 items-center gap-2 px-3">
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="text-gray-500 hover:text-primary"
            title={sidebarToggleLabel}
            aria-label={sidebarToggleLabel}
          >
            {collapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
          </button>

          <span className="h-5 border-l border-line" />
          <div className="workspace-tabs-scroll flex h-full min-w-0 flex-1 items-stretch gap-1 overflow-x-auto">
            {tabs.map(tab => {
              const isActive = activePath === tab.path;
              return (
                <div key={tab.path} className={`relative flex h-full shrink-0 items-center text-sm transition-colors ${isActive
                  ? 'bg-[#F2F7FF] font-medium text-primary' : 'text-muted hover:bg-[#F5F8FD] hover:text-ink'}`}>
                  <button type="button" ref={isActive ? activeTabButton : undefined}
                    className="flex h-full items-center gap-2 pl-3 pr-2"
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={tab.title + (isTabDirty(tab.path) ? '，未保存' : '')}
                    onClick={() => openTab(tab.path)}
                    onKeyDown={event => {
                      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                      event.preventDefault();
                      menuTrigger.current = event.currentTarget;
                      const rect = event.currentTarget.getBoundingClientRect();
                      setTabMenu({ path: tab.path, x: rect.left, y: rect.bottom });
                    }}
                    onContextMenu={event => {
                      event.preventDefault();
                      menuTrigger.current = event.currentTarget;
                      setTabMenu({ path: tab.path, x: event.clientX, y: event.clientY });
                    }}>
                    {isTabDirty(tab.path) && <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />}
                    {tab.title}
                  </button>
                  {tab.closable && <button type="button" aria-label={`关闭${tab.title}`}
                    onClick={() => closeTab(tab.path)}
                    className={`mr-1.5 rounded p-1 transition-colors ${isActive
                      ? 'text-primary/70 hover:bg-primary/10 hover:text-primary'
                      : 'text-muted hover:bg-gray-200/80 hover:text-ink'}`}>
                    <X size={13} />
                  </button>}
                  {isActive && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-primary" />}
                </div>
              );
            })}
          </div>
          {canViewInvoices && pendingCount > 0 && (
            <button className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs text-primary"
              onClick={() => openTab('/invoices', { state: { invoiceView: 'all' } })} title="打开全部开票申请" aria-label={`待开票 ${pendingCount} 条，打开全部开票申请`}>
              <Receipt size={15} /> 待开票 {pendingCount}
            </button>
          )}
          <Dropdown trigger="click" options={[{ content: '退出登录', value: 'logout' }]} onClick={handleLogout}>
            <button aria-label="用户菜单" className="flex shrink-0 items-center gap-2 px-2 text-sm text-ink">
              <User size={18} className="rounded bg-blue-50 p-0.5 text-primary" />
              <span className="max-w-28 truncate">{currentUserName || '用户'}</span><ChevronDown size={14} />
            </button>
          </Dropdown>
        </Header>

        {tabMenu && (
          <div
            ref={menuBox} className="fixed z-[6000] min-w-[132px] rounded-lg border border-gray-200 bg-white py-1 text-sm shadow-xl"
            style={{ left: Math.min(tabMenu.x, window.innerWidth - 150), top: Math.min(tabMenu.y, window.innerHeight - 170) }}
            onClick={event => event.stopPropagation()}
          >
            <button className="w-full px-4 py-2 text-left hover:bg-gray-50 disabled:text-gray-300" disabled={!tabs.find(tab => tab.path === tabMenu.path)?.closable} onClick={() => { closeTab(tabMenu.path); setTabMenu(null); }}>关闭</button>
            <button className="w-full px-4 py-2 text-left hover:bg-gray-50" onClick={() => { closeOtherTabs(tabMenu.path); setTabMenu(null); }}>关闭其他</button>
            <button className="w-full px-4 py-2 text-left hover:bg-gray-50" onClick={() => { closeRightTabs(tabMenu.path); setTabMenu(null); }}>关闭右侧</button>
            <button className="w-full px-4 py-2 text-left hover:bg-gray-50" onClick={() => { closeAllTabs(); setTabMenu(null); }}>关闭全部</button>
          </div>
        )}

        {/* 各标签页拥有独立滚动容器，切换时保持滚动位置 */}
        <Content className="!bg-canvas min-h-0 min-w-0 flex-1 overflow-hidden">
          {children}
        </Content>
      </TLayout>
    </TLayout>
  );
}
