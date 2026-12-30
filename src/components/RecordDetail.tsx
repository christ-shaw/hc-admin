import { useState, useEffect, useCallback, useRef } from 'react';
import { Button, Dialog, Drawer, Loading } from 'tdesign-react';
import { History, RotateCw } from 'lucide-react';
import { InboundRecord, OutboundRecord } from '../types';
import { OUTBOUND_STATUS_MAP } from '../data/dict';
import { formatDate, getOutboundRecipientName, getTotalQuantity } from '../utils/format';
import { useLogs } from '../hooks/useLogs';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { getCloudFileURLs } from '../lib/cloudbase';
import { StatusPill } from './ui/StatusPill';

interface RecordDetailProps {
  visible: boolean;
  record: InboundRecord | OutboundRecord | null;
  type: 'inbound' | 'outbound';
  onClose: () => void;
  onEdit?: () => void;
  onViewLinkedOrders?: () => void;
  onDelete?: () => void;
  deleteConfirmVisible?: boolean;
}

export function getNormalizedOutboundStatus(record: Pick<OutboundRecord, 'outboundStatus'>): 'pending' | 'completed' | 'cancelled' {
  return record.outboundStatus || 'completed';
}

export function getOutboundStatusPillTheme(status: 'pending' | 'completed' | 'cancelled'): 'success' | 'warning' | 'default' {
  if (status === 'cancelled') return 'default';
  if (status === 'pending') return 'warning';
  return 'success';
}

export function RecordDetail({ visible, record, type, onClose, onEdit, onViewLinkedOrders, onDelete, deleteConfirmVisible }: RecordDetailProps) {
  const { fetchRecordHistory } = useLogs();
  const dictionaries = useDictionaries();
  const [imageUrls, setImageUrls] = useState<Record<string, string | null>>({});
  const [imagesLoading, setImagesLoading] = useState(false);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (deleteConfirmVisible || !deleteTrigger.current) return;
    if (visible) deleteTrigger.current.focus();
    deleteTrigger.current = null;
  }, [deleteConfirmVisible, visible]);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<Array<Record<string, unknown>>>([]);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');
  const historyRequestIdRef = useRef(0);
  const activeRecordIdRef = useRef<string | undefined>(record?._id);
  activeRecordIdRef.current = record?._id;

  const isInbound = type === 'inbound';
  const inboundPackagePhotos = isInbound ? (record as InboundRecord | null)?.packagePhotos : undefined;

  // 切换记录时清空前一条修改历史，避免串单显示
  useEffect(() => {
    historyRequestIdRef.current += 1;
    setHistoryData([]);
    setHistoryError(null);
    setHistoryLoading(false);
    setHistoryVisible(false);
    setPreviewVisible(false);
    setPreviewSrc('');
  }, [record?._id]);

  // 当 record 变化时，重置并加载图片
  useEffect(() => {
    const phonePhotos = record?.phonePhotos;
    const allPhotos = [...(inboundPackagePhotos || []), ...(phonePhotos || [])];

    if (allPhotos.length === 0) {
      setImageUrls({});
      setImagesLoading(false);
      return;
    }

    let cancelled = false;
    setImagesLoading(true);
    setImageUrls({});

    (async () => {
      try {
        const fileList = await getCloudFileURLs(allPhotos);
        if (cancelled) return;
        const resolvedMap = new Map(fileList.map(item => [item.fileID, item.tempFileURL || '']));
        const urls: Record<string, string | null> = {};
        for (const photo of allPhotos) {
          const url = resolvedMap.get(photo) || (/^https?:\/\//i.test(photo) ? photo : '');
          urls[photo] = url || null;
        }
        setImageUrls(urls);
      } catch {
        if (!cancelled) {
          const fallback: Record<string, string | null> = {};
          for (const photo of allPhotos) {
            fallback[photo] = /^https?:\/\//i.test(photo) ? photo : null;
          }
          setImageUrls(fallback);
        }
      } finally {
        if (!cancelled) setImagesLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [record?._id, record?.phonePhotos, inboundPackagePhotos]);

  const loadHistory = useCallback(async () => {
    const targetRecordId = record?._id;
    if (!targetRecordId) return;
    const requestId = ++historyRequestIdRef.current;
    setHistoryVisible(true);
    setHistoryLoading(true);
    setHistoryError(null);
    setHistoryData([]);
    try {
      const result = await fetchRecordHistory(targetRecordId);
      if (requestId !== historyRequestIdRef.current || activeRecordIdRef.current !== targetRecordId) return;
      if (result?.success) {
        setHistoryData((result.data || []) as Array<Record<string, unknown>>);
      } else {
        setHistoryError('历史加载失败');
      }
    } catch {
      if (requestId !== historyRequestIdRef.current || activeRecordIdRef.current !== targetRecordId) return;
      setHistoryError('历史加载失败');
    } finally {
      if (requestId === historyRequestIdRef.current && activeRecordIdRef.current === targetRecordId) {
        setHistoryLoading(false);
      }
    }
  }, [record?._id, fetchRecordHistory]);

  const previewClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!previewVisible && !historyVisible) return;
    const trigger = document.activeElement;
    if (previewVisible) previewClose.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !previewClose.current?.getClientRects().length) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      setPreviewVisible(false);
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [previewVisible, historyVisible]);

  if (!record) return null;

  const packagePhotos = inboundPackagePhotos || [];
  const phonePhotos = record.phonePhotos || [];
  const outboundStatus = isInbound ? null : getNormalizedOutboundStatus(record as OutboundRecord);
  const totalQuantity = getTotalQuantity(record);
  const titleName = isInbound ? (record.customerName || '-') : (getOutboundRecipientName(record as OutboundRecord) || '-');

  return (
    <>
      <Drawer
        header={isInbound ? '入库记录详情' : '出库记录详情'}
        visible={visible}
        closeOnEscKeydown={!historyVisible && !previewVisible && !deleteConfirmVisible}
        onClose={onClose}
        size="min(580px, 92vw)"
        footer={
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="text"
              theme="primary"
              icon={<History size={15} />}
              onClick={loadHistory}
            >
              修改历史
            </Button>
            <div className="flex items-center gap-2">
              {onEdit && (
                <Button theme="primary" className="h-9 rounded-lg" onClick={onEdit}>
                  编辑
                </Button>
              )}
              {onDelete && (
                <Button theme="danger" variant="outline" className="h-9 rounded-lg" onClick={event => { deleteTrigger.current = event.currentTarget as HTMLButtonElement; onDelete(); }}>
                  删除
                </Button>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* 顶部摘要条 */}
          <div className="rounded-xl border border-[#DCE8FF] bg-[#F5F9FF] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted">{isInbound ? '客户名称' : '收件人'}</p>
                <p className="mt-1 text-base font-semibold text-ink break-all">{titleName}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {outboundStatus && (
                    <StatusPill
                      theme={getOutboundStatusPillTheme(outboundStatus)}
                      label={OUTBOUND_STATUS_MAP[outboundStatus]}
                    />
                  )}
                  <StatusPill
                    theme={record.hasIssue ? 'danger' : 'default'}
                    label={record.hasIssue ? '有异常' : '正常'}
                  />
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xs text-muted">手机总数</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-primary">
                  {totalQuantity}
                  <span className="ml-1 text-xs font-normal text-muted">台</span>
                </p>
              </div>
            </div>
          </div>

          {/* 基本信息 */}
          <section className="glass-card p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">基本信息</h3>
              {!isInbound && onViewLinkedOrders && (
                <Button size="small" variant="outline" theme="primary" onClick={onViewLinkedOrders}>
                  查看关联订单
                </Button>
              )}
            </div>
            <DetailRow
              label={isInbound ? '入库时间' : '出库时间'}
              value={<span className="tabular-nums">{formatDate(isInbound ? (record as InboundRecord).inboundDate : (record as OutboundRecord).outboundDate, 'record')}</span>}
            />
            {isInbound && (
              <>
                <DetailRow label="销售人员" value={dictionaries.getLabel(DICT_CODES.salesperson, (record as InboundRecord).salesperson?.trim()) || '—'} />
                <DetailRow label="渠道类型" value={dictionaries.getLabel(DICT_CODES.channelType, (record as InboundRecord).type) || '-'} />
                <DetailRow label="渠道名称" value={(record as InboundRecord).shopName || '-'} />
              </>
            )}
            <DetailRow
              label="快递单号"
              value={<span className="tabular-nums break-all">{record.trackingNumber || '-'}</span>}
            />
          </section>

          {/* 手机型号明细 */}
          <section className="glass-card overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#EEF0F2]">
              <h3 className="text-sm font-semibold text-ink">手机型号明细</h3>
              <span className="text-xs tabular-nums text-muted">共 {record.phoneModels?.length || 0} 项 · {totalQuantity} 台</span>
            </div>
            {record.phoneModels && record.phoneModels.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="bg-[#F7F8FA] text-xs font-medium text-muted">
                    <tr>
                      <th className="px-4 py-2">手机型号</th>
                      <th className="px-4 py-2 text-right w-24">数量</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF0F2]">
                    {record.phoneModels.map((m, i) => (
                      <tr key={`${m.model}-${i}`}>
                        <td className="px-4 py-2 text-ink">{m.model || '-'}</td>
                        <td className="px-4 py-2 text-right font-medium tabular-nums text-ink">{m.quantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-4 py-4 text-sm text-muted">暂无型号明细</p>
            )}
          </section>

          {/* 现场照片 */}
          {((isInbound && packagePhotos.length > 0) || phonePhotos.length > 0) && (
            <section className="glass-card p-4 space-y-4">
              <h3 className="text-sm font-semibold text-ink">现场照片</h3>
              {isInbound && packagePhotos.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted mb-2">包裹照片（{packagePhotos.length}）</p>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {packagePhotos.map((photo, i) => (
                      <PhotoItem
                        key={`pkg-${record._id}-${i}`}
                        photo={photo}
                        loading={imagesLoading && !(photo in imageUrls)}
                        src={imageUrls[photo]}
                        onPreview={(src) => { setPreviewSrc(src); setPreviewVisible(true); }}
                      />
                    ))}
                  </div>
                </div>
              )}

              {phonePhotos.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted mb-2">{isInbound ? '手机照片' : '出库照片'}（{phonePhotos.length}）</p>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {phonePhotos.map((photo, i) => (
                      <PhotoItem
                        key={`phone-${record._id}-${i}`}
                        photo={photo}
                        loading={imagesLoading && !(photo in imageUrls)}
                        src={imageUrls[photo]}
                        onPreview={(src) => { setPreviewSrc(src); setPreviewVisible(true); }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 备注（空备注省略卡片） */}
          {record.remark && record.remark.trim() !== '' && (
            <section className="glass-card p-4">
              <h3 className="mb-1.5 text-sm font-semibold text-ink">备注</h3>
              <p className="text-sm text-ink whitespace-pre-wrap break-words leading-6">{record.remark}</p>
            </section>
          )}
        </div>
      </Drawer>

      {/* 修改历史弹窗 */}
      <Dialog
        className="order-form-dialog"
        header="修改历史"
        visible={historyVisible}
        onClose={() => setHistoryVisible(false)}
        width="620px"
        footer={null}
      >
        {historyLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
            <Loading size="small" />
            <span>正在加载修改历史...</span>
          </div>
        ) : historyError ? (
          <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
            <p className="text-sm text-[#AD3040]">{historyError}</p>
            <Button size="small" variant="outline" icon={<RotateCw size={14} />} onClick={loadHistory}>
              重试
            </Button>
          </div>
        ) : historyData.length === 0 ? (
          <p className="text-center text-sm text-muted py-8">暂无修改历史</p>
        ) : (
          <div className="space-y-4 max-h-[60vh] overflow-auto">
            {historyData.map((item, i) => (
              <div key={i} className="border border-[#E7EAF0] rounded-xl overflow-hidden">
                <div className="bg-[#F7F8FA] px-4 py-2 text-xs flex flex-wrap items-center gap-3">
                  <span className="text-primary font-semibold tabular-nums">#{i + 1}</span>
                  <span className="text-muted tabular-nums">
                    {formatDate((item.operationTime || item.modifiedAt) as string | { $date: string })}
                  </span>
                  <span className="text-[#006747] font-medium">
                    {(item.operator || item.modifiedBy || '-') as string}
                  </span>
                </div>
                {(item.changes as Array<Record<string, unknown>>)?.length > 0 && (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-[#F7F8FA] text-muted border-t border-[#EEF0F2]">
                        <th className="px-3 py-2 text-left font-medium">字段</th>
                        <th className="px-3 py-2 text-left font-medium">旧值</th>
                        <th className="px-3 py-2 text-left font-medium">新值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(item.changes as Array<Record<string, unknown>>).map((change, j) => (
                        <tr key={j} className="border-t border-[#EEF0F2]">
                          <td className="px-3 py-2 font-medium text-ink">
                            {change.field === 'phonePhotos' ? (isInbound ? '手机照片' : '出库照片')
                              : change.field === 'packagePhotos' ? '包裹照片' : change.field as string}
                          </td>
                          <td className="px-3 py-2 text-[#AD3040] bg-[#FDECEC]/60">
                            <pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify(change.oldValue, null, 2)}</pre>
                          </td>
                          <td className="px-3 py-2 text-[#006747] bg-[#E8F8F2]/60">
                            <pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify(change.newValue, null, 2)}</pre>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        )}
      </Dialog>

      {/* 照片预览弹窗 */}
      {previewVisible && (
        <div
          className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center"
          onClick={() => setPreviewVisible(false)}
        >
          <button
            type="button"
            ref={previewClose} aria-label="关闭照片预览"
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/20 hover:bg-white/40 flex items-center justify-center text-white text-xl cursor-pointer z-10"
            onClick={() => setPreviewVisible(false)}
          >
            ✕
          </button>
          <img
            src={previewSrc}
            alt="照片预览"
            className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-2 border-b border-[#EEF0F2] last:border-b-0">
      <span className="w-20 text-xs text-muted flex-shrink-0 pt-0.5">{label}</span>
      <div className="min-w-0 flex-1 text-[13px] text-ink">{value}</div>
    </div>
  );
}

export function PhotoItem({
  photo,
  loading,
  src,
  onPreview,
}: {
  photo: string;
  loading: boolean;
  src: string | null | undefined;
  onPreview: (src: string) => void;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [photo, src]);

  if (loading) {
    return (
      <div className="w-full h-20 rounded-lg border border-[#E7EAF0] bg-[#F7F8FA] flex items-center justify-center text-muted text-xs">
        加载中...
      </div>
    );
  }

  if (!src || imgError) {
    return (
      <div className="w-full h-20 rounded-lg border border-[#F5C2C7] bg-[#FFF7F7] flex items-center justify-center text-[#AD3040] text-xs px-2 text-center">
        照片加载失败
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreview(src)}
      className="block w-full h-20 overflow-hidden rounded-lg border border-[#E7EAF0] hover:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
    >
      <img
        src={src}
        alt="现场照片"
        onError={() => setImgError(true)}
        className="w-full h-full object-cover hover:opacity-90 cursor-zoom-in"
      />
    </button>
  );
}
