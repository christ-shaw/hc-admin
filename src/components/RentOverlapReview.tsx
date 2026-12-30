import { formatCents as money } from '../utils/format';
import { useState } from 'react';
import { displayTime, paymentChannel, request, type Overlap, type Report } from '../lib/zanchen';

const labels = { pending:'待核对', refunded:'线上已全退', duplicate:'已排除线下收款', independent:'独立收款' };
const actions = { duplicate:'确认重复', independent:'确认独立收款', reset:'撤销确认' };
const button = 'rounded border border-line px-3 py-1.5 text-primary hover:bg-blue-50 disabled:opacity-50';
type Decision = keyof typeof actions;
type Props = {companyId:string;report:Report;canReview:boolean;refresh:()=>void};

export function RentOverlapReview({companyId,report,canReview,refresh}:Props) {
  const [editing,setEditing] = useState<{item:Overlap;decision:Decision}>();
  const [note,setNote] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const rows=report.overlaps || [];
  const pending=rows.filter(r=>r.state==='pending').length;
  const excluded=rows.filter(r=>r.state==='duplicate');
  const returned=rows.filter(r=>r.state==='refunded').length;
  const independent=rows.filter(r=>r.state==='independent').length;
  function start(item:Overlap,decision:Decision) {
    setNote('');
    setError('');
    setEditing({item,decision});
  }
  async function save() {
    if (!editing || busy || !note.trim()) return;
    const {item,decision}=editing;
    setBusy(true);
    setError('');
    try {
      await request('reviewOverlap',{companyId,snapshotId:report.snapshotId,bizDate:item.bizDate,
        orderId:item.orderId,decision,note:note.trim()});
      refresh();
    } catch(e) {
      setError(e instanceof Error ? e.message : '核对失败，请刷新重试');
      setBusy(false);
    }
  }
  return <section aria-label="重复收款核对" className="glass-card p-4">
    <details open={pending>0}>
      <summary className="cursor-pointer font-semibold">
        重复收款核对
        <span className="ml-3 text-sm font-normal text-muted">
          待核 {pending} 笔 · 线上全退 {returned} 笔 · 独立收款 {independent} 笔 · 已排除 {excluded.length} 笔
          {excluded.length>0 && '（'+money(excluded.reduce((s,v)=>s+v.amountCents,0))+'）'}
        </span>
      </summary>
      <p className="mt-3 text-xs text-muted">跨日期核对已发布的退款。线上全退时保留线下收入。部分退款按线上剩余金额提示，确认前请核对收款凭证。</p>
      {rows.map(item=>{
        const open=editing?.item===item;
        const blocked=report.calculations?.some(day=>day.bizDate===item.bizDate && day.status!=='published');
        const choices:Decision[]=item.state==='pending'?['duplicate','independent']:['reset'];
        return <article key={item.bizDate+item.orderId} className="mt-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{item.bizDate} · HC #{item.serialNumber} · 线下 {money(item.amountCents)}</strong>
            <span className={item.state==='pending'?'text-amber-800':'text-muted'}>{labels[item.state]}
              {item.state==='pending' && ' '+money(item.riskCents)}</span>
            {canReview && item.state!=='refunded' && <div className="ml-auto flex gap-2">
              {blocked ? <span>请先完成账日核算</span> : choices.map(decision=>
                <button key={decision} className={button} disabled={busy} onClick={()=>start(item,decision)}>{actions[decision]}</button>)}
            </div>}
          </div>
          {item.matches.map(m=><div key={m.sourceId} className="mt-2 break-all text-sm text-muted">
            <p>线上 #{m.sourceId} · {displayTime(m.tradeTime)} · {paymentChannel(m.channelType)} · {m.period} · 收款 {money(m.amountCents)} · {m.remainingCents==null?'退款归属不明，需核实':'剩余 '+money(m.remainingCents)}</p>
            <p>网店订单 {m.orderNo} · 交易号 {m.tradeNo || '缺失'}</p>
            {m.refunds.map(r=><p key={r.bizDate+r.sourceId}>{r.bizDate} · 退款 #{r.sourceId} · {money(r.amountCents)}</p>)}
          </div>)}
          {item.note && <p className="mt-2 break-all">核对依据　{item.note}</p>}
          {open && <form className="mt-3 space-y-2 rounded-lg bg-canvas p-3" onSubmit={e=>{e.preventDefault();void save();}}>
            <p>{editing.decision==='duplicate' ? '将从赞晨租金收支和收入看板排除整笔线下收入 '+money(item.amountCents)+'，保留线上收退款和原订单。' :
              editing.decision==='independent' ? '确认存在独立的线下收款凭证，保留两边收入并解除提示。' :
              '恢复为待核状态，线下收入将计入汇总。'}</p>
            <input required maxLength={200} aria-label="核对依据" placeholder="填写核对依据，请勿输入完整银行账号等敏感信息"
              className="w-full rounded border border-line p-2" value={note} disabled={busy} onChange={e=>setNote(e.target.value)} />
            {error && <p role="alert" className="text-danger">{error}</p>}
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !note.trim()} className="rounded bg-primary px-3 py-1.5 text-white disabled:opacity-50">
                {busy?'正在保存…':'提交'+actions[editing.decision]}</button>
              <button className={button} type="button" disabled={busy} onClick={()=>setEditing(undefined)}>取消</button>
              {error && <button className={button} type="button" onClick={refresh}>刷新报表</button>}
            </div>
          </form>}
        </article>;
      })}
    </details>
  </section>;
}
