import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarDay } from '../lib/paijitangWallet';

const weekdays = ['日','一','二','三','四','五','六'];
const money = new Intl.NumberFormat('zh-CN', {minimumFractionDigits:2, maximumFractionDigits:2});

function describeDay(date:string, record?:CalendarDay) {
  const balance=record?.close!==undefined ? record.close/100 : record?.balance ? Number(record.balance.amounts.总资金) : null;
  const net=record?.net;
  const direction=net===undefined ? record?.direction : Math.sign(net);
  const tone=direction===undefined ? 'unknown' : direction>0 ? 'positive' : direction<0 ? 'negative' : 'neutral';
  const label=record?.close!==undefined ? '日终推算' : '采集余额';
  const balanceText=balance===null ? '—' : money.format(balance);
  const change=net===undefined ? (direction===1?'增加':direction===-1?'减少':direction===0?'持平':null)
    : net===0 ? '持平' : (net>0?'+':'')+money.format(net/100);
  const accessible=[date,balance===null?'无余额记录':label+' '+balanceText+' 元',
    change===null ? (record?'变动待核实':'') : net ? '净变动 '+change+' 元' : change].filter(Boolean).join(' · ');
  return {balanceText, change, tone, accessible, filled:balance!==null || change!==null};
}

export function WalletCalendar({month, today, selected, entries, changeMonth, select}: {
  month:string; today:string; selected:string; entries:CalendarDay[];
  changeMonth:(month:string)=>void; select:(day:string)=>void;
}) {
  const [year, number] = month.split('-').map(Number);
  const offset = new Date(Date.UTC(year, number-1, 1)).getUTCDay();
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const records = new Map(entries.map(entry => [entry.day,entry]));
  const shift = (n:number) => changeMonth(new Date(Date.UTC(year,number-1+n,1)).toISOString().slice(0,7));
  return <section className="wallet-month" aria-label="每日账户余额">
    <div className="wallet-month-nav">
      <button aria-label="上个月" onClick={()=>shift(-1)}><ChevronLeft size={19}/></button>
      <label>{year}年 {number}月
        <input aria-label="选择月份" type="month" value={month} max={today.slice(0,7)}
          onClick={e=>e.currentTarget.showPicker?.()}
          onChange={e=>{if(e.target.value && e.target.value<=today.slice(0,7)) changeMonth(e.target.value);}}/>
      </label>
      <button aria-label="下个月" disabled={month>=today.slice(0,7)} onClick={()=>shift(1)}><ChevronRight size={19}/></button>
    </div>
    <div className="wallet-days">
      {weekdays.map(label=><div key={label} className="wallet-weekday">{label}</div>)}
      {Array.from({length:offset},(_,i)=><div key={'space'+i}/>)}
      {Array.from({length:count},(_,i)=>{
        const n=i+1, date=month+'-'+String(n).padStart(2,'0');
        const record=records.get(date);
        const future=date>today;
        const {balanceText,change,tone,accessible,filled}=describeDay(date,record);
        return <button type="button" key={date} aria-pressed={selected===date} disabled={future}
          aria-label={accessible} title={accessible} data-tone={tone} data-filled={filled}
          onClick={()=>select(date)} className="wallet-day">
          <span>{date===today?'今':n}</span>
          {!future && <small>{balanceText}</small>}
          {!future && filled && <>
            <em className="wallet-delta">{change ?? '变动待核实'}</em>
            <em className="wallet-mark" aria-hidden>{tone==='positive'?'↑':tone==='negative'?'↓':tone==='neutral'?'·':'?'}</em>
          </>}
        </button>;
      })}
    </div>
    {records.has(selected) && <p className="wallet-selected">{describeDay(selected,records.get(selected)).accessible}</p>}
    <footer><span>账户余额（元）<span className="wallet-legend"><i data-tone="positive">↑ 增加</i><i data-tone="negative">↓ 减少</i><i>· 持平</i></span></span><button onClick={()=>select(today)}>回到今天</button></footer>
  </section>;
}
