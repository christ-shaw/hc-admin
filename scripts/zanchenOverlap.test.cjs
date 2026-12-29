const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,bizDate,companyId,groups,now}=require('./zanchenCalculationFixture.cjs');
const {evidence,logs}=require('../cloud_functions/manageZanchenTransactions/overlap');
const {days,calc,tables}=require('../cloud_functions/manageZanchenTransactions/financeBinding');
const {manage}=require('../cloud_functions/manageZanchenTransactions/management');

async function fixture() {
  const f=setup();
  const admin={...f.user,id:'admin',reviewCompanies:[companyId]};
  const report=async()=> (await f.call('summary',{start:bizDate,end:bizDate},admin)).data;
  const confirm=(snapshotId, decision='duplicate', extra={}, user=admin)=>f.call('reviewOverlap',
    {bizDate,snapshotId,orderId:'a',decision,note:'核对凭证',...extra},user);
  const receipt=await f.upload();
  assert.equal(await f.run(receipt),'published');
  return {...f,admin,report,confirm,receipt};
}
async function publishRefund(f,day,cents,sourceId) {
  const item=groups(day)['34'][0];
  f.orders.length=0;
  const rows={'34':[{...item,sourceId,description:'账单租金退款',amountCents:-cents,serviceFeeCents:0}]};
  assert.equal(await f.run(await f.upload(rows,day)),'published');
}

test('同一笔收款跨日分次原路退回，部分时仅提示余额，全退后只解除疑点',async()=>{
  const f=await fixture();
  const before=await f.report();
  await publishRefund(f,'2026-12-16',4000,'10');
  const partial=await f.report();
  assert.equal(partial.total.overlapCents,6000);
  assert.equal(partial.total.actualRentCents,before.total.actualRentCents);
  assert.equal((await f.confirm(before.snapshotId)).success,false);
  await publishRefund(f,'2026-12-17',6000,'11');
  const cleared=await f.report();
  assert.equal(cleared.total.overlapCount,0);
  assert.equal(cleared.overlaps[0].state,'refunded');
  assert.equal(cleared.overlaps[0].matches[0].refunds.length,2);
  assert.equal(cleared.total.actualRentCents,before.total.actualRentCents);
  assert.equal((await f.confirm(cleared.snapshotId)).success,false);
  const hc=await f.call('list',{snapshotId:cleared.snapshotId,metric:'offlineRentCents'},f.admin);
  assert.equal(hc.data.total,2);
  assert.ok(hc.data.rows[0].flags.includes('refunded'));
  assert.ok(!hc.data.rows[0].flags.includes('overlap'));
  const range=await f.call('summary',{start:bizDate,end:'2026-12-17'});
  assert.equal(range.data.total.actualRentCents,before.total.actualRentCents-10000);
  assert.equal(range.data.total.rentRefundCents,before.total.rentRefundCents+10000);
});

test('同日全退、同号不同期、空编号、重复收款及超退不会误抵',()=>{
  const t={...groups()['34'][0],bizDate,tradeTime:new Date(now)};
  const r={...t,description:'账单租金退款',amountCents:-10000,sourceId:'8'};
  const remaining=(...other)=>evidence(t,[t,...other]).remainingCents;
  assert.equal(remaining(r),0);
  for(const key of ['period','orderNo','tradeNo','channelType'])
    assert.equal(remaining({...r,[key]:'different'}),10000);
  assert.equal(remaining({...r,description:'违约金退款'}),10000);
  assert.equal(remaining({...r,amountCents:-10001}),null);
  assert.equal(remaining({...r,tradeTime:new Date(now-1000)}),null);
  assert.equal(remaining(r,{...t,sourceId:'9'}),null);
  assert.equal(remaining(r,r),null);
  assert.equal(evidence({...t,tradeNo:''},[]).remainingCents,null);
});

test('并发人工确认只生效一次，原日报、线上明细和任务保持原样，可撤销并改判独立收款',async()=>{
  const f=await fixture();
  const read=()=>Promise.all([days,calc.pending,calc.heads,calc.meta,tables.hc,tables.trade].map(t=>f.rows(t)));
  const original=await read();
  const before=await f.report();
  const submitted=await Promise.all([f.confirm(before.snapshotId),f.confirm(before.snapshotId)]);
  assert.equal(submitted.filter(r=>r.success).length,1);
  const after=await f.report();
  assert.equal(after.overlaps[0].state,'duplicate');
  assert.equal(after.total.overlapCount,0);
  assert.equal(after.total.actualRentCents,before.total.actualRentCents-10000);
  assert.equal(after.total.offlineRentCents,4510);
  assert.equal(after.total.platformRentCents,before.total.platformRentCents);
  const list=(snapshotId,opts)=>f.call('list',{snapshotId,...opts},f.admin);
  assert.equal((await list(before.snapshotId,{metric:'offlineRentCents'})).data.total,2);
  const included=(await list(after.snapshotId,{metric:'offlineRentCents'})).data;
  assert.equal(included.total,1);
  assert.equal(included.rows[0].serialNumber,'b');
  const all=(await list(after.snapshotId,{source:'hc'})).data.rows;
  assert.ok(!all[0].included && all[0].reason==='duplicate');
  assert.ok((await f.confirm(after.snapshotId,'reset')).success);
  const reset=await f.report();
  assert.equal(reset.total.overlapCount,1);
  assert.equal(reset.total.actualRentCents,before.total.actualRentCents);
  assert.ok((await f.confirm(reset.snapshotId,'independent')).success);
  const independent=await f.report();
  assert.equal(independent.total.overlapCount,0);
  assert.equal(independent.total.actualRentCents,before.total.actualRentCents);
  assert.equal(independent.overlaps[0].note,'核对凭证');
  assert.equal((await f.call('summary',{start:bizDate,end:bizDate})).data.overlaps[0].note,undefined);
  const audits=(await f.rows(logs)).filter(r=>r.action==='rentOverlapAudit');
  assert.deepEqual(audits.map(r=>r.decision),['duplicate','reset','independent']);
  assert.ok(audits.every(r=>r.actorId==='admin' && r.note==='核对凭证'));
  assert.deepEqual(await read(),original);
});

test('禁止跨公司、越权、快照过期、非候选订单、无依据和客户端指定金额',async()=>{
  const f=await fixture();
  const {snapshotId}=await f.report();
  for(const change of [{companyId:'x'},{orderId:'b'},{bizDate:'2026-12-14'},{note:' '},{amountCents:1},
    {note:'a'.repeat(201)},{decision:'reset'},{decision:'auto'}])
    assert.equal((await f.confirm(snapshotId,'duplicate',change)).success,false);
  for (const user of [f.user,{...f.admin,id:'other'},{...f.admin,reviewCompanies:[]},{...f.admin,detailCompanies:[]}])
    assert.equal((await f.confirm(snapshotId,'duplicate',{},user)).success,false);
  assert.equal((await manage({action:'reviewOverlap',companyId,bizDate,snapshotId,orderId:'a',decision:'duplicate',note:'ok'},
    f.admin,f.store.transact,()=>now+1800001)).success,false);
  assert.equal((await f.rows(logs)).filter(r=>r.action==='rentOverlapAudit').length,0);
  await f.retry(f.receipt);
  assert.equal((await f.confirm(snapshotId)).success,false);
});

test('确认后收到退款时旧决定自动失效，全退恢复线下收入，保留已发布退款',async()=>{
  const f=await fixture();
  const before=await f.report();
  await f.confirm(before.snapshotId);
  await publishRefund(f,'2026-12-16',10000,'10');
  const after=await f.report();
  assert.equal(after.overlaps[0].state,'refunded');
  assert.equal(after.total.overlapCount,0);
  assert.equal(after.total.offlineRentCents,before.total.offlineRentCents);
  const current=await f.call('summary',{start:bizDate,end:'2026-12-16'});
  assert.equal(current.data.total.actualRentCents,before.total.actualRentCents-10000);
});
