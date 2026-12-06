import { dayAt, shiftDay } from './calendar.js';
import { summarizeBill } from './movement.js';

export function rangeLength(start,end,today=dayAt()) {
  for (const day of [start,end]) {
    if (typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0,10)!==day) throw Error('请选择有效的开始日期和结束日期');
  }
  if (end<start) throw Error('结束日期不能早于开始日期');
  if (end>today) throw Error('结束日期不能晚于北京时间今天');
  return 1+(Date.parse(end)-Date.parse(start))/86400000;
}

// The official picker identifies the unavailable endpoint. Retry the remaining
// dates as one workbook so an unpublished day cannot block published days.
export async function syncAvailableDates(start,end,sync,markUnpublished) {
  while (start<=end) {
    try {
      return await sync(start,end);
    } catch (error) {
      const day=/^平台暂未开放该账期 (\d{4}-\d{2}-\d{2})$/.exec(error.message)?.[1];
      if (day!==start && day!==end) throw error;
      await markUnpublished(day);
      if (day===start) start=shiftDay(start,1);
      else end=shiftDay(end,-1);
    }
  }
}

export function dailyResult(day,archive,observed,receipt) {
  const useArchive=archive?.version>=2 && archive.bills && (!observed || archive.syncedAt>observed.capturedAt);
  const bill=useArchive ? archive : observed?.bill;
  const capturedAt=useArchive ? archive.syncedAt : observed?.capturedAt;
  const rows=bill && Object.values(bill.bills).reduce((sum,items)=>sum+items.length,0);
  if (receipt && (!capturedAt || receipt.capturedAt>=capturedAt)) {
    return {day,state:'已入库',income:receipt.income,expense:receipt.expense,
      rows:receipt.capturedAt===capturedAt ? rows : undefined};
  }
  if (bill) {
    const {income,expense}=summarizeBill(bill);
    return {day,state:'未确认入库',income,expense,rows};
  }
  return {day,state:observed?.issue || '待同步'};
}

export function rangeSummary(days,totalDays) {
  let booked=0,unpublished=0,income=0,expense=0;
  for (const row of days) {
    if (row.state==='已入库') booked++;
    if (row.state==='待出账') unpublished++;
    if (row.income!=null) {
      income+=row.income;
      expense+=row.expense;
    }
  }
  return {booked,unpublished,unconfirmed:totalDays-booked-unpublished,income,expense};
}
