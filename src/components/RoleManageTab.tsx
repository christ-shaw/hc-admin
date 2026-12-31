import { LoadError } from './ui/LoadError';
import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Dialog, Input, MessagePlugin, Table, Textarea } from 'tdesign-react';
import { Edit2, Plus, Trash2 } from 'lucide-react';
import { callFunction } from '../lib/cloudbase';

interface RoleRecord {
  _id: string;
  name: string;
  code?: string;
  description?: string;
  pagePermissions?: string[];
  actionPermissions?: string[];
  systemRole?: boolean;
}

interface ManageRolesResult {
  success: boolean;
  data?: RoleRecord[] | RoleRecord;
  errMsg?: string;
}

const rrzuEnabled = import.meta.env.VITE_RRZU_FINANCE_ENABLED === '1';
const incomeEnabled = import.meta.env.DEV || import.meta.env.VITE_MOBILE_INCOME_ENABLED === '1';

const PAGE_PERMISSION_OPTIONS = [
  { label: '首页', value: '/' },
  { label: '入库记录', value: '/inbound' },
  { label: '出库记录', value: '/outbound' },
  { label: '库存管理', value: '/inventory' },
  { label: '统计分析', value: '/stats' },
  { label: '操作日志', value: '/logs' },
  { label: '型号管理', value: '/models' },
  { label: '订单管理', value: '/orders' },
  { label: '直接寄件', value: '/direct-shipping' },
  { label: '客户管理', value: '/customers' },
  { label: '采购管理', value: '/purchases' },
  { label: '开票管理', value: '/invoices' },
  ...(incomeEnabled ? [{ label: '收入看板', value: '/finance/mobile-income' }] : []),
  { label: '赞晨租金收支', value: '/finance/zanchen-transactions' },
  ...(rrzuEnabled ? [{ label: '人人租收支', value: '/finance/rrzu-transactions' }] : []),
  { label: '公司信息', value: '/companies' },
  { label: '系统设置', value: '/settings' },
];

const WALLET_BALANCE = '/paijitang/balance';
const WALLET_MOVEMENT = '/paijitang/movement';
const WALLET_LEVELS = [
  { value: '', label: '无权限' },
  { value: WALLET_BALANCE, label: '仅查看余额' },
  { value: WALLET_MOVEMENT, label: '查看余额、交易明细及采购记录' },
];

// 历史角色可以同时勾选两项，沿用钱包页面优先展示明细的规则。
function normalizeWalletPages(pages?: string[]) {
  if (!Array.isArray(pages)) return [];
  return pages.includes(WALLET_MOVEMENT) ? pages.filter(page => page !== WALLET_BALANCE) : pages;
}

function WalletPagePermission({ pages, actions, onChange }: {
  pages: string[];
  actions: string[];
  onChange: (pages: string[]) => void;
}) {
  const group = useId();
  const all = actions.includes('*');
  const selected = all || pages.includes(WALLET_MOVEMENT) ? WALLET_MOVEMENT
    : pages.includes(WALLET_BALANCE) ? WALLET_BALANCE : '';
  const select = (level: string) => {
    const others = pages.filter(page => page !== WALLET_BALANCE && page !== WALLET_MOVEMENT);
    onChange(level ? [...others, level] : others);
  };

  return (
    <fieldset className="permission-group mt-2" disabled={all}>
      <legend className="sr-only">拍机堂钱包</legend>
      <strong aria-hidden className="block mb-1 text-sm font-medium">拍机堂钱包</strong>
      <div className="grid gap-1">
        {WALLET_LEVELS.map(({ value, label }) => (
          <label key={value} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-blue-50">
            <input type="radio" name={group} value={value} checked={selected === value}
              onChange={() => select(value)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {all ? <p className="mt-1 text-xs text-muted">“全部权限”已包含钱包查看和同步。</p>
        : !selected && actions.includes('paijitang:sync') &&
          <p className="mt-1 text-xs text-muted">未授予查看权限，钱包同步暂不生效。</p>}
    </fieldset>
  );
}

const ACTION_PERMISSION_OPTIONS = [
  { label: '全部权限', value: '*' },
  { label: '小程序访问', value: 'miniapp:access' },
  { label: '入库查询', value: 'inbound:read' },
  { label: '入库新增', value: 'inbound:create' },
  { label: '入库编辑', value: 'inbound:update' },
  { label: '入库删除', value: 'inbound:delete' },
  { label: '出库查询', value: 'outbound:read' },
  { label: '出库新增', value: 'outbound:create' },
  { label: '出库编辑', value: 'outbound:update' },
  { label: '出库删除', value: 'outbound:delete' },
  { label: '库存查询', value: 'inventory:read' },
  { label: '统计查看', value: 'stats:read' },
  { label: '日志查看', value: 'logs:read' },
  { label: '型号查询', value: 'models:read' },
  { label: '型号维护', value: 'models:write' },
  { label: '订单查询', value: 'orders:read' },
  { label: '直接寄件查询', value: 'directSf:read' },
  { label: '直接寄件新增', value: 'directSf:create' },
  { label: '直接寄件面单下载', value: 'directSf:print' },
  { label: '直接寄件取消', value: 'directSf:cancel' },
  { label: '顺丰面单打印', value: 'sf:print' },
  { label: '订单新增', value: 'orders:create' },
  { label: '订单编辑', value: 'orders:update' },
  { label: '订单撤销', value: 'orders:cancel' },
  { label: '客户查询', value: 'customers:read' },
  { label: '客户维护', value: 'customers:write' },
  { label: '客户合并 / 撤销合并', value: 'customers:merge' },
  { label: '同步拍机堂钱包', value: 'paijitang:sync' },
  ...(incomeEnabled ? [{ label: '查看收入看板（赞晨和人人租汇总）', value: 'mobileIncome:read' }] : []),
  { label: '查看赞晨租金汇总和核对金额', value: 'zanchen:read' },
  { label: '发起赞晨租金重算', value: 'zanchen:calculate' },
  { label: '查看赞晨租金明细', value: 'zanchen:detail' },
  { label: '赞晨租金收支 · 导出 Excel', value: 'zanchen:export' },
  { label: '确认及撤销赞晨重复或独立收款', value: 'zanchen:review' },
  ...(rrzuEnabled ? [
    { label: '查看人人租收支汇总', value: 'rrzu:read' },
    { label: '查看人人租流水与租金账单', value: 'rrzu:detail' },
    { label: '人人租收支 · 导出 Excel', value: 'rrzu:export' },
    { label: '重试人人租财务核算', value: 'rrzu:calculate' },
  ] : []),
  { label: '采购查询', value: 'purchases:read' },
  { label: '采购新增', value: 'purchases:create' },
  { label: '采购编辑 / 退货调整', value: 'purchases:update' },
  { label: '采购付款确认', value: 'purchases:payment_confirm' },
  { label: '采购删除', value: 'purchases:delete' },
  { label: '发票查询', value: 'invoices:read' },
  { label: '发票新增', value: 'invoices:create' },
  { label: '发票编辑', value: 'invoices:update' },
  { label: '发票删除', value: 'invoices:delete' },
  { label: '公司查询', value: 'companies:read' },
  { label: '公司维护', value: 'companies:write' },
  { label: '设置查看', value: 'settings:read' },
  { label: '设置修改', value: 'settings:update' },
  { label: '新功能通知管理', value: 'announcements:manage' },
  { label: '供应商管理', value: 'settings:supplier_manage' },
  { label: '数据字典管理', value: 'settings:dict_manage' },
  { label: '角色管理', value: 'settings:role_manage' },
  { label: '用户角色管理', value: 'settings:user_role_manage' },
];

const EMPTY_FORM = {
  name: '',
  code: '',
  description: '',
  pagePermissions: [] as string[],
  actionPermissions: [] as string[],
};

function toggleValue(values: string[], value: string) {
  return values.includes(value) ? values.filter(item => item !== value) : [...values, value];
}

const permissionModules: Record<string, string> = {
  '*': '全部功能权限', '': '工作台', miniapp: '小程序',
  orders: '订单管理', customers: '客户管理', sf: '顺丰快递', directSf: '顺丰快递', 'direct-shipping': '顺丰快递',
  inbound: '入库', outbound: '出库', inventory: '库存', models: '型号管理',
  purchases: '采购管理', paijitang: '拍机堂', invoices: '开票管理', companies: '公司信息',
  finance: '财务看板', mobileIncome: '收入看板', zanchen: '赞晨租金收支', rrzu: '人人租收支',
  stats: '统计分析', logs: '操作日志', settings: '系统设置', announcements: '公告管理',
};

function PermissionCheckboxList({
  options,
  values,
  onChange,
}: {
  options: Array<{ label: string; value: string }>;
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const groups = new Map<string, typeof options>();
  for (const option of options) {
    const name = option.value.replace(/^\//, '').split(/[/:]/)[0];
    const label = permissionModules[name] ?? name;
    const group = groups.get(label) ?? [];
    group.push(option);
    groups.set(label, group);
  }

  return (
    <div className="space-y-2">
      {Array.from(groups, ([label, items]) => {
        const keys = items.map(item => item.value);
        const count = keys.filter(key => values.includes(key)).length;
        const all = count === items.length;
        return <fieldset key={label} className="permission-group">
          <legend className="sr-only">{label}</legend>
          {items.length > 1 && <div className="mb-2 flex items-center justify-between gap-2">
            <strong className="text-sm font-medium">{label} <span className="text-xs text-muted">{count}/{items.length}</span></strong>
            <button type="button" className="text-xs text-primary hover:underline"
              aria-label={label + (all ? '取消全选' : '全选')}
              onClick={() => onChange(all
                ? values.filter(value => !keys.includes(value))
                : [...new Set([...values, ...keys])])}>
              {all ? '取消全选' : '全选'}
            </button>
          </div>}
          <div className="grid gap-1 sm:grid-cols-2">
            {items.map(option => (
              <label key={option.value} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-blue-50">
                <input type="checkbox" checked={values.includes(option.value)}
                  onChange={() => onChange(toggleValue(values, option.value))} />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>;
      })}
    </div>
  );
}

export function RoleManageTab({ onChanged }: { onChanged?: () => void }) {
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dialogVisible, setDialogVisible] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleRecord | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState('');

  const loadRoles = async () => {
    setLoadError('');
    setLoading(true);
    try {
      const result = await callFunction<ManageRolesResult>('manageRoles', {
        data: { action: 'list' },
      });
      if (result.success) {
        setRoles(Array.isArray(result.data) ? result.data : []);
      } else {
        setLoadError(result.errMsg || '获取角色失败');
      }
    } catch (err) {
      setLoadError('获取角色失败: ' + String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRoles();
  }, []);

  const openCreate = () => {
    setEditingRole(null);
    setForm(EMPTY_FORM);
    setDialogVisible(true);
  };

  const openEdit = (role: RoleRecord) => {
    setEditingRole(role);
    setForm({
      name: role.name || '',
      code: role.code || '',
      description: role.description || '',
      pagePermissions: normalizeWalletPages(role.pagePermissions),
      actionPermissions: role.actionPermissions || [],
    });
    setDialogVisible(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      MessagePlugin.warning('请输入角色名称');
      return;
    }
    setSaving(true);
    try {
      const result = await callFunction<ManageRolesResult>('manageRoles', {
        data: {
          action: editingRole ? 'update' : 'create',
          roleId: editingRole?._id,
          name: form.name.trim(),
          code: form.code.trim(),
          description: form.description.trim(),
          pagePermissions: form.pagePermissions,
          actionPermissions: form.actionPermissions,
        },
      });
      if (result.success) {
        MessagePlugin.success(editingRole ? '角色已更新' : '角色已创建');
        setDialogVisible(false);
        loadRoles();
        onChanged?.();
      } else {
        MessagePlugin.error(result.errMsg || '保存角色失败');
      }
    } catch (err) {
      MessagePlugin.error('保存角色失败: ' + String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (role: RoleRecord) => {
    if (role.systemRole) {
      MessagePlugin.warning('系统内置角色不可删除');
      return;
    }
    if (!window.confirm(`确认删除角色「${role.name}」吗？删除后无法恢复。`)) return;
    setDeletingId(role._id);
    try {
      const result = await callFunction<ManageRolesResult>('manageRoles', {
        data: { action: 'delete', roleId: role._id },
      });
      if (result.success) {
        MessagePlugin.success('角色已删除');
        loadRoles();
        onChanged?.();
      } else {
        MessagePlugin.error(result.errMsg || '删除角色失败');
      }
    } catch (err) {
      MessagePlugin.error('删除角色失败: ' + String(err));
    } finally {
      setDeletingId('');
    }
  };

  const columns = useMemo(() => [
    { colKey: 'name', title: '角色名称', width: 160 },
    { colKey: 'description', title: '描述', ellipsis: true },
    {
      colKey: 'pagePermissions',
      title: '页面权限',
      width: 100,
      cell: ({ row }: { row: RoleRecord }) => normalizeWalletPages(row.pagePermissions).length,
    },
    {
      colKey: 'actionPermissions',
      title: '功能权限',
      width: 100,
      cell: ({ row }: { row: RoleRecord }) => row.actionPermissions?.includes('*') ? '全部' : (row.actionPermissions?.length || 0),
    },
    {
      colKey: 'op',
      title: '操作',
      width: 150,
      fixed: 'right' as const,
      cell: ({ row }: { row: RoleRecord }) => (
        <div className="flex gap-2">
          <Button size="small" variant="text" theme="primary" icon={<Edit2 size={14} />} onClick={() => openEdit(row)}>
            编辑
          </Button>
          <Button
            size="small"
            variant="text"
            theme="danger"
            icon={<Trash2 size={14} />}
            loading={deletingId === row._id}
            disabled={row.systemRole}
            onClick={() => handleDelete(row)}
          >
            删除
          </Button>
        </div>
      ),
    },
  ], [deletingId]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-medium text-gray-800">角色管理</h3>
          <p className="text-sm text-gray-500 mt-1">配置角色可访问的页面和可执行的功能</p>
        </div>
        <Button theme="primary" icon={<Plus size={16} />} onClick={openCreate}>
          新建角色
        </Button>
      </div>

      {loadError ? <LoadError message={loadError} retry={loadRoles} /> : (
        <Table data={roles} columns={columns} loading={loading} rowKey="_id" stripe hover />
      )}

      <Dialog
        header={editingRole ? '编辑角色' : '新建角色'}
        visible={dialogVisible}
        onClose={() => setDialogVisible(false)}
        onConfirm={handleSave}
        confirmBtn={{ content: '保存', loading: saving }}
        width="min(1000px, 96vw)" placement="center" className="role-editor" dialogClassName="role-editor-panel"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm text-gray-600 mb-1">角色名称</label>
              <Input value={form.name} onChange={val => setForm(prev => ({ ...prev, name: val as string }))} />
            </div>
            <div>
              <label className="block text-sm text-gray-600 mb-1">角色编码</label>
              <Input value={form.code} onChange={val => setForm(prev => ({ ...prev, code: val as string }))} />
            </div>
          </div>
          <div>
            <label className="block text-sm text-gray-600 mb-1">描述</label>
            <Textarea value={form.description} onChange={val => setForm(prev => ({ ...prev, description: val as string }))} />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-4">
            <div>
              <h4 className="text-sm font-medium text-gray-700 mb-2">页面权限</h4>
              <PermissionCheckboxList
                options={PAGE_PERMISSION_OPTIONS}
                values={form.pagePermissions}
                onChange={values => setForm(prev => ({ ...prev, pagePermissions: values }))}
              />
              <WalletPagePermission
                pages={form.pagePermissions}
                actions={form.actionPermissions}
                onChange={values => setForm(prev => ({ ...prev, pagePermissions: values }))}
              />
            </div>
            <div>
              <h4 className="text-sm font-medium text-gray-700 mb-2">功能权限</h4>
              <PermissionCheckboxList
                options={ACTION_PERMISSION_OPTIONS}
                values={form.actionPermissions}
                onChange={values => setForm(prev => ({ ...prev, actionPermissions: values }))}
              />
            </div>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
