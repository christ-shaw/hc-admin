import { useRef, useState, useEffect, useMemo } from 'react';
import { Dialog, Input, Select, Button, MessagePlugin } from 'tdesign-react';
import { ExternalLink, Plus, RotateCw, Trash2 } from 'lucide-react';
import { InboundRecord, OutboundRecord } from '../types';
import { usePhoneModels } from '../hooks/usePhoneModels';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { RecordPhotoEditor, uploadRecordPhotos, type PhotoDraft } from './RecordPhotoEditor';

const emptyPhotos: string[] = [];
const photoGroups = {
  inbound: [
    { field: 'packagePhotos', label: '包裹照片' },
    { field: 'phonePhotos', label: '手机照片' },
  ],
  outbound: [{ field: 'phonePhotos', label: '出库照片' }],
} as const;
type PhotoField = typeof photoGroups.inbound[number]['field'];

interface RecordEditProps {
  visible: boolean;
  record: InboundRecord | OutboundRecord | null;
  type: 'inbound' | 'outbound';
  onClose: () => void;
  onSave: (recordId: string, updateData: Record<string, unknown>) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
  onEditLinkedOrders?: () => void;
  onSyncFromOrders?: () => Promise<{
    success: boolean;
    phoneModels?: OutboundRecord['phoneModels'];
    errMsg?: string;
  }>;
}

export function RecordEdit({ visible, record, type, onClose, onSave, onDirtyChange, onEditLinkedOrders, onSyncFromOrders }: RecordEditProps) {
  const { brands, loadBrands, loadAllModels } = usePhoneModels();
  const dictionaries = useDictionaries();
  const channelTypeOptions = dictionaries.getOptions(DICT_CODES.channelType);
  const [legacyModelOptions, setLegacyModelOptions] = useState<string[]>([]);
  const session = useRef(0);
  const draft = useRef(false);
  const [saving, setSaving] = useState(false);
  const [syncingModels, setSyncingModels] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [date, setDate] = useState('');
  const [channelType, setChannelType] = useState('');
  const [shopName, setShopName] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [phoneModels, setPhoneModels] = useState<Array<{ model: string; quantity: number | string }>>([]);
  const [drafts, setDrafts] = useState<Partial<Record<PhotoField, PhotoDraft[]>>>({});
  const uploaded = useRef(new WeakMap<File, string>());

  const isInbound = type === 'inbound';
  const groups = photoGroups[type].map(({ field, label }) => {
    const originals = field === 'packagePhotos'
      ? (record as InboundRecord | null)?.packagePhotos ?? emptyPhotos
      : record?.phonePhotos ?? emptyPhotos;
    return { field, label, originals, photos: drafts[field] ?? originals };
  });
  const changedGroups = groups.filter(({ photos, originals }) =>
    photos.length !== originals.length || photos.some((p, i) => p !== originals[i]));
  const photosChanged = changedGroups.length > 0;
  const isOrderLinkedOutbound = !isInbound
    && (record as OutboundRecord | null)?.source === 'order'
    && ((record as OutboundRecord | null)?.orderIds?.length || 0) > 0;
  const isLinkedPendingOutbound = isOrderLinkedOutbound
    && (record as OutboundRecord | null)?.outboundStatus === 'pending';

  const modelOptions = useMemo(() => {
    const labels = brands.flatMap(brand => (brand.products || []).flatMap(product => {
      const enabledSpecs = (product.specs || []).filter(spec => spec.enabled !== false);
      const specs = enabledSpecs.length > 0 ? enabledSpecs : [{ name: '默认' }];
      return specs.map(spec => {
        const base = [brand.brand, product.name].filter(Boolean).join(' / ');
        return spec.name && spec.name !== '默认' ? `${base} / ${spec.name}` : base;
      });
    }));
    // 旧记录可能不在当前型号字典中，继续作为选项保留，不改写历史数据。
    const catalogLabels = isInbound ? [...legacyModelOptions, ...labels] : labels;
    return Array.from(new Set([
      ...phoneModels.map(item => item.model).filter(Boolean),
      ...catalogLabels.filter(Boolean),
    ])).map(model => ({ label: model, value: model }));
  }, [brands, isInbound, legacyModelOptions, phoneModels]);

  useEffect(() => {
    ++session.current;
    draft.current = false;
    setSyncingModels(false);
    setSaving(false);
    uploaded.current = new WeakMap();
    setDrafts({});
    if (visible && record) {
      setCustomerName(record.customerName || '');
      setDate(isInbound ? (record as InboundRecord).inboundDate || '' : (record as OutboundRecord).outboundDate || '');
      if (isInbound) {
        setChannelType((record as InboundRecord).type || '');
        setShopName((record as InboundRecord).shopName || '');
      }
      setTrackingNumber((isInbound ? (record as InboundRecord).trackingNumber : (record as OutboundRecord).trackingNumber) || '');
      setPhoneModels(record.phoneModels?.map(m => ({ ...m })) || [{ model: '', quantity: 1 }]);
    }
    return () => { ++session.current; };
  }, [visible, record?._id, isInbound]);

  useEffect(() => {
    if (!visible || !record) {
      onDirtyChange?.(false);
      return;
    }
    const initialModels = record.phoneModels?.map(item => ({ ...item })) || [{ model: '', quantity: 1 }];
    const initialDate = isInbound ? (record as InboundRecord).inboundDate || '' : (record as OutboundRecord).outboundDate || '';
    const dirty = photosChanged || customerName !== (record.customerName || '')
      || date !== initialDate
      || trackingNumber !== (record.trackingNumber || '')
      || (isInbound && (
        channelType !== ((record as InboundRecord).type || '')
        || shopName !== ((record as InboundRecord).shopName || '')
      ))
      || (!isOrderLinkedOutbound && JSON.stringify(phoneModels) !== JSON.stringify(initialModels));
    draft.current = dirty;
    onDirtyChange?.(dirty);
  }, [channelType, customerName, date, isInbound, isOrderLinkedOutbound, onDirtyChange, phoneModels, photosChanged, record, shopName, trackingNumber, visible]);

  useEffect(() => {
    if (!visible || isOrderLinkedOutbound) return;
    if (isInbound) {
      void loadAllModels().then(setLegacyModelOptions);
      void loadBrands();
    } else {
      void loadBrands();
    }
  }, [isInbound, isOrderLinkedOutbound, loadAllModels, loadBrands, visible]);

  const addModelRow = () => {
    setPhoneModels(prev => [...prev, { model: '', quantity: 1 }]);
  };

  const removeModelRow = (index: number) => {
    setPhoneModels(prev => prev.filter((_, i) => i !== index));
  };

  const updateModelRow = (index: number, field: 'model' | 'quantity', value: string | number) => {
    setPhoneModels(prev => prev.map((item, i) =>
      i === index ? { ...item, [field]: field === 'quantity' && /^[1-9]\d*$/.test(String(value)) ? Number(value) : value } : item
    ));
  };

  const requestClose = () => {
    if (saving || (draft.current && !window.confirm('放弃本次记录修改？'))) return;
    onClose();
  };

  const handleSave = async () => {
    if (!record || saving || syncingModels) return;
    const id = session.current;
    const updateData: Record<string, unknown> = {};
    const validModels = phoneModels.filter(m => m.model);
    const modelsChanged = !isOrderLinkedOutbound && JSON.stringify(phoneModels) !== JSON.stringify(record.phoneModels || [{ model: '', quantity: 1 }]);
    if (customerName !== (record.customerName || '')) updateData.customerName = customerName;
    if (modelsChanged && validModels.some(m => typeof m.quantity !== 'number' || !Number.isSafeInteger(m.quantity) || m.quantity < 1)) {
      MessagePlugin.warning('数量请输入正整数');
      return;
    }
    if (modelsChanged) updateData.phoneModels = validModels;
    if (trackingNumber !== (record.trackingNumber || '')) updateData.trackingNumber = trackingNumber;
    if (isInbound) {
      const inbound = record as InboundRecord;
      if (date !== (inbound.inboundDate || '')) updateData.inboundDate = date;
      if (channelType !== (inbound.type || '')) updateData.type = channelType;
      if (shopName !== (inbound.shopName || '')) updateData.shopName = shopName;
    } else if (date !== ((record as OutboundRecord).outboundDate || '')) {
      updateData.outboundDate = date;
    }

    if (Object.keys(updateData).length) {
      if (!customerName) { MessagePlugin.warning('请输入客户名称'); return; }
      if (!date) { MessagePlugin.warning('请选择日期'); return; }
      if (!isOrderLinkedOutbound && !validModels.length) { MessagePlugin.warning('请至少添加一个手机型号'); return; }
    } else if (!photosChanged) {
      onClose();
      return;
    }
    const cleared = changedGroups.filter(group => !group.photos.length).map(group => group.label);
    if (cleared.length && !window.confirm(`确认移除此记录的全部${cleared.join('、')}？原文件仍保留在云存储中。`)) return;
    setSaving(true);
    try {
      for (const { field, photos } of changedGroups) {
        const folder = isInbound ? `inbound/${record._id}/${field}` : `outbound/${record._id}`;
        updateData[field] = await uploadRecordPhotos(folder, photos, uploaded.current);
        if (id !== session.current) return;
      }
      const success = await onSave(record._id, updateData);
      if (id !== session.current) return;

      if (success) {
        onDirtyChange?.(false);
        MessagePlugin.success('保存成功');
        onClose();
      } else {
        MessagePlugin.error('保存失败');
      }
    } catch (err) {
      MessagePlugin.error('保存失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      if (id === session.current) setSaving(false);
    }
  };

  const handleSyncFromOrders = async () => {
    if (!onSyncFromOrders || syncingModels || saving) return;
    const id = session.current;
    setSyncingModels(true);
    try {
      const result = await onSyncFromOrders();
      if (id !== session.current) return;
      if (!result.success) {
        MessagePlugin.error(result.errMsg || '从订单同步失败');
        return;
      }
      if (result.phoneModels) setPhoneModels(result.phoneModels.map(item => ({ ...item })));
      MessagePlugin.success(result.errMsg || '已从订单同步型号和数量');
    } catch (err) {
      if (id !== session.current) return;
      MessagePlugin.error('从订单同步失败: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      if (id === session.current) setSyncingModels(false);
    }
  };

  return (
    <Dialog
      className="order-form-dialog"
      header="编辑记录"
      visible={visible}
      onClose={requestClose}
      width="600px"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={requestClose} disabled={saving}>取消</Button>
          <Button theme="primary" onClick={handleSave} loading={saving} disabled={syncingModels}>保存</Button>
        </div>
      }
    >
      <div className="space-y-4 max-h-[65vh] overflow-y-auto">
        <div>
          <label className="block text-xs font-medium text-muted mb-1">客户名称</label>
          <Input value={customerName} onChange={(val) => setCustomerName(val as string)} placeholder="请输入客户名称" />
        </div>

        <div>
          <label className="block text-xs font-medium text-muted mb-1">
            {isInbound ? '入库日期' : '出库日期'}
          </label>
          <input
            type="date"
            className="order-basic-date-input w-full px-3 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>

        {isInbound && (
          <>
            <div>
              <label className="block text-xs font-medium text-muted mb-1">渠道类型</label>
              <Select
                value={channelType}
                onChange={(val) => setChannelType(val as string)}
                options={channelTypeOptions}
                placeholder="请选择渠道类型"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted mb-1">渠道名称</label>
              <Input value={shopName} onChange={(val) => setShopName(val as string)} placeholder="请输入渠道名称" />
            </div>
          </>
        )}
        <div>
          <label className="block text-xs font-medium text-muted mb-1">快递单号</label>
          <Input value={trackingNumber} onChange={(val) => setTrackingNumber(val as string)} placeholder="请输入快递单号" />
        </div>

        {visible && record && groups.map(({ field, label, originals, photos }) => (
          <RecordPhotoEditor key={`${record._id}-${field}`} label={label} originals={originals} photos={photos}
            disabled={saving || syncingModels} onChange={next => setDrafts(prev => ({ ...prev, [field]: next }))} />
        ))}

        {/* 手机型号列表 */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-muted">手机型号</label>
            {!isOrderLinkedOutbound && (
              <button onClick={addModelRow} className="text-primary text-sm flex items-center gap-1 hover:underline cursor-pointer">
                <Plus size={14} /> 添加型号
              </button>
            )}
          </div>
          {isOrderLinkedOutbound ? (
            <div className="rounded-lg border border-blue-100 bg-blue-50 p-3">
              <div className="space-y-2">
                {phoneModels.map((item, index) => (
                  <div key={`${item.model}-${index}`} className="flex items-center justify-between gap-3 text-sm text-gray-700">
                    <span>{item.model || '-'}</span>
                    <span className="shrink-0 text-gray-500">数量 {item.quantity || 0}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3 border-t border-blue-100 pt-3">
                <p className="text-xs leading-5 text-blue-700">
                  {isLinkedPendingOutbound
                    ? '型号和数量来自关联订单，订单修改后会自动同步。'
                    : '当前临时允许已完成出库的记录从关联订单重新同步。'}
                </p>
                <div className="flex shrink-0 gap-2">
                  {onSyncFromOrders && (
                    <Button
                      size="small"
                      variant="outline"
                      theme="primary"
                      icon={<RotateCw size={14} />}
                      loading={syncingModels}
                      onClick={handleSyncFromOrders}
                    >
                      从订单同步
                    </Button>
                  )}
                  {onEditLinkedOrders && (
                    <Button size="small" variant="outline" theme="primary" icon={<ExternalLink size={14} />} onClick={onEditLinkedOrders}>
                      查看关联订单
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {phoneModels.map((item, index) => (
                <div key={index} className="flex gap-2 items-center">
                  <Select
                    value={item.model}
                    onChange={(val) => updateModelRow(index, 'model', val as string)}
                    options={modelOptions}
                    placeholder="选择型号"
                    filterable
                    style={{ flex: 1 }}
                  />
                  <Input
                    value={String(item.quantity)}
                    onChange={(val) => updateModelRow(index, 'quantity', val as string)}
                    placeholder="数量"
                    style={{ width: 80 }}
                  />
                  <button
                    type="button"
                    aria-label="删除型号行"
                    onClick={() => removeModelRow(index)}
                    className="text-muted hover:text-danger p-1 cursor-pointer"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
