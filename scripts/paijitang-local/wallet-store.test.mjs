import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const source=await readFile(new URL('../../cloud_functions/managePaijitangWallet/index.js',import.meta.url),'utf8');

function harness() {
  const store={roles:[{_id:'role',pagePermissions:['/paijitang/balance','/paijitang/movement'],actionPermissions:['paijitang:sync']}],
    user_roles:[{userId:'staff',roleId:'role'}],system_config:[{_id:'permission_system',initialized:true}],paijitang_wallet:[]};
  function collection(name,rows=store[name]) {
    return {
      where(filter){return collection(name,rows.filter(r=>Object.entries(filter).every(([k,v])=>typeof v === 'function' ? v(r[k]) : r[k]===v)));},
      limit(n){return collection(name,rows.slice(0,n));},
      skip(n){return collection(name,rows.slice(n));},
      field(){return this;},
      orderBy(key,dir){return collection(name,[...rows].sort((a,b)=>(dir==='desc'?-1:1)*String(a[key]).localeCompare(b[key])));},
      async get(){return {data:rows};},
      doc(id){return {async get(){return {data:store[name].find(r=>r._id===id)};}, async set({data}){
        const target=store[name].find(r=>r._id===id);
        if(target) Object.assign(target,data); else store[name].push({...data,_id:id});
      }};}
    };
  }
  const exports={};
  const deps=id=>id==='wx-server-sdk'?{init(){},database:()=>({collection,command:{exists:wanted=>v=>(v!==undefined)===wanted,gte:lower=>Object.assign(v=>v>=lower,{and:upper=>v=>v>=lower && upper(v)}),lte:upper=>v=>v<=upper}})}:
    id==='./permissionAuth'?{getCurrentUser:async()=>({id:'staff'})}:require(id);
  Function('require','exports',source)(deps,exports);
  return {call:exports.main,role:store.roles[0]};
}
const amounts=Object.fromEntries(['总资金','总可用资金','总不可用资金','买家资金','买家可用','买家冻结','卖家资金','卖家可用','卖家冻结'].map(k=>[k,'10.00']));
const balance={capturedAt:'2026-01-10T01:00:00.000Z',amounts};
const days=['2026-01-09','2026-01-10'].map(day=>({day,totals:{其他调整:0},income:0,expense:0,sellerIncome:0,sellerExpense:0,recharge:0,rechargeFee:0,shipping:0}));
const packed=gzipSync(JSON.stringify({days,orders:[],unmatched:[],totalClose:1000})).toString('base64');
test('钱包查看与同步分别授权，采购查询需要明细权限',async()=>{
  const query={company:'甲',start:'2026-01-09',end:'2026-01-10',model:'手机'};
  for(const level of ['none','balance','movement']) {
    for(const sync of [false,true]) {
      const {call,role}=harness();
      role.pagePermissions=level==='none'?[]:['/paijitang/'+level];
      role.actionPermissions=sync?['paijitang:sync']:[];
      const view=level==='movement'?'movement':'balance';
      const allowed=level!=='none';
      assert.equal((await call({view,action:'companies'})).success,allowed);
      assert.equal((await call({...query,view:'movement',action:'purchases'})).success,level==='movement');
      assert.equal((await call({...query,view:'balance',action:'purchases'})).success,false);
      const result=await call({company:'甲',view,action:'sync',balance,packed});
      assert.equal(result.success,allowed && sync);
      if(level!=='movement') {
        assert.equal((await call({company:'甲',view:'movement',action:'sync',balance,packed})).success,false);
      }
    }
  }
});

test('公司和账期隔离，同一快照重试、旧快照晚到、授权读取',async()=>{
  const {call,role}=harness();
  const save=(company,view,extra={})=>call({company,view,action:'sync',balance,packed,...extra});
  assert.ok((await save('甲','movement')).success);
  assert.ok((await save('甲','movement')).success);
  assert.ok((await save('乙','balance')).success);
  await save('甲','balance',{balance:{...balance,capturedAt:'2026-01-09T01:00:00.000Z'}});
  const get=(company,view,day)=>call({view,action:'get',company,day});
  assert.equal((await get('甲','movement','2026-01-10')).snapshot.packed,packed);
  assert.equal((await get('乙','movement','2026-01-10')).snapshot,null);
  assert.equal((await get('甲','movement','2026-01-09')).snapshot,null);
  assert.equal((await get('甲','balance')).snapshot.balance.capturedAt,balance.capturedAt);
  assert.equal((await get('甲','balance')).snapshot.packed,undefined);
  assert.equal((await call({view:'balance',action:'companies'})).companies.length,2);
  role.actionPermissions=[];
  assert.equal((await save('甲','balance')).success,false);
  role.pagePermissions=['/paijitang/balance'];
  assert.equal((await get('甲','movement','2026-01-10')).success,false);
});

test('月历合并当天最新快照与次月首日推算，不填补缺失日期或混入其他公司',async()=>{
  const {call}=harness();
  const save=(company,date,value)=> call({view:'balance',action:'sync',company,
    balance:{amounts:{...amounts,总资金:value},capturedAt:date}});
  await save('甲','2026-01-31T01:00:00.000Z','10.00');
  await save('甲','2026-01-31T08:00:00.000Z','20.00');
  await save('乙','2026-01-15T01:00:00.000Z','22.00');
  const boundary={stable:true,orders:[],unmatched:[],days:days.map((d,i)=>({...d,day:i?'2026-02-01':'2026-01-31',
    totals:{其他调整:i?-850:1950},income:i?0:2800,expense:-1000,sellerIncome:200,sellerExpense:-50})),totalClose:0};
  assert.ok((await call({view:'movement',action:'sync',company:'甲',balance:{amounts,capturedAt:'2026-01-31T17:00:00.000Z'},
    packed:gzipSync(JSON.stringify(boundary)).toString('base64')})).success);
  const result=await call({view:'balance',action:'month',company:'甲',month:'2026-01'});
  assert.deepEqual(result.days,[{day:'2026-01-31',balance:{capturedAt:'2026-01-31T08:00:00.000Z',amounts:{...amounts,总资金:'20.00'}},reportDay:'2026-02-01',close:1850,direction:1}]);
  const movements=month=>call({view:'movement',action:'month',company:'甲',month});
  assert.equal((await movements('2026-01')).days[0].net,1950);
  assert.equal((await movements('2026-02')).days[0].net,-850);
});

test('新账单可独立入库：有收支、空账单、未出账和余额快照分别处理',async()=>{
  const {call}=harness();
  const day=(base,income,expense)=>({...base,income,expense,totals:income===null?null:{其他调整:income+expense},billError:income===null?'未出账':''});
  const save=(capturedAt,entries)=>call({view:'movement',action:'sync',company:'甲',capturedAt,
    packed:gzipSync(JSON.stringify({source:'transactionBill',days:entries,orders:[],unmatched:[]})).toString('base64')});
  await call({view:'balance',action:'sync',company:'甲',balance});
  const capturedAt='2026-01-10T02:00:00.000Z';
  assert.ok((await save(capturedAt,[day(days[0],120,-100),day(days[1],null,null)])).success);
  const month=async()=>(await call({view:'movement',action:'month',month:'2026-01',company:'甲'})).days;
  let entries=await month();
  assert.deepEqual(entries.map(e=>e.net),[20,undefined]);
  assert.equal(entries[0].close,undefined);
  assert.equal(entries[1].balance.capturedAt,balance.capturedAt);
  assert.ok((await save('2026-01-10T03:00:00.000Z',[day(days[0],120,-100),day(days[1],0,0)])).success);
  entries=await month();
  assert.deepEqual(entries.map(e=>e.net),[20,0]);
  const old=await call({view:'balance',action:'get',company:'甲'});
  assert.equal(old.snapshot.balance.capturedAt,balance.capturedAt);
  const historical={view:'movement',action:'sync',company:'甲',reportDay:'2026-01-10',
    capturedAt:'2026-01-11T03:00:00.000Z',packed:gzipSync(JSON.stringify({source:'transactionBill',
      days:[day(days[0],300,-80),day(days[1],0,0)],orders:[],unmatched:[]})).toString('base64')};
  assert.ok((await call(historical)).success);
  assert.equal((await month())[0].net,220);
  assert.equal((await call({...historical,balance:{amounts,capturedAt:historical.capturedAt}})).success,false);
});

test('区间文件跨月展示，重传与重叠账单不重复计入，文件明细隔离公司和账期',async()=>{
  const {call}=harness();
  const entries=['2026-01-31','2026-02-01','2026-02-02'].map((day,i)=>({
    day,income:100*i,expense:-30,totals:{其他调整:100*i-30},shipping:0,recharge:100*i,rechargeFee:0
  }));
  async function upload(rows,time) {
    const movement={source:'transactionBill',orders:[],unmatched:[],days:rows,
      statementFile:{start:rows[0].day,end:rows.at(-1).day,sha256:'a'.repeat(64)}};
    return call({view:'movement',action:'sync',company:'甲',capturedAt:time,reportDay:rows.at(-1).day,
      packed:gzipSync(JSON.stringify(movement)).toString('base64')});
  }
  const first='2026-02-04T02:00:00.000Z';
  assert.ok((await upload(entries,first)).success);
  assert.ok((await upload(entries,first)).success);
  const confirmed=company=>call({view:'movement',action:'confirmedFiles',company,hashes:['a'.repeat(64),'b'.repeat(64)]});
  assert.deepEqual((await confirmed('甲')).hashes,['a'.repeat(64)]);
  assert.deepEqual((await confirmed('乙')).hashes,[]);
  const month=async m=>(await call({action:'month',view:'movement',company:'甲',month:m})).days;
  assert.deepEqual((await month('2026-01')).map(e=>e.net),[-30]);
  const feb=await month('2026-02');
  assert.deepEqual(feb.map(e=>e.net),[70,170]);
  const get=(company,day)=>call({view:'movement',action:'get',company,day,reportId:feb[0].reportId});
  assert.ok((await get('甲',entries[1].day)).snapshot.packed);
  assert.equal((await get('乙',entries[1].day)).snapshot,null);
  assert.equal((await get('甲','2026-01-30')).snapshot,null);
  const updated={...entries[1],income:110,totals:{其他调整:80}};
  assert.ok((await upload([updated],'2026-02-05T02:00:00.000Z')).success);
  assert.deepEqual((await month('2026-02')).map(e=>e.net),[80,170]);
  assert.equal((await upload([entries[0],entries[2]],first)).success,false);
});

test('历史文件的实测余额按采集日保存，完整无流水日可跨月推算，缺失账期阻断推算',async()=>{
  const {call}=harness();
  const company='甲';
  const upload=async(entries,capturedAt,observation)=>{
    const rows=entries.map(([day,income,expense])=>({day,income,expense,totals:{调整:income+expense},shipping:0,recharge:0,rechargeFee:0}));
    const end=rows.at(-1).day;
    const report={source:'transactionBill',orders:[],unmatched:[],days:rows,observedBalance:observation,
      statementFile:{start:rows[0].day,end,sha256:require('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex')}};
    const result=await call({company,view:'movement',action:'sync',reportDay:end,capturedAt,packed:gzipSync(JSON.stringify(report)).toString('base64')});
    assert.ok(result.success,result.errMsg);
  };
  const observed={amounts,capturedAt:'2026-02-02T01:00:00.000Z'};
  await upload([['2026-01-30',0,0],['2026-01-31',0,-100]],observed.capturedAt,observed);
  const month=async m=>(await call({company,view:'balance',action:'month',month:m})).days;
  assert.deepEqual((await month('2026-01')).map(d=>d.close),[undefined,undefined]);
  const time='2026-02-05T02:00:00.000Z';
  await upload([['2026-02-01',300,0],['2026-02-02',0,0]],time);
  await upload([['2026-02-04',50,-10]],time);
  assert.deepEqual((await month('2026-01')).map(d=>d.close),[800,700]);
  const feb=await month('2026-02');
  assert.deepEqual(feb.map(d=>d.close),[1000,1000,undefined]);
  assert.deepEqual(feb[1].balance,observed);
  assert.ok(feb.every(d=>d.net===undefined));
  assert.deepEqual(feb.map(d=>d.direction),[1,0,1]);
  await upload([['2026-02-02',80,-80]],'2026-02-06T02:00:00.000Z');
  assert.ok((await month('2026-01')).every(d=>d.close===undefined));
});

test('采购按公司和入账日筛型号，次日补扣可查，重叠采集不重复，余额角色不可读',async()=>{
  const {call,role}=harness();
  const start='2026-01-31',end='2026-02-01';
  const rows=[start,end].map(day=>({...days[0],day}));
  const item={day:end,time:end+' 00:01:00',purchaseDate:start+' 23:58:00',type:'交易',
    name:'苹果 iPhone 15 Pro 256GB',product:'001',imei:'0123',price:-20000,service:-100,net:-20100};
  async function save(company,entries,items,capturedAt,fromFile){
    const last=entries.at(-1).day;
    const report={source:'transactionBill',days:entries,orders:[{id:'OD1',items}],unmatched:[],
      ...(fromFile && {statementFile:{start:entries[0].day,end:last,sha256:'a'.repeat(64)}})};
    const saved=await call({view:'movement',action:'sync',company,reportDay:last,capturedAt,packed:gzipSync(JSON.stringify(report)).toString('base64')});
    assert.ok(saved.success,saved.errMsg);
  }
  await save('甲',rows,[{...item,day:start},{...item,product:'obsolete'}],'2026-02-01T02:00:00.000Z',false);
  await save('乙',rows,[item],'2026-02-02T01:00:00.000Z',true);
  await save('甲',rows.slice(1),[item,{...item,type:'退款',net:20100},{...item,name:'iPhone 16'}],'2026-02-02T02:00:00.000Z',true);
  const query={view:'movement',action:'purchases',company:'甲',model:'ＩＰｈｏｎｅ15pro',start,end};
  const result=await call(query);
  assert.equal(result.total,3);
  assert.equal(result.coveredDays,2);
  assert.deepEqual(result.records.map(r=>r.product),['001','001','001']);
  assert.equal((await call({...query,start:end})).total,2);
  assert.equal((await call({...query,company:'乙'})).total,1);
  assert.equal((await call({...query,start:'2026-02-30'})).success,false);
  role.pagePermissions=['/paijitang/balance'];
  assert.equal((await call(query)).success,false);
  assert.equal((await call({...query,view:'balance'})).success,false);
});
