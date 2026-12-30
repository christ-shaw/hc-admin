const test = require('node:test');
const assert = require('node:assert/strict');
const {manifest} = require('./initialize-zanchen-production.cjs');
const binding = require('../cloud_functions/zanchenFinanceCalculate/binding');

test('生产集合与旧插件、联调数据隔离并保留接收和核算索引', () => {
  assert.equal(Object.keys(manifest).length,14);
  for(const name of Object.keys(manifest)) {
    assert.ok(/^zanchen_(finance|collector|ingest|calc|raw)_/.test(name));
  }
  for(const name of [binding.days,...Object.values(binding.tables),...Object.values(binding.calc),
    'zanchen_finance_logs','zanchen_collector_runs']) assert.ok(manifest[name]);
  assert.deepEqual(manifest[binding.calc.pending].map(i=>i.Name).sort(),
    ['calc_due','finance_queue','finance_range','finance_recovery']);
});

test('报表生产入口只允许已切换的授权公司和财务操作', async () => {
  const {manage}=require('../cloud_functions/manageZanchenTransactions/management');
  const user={id:'reader',financeCompanies:['a','b'],financeV2Companies:['a'],calculateCompanies:[]};
  const api={main:event=>manage(event,user,()=>{throw Error('unexpected DB read')})};
  for(const action of ['createJob','createPairCode','enableDevice','createBackfill','getDevice','getJobResult']){
    assert.equal((await api.main({action,companyId:'a'})).success,false);
  }
  assert.equal((await api.main({action:'summary',companyId:'b'})).success,false);
  const scopes=await api.main({action:'scopes'});
  assert.deepEqual(scopes.data,{financeCompanies:['a'],calculateCompanies:[],siteId:binding.siteId});
});

test('赞晨按页面和功能授权，旧角色名单不参与判断，不能跨公司查询或操作', async () => {
  const fs=require('node:fs');
  const code=fs.readFileSync(require.resolve('../cloud_functions/manageZanchenTransactions/index.js'),'utf8');
  const role={_id:'auditor',pagePermissions:['/finance/zanchen-transactions'],actionPermissions:['zanchen:read']};
  const db={collection(name){
    if(name==='system_config')return {doc:()=>({get:async()=>({data:{initialized:true}})})};
    if(name==='user_roles')return {where:()=>({limit:()=>({get:async()=>({data:[{roleId:role._id}]})})})};
    if(name==='roles')return {doc:()=>({get:async()=>({data:role})})};
    throw Error('unexpected database access');
  }};
  const env={ZANCHEN_REPORT_SCOPES:JSON.stringify([{companyId:'a',roleIds:['other']},
    {companyId:'b',roleIds:['other']}])};
  const prev=process.env.ZANCHEN_FINANCE_V2_COMPANIES;
  try {
    process.env.ZANCHEN_FINANCE_V2_COMPANIES='["a"]';
    const api={}, identity={uid:'user',isAnonymous:false};
    const modules={'wx-server-sdk':{init(){},database:()=>db},
      '@cloudbase/node-sdk':{init:()=>({auth:()=>({getUserInfo:()=>identity})})},
      './financeBinding':binding,'./management':require('../cloud_functions/manageZanchenTransactions/management')};
    new Function('require','exports','process',code)(name=>modules[name],api,{env});
    const scopes=()=>api.main({action:'scopes'});
    assert.deepEqual((await scopes()).data.financeCompanies,['a']);
    for (const scope of [{companyId:'a'}, {companyId:'a',roleIds:[]}]) {
      env.ZANCHEN_REPORT_SCOPES=JSON.stringify([scope,{companyId:'b',roleIds:['auditor']}]);
      const {data}=await scopes();
      assert.deepEqual(data.financeCompanies,['a']);
      assert.deepEqual(data.calculateCompanies,[]);
    }
    role.actionPermissions.push('zanchen:detail','zanchen:calculate');
    assert.deepEqual((await scopes()).data.calculateCompanies,['a']);
    assert.equal((await scopes()).data.reviewCompanies,undefined);
    role.actionPermissions.push('mobileIncome:read');
    assert.equal((await scopes()).data.reviewCompanies,undefined);
    role.actionPermissions.push('zanchen:review');
    assert.deepEqual((await scopes()).data.reviewCompanies,['a']);
    for (const action of ['summary','list','recalculate','calculationHistory','reviewOverlap']) {
      assert.equal((await api.main({action,companyId:'b'})).success,false);
    }
    role.actionPermissions=role.actionPermissions.filter(p=>p!=='zanchen:detail');
    assert.equal((await scopes()).data.reviewCompanies,undefined);
    role.disabled=true;
    assert.equal((await scopes()).success,false);
    delete role.disabled;
    process.env.ZANCHEN_FINANCE_V2_COMPANIES='["a","b"]';
    assert.equal((await scopes()).success,false);
    process.env.ZANCHEN_FINANCE_V2_COMPANIES='["a"]';
    role.pagePermissions=['/settings'];
    role.actionPermissions.push('zanchen:devices','zanchen:sync');
    assert.equal((await scopes()).success,false);
    process.env.ZANCHEN_FINANCE_V2_COMPANIES='["a","b"]';
    role.actionPermissions=['*'];
    assert.deepEqual((await scopes()).data.financeCompanies,['a','b']);
    assert.deepEqual((await scopes()).data.reviewCompanies,['a','b']);
    identity.isAnonymous=true;
    assert.equal((await scopes()).success,false);
    identity.isAnonymous=false;
    delete env.ZANCHEN_REPORT_SCOPES;
    assert.equal((await scopes()).success,false);
  } finally {
    if(prev===undefined)delete process.env.ZANCHEN_FINANCE_V2_COMPANIES;
    else process.env.ZANCHEN_FINANCE_V2_COMPANIES=prev;
  }
});
