import test from 'node:test';
import assert from 'node:assert/strict';
import {syncDueWallet} from '../../extensions/paijitang-wallet/scheduled-sync.js';
import {dayAt,shiftDay} from '../../extensions/paijitang-wallet/calendar.js';

function setup() {
  const rows = new Map();
  const storage = {
    async get(k){return {[k]:structuredClone(rows.get(k))};},
    async set(fields){for(const [k,v] of Object.entries(fields))rows.set(k,structuredClone(v));},
    async remove(k){rows.delete(k);}
  };
  const captured=[], uploaded=[];
  function run(company, time, options={}) {
    const now=Date.parse(time+'+08:00'), t=dayAt(now);
    const batch={company,balance:{capturedAt:new Date(now).toISOString()},
      movement:{stable:true,days:[{day:shiftDay(t,-1)},{day:t}]}};
    return syncDueWallet({company,storage,now,
      collect:async()=>{captured.push(company);return batch;},
      upload:async b=>uploaded.push([b.company,b.balance.capturedAt]), ...options});
  }
  return {run,captured,uploaded};
}

test('北京时间 08:00 按绑定公司各同步一次，包含跨月两日',async()=>{
  const {run,captured,uploaded}=setup();
  await run('甲','2026-12-01T07:59:59');
  assert.equal(captured.length,0);
  for(const company of ['甲','乙','甲'])await run(company,'2026-12-01T08:00:00');
  assert.deepEqual(captured,['甲','乙']);
  assert.deepEqual(uploaded.map(b=>b[0]),['甲','乙']);
});
test('上传失败后跨日补传原批次，同时采集新一天',async()=>{
  const {run,captured,uploaded}=setup();
  const time='2026-11-30T08:00:00';
  await assert.rejects(run('甲',time,{upload:async()=>{throw Error('登录失效');}}),/登录失效/);
  await run('甲','2026-12-01T08:02:00');
  assert.deepEqual(captured,['甲','甲']);
  assert.deepEqual(uploaded.map(b=>b[1]),['2026-11-30T00:00:00.000Z','2026-12-01T00:02:00.000Z']);
  await run('甲','2026-12-01T09:00:00');
  assert.equal(uploaded.length,2);
});
test('拒绝错公司；账单未齐先上传并在当天重采',async()=>{
  const {run,uploaded}=setup(), t='2026-12-01T08:00:00';
  const batch={company:'乙',balance:{capturedAt:t+'+08:00'},movement:{stable:true,days:[{day:'2026-11-30'},{day:'2026-12-01',billError:'尚未发布'}]}};
  await assert.rejects(run('甲',t,{collect:async()=>batch}),/公司/);
  assert.equal(uploaded.length,0);
  batch.company='甲';
  await assert.rejects(run('甲',t,{collect:async()=>batch}),/已上传/);
  assert.equal(uploaded.length,1);
  await run('甲','2026-12-01T08:30:00');
  assert.equal(uploaded.length,2);
});
