import { read, utils } from './vendor/xlsx.mjs';

const types = ['二手物品买入','二手物品卖出','维修物品','其他调整'];
export const settlementFields={'二手物品买入':'付款/退款时间','二手物品卖出':'结算/扣款时间','维修物品':'时间','其他调整':'账户调整时间'};
const clean = v => String(v ?? '').trim();
const dateOf = v => clean(v).slice(0,10);
export function cents(value) {
  const text = clean(value).replaceAll(',','');
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(text)) throw Error('账单金额格式异常：' + text);
  const [integer, fraction=''] = text.replace(/^[+-]/,'').split('.');
  const n = Number(integer)*100 + Number(fraction.padEnd(2,'0'));
  if (!Number.isSafeInteger(n)) throw Error('金额超出可核对范围');
  return text.startsWith('-') ? -n : n;
}
function periodCheck(value, start, end) {
  const d=dateOf(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < start || d > end) throw Error('明细行日期不属于所选账期');
}
function rowsWithHeaders(grid, index) {
  if (index < 0) throw Error('找不到官方明细表头');
  const headers=grid[index].map(clean);
  if (new Set(headers).size !== headers.length || headers.includes('')) throw Error('明细表头不完整');
  return grid.slice(index+1).filter(row=>row.some(v=>clean(v))).map(row=>{
    if (row.length > headers.length) throw Error('明细列数超出表头');
    return Object.fromEntries(headers.map((h,i)=>[h,clean(row[i])]));
  });
}
function parseFlows(bytes,start,end) {
  let csv;
  try { csv=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { csv=new TextDecoder('gb18030',{fatal:true}).decode(bytes); }
  const csvBook=read(csv,{type:'string',raw:true,FS:','});
  const grid=utils.sheet_to_json(csvBook.Sheets[csvBook.SheetNames[0]],{header:1,raw:true,blankrows:false});
  const required=['创建时间','收支类型','交易分类','收支金额(元)','状态','完成时间'];
  if (!required.every(h=>grid[0]?.map(clean).includes(h))) throw Error('资金流水 CSV 表头不符');
  const flows=rowsWithHeaders(grid,0);
  let total=0;
  for (const row of flows) {
    periodCheck(row.创建时间,start,end);
    if (!['收入','支出'].includes(row.收支类型)) throw Error('未知流水收支类型');
    const signed=Math.abs(cents(row['收支金额(元)'])) * (row.收支类型==='支出'?-1:1);
    if (row.状态==='成功') total+=signed;
    else if (!['失败','已关闭','处理中','已取消','待支付'].includes(row.状态)) throw Error('未知资金流水状态：'+row.状态);
  }
  return { flows,total };
}
function detailKind(name) {
  if (/买入/.test(name)) return types[0];
  if (/卖出/.test(name)) return types[1];
  if (/维修|换屏/.test(name)) return types[2];
  if (/其他调整/.test(name)) return types[3];
  throw Error('未识别的账单明细页：'+name);
}
function feeLine(lines, group, row, label, value, time, keepZero=false) {
  if (!clean(value)) return;
  const amount=cents(value);
  if (!amount && !keepZero) return;
  lines.push({来源:group,费用类型:label,金额分:amount,时间:time,订单号:row.订单号 || '',物品编号:row.物品编号 || '',说明:row.费用说明 || ''});
}
export function verifyFlowPage(flows,evidence) {
  if (!evidence || (evidence.complete && flows.length!==evidence.rows.length)) throw Error('资金导出条数与当前公司网页不符');
  const fields=['创建时间','收支类型','交易分类','收支金额(元)','状态','完成时间'];
  const fingerprint=values=>JSON.stringify(values.map((v,i)=>i===3?Math.abs(cents(clean(v).replace(/[￥¥\s]/g,''))):clean(v).replace(/^[-—]$/,'')));
  const counts=new Map();
  for (const flow of flows) {
    const id=fingerprint(fields.map(f=>flow[f]));
    counts.set(id,(counts.get(id)||0)+1);
  }
  for (const row of evidence.rows) {
    const id=fingerprint(row);
    if (!counts.get(id)) throw Error('资金导出与当前公司网页明细不符');
    counts.set(id,counts.get(id)-1);
  }
}
// All monetary comparison is in integer fen. Fee lines are explanatory components
// of bill rows and are never added to the bill net a second time.
export function parseStatement(xlsxBytes,{company,start,end=start}) {
  if (xlsxBytes[0]!==0x50 || xlsxBytes[1]!==0x4b) throw Error('整体账单不是 XLSX 文件');
  const book=read(xlsxBytes,{type:'array',cellDates:false});
  const grids=Object.fromEntries(book.SheetNames.map(name=>[name,utils.sheet_to_json(book.Sheets[name],{header:1,raw:true,defval:'',blankrows:false})]));
  const summary=grids['账目总计'];
  const identity=summary?.[0]?.map(clean) || [];
  if (!identity.some(v=>v.replace(/^商家名称[：:]\s*/,'')===company && /^商家名称/.test(v))) throw Error('整体账单公司与本次采集公司不一致');
  const period=identity.find(v=>/^账期时间/.test(v)) || '';
  const dates=[...period.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)].map(m=>[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-'));
  if (!dates.length || dates.length>2 || dates[0]!==start || dates.at(-1)!==end) throw Error('整体账单账期不符');
  const bills=Object.fromEntries(types.map(k=>[k,[]])), fees=[], totals=Object.fromEntries(types.map(k=>[k,0]));
  for (const [name,grid] of Object.entries(grids)) {
    if (name==='账目总计') continue;
    const group=detailKind(name);
    const timeField=settlementFields[group];
    const header=grid.findIndex(row=>row.map(clean).includes(timeField));
    for (const row of rowsWithHeaders(grid,header)) {
      const time=row[timeField];
      periodCheck(time,start,end);
      const amount=statementAmount(group,row);
      totals[group]+=amount;
      bills[group].push(row);
      if (group==='其他调整') {
        if (/费|保障服务|佣金/.test(row.费用类型)) feeLine(fees,group,row,row.费用类型,row['实收/实扣金额'] || '0',time,true);
      } else {
        for (const [label,value] of Object.entries(row)) {
          if ((/费(?:用)?(?:退款|退回|返还)?$/.test(label) || /^保障服务(?:退款)?$/.test(label)) && !/合计|总计/.test(label)) {
            feeLine(fees,group,row,label,value,time);
          }
        }
      }
    }
  }
  // Compare category subtotals when supplied, including an unexpectedly omitted detail sheet.
  for (const [label,sub,value] of summary.slice(1)) {
    if (clean(sub) || !clean(value)) continue;
    if (/买入|卖出|维修|其他调整/.test(label) && totals[detailKind(label)]!==cents(value)) throw Error('汇总页与明细金额不符：'+label);
  }
  const billCents=Object.values(totals).reduce((a,b)=>a+b,0);
  return {version:3,company,start,end,bills,fees,totals,billCents};
}
export function statementAmount(group,row) {
  const field=group==='其他调整' ? '实收/实扣金额' : group==='维修物品' && !('合计' in row) ? '换屏服务费' : '合计';
  if (!(field in row)) throw Error('账单明细缺少'+field);
  return cents(group==='其他调整' && row[field]==='' ? '0' : row[field]);
}
// Explicit offline comparison of an older export pair.
export function reconcile(xlsxBytes,csvBytes,{company,start,end=start}) {
  const statement=parseStatement(xlsxBytes,{company,start,end});
  const {billCents}=statement;
  const {flows,total:flowCents}=parseFlows(csvBytes,start,end);
  const differenceCents=billCents-flowCents;
  return {...statement,version:2,flows,flowCents,differenceCents,matched:differenceCents===0};
}
