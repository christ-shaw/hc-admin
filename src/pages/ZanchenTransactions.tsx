import { formatCents as money } from '../utils/format';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, CircleAlert, Search } from 'lucide-react';
import { usePermission } from '../contexts/PermissionContext';
import { beijingRange, columns, displayTime, metricSource, request,
  type Grain, type Period, type Report, type Selection } from '../lib/zanchen';
import { FinanceExport } from '../components/FinanceExport';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { RentDetails } from '../components/RentDetails';
import { ZanchenCalculations } from '../components/ZanchenCalculations';
import { RentOverlapReview } from '../components/RentOverlapReview';

const grains = { month:'按月', day:'按日', range:'区间合计' } as const;
const labels = { month:'月份', day:'日期', range:'期间' };
const presets = ['本月','上月','昨日'] as const;
const inputStyle = 'h-9 min-w-0 rounded-md border border-gray-300 bg-white px-2 text-sm focus:border-primary';
const buttonStyle = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50';

export function ZanchenTransactions() {
  const { can } = usePermission();
  const [companies,setCompanies] = useState<string[]>([]);
  const [calculate,setCalculate] = useState<string[]>([]);
  const [review,setReview] = useState<string[]>([]);
  const [companyId,setCompany] = useState('');
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    request<{financeCompanies:string[];calculateCompanies?:string[];reviewCompanies?:string[]}>('scopes').then(data => {
      if (!live) return;
      if (!data.financeCompanies?.length) throw new Error('当前账号没有可查询租金的授权公司');
      setCalculate(data.calculateCompanies || []);
      setReview(data.reviewCompanies || []);
      setCompanies(data.financeCompanies);
      setCompany(data.financeCompanies[0]);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  },[retry]);
  return <div className="finance-report space-y-3 text-sm text-ink tabular-nums">
    <header className="flex flex-wrap items-center gap-3">
      <h1 className="text-xl font-semibold">赞晨租金收支</h1>
      {companyId && <label className="ml-auto flex items-center gap-2 text-muted">授权公司
        {companies.length === 1 ? <span className="text-ink">{companyId}</span> :
          <select className={inputStyle} value={companyId} onChange={e=>setCompany(e.target.value)}>
            {companies.map(id=><option key={id}>{id}</option>)}
          </select>}
      </label>}
    </header>
    {error ? <p role="alert" className="glass-card p-5 text-danger">{error}
      <button className="ml-3 text-primary" onClick={()=>setRetry(n=>n+1)}>重试</button></p> :
      companyId ? <RentReport key={companyId} companyId={companyId} allowDetails={can('zanchen:detail')}
        canReview={review.includes(companyId)}
        canCalculate={calculate.includes(companyId) && can('zanchen:calculate')} /> :
      <p role="status">正在读取公司权限…</p>}
  </div>;
}

function RentReport({companyId,allowDetails,canCalculate,canReview}:{canCalculate:boolean;companyId:string;allowDetails:boolean;canReview:boolean}) {
  const {can} = usePermission();
  const {getLabel} = useDictionaries();
  const [dates,setDates] = useState(()=>beijingRange('本月'));
  const [grain,setGrain] = useState<Grain>('month');
  const [query,setQuery] = useState(()=>({...dates,granularity:grain}));
  const [report,setReport] = useState<Report>();
  const [error,setError] = useState('');
  const [selection,setSelection] = useState<Selection>({source:'trade'});
  const [detailRevision,setDetailRevision] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const {start,end} = dates;
  const invalid = !start || !end || start > end ? '请选择有效的起止日期' :
    Date.parse(end)-Date.parse(start) >= 366*86400000 ? '单次最多查询 366 天' : '';
  const dirty = start !== query.start || end !== query.end;
  useEffect(()=>{
    let live = true;
    request<Report>('summary',{companyId,...query}).then(data=>{
      if (live) setReport(data);
    }).catch(e=>{ if (live) setError(e.message); });
    return ()=>{ live=false; };
  },[companyId,query]);
  function run(range=dates, granularity=grain) {
    setDates(range);
    setGrain(granularity);
    setReport(undefined);
    setSelection({source:'trade'});
    setError('');
    setQuery({...range,granularity});
  }
  function select(next:Selection) {
    setSelection(next);
    setDetailRevision(n=>n+1);
  }
  function openDetail(next:Selection) {
    select(next);
    detailRef.current?.scrollIntoView({block:'nearest'});
  }
  const canDrill = !!(allowDetails && report?.snapshotId && report.total.coveredDays);
  return <>
    <section className="glass-card overflow-hidden" aria-label="租金汇总查询">
      <form className="flex flex-wrap items-center gap-3 p-4" onSubmit={e=>{e.preventDefault(); if (!invalid) run();}}>
        <div className="inline-flex rounded-md bg-canvas p-1" role="group" aria-label="汇总方式">
          {(Object.keys(grains) as Grain[]).map(key=><button type="button" key={key} aria-pressed={grain===key}
            className={'rounded px-3 py-1 font-medium '+(grain===key?'bg-white text-primary shadow-sm':'text-muted hover:text-primary')}
            onClick={()=>{if (invalid) setGrain(key); else run(dates,key);}}>{grains[key]}</button>)}
        </div>
        <div className="flex items-center gap-2">
          <input type="date" aria-label="开始日期" value={start} className={inputStyle}
            onChange={e=>setDates({...dates,start:e.target.value})} />
          <span className="text-muted">至</span>
          <input type="date" aria-label="结束日期" value={end} className={inputStyle}
            onChange={e=>setDates({...dates,end:e.target.value})} />
        </div>
        <button className={buttonStyle} disabled={!!invalid}><Search size={16}/>查询</button>
        {can('zanchen:export') && (
          <FinanceExport
            data={report && !invalid && !dirty && grain===query.granularity && !error ? {
              platform:'zanchen', companyId, report, merchantName:code=>getLabel(DICT_CODES.salesChannel,code),
            } : undefined}
            allowDetails={allowDetails && !!report?.snapshotId}
          />
        )}
        <div className="flex items-center gap-1">
          {presets.map(label=>{
            const range=beijingRange(label);
            const selected=start===range.start && end===range.end;
            return <button type="button" key={label} aria-pressed={selected} onClick={()=>run(range)}
              className={'rounded px-2 py-1 hover:bg-blue-50 '+(selected?'font-medium text-primary':'text-muted')}>{label}</button>;
          })}
        </div>
      </form>
      {(invalid || dirty || query.granularity !== grain) && <p role="status" className="query-draft mx-5 mb-4">
        {invalid || '日期已修改，请点击查询。'} 上次查询为 {query.start} 至 {query.end}
      </p>}
      {error ? <p role="alert" className="px-5 pb-5 text-danger">{error}</p> :
        !report ? <p className="p-6 text-center text-muted" role="status">正在读取已发布租金…</p> : <>
          <Coverage total={report.total} />
          <Summary report={report} onSelect={canDrill && !invalid && !dirty && grain===query.granularity ? openDetail : undefined}/>
          <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-5 py-3 text-xs text-muted">
            <span>平台收租金 = 租金收款 − 租金退款</span>
            <span>实收租金 = 平台收租金 + 线下收租金 − 支付服务费支出 − 大订单服务费</span>
            <span className="ml-auto">北京时间 · 单位为元</span>
          </div>
        </>}
    </section>
    {!invalid && !dirty && grain===query.granularity && report && canDrill && !!report.overlaps?.length &&
      <RentOverlapReview key={report.snapshotId} companyId={companyId} report={report}
        canReview={canReview} refresh={()=>run()} />}
    {!invalid && !dirty && grain===query.granularity && report &&
      <ZanchenCalculations companyId={companyId} days={report.calculations || []}
        allowDetails={allowDetails} canCalculate={canCalculate} refresh={()=>run()}/>}
    {!invalid && !dirty && grain===query.granularity && report && canDrill &&
      <div ref={detailRef}>
        <RentDetails key={detailRevision} companyId={companyId} report={report}
          selection={selection} onSelect={select} />
      </div>}
  </>;
}

function Coverage({total:t}:{total:Period}) {
  const missing=t.missingDates.length, partial=t.partialDates.length;
  const issues = [
    t.reviewDates.length>0 && '待复核日期仅计已发布版本，涉及 '+t.reviewDates.join('、'),
    t.overlapCount>0 && '疑似线上线下重合 '+t.overlapCount+' 笔，待核金额 '+money(t.overlapCents)+'，暂保留线下收款',
    t.unmarkedCount>0 && '缺收款标记 '+t.unmarkedCount+' 笔，已按订单金额计入',
    t.dateOnlyCount>0 && '仅有日期精度 '+t.dateOnlyCount+' 笔',
  ].filter(Boolean);
  return <div className="border-t border-line px-5 py-3 text-[13px] text-muted">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="inline-flex items-center gap-1.5"><CalendarDays size={15}/>交易、对账单、线下订单已覆盖 {t.coveredDays} / {t.coveredDays+missing} 天</span>
      {missing>0 && <details className="group text-amber-800">
        <summary className="flex cursor-pointer items-center gap-1">缺失 {missing} 天<ChevronDown size={14} className="group-open:rotate-180"/></summary>
        <p className="mt-1 max-h-28 overflow-auto leading-6">{t.missingDates.join('、')}</p>
      </details>}
      {partial>0 && <span className="text-amber-800">部分覆盖 {partial} 天</span>}
      {t.coveredDays===0 ? <strong>所选期间暂无已发布数据</strong> :
        (missing>0 || partial>0) && <span>仅合计已覆盖时段，缺失日期不计为零</span>}
    </div>
    {t.partialDates.map(p=><p key={p.date} className="mt-1 text-amber-800">部分数据仅统计至 {displayTime(p.coveredUntil)} 前</p>)}
    {issues.length>0 && <p className="mt-2 flex items-center gap-1.5 text-amber-800"><CircleAlert size={15}/>{issues.join('。')}</p>}
  </div>;
}

function Summary({report,onSelect}:{report:Report;onSelect?:(next:Selection)=>void}) {
  const {granularity,rows,total}=report;
  function line(row:Period,sum:boolean) {
    const badge = !row.coveredDays ? '缺失' : row.reviewDates.length ? '待复核' :
      row.missingDates.length || row.partialDates.length ? '部分覆盖' : '';
    return <tr key={row.period} className={sum?'bg-blue-50 font-semibold':'border-b border-line hover:bg-slate-50'}>
      <th scope="row" className="px-5 py-3 text-left font-medium">{row.period}
        {!sum && badge && <span className="ml-2 text-xs text-amber-800">{badge}</span>}</th>
      {columns.map(([key,title])=>{
        const amount=row[key];
        const split=key==='rentReceivedCents'||key==='rentRefundCents';
        const count=key==='rentReceivedCents'?row.rentReceivedCount:row.rentRefundCount;
        const value=amount==null ? (split && row.coveredDays?'未拆分':'—') : money(amount);
        return <td key={key} className={'px-5 py-3 '+(key==='actualRentCents'?'font-semibold ':'')+(amount != null && amount < 0 ? 'text-danger' : '')}>
          {onSelect && amount!=null && key!=='actualRentCents' ?
            <button className={amount < 0 ? 'text-danger hover:underline' : 'text-primary hover:underline'} aria-label={row.period+' '+title+' '+value}
              onClick={()=>onSelect({source:metricSource[key],metric:key,period:sum?undefined:row.period})}>{value}</button> : value}
          {split && count!=null && <div className="text-xs font-normal text-muted">{count} 笔</div>}
        </td>;
      })}
    </tr>;
  }
  return <div className="max-h-96 overflow-auto">
    <table aria-label="租金汇总" className="w-full whitespace-nowrap text-right tabular-nums">
      <thead className="sticky top-0 bg-[#F2F6FC] text-[#3D4B66]">
        <tr>{[labels[granularity],...columns.map(c=>c[1])].map(label=>
          <th scope="col" key={label} className="px-5 py-3 font-medium first:text-left">{label}</th>)}</tr>
      </thead>
      {granularity!=='range' && <tbody>{rows.map(row=>line(row,false))}</tbody>}
      <tfoot className="sticky bottom-0">{line(total,true)}</tfoot>
    </table>
  </div>;
}
