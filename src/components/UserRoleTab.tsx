import { LoadError } from './ui/LoadError';
import { useEffect, useMemo, useState } from 'react';
import { Button, Dialog, Input, MessagePlugin, Select, Table } from 'tdesign-react';
import { Edit2, Plus, RefreshCw, Trash2, UserCog } from 'lucide-react';
import { callFunction } from '../lib/cloudbase';

interface RoleRecord {
  _id: string;
  name: string;
}

interface UserRoleRecord {
  _id?: string;
  userId: string;
  openid?: string;
  identityType?: string;
  platforms?: string[];
  username?: string;
  nickName?: string;
  email?: string;
  phone?: string;
  roleId?: string;
  roleName?: string;
  roleCode?: string;
  assigned?: boolean;
}

interface ManageUserRolesResult {
  success: boolean;
  data?: UserRoleRecord[];
  errMsg?: string;
  total?: number;
  createdUsers?: number;
  assignedRoles?: number;
}

interface ManageRolesResult {
  success: boolean;
  data?: RoleRecord[];
  errMsg?: string;
}

const EMPTY_USER_FORM = {
  userId: '',
  username: '',
  nickName: '',
  email: '',
  phone: '',
};

interface DirectoryEntry {
  userId: string;
  username: string;
  nickName: string;
  version: string;
  change: 'same' | 'create' | 'update';
  before?: { username: string; nickName: string };
}

interface DirectoryResult {
  success: boolean;
  data?: DirectoryEntry[];
  conflicts?: number;
  created?: number;
  updated?: number;
  errMsg?: string;
}

function isMini(user: UserRoleRecord) {
  return user.identityType === 'wechat_openid' || !!user.openid || user.platforms?.includes('miniapp') === true;
}

function DirectoryDialog({ onClose, onSynced }: { onClose: () => void; onSynced: () => void }) {
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [conflicts, setConflicts] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    callFunction<DirectoryResult>('manageUserRoles', { data: { action: 'directory' } })
      .then(result => {
        if (!active) return;
        if (!result.success) setError(result.errMsg || '读取用户目录失败');
        else {
          setEntries(result.data || []);
          setConflicts(result.conflicts || 0);
        }
      })
      .catch(() => { if (active) setError('无法读取 CloudBase 用户目录，请重新打开后再试。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const visible = entries.filter(u => [u.username, u.nickName, u.before?.username, u.before?.nickName]
    .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const updates = visible.filter(u => u.change === 'update').map(u => u.userId);
  const chosen = entries.filter(u => selected.includes(u.userId));
  const newCount = chosen.filter(u => u.change === 'create').length;
  const sync = async () => {
    if (!chosen.length || saving || error) return;
    setSaving(true);
    try {
      const result = await callFunction<DirectoryResult>('manageUserRoles', {
        data: { action: 'syncUsers', confirmed: true, selected: chosen.map(({ userId, version }) => ({ userId, version })) },
      });
      if (!result.success) {
        setError(result.errMsg || '同步失败，请重新打开目录核对。');
        return;
      }
      MessagePlugin.success(`新增 ${result.created || 0} 个后台用户，更新 ${result.updated || 0} 个用户资料`);
      onSynced();
    } catch {
      setError('同步结果未确认，请刷新用户列表并重新核对。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog visible header="CloudBase 用户目录" width="min(680px, 94vw)"
      onClose={() => { if (!saving) onClose(); }} onConfirm={sync}
      confirmBtn={{ content: `同步所选（${chosen.length}）`, loading: saving, disabled: !chosen.length || !!error }}>
      <div className="space-y-4">
        <p className="text-sm text-gray-600">仅同步用户名和昵称，保留已有角色和联系方式。新增用户默认未分配角色。</p>
        <Input value={query} onChange={value => setQuery(String(value))} clearable placeholder="搜索用户名或昵称，支持原名称" />
        <div className="flex items-center justify-between gap-2">
          <span>匹配 {visible.length} 个账号</span>
          <Button size="small" variant="outline" disabled={!updates.length || saving || !!error}
            onClick={() => setSelected(prev => Array.from(new Set([...prev, ...updates])).slice(0, 50))}>
            选择已变更资料（{updates.length}）
          </Button>
        </div>
        {loading && <p role="status">正在读取用户目录…</p>}
        {error && <p role="alert" className="text-red-500">{error}</p>}
        {!!conflicts && <p>已跳过 {conflicts} 个身份冲突的账号，请先核对。</p>}
        {!loading && !error && !visible.length && <p>没有匹配的启用账号</p>}
        <div style={{ maxHeight: '40vh', overflowY: 'auto' }}>
          {visible.map(u => {
            const checked = selected.includes(u.userId);
            const disabled = saving || !!error || u.change === 'same' || (!checked && selected.length >= 50);
            return (
              <label key={u.userId} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 4px',
                borderBottom: '1px solid var(--td-component-stroke, #e7e7e7)', cursor: disabled ? 'default' : 'pointer' }}>
                <input type="checkbox" checked={checked} disabled={disabled} aria-label={u.username}
                  onChange={() => setSelected(prev => checked ? prev.filter(id => id !== u.userId) : [...prev, u.userId])} />
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong>{u.username}</strong> · {u.nickName || '无昵称'}
                  <span className="text-xs text-gray-500">　UID 尾号 {u.userId.slice(-6)}</span>
                  {u.change === 'update' && <span className="block text-xs text-gray-500">
                    HC 原资料　{u.before?.username || '无用户名'} · {u.before?.nickName || '无昵称'}
                  </span>}
                </span>
                <span style={{ color: u.change === 'same' ? '#727b89' : 'var(--td-brand-color)' }}>
                  {{ create: '待新增', update: '资料变更', same: '已同步' }[u.change]}
                </span>
              </label>
            );
          })}
        </div>
        <div className="flex items-center justify-between">
          <span>已选新增 {newCount} 个，更新 {chosen.length - newCount} 个（每次最多 50 个）</span>
          <Button variant="text" size="small" disabled={!chosen.length || saving} onClick={() => setSelected([])}>清空选择</Button>
        </div>
      </div>
    </Dialog>
  );
}

export function UserRoleTab({ onChanged }: { onChanged?: () => void }) {
  const [users, setUsers] = useState<UserRoleRecord[]>([]);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);

  const [mini, setMini] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const miniCount = users.filter(isMini).length;

  // 微信小程序用户编辑弹窗
  const [userDialogVisible, setUserDialogVisible] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRoleRecord | null>(null);
  const [userForm, setUserForm] = useState(EMPTY_USER_FORM);
  const [savingUser, setSavingUser] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState('');
  const [migratingWhitelist, setMigratingWhitelist] = useState(false);

  // 角色分配弹窗
  const [assignDialogVisible, setAssignDialogVisible] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserRoleRecord | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState('');
  const [assigning, setAssigning] = useState(false);

  const loadUsers = async () => {
    setLoadError('');
    setLoading(true);
    try {
      const result = await callFunction<ManageUserRolesResult>('manageUserRoles', {
        data: { action: 'list' },
      });
      if (result.success) {
        setUsers(result.data || []);
      } else {
        setLoadError(result.errMsg || '获取用户列表失败');
      }
    } catch (err) {
      setLoadError('获取用户列表失败: ' + String(err));
    } finally {
      setLoading(false);
    }
  };

  const loadRoles = async () => {
    if (rolesLoading) return;
    setRolesLoading(true);
    setRoles([]);
    setRolesError('');
    try {
      const result = await callFunction<ManageRolesResult>('manageUserRoles', {
        data: { action: 'roleOptions' },
      });
      if (!result.success || !Array.isArray(result.data)) throw new Error(result.errMsg || '获取角色列表失败');
      setRoles(result.data);
      if (!result.data.length) setRolesError('暂无可分配的角色，请联系角色管理员');
    } catch (error) {
      setRolesError(error instanceof Error ? error.message : '获取角色列表失败');
    } finally {
      setRolesLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  // ===== 用户镜像增删改 =====
  const openCreateUser = () => {
    setEditingUser(null);
    setUserForm(EMPTY_USER_FORM);
    setUserDialogVisible(true);
  };

  const openEditUser = (user: UserRoleRecord) => {
    setEditingUser(user);
    setUserForm({
      userId: user.userId || '',
      username: user.username || '',
      nickName: user.nickName || '',
      email: user.email || '',
      phone: user.phone || '',
    });
    setUserDialogVisible(true);
  };

  const handleSaveUser = async () => {
    if (!userForm.userId.trim()) {
      MessagePlugin.warning('请填写微信小程序 OpenID');
      return;
    }
    if (!userForm.username.trim()) {
      MessagePlugin.warning('请填写用户名');
      return;
    }
    setSavingUser(true);
    try {
      const result = await callFunction<ManageUserRolesResult>('manageUserRoles', {
        data: {
          action: editingUser ? 'updateUser' : 'createUser',
          userId: userForm.userId.trim(),
          openid: userForm.userId.trim(),
          identityType: 'wechat_openid',
          platforms: ['miniapp'],
          username: userForm.username.trim(),
          nickName: userForm.nickName.trim(),
          email: userForm.email.trim(),
          phone: userForm.phone.trim(),
        },
      });
      if (result.success) {
        MessagePlugin.success(editingUser ? '用户已更新' : '用户已添加');
        setUserDialogVisible(false);
        loadUsers();
      } else {
        MessagePlugin.error(result.errMsg || '保存用户失败');
      }
    } catch (err) {
      MessagePlugin.error('保存用户失败: ' + String(err));
    } finally {
      setSavingUser(false);
    }
  };

  const handleDeleteUser = async (user: UserRoleRecord) => {
    const removeMini = isMini(user);
    const operation = removeMini ? '删除小程序用户及其角色' : '移除后台用户的角色';
    if (!window.confirm(`确定要${operation}？（${user.username || user.userId}）`)) return;
    setDeletingUserId(user.userId);
    try {
      const result = await callFunction<ManageUserRolesResult>('manageUserRoles', {
        data: { action: removeMini ? 'deleteUser' : 'remove', userId: user.userId },
      });
      if (result.success) {
        MessagePlugin.success(removeMini ? '小程序用户已删除' : '角色已移除');
        loadUsers();
        onChanged?.();
      } else {
        MessagePlugin.error(result.errMsg || operation + '失败');
      }
    } catch (err) {
      MessagePlugin.error(operation + '失败: ' + String(err));
    } finally {
      setDeletingUserId('');
    }
  };

  const handleMigrateLegacyWhitelist = async () => {
    setMigratingWhitelist(true);
    try {
      const result = await callFunction<ManageUserRolesResult>('manageUserRoles', {
        data: { action: 'migrateLegacyWhitelist' },
      });
      if (result.success) {
        MessagePlugin.success(`迁移完成：新增 ${result.createdUsers || 0} 个用户，分配 ${result.assignedRoles || 0} 个角色`);
        loadUsers();
        onChanged?.();
      } else {
        MessagePlugin.error(result.errMsg || '迁移旧白名单失败');
      }
    } catch (err) {
      MessagePlugin.error('迁移旧白名单失败: ' + String(err));
    } finally {
      setMigratingWhitelist(false);
    }
  };

  // ===== 角色分配 =====
  const openAssign = (user: UserRoleRecord) => {
    void loadRoles();
    setSelectedUser(user);
    setSelectedRoleId(user.roleId || '');
    setAssignDialogVisible(true);
  };

  const validRole = roles.some(role => role._id === selectedRoleId);
  const handleAssign = async () => {
    if (!selectedUser || assigning || rolesLoading) return;
    if (!validRole) {
      MessagePlugin.warning('请选择角色');
      return;
    }
    setAssigning(true);
    try {
      const result = await callFunction<ManageUserRolesResult>('manageUserRoles', {
        data: {
          action: 'assign',
          userId: selectedUser.userId,
          username: selectedUser.username || '',
          nickName: selectedUser.nickName || '',
          roleId: selectedRoleId,
        },
      });
      if (result.success) {
        MessagePlugin.success('用户角色已更新');
        setAssignDialogVisible(false);
        loadUsers();
        onChanged?.();
      } else {
        MessagePlugin.error(result.errMsg || '分配角色失败');
      }
    } catch (err) {
      MessagePlugin.error('分配角色失败: ' + String(err));
    } finally {
      setAssigning(false);
    }
  };

  const roleOptions = roles.map(role => ({ label: role.name, value: role._id }));

  const columns = useMemo(() => [
    {
      colKey: 'username',
      title: '用户名',
      width: 160,
      cell: ({ row }: { row: UserRoleRecord }) => row.username || row.userId,
    },
    {
      colKey: 'nickName',
      title: '昵称',
      width: 140,
      cell: ({ row }: { row: UserRoleRecord }) => row.nickName || '-',
    },
    {
      colKey: 'roleName',
      title: '当前角色',
      width: 140,
      cell: ({ row }: { row: UserRoleRecord }) => row.roleName || <span className="text-gray-400">未分配</span>,
    },
    {
      colKey: 'phone',
      title: '手机号',
      width: 140,
      cell: ({ row }: { row: UserRoleRecord }) => row.phone || '-',
    },
    {
      colKey: 'userId',
      title: mini ? '微信小程序 OpenID' : 'CloudBase UID',
      width: 240,
      ellipsis: true,
    },
    {
      colKey: 'op',
      title: '操作',
      width: 240,
      fixed: 'right' as const,
      cell: ({ row }: { row: UserRoleRecord }) => (
        <div className="flex gap-1">
          <Button size="small" variant="text" theme="primary" icon={<UserCog size={14} />} onClick={() => openAssign(row)}>
            分配角色
          </Button>
          {mini && <Button size="small" variant="text" theme="primary" icon={<Edit2 size={14} />} onClick={() => openEditUser(row)}>
            编辑
          </Button>}
          {(mini || row.roleId) && <Button
            size="small" variant="text" theme="danger" icon={<Trash2 size={14} />}
            loading={deletingUserId === row.userId} onClick={() => handleDeleteUser(row)}
          >
            {mini ? '删除' : '移除角色'}
          </Button>}
        </div>
      ),
    },
  ], [deletingUserId, mini, onChanged]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-2">
          <Button variant={mini ? 'outline' : 'base'} theme={mini ? 'default' : 'primary'} onClick={() => setMini(false)}>
            后台登录用户（{users.length - miniCount}）
          </Button>
          <Button variant={mini ? 'base' : 'outline'} theme={mini ? 'primary' : 'default'} onClick={() => setMini(true)}>
            微信小程序（{miniCount}）
          </Button>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button variant="outline" icon={<RefreshCw size={16} />} onClick={loadUsers}>刷新</Button>
          {mini ? <>
            <Button variant="outline" loading={migratingWhitelist} onClick={handleMigrateLegacyWhitelist}>迁移旧白名单</Button>
            <Button theme="primary" icon={<Plus size={16} />} onClick={openCreateUser}>添加小程序用户</Button>
          </> : <Button theme="primary" onClick={() => setDirectoryOpen(true)}>从 CloudBase 选择和同步</Button>}
        </div>
      </div>
      <p className="text-sm text-gray-500">{mini
        ? '小程序用户通过微信 OpenID 单独管理。'
        : '从 CloudBase 选择登录账号，按 UID 同步资料。后台访问权限由 HC 角色决定。'}</p>
      {loadError ? <LoadError message={loadError} retry={loadUsers} /> : (
        <Table key={String(mini)} data={users.filter(u => isMini(u) === mini)} columns={columns} loading={loading} rowKey="userId" stripe hover />
      )}
      {directoryOpen && <DirectoryDialog onClose={() => setDirectoryOpen(false)}
        onSynced={() => { setDirectoryOpen(false); loadUsers(); }} />}

      {/* 用户编辑弹窗 */}
      <Dialog
        header={editingUser ? '编辑小程序用户' : '添加小程序用户'}
        visible={userDialogVisible}
        onClose={() => setUserDialogVisible(false)}
        onConfirm={handleSaveUser}
        confirmBtn={{ content: '保存', loading: savingUser }}
        width="520px"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm text-gray-600 mb-1">
              微信小程序 OpenID
              <span className="text-red-500"> *</span>
            </label>
            <Input
              value={userForm.userId}
              onChange={val => setUserForm(prev => ({ ...prev, userId: val as string }))}
              placeholder="从小程序登录失败页复制 OpenID"
              disabled={!!editingUser}
            />
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">用户名 <span className="text-red-500">*</span></label>
            <Input
              value={userForm.username}
              onChange={val => setUserForm(prev => ({ ...prev, username: val as string }))}
              placeholder="登录用户名"
            />
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">昵称</label>
            <Input
              value={userForm.nickName}
              onChange={val => setUserForm(prev => ({ ...prev, nickName: val as string }))}
              placeholder="显示昵称"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm text-gray-600 mb-1">手机号</label>
              <Input
                value={userForm.phone}
                onChange={val => setUserForm(prev => ({ ...prev, phone: val as string }))}
                placeholder="手机号"
              />
            </div>
            <div>
              <label className="block text-sm text-gray-600 mb-1">邮箱</label>
              <Input
                value={userForm.email}
                onChange={val => setUserForm(prev => ({ ...prev, email: val as string }))}
                placeholder="邮箱"
              />
            </div>
          </div>
        </div>
      </Dialog>

      {/* 角色分配弹窗 */}
      <Dialog
        header="分配用户角色"
        visible={assignDialogVisible}
        onClose={() => { if (!assigning) setAssignDialogVisible(false); }}
        onConfirm={handleAssign}
        confirmBtn={{ tag: 'button', content: '保存', loading: assigning, disabled: rolesLoading || !validRole }}
        width="460px"
      >
        <div className="space-y-4">
          <div className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">
            <div>用户：<span className="font-medium text-gray-900">{selectedUser?.username || selectedUser?.userId}</span></div>
            <div className="mt-1">昵称：{selectedUser?.nickName || '-'}</div>
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">角色</label>
            <Select
              disabled={rolesLoading || assigning || !!rolesError}
              loading={rolesLoading}
              value={validRole ? selectedRoleId : undefined}
              onChange={val => setSelectedRoleId(val as string)}
              options={roleOptions}
              placeholder={rolesLoading ? '正在加载角色…' : '请选择角色'}
            />
            {rolesError && <p role="alert" className="mt-2 text-sm text-red-700">
              {rolesError} <button type="button" className="underline" onClick={loadRoles}>重试</button>
            </p>}
          </div>
        </div>
      </Dialog>
    </div>
  );
}
