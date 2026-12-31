import { formatCents as money } from '../utils/format';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, CircleAlert } from 'lucide-react';
import { usePermission } from '../contexts/PermissionContext';
import { FinanceDateFilter, RentGrouping, useDateDraft } from '../components/FinanceFilters';
import { beijingRange } from '../lib/financeDates';
import { columns, displayTime, metricSource, request,
  type Grain, type Period, type Report, type Selection } from '../lib/zanchen';
import { FinanceExport } from '../components/FinanceExport';
import { DICT_CODES, useDictionaries } from '../contexts/DictionaryContext';
import { RentDetails } from '../components/RentDetails';
import { ZanchenCalculations } from '../components/ZanchenCalculations';
import { RentOverlapReview } from '../components/RentOverlapReview';
import { singleFinanceScope } from '../lib/financeScope';

const labels = { month:'月份', day:'日期', range:'期间' };

export function ZanchenTransactions() {
  const { can } = usePermission();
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
      setCompany(singleFinanceScope(data.financeCompanies, id => id));
      setCalculate(data.calculateCompanies || []);
      setReview(data.reviewCompanies || []);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  },[retry]);
  return <div className="finance-report space-y-3 text-sm text-ink tabular-nums">
    <h1 className="text-xl font-semibold">赞晨租金收支</h1>
    {error ? <p role="alert" className="glass-card p-5 text-danger">{error}
      <button className="ml-3 text-primary" onClick={()=>setRetry(n=>n+1)}>重试</button></p> :
      companyId ? <RentReport key={companyId} companyId={companyId} allowDetails={can('zanchen:detail')}
        canReview={review.includes(companyId)}
        canCalculate={calculate.includes(companyId) && can('zanchen:calculate')} /> :
      <p role="status">正在加载报表…</p>}
  </div>;
}

function RentReport({companyId,allowDetails,canCalculate,canReview}:{canCalculate:boolean;companyId:string;allowDetails:boolean;canReview:boolean}) {
  const {can} = usePermission();
  const {getLabel} = useDictionaries();
  const [query,setQuery] = useState(()=>({...beijingRange('近7天'),granularity:'day' as Grain}));
  const dates = useDateDraft(query);
  const {dirty} = dates;
  const [report,setReport] = useState<Report>();
  const [error,setError] = useState('');
  const [selection,setSelection] = useState<Selection>({source:'trade'});
  const [detailRevision,setDetailRevision] = useState(0);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let live = true;
    request<Report>('summary',{companyId,...query}).then(data=>{
      if (live) setReport(data);
    }).catch(e=>{ if (live) setError(e.message); });
    return ()=>{ live=false; };
  },[companyId,query]);
  function run(next=query) {
    setReport(undefined);
    setSelection({source:'trade'});
    setError('');
    setQuery({...next});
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
    <FinanceDateFilter query={query} dates={dates} onApply={range=>run({...query,...range})}>
        {can('zanchen:export') && (
          <FinanceExport
            data={report && !dirty && !error ? {
              platform:'zanchen', companyId, report, merchantName:code=>getLabel(DICT_CODES.salesChannel,code),
            } : undefined}
            allowDetails={allowDetails && !!report?.snapshotId}
          />
        )}
    </FinanceDateFilter>
    <section className="glass-card overflow-hidden" aria-label="租金汇总查询">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">租金汇总</h2>
          <span className="text-muted">{query.start} 至 {query.end}</span>
        </div>
        <RentGrouping value={query.granularity} onChange={granularity=>run({...query,granularity})} />
      </div>
      {error ? <p role="alert" className="px-5 pb-5 text-danger">{error}</p> :
        !report ? <p className="p-6 text-center text-muted" role="status">正在读取已发布租金…</p> : <>
          <Coverage total={report.total} />
          <Summary report={report} onSelect={canDrill && !dirty ? openDetail : undefined}/>
          <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-5 py-3 text-xs text-muted">
            <span>平台收租金 = 租金收款 − 租金退款</span>
            <span>实收租金 = 平台收租金 + 线下收租金 − 支付服务费支出 − 大订单服务费</span>
            <span className="ml-auto">北京时间 · 单位为元</span>
          </div>
        </>}
    </section>
    {!dirty && report && canDrill && !!report.overlaps?.length &&
      <RentOverlapReview key={report.snapshotId} companyId={companyId} report={report}
        canReview={canReview} refresh={()=>run()} />}
    {!dirty && report &&
      <ZanchenCalculations companyId={companyId} days={report.calculations || []}
        allowDetails={allowDetails} canCalculate={canCalculate} refresh={()=>run()}/>}
    {!dirty && report && canDrill &&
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
