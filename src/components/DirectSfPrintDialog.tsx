import { useEffect, useState } from 'react';
import { Button, Dialog, MessagePlugin, Select } from 'tdesign-react';
import { Eye, FileText, Printer, RefreshCw } from 'lucide-react';
import { callFunction } from '../lib/cloudbase';
import { detectSfPrintPlatform, executeSfPluginPrint, getSfPrintPlugin, getSfPrinters, isTrustedSfDownloadUrl, setSfPrinter,
  type SfPluginPrintData, type SfPrintEnv, type SfPrinter, type SfSdkResult } from '../utils/sfPrintPlugin';

type Shipment = { _id: string; waybillNo: string };
type Config = { partnerID: string; env: SfPrintEnv; sfConfigProfile: string; pluginPrintEnabled: boolean };
type Prepared = SfPluginPrintData & Config;
type Recorded = { status: 'succeeded' | 'previewed' | 'failed' | 'expired'; counted: boolean };
async function api<T>(action: string, id: string, data: object = {}): Promise<T> {
  const result = await callFunction<{ success: boolean; data: T; errMsg?: string }>('manageDirectSf', { data: { action, id, ...data } });
  if (!result.success) throw new Error(result.errMsg || '直接寄件插件请求失败');
  return result.data;
}
function waitForPlugin<T>(promise: Promise<T>, ms = 20000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('顺丰插件响应超时，请检查插件后刷新页面')), ms);
    promise.then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
}
function pluginMessage(result: SfSdkResult) {
  if (result.code === 2) return '未检测到顺丰云打印插件，请安装后刷新页面';
  if (result.code === 3) return '顺丰云打印插件版本过低，请升级后刷新页面';
  if (result.code === 4) return '顺丰打印组件仍在加载，请稍后刷新';
  return result.msg || `插件返回代码 ${result.code}`;
}
export function DirectSfPrintDialog({ record, onClose, onPrinted, onPdfPrint }: {
  record: Shipment; onClose: () => void; onPrinted: () => void; onPdfPrint: () => Promise<void>;
}) {
  const platform = detectSfPrintPlatform();
  const [config, setConfig] = useState<Config | null>(null), [printers, setPrinters] = useState<SfPrinter[]>([]);
  const [printer, setPrinter] = useState(''), [error, setError] = useState(''), [downloadUrl, setDownloadUrl] = useState('');
  const [working, setWorking] = useState(''), [refresh, setRefresh] = useState(0), [ready, setReady] = useState(false);
  useEffect(() => {
    if (platform !== 'windows') return;
    let active = true;
    setWorking('init'); setError(''); setReady(false); setDownloadUrl('');
    (async () => {
      const cfg = await api<Config>('pluginBootstrap', record._id);
      if (!active) return;
      setConfig(cfg);
      if (!cfg.pluginPrintEnabled) throw new Error('该运单所属账号和环境未开启插件打印，请联系管理员在顺丰配置中开启');
      const { instance, initResult } = await waitForPlugin(getSfPrintPlugin(cfg.partnerID, cfg.env));
      if (!active) return;
      if (initResult.downloadUrl && isTrustedSfDownloadUrl(initResult.downloadUrl)) setDownloadUrl(initResult.downloadUrl);
      if (initResult.code !== 1) throw new Error(pluginMessage(initResult));
      const found = await waitForPlugin(getSfPrinters(instance));
      if (!active) return;
      if (found.code !== 1) throw new Error(pluginMessage(found));
      const next = found.printers || [];
      const saved = localStorage.getItem(`sf.print.printer.${cfg.env}`);
      const name = next.find(p => p.name === saved)?.name || next[0]?.name || '';
      setPrinters(next); setPrinter(name); setReady(true);
      if (!name) setError('未找到打印机，请连接打印机后刷新');
    })().catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setWorking(''); });
    return () => { active = false; };
  }, [record._id, platform, refresh]);
  async function execute(operation: 'print' | 'preview', retryOfRequestID = ''): Promise<string> {
    const prepared = await api<Prepared>('pluginPrepare', record._id, { operation, retryOfRequestID });
    let callback: SfSdkResult;
    let dispatched = false;
    try {
      if (prepared.env !== config?.env || prepared.partnerID !== config.partnerID || prepared.sfConfigProfile !== config.sfConfigProfile) throw new Error('打印账号或环境不一致，请关闭后重试');
      const { instance } = await waitForPlugin(getSfPrintPlugin(prepared.partnerID, prepared.env));
      setSfPrinter(instance, printer);
      dispatched = true;
      callback = await waitForPlugin(executeSfPluginPrint(instance, {
        requestID: prepared.requestID, accessToken: prepared.accessToken, templateCode: prepared.templateCode,
        ...(prepared.customTemplateCode ? { customTemplateCode: prepared.customTemplateCode } : {}),
        version: prepared.version, documents: prepared.documents,
      }, operation), 120000);
    } catch {
      // The SDK may have submitted before failing. Never automatically resend an uncertain job.
      if (dispatched) throw new Error('插件结果未确认，请先核对打印机，勿立即重复打印；会话最多 10 分钟后解锁。');
      callback = { code: -1, msg: '插件未确认结果，请核对打印机后再操作' };
    }
    let result: Recorded;
    try { result = await api<Recorded>('pluginRecord', record._id, { requestID: prepared.requestID, operation,
      code: callback.code, apiResultCode: callback.apiResultCode || '', msg: callback.msg || '', printerName: printer }); }
    catch { throw new Error('插件可能已发送面单，但结果登记失败。请先核对打印机，勿立即重复打印；会话最多 10 分钟后解锁。'); }
    if (!retryOfRequestID && result.status === 'failed' && callback.code === 12 && callback.apiResultCode === 'A1011') return execute(operation, prepared.requestID);
    if (result.status === 'expired') throw new Error('打印会话已过期，结果未计入次数，请核对打印机');
    if (result.status === 'previewed') return '预览已完成';
    if (result.status === 'succeeded' && result.counted) return '顺丰面单已发送到打印机';
    throw new Error(pluginMessage(callback));
  }
  async function print(operation: 'print' | 'preview') {
    if (working || !ready || !printer) return;
    setWorking(operation); setError('');
    try {
      localStorage.setItem(`sf.print.printer.${config!.env}`, printer);
      MessagePlugin.success(await execute(operation));
      onPrinted();
      if (operation === 'print') onClose();
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(''); }
  }
  return <Dialog header="直接寄件 · 插件打印" visible width="620px" footer={false} onClose={() => !working && onClose()}>
    <div className="space-y-4 text-sm">
      <p>运单号：{record.waybillNo}</p>
      {platform === 'windows' ? <div className="space-y-3">
        <p>使用顺丰云打印插件，直接将面单发送到所选打印机。</p>
        <div className="flex gap-2"><Select aria-label="插件打印机" className="flex-1" value={printer} placeholder="请选择打印机" disabled={!!working || !ready}
          options={printers.map(p => ({ label: p.name, value: p.name }))} onChange={value => setPrinter(String(value))} />
          <Button variant="outline" icon={<RefreshCw size={16} />} disabled={!!working} onClick={() => setRefresh(n => n + 1)}>刷新</Button></div>
        {working === 'init' && <p>正在检测顺丰插件和打印机…</p>}
        {error && <p className="rounded bg-amber-50 p-3 text-amber-800" role="alert">{error}</p>}
        {downloadUrl && <a href={downloadUrl} target="_blank" rel="noreferrer" className="text-blue-600 underline">下载顺丰打印插件</a>}
        <div className="flex gap-2"><Button icon={<Printer size={16} />} disabled={!ready || !printer || !!working} loading={working === 'print'} onClick={() => print('print')}>直接打印</Button>
          <Button variant="outline" icon={<Eye size={16} />} disabled={!ready || !printer || !!working} loading={working === 'preview'} onClick={() => print('preview')}>插件预览</Button></div>
      </div> : <p className="rounded bg-amber-50 p-3 text-amber-800">现有顺丰云打印插件入口仅支持 Windows。当前为 {platform === 'macos' ? 'macOS' : '其他系统'}，请在安装插件的 Windows 电脑上直接打印，或使用下方 PDF 备用方式。</p>}
      <div className="border-t pt-3"><Button variant="outline" icon={<FileText size={16} />} disabled={!!working} loading={working === 'pdf'}
        onClick={async () => { setWorking('pdf'); try { await onPdfPrint(); } finally { setWorking(''); } }}>PDF 打印（备用）</Button></div>
    </div>
  </Dialog>;
}
