import { formatCents as money } from '../utils/format';
import { Fragment, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { displayTime, hcReasons, request, type Calculation } from '../lib/zanchen';

const fieldNames:Record<string,string>={
  amountCents:'金额',serviceFeeCents:'服务费',channelType:'渠道',orderNo:'订单号',tradeNo:'交易号',description:'交易说明',
  period:'期数',tradeTime:'交易时间',generatedAt:'生成时间',feeRate:'费率',productName:'货品',salesChannel:'商户',
  included:'是否计入',reason:'计入原因',serialNumber:'订单序号',
};

const states:Record<string,string> = {
  pending:'待核算', running:'核算中', retry:'等待重试', review:'待复核', missing:'缺少核算记录',
  published:'已发布', superseded:'已被更新',
};
const reasons:Record<string,string> = {
  ...hcReasons, unknownTrade:'未知交易说明', unknownBill:'未知技术费说明', tradeDirection:'交易方向或金额异常',
  billDirection:'技术费方向或金额异常', feeDirection:'支付服务费方向异常', CLASSIFICATION:'存在待分类流水或异常订单',
  SOURCE_CHANGED:'来源明细发生变化', HC_SCOPE:'四商户授权配置异常', HC_WRONG_SCOPE:'商户字典或订单范围异常',
  HC_UNSTABLE:'订单读取期间发生变化', READ_FAILED:'数据读取失败', RAW_INVALID:'原始凭据或明细不完整',
  DETAIL_INVALID:'明细校验未通过', PREVIOUS_INCOMPLETE:'原报表明细不完整', HC_OVERFLOW:'合计金额超出范围',
  HC_INVALID_COUNT:'订单笔数异常', STALE_PUBLICATION:'核算期间版本已更新',
  changed:'关键字段变化', added:'补录', missing:'缺失', moved:'改期', duplicate:'重复',
};
const sourceNames:Record<string,string>={trade:'交易',bill:'对账单',hc:'线下订单'};
type Version = {
  calculationId:string; rawVersion:string; hcSnapshotVersion:string; ruleVersion:string;
  active:boolean; actualRentCents:number|null; createdAt:string; reason?:string;
};
type Issue = {source:string;id:string;reason:string;description:string;amountCents:number|null};
type Diff = {source:string;id:string;reason:string;before:number|null;after:number|null;fields:string[]};
type History = {versions:Version[];selected?:string;issues?:Issue[];baseVersion?:string;
  differences?:{count:number;sample:Diff[]}};
const amount=(value:number|null)=>value===null?'—':money(value);
const link='text-primary hover:underline disabled:opacity-50';

function Versions({companyId,day}:{companyId:string;day:Calculation}) {
  const [history,setHistory]=useState<History>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function load(calculationId?:string) {
    setBusy(true);
    setError('');
    try {
      setHistory(await request<History>('calculationHistory',{companyId,bizDate:day.bizDate,calculationId}));
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }
  const selected=history?.versions.find(v=>v.calculationId===history.selected);
  return <div className="space-y-2">
    <button type="button" className={link} disabled={busy} aria-expanded={!!history}
      onClick={()=>history?setHistory(undefined):load(day.calculationId)}>{busy?'读取中…':history?'收起版本':'查看版本与差异'}</button>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {history && !selected && <p>暂无已生成版本</p>}
    {selected && history && <div className="space-y-2 rounded-md bg-canvas p-3 text-xs leading-5">
      <select aria-label="核算版本" className="max-w-full rounded border border-line bg-white p-1" disabled={busy}
        value={selected.calculationId} onChange={e=>load(e.target.value)}>
        {history.versions.map(v=><option key={v.calculationId} value={v.calculationId}>
          {displayTime(v.createdAt)} · {v.ruleVersion} · {v.active?'当前生效':v.reason?'待复核':'历史版本'} · {amount(v.actualRentCents)}
        </option>)}
      </select>
      <div className="break-all text-muted">原始版本 {selected.rawVersion}<br/>订单快照 {selected.hcSnapshotVersion}
        <br/>核算版本 {selected.calculationId}{history.baseVersion && <> · 对比版本 {history.baseVersion}</>}</div>
      {selected.reason && <p className="text-amber-800">{reasons[selected.reason] || selected.reason}</p>}
      {history.issues?.map(i=><p key={i.source+i.id}>{sourceNames[i.source]} {i.id} · {i.description} · {reasons[i.reason] || i.reason} · {amount(i.amountCents)}</p>)}
      {history.differences?.sample.map((d,i)=><p key={i}>{sourceNames[d.source]} {d.id} · {reasons[d.reason] || d.reason} · {amount(d.before)} → {amount(d.after)}
        {d.fields?.length>0 && ' · '+d.fields.map(key=>fieldNames[key] || key).join('、')}</p>)}
      <p className="text-muted">异常和差异各展示前 100 项，金额按来源正负号显示。</p>
    </div>}
  </div>;
}

type Props={companyId:string;days:Calculation[];allowDetails:boolean;canCalculate:boolean;refresh:()=>void};
export function ZanchenCalculations({companyId,days,allowDetails,canCalculate,refresh}:Props) {
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [confirm,setConfirm]=useState('');
  const waiting=days.filter(r=>r.status!=='published');
  async function recalculate(day:Calculation) {
    setError('');
    setBusy(day.bizDate);
    try {
      await request('recalculate',{companyId,bizDate:day.bizDate,rawVersion:day.rawVersion});
      refresh();
    } catch(e) {setError((e as Error).message);}
    finally {setBusy('');setConfirm('');}
  }
  return <section aria-label="独立核算" className="glass-card p-4 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" aria-expanded={open} className="inline-flex items-center gap-1 font-medium" onClick={()=>setOpen(!open)}>
        核算进度<ChevronDown size={15} className={open?'rotate-180':''}/></button>
      <span className="text-muted">原始数据已入库 {days.length} 天</span>
      {waiting.length>0 && <span className="text-amber-800">{waiting.length} 天未完成发布</span>}
      <button type="button" className={link+' ml-auto inline-flex items-center gap-1'} onClick={refresh}><RefreshCw size={14}/>刷新进度</button>
    </div>
    {open && <div className="mt-3">
      <p className="pb-2 text-xs text-muted">重算使用已入库的赞晨明细，重新读取 HC 订单。未入库的日期请在 Python 采集器中补采。</p>
      {error && <p className="text-danger" role="alert">{error}</p>}
      <div className="max-h-96 overflow-auto">
        {[...waiting,...days.filter(r=>r.status==='published')].map(day=><Fragment key={day.bizDate}>
          <div className="flex flex-wrap items-center gap-3 border-t border-line py-3 text-[13px]">
            <span className="font-medium">{day.bizDate}</span>
            <span className={day.status==='published'?'text-emerald-700':'text-amber-800'}>{states[day.status]}</span>
            <span className="text-muted">{day.ruleVersion} {day.reason && (reasons[day.reason] || day.reason)}
              {day.issueCount>0 && ' · 异常 '+day.issueCount+' 笔'}{day.differenceCount>0 && ' · 差异 '+day.differenceCount+' 项'}
              {day.status!=='published' && (day.activeVersion?' · 沿用上版':' · 未计入汇总')}</span>
            {canCalculate && !['pending','running'].includes(day.status) &&
              <button className={link+' ml-auto'} type="button" disabled={!!busy} onClick={()=>setConfirm(day.bizDate)}>重新核算</button>}
          </div>
          {confirm===day.bizDate && <div className="mb-2 flex flex-wrap gap-3 rounded bg-blue-50 p-3">
            <span>核算 {day.bizDate}，通过检查后自动更新日报。</span>
            <button type="button" className={link} disabled={!!busy} onClick={()=>recalculate(day)}>确认重算</button>
            <button type="button" disabled={!!busy} onClick={()=>setConfirm('')}>取消</button>
          </div>}
          {allowDetails && (day.calculationId || day.activeVersion) && <div className="pb-2"><Versions companyId={companyId} day={day}/></div>}
        </Fragment>)}
      </div>
    </div>}
  </section>;
}
