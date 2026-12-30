import { formatCents as money } from '../utils/format';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { columns, displayTime, hcReasons, pageSize, paymentChannel, readDetails, type Detail,
  type DetailFilter, type Report, type Selection, type Source } from '../lib/zanchen';

const tabs = {trade:'交易流水',bill:'技术服务费',hc:'线下订单'} as const;
const border = 'rounded-md border border-gray-300 bg-white px-3 h-8 text-sm disabled:opacity-40';
const status = (row:Detail) => !row.included ? '未计入 · '+(row.reason==='nonRent'?'非租金':hcReasons[row.reason || ''] || '已排除') :
  ['已计入',row.flags?.includes('overlap') && '疑似重合',row.flags?.includes('refunded') && '线上已全退',
    row.flags?.includes('independent') && '已确认独立收款',row.flags?.includes('unmarked') && '缺收款标记'].filter(Boolean).join(' · ');

type Props = {
  companyId:string;
  report:Report;
  selection:Selection;
  onSelect:(next:Selection)=>void;
};

export function RentDetails({companyId,report,selection,onSelect}:Props) {
  const {source,metric,period}=selection;
  const [draft,setDraft] = useState('');
  const [filter,setFilter] = useState<DetailFilter>({...selection,keyword:'',state:metric?'included':'all'});
  const [result,setResult] = useState<Awaited<ReturnType<typeof readDetails>>>();
  const [error,setError] = useState('');
  const [progress,setProgress] = useState('');
  const [page,setPage] = useState(1);
  const [remotePage,setRemotePage] = useState(1);
  useEffect(()=>{
    const request = new AbortController();
    setResult(undefined);
    setError('');
    setProgress('');
    // 搜索结果在本机分页。快照到期时也要清空这部分明细。
    const until = report.expiresAt ? new Date(report.expiresAt).getTime() : NaN;
    function expire() {
      request.abort();
      setResult(undefined);
      setError('明细快照已失效，请重新查询汇总');
    }
    if (until <= Date.now()) {
      expire();
      return;
    }
    const timer = Number.isFinite(until) ? setTimeout(expire, until-Date.now()) : undefined;
    readDetails(companyId,report,filter,remotePage,request.signal,(n,total)=>setProgress('已检查 '+n+' / '+total+' 页'))
      .then(data=>{ if (!request.signal.aborted) setResult(data); })
      .catch(e=>{ if (!request.signal.aborted) setError(e.message); });
    return ()=>{ clearTimeout(timer); request.abort(); };
  },[companyId,report,filter,remotePage]);
  function changeFilter(state:DetailFilter['state']) {
    setPage(1);
    setRemotePage(1);
    setFilter({...filter,state,keyword:draft.trim()});
  }
  function changePage(n:number) {
    setPage(n);
    if (!result?.local) setRemotePage(n);
  }
  const rows = result?.local ? result.rows.slice((page-1)*pageSize,page*pageSize) : result?.rows;
  const pages = Math.ceil((result?.total || 0)/pageSize);
  const label = filter.state==='included' && columns.find(([k])=>k===metric)?.[1];
  return <section aria-label="来源明细" className="glass-card overflow-hidden">
    <div className="flex flex-wrap items-center gap-x-6 border-b border-line px-5">
      {(Object.keys(tabs) as Source[]).map(key=><button type="button" key={key} aria-pressed={source===key}
        className={'border-b-2 py-3 font-medium '+(source===key?'border-primary text-primary':'border-transparent text-muted hover:text-primary')}
        onClick={()=>onSelect({source:key})}>{tabs[key]}</button>)}
      <span className="ml-auto py-2 text-xs text-muted">{report.start} 至 {report.end}</span>
    </div>
    <form className="flex flex-wrap items-center gap-2 px-5 py-3" onSubmit={e=>{e.preventDefault();changeFilter(filter.state);}}>
      {(period || label) && <button type="button" onClick={()=>onSelect({source})}
        className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-1.5 text-xs text-primary" title="清除金额定位">
        {period || '合计'}{label && ' · '+label}<X size={13}/></button>}
      <select aria-label="计入情况" className={border} value={filter.state}
        onChange={e=>changeFilter(e.target.value as DetailFilter['state'])}>
        <option value="all">全部{tabs[source]}</option>
        <option value="included">{source==='trade'?'已计入租金':'已计入'}</option>
        {source!=='bill' && <option value="excluded">未计入</option>}
        {source==='hc' && <option value="overlap">疑似重合</option>}
      </select>
      <input className={border+' w-56 max-w-full'} type="search" aria-label="搜索明细" maxLength={100} value={draft}
        onChange={e=>setDraft(e.target.value)} placeholder={source==='hc'?'订单序号、货品名称':'订单号、流水编号或说明'}/>
      <button className={border+' inline-flex items-center gap-1 hover:text-primary'}><Search size={14}/>查找</button>
      {(filter.keyword || draft || filter.state!=='all' || metric) && <button type="button"
        onClick={()=>onSelect({source})}
        className="px-1 text-muted hover:text-primary">重置</button>}
      {result && <span className="ml-auto text-muted" role="status">共 {result.total} 笔</span>}
    </form>
    {error ? <p role="alert" className="p-5 text-danger">{error}</p> : !rows ?
      <p role="status" className="p-6 text-center text-muted">正在读取明细… {progress}</p> :
      rows.length===0 ? <p className="p-8 text-center text-muted">没有符合条件的明细</p> :
      <DetailTable source={source} rows={rows} highlightFee={metric==='paymentCostCents'}/>}
    {result && result.total>0 && <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3 text-xs text-muted">
      <span className="mr-auto">{source==='hc'?'待核订单暂计入，确认重复后仅排除对应线下订单。':
        '明细按原始正负号显示，扣费为负，返还为正。'}</span>
      <button className={border+' !px-2'} aria-label="上一页" disabled={page===1} onClick={()=>changePage(page-1)}><ChevronLeft size={15}/></button>
      第 {page} / {pages} 页
      <button className={border+' !px-2'} aria-label="下一页" disabled={page>=pages} onClick={()=>changePage(page+1)}><ChevronRight size={15}/></button>
    </div>}
  </section>;
}

function DetailTable({source,rows,highlightFee}:{source:Source;rows:Detail[];highlightFee:boolean}) {
  const dictionaries=useDictionaries();
  const hc=source==='hc', trade=source==='trade';
  const headers = hc ? ['订单日期','订单序号','商户名称','货品名称','订单金额','计入情况'] :
    trade ? ['交易时间','订单号 / 交易号','交易说明','支付渠道','交易金额','服务费用','计入情况'] :
    ['生成时间','订单号 / 对账单编号','交易说明','发生金额','计入情况'];
  return <div className="max-h-[32rem] overflow-auto">
    <table aria-label="租金明细" className="w-full whitespace-nowrap text-left text-[13px] tabular-nums">
      <thead className="sticky top-0 bg-[#F2F6FC] text-[#3D4B66]"><tr>{headers.map(h=>
        <th key={h} scope="col" className={'px-4 py-2.5 font-medium '+(/金额|费用/.test(h)?'text-right':'')}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(r=>{
        const time=trade?r.tradeTime:r.generatedAt;
        const text=status(r);
        return <tr key={r.bizDate+'-'+(r.sourceId ?? r.orderId)}
          className="border-b border-line last:border-0 hover:bg-slate-50 [&>td]:px-4 [&>td]:py-2.5">
          <td>{time?displayTime(time):r.bizDate}</td>
          {hc ? <><td>{r.serialNumber ?? '—'}</td><td>{dictionaries.getLabel(DICT_CODES.salesChannel,r.salesChannel) || '—'}</td>
            <td>{r.productName || '—'}</td></> :
            <><td>{r.orderNo || '—'}<div className="text-xs text-muted">{(trade?r.tradeNo:r.sourceId) || '—'}</div></td>
              <td>{r.description}{trade && r.period && <div className="text-xs text-muted">{r.period}</div>}</td>
              {trade && <td>{paymentChannel(r.channelType)}</td>}</>}
          <td className={'text-right '+((r.amountCents??0)<0?'text-red-600':'')}>{r.amountCents===null?'—':money(r.amountCents)}</td>
          {trade && <td className={'text-right '+(highlightFee?'bg-blue-50 font-medium':'')}>{r.serviceFeeCents==null?'—':money(r.serviceFeeCents)}</td>}
          <td><span className={text==='已计入'?'text-emerald-700':'text-amber-800'}>{text}</span></td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
