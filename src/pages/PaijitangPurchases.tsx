import { formatCents as amount } from '../utils/format';
import { PageHeader } from '../components/ui/PageHeader';
import { useEffect, useState, type FormEvent } from 'react';
import {
  listWalletCompanies, searchWalletPurchases, shanghaiDay,
  type PurchaseQuery, type PurchaseResult,
} from '../lib/paijitangWallet';

const inputStyle = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';
const columns = ['入账日期', '付款/退款时间', '下单时间', '交易类型', '订单号', '商品名称', '物品编号', 'IMEI', '物品金额', '交易服务费', '合计'];

export function PaijitangPurchases() {
  const today = shanghaiDay();
  const [companies, setCompanies] = useState<string[] | null>(null);
  const [companyError, setCompanyError] = useState('');
  const [retry, setRetry] = useState(0);
  const [form, setForm] = useState<PurchaseQuery>({company:'', model:'', start:today.slice(0,7)+'-01', end:today});
  const [request, setRequest] = useState<{query:PurchaseQuery; page:number} | null>(null);
  const [result, setResult] = useState<PurchaseResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setCompanyError('');
    listWalletCompanies('movement').then(names => {
      if (!active) return;
      setCompanies(names);
      const preferred = sessionStorage.getItem('hc-paijitang-company') || '';
      setForm(current => ({...current, company:names.includes(preferred) ? preferred : names[0] || ''}));
    }).catch(e => { if (active) setCompanyError(e.message); });
    return () => { active = false; };
  }, [retry]);

  useEffect(() => {
    if (!request) return;
    let active = true;
    searchWalletPurchases(request.query, request.page)
      .then(data => { if (active) setResult(data); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [request]);

  function edit(field:keyof PurchaseQuery, value:string) {
    if (field === 'company') {
      setRequest(null);
      setResult(null);
      setError('');
    }
    setForm(current => ({...current, [field]:value}));
  }
  function search(page:number) {
    setError('');
    setResult(null);
    setRequest({query:{...form, model:form.model.trim()}, page});
  }
  function submit(event:FormEvent) {
    event.preventDefault();
    search(1);
  }

  const dirty = request && (request.query.model !== form.model.trim() ||
    request.query.start !== form.start || request.query.end !== form.end);
  const loading = Boolean(request && !result && !error);
  return <section className="space-y-4">
    <PageHeader title="采购记录查询" summary="按拍机堂账单入账日期查询已同步的买入和退款明细。" />
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3 glass-card p-4">
      <label className="min-w-52 flex-1 text-sm">公司<select required className={inputStyle} value={form.company} onChange={e=>edit('company',e.target.value)}>
        {!companies?.length && <option value="">{companyError ? '读取失败' : companies ? '暂无已同步公司' : '正在加载…'}</option>}
        {companies?.map(name=><option key={name}>{name}</option>)}</select></label>
      <label className="min-w-48 flex-1 text-sm">手机型号<input className={inputStyle} required maxLength={160} placeholder="例如 iPhone 15 Pro" value={form.model} onChange={e=>edit('model',e.target.value)}/></label>
      <label className="text-sm">开始日期<input className={inputStyle} required type="date" max={form.end || today} value={form.start} onChange={e=>edit('start',e.target.value)}/></label>
      <label className="text-sm">结束日期<input className={inputStyle} required type="date" min={form.start} max={today} value={form.end} onChange={e=>edit('end',e.target.value)}/></label>
      <button className="rounded-md bg-blue-600 px-5 py-2 text-sm text-white disabled:opacity-50" disabled={loading || !form.company || !form.model.trim()}>查询</button>
    </form>
    {companyError && <p role="alert" className="text-red-700">{companyError} <button className="underline" onClick={()=>setRetry(n=>n+1)}>重新加载公司</button></p>}
    {dirty && <p role="status" className="query-draft">条件已修改，点击查询后更新。上次查询为 {request.query.model} · {request.query.start} 至 {request.query.end}</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {loading && <p role="status">正在查询采购记录…</p>}
    {result && <div className="space-y-3 glass-card p-4">
      <p className="text-sm" role="status">共 {result.total} 条明细 · 区间内已有 {result.coveredDays} / {result.rangeDays} 天账单</p>
      {result.total === 0 ? <p className="text-slate-500">{result.coveredDays ? '已同步账单中没有匹配该型号的采购记录。' : '所选日期还没有已同步的账单。'}</p> :
        <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left tabular-nums [&_tr>*:nth-last-child(-n+3)]:text-right text-sm [&_td]:border-b [&_td]:p-2 [&_th]:bg-slate-50 [&_th]:p-2">
          <thead><tr>{columns.map(title=><th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{result.records.map((r,i)=><tr key={i}>
            {[r.day,r.time,r.purchaseDate,r.type,r.orderId,r.name,r.product,r.imei,amount(r.price),amount(r.service),amount(r.net)].map((v,j)=><td key={j}>{v || '—'}</td>)}
          </tr>)}</tbody></table></div>}
      {result.total > result.pageSize && <nav aria-label="采购记录分页" className="flex items-center justify-end gap-4 text-sm">
        <button className="text-blue-700 disabled:text-slate-400" disabled={!!dirty || result.page <= 1} onClick={()=>search(result.page-1)}>上一页</button>
        <span>{result.page} / {Math.ceil(result.total/result.pageSize)}</span>
        <button className="text-blue-700 disabled:text-slate-400" disabled={!!dirty || result.page*result.pageSize >= result.total} onClick={()=>search(result.page+1)}>下一页</button>
      </nav>}
    </div>}
  </section>;
}
