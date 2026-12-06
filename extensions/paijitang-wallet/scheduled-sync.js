import {dayAt, shiftDay, dueDay, key} from './calendar.js';

// Persist the captured batch before upload. Replaying the same capturedAt uses
// the same CloudBase snapshot ID even if the acknowledgement was lost.
export async function syncDueWallet({company, storage, collect, upload, now = Date.now()}) {
  const stateKey = key(company, 'hc-sync', 'state');
  const state = (await storage.get(stateKey))[stateKey] || {pending:[]};
  const today = dayAt(now);
  const due = dueDay(now) === shiftDay(today,-1);
  let issue = '';
  if (due && state.completeDay !== today && !state.pending.includes(today)) {
    try {
      const batch = await collect('movement');
      const days = batch.movement?.days;
      if (batch.company !== company || dayAt(Date.parse(batch.capturedAt || batch.balance?.capturedAt)) !== today ||
          days?.length !== 2 || days[0].day !== shiftDay(today,-1) || days[1].day !== today) {
        throw Error('公司或两日账期不匹配，需重新采集');
      }
      const pending = [...state.pending,today];
      await storage.set({[key(company,'hc-pending',today)]:batch, [stateKey]:{...state,pending}});
      state.pending = pending;
    } catch (error) {
      issue = error.message;
    }
  }
  while (state.pending.length) {
    const day = state.pending[0];
    const batchKey = key(company,'hc-pending',day);
    const batch = (await storage.get(batchKey))[batchKey];
    if (!batch || batch.company !== company) throw Error('本地待同步批次与本次采集公司不符');
    await upload(batch);
    const report = batch.movement;
    const complete = report.stable && !report.orderError && report.days.every(d => !d.billError);
    if (complete) state.completeDay = day;
    state.lastUpload = {day, capturedAt:batch.capturedAt || batch.balance.capturedAt, complete};
    state.pending.shift();
    await storage.set({[stateKey]:state});
    await storage.remove(batchKey);
    if (!complete && day === today) issue = '已上传，部分账单、采购明细或日终余额待复核';
  }
  if (issue) throw Error(issue);
  return state.lastUpload;
}
