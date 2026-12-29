const assert=require('node:assert/strict');
const {fixture,now}=require('./zanchenIngestFixture.cjs');
const {hash,sources,manifestDigest}=require('../cloud_functions/zanchenDataIngest/protocol');
const {manage}=require('../cloud_functions/manageZanchenTransactions/management');
const {siteId}=require('../cloud_functions/manageZanchenTransactions/financeBinding');
const {processOne,merchants}=require('../cloud_functions/zanchenFinanceCalculate/worker');
const bizDate='2026-12-15', companyId='demo';
const scope={companyId,siteId,bizDate};
function groups(date=bizDate) {
  const common=(id,amountCents,description)=>({sourceId:String(id),time:date+' 12:00:00',
    amountCents,orderNo:'T1',description});
  const trade=(channelType,id,amount,fee,description='账单租金')=>({...common(id,amount,description),
    tradeNo:'B'+id,period:'1',serviceFeeCents:fee,feeRate:'0.008',settleStatus:'未结算',channelType});
  const bill=(id,amount,desc)=>({...common(id,amount,desc),accountType:'平台账户'});
  return {'34':[trade('34',6,10000,-80),trade('34',5,9000,-72,'补充押金支付')],
    '1':[trade('1',4,-4000,32,'账单租金退款')], '26':[trade('26',3,2000,-16),trade('26',2,700,-6,'违约金支付')],
    bill:[bill(4,-200,'支付宝大订单技术服务费扣费 - 租赁订单'),bill(3,50,'支付宝大订单技术服务费退费 - 租赁订单续租'),
      bill(2,-100,'平台：支付宝技术服务费扣除-租赁订单续租'),bill(1,10,'平台：支付宝技术服务费退回-租赁订单')]};
}
function order(id,amount,extra={}) {
  return {_id:id,serialNumber:id,salesChannel:'huizuji',productName:'平台租金',amount,
    paymentAccount:'微信',date:bizDate,...extra};
}

function setup() {
  const f=fixture();
  const options={...f.store,companies:[companyId],envId:'sandbox',clock:()=>now,
    scopes:[{companyId,siteId,envId:'sandbox',mode:'merchants',salesChannels:merchants}],
    open:()=>({confirmScope:async()=>{},count:async()=>orders.length,
      page:async(after,size)=>orders.filter(r=>r._id>after).slice(0,size)})};
  const orders=[order('a',100,{onlineOrderNumber:'T1'}),order('b','50.10',{productName:'续期租金',
    discounts:[{amount:5}],salesChannel:'zujile'}),order('c',600,{status:'已作废',salesChannel:'yuntu'}),
    order('d',300,{paymentAccount:'未收款',salesChannel:'zhuoshi'})];
  let count=0;
  const user={id:'finance',financeCompanies:[companyId],detailCompanies:[companyId],
    financeV2Companies:[companyId],calculateCompanies:[companyId]};
  const call=(action,params={},actor=user)=>manage({action,companyId,...params},actor,options.transact,options.clock);
  const report=async(start=bizDate,end=bizDate)=> (await call('summary',{start,end})).data;
  const run=(receipt,other={})=>processOne({...options,...other},receipt.rawVersion.slice(0,32));
  const retry=receipt=>call('recalculate',{bizDate:receipt.bizDate,rawVersion:receipt.rawVersion});
  async function send(body) {
    const result=await f.send(body);
    assert.equal(result.success,true,result.code);
    return result.data;
  }
  async function upload(rows=groups(),date=bizDate,at) {
    const batches=[];
    const checks=sources.map(source=>{
      const records=rows[source] || [], n=records.length, sum=records.reduce((total,r)=>total+r.amountCents,0);
      const digest=hash(JSON.stringify(records));
      if (n) batches.push({action:'uploadBatch',source:source==='bill'?'bill':'trade',
        scope:source==='bill'?'platform':source,page:1,digest,records});
      return {source,sourceCount:n,sourceNetCents:sum,pageCount:n?1:0,emptyConfirmed:!n,
        excludedCount:0,excludedNetCents:0,count:n,netCents:sum,pages:n?1:0,digest:n?hash(digest):''};
    });
    const proof={checks,manifestDigest:manifestDigest(date,checks)};
    const begin=await send({action:'beginUpload',protocolVersion:2,scopeVersion:1,
      deliveryId:'finance-test-delivery-'+(++count),bizDate:date,...proof,
      capturedAt:new Date(at || now-100000+count*1000).toISOString()});
    const {uploadId}=begin;
    for (const batch of batches) await send({...batch,uploadId});
    return send({action:'completeUpload',uploadId,...proof});
  }
  return {...f,options,orders,user,call,report,run,retry,upload};
}
module.exports={setup,scope,groups,order,bizDate,companyId,now};
