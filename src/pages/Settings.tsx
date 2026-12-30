import { LoadError } from '../components/ui/LoadError';
import { PageHeader } from '../components/ui/PageHeader';
import { useState, useEffect } from 'react';
import { Button, Input, MessagePlugin, Select, Switch, Tabs } from 'tdesign-react';
import { Settings, Save, RotateCcw, Cpu, ShieldCheck, Truck } from 'lucide-react';
import {
  callFunction,
  AI_MODEL_OPTIONS,
  getAIModelConfig,
  setAIModelConfig,
  getCurrentPermissionUserPayload,
  type AIModelConfig,
} from '../lib/cloudbase';
import { usePermission } from '../hooks/usePermission';
import { SF_EXPRESS_UI_ENABLED } from '../utils/constants';
import { RoleManageTab } from '../components/RoleManageTab';
import { UserRoleTab } from '../components/UserRoleTab';
import { LoginLogTab } from '../components/LoginLogTab';
import { DictionaryManageTab } from '../components/DictionaryManageTab';
import { SupplierManageTab } from '../components/SupplierManageTab';
import { AnnouncementManageTab } from '../components/AnnouncementManageTab';
import { SfSenderSettings } from '../components/SfSenderSettings';
import { useTabDirty } from '../contexts/TabWorkspaceContext';

interface InitializePermissionResult {
  success: boolean;
  errMsg?: string;
}

type SfProfile = 'hongcheng' | 'huichuan';
const profileLabel = (p: SfProfile) => p === 'huichuan' ? '汇川' : '鸿城';
type SfEnv = 'sandbox' | 'production';

interface SfConfigResult {
  profileRoutingVersion?: number;
  activeProfile?: SfProfile;
  revision?: number;
  pluginPrintEnabledByProfile?: Record<SfProfile, Record<SfEnv, boolean>>;
  success: boolean;
  env?: SfEnv;
  source?: 'database' | 'env';
  updatedAt?: string;
  updatedBy?: string;
  pluginPrintEnabledByEnv?: Record<SfEnv, boolean>;
  errMsg?: string;
}

export function SettingsPage() {
  const { status: permissionStatus, canInitialize, can, refreshPermissions } = usePermission();
  const [counterError, setCounterError] = useState('');
  const [sfError, setSfError] = useState('');
  const [counterValue, setCounterValue] = useState<number>(0);
  const [savedValue, setSavedValue] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [senderDirty, setSenderDirty] = useState(false);
  const [sfProfile, setSfProfile] = useState<SfProfile>('hongcheng');
  const [savedSfProfile, setSavedSfProfile] = useState<SfProfile>('hongcheng');
  const [sfRevision, setSfRevision] = useState(0);
  const [sfProfilesSupported, setSfProfilesSupported] = useState(false);
  const [sfPluginProfiles, setSfPluginProfiles] = useState<Partial<Record<SfProfile, Record<SfEnv, boolean>>>>({});
  const [sfEnv, setSfEnv] = useState<SfEnv>('sandbox');
  const [savedSfEnv, setSavedSfEnv] = useState<SfEnv>('sandbox');
  const [sfEnvSource, setSfEnvSource] = useState<'database' | 'env'>('env');
  const [sfConfigLoading, setSfConfigLoading] = useState(false);
  const [savingSfEnv, setSavingSfEnv] = useState(false);
  const [sfPluginEnabledByEnv, setSfPluginEnabledByEnv] = useState<Record<SfEnv, boolean>>({
    sandbox: false,
    production: false,
  });
  const [savingSfPluginEnv, setSavingSfPluginEnv] = useState<SfEnv | null>(null);
  const [initializingPermission, setInitializingPermission] = useState(false);
  const [aiModel, setAiModel] = useState<AIModelConfig>(getAIModelConfig);
  const [activeTab, setActiveTab] = useState('general');

  const AI_MODEL_SELECT_OPTIONS = [
    { label: '─ DeepSeek 系列 ─', value: '__header_ds__' },
    ...AI_MODEL_OPTIONS.filter(o => o.label.includes('DeepSeek')).map(o => ({
      label: o.label, value: `${o.group}|${o.model}`,
    })),
    { label: '─ 混元系列 ─', value: '__header_hy__' },
    ...AI_MODEL_OPTIONS.filter(o => o.label.includes('混元')).map(o => ({
      label: o.label, value: `${o.group}|${o.model}`,
    })),
    { label: '─ GLM 系列 ─', value: '__header_glm__' },
    ...AI_MODEL_OPTIONS.filter(o => o.label.includes('GLM')).map(o => ({
      label: o.label, value: `${o.group}|${o.model}`,
    })),
    { label: '─ Kimi 系列 ─', value: '__header_kimi__' },
    ...AI_MODEL_OPTIONS.filter(o => o.label.includes('Kimi')).map(o => ({
      label: o.label, value: `${o.group}|${o.model}`,
    })),
  ];

  const currentAiModelValue = `${aiModel.group}|${aiModel.model}`;
  const SF_ENV_OPTIONS = [
    { label: '沙箱测试环境', value: 'sandbox' },
    { label: '生产环境', value: 'production' },
  ];

  const handleAiModelChange = (val: unknown) => {
    const selectedValue = String(val);
    if (selectedValue.startsWith('__')) return; // 跳过分组标题
    const [group, model] = selectedValue.split('|');
    const match = AI_MODEL_OPTIONS.find(o => o.group === group && o.model === model);
    if (match) {
      setAiModel(match);
      setAIModelConfig(match);
      MessagePlugin.success(`AI 模型已切换为 ${match.label}`);
    }
  };

  const normalizeSfEnv = (value: unknown): SfEnv => String(value) === 'production' ? 'production' : 'sandbox';

  /** 加载计数器当前值 */
  const fetchCounter = async () => {
    setCounterError('');
    setLoading(true);
    try {
      const result = await callFunction<{ success: boolean; value: number }>('manageCounter', {
        data: { action: 'get', counterName: 'orderSerialNumber' },
      });
      if (result.success) {
        setCounterValue(result.value);
        setSavedValue(result.value);
      } else {
        setCounterError('获取计数器失败');
      }
    } catch (err) {
      setCounterError('获取计数器失败: ' + String(err));
    } finally {
      setLoading(false);
    }
  };

  /** 加载顺丰环境配置 */
  const fetchSfConfig = async () => {
    setSfError('');
    setSfConfigLoading(true);
    try {
      const result = await callFunction<SfConfigResult>('manageSfConfig', {
        data: { action: 'get' },
      });
      if (result.success && result.env) {
        const nextEnv = normalizeSfEnv(result.env);
        setSfProfile(result.activeProfile || 'hongcheng');
        setSavedSfProfile(result.activeProfile || 'hongcheng');
        setSfRevision(result.revision || 0);
        setSfProfilesSupported(result.profileRoutingVersion === 1);
        setSfPluginProfiles(result.pluginPrintEnabledByProfile || {});
        setSfEnv(nextEnv);
        setSavedSfEnv(nextEnv);
        setSfEnvSource(result.source || 'env');
        setSfPluginEnabledByEnv({
          sandbox: result.pluginPrintEnabledByEnv?.sandbox === true,
          production: result.pluginPrintEnabledByEnv?.production === true,
        });
      } else {
        setSfError('获取顺丰环境失败: ' + (result.errMsg || '未知错误'));
      }
    } catch (err) {
      setSfError('获取顺丰环境失败: ' + String(err));
    } finally {
      setSfConfigLoading(false);
    }
  };

  useEffect(() => {
    fetchCounter();
    if (SF_EXPRESS_UI_ENABLED) fetchSfConfig();
  }, []);

  /** 保存计数器值 */
  const handleSave = async () => {
    if (counterValue < 0) {
      MessagePlugin.warning('计数器值不能为负数');
      return;
    }
    if (!Number.isInteger(counterValue)) {
      MessagePlugin.warning('计数器值必须为整数');
      return;
    }
    setSaving(true);
    try {
      const result = await callFunction<{ success: boolean; value: number; errMsg?: string }>('manageCounter', {
        data: { action: 'set', counterName: 'orderSerialNumber', value: counterValue },
      });
      if (result.success) {
        setSavedValue(counterValue);
        MessagePlugin.success(`计数器已更新为 ${counterValue}，下一个订单序号将为 ${counterValue + 1}`);
      } else {
        MessagePlugin.error('保存失败: ' + (result.errMsg || '未知错误'));
      }
    } catch (err) {
      MessagePlugin.error('保存失败: ' + String(err));
    } finally {
      setSaving(false);
    }
  };

  /** 保存顺丰环境 */
  const handleSaveSfEnv = async () => {
    if (!sfProfilesSupported) {
      MessagePlugin.warning('当前云端尚未部署双配置版本，请先使用本地模拟调试台验证');
      return;
    }
    setSavingSfEnv(true);
    try {
      const result = await callFunction<SfConfigResult>('manageSfConfig', {
        data: { action: 'set', env: sfEnv, activeProfile: sfProfile, expectedRevision: sfRevision },
      });
      if (result.success && result.env) {
        const nextEnv = normalizeSfEnv(result.env);
        setSfProfile(result.activeProfile || 'hongcheng');
        setSavedSfProfile(result.activeProfile || 'hongcheng');
        setSfRevision(result.revision || 0);
        setSfPluginProfiles(result.pluginPrintEnabledByProfile || {});
        setSfEnv(nextEnv);
        setSavedSfEnv(nextEnv);
        setSfEnvSource(result.source || 'database');
        MessagePlugin.success(`顺丰下单配置已切换为${profileLabel(result.activeProfile || 'hongcheng')} / ${nextEnv === 'production' ? '生产环境' : '沙箱测试环境'}`);
      } else {
        MessagePlugin.error('保存失败: ' + (result.errMsg || '未知错误'));
      }
    } catch (err) {
      MessagePlugin.error('保存失败: ' + String(err));
    } finally {
      setSavingSfEnv(false);
    }
  };

  /** 按环境启停 Windows 顺丰云打印插件 */
  const handleSfPluginPrintChange = async (env: SfEnv, enabled: boolean) => {
    if (env === 'production' && enabled && !window.confirm('确认开启生产环境顺丰插件打印？开启后会打印真实运单面单。')) {
      return;
    }

    setSavingSfPluginEnv(env);
    try {
      const result = await callFunction<SfConfigResult>('manageSfConfig', {
        data: { action: 'setPluginPrint', env, enabled, activeProfile: sfProfile },
      });
      if (!result.success || !result.pluginPrintEnabledByEnv) {
        MessagePlugin.error('保存失败: ' + (result.errMsg || '未知错误'));
        return;
      }
      const nextPluginFlags = {
        sandbox: result.pluginPrintEnabledByEnv.sandbox === true,
        production: result.pluginPrintEnabledByEnv.production === true,
      };
      setSfPluginProfiles(previous => ({ ...previous, [sfProfile]: nextPluginFlags }));
      setSfPluginEnabledByEnv(nextPluginFlags);
      MessagePlugin.success(`${env === 'production' ? '生产环境' : '沙箱环境'}插件打印已${enabled ? '开启' : '关闭'}`);
    } catch (err) {
      MessagePlugin.error('保存失败: ' + String(err));
    } finally {
      setSavingSfPluginEnv(null);
    }
  };

  const hasChanged = counterValue !== savedValue;
  const sfEnvChanged = sfEnv !== savedSfEnv || sfProfile !== savedSfProfile;
  useTabDirty(hasChanged || sfEnvChanged || senderDirty, '系统设置');
  const showPermissionBootstrap = permissionStatus === 'uninitialized' && canInitialize;
  const canUpdateSettings = can('settings:update');
  const canManageRoles = can('settings:role_manage');
  const canManageUserRoles = can('settings:user_role_manage');
  const canViewLoginLogs = can('settings:read');
  const canManageDictionaries = can('settings:dict_manage') || can('settings:update');
  const canManageSuppliers = can('settings:supplier_manage') || can('settings:update');
  const canViewSuppliers = can('settings:read') || canManageSuppliers;
  const canManageAnnouncements = can('announcements:manage') || can('settings:update');
  const tabList = [
    { value: 'general', label: '全部设置' },
    ...(canManageAnnouncements ? [{ value: 'announcements', label: '新功能通知' }] : []),
    ...(canViewSuppliers ? [{ value: 'suppliers', label: '供应商配置' }] : []),
    ...(canViewLoginLogs ? [{ value: 'dictionaries', label: '数据字典' }] : []),
    ...(canManageRoles ? [{ value: 'roles', label: '角色管理' }] : []),
    ...(canManageUserRoles ? [{ value: 'users', label: '用户角色' }] : []),
    ...(canViewLoginLogs ? [{ value: 'loginLogs', label: '登录日志' }] : []),
  ];

  const handleInitializePermission = async () => {
    setInitializingPermission(true);
    try {
      const currentUser = await getCurrentPermissionUserPayload().catch(() => null);
      const result = await callFunction<InitializePermissionResult>('initializePermissionSystem', { currentUser });
      if (!result.success) {
        MessagePlugin.error(result.errMsg || '初始化权限系统失败');
        return;
      }
      MessagePlugin.success('权限系统初始化成功');
      await refreshPermissions();
    } catch (err) {
      MessagePlugin.error('初始化权限系统失败: ' + String(err));
    } finally {
      setInitializingPermission(false);
    }
  };

  return (
    <div className="space-y-3">
      <PageHeader title="系统设置" summary="管理系统的全局配置" />

      {showPermissionBootstrap && (
        <div className="glass-card p-4 border border-blue-100 bg-blue-50/60">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <ShieldCheck size={21} className="text-blue-600" />
              </div>
              <div>
                <h3 className="text-base font-medium text-gray-800">初始化权限系统</h3>
                <p className="text-sm text-gray-500 mt-1">
                  当前系统尚未启用权限管理。初始化后会创建管理员角色，并将 CloudBase 内置账号 administrator 设为管理员。
                </p>
              </div>
            </div>
            <Button
              theme="primary"
              loading={initializingPermission}
              icon={<ShieldCheck size={16} />}
              onClick={handleInitializePermission}
            >
              初始化权限
            </Button>
          </div>
        </div>
      )}

      <div className="glass-card overflow-hidden">
        <Tabs value={activeTab} onChange={val => setActiveTab(val as string)} list={tabList} />
        <div className="p-6">
          {activeTab === 'general' && (
            <div className="space-y-3">
              {/* AI 模型设置 */}
              <div className="rounded-lg border border-gray-100 p-5">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-purple-100 rounded-lg flex items-center justify-center">
                    <Cpu size={20} className="text-purple-600" />
                  </div>
                  <div>
                    <h3 className="text-base font-medium text-gray-800">AI 模型设置</h3>
                    <p className="text-sm text-gray-500">切换智能识别（收件人/开票信息解析）使用的 AI 模型</p>
                  </div>
                </div>

                <div className="bg-gray-50 rounded-lg p-4 space-y-4">
                  <div className="flex items-center gap-4">
                    <div className="flex-1 max-w-xs">
                      <label className="block text-sm text-gray-600 mb-1">当前 AI 模型</label>
                      <Select
                        value={currentAiModelValue}
                        onChange={handleAiModelChange}
                        options={AI_MODEL_SELECT_OPTIONS}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-6 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">模型组:</span>
                      <span className="font-mono font-medium text-gray-800">{aiModel.group}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">模型 ID:</span>
                      <span className="font-mono font-medium text-blue-600">{aiModel.model}</span>
                    </div>
                  </div>

                  <div className="text-xs text-gray-400 space-y-1">
                    <p>• 切换模型后立即生效，无需刷新页面</p>
                    <p>• 如遇 429 限流错误，可尝试切换到其他模型</p>
                    <p>• CloudBase 托管模型需要在控制台先启用，自定义模型组需要配置 API Key</p>
                  </div>
                </div>
              </div>

              {/* 顺丰下单环境（SF_EXPRESS_UI_ENABLED 控制显隐） */}
              {SF_EXPRESS_UI_ENABLED && (
              <div className="rounded-lg border border-gray-100 p-5">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center">
                    <Truck size={20} className="text-emerald-600" />
                  </div>
                  <div>
                    <h3 className="text-base font-medium text-gray-800">顺丰下单配置</h3>
                    <p className="text-sm text-gray-500">管理员选择新下单使用的配置；已有运单按创建时的配置查询、取消和打印</p>
                  </div>
                </div>

                <div className="bg-gray-50 rounded-lg p-4 space-y-4">
                  {sfError && <LoadError message={sfError} retry={fetchSfConfig} />}
                  <div className="flex flex-col gap-4 md:flex-row md:items-end">
                    <div className="flex-1 max-w-xs">
                      <label className="block text-sm text-gray-600 mb-1">下单配置</label>
                      <Select value={sfProfile} disabled={sfConfigLoading || !!sfError || !canUpdateSettings || !sfProfilesSupported || savingSfEnv}
                        options={[{ label: '鸿城', value: 'hongcheng' }, { label: '汇川', value: 'huichuan' }]}
                        onChange={val => setSfProfile(val as SfProfile)} />
                      <label className="block text-sm text-gray-600 mb-1 mt-3">接口环境</label>
                      <Select
                        value={sfEnv}
                        disabled={sfConfigLoading || !!sfError || !canUpdateSettings || !sfProfilesSupported || savingSfEnv}
                        loading={sfConfigLoading}
                        onChange={val => setSfEnv(normalizeSfEnv(val))}
                        options={SF_ENV_OPTIONS}
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        theme="primary"
                        icon={<Save size={16} />}
                        loading={savingSfEnv}
                        disabled={sfConfigLoading || !!sfError || !canUpdateSettings || !sfProfilesSupported || !sfEnvChanged}
                        onClick={handleSaveSfEnv}
                      >
                        保存
                      </Button>
                      <Button
                        variant="outline"
                        icon={<RotateCcw size={16} />}
                        disabled={!sfEnvChanged}
                        onClick={() => { setSfEnv(savedSfEnv); setSfProfile(savedSfProfile); }}
                      >
                        还原
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-6 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">生效环境:</span>
                      <span className={savedSfEnv === 'production' ? 'font-medium text-rose-600' : 'font-medium text-emerald-600'}>
                        {profileLabel(savedSfProfile)} / {savedSfEnv === 'production' ? '生产环境' : '沙箱测试环境'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">配置来源:</span>
                      <span className="font-medium text-gray-800">{sfEnvSource === 'database' ? '系统配置' : '环境变量回退'}</span>
                    </div>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    {(['sandbox', 'production'] as SfEnv[]).map(env => (
                      <div key={env} className="flex flex-wrap items-center justify-between rounded-lg border border-gray-200 bg-white px-4 py-3">
                        <div>
                          <div className="text-sm font-medium text-gray-800">
                            {profileLabel(sfProfile)} · {env === 'production' ? '生产环境插件打印' : '沙箱环境插件打印'}
                          </div>
                          <div className="mt-1 text-xs text-gray-400">
                            仅影响 Windows 顺丰云打印插件，PDF 打印不受影响
                          </div>
                        </div>
                        <Switch
                          value={(sfPluginProfiles[sfProfile] || (sfProfile === savedSfProfile ? sfPluginEnabledByEnv : undefined))?.[env] === true}
                          loading={savingSfPluginEnv === env}
                          disabled={sfConfigLoading || !!sfError || !canUpdateSettings || !sfProfilesSupported || savingSfPluginEnv !== null}
                          onChange={value => handleSfPluginPrintChange(env, value)}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="text-xs text-gray-400 space-y-1">
                    {!sfProfilesSupported && <p className="text-amber-700">当前后端尚未启用双配置功能，此处暂为只读。请先在本地模拟调试台验证。</p>}
                    <p>• 保存后新下单立即使用所选配置；正在提交和已有运单继续使用原配置</p>
                    <p>• 切换到生产环境前，请确认生产客户编码、校验码、月结卡号已配置完成，并核对下方寄件人信息</p>
                    <p>• 生产环境会调用顺丰正式接口并生成真实运单</p>
                    <p>• 插件打印开关按鸿城 / 汇川及沙箱 / 生产分别保存</p>
                  </div>
                </div>
              </div>
              )}

              {SF_EXPRESS_UI_ENABLED && (can('settings:read') || canUpdateSettings) && <SfSenderSettings canEdit={canUpdateSettings} onDirtyChange={setSenderDirty} />}

              {/* 订单序号计数器 */}
              <div className="rounded-lg border border-gray-100 p-5">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                    <Settings size={20} className="text-blue-600" />
                  </div>
                  <div>
                    <h3 className="text-base font-medium text-gray-800">订单序号计数器</h3>
                    <p className="text-sm text-gray-500">控制新建订单的序号自增值，下一个订单将使用 当前值+1 作为序号</p>
                  </div>
                </div>

                <div className="bg-gray-50 rounded-lg p-4 space-y-4">
                  {counterError && <LoadError message={counterError} retry={fetchCounter} />}
                  <div className="flex items-center gap-4">
                    <div className="flex-1 max-w-xs">
                      <label className="block text-sm text-gray-600 mb-1">当前计数器值</label>
                      <Input
                        type="number"
                        value={counterError || loading ? '' : String(counterValue)}
                        disabled={!canUpdateSettings || !!counterError || loading || saving}
                        onChange={val => setCounterValue(Number(val))}
                        placeholder="请输入计数值"
                      />
                    </div>
                    <div className="pt-5 flex gap-2">
                      <Button
                        theme="primary"
                        icon={<Save size={16} />}
                        loading={saving}
                        disabled={!canUpdateSettings || loading || !!counterError || !hasChanged}
                        onClick={handleSave}
                      >
                        保存
                      </Button>
                      <Button
                        variant="outline"
                        icon={<RotateCcw size={16} />}
                        disabled={!canUpdateSettings || loading || !!counterError || !hasChanged}
                        onClick={() => setCounterValue(savedValue)}
                      >
                        还原
                      </Button>
                    </div>
                  </div>

                  <div className="flex items-center gap-6 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">当前值:</span>
                      <span className="font-mono font-medium text-gray-800">{savedValue}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-gray-500">下一个订单序号:</span>
                      <span className="font-mono font-medium text-blue-600">{savedValue + 1}</span>
                    </div>
                  </div>

                  <div className="text-xs text-gray-400 space-y-1">
                    <p>• 修改计数器值后，下次新建订单将使用 <span className="font-mono text-gray-600">新值+1</span> 作为序号</p>
                    <p>• 如果序号出现冲突（如手动导入已有序号的数据），可在此调整计数器到最大序号值</p>
                    <p>• 建议将计数器值设置为历史订单中的最大序号，避免序号重复</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'roles' && canManageRoles && (
            <RoleManageTab onChanged={refreshPermissions} />
          )}

          {activeTab === 'announcements' && canManageAnnouncements && (
            <AnnouncementManageTab />
          )}

          {activeTab === 'dictionaries' && canViewLoginLogs && (
            <DictionaryManageTab canManage={canManageDictionaries} />
          )}

          {activeTab === 'suppliers' && canViewSuppliers && (
            <SupplierManageTab canManage={canManageSuppliers} />
          )}

          {activeTab === 'users' && canManageUserRoles && (
            <UserRoleTab onChanged={refreshPermissions} />
          )}

          {activeTab === 'loginLogs' && canViewLoginLogs && (
            <LoginLogTab />
          )}
        </div>
      </div>
    </div>
  );
}
