import { useEffect, useRef, useState } from 'react';
import { useTabDirty } from '../contexts/TabWorkspaceContext';
import { CopyableText } from '../components/ui/CopyableText';
import { StatusPill } from '../components/ui/StatusPill';
import { FilterCard, DataTableCard } from '../components/ui/TableCards';
import { Button, Drawer, Dialog, Input, MessagePlugin, Select, Table, Textarea } from 'tdesign-react';
import { Download, Plus, Printer, RefreshCw, Search, Truck } from 'lucide-react';
import { callFunction, getCurrentPermissionUserPayload, parseConsigneeInfo } from '../lib/cloudbase';
import { DirectSfPrintDialog } from '../components/DirectSfPrintDialog';
import { printSfPdf } from '../utils/sfPdfPrint';
import { usePermission } from '../hooks/usePermission';

type Status = 'pending' | 'unknown' | 'applied' | 'failed' | 'cancel_unknown' | 'cancelled';
type Contact = { contact: string; tel: string; address: string };
type Parcel = { cargoName: string; cargoCount: number; weight: number; payMethod: string; remark: string };
type Options = { sfConfigProfile: string; env: string; label: string; senderMap: Record<string, Contact>; prepaidEnabled: boolean; optionsFingerprint: string };
type Draft = { requestId: string; optionsFingerprint: string; senderKey: string; receiver: Contact; parcel: Parcel };
type Shipment = { _id: string; sfOrderId: string; sender: Contact; senderKey: string; receiver: Contact; parcel: Parcel;
  sfConfigProfile: string; env: string; status: Status; waybillNo: string; createdAt: string; createdBy: string; pdfCount: number; pluginPrintCount?: number; lastError: string };
const labels: Record<Status, string> = { pending: '生成中', unknown: '待确认', applied: '已出单', failed: '生成失败', cancel_unknown: '取消待确认', cancelled: '已取消' };
function ShipmentStatus({ status }: { status: Status }) {
  const theme = status === 'applied' ? 'success' : ['failed', 'cancel_unknown'].includes(status) ? 'danger' : status === 'cancelled' ? 'default' : 'warning';
  return <StatusPill theme={theme} label={labels[status]} />;
}
const empty = (): Draft => ({ requestId: '', optionsFingerprint: '', senderKey: '', receiver: { contact: '', tel: '', address: '' }, parcel: { cargoName: '手机', cargoCount: 1, weight: 0, payMethod: 'cod', remark: '' } });
const routeLabel = (r: { sfConfigProfile: string; env: string }) => `${r.sfConfigProfile === 'huichuan' ? '汇川' : '鸿城'} · ${r.env === 'production' ? '生产' : '沙箱'}`;
async function api<T>(action: string, data: object = {}): Promise<T> {
  const result = await callFunction<{ success: boolean; data: T; code?: string; errMsg?: string }>('manageDirectSf', { data: { action, ...data } });
  if (!result.success) throw Object.assign(new Error(result.errMsg || '直接寄件操作失败'), { code: result.code });
  return result.data;
}
export function DirectShipping({ embedded = false }: { embedded?: boolean } = {}) {
  const { can } = usePermission();
  const [rows, setRows] = useState<Shipment[]>([]), [page, setPage] = useState(1), [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState(''), [keyword, setKeyword] = useState(''), [searchField, setSearchField] = useState('name');
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [options, setOptions] = useState<Options | null>(null), [draft, setDraft] = useState<Draft>(empty), [open, setOpen] = useState(false), [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState<Draft | null>(null), [storageKey, setStorageKey] = useState('');
  const [detail, setDetail] = useState<Shipment | null>(null), [cancel, setCancel] = useState<Shipment | null>(null);
  const [pluginRecord, setPluginRecord] = useState<Shipment | null>(null);
  const [pdf, setPdf] = useState<{ url: string; fileName: string } | null>(null);
  const [pasteText, setPasteText] = useState(''), [parsing, setParsing] = useState(false);
  const initialDraft = useRef('');
  const [discardOpen, setDiscardOpen] = useState(false);
  const dirty = open && (!!pasteText || JSON.stringify(draft) !== initialDraft.current);
  useTabDirty(dirty, '直接寄件');
  const parseVersion = useRef(0);
  const lock = useRef(false), loadVersion = useRef(0);
  const filters = useRef({ status: '', keyword: '', searchField: 'name' });
  async function load(nextPage = page) {
    const version = ++loadVersion.current;
    setLoading(true);
    try {
      const data = await api<{ items: Shipment[]; hasMore: boolean }>('list', { ...filters.current, page: nextPage });
      if (version !== loadVersion.current) return;
      setRows(data.items); setPage(nextPage); setHasMore(data.hasMore); setError('');
    } catch (e) { if (version === loadVersion.current) setError((e as Error).message); }
    finally { if (version === loadVersion.current) setLoading(false); }
  }
  useEffect(() => { void load(1); void getCurrentPermissionUserPayload().then(user => {
    if (!user?.id) return;
    const key = `hc-direct-sf-pending:${user.id}`; setStorageKey(key);
    try { const saved = sessionStorage.getItem(key); if (saved) setPending(JSON.parse(saved)); } catch { /* Keep the list usable if session storage is blocked. */ }
  }).catch(() => {}); }, []);
  useEffect(() => () => { if (pdf) URL.revokeObjectURL(pdf.url); }, [pdf]);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await fn(); } catch (e) { MessagePlugin.error((e as Error).message); }
    finally { lock.current = false; setBusy(false); }
  }
  function clearPending() {
    if (storageKey) sessionStorage.removeItem(storageKey);
    setPending(null);
  }
  function resetRecognition() {
    ++parseVersion.current;
    setPasteText(''); setParsing(false);
  }
  function closeCreate() {
    if (busy || discardOpen) return;
    if (dirty) { setDiscardOpen(true); return; }
    resetRecognition(); setOpen(false);
  }
  useEffect(() => () => { ++parseVersion.current; }, []);
  async function recognizeReceiver() {
    if (parsing) return;
    if (!pasteText.trim()) { MessagePlugin.warning('请先粘贴收件人信息'); return; }
    const version = ++parseVersion.current;
    setParsing(true);
    try {
      const result = await parseConsigneeInfo(pasteText.trim());
      if (version !== parseVersion.current) return;
      if (!result || ![result.name, result.phone, result.address].some(value => value.trim())) {
        MessagePlugin.warning('未能识别出收件人信息，请手动填写'); return;
      }
      setDraft(current => ({ ...current, receiver: {
        contact: result.name.trim() || current.receiver.contact,
        tel: result.phone.trim() || current.receiver.tel,
        address: result.address.trim() || current.receiver.address,
      } }));
      setPasteText('');
      MessagePlugin.success('识别成功，请核对收件人信息');
    } catch (err) {
      if (version === parseVersion.current) MessagePlugin.error((err as Error).message || String(err));
    } finally {
      if (version === parseVersion.current) setParsing(false);
    }
  }
  async function newShipment() {
    await run(async () => {
      const config = await api<Options>('options'); setOptions(config);
      resetRecognition();
      const initial = { ...empty(), requestId: crypto.randomUUID(), optionsFingerprint: config.optionsFingerprint, senderKey: Object.keys(config.senderMap)[0] || '' };
      initialDraft.current = JSON.stringify(initial);
      setDraft(initial);
      setConfirm(false); setOpen(true);
    });
  }
  function review() {
    if (!draft.senderKey || !draft.receiver.contact.trim() || !/^\d{6,20}$/.test(draft.receiver.tel.replace(/[\s-]/g, '')) || !draft.receiver.address.trim() || !draft.parcel.cargoName.trim()) {
      MessagePlugin.warning('请填写寄件人、收件人、有效电话、完整地址和物品名称'); return;
    }
    if (!Number.isInteger(draft.parcel.cargoCount) || draft.parcel.cargoCount < 1 || draft.parcel.cargoCount > 999 || !Number.isFinite(draft.parcel.weight) || draft.parcel.weight < 0 || draft.parcel.weight > 999) {
      MessagePlugin.warning('请核对物品数量和重量'); return;
    }
    setConfirm(true);
  }
  function checkPending(payload: Draft) {
    return run(async () => {
      const existing = await api<Shipment>('get', { requestId: payload.requestId });
      if (!existing?._id) throw new Error('暂未查到原请求，请保留并恢复上次请求');
      clearPending();
      setOpen(false);
      setDetail(existing);
      await load(1);
    });
  }
  async function submit(payload = draft) {
    if (!can('directSf:create')) return;
    await run(async () => {
      if (!storageKey) throw new Error('尚未确认登录用户，请刷新页面后重试');
      // Save before the request so a lost response/reload can resume with the SAME key.
      sessionStorage.setItem(storageKey, JSON.stringify(payload)); setPending(payload);
      let record: Shipment;
      try { record = await api<Shipment>('create', payload); }
      catch (error) {
        if ((error as { code?: string }).code === 'DIRECT_SF_NOT_SUBMITTED') { clearPending(); setOpen(false); }
        throw error;
      }
      clearPending(); setOpen(false); setConfirm(false); setDetail(record);
      if (record.status === 'applied') MessagePlugin.success(`已生成运单 ${record.waybillNo}`);
      else MessagePlugin.warning(record.lastError || '寄件正在处理中，请在列表查询结果');
      await load(1);
    });
  }
  async function print(record: Shipment, downloadOnly = false) {
    await run(async () => {
      const requestPdf = () => api<{ pdfBase64: string; fileName: string; record: Shipment }>('print', { id: record._id });
      const result = downloadOnly ? await requestPdf() : await printSfPdf(requestPdf);
      setDetail(current => current?._id === record._id ? result.record : current);
      if (downloadOnly) {
        const bytes = Uint8Array.from(atob(result.pdfBase64), char => char.charCodeAt(0));
        setPdf({ url: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), fileName: result.fileName });
      } else MessagePlugin.success('面单已打开，请在打印窗口中确认打印');
      await load();
    });
  }
  async function query(record: Shipment) {
    await run(async () => {
      const next = await api<Shipment>('query', { id: record._id }); setDetail(next);
      if (next.status !== 'applied') MessagePlugin.warning(next.lastError || '结果仍待确认，请稍后再查，勿重复新建');
      await load();
    });
  }
  const sender = options?.senderMap[draft.senderKey];
  return <div className={embedded ? "min-w-0 space-y-4 tabular-nums" : "min-w-0 space-y-4 p-6"}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>{!embedded && <h1 className="flex items-center gap-2 text-xl font-semibold"><Truck size={22} />直接寄件</h1>}<p className="mt-1 text-sm text-gray-500">填写寄收件信息，生成顺丰单号与面单。</p></div>
      {can('directSf:create') && <Button icon={<Plus size={16} />} disabled={busy || !!pending} onClick={newShipment}>新建寄件</Button>}
    </div>
    {pending && <div className="rounded-lg border border-[#F5D0A9] bg-[#FFF8F0] p-4 text-sm text-[#904507]">
      上一次提交的响应尚未确认（{pending.receiver.contact}）。请先恢复该请求，避免重复寄件。
      <Button className="ml-3" variant="outline" disabled={!can('directSf:create')} loading={busy} onClick={() => submit(pending)}>恢复上次请求</Button>
      <Button className="ml-3" variant="outline" disabled={busy} onClick={() => checkPending(pending)}>仅核对已有记录</Button>
      <p className="mt-2 text-xs">查到原寄件记录后会自动解除新建限制。恢复会沿用上次请求，不重复生成单号。状态为“待确认”的记录请使用“查询结果”。</p>
    </div>}
    <FilterCard mobileCount={Number(!!keyword) + Number(!!status)}><form className="flex flex-wrap items-center gap-3" onSubmit={e => { e.preventDefault(); filters.current = { status, keyword, searchField }; void load(1); }}>
      <Select aria-label="查询字段" value={searchField} onChange={value => setSearchField(String(value))} style={{ width: 130 }} options={[{ label: '收件人姓名', value: 'name' }, { label: '收件电话', value: 'phone' }, { label: '快递单号', value: 'waybill' }]} />
      <Input aria-label="查询内容" placeholder="输入查询内容" value={keyword} onChange={setKeyword} clearable style={{ width: 220 }} />
      <Select aria-label="寄件状态" value={status} onChange={value => setStatus(String(value))} style={{ width: 140 }} options={[{ label: '全部状态', value: '' }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))]} />
      <Button type="submit" icon={<Search size={16} />} loading={loading}>查询</Button><Button variant="outline" icon={<RefreshCw size={16} />} onClick={() => load()}>刷新</Button>
    </form></FilterCard>
    {error && <div role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">{error}</div>}
    <DataTableCard pagination={<>
      <Button size="small" variant="outline" disabled={page === 1 || loading} onClick={() => load(page - 1)}>上一页</Button>
      <span className="text-sm text-muted">第 {page} 页</span>
      <Button size="small" variant="outline" disabled={!hasMore || loading} onClick={() => load(page + 1)}>下一页</Button>
    </>}>
      <Table rowKey="_id" tableLayout="fixed" size="small" hover stripe data={rows} loading={loading} empty={error ? '寄件记录读取失败，请重试' : '暂无直接寄件记录'} columns={[
        { colKey: 'receiver', title: '收件人', width: 135, cell: ({ row }) => <div><div>{row.receiver.contact}</div><div className="text-xs text-gray-500">{row.receiver.tel}</div></div> },
        { colKey: 'address', title: '收件地址', width: 200, cell: ({ row }) => row.receiver.address },
        { colKey: 'waybillNo', title: '快递单号', width: 158, cell: ({ row }) => <CopyableText value={row.waybillNo} label="快递单号" /> },
        { colKey: 'status', title: '状态', width: 110, cell: ({ row }) => <ShipmentStatus status={row.status} /> },
        { colKey: 'payment', title: '运费 / 账号', width: 134, cell: ({ row }) => <div>{row.parcel.payMethod === 'prepaid' ? '寄付月结' : '到付'}<div className="text-xs text-gray-500">{routeLabel(row)}</div></div> },
        { colKey: 'createdAt', title: '创建时间', width: 136, cell: ({ row }) => new Date(row.createdAt).toLocaleString('zh-CN') },
        { colKey: 'actions', title: '操作', width: 206, fixed: 'right', cell: ({ row }) => <div className="flex flex-wrap gap-1">
          <Button variant="text" size="small" onClick={() => setDetail(row)}>详情</Button>
          {['pending', 'unknown'].includes(row.status) && <Button variant="text" size="small" disabled={busy} onClick={() => query(row)}>查询结果</Button>}
          {row.status === 'applied' && can('directSf:print') && <Button variant="text" size="small" disabled={busy} onClick={() => setPluginRecord(row)}>{row.pluginPrintCount ? '再次插件打印' : '插件打印'}</Button>}
          {['applied', 'cancel_unknown'].includes(row.status) && can('directSf:cancel') && <Button variant="text" theme="danger" size="small" disabled={busy} onClick={() => setCancel(row)}>{row.status === 'cancel_unknown' ? '重试取消' : '取消寄件'}</Button>}
        </div> },
      ]} />
    </DataTableCard>
    <Dialog header="放弃本次寄件填写？" visible={discardOpen} onClose={() => setDiscardOpen(false)}
      cancelBtn="继续填写" confirmBtn={{ content: '放弃填写', theme: 'danger' }}
      onConfirm={() => { resetRecognition(); setDiscardOpen(false); setOpen(false); setConfirm(false); }}>
      {pending ? '仅关闭表单，上次未确认的请求仍可恢复。' : '收件人、地址和物品等未提交内容将被清空。'}
    </Dialog>
    <Dialog className="order-form-dialog direct-shipping-form" closeOnEscKeydown={!discardOpen && !busy} header={confirm ? '确认寄件信息' : '新建直接寄件'} visible={open} width="min(680px, 96vw)" placement="center" closeOnOverlayClick={false} onClose={context => { if (context.trigger !== 'cancel') closeCreate(); }}
      confirmBtn={{ content: confirm ? '确认生成单号' : '下一步：核对信息', loading: busy, disabled: !!pending || parsing }} onConfirm={() => confirm ? submit() : review()}
      cancelBtn={{ content: confirm ? '返回修改' : '取消', disabled: busy }} onCancel={() => confirm ? setConfirm(false) : closeCreate()}>
      <div className="space-y-4 text-sm">
        {options && <div className="rounded-lg bg-blue-50 p-3 text-blue-800">{routeLabel(options)}{options.env === 'production' && ' · 将生成真实顺丰运单'}</div>}
        {confirm ? <div className="space-y-3"><p><b>寄件：</b>{sender?.contact} / {sender?.tel}<br />{sender?.address}</p><p><b>收件：</b>{draft.receiver.contact} / {draft.receiver.tel}<br />{draft.receiver.address}</p><p><b>物品：</b>{draft.parcel.cargoName} × {draft.parcel.cargoCount}，{draft.parcel.weight ? `${draft.parcel.weight} 千克` : '重量待快递员核定'}</p><p><b>运费：</b>{draft.parcel.payMethod === 'prepaid' ? '寄付月结' : '到付'}</p><p><b>备注：</b>{draft.parcel.remark || '无'}</p></div> : <>
          <label className="block space-y-1"><span>寄件人 *</span><Select value={draft.senderKey} onChange={value => setDraft({ ...draft, senderKey: String(value) })} options={Object.entries(options?.senderMap || {}).map(([value, person]) => ({ value, label: `${value} · ${person.contact} ${person.tel}` }))} /></label>
          <p className="text-gray-500">{sender?.address}</p>
          <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2"><span className="font-medium text-blue-600">粘贴识别</span><span className="text-xs text-gray-500">粘贴包含姓名、电话、地址的文本，AI 自动识别填入</span></div>
            <div className="flex items-start gap-2">
              <Textarea aria-label="待识别收件人信息" placeholder="例：张三 13800138000 北京市朝阳区建国路88号" value={pasteText} onChange={setPasteText} disabled={parsing} autosize={{ minRows: 2, maxRows: 4 }} className="flex-1" />
              <Button theme="primary" loading={parsing} onClick={recognizeReceiver}>识别</Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">{(['contact', 'tel'] as const).map(field => <label key={field} className="block space-y-1"><span>{field === 'contact' ? '收件人姓名' : '收件电话'} *</span><Input aria-label={field === 'contact' ? '收件人姓名' : '收件电话'} disabled={parsing} maxlength={field === 'contact' ? 60 : 20} value={draft.receiver[field]} onChange={value => setDraft({ ...draft, receiver: { ...draft.receiver, [field]: value } })} /></label>)}</div>
          <label className="block space-y-1"><span>完整收件地址 *</span><Textarea aria-label="完整收件地址" disabled={parsing} placeholder="省、市、区、街道及门牌号" maxlength={250} value={draft.receiver.address} onChange={value => setDraft({ ...draft, receiver: { ...draft.receiver, address: value } })} /></label>
          <div className="grid grid-cols-2 gap-4"><label className="block space-y-1"><span>物品名称 *</span><Input aria-label="物品名称" maxlength={60} value={draft.parcel.cargoName} onChange={value => setDraft({ ...draft, parcel: { ...draft.parcel, cargoName: value } })} /></label>
            <label className="block space-y-1"><span>物品数量 *（同一包裹内）</span><Input aria-label="物品数量" type="number" value={String(draft.parcel.cargoCount)} onChange={value => setDraft({ ...draft, parcel: { ...draft.parcel, cargoCount: Number(value) } })} /></label>
            <label className="block space-y-1"><span>预估重量（千克，0 表示不填）</span><Input aria-label="预估重量" type="number" value={String(draft.parcel.weight)} onChange={value => setDraft({ ...draft, parcel: { ...draft.parcel, weight: Number(value) } })} /></label>
            <label className="block space-y-1"><span>运费方式 *</span><Select value={draft.parcel.payMethod} onChange={value => setDraft({ ...draft, parcel: { ...draft.parcel, payMethod: String(value) } })} options={[{ label: '到付', value: 'cod' }, { label: '寄付月结', value: 'prepaid', disabled: !options?.prepaidEnabled }]} /></label></div>
          <label className="block space-y-1"><span>面单备注</span><Textarea aria-label="面单备注" maxlength={100} value={draft.parcel.remark} onChange={value => setDraft({ ...draft, parcel: { ...draft.parcel, remark: value } })} /></label>
        </>}
      </div>
    </Dialog>
    <Drawer header="寄件详情" visible={!!detail} size="min(560px, 92vw)" closeOnEscKeydown={!pluginRecord && !cancel && !pdf} onClose={() => setDetail(null)}
      footer={<div className="flex flex-wrap justify-end gap-2">
        {detail && ['pending', 'unknown'].includes(detail.status) && <Button loading={busy} onClick={() => query(detail)}>查询结果</Button>}
        {detail && ['applied', 'cancel_unknown'].includes(detail.status) && can('directSf:cancel') &&
          <Button theme="danger" variant="outline" disabled={busy} onClick={() => setCancel(detail)}>{detail.status === 'cancel_unknown' ? '重试取消' : '取消寄件'}</Button>}
        {detail?.status === 'applied' && can('directSf:print') && <>
          <Button icon={<Printer size={16} />} disabled={busy} onClick={() => setPluginRecord(detail)}>插件打印</Button>
          <Button variant="outline" icon={<Download size={16} />} disabled={busy} onClick={() => print(detail, true)}>下载 PDF</Button>
        </>}
        <Button variant="outline" onClick={() => setDetail(null)}>关闭</Button>
      </div>}>
      {detail && <div className="space-y-4 text-sm tabular-nums">
        <section className="rounded-xl bg-blue-50 p-4">
          <div className="flex items-center justify-between"><ShipmentStatus status={detail.status} /><span>{routeLabel(detail)}</span></div>
          <h3 className="mt-2 break-all text-xl font-semibold text-ink">{detail.waybillNo || '暂无运单号'}</h3>
          <p className="mt-1 text-xs text-muted">创建人 {detail.createdBy} · 寄件编号 {detail.sfOrderId}</p>
        </section>
        {detail.lastError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{detail.lastError}</p>}
        <section className="glass-card divide-y divide-line px-4">
          {([['寄件人', detail.sender], ['收件人', detail.receiver]] as const).map(([label, person]) =>
            <div key={label} className="py-3">
              <h3 className="text-xs text-muted">{label}</h3>
              <p className="my-1 font-medium">{person.contact} · {person.tel}</p>
              <p className="break-all">{person.address}</p>
            </div>)}
        </section>
        <section className="glass-card space-y-2 p-4">
          <h3 className="font-semibold">物品与运费</h3>
          <p>{detail.parcel.cargoName} × {detail.parcel.cargoCount} · {detail.parcel.payMethod === 'prepaid' ? '寄付月结' : '到付'}</p>
          <p className="break-all text-muted">备注 {detail.parcel.remark || '无'}</p>
        </section>
        <section className="glass-card space-y-2 p-4">
          <h3 className="font-semibold">打印统计</h3>
          <p>插件已发送 {detail.pluginPrintCount || 0} 次 · PDF 已生成 {detail.pdfCount} 次</p>
          {detail.status !== 'applied' && <p className="text-muted">未确认或已取消的运单请勿使用面单。</p>}
        </section>
      </div>}
    </Drawer>
    {pluginRecord && <DirectSfPrintDialog record={pluginRecord} onClose={() => setPluginRecord(null)} onPrinted={() => { void load(); }} onPdfPrint={() => print(pluginRecord)} />}
    <Dialog className="order-form-dialog" header="取消直接寄件" visible={!!cancel} onClose={() => !busy && setCancel(null)} confirmBtn={{ content: '确认取消', theme: 'danger', loading: busy }} onConfirm={() => run(async () => {
      const record = await api<Shipment>('cancel', { id: cancel!._id }); setCancel(null); setDetail(record); await load();
      if (record.status === 'cancelled') MessagePlugin.success('顺丰已确认取消'); else MessagePlugin.warning(record.lastError);
    })}><p>取消 {cancel?.receiver.contact} 的运单 {cancel?.waybillNo}？结果以顺丰确认为准；已揽收的包裹可能无法取消。</p></Dialog>
    <Dialog className="order-form-dialog" header="面单已准备好" visible={!!pdf} footer={false} onClose={() => setPdf(null)}><div className="space-y-4 text-sm"><p>打开 PDF 后，使用浏览器或 PDF 阅读器打印。</p><div className="flex gap-4"><a className="text-blue-600" href={pdf?.url} target="_blank" rel="noreferrer">打开面单并打印</a><a className="text-blue-600" href={pdf?.url} download={pdf?.fileName}>保存 PDF</a></div></div></Dialog>
  </div>;
}
