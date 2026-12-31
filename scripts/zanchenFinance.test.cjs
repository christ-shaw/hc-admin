const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { allowedCompanies } = require('../cloud_functions/manageZanchenTransactions/management');

test('租金收支角色仅可查询授权公司，明细另行授权，不开放设备管理与补采', () => {
  const company = [{companyId:'a'}];
  const role = { _id:'r', pagePermissions:['/finance/zanchen-transactions'], actionPermissions:['zanchen:read'] };
  const grants = (permission,override={})=>allowedCompanies({...role,...override},company,permission);
  assert.deepEqual(grants('zanchen:read'), ['a']);
  assert.deepEqual(grants('zanchen:read',{actionPermissions:['zanchen:detail']}), []);
  assert.deepEqual(allowedCompanies(role,[{companyId:'a'},{companyId:'b'}],'zanchen:read'), []);
  assert.deepEqual(grants('zanchen:read',{pagePermissions:['/settings']}), []);
  assert.deepEqual(grants('zanchen:read',{pagePermissions:['/invoices']}), []);
  assert.deepEqual(grants('zanchen:read',{pagePermissions:[]}), []);
  assert.deepEqual(grants('zanchen:detail'), []);
  assert.deepEqual(grants('zanchen:detail',{actionPermissions:['zanchen:detail']}), []);
  const actions = {actionPermissions:['zanchen:read','zanchen:detail','zanchen:sync','zanchen:devices']};
  assert.deepEqual(grants('zanchen:detail',actions), ['a']);
  assert.deepEqual(grants('zanchen:devices',actions), []);
  assert.deepEqual(grants('zanchen:sync',actions), []);
});

const code = ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/zanchen.ts'),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
}).outputText;
function load(callFunction) {
  const api={};
  new Function('exports','require',code)(api, name=>{
    assert.equal(name,'./cloudbase');
    return {callFunction};
  });
  return api;
}

function loadDates() {
  const api={};
  const dates=ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/financeDates.ts'),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
  }).outputText;
  new Function('exports',dates)(api);
  return api;
}

test('北京时间月初、跨年和闰月日期快捷选项', ()=>{
  const {beijingRange,validRange}=loadDates();
  const jan=Date.parse('2026-12-31T16:00:00Z');
  assert.equal(validRange(beijingRange('本月',jan)),false);
  assert.deepEqual(beijingRange('本月',jan+86400000),{start:'2027-01-01',end:'2027-01-01'});
  assert.deepEqual(beijingRange('近7天',jan),{start:'2026-12-25',end:'2026-12-31'});
  assert.deepEqual(beijingRange('近30天',jan),{start:'2026-12-02',end:'2026-12-31'});
  assert.deepEqual(beijingRange('近3个月',jan),{start:'2026-10-01',end:'2026-12-31'});
  assert.equal(validRange({start:'2024-01-01',end:'2024-12-31'}),true);
  assert.equal(validRange({start:'2024-01-01',end:'2025-01-01'}),false);
  assert.equal(validRange({start:'2025-02-29',end:'2025-03-01'}),false);
  assert.deepEqual(beijingRange('昨日',jan),{start:'2026-12-31',end:'2026-12-31'});
  assert.deepEqual(beijingRange('上月',jan),{start:'2026-12-01',end:'2026-12-31'});
  assert.deepEqual(beijingRange('上月',Date.parse('2024-03-01')),{start:'2024-02-01',end:'2024-02-29'});
});

const range={start:'2026-09-01',end:'2026-12-17',snapshotId:'snapshot'};
function setup(change=()=>{}) {
  const calls=[];
  const controller=new AbortController();
  const {readDetails}=load(async(name,args)=>{
    const {action,companyId,page,pageSize,metric,source,snapshotId}=args;
    assert.equal(name,'manageZanchenTransactions');
    assert.equal(action,'list');
    assert.equal(companyId,'a');
    assert.equal(snapshotId,'snapshot');
    assert.ok(!('channelType' in args));
    calls.push(args);
    const rows=Array.from({length:1050},(_,i)=>({
      bizDate:i<714?'2026-09-29':i<839?'2026-11-01':i<900?'2026-11-30':'2026-12-01',
      serialNumber:i, orderNo:'TEST-'+i, included:i%3!==0, description:i===901?'补充押金':'账单租金',
      flags:i===800?['overlap']:[],
    })).filter(r=>!metric || r.included);
    const data={...range,page,pageSize,source:source || 'trade',total:rows.length,rows:rows.slice((page-1)*pageSize,page*pageSize)};
    change(data,controller);
    return {success:true,data};
  });
  return {calls,read:(args,page=1)=>readDetails('a',range,{source:'trade',state:'all',keyword:'',...args},page,controller.signal,()=>{})};
}
test('翻页和金额定位共用快照，跨月只取所选期间，跳过此前整页',async()=>{
  const {read,calls}=setup();
  const plain=await read({},2);
  assert.equal(plain.local,false);
  assert.equal(plain.rows[0].serialNumber,20);
  calls.length=0;
  const nov=await read({period:'2026-11'});
  assert.equal(nov.total,186);
  assert.ok(nov.rows.every(r=>r.bizDate.startsWith('2026-11')));
  assert.ok(calls.length<10);
  const day=await read({period:'2026-11-01',state:'included',metric:'paymentCostCents'});
  assert.equal(day.total,83);
  assert.ok(day.rows.every(r=>r.included && r.bizDate==='2026-11-01'));
  assert.equal(calls.at(-1).metric,'paymentCostCents');
  assert.equal((await read({period:'2026-10'})).total,0);
  assert.equal((await read({period:'2026-12-16'})).total,0);
});
test('跨页查单、排除项、重合只筛明细，快照漂移和取消时终止',async()=>{
  const {read}=setup();
  assert.equal((await read({keyword:'test-1049'})).total,1);
  assert.equal((await read({keyword:'押金'})).total,1);
  assert.equal((await read({state:'excluded'})).total,350);
  assert.equal((await read({source:'hc',state:'overlap',period:'2026-11'})).total,1);
  await assert.rejects(setup(data=>{data.snapshotId='other';}).read({}),/版本不一致/);
  await assert.rejects(setup(data=>{data.rows.pop();}).read({}),/版本不一致/);
  const interrupted=setup((_,controller)=>controller.abort());
  await assert.rejects(interrupted.read({keyword:'TEST'}),{name:'AbortError'});
  assert.equal(interrupted.calls.length,1);
});

test('赞晨导出权限按公司独立授予，快照到期、复核变化或下载前撤权均中止',async()=>{
  const {setup,bizDate,companyId,now}=require('./zanchenCalculationFixture.cjs');
  const f=setup();
  assert.equal(await f.run(await f.upload()),'published');
  const role={pagePermissions:['/finance/zanchen-transactions'],actionPermissions:['zanchen:read','rrzu:export']};
  const companies=()=>allowedCompanies(role,[{companyId}],'zanchen:export');
  assert.deepEqual(companies(),[]);
  role.actionPermissions.push('zanchen:export');
  const user={...f.user,exportCompanies:companies(),reviewCompanies:[companyId]};
  const query={start:bizDate,end:bizDate,granularity:'day'};
  const reader={...user,detailCompanies:[]};
  const summary=(await f.call('summary',query,reader)).data;
  assert.equal(summary.snapshotId,undefined);
  const basic={...query,exportKey:summary.exportKey,withDetails:false};
  assert.ok(basic.exportKey);
  const {snapshotId,exportKey}=(await f.call('summary',query,user)).data;
  const full={...query,snapshotId,exportKey,withDetails:true};
  for(const action of ['exportStart','exportFinish']) {
    assert.equal((await f.call(action,basic,reader)).success,true);
    assert.equal((await f.call(action,full,user)).success,true);
    assert.equal((await f.call(action,full,reader)).success,false);
    assert.equal((await f.call(action,full,f.user)).success,false);
    assert.equal((await f.call(action,{...full,companyId:'other'},user)).success,false);
    assert.equal((await f.call(action,{...full,granularity:'month'},user)).success,false);
  }
  const page={snapshotId,exportKey,source:'trade',withDetails:true,page:1,pageSize:100};
  for(const source of ['trade','bill','hc']){
    const result=await f.call('exportPage',{...page,source},user);
    assert.ok(result.success && result.data.total>0);
    assert.equal(result.data.rows.length,result.data.total);
  }
  for(const u of [reader,f.user,{...user,id:'other'}]) assert.equal((await f.call('exportPage',page,u)).success,false);
  assert.equal((await f.call('exportPage',{...page,metric:'platformRentCents'},user)).success,false);
  f.options.clock=()=>now+1800001;
  assert.equal((await f.call('exportPage',page,user)).success,false);
  assert.equal((await f.call('exportFinish',full,user)).success,false);
  f.options.clock=()=>now;
  assert.ok((await f.call('reviewOverlap',{snapshotId,bizDate,orderId:'a',decision:'duplicate',note:'核对凭证'},user)).success);
  assert.equal((await f.call('exportFinish',full,user)).success,false);
  assert.equal((await f.call('exportFinish',basic,reader)).success,false);
});
