import { shiftDay } from './calendar.js';
import { buildMovement } from './movement.js';
import { parseStatement, settlementFields } from './reconcile.js';

export async function readStatementRange(bytes,company,start,end) {
  const parsed=parseStatement(bytes,{company,start,end});
  const byDay=new Map();
  for (let day=start;day<=end;day=shiftDay(day,1)) {
    byDay.set(day,{day,bill:{bills:Object.fromEntries(Object.keys(settlementFields).map(group=>[group,[]]))}});
  }
  for (const [group,rows] of Object.entries(parsed.bills)) {
    for (const row of rows) {
      const day=row[settlementFields[group]].slice(0,10);
      const entry=byDay.get(day);
      if (!entry) throw Error('交易明细日期与导出区间不符');
      entry.bill.bills[group].push(row);
    }
  }
  const days=[...byDay.values()];
  const movement=buildMovement(days,null,null);
  const net=movement.days.reduce((sum,d)=>sum+d.income+d.expense,0);
  if (net!==parsed.billCents) throw Error('逐日净变动与整体账单金额不一致');
  movement.statementFile={start,end,sha256:await statementHash(bytes)};
  return {parsed,days,movement};
}

export async function statementHash(bytes) {
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(digest,v=>v.toString(16).padStart(2,'0')).join('');
}
