import { useEffect, useRef, useState } from 'react';
import { WalletCalendar } from '../components/WalletCalendar';
import '../styles/paijitang-wallet.css';
import { Filter, RefreshCw } from 'lucide-react';
import { usePermission } from '../contexts/PermissionContext';
import { listWalletCompanies, readWalletMonth, readWallet, type CalendarDay, shanghaiDay, syncWallet, saveWalletSnapshot, type WalletView, type WalletSnapshot, type Balance, type WalletDay, type Movement } from '../lib/paijitangWallet';

const money = new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
const yuan = (cents:number) => money.format(cents/100);
const panel = 'rounded-xl border border-gray-200 bg-white p-5';
const table = 'w-full text-left text-sm [&_th]:whitespace-nowrap [&_th]:bg-gray-50 [&_th]:font-medium [&_td]:whitespace-nowrap [&_td]:border-b [&_td]:border-gray-100 [&_td]:p-2 [&_th]:p-2';

function Metric({label,value}:{label:string;value:string}) {
  return <div className={panel}><div className="text-sm text-gray-500">{label}</div><strong className="mt-2 block text-2xl tabular-nums">{value}</strong></div>;
}
function BalancePanel({balance}:{balance:Balance}) {
  const value = (key:string) => money.format(Number(balance.amounts[key]));
  return <>
    <div className="grid gap-3 sm:grid-cols-3">{['总资金','总可用资金','总不可用资金'].map(key=><Metric key={key} label={key} value={value(key)}/>)}</div>
    <div className={panel+' overflow-auto'}><table className={table}><thead><tr>{['账户','资金','可用资金','冻结资金'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>
      {['买家','卖家'].map(type=><tr key={type}><td>{type}账户</td>{['资金','可用','冻结'].map(key=><td key={key}>{value(type+key)}</td>)}</tr>)}
    </tbody></table></div>
  </>;
}
function billNet(day?:WalletDay) {
  return day?.totals ? Object.values(day.totals).reduce((sum,n)=>sum+n,0) : null;
}
function billMoney(value:number|null|undefined) {
  return value==null ? '—' : yuan(value);
}
function MovementPanel({report,selected}:{report:Movement;selected:string}) {
  const day = report.days.find(d=>d.day===selected);
  if (!day) return <p>该日暂无交易账单。</p>;
  const isPrevious = selected === report.days[0].day;
  const orders = report.orders.map(order=>{
    const opened = order.items.some(item=>item.purchaseDate.startsWith(selected));
    const items = order.items.filter(item=>opened || item.day===selected);
    const shipping = order.shipping.filter(fee=>opened || fee.time.startsWith(selected));
    return {...order,items,shipping,net:items.reduce((sum,item)=>sum+item.net,0)+shipping.reduce((sum,fee)=>sum+fee.amount,0)};
  }).filter(order=>order.items.length || order.shipping.length);
  const unmatched = report.unmatched.filter(fee=>fee.time.startsWith(selected));
  return <>
    <div className={panel+' overflow-auto'}><h3 className="mb-3 font-semibold">每日收支</h3>
      <table className={table}><thead><tr>{['账期','账单收入','账单支出','资金净变动','充值','充值服务费','发货服务费'].map(x=><th key={x}>{x}</th>)}</tr></thead>
        <tbody><tr><td>{day.day}</td>
          <td>{billMoney(report.source==='transactionBill' ? day.income : null)}</td>
          <td>{billMoney(report.source==='transactionBill' ? day.expense : null)}</td>
          <td>{billMoney(billNet(day))}</td>
          {[day.recharge,day.rechargeFee,day.shipping].map((value,i)=><td key={i}>{billMoney(day.totals ? value : null)}</td>)}
        </tr></tbody></table>
      {report.statementFile && <p className="mt-2 text-xs text-gray-500">来源：拍机堂整体交易账单（{report.statementFile.start} 至 {report.statementFile.end}）</p>}
      {!report.source && day.totals && <p className="mt-2 text-xs text-gray-500">历史快照保留了账单分类小计，可核对净变动。分项收入和支出需重新采集。</p>}
      {[day].filter(d=>d.billError).map(d=><p className="mt-2 text-sm text-amber-700" key={d.day}>{d.day} 交易账单待核实 · {d.billError}</p>)}
    </div>
    <div className={panel}><h3 className="mb-2 font-semibold">当日相关采购订单</h3>
      {isPrevious && report.days.length===2 && report.days.every(d=>d.totals) && <p className="mb-3 text-sm text-gray-600">已确认当日创建并在两日内付款 {report.yesterdayPurchases.orders} 单、{report.yesterdayPurchases.units} 件，次日补扣 {yuan(report.yesterdayPurchases.lateDebits)}。
        {report.yesterdayPurchases.unknown > 0 && ' 另有 '+report.yesterdayPurchases.unknown+' 单待核实购买日期。'}</p>}
      {report.orderError && <p className="text-amber-700">{report.orderError}</p>}
      {!orders.length && <p className="text-sm text-gray-500">{day.billError ? '当日采购账单待核实。' : '该日暂无相关采购订单。'}</p>}
      {orders.map(order=><details key={order.id} className="border-b py-3 text-sm"><summary className="cursor-pointer">
        {order.id}　·　{order.items.length} 条明细　·　发货费 {yuan(order.shipping.reduce((s,r)=>s+r.amount,0))}　·　已归属净额 {yuan(order.net)}
      </summary><div className="mt-3 overflow-auto"><table className={table}><thead><tr>{['付款/退款时间','购买日期','交易类型','商品','物品编号','IMEI','物品金额','交易服务费','合计'].map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>
        {order.items.map((r,i)=><tr key={i}>{[r.time,r.purchaseDate || '待确认',r.type,r.name,r.product,r.imei,yuan(r.price),yuan(r.service),yuan(r.net)].map((v,j)=><td key={j}>{v}</td>)}</tr>)}
      </tbody></table></div>{order.shipping.map((s,i)=><p key={i} className="pt-2">{s.time}　买家订单发货服务费　{yuan(s.amount)}</p>)}</details>)}
      {!!unmatched.length && <details className="mt-4 text-sm"><summary className="cursor-pointer">待归属发货费 · {unmatched.length} 笔 · {yuan(unmatched.reduce((s,r)=>s+r.amount,0))}</summary>
        {unmatched.map((r,i)=><div key={i} className="mt-2">{r.time}　{r.id || '缺少订单号'}　{yuan(r.amount)}</div>)}</details>}
    </div>
  </>;
}
function notifyWalletUpdated() {
  window.dispatchEvent(new Event('hc-wallet-updated'));
  if (typeof BroadcastChannel==='undefined') return;
  const channel=new BroadcastChannel('hc-paijitang-wallet');
  channel.postMessage('updated');
  channel.close();
}
export function PaijitangWallet() {
  const {can, pagePermissions} = usePermission();
  const mayReadMovement = can('*') || pagePermissions.includes('/paijitang/movement');
  const view:WalletView = mayReadMovement ? 'movement' : 'balance';
  const [companies,setCompanies] = useState<string[] | null>(null);
  const companyRequest = useRef<{view:WalletView;version:number;names:Promise<string[]>} | null>(null);
  const [company,setCompany] = useState('');
  const [day,setDay] = useState(shanghaiDay);
  const [version,setVersion] = useState(0);
  const [calendar,setCalendar] = useState<{key:string;days:CalendarDay[]} | null>(null);
  const [detail,setDetail] = useState<{key:string;record:WalletSnapshot|null} | null>(null);
  const [syncing,setSyncing] = useState(false);
  const [error,setError] = useState('');
  const [companyError,setCompanyError] = useState('');
  const [detailError,setDetailError] = useState('');
  const [syncError,setSyncError] = useState('');
  const month = day.slice(0,7);
  const calendarKey = JSON.stringify([company,month,version,view]);
  const loadingCalendar = company ? calendar?.key !== calendarKey && !error : !companies && !companyError;
  const entries = calendar?.key===calendarKey ? calendar.days : [];
  const entry = entries.find(row=>row.day===day);
  const latestBalanceDay = entries.reduce((latest, row) =>
    (row.balance || row.close !== undefined) && row.day > latest ? row.day : latest, '');
  const reportDay = mayReadMovement ? entry?.reportDay : undefined;
  const reportId=entry?.reportId;
  const detailKey = JSON.stringify([company,reportDay,reportId,version]);
  const report = detail?.key===detailKey ? detail.record?.movement : undefined;
  const flow = report?.days.find(row=>row.day===day);
  useEffect(()=>{
    let active = true;
    setCompanyError('');
    if (companyRequest.current?.view !== view || companyRequest.current.version !== version) {
      companyRequest.current = {view,version,names:listWalletCompanies(view)};
    }
    companyRequest.current.names.then(names=>{
      if (!active) return;
      setCompanies(names);
      const preferred = sessionStorage.getItem('hc-paijitang-company');
      setCompany(current=>{
        if (names.includes(current)) return current;
        return preferred && names.includes(preferred) ? preferred : names[0] || '';
      });
    }).catch(e=>{if(active)setCompanyError(e.message);});
    return ()=>{active=false;};
  },[view,version]);
  useEffect(()=>{
    setError('');
    if (!company) return;
    let active = true;
    readWalletMonth(view,company,month).then(days=>{
      if (active) setCalendar({key:calendarKey,days});
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[view,company,month,calendarKey]);
  useEffect(()=>{
    let active = true;
    setDetailError('');
    if (company && reportDay) {
      readWallet('movement',company,reportDay,reportId).then(record=>{
        if (active) setDetail({key:detailKey,record});
      }).catch(e=>{if(active)setDetailError(e.message);});
    }
    return ()=>{active=false;};
  },[company,reportDay,reportId,detailKey]);
  function selectCompany(name: string) {
    setCompany(name);
    sessionStorage.setItem('hc-paijitang-company', name);
    window.dispatchEvent(new CustomEvent('hc-wallet-company', {detail:name}));
  }
  useEffect(() => {
    const change = (event: Event) => setCompany((event as CustomEvent<string>).detail);
    window.addEventListener('hc-wallet-company', change);
    return () => window.removeEventListener('hc-wallet-company', change);
  }, []);
  const canUpload = view === 'movement' && can('paijitang:sync');
  useEffect(() => {
    if (!canUpload) return;
    const receive = async (event: Event) => {
      const {id, snapshot} = (event as CustomEvent).detail;
      try {
        const saved = await saveWalletSnapshot('movement',snapshot);
        window.dispatchEvent(new CustomEvent('hc-wallet-upload-result',{detail:{id,...saved}}));
        notifyWalletUpdated();
      } catch (error) {
        window.dispatchEvent(new CustomEvent('hc-wallet-upload-result',{detail:{id,error:error instanceof Error ? error.message : '同步失败'}}));
      }
    };
    window.addEventListener('hc-wallet-upload',receive);
    document.documentElement.dataset.walletUploadReady = 'true';
    return () => {
      window.removeEventListener('hc-wallet-upload',receive);
      delete document.documentElement.dataset.walletUploadReady;
    };
  },[canUpload]);
  async function sync(selectedDay?:string) {
    setSyncing(true); setSyncError('');
    try {
      const result = await syncWallet(view,selectedDay,selectedDay ? company : undefined);
      selectCompany(result.company); setDay(selectedDay || result.day);
      notifyWalletUpdated();
    } catch(e) {setSyncError(e instanceof Error ? e.message : String(e));}
    finally {setSyncing(false);}
  }
  useEffect(()=>{
    const changed=()=>setVersion(v=>v+1);
    window.addEventListener('hc-wallet-updated',changed);
    const channel=typeof BroadcastChannel==='undefined' ? null : new BroadcastChannel('hc-paijitang-wallet');
    if (channel) channel.onmessage=changed;
    return ()=>{
      channel?.close();
      window.removeEventListener('hc-wallet-updated',changed);
    };
  },[]);
  return <section className="wallet-page space-y-4">
    <header className="wallet-header">
      <h1>钱包余额</h1>
      <div className="wallet-toolbar"><label className="wallet-company"><select aria-label="公司" value={company} onChange={e=>selectCompany(e.target.value)}>
        {!companies?.length && <option value="">{companyError?'公司列表读取失败':companies?'暂无已同步公司':'正在读取公司…'}</option>}{companies?.map(c=><option key={c}>{c}</option>)}</select><Filter size={15}/></label>
        <div className="wallet-tools"><button aria-label="刷新" title="刷新" onClick={()=>setVersion(v=>v+1)}><RefreshCw size={16}/></button>
        {can('paijitang:sync') && <button disabled={syncing} onClick={()=>sync()}>{syncing?'正在读取拍机堂':'同步本浏览器账户'}</button>}</div>
      </div>
    </header>
    {(syncError || companyError || error) && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{[syncError,companyError,error].filter(Boolean).join(' · ')} {(companyError || error) && <button className="underline" onClick={()=>setVersion(v=>v+1)}>重试</button>}</div>}
    <WalletCalendar month={month} today={shanghaiDay()} selected={day} entries={entries} select={setDay}
      changeMonth={value=>setDay(value===shanghaiDay().slice(0,7)?shanghaiDay():value+'-01')}/>
    <section aria-label="所选日期明细" aria-live="polite" className="space-y-3">
      <h3 className="text-lg font-semibold">账户余额 · {day} <span className="ml-2 text-sm font-normal text-slate-500">{company}</span></h3>
      {canUpload && company && day<shanghaiDay() && <button className="text-sm text-blue-700 underline" disabled={syncing} onClick={()=>sync(day)}>补采所选日及次日账单</button>}
      {companyError || error ? null : loadingCalendar ? <p>正在读取月度余额…</p> : !entry ? <div className={panel}>
        <p>该日暂无同步记录。</p>
        {latestBalanceDay && <button className="mt-2 text-sm text-blue-700 underline" onClick={()=>setDay(latestBalanceDay)}>
          查看本月最近余额（{latestBalanceDay}）
        </button>}
      </div> : <>
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric label={entry.close!==undefined?'日终余额（推算）':'采集时余额'}
            value={entry.close!==undefined ? yuan(entry.close) : entry.balance ? money.format(Number(entry.balance.amounts.总资金)) : '待核实'}/>
          {mayReadMovement && <>
            <Metric label="当日收入" value={billMoney(report?.source==='transactionBill' ? flow?.income : null)}/>
            <Metric label="当日净变动" value={billMoney(billNet(flow))}/>
          </>}
        </div>
        {entry.reportDay && !entry.balance && entry.close===undefined &&
          <p className={panel}>已有账单记录，缺少可用于推算这一天余额的资金数据。</p>}
        {entry.balance && <details className={panel} open>
          <summary className="cursor-pointer font-medium">账户余额明细 · {new Date(entry.balance.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})} 采集</summary>
          <div className="mt-3 space-y-3"><BalancePanel balance={entry.balance}/></div>
        </details>}
        {detailError && <p role="alert" className="text-red-700">{detailError}</p>}
        {mayReadMovement && report ? <MovementPanel report={report} selected={day}/> : mayReadMovement && !detailError &&
          <p className={panel}>{reportDay && detail?.key!==detailKey?'正在读取当日账单…':'该日暂无交易账单记录。'}</p>}
      </>}
    </section>
  </section>;
}
