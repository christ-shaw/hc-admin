import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Download, Loader2, X } from 'lucide-react';
import { describeQuery, exportFinance, type FinanceQuery } from '../lib/financeExport';

const secondary = 'inline-flex h-9 items-center gap-2 rounded-md border border-line bg-white px-3 text-sm text-ink hover:bg-canvas disabled:opacity-50';

export function FinanceExport({ data, allowDetails }: { data?: FinanceQuery; allowDetails: boolean }) {
  const [open, setOpen] = useState(false);
  const enabled = !!data?.report.exportKey;
  return <>
    <button type="button" className={secondary} disabled={!enabled} onClick={() => setOpen(true)}
      title={enabled ? undefined : '请先查询有效报表并确认导出权限'}>
      <Download size={16} />导出 Excel
    </button>
    {open && data && enabled && createPortal(
      <ExportDialog key={data.report.exportKey} data={data} allowDetails={allowDetails} close={() => setOpen(false)} />,
      document.body,
    )}
  </>;
}

function ExportDialog({ data, allowDetails, close }: { data: FinanceQuery; allowDetails: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [details, setDetails] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const q = describeQuery(data);
  const warning = !!(q.missing.length || q.notes.length);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      active.current?.abort();
      element.close();
    };
  }, []);

  function cancel() {
    active.current?.abort();
    close();
  }

  async function start() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setProgress('正在校验权限和报表…');
    try {
      await exportFinance(data, allowDetails && details, controller.signal, setProgress);
      close();
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : '导出失败，请重新查询');
        setProgress('');
        active.current = null;
      }
    }
  }

  return <dialog ref={dialog} aria-labelledby="finance-export-title" onCancel={cancel}
    className="m-auto max-h-[90vh] w-[500px] max-w-[94vw] overflow-auto rounded-xl bg-white p-6 text-sm text-ink shadow-xl backdrop:bg-slate-900/40">
    <header className="mb-4 flex items-center justify-between">
      <h2 id="finance-export-title" className="text-lg font-semibold">导出 Excel</h2>
      <button type="button" aria-label="关闭导出" onClick={cancel} className="rounded p-1 text-muted hover:bg-canvas"><X size={18}/></button>
    </header>
    <div className="space-y-1 rounded-lg bg-canvas px-4 py-3">
      <div className="break-all font-medium">{q.title} · {q.owner}</div>
      <div>{q.start} 至 {q.end} · {q.grouping}</div>
      <div className="text-xs text-muted">{q.coverage} · 北京时间</div>
    </div>
    <fieldset disabled={!!progress} className="my-5 space-y-3">
      <legend className="font-medium">导出内容</legend>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="radio" name="content" checked={!details || !allowDetails} onChange={() => setDetails(false)}/>仅汇总
      </label>
      {allowDetails && <label className="flex cursor-pointer items-center gap-2">
        <input type="radio" name="content" checked={details} onChange={() => setDetails(true)}/>汇总＋全部明细
      </label>}
      {allowDetails && details && <p className="pl-5 text-xs text-muted">
        {data.platform === 'rrzu' ? '包含整个期间的收支流水、分期账单' : '包含整个期间的交易流水、技术服务费、线下订单'}
      </p>}
    </fieldset>
    {warning && <div className="mb-4 rounded-lg bg-amber-50 p-3 text-amber-900">
      <p className="flex items-center gap-2 font-medium"><AlertCircle size={16}/>仅导出已发布数据</p>
      <div className="mt-1 max-h-32 overflow-auto break-words text-xs leading-5">
        {!!q.missing.length && <p>缺失日期（不计入合计）　{q.missing.join('、')}</p>}
        {q.notes.map(note => <p key={note}>{note}</p>)}
      </div>
    </div>}
    {error && <p role="alert" className="mb-4 text-danger">{error}</p>}
    {progress && <p role="status" className="mb-4 flex items-center gap-2 text-primary"><Loader2 size={16} className="animate-spin"/>{progress}</p>}
    <footer className="flex justify-end gap-3">
      <button type="button" className={secondary} onClick={cancel}>取消</button>
      <button type="button" disabled={!!progress} onClick={start}
        className="h-9 rounded-md bg-primary px-4 font-medium text-white hover:bg-primary-hover disabled:opacity-50">
        {progress ? '导出中…' : warning ? '继续导出' : '确认导出'}
      </button>
    </footer>
  </dialog>;
}
