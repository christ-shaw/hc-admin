const assert=require('node:assert/strict');
const test=require('node:test');
const {setup,scope,groups,order,bizDate,companyId,now}=require('./zanchenCalculationFixture.cjs');
const {calc,days,dayId,tables,siteId}=require('../cloud_functions/manageZanchenTransactions/financeBinding');
const {allowedCompanies}=require('../cloud_functions/manageZanchenTransactions/management');
const {tables:raw,pageId}=require('../cloud_functions/zanchenDataIngest/raw');
const {manifest}=require('./initialize-zanchen-finance.cjs');
const {plan}=require('./initialize-zanchen-schema.cjs');

test('签名交付完成后独立核算，七项指标、收退款笔数和三源明细一致',async()=>{
  const f=setup(),receipt=await f.upload();
  const pending=await f.report();
  assert.equal(pending.calculations[0].status,'pending');
  assert.equal(pending.total.actualRentCents,null);
  assert.equal(await f.run(receipt),'published');
  const report=await f.report();
  const total=report.total;
  assert.deepEqual([total.rentReceivedCents,total.rentRefundCents,total.platformRentCents,total.offlineRentCents,
    total.paymentCostCents,total.bigOrderCostCents,total.actualRentCents],[12700,4000,8700,14510,70,240,22900]);
  assert.deepEqual([total.rentReceivedCount,total.rentRefundCount,total.overlapCount,total.overlapCents],[3,1,1,10000]);
  for (const [metric,n] of [['rentReceivedCents',3],['rentRefundCents',1],['bigOrderCostCents',4],
      ['platformRentCents',4],['offlineRentCents',2],['paymentCostCents',4]]) {
    const {data}=await f.call('list',{snapshotId:report.snapshotId,metric});
    assert.equal(data.total,n);
    const sign=['rentRefundCents','bigOrderCostCents','paymentCostCents'].includes(metric)?-1:1;
    assert.equal(data.rows.reduce((sum,r)=>sum+sign*(metric==='paymentCostCents'?r.serviceFeeCents:r.amountCents),0),total[metric]);
    assert.doesNotMatch(JSON.stringify(data),/paymentAccount|微信/);
  }
  assert.equal((await f.rows('zanchen_sync_devices')).length,0);
  assert.equal((await f.rows('zanchen_sync_jobs')).length,0);
});

test('并发领取只执行一次，重算无重复明细，规则升级或订单补录后旧快照仍可用',async()=>{
  const f=setup(),receipt=await f.upload();
  assert.deepEqual((await Promise.all([f.run(receipt),f.run(receipt)])).sort(),['published','skipped']);
  const before=await f.report();
  assert.equal((await f.retry(receipt)).data.queued,true);
  assert.equal((await f.retry(receipt)).data.queued,false);
  assert.equal(await f.run(receipt),'published');
  assert.equal((await f.rows(calc.versions)).length,1);
  assert.equal((await f.rows(tables.trade)).length,5);
  assert.equal((await f.rows(days))[0].sequence,1);
  await f.retry(receipt);
  assert.equal(await f.run(receipt,{ruleVersion:'fixture-future'}),'published');
  const changed=await f.report();
  assert.notEqual(changed.calculations[0].activeVersion,before.calculations[0].activeVersion);
  f.orders.push(order('e',100));
  await f.retry(receipt);
  assert.equal(await f.run(receipt,{ruleVersion:'fixture-future'}),'published');
  assert.equal((await f.report()).total.actualRentCents,before.total.actualRentCents+10000);
  const original=await f.call('list',{snapshotId:before.snapshotId,source:'hc'});
  assert.equal(original.data.total,4);
  const history=await f.call('calculationHistory',{bizDate});
  assert.equal(history.data.versions.length,3);
  assert.equal(history.data.versions.filter(v=>v.active).length,1);
});

test('未知说明、零金额、方向异常、线下混单和关键金额变化阻止覆盖原日报',async()=>{
  const f=setup(),receipt=await f.upload();
  await f.run(receipt);
  const active=await f.report();
  const rows=groups();
  rows.bill[0].description='未知技术服务费';
  rows.bill[1].amountCents=-50;
  rows['26'][0].amountCents=0;
  rows['34'][0].serviceFeeCents=80;
  rows['1'][0].description='未知交易';
  f.orders.push(order('z',120,{products:[{productName:'平台租金',amount:100},{productName:'手机',amount:20}]}));
  const second=await f.upload(rows);
  assert.equal(await f.run(second),'review');
  const after=await f.report();
  assert.equal(after.total.actualRentCents,active.total.actualRentCents);
  assert.deepEqual(after.total.reviewDates,[bizDate]);
  const {data}=await f.call('calculationHistory',{bizDate,calculationId:after.calculations[0].calculationId});
  assert.deepEqual(data.issues.map(r=>r.reason).sort(),
    ['unknownBill','billDirection','tradeDirection','feeDirection','unknownTrade','mixedProducts'].sort());
  assert.equal((await f.retry(receipt)).success,false);
  f.orders.pop();
  f.orders[0].amount=99;
  const third=await f.upload();
  assert.equal(third.rawVersion,receipt.rawVersion);
  assert.equal(await f.run(third),'review');
  const review=(await f.report()).calculations[0];
  assert.equal(review.reason,'SOURCE_CHANGED');
  assert.equal(review.differenceCount,1);
  assert.equal(review.activeVersion,active.calculations[0].activeVersion);
});

test('篡改批次、过宽授权、错误商户、连续读不稳定均不得发布，首日复核不当零元',async()=>{
  for (const problem of ['raw','scope','merchant','unstable']) {
    const f=setup(),receipt=await f.upload();
    if (problem==='raw') {
      const id=pageId(receipt.uploadId,'34',1);
      await f.store.transact(async tx=>tx.put(id,{...await tx.get(id,raw.batches),recordsJson:'[]'},raw.batches));
    }
    if (problem==='scope') f.options.scopes[0].mode='exclusive';
    if (problem==='merchant') f.orders[0].salesChannel='other';
    let n=0;
    if (problem==='unstable') f.options.open=()=>({count:async()=>1,page:async()=>[order('a',++n)]});
    assert.equal(await f.run(receipt),problem==='unstable'?'retry':'review',problem);
    const r=await f.report();
    assert.equal(r.total.actualRentCents,null);
    assert.deepEqual(r.total.missingDates,[bizDate]);
    if (problem!=='unstable') assert.deepEqual(r.total.reviewDates,[bizDate]);
    assert.equal((await f.rows(days)).length,0);
  }
});

test('真实零日与缺日区分，混合旧月份的拆分不虚报，按新月份仍可下钻',async()=>{
  const f=setup();
  f.orders.length=0;
  const zero=await f.upload({},'2026-12-14');
  assert.equal(await f.run(zero),'published');
  assert.equal((await f.report('2026-12-14','2026-12-14')).total.actualRentCents,0);
  const receipt=await f.upload();
  await f.run(receipt);
  const legacy={...(await f.rows(days))[0],bizDate:'2026-11-30'};
  delete legacy.summary.rentReceivedCents;
  delete legacy.summary.rentRefundCents;
  delete legacy.counts.received;
  await f.store.transact(tx=>tx.put(dayId(legacy),legacy,days));
  const r=await f.report(legacy.bizDate,bizDate);
  assert.equal(r.total.coveredDays,3);
  assert.equal(r.total.rentReceivedCents,null);
  assert.equal(r.rows[1].rentReceivedCents,12700);
  assert.equal((await f.call('list',{metric:'rentReceivedCents',period:'2026-12',snapshotId:r.snapshotId})).data.total,3);
});

test('身份隔离，汇总用户不能读差异、跨公司查询或请求重算',async()=>{
  const f=setup(),receipt=await f.upload();
  await f.run(receipt);
  const user={...f.user,detailCompanies:[],calculateCompanies:[]};
  const report=await f.call('summary',{start:bizDate,end:bizDate},user);
  assert.equal(report.data.snapshotId,undefined);
  assert.doesNotMatch(JSON.stringify(report),/orderNo|sourceId|sample|description/);
  assert.equal((await f.call('calculationHistory',{bizDate},user)).success,false);
  assert.equal((await f.call('recalculate',{bizDate,rawVersion:receipt.rawVersion},user)).success,false);
  assert.equal((await f.call('recalculate',{companyId:'other',bizDate,rawVersion:receipt.rawVersion})).success,false);
  assert.equal((await f.call('recalculate',{bizDate,rawVersion:receipt.rawVersion,summary:{}})).success,false);
  assert.equal((await f.call('createJob',{bizDate})).success,false);
  const role={_id:'r',pagePermissions:['/finance/zanchen-transactions'],actionPermissions:['zanchen:read','zanchen:calculate']};
  assert.deepEqual(allowedCompanies(role,[{companyId,roleIds:['r']}],'zanchen:calculate'),[companyId]);
});

test('旧来源在核算期间被更新、超过执行时限或提交失败时不能替换有效版本',async()=>{
  const f=setup(),old=await f.upload();
  const changed=groups();
  changed['34'][0].amountCents++;
  let next;
  const original=f.options.open;
  const open=()=>({...original(),confirmScope:async()=>{next=await f.upload(changed);}});
  assert.equal(await f.run(old,{open}),'superseded');
  assert.equal((await f.rows(days)).length,0);
  let t=now;
  const slow=()=>({...original(),confirmScope:async()=>{t+=190000;}});
  assert.equal(await f.run(next,{open:slow,clock:()=>t}),'retry');
  assert.equal((await f.rows(days)).length,0);
  const tx=f.store.transact;
  const fault=run=>tx(t=>run({...t,put:(id,value,table)=>{
    if (table===calc.meta) throw Error('failure');
    return t.put(id,value,table);
  }}));
  fault.scan=tx.scan;
  assert.equal(await f.run(next,{transact:fault,clock:()=>t+20000}),'retry');
  assert.equal((await f.rows(days)).length,0);
  assert.equal(await f.run(next,{clock:()=>t+1000000}),'published');
  assert.equal((await f.rows(days)).length,1);
});

test('核算集合预演只新增版本与序号集合，保留原始接收队列',()=>{
  const ops=plan({[calc.pending]:[]},manifest);
  assert.deepEqual(ops.filter(op=>op.action==='createCollection').map(op=>op.collection),[calc.versions,calc.meta]);
});

test('过期核算可恢复，跨日重复流水与迟到版本不能覆盖有效日',async()=>{
  const f=setup();
  f.orders.length=0;
  const r=await f.upload(), key=r.rawVersion.slice(0,32);
  await f.store.transact(async tx=>tx.put(key,{...await tx.get(key,calc.pending),
    status:'running',nextAt:now+10000,token:'interrupted'},calc.pending));
  assert.equal(await f.run(r),'skipped');
  assert.equal(await f.run(r,{clock:()=>now+11000}),'published');
  const nextDate='2026-12-16';
  const next=await f.upload(groups(nextDate),nextDate);
  assert.equal(await f.run(next),'review');
  const history=await f.call('calculationHistory',{bizDate:nextDate});
  assert.ok(history.data.differences.sample.some(d=>d.reason==='moved'));
  const older=await f.upload({},bizDate,now-999999);
  assert.equal(await f.run(older),'skipped');
  assert.equal((await f.rows(days)).length,1);
  assert.equal((await f.rows(days))[0].rawVersion,r.rawVersion);
});

test('同一原始版本再次成为最新来源时，按当前日报重新对比并展示缺失项',async()=>{
  const f=setup();
  const first=await f.upload();
  await f.run(first);
  const fresh=groups();
  fresh['34'].unshift({...fresh['34'][0],sourceId:'9'});
  const second=await f.upload(fresh);
  assert.equal(await f.run(second),'published');
  const again=await f.upload();
  assert.equal(first.rawVersion,again.rawVersion);
  assert.equal(await f.run(again),'review');
  const r=await f.report();
  const {activeVersion,calculationId}=r.calculations[0];
  const diff=(await f.call('calculationHistory',{bizDate,calculationId})).data;
  assert.equal(diff.baseVersion,activeVersion);
  assert.equal(diff.differences.sample[0].reason,'missing');
  assert.equal(diff.differences.sample[0].id,'9');
});

test('内部定时入口只处理授权公司的到期队列，不接受调用方传入的公司和版本',async()=>{
  const fs=require('node:fs');
  const code=fs.readFileSync(require.resolve('../cloud_functions/zanchenFinanceCalculate/index.js'),'utf8');
  const env={ZANCHEN_FINANCE_V2_COMPANIES:JSON.stringify([companyId])};
  const calls=[],filters=[];
  const db={command:{lte:n=>({lte:n})},collection(table){
    assert.equal(table,calc.pending);
    return {where(condition){
      filters.push(condition);
      return {orderBy(){return this;},field(){return this;},limit(){return this;},
        async get(){return {data:[{_id:condition.status}]};}};
    }};
  }};
  const modules={
    'wx-server-sdk':{init(){},database:()=>db},
    './worker':{processOne:async(config,key)=>calls.push([config.companies,key])},
    './binding':{calc,siteId,storage:()=>({})},'./storage':{storage:()=>({})},
  };
  const api={};
  new Function('require','exports','process',code)(name=>modules[name],api,{env});
  assert.equal((await api.main({TRIGGER_SRC:'timer'})).success,false);
  assert.equal(filters.length,0);
  env.TRIGGER_SRC='timer';
  await api.main({companyId:'other',rawVersion:'untrusted'});
  assert.deepEqual(calls,['running','retry','pending'].map(status=>[[companyId],status]));
  assert.ok(filters.every(row=>row.companyId===companyId && row.siteId===siteId && row.scopeVersion===1));
  assert.ok(filters[0].nextAt.lte && filters[1].nextAt.lte);
});

test('违约金收款和退回分别计入租金收退款及净支付服务费，补充押金不计',async()=>{
  const f=setup(), rows=groups();
  rows['26'][0]={...rows['26'][0],description:'违约金退款',amountCents:-300,serviceFeeCents:2};
  rows['34'][1]={...rows['34'][1],description:'补充押金退款',amountCents:-9000,serviceFeeCents:72};
  const receipt=await f.upload(rows);
  assert.equal(await f.run(receipt),'published');
  const {total,snapshotId}=await f.report();
  assert.deepEqual([total.rentReceivedCount,total.rentRefundCount,total.rentReceivedCents,total.rentRefundCents,
    total.platformRentCents,total.paymentCostCents,total.actualRentCents],[2,2,10700,4300,6400,52,20618]);
  for (const [metric,description] of [['rentReceivedCents','违约金支付'],['rentRefundCents','违约金退款']]) {
    const list=await f.call('list',{snapshotId,metric});
    assert.equal(list.data.rows.filter(r=>r.description===description).length,1);
    assert.ok(list.data.rows.every(r=>!r.description.includes('押金')));
  }
});

test('违约金支付、退款和服务费方向异常不能发布',async()=>{
  for(const [description,amountCents,serviceFeeCents] of [
    ['违约金支付',-500,0],['违约金退款',500,0],['违约金支付',500,1],['违约金退款',-500,-1],
  ]) {
    const f=setup(),rows=groups();
    Object.assign(rows['26'][1],{description,amountCents,serviceFeeCents});
    assert.equal(await f.run(await f.upload(rows)),'review');
    assert.equal((await f.report()).total.actualRentCents,null);
  }
});

test('同一原始版本从 v2.1 重算仅能放行违约金重新归类，原快照仍可读',async()=>{
  const {digest,detailDigest}=require('../cloud_functions/zanchenFinanceCalculate/binding');
  for (const change of ['none','amount','fee','rawVersion']) {
    const f=setup(),receipt=await f.upload();
    assert.equal(await f.run(receipt,{ruleVersion:'rent-v2.1'}),'published');
    const [day]=await f.rows(days);
    const trades=await f.rows(tables.trade);
    const penalty=trades.find(r=>r.description==='违约金支付');
    penalty.included=false;
    penalty.reason='nonRent';
    if(change==='amount') penalty.amountCents+=1;
    if(change==='fee') penalty.serviceFeeCents-=1;
    if(change==='rawVersion') day.rawVersion='f'.repeat(64);
    const {companyId,siteId,bizDate,version,contentHash,...fields}=penalty;
    penalty.contentHash=digest(fields);
    day.digests.trade=detailDigest(trades);
    Object.assign(day.counts,{received:2,rent:3});
    Object.assign(day.summary,{rentReceivedCount:2,rentReceivedCents:12000,platformRentCents:8000,
      paymentCostCents:64,actualRentCents:22206});
    await f.store.transact(async tx=>{
      await tx.put(digest([companyId,siteId,bizDate,version,penalty.sourceId]).slice(0,32),penalty,tables.trade);
      await tx.put(dayId(day),day,days);
    });
    const before=await f.report();
    await f.retry(receipt);
    assert.equal(await f.run(receipt),change==='none'?'published':'review');
    const after=await f.report();
    assert.equal(after.total.actualRentCents,change==='none'?22900:22206);
    assert.equal(after.calculations[0].differenceCount,1);
    const prior=await f.call('list',{metric:'rentReceivedCents',snapshotId:before.snapshotId});
    assert.equal(prior.data.total,2);
    if(change==='none'){
      await f.retry(receipt);
      assert.equal(await f.run(receipt),'published');
      assert.equal((await f.report()).total.actualRentCents,22900);
      assert.equal((await f.rows(days))[0].sequence,2);
    }
  }
});
