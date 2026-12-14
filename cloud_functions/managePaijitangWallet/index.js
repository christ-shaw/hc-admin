const cloud = require('wx-server-sdk');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { getCurrentUser } = require('./permissionAuth');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const db = cloud.database();
const collectionName = 'paijitang_wallet';
const wallets = db.collection(collectionName);
const hash = value => createHash('sha256').update(value).digest('hex').slice(0,32);
const dayAt = time => new Date(time + 8 * 3600000).toISOString().slice(0,10);
const paths = {balance:'/paijitang/balance',movement:'/paijitang/movement'};
const balanceKeys = ['总资金','总可用资金','总不可用资金','买家资金','买家可用','买家冻结','卖家资金','卖家可用','卖家冻结'];

async function authorize(view, writing) {
  if (!Object.hasOwn(paths,view)) throw Error('未知钱包页面');
  const user = await getCurrentUser();
  if (!user) throw Error('请先登录');
  const config = (await db.collection('system_config').doc('permission_system').get()).data;
  if (!config?.initialized) throw Error('权限系统未初始化');
  const assignment = (await db.collection('user_roles').where({userId:user.id}).limit(1).get()).data[0];
  if (!assignment) throw Error('当前账号没有钱包权限');
  const role = (await db.collection('roles').doc(assignment.roleId).get()).data;
  const actions = role?.actionPermissions || [];
  const admin = actions.includes('*');
  if ((!admin && !role?.pagePermissions?.includes(paths[view])) ||
      (writing && !admin && !actions.includes('paijitang:sync'))) throw Error('当前角色无权执行此操作');
}

async function ensureCollection() {
  try { await wallets.limit(1).field({_id:true}).get(); }
  catch (error) {
    if (error.errCode !== -502005 && !/collection.*(not exist|not found)|DATABASE_COLLECTION_NOT_EXIST/i.test(error.message)) throw error;
    try { await db.createCollection(collectionName); }
    catch (createError) { if (!/already exist/i.test(createError.message)) throw createError; }
  }
}

function checkedCompany(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160) throw Error('公司名称无效');
  return value.trim();
}
function statementNet(day) {
  if (!day.totals) return null;
  const values=Object.values(day.totals);
  if (!values.length || !values.every(Number.isSafeInteger)) throw Error('交易账单小计无效');
  const net=values.reduce((sum,value)=>sum+value,0);
  if (!Number.isSafeInteger(net)) throw Error('交易账单金额超出范围');
  return net;
}
function statementClose(report, amounts, todayNet) {
  return report.stable && amounts && todayNet!==null ? Math.round(Number(amounts.总资金)*100)-todayNet : null;
}
async function save(input, view) {
  const company = checkedCompany(input.company);
  const capturedAt = input.balance?.capturedAt || input.capturedAt;
  const time = Date.parse(capturedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== capturedAt || time > Date.now()+60000) throw Error('余额采集时间无效');
  const amounts = input.balance ? {} : null;
  if (!amounts && view==='balance') throw Error('缺少采集余额');
  if (amounts) for (const key of balanceKeys) {
    const value = input.balance?.amounts?.[key];
    if (typeof value !== 'string' || !/^\d{1,13}\.\d{2}$/.test(value)) throw Error('余额字段不完整');
    amounts[key] = value;
  }
  const captureDay=dayAt(time);
  const day=input.reportDay ?? captureDay;
  if (typeof day!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10)!==day || day>captureDay ||
      (day!==captureDay && (view!=='movement' || amounts))) throw Error('补采账期无效');
  const header = {kind:'snapshot',company,day,capturedAt,...(amounts && {amounts}),withMovement:view==='movement'};
  if (view === 'movement') {
    const packed = input.packed;
    if (typeof packed !== 'string' || !packed.length) throw Error('缺少账期明细');
    const report = JSON.parse(gunzipSync(Buffer.from(packed,'base64'),{maxOutputLength:48*1024*1024}).toString('utf8'));
    if (!Array.isArray(report.days) || !report.days.length || !Array.isArray(report.orders) || !Array.isArray(report.unmatched) ||
        !report.days.every(d=>[d.shipping,d.recharge,d.rechargeFee].every(Number.isSafeInteger))) throw Error('账期或金额不符');
    const file=report.statementFile;
    if (file) {
      const start=report.days[0].day;
      if (amounts || report.source!=='transactionBill' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
          file.start!==start || file.end!==day || report.days.at(-1).day!==day ||
          !report.days.every((d,i)=>d.day===dayAt(Date.parse(start)+i*86400000) && d.totals && !d.billError))
        throw Error('文件账期或明细不完整');
      header.kind='statementRange';
      header.startDay=start;
      header.fileHash=file.sha256;
    } else if ((day!==captureDay && report.source!=='transactionBill') || report.days.length!==2 ||
        report.days[0].day!==dayAt(Date.parse(day)-86400000) || report.days[1].day!==day) throw Error('账期或金额不符');
    header.netByDay = report.days.map(statementNet);
    if (report.source==='transactionBill' && !report.days.every((d,i)=> header.netByDay[i]===null
      ? d.income===null && d.expense===null && Boolean(d.billError)
      : Number.isSafeInteger(d.income) && d.income>=0 && Number.isSafeInteger(d.expense) && d.expense<=0 && d.income+d.expense===header.netByDay[i])) {
      throw Error('交易账单收支与分类小计不一致');
    }
    header.noFlowByDay = report.days.map(d=>d.income===0 && d.expense===0 && !!d.totals);
    if (file && report.observedBalance) {
      // The funds page reports the observation date, independently of the file dates.
      await save({company,balance:report.observedBalance},'balance');
    }
    header.netSource = 'transactionBill';
    header.previousClose = statementClose(report,amounts,header.netByDay[1]);
    // Publish the snapshot only after every immutable detail chunk exists.
    const parts = packed.match(/.{1,196608}/g);
    header.parts = [];
    for (const [index,part] of parts.entries()) {
      const partId = hash(JSON.stringify(['detail',company,capturedAt,index,hash(part)]));
      await wallets.doc(partId).set({data:{kind:'detail',company,part}});
      header.parts.push(partId);
    }
  }
  const id = header.kind==='statementRange' ? hash(JSON.stringify(['statementRange',company,header.fileHash,capturedAt])) :
    hash(JSON.stringify(day===captureDay ? [view,company,capturedAt] : [view,company,capturedAt,day]));
  await wallets.doc(id).set({data:header});
  await wallets.doc(hash(JSON.stringify(['company',company]))).set({data:{kind:'company',company}});
  return {company};
}

async function listCompanies() {
  const names = [];
  for (let skip=0;;skip+=100) {
    const {data} = await wallets.where({kind:'company'}).orderBy('company','asc').skip(skip).limit(100).get();
    names.push(...data.map(r=>r.company));
    if (data.length < 100) return names;
  }
}

async function readPacked(row) {
  const documents = await Promise.all(row.parts.map(id => wallets.doc(id).get()));
  if (documents.some(r => r.data?.company !== row.company || r.data?.kind !== 'detail')) throw Error('账期明细不完整');
  return documents.map(r => r.data.part).join('');
}

async function unpack(row) {
  const bytes = Buffer.from(await readPacked(row), 'base64');
  return JSON.parse(gunzipSync(bytes, {maxOutputLength:48*1024*1024}).toString('utf8'));
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}

function modelKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

async function searchPurchases({company:inputCompany, start, end, model, page=1}) {
  const company = checkedCompany(inputCompany);
  if (!validDate(start) || !validDate(end) || start > end || end > dayAt(Date.now())) throw Error('请选择有效的入账日期区间');
  if (typeof model !== 'string' || !model.trim() || model.length > 160) throw Error('请输入手机型号');
  if (!Number.isSafeInteger(page) || page < 1) throw Error('页码无效');
  const keyword = modelKey(model);
  const shift = (day,n) => dayAt(Date.parse(day) + n*86400000);
  const selected = new Map();
  // Each settlement day belongs to just one complete report, even after re-imports.
  const filters = [
    {kind:'snapshot', withMovement:true, company, day:db.command.gte(start).and(db.command.lte(shift(end,1)))},
    {kind:'statementRange', company, startDay:db.command.lte(end), day:db.command.gte(start)},
  ];
  for (const filter of filters) {
    for (let skip=0;;skip+=100) {
      const {data} = await wallets.where(filter).orderBy('_id','asc').skip(skip).limit(100).get();
      for (const row of data) {
        const first = row.startDay || shift(row.day,-1);
        const nets = row.netByDay || (await unpack(row)).days.map(statementNet);
        for (let index=0; index<nets.length; index++) {
          const day = shift(first,index);
          if (!Number.isSafeInteger(nets[index]) || day < start || day > end) continue;
          const prior = selected.get(day);
          if (!prior || row.capturedAt >= prior.capturedAt) selected.set(day,row);
        }
      }
      if (data.length < 100) break;
    }
  }
  const records = [];
  for (const row of new Set(selected.values())) {
    const report = await unpack(row);
    for (const order of report.orders) {
      for (const item of order.items) {
        if (selected.get(item.day) !== row || !modelKey(String(item.name || '')).includes(keyword)) continue;
        records.push({orderId:order.id, day:item.day, time:item.time, purchaseDate:item.purchaseDate,
          name:item.name, product:item.product, imei:item.imei, type:item.type,
          price:item.price, service:item.service, net:item.net});
      }
    }
  }
  records.sort((a,b)=>b.day.localeCompare(a.day) || String(b.time || '').localeCompare(String(a.time || '')) ||
    String(a.orderId).localeCompare(String(b.orderId)) || String(a.product).localeCompare(String(b.product)));
  const pageSize = 50;
  const currentPage = Math.min(page, Math.max(1,Math.ceil(records.length/pageSize)));
  return {records:records.slice((currentPage-1)*pageSize,currentPage*pageSize), total:records.length,
    page:currentPage,pageSize,coveredDays:selected.size,rangeDays:1+(Date.parse(end)-Date.parse(start))/86400000};
}

async function monthDays(company, month, showMovement) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('请选择有效月份');
  const start = month + '-01';
  const endDate = new Date(start + 'T00:00:00Z');
  endDate.setUTCMonth(endDate.getUTCMonth() + 1);
  const end = endDate.toISOString().slice(0,10);
  const shift=(day,n)=>dayAt(Date.parse(day)+86400000*n);
  // Include entire connected workbook ranges, so splitting a statement at a month
  // boundary cannot change the calculated balance of either month.
  let first=start, last=shift(end,-1);
  const files=new Map();
  for (;;) {
    const lower=first, upper=last;
    const overlap={kind:'statementRange',company,startDay:db.command.lte(shift(upper,1)),day:db.command.gte(shift(lower,-1))};
    for (let skip=0;;skip+=100) {
      const {data}=await wallets.where(overlap).orderBy('_id','asc').skip(skip).limit(100).get();
      for (const row of data) {
        files.set(row._id,row);
        if (row.startDay<first) first=row.startDay;
        if (row.day>last) last=row.day;
      }
      if (data.length<100) break;
    }
    if (first===lower && last===upper) break;
  }
  const range = db.command.gte(first).and(db.command.lte(shift(last,1)));
  const completeNets=new Map(), verifiedCloses=new Map();
  const days = new Map(), reports = new Map();
  const entry = day => {
    if (!days.has(day)) days.set(day, {day});
    return days.get(day);
  };
  // The first report of the following calendar day can supply the prior day's closing balance.
  for (let skip = 0;; skip += 100) {
    const rows = (await wallets.where({kind:'snapshot',company,day:range})
      .orderBy('_id','asc').skip(skip).limit(100).get()).data;
    for (const row of rows) {
      if (row.day <= last) {
        const item = entry(row.day);
        if (row.amounts && (!item.balance || row.capturedAt > item.balance.capturedAt)) {
          item.balance = {capturedAt:row.capturedAt, amounts:row.amounts};
        }
      }
      const opening=row.reconciledOpening;
      if (row.amounts && opening?.source==='walletRecords' && Number.isSafeInteger(opening.netToCapture)) {
        verifiedCloses.set(shift(row.day,-1),Math.round(Number(row.amounts.总资金)*100)-opening.netToCapture);
      }
      if (Number.isSafeInteger(row.previousClose)) verifiedCloses.set(shift(row.day,-1),row.previousClose);
      if (row.withMovement && (!reports.has(row.day) || reports.get(row.day).capturedAt < row.capturedAt)) reports.set(row.day,row);
    }
    if (rows.length < 100) break;
  }
  const billTimes=new Map();
  // Apply reports in time order so a completed T-1 day supersedes the intraday T view.
  for (const [day, row] of [...reports].sort(([a],[b]) => a.localeCompare(b))) {
    const previous = new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
    let close = row.previousClose, nets = row.netByDay;
    if (row.netSource !== 'transactionBill') {
      const bytes = Buffer.from(await readPacked(row), 'base64');
      const report = JSON.parse(gunzipSync(bytes,{maxOutputLength:48*1024*1024}).toString('utf8'));
      nets = report.days.map(statementNet);
      close = statementClose(report,row.amounts,nets[1]);
    }
    for (const [index,date] of [previous,day].entries()) {
      if (date < first || date > last) continue;
      const item = entry(date);
      if (!Number.isSafeInteger(nets[index]) && item.reportDay) {
        if (index===0 && Number.isSafeInteger(close)) item.close=close;
        continue;
      }
      item.reportDay = day;
      if (Number.isSafeInteger(nets[index])) {
        billTimes.set(date,row.capturedAt);
        if (date<dayAt(Date.parse(row.capturedAt))) completeNets.set(date,{net:nets[index],row,index});
      }
      if (index === 0 && Number.isSafeInteger(close)) item.close = close;
      if (Number.isSafeInteger(nets[index])) {
        if (showMovement) item.net=nets[index];
        else item.direction=Math.sign(nets[index]);
      }
    }
  }
  // A workbook can start before this month and end after it. Resolve each covered
  // date to one complete report; overlapping imports must never add the same day twice.
  for (const row of files.values()) {
    for (const [index,net] of row.netByDay.entries()) {
      const date=shift(row.startDay,index);
      if ((billTimes.get(date) || '')>row.capturedAt) continue;
      const item=entry(date);
      item.reportDay=date;
      item.reportId=row._id;
      if (showMovement) item.net=net;
      else item.direction=Math.sign(net);
      billTimes.set(date,row.capturedAt);
      if (date<dayAt(Date.parse(row.capturedAt))) completeNets.set(date,{net,row,index});
    }
  }
  const unpacked=new Map();
  for (const item of days.values()) {
    if (item.close!==undefined) verifiedCloses.set(item.day,item.close);
    const full=completeNets.get(item.day);
    if (!item.balance || !full || full.net!==0 || verifiedCloses.has(item.day)) continue;
    let empty=full.row.noFlowByDay?.[full.index];
    if (empty===undefined) {
      if (!unpacked.has(full.row._id)) {
        const bytes=Buffer.from(await readPacked(full.row),'base64');
        unpacked.set(full.row._id,JSON.parse(gunzipSync(bytes,{maxOutputLength:48*1024*1024})).days);
      }
      const statement=unpacked.get(full.row._id)[full.index];
      empty=statement.income===0 && statement.expense===0;
    }
    if (empty) verifiedCloses.set(item.day,Math.round(Number(item.balance.amounts.总资金)*100));
  }
  const ordered=[...days.values()].sort((a,b)=>a.day.localeCompare(b.day));
  for (const item of [...ordered].reverse()) {
    const previous=shift(item.day,-1), full=completeNets.get(item.day);
    if (verifiedCloses.has(item.day) && full && completeNets.has(previous) && !verifiedCloses.has(previous))
      verifiedCloses.set(previous,verifiedCloses.get(item.day)-full.net);
  }
  for (const item of ordered) {
    const previous=shift(item.day,-1), full=completeNets.get(item.day);
    if (!verifiedCloses.has(item.day) && full && verifiedCloses.has(previous))
      verifiedCloses.set(item.day,verifiedCloses.get(previous)+full.net);
    if (verifiedCloses.has(item.day)) item.close=verifiedCloses.get(item.day);
  }
  return ordered.filter(item=>item.day>=start && item.day<end);
}

exports.main = async event => {
  try {
    const {view,action} = event;
    await authorize(view,action==='sync');
    await ensureCollection();
    if (action === 'companies') return {success:true,companies:await listCompanies()};
    if (action === 'sync') return {success:true,...await save(event,view)};
    if (action === 'confirmedFiles') {
      const company=checkedCompany(event.company);
      const hashes=event.hashes;
      if (view!=='movement' || !Array.isArray(hashes) || hashes.length>20 ||
          !hashes.every(h=>typeof h==='string' && /^[a-f0-9]{64}$/.test(h))) throw Error('账单文件校验参数无效');
      const matches=await Promise.all([...new Set(hashes)].map(async fileHash=>{
        const result=await wallets.where({kind:'statementRange',company,fileHash}).limit(1).field({_id:true}).get();
        return result.data.length ? fileHash : null;
      }));
      return {success:true,company,hashes:matches.filter(Boolean)};
    }
    if (action === 'purchases') {
      if (view !== 'movement') throw Error('当前角色无权查询采购明细');
      return {success:true, ...await searchPurchases(event)};
    }
    if (action === 'month') return {success:true,days:await monthDays(checkedCompany(event.company),event.month,view==='movement')};
    if (action !== 'get') throw Error('未知操作');
    const company = checkedCompany(event.company);
    const filter = {kind:'snapshot',company};
    if (view === 'movement') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(event.day)) throw Error('请选择账期');
      if (event.reportId) {
        if (typeof event.reportId!=='string' || !/^[a-f0-9]{32}$/.test(event.reportId)) throw Error('文件记录无效');
        Object.assign(filter,{kind:'statementRange',_id:event.reportId});
      } else Object.assign(filter,{day:event.day,withMovement:true});
    }
    if (view==='balance') filter.amounts=db.command.exists(true);
    const row = (await wallets.where(filter).orderBy('capturedAt','desc').limit(1).get()).data[0];
    if (!row || (row.kind==='statementRange' && (event.day<row.startDay || event.day>row.day))) return {success:true,snapshot:null};
    const snapshot = {company,capturedAt:row.capturedAt,balance:row.amounts ? {capturedAt:row.capturedAt,amounts:row.amounts} : null};
    if (view === 'movement') {
      snapshot.packed = await readPacked(row);
    }
    return {success:true,snapshot};
  } catch (error) { return {success:false,errMsg:error.message}; }
};
