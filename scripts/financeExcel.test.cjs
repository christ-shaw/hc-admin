const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const XLSX=require('xlsx');
const path=require('node:path');

// Exercise the real fetch loop and workbook encoder, isolating only the transport and file destination.
const code=buildSync({
  entryPoints:[path.resolve(__dirname,'../src/lib/financeExport.ts')],
  platform:'node',bundle:true,write:false,format:'cjs',external:['./cloudbase','xlsx'],
}).outputFiles[0].text;
function setup(handler) {
  const calls=[], files=[], controller=new AbortController();
  const mod={exports:{}};
  new Function('module','exports','require',code)(mod,mod.exports,id=>{
    if (id==='./cloudbase') return {callFunction:async(name,input)=>{
      calls.push(input);
      const data=await handler(input,controller);
      return {success:true,data:data ?? {exportKey:input.exportKey}};
    }};
    assert.equal(id,'xlsx');
    return {...XLSX,writeFile(book,filename){
      const bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx'});
      files.push({filename,...XLSX.read(bytes,{type:'buffer',cellNF:true})});
    }};
  });
  return {calls,files,run:(data,details=true)=>mod.exports.exportFinance(data,details,controller.signal,()=>{})};
}
const id='00001234567890123456789';
const days=Array.from({length:31},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
const start=days[0],end=days.at(-1);
function rrzu() {
  const dates=days.map(day=>({day,version:'v'+day,status:'published'}));
  const total={period:'合计',covered:31,net:-51,ledgerCount:51,billCount:31};
  return {platform:'rrzu',scope:{label:'测试/商户',id:'scope'},query:{start,end,grain:'month'},
    report:{total,dates,rows:[{...total,period:'2026-12'}],exportKey:'key'}};
}
function batch({action,source,day,version,page}) {
  if(action!=='exportPage')return;
  const total=source==='ledger' && day===start?21:1;
  const rows=Array.from({length:Math.min(20,total-(page-1)*20)},(_,i)=>({
    id:source==='bill'?'same-bill':day+'-'+page+'-'+i,order:id,period:'1',amount:-1,description:'=1+1',
    createdAt:day+' 12:00:00',problem:[],account:'租金账户',paid:0,billed:200,settlement:null,refunded:0,
  }));
  return {source,day,version,page,rows,total,pageSize:20};
}
test('整月全部明细保留跨日账单快照、末页、前导零、负数与文本，排除汇总行筛选',async()=>{
  const {files,calls,run}=setup(batch);
  await run(rrzu());
  assert.equal(calls.filter(c=>c.action==='exportPage').length,63);
  assert.equal(calls.at(-1).action,'exportFinish');
  assert.equal(files.length,1);
  assert.equal(files[0].filename,'人人租收支_20261201-20261231_含明细.xlsx');
  const {收支汇总:s,收支流水:l,分期账单:b}=files[0].Sheets;
  assert.ok(calls.every(c=>c.scope==='scope'));
  assert.equal(s.A1.v,'人人租收支');
  assert.equal(s.B1,undefined);
  assert.equal(s.C2.v,'按月');
  assert.equal(s['!autofilter'].ref,'A5:K6');
  assert.equal(s.K7.v,-0.51);
  assert.equal(l.D2.v,id);
  assert.equal(l.D2.t,'s');
  assert.equal(l.G2.v,'=1+1');
  assert.equal(l.G2.f,undefined);
  assert.equal(l.H2.v,-0.01);
  assert.equal(l.H2.z,'#,##0.00');
  assert.equal(l.A52.v,end);
  assert.equal(b.A33.v,end);
  assert.equal(b.B33.v,b.B3.v);
  assert.equal(b.F3.v,0);
  assert.equal(b.G3,undefined);
});
test('仅汇总不请求明细，按日区分真实零值和缺失，保留待核提示',async()=>{
  const {files,calls,run}=setup(batch), data=rrzu();
  data.query={start,end:days[1],grain:'day'};
  data.report.dates=[{day:start,version:'v1',status:'review'},{day:days[1],status:'missing'}];
  data.report.total={period:'合计',covered:1,net:0};
  data.report.rows=[{period:start,covered:1,net:0},{period:days[1],covered:0,net:0}];
  await run(data,false);
  assert.deepEqual(calls.map(c=>c.action),['exportStart','exportFinish']);
  assert.deepEqual(files[0].SheetNames,['收支汇总']);
  const sheet=files[0].Sheets['收支汇总'];
  assert.equal(sheet.B5.v,days[1]);
  assert.match(sheet.B6.v,/沿用已发布版/);
  assert.equal(sheet.K8.v,0);
  assert.equal(sheet.K9,undefined);
});
test('分页缺失、重复、换版、网络错误、取消或最终校验失败时不落盘',async()=>{
  for (const mode of ['short','repeat','page','total','version','offline','abort','finish']) {
    const {files,run}=setup((input,controller)=>{
      if(mode==='finish' && input.action==='exportFinish') return {exportKey:'changed'};
      const data=batch(input);
      if(input.page===2) {
        if(mode==='short')data.rows.pop();
        if(mode==='repeat')data.rows[0].id=start+'-1-0';
        if(mode==='page')data.page=1;
        if(mode==='total')data.total++;
        if(mode==='version')data.version='new';
        if(mode==='offline')throw Error('offline');
        if(mode==='abort')controller.abort();
      }
      return data;
    });
    await assert.rejects(run(rrzu()),/分页|版本|连接|abort/i,mode);
    assert.equal(files.length,0,mode);
  }
});
test('赞晨区间合计只列一行，101 条记录、历史未拆分、截止时间和空来源',async()=>{
  const total={period:'合计',coveredDays:31,missingDates:[],partialDates:[{date:end,coveredUntil:end+'T02:00:00Z'}],
    reviewDates:[],rentReceivedCents:null,rentRefundCents:null,actualRentCents:0};
  const data={platform:'zanchen',companyId:'demo',report:{total,start,end,rows:[total],granularity:'range',
    snapshotId:'s',exportKey:'key'}};
  const {run,files,calls}=setup(({action,page,source,snapshotId,pageSize})=>{
    if(action!=='exportPage')return;
    const count=source==='trade'?101:0;
    const rows=Array.from({length:Math.min(pageSize,count-(page-1)*pageSize)},(_,i)=>({
      bizDate:start,sourceId:page+'-'+i,orderNo:id,tradeNo:id,amountCents:-5,included:false,reason:'nonRent',
    }));
    return {start,end,rows,page,pageSize,source,snapshotId,total:count};
  });
  await run(data);
  const {租金汇总:s,交易流水:l,技术服务费:b}=files[0].Sheets;
  assert.ok(calls.every(c=>c.companyId===data.companyId));
  assert.equal(files[0].filename,'赞晨租金收支_20261201-20261231_含明细.xlsx');
  assert.equal(s.A1.v,'赞晨租金收支');
  assert.equal(s.B1,undefined);
  assert.equal(s.C2.v,'区间合计');
  assert.match(s.B5.v,/部分覆盖/);
  assert.equal(s.B7.v,'未拆分');
  assert.equal(s.H7.v,0);
  assert.equal(s.A8,undefined);
  assert.equal(l.B102.v,id);
  assert.equal(l.H102.v,'未计入 · 非租金');
  assert.match(b.A2.v,/0 条/);
});
