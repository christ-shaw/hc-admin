const test = require('node:test');
const assert = require('node:assert/strict');
const { siteId } = require('../cloud_functions/manageZanchenTransactions/financeBinding');
const { scopeFor, stableRead, reader } = require('../cloud_functions/zanchenFinanceCalculate/orderReader');
const { classify, cents, reconcile } = require('../cloud_functions/zanchenFinanceCalculate/rentOrders');

const date = '2026-12-16';
const cutoff = new Date(date + 'T09:28:00+08:00');
const job = { bizDate:date, cutoff, companyId:'company-1', siteId };
const base = { _id:'a', serialNumber:1, date, productName:'平台租金', amount:'100.01' };
const item = { productName:'续期租金', amount:'50.01' };
const split = (account,amount) => ({ account,amount });
const classifyOne = extra => classify({ ...base,...extra },job);
const rule = { companyId:job.companyId, siteId, mode:'exclusive', envId:'sandbox' };
const envId = rule.envId;
const source = rows => ({ count:async () => rows.length, page:async (after,size) =>
  rows.filter(row => row._id > after).slice(0,size) });

test('金额按分计算，顶层旧单和新版多货品只取一次，字符串拆分可核对', () => {
  assert.equal(cents('1,234.56'),123456);
  assert.equal(cents(0.29),29);
  for (const v of ['', '1e3', NaN, null, '1.234',Number.MAX_SAFE_INTEGER]) assert.equal(cents(v),null);
  const old = classifyOne({ products:[] });
  assert.equal(old.amountCents,10001);
  assert.equal(old.included,true);
  const discounted = classifyOne({ discounts:[{amount:0.01}], paymentSplits:[split('甲',100)] });
  assert.equal(discounted.amountCents,10000);
  assert.equal(discounted.included,true);
  assert.ok(old.flags.includes('unmarked'));
  const order = classifyOne({ amount:0, products:[item,item],
    paymentSplits:JSON.stringify([split('甲',40),split('乙',60.02)]) });
  assert.equal(order.amountCents,10002);
  assert.equal(order.paymentState,'paid');
  assert.equal(order.productName,'续期租金');
  assert.ok(order.included);
  assert.equal(classifyOne({products:[{ ...item, productName:'平台租金-其他' }]}).reason,'unrelated');
  assert.equal(classifyOne({products:[item,base]}).reason,'mixedProducts');
  assert.equal(classifyOne({products:[item,{productName:'押金',amount:20}]}).reason,'mixedProducts');
  for (const amount of [-1,'','1.234']) assert.equal(classifyOne({amount}).reason,'invalidAmount');
  for (const paymentSplits of ['{', [split('甲',100)], [split('甲',-1),split('乙',101.01)]])
    assert.equal(classifyOne({paymentSplits}).reason,'splitMismatch');
  assert.equal(classifyOne({products:[{ ...item,paymentSplits:[split('甲',10)] }]}).reason,'splitMismatch');
});

test('撤销、未收款、部分未收款、精度与北京时间截止点，历史日允许补录', () => {
  for (const cancellationState of ['cancelling','cancelled']) assert.equal(classifyOne({cancellationState}).reason,'cancelled');
  for (const status of ['已撤销','已作废','cancelled']) assert.equal(classifyOne({status}).reason,'cancelled');
  for (const extra of [{paymentAccount:'未收款'},{products:[{...item,paymentAccount:'未收款'}]},
    {products:[{...item,paymentSplits:[split('未收款',50.01)]}]}]) assert.equal(classifyOne(extra).reason,'unpaid');
  const partial = classifyOne({paymentSplits:[split('未收款',0.01),split('微信',100)]});
  assert.equal(partial.state,'review');
  assert.equal(partial.included,false);
  assert.equal(partial.reason,'partialUnpaid');
  assert.ok(classifyOne({ createTime:date }).flags.includes('dateOnly'));
  assert.ok(classifyOne({ createTime:date+' 09:28:00' }).included);
  assert.ok(classifyOne({ createTime:cutoff.toISOString() }).included);
  for (const createTime of [new Date(+cutoff+1),{$date:+cutoff+1},+cutoff+1,date+' 09:29:00'])
    assert.equal(classifyOne({createTime}).reason,'late');
  assert.equal(classifyOne({ createTime:'bad' }).state,'review');
  assert.ok(classify({...base,createTime:'2026-12-22 10:00:00'},
    {...job,cutoff:new Date('2026-12-17T00:00:00+08:00')}).included);
});

test('序号冲突不计入，匹配按正向租金、网店单号、同日、同金额，提示不重复扣减', () => {
  const trade = { sourceId:'1', orderNo:'m', time:date+' 07:00:00', description:'账单租金', amountCents:10001 };
  const orders = [base,{...base,_id:'b'}, {...base,_id:'c',serialNumber:3,onlineOrderNumber:'n，m / m'},
    {...base,_id:'d',serialNumber:4,onlineOrderNumber:'n',paymentAccount:'未收款'}];
  const trades = [trade, {...trade,sourceId:'2'}, {...trade,sourceId:'3',description:'补充押金支付'},
    {...trade,sourceId:'4',amountCents:-10001}, {...trade,sourceId:'5',time:'2026-12-15 07:00:00'},
    {...trade,sourceId:'6',orderNo:'x'}];
  const {rows,totals} = reconcile(job,orders,trades);
  assert.deepEqual(rows[2].matchIds,['1','2']);
  assert.equal(totals.reviewCount,2);
  assert.equal(totals.excludedCount,1);
  assert.equal(totals.reasons.serialConflict,2);
  assert.equal(totals.offlineRentCents,10001);
  assert.equal(totals.overlapCount,1);
  assert.equal(totals.overlapCents,10001);
});

test('公司范围必须明确，拒绝错误环境、同库多份独占映射和重复租户值', () => {
  const field = { ...rule,mode:'field',field:'tenantId',value:'t1' };
  assert.deepEqual(scopeFor(job,envId,[field]),{tenantId:'t1'});
  assert.deepEqual(scopeFor(job,envId,[rule]),{});
  for (const rules of [[],[{...rule,envId:'else'}],[{...rule,siteId:'wrong'}],[field,rule],
    [rule,{...rule,companyId:'other'}],[field,{...field,companyId:'b'}],[{...field,field:'orderSource'}]])
    assert.equal(scopeFor(job,envId,rules),null);
});

test('CloudBase 查询只读，日期和公司共同限制货品两种结构，不按业务来源筛选', async () => {
  const calls = [];
  const command = Object.fromEntries(['and','or','in','gt'].map(k => [k,value => ({[k]:value})]));
  const q = {
    where(v) { calls.push(v); return q; },
    count: async () => ({total:1}),
    field(v) { if (Object.keys(v).length > 1) assert.ok(v['products.productName'] && v['products.amount'] && !v.consignee); return q; },
    orderBy(k,d) { assert.deepEqual([k,d],['_id','asc']); return q; },
    limit(n) { assert.equal(n,1); return q; },
    get: async () => ({data:[{...base,companyId:job.companyId}]}),
  };
  const db = { command, collection(name) { assert.equal(name,'orders'); return q; } };
  const filter = {companyId:job.companyId};
  const input = reader(db,job,filter);
  assert.equal((await stableRead(input,job,filter)).rows.length,1);
  assert.deepEqual(calls[0],filter);
  assert.deepEqual(calls[1],{and:[{date,...filter},{or:[
    { productName:{in:['平台租金','续期租金']} },{'products.productName':{in:['平台租金','续期租金']}},
  ]}]});
  await input.page('a',1);
  assert.deepEqual(calls.at(-1).and[1],{_id:{gt:'a'}});
  q.get = async () => ({data:[]});
  await assert.rejects(stableRead(input,job,filter), /WRONG_SCOPE/);
});

test('稳定分页覆盖 101 笔，跨页同笔、未读全、范围错误、同笔数金额变化均可识别', async () => {
  const rows = Array.from({length:101},(_,i) => ({...base,_id:String(100+i),serialNumber:i}));
  const complete = await stableRead(source(rows),job,{});
  assert.equal(complete.pageCount,2);
  assert.equal(complete.passes,2);
  const duplicate = rows.map(r=>({...r}));
  duplicate[100]._id = duplicate[99]._id;
  await assert.rejects(stableRead(source(duplicate),job,{}),/UNSTABLE/);
  await assert.rejects(stableRead({...source(rows),count:async()=>102},job,{}),/UNSTABLE/);
  await assert.rejects(stableRead(source(rows),job,{companyId:'other'}),/WRONG_SCOPE/);
  let calls = 0;
  const changed = {count:async()=>1, page:async()=>[{...base,amount:Math.min(++calls,2)}]};
  assert.equal((await stableRead(changed,job,{})).passes,3);
  await assert.rejects(stableRead({...changed,page:async()=>[{...base,amount:++calls}]},job,{}),/UNSTABLE/);
});

test('按 HC 销售渠道的商户代码限定线上站点的线下租金，禁止重叠、空值、失效字典和串商户',async()=>{
  const merchants={...rule,mode:'merchants',salesChannels:['huizuji','zujile','yuntu','zhuoshi']};
  const filter=scopeFor(job,envId,[merchants]);
  assert.deepEqual(filter,{salesChannel:['huizuji','yuntu','zhuoshi','zujile']});
  for (const salesChannels of [[],[''],['huizuji','huizuji'],['*'],['汇租机']])
    assert.equal(scopeFor(job,envId,[{...merchants,salesChannels}]),null);
  assert.equal(scopeFor(job,envId,[merchants,{...merchants,companyId:'other'}]),null);
  await assert.rejects(stableRead(source([{...base,salesChannel:'qiyezu'}]),job,filter),/WRONG_SCOPE/);
  const command=Object.fromEntries(['and','or','in'].map(k=>[k,value=>({[k]:value})]));
  let labels=merchants.salesChannels.map(value=>({value}));
  const db={command,collection:table=>({
    where(query){
      if(table==='dict_items') {
        assert.deepEqual(query,{groupCode:'sales_channel',enabled:true,value:{in:filter.salesChannel}});
        return {field:()=>({limit:()=>({get:async()=>({data:labels})})})};
      }
      assert.equal(table,'orders');
      assert.deepEqual(query.and[0],{date,salesChannel:{in:filter.salesChannel}});
      return {count:async()=>({total:1}),field:projection=>{
        assert.equal(projection.salesChannel,true);
        return {orderBy:()=>({limit:()=>({get:async()=>({data:[{...base,salesChannel:'huizuji'}]})})})};
      }};
    },
  })};
  const input=reader(db,job,filter);
  const {rows}=await stableRead(input,job,filter);
  assert.equal(classify(rows[0],job).salesChannel,'huizuji');
  labels.pop();
  await assert.rejects(stableRead(input,job,filter),/WRONG_SCOPE/);
});
