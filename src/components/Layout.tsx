import { useState, useEffect, useRef } from 'react';
import { Dropdown, Layout as TLayout, MessagePlugin } from 'tdesign-react';
import {
  Layers,
  Menu,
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

import { startVisiblePolling } from '../utils/visiblePolling';
import { JumpMenu } from './ui/JumpMenu';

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
  const [collapsePreference, setCollapsePreference] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem('hc.ui.sidebar.collapsed');
      if (saved !== null) return saved === 'true';
    } catch { /* Storage may be disabled. */ }
    return null;
  });
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 1280px)').matches);
  const collapsed = collapsePreference ?? compact;
  function toggleSidebar() {
    if (mobile) return setOpen(!open);
    try { localStorage.setItem('hc.ui.sidebar.collapsed', String(!collapsed)); } catch { /* Session only. */ }
    setCollapsePreference(!collapsed);
  }
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 799px)').matches);
  const [open, setOpen] = useState(false);
  const slim = !mobile && collapsed;
  const menuRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 799px)');
    const compactMedia = window.matchMedia('(max-width: 1280px)');
    const resize = () => {
      setCompact(compactMedia.matches);
      setMobile(media.matches);
      setOpen(false);
    };
    media.addEventListener('change', resize);
    compactMedia.addEventListener('change', resize);
    return () => {
      media.removeEventListener('change', resize);
      compactMedia.removeEventListener('change', resize);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const trigger = menuRef.current;
    const workspace = trigger?.closest<HTMLElement>('.hc-workspace');
    if (workspace) workspace.inert = true;
    const nav = navRef.current;
    const current = nav?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    (current ?? nav?.querySelector('button'))?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      if (workspace) workspace.inert = false;
      trigger?.focus();
    };
  }, [open]);

  function openPage(path: string) {
    setOpen(false);
    openTab(path, path === '/invoices' ? { state: { invoiceView: 'all' } } : undefined);
  }

  const sidebarToggleLabel = (mobile ? !open : collapsed) ? '展开侧边栏' : '收起侧边栏';
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeTabButton = useRef<HTMLButtonElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const observe = (el: HTMLElement | null, horizontal: boolean) => {
      if (!el) return;
      const update = () => {
        const pos = horizontal ? el.scrollLeft : el.scrollTop;
        const end = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
        if (horizontal) setOverflowing(end > 1);
        el.classList.toggle('fade-start', pos > 1);
        el.classList.toggle('fade-end', end - pos > 1);
      };
      const observer = new ResizeObserver(() => {
        // 窗口、侧栏或右侧工具宽度变化后，仍可看到当前标签和关闭按钮。
        if (horizontal) activeTabButton.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        update();
      });
      observer.observe(el);
      Array.from(el.children).forEach(child => observer.observe(child));
      el.addEventListener('scroll', update, { passive: true });
      update();
      return () => {
        observer.disconnect();
        el.removeEventListener('scroll', update);
      };
    };
    const stopNav = observe(navRef.current, false);
    const stopTabs = observe(tabsRef.current, true);
    return () => { stopNav?.(); stopTabs?.(); };
  }, [tabs, collapsed, mobile, permissionStatus, open]);

  const [currentUser, setCurrentUser] = useState<{ id?: string; user_metadata?: { username?: string; nickName?: string } } | null>(null);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [invoiceStatus, setInvoiceStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const refreshInvoices = useRef<() => void>();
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
    setPendingCount(null);
    setInvoiceStatus('loading');
    if (!canViewInvoices) return;
    let active = true;
    let sequence = 0;
    const refresh = async () => {
      const id = ++sequence;
      setInvoiceStatus('loading');
      try {
        const result = await callFunction<{ success?: boolean; total: number }>('countPendingInvoices');
        if (!active || id !== sequence) return;
        if (!result?.success || !Number.isInteger(result.total) || result.total < 0) {
          setInvoiceStatus('failed');
          return;
        }
        setPendingCount(result.total);
        setInvoiceStatus('ready');
      } catch {
        if (active && id === sequence) setInvoiceStatus('failed');
      }
    };
    refreshInvoices.current = refresh;
    const stop = startVisiblePolling(refresh);
    window.addEventListener('hc:invoices-changed', refresh);
    return () => { active = false; refreshInvoices.current = undefined; stop(); window.removeEventListener('hc:invoices-changed', refresh); };
  }, [canViewInvoices]);

  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    activeTabButton.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePath, slim, permissionStatus, tabs.length]);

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
    <TLayout className={`hc-shell h-screen ${open ? 'nav-open' : ''} ${slim ? 'nav-slim' : ''}`}>
      {open && <button className="nav-dismiss" aria-label="收起侧边栏" onClick={() => setOpen(false)} />}
      {/* 侧边栏 */}
      <Aside
        className="hc-rail"
        width={slim ? '60px' : '200px'}
      >
        <div className="flex flex-col h-full">
          {/* Logo */}
          <div className="hc-logo">
            <div className="symbol">
              <Layers size={22} className="text-white" />
            </div>
            {!slim && (
              <span className="text-ink font-semibold text-base whitespace-nowrap">
                租赁综合管理
              </span>
            )}
          </div>

          {/* 导航列表 */}
          <nav ref={navRef} id="hc-navigation" aria-label="业务导航" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
            {visibleGroups.map(group => (
              <section key={group.label} aria-label={group.label} className="mt-3">
                {slim ? <hr className="mx-3 mb-2 border-line" /> :
                  <h2 className="mb-1 px-3 text-[11px] font-medium text-muted">{group.label}</h2>}
                {group.children.map(({ path, label, Icon }) => (
                  <button key={path} type="button" onClick={() => openPage(path)}
                    aria-current={activePath === path ? 'page' : undefined}
                    title={slim ? label : undefined} aria-label={label}
                    className={`sidebar-item ${activePath === path ? 'sidebar-item-active' : ''} ${slim ? 'justify-center' : ''}`}>
                    <Icon size={17} />
                    {!slim && <span className="grow text-left">{label}</span>}
                    {!slim && path === '/invoices' && invoiceStatus === 'ready' && (pendingCount ?? 0) > 0 && (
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

      <TLayout className="hc-workspace min-h-0 min-w-0">
        {/* 顶栏 */}
        <Header className="hc-top !bg-white border-b border-line !h-[48px] shrink-0 flex min-w-0 items-center gap-2 px-3">
          <button
            ref={menuRef}
            aria-expanded={mobile ? open : !collapsed}
            aria-controls="hc-navigation"
            onClick={toggleSidebar}
            className="text-gray-500 hover:text-primary"
            title={sidebarToggleLabel}
            aria-label={sidebarToggleLabel}
          >
            {mobile ? <Menu size={20} /> : slim ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
          </button>

          <span className="h-5 border-l border-line" />
          <div ref={tabsRef} className="workspace-tabs-scroll flex h-full min-w-0 flex-1 items-stretch gap-1 overflow-x-auto">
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
                  {tab.closable && <button type="button" title={`关闭${tab.title}`} aria-label={`关闭${tab.title}`}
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
          {overflowing && <Dropdown trigger="click" placement="bottom-right" maxHeight={360}
            options={tabs.map(tab => ({
              value: tab.path,
              content: <span className={tab.path === activePath ? 'font-semibold text-primary' : ''}>
                {tab.title}{isTabDirty(tab.path) ? ' · 未保存' : ''}
              </span>,
            }))}
            onClick={option => openTab(String(option.value))}>
            <button className="flex h-8 w-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-blue-50"
              aria-label="已打开的标签页" title="已打开的标签页"><ChevronDown size={16} /></button>
          </Dropdown>}
          <JumpMenu groups={visibleGroups} go={openPage} disabled={open || !!tabMenu} />
          {canViewInvoices && (invoiceStatus === 'failed' ? (
            <button className="invoice-chip invoice-stale shrink-0 rounded-lg" onClick={() => refreshInvoices.current?.()}
              title="待开票数量读取失败，点击重试">
              <Receipt size={15} />待开票{pendingCount === null ? '读取失败' : `上次 ${pendingCount} 条`} · 重试
            </button>
          ) : (
            <button className="invoice-chip shrink-0 rounded-lg bg-blue-50" aria-busy={invoiceStatus === 'loading'}
              onClick={() => openTab('/invoices', { state: { invoiceView: 'pending' } })} title="打开待开票申请">
              <Receipt size={15} />待开票 {pendingCount ?? '加载中'}{pendingCount !== null && invoiceStatus === 'loading' && '…'}
            </button>
          ))}
          <Dropdown trigger="click" options={[{ content: '退出登录', value: 'logout' }]} onClick={handleLogout}>
            <button aria-label="用户菜单" className="flex shrink-0 items-center gap-2 px-2 text-sm text-ink">
              <User size={28} className="rounded-full bg-blue-50 p-1.5 text-primary" />
              <span className="user-name max-w-28 truncate">{currentUserName || '用户'}</span><ChevronDown size={14} />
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
