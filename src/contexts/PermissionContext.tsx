import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getSfWorkspaceAccess } from '../utils/sfWorkspace';
import { canAccessCustomerPage } from '../utils/customerPermissions';
import {
  callFunction,
  getCurrentPermissionUserPayload,
  onAuthExpired,
  offAuthExpired,
  onAuthStateChanged,
  offAuthStateChanged,
} from '../lib/cloudbase';

export type PermissionStatus =
  | 'loading'
  | 'ready'
  | 'uninitialized'
  | 'unassigned'
  | 'forbidden'
  | 'error';

interface RolePermissionData {
  roleId: string;
  roleName: string;
  roleCode?: string;
  pagePermissions?: string[];
  actionPermissions?: string[];
}

interface GetUserRoleResult {
  success?: boolean;
  initialized?: boolean;
  status?: PermissionStatus;
  data?: RolePermissionData | null;
  canInitialize?: boolean;
  code?: string;
  errMsg?: string;
}

interface PermissionContextType {
  status: PermissionStatus;
  initialized: boolean;
  canInitialize: boolean;
  roleId: string | null;
  roleName: string | null;
  roleCode: string | null;
  pagePermissions: string[];
  actionPermissions: string[];
  errorMessage: string;
  canAccessPage: (path: string) => boolean;
  can: (permission: string) => boolean;
  refreshPermissions: () => Promise<boolean>;
}

const PermissionContext = createContext<PermissionContextType | null>(null);

function normalizePath(path: string) {
  if (!path || path === '/') return '/';
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

function unique(values: unknown) {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values.filter(Boolean).map(String)));
}

function getStatusMessage(status: PermissionStatus, fallback?: string) {
  if (fallback) return fallback;
  if (status === 'uninitialized') return '权限系统尚未初始化';
  if (status === 'unassigned') return '当前用户未分配角色，请联系管理员';
  if (status === 'forbidden') return '当前用户无权访问系统';
  if (status === 'error') return '权限加载失败，请稍后重试';
  return '';
}

export function PermissionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<PermissionStatus>('loading');
  const [initialized, setInitialized] = useState(false);
  const [canInitialize, setCanInitialize] = useState(false);
  const [roleId, setRoleId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState<string | null>(null);
  const [roleCode, setRoleCode] = useState<string | null>(null);
  const [pagePermissions, setPagePermissions] = useState<string[]>([]);
  const [actionPermissions, setActionPermissions] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  const refreshRequestRef = useRef(0);

  const clearPermissions = useCallback(() => {
    setInitialized(false);
    setCanInitialize(false);
    setRoleId(null);
    setRoleName(null);
    setRoleCode(null);
    setPagePermissions([]);
    setActionPermissions([]);
  }, []);

  const refreshPermissions = useCallback(async () => {
    const requestId = ++refreshRequestRef.current;
    setStatus('loading');
    try {
      const currentUser = await getCurrentPermissionUserPayload().catch(() => null);
      if (requestId !== refreshRequestRef.current) return false;
      if (!currentUser) {
        clearPermissions();
        setErrorMessage('请先登录');
        setStatus('forbidden');
        return false;
      }
      const result = await callFunction<GetUserRoleResult>('getUserRole', { currentUser });
      if (requestId !== refreshRequestRef.current) return false;
      const nextStatus = result.status || (result.success ? 'ready' : 'error');
      const data = result.data || null;

      setInitialized(!!result.initialized);
      setCanInitialize(!!result.canInitialize);
      setRoleId(data?.roleId || null);
      setRoleName(data?.roleName || null);
      setRoleCode(data?.roleCode || null);
      setPagePermissions(unique(data?.pagePermissions));
      setActionPermissions(unique(data?.actionPermissions));
      setErrorMessage(getStatusMessage(nextStatus, result.errMsg));
      setStatus(nextStatus);
      return nextStatus !== 'error' && result.code !== 'LOGIN_REQUIRED';
    } catch (error) {
      if (requestId !== refreshRequestRef.current) return false;
      clearPermissions();
      setErrorMessage(error instanceof Error ? error.message : '权限加载失败，请稍后重试');
      setStatus('error');
      return false;
    }
  }, [clearPermissions]);

  useEffect(() => {
    refreshPermissions();
  }, [refreshPermissions]);

  useEffect(() => {
    const handleAuthStateChanged = () => {
      refreshPermissions();
    };
    const handleAuthExpired = () => {
      // 作废未完成的权限查询，避免退出后再次用失效会话请求权限。
      refreshRequestRef.current += 1;
      clearPermissions();
      setErrorMessage('请先登录');
      setStatus('forbidden');
    };
    onAuthStateChanged(handleAuthStateChanged);
    onAuthExpired(handleAuthExpired);
    return () => {
      offAuthStateChanged(handleAuthStateChanged);
      offAuthExpired(handleAuthExpired);
    };
  }, [clearPermissions, refreshPermissions]);

  const canAccessPage = useCallback((path: string) => {
    const normalizedPath = normalizePath(path);
    if (normalizedPath === '/finance/mobile-income') {
      return actionPermissions.includes('*') ||
        (pagePermissions.includes(normalizedPath) && actionPermissions.includes('mobileIncome:read'));
    }
    if (normalizedPath === '/finance/rrzu-transactions') {
      return actionPermissions.includes('*') ||
        (pagePermissions.includes(normalizedPath) && actionPermissions.includes('rrzu:read'));
    }
    if (normalizedPath === '/finance/zanchen-transactions') {
      return actionPermissions.includes('*') ||
        (pagePermissions.includes(normalizedPath) && actionPermissions.includes('zanchen:read'));
    }
    if (normalizedPath === '/stats/reconciliation') {
      return pagePermissions.includes('/stats') && (pagePermissions.includes('/orders') ||
        actionPermissions.includes('orders:read') || actionPermissions.includes('*'));
    }
    if (normalizedPath === '/stats/trends' || normalizedPath === '/stats/models') {
      return pagePermissions.includes('/stats');
    }
    // 采购页沿用订单域权限作为存量角色的兼容回退；新角色可单独配置 /purchases。
    if (normalizedPath === '/paijitang/purchases') {
      return actionPermissions.includes('*') || pagePermissions.includes('/paijitang/movement');
    }
    if (normalizedPath === '/paijitang/movement') {
      return actionPermissions.includes('*') || pagePermissions.includes('/paijitang/movement') || pagePermissions.includes('/paijitang/balance');
    }
    if (normalizedPath === '/purchases') {
      return pagePermissions.includes('/purchases') || pagePermissions.includes('/orders');
    }
    // 顺丰工作台沿用订单域权限，避免存量角色需要重新配置。
    if (normalizedPath === '/direct-shipping') {
      return actionPermissions.includes('*') || (pagePermissions.includes('/direct-shipping') && actionPermissions.includes('directSf:read'));
    }
    if (normalizedPath === '/sf-express') {
      const access = getSfWorkspaceAccess(pagePermissions, actionPermissions);
      return access.orders || access.direct;
    }
    if (normalizedPath === '/customers') {
      return canAccessCustomerPage(pagePermissions, actionPermissions);
    }
    return pagePermissions.includes(normalizedPath);
  }, [pagePermissions, actionPermissions]);

  const can = useCallback((permission: string) => {
    return actionPermissions.includes('*') || actionPermissions.includes(permission);
  }, [actionPermissions]);

  const value = useMemo<PermissionContextType>(() => ({
    status,
    initialized,
    canInitialize,
    roleId,
    roleName,
    roleCode,
    pagePermissions,
    actionPermissions,
    errorMessage,
    canAccessPage,
    can,
    refreshPermissions,
  }), [
    status,
    initialized,
    canInitialize,
    roleId,
    roleName,
    roleCode,
    pagePermissions,
    actionPermissions,
    errorMessage,
    canAccessPage,
    can,
    refreshPermissions,
  ]);

  return (
    <PermissionContext.Provider value={value}>
      {children}
    </PermissionContext.Provider>
  );
}

export function usePermission() {
  const context = useContext(PermissionContext);
  if (!context) {
    throw new Error('usePermission must be used within PermissionProvider');
  }
  return context;
}
