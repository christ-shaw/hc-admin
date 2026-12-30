import {deleteConfirmedExcels} from './clean-excels.js';
import {confirmedStatementHashes,uploadToAdmin} from './hc-account.js';
import { syncDueWallet } from './scheduled-sync.js';
import { buildMovement } from './movement.js';
import { dayAt, shiftDay, dueDay, nextAlarm, key } from './calendar.js';
import { readPage, clickExport } from './read-page.js';

import { readStatementRange } from './statement-range.js';
import { rangeLength, syncAvailableDates } from './range.js';
import { captureExport } from './download.js';
import { getArchive } from './archive.js';
import { parseStatement } from './reconcile.js';

const db = chrome.storage.local;
const site = 'https://www.paijitang.com/backend/wallet/';
const officialUrl = kind => site + (kind === 'identify' ? 'bill' : kind);
const alarm = 'wallet-daily';
const retry = 'wallet-resume';
const hcRetry = 'wallet-hc-resume';
const adminUrl = 'https://hc-admin-4s3.pages.dev/#/paijitang/movement';
let task;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ready = initializeStorage();
async function initializeStorage() {
  await db.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  const fields=['company','nextDay','latestDay','latestBalance','lastIssue','status'];
  const legacy=await db.get(fields);
  if (!legacy.company) return;
  const stateKey=key(legacy.company,'archive','state');
  const saved=await db.get(stateKey);
  if (!saved[stateKey]) {
    const {company,status,...state}=legacy;
    await db.set({walletEnabled:true,[stateKey]:state,
      ...(status && {[key(company,'popup','status')]:status})});
  }
  await db.remove(fields);
}
async function dailyAlarm() {
  if (!(await chrome.alarms.get(alarm))) await chrome.alarms.create(alarm, { when: nextAlarm() });
}
async function status(company,text, badge = '') {
  if (company) await db.set({[key(company,'popup','status')]:text});
  await chrome.action.setBadgeText({ text: badge });
  await chrome.action.setTitle({ title: '拍机堂钱包 · ' + text });
}
// Resolve the visible wallet iframe from the authenticated top-level page,
// then use Chromium's documentId to pin all operations to that document.
async function walletTarget(tabId,kind,company) {
  const path=officialUrl(kind);
  const inside=kind==='funds';
  const walletPath='/wallet/balance';
  const deadline=Date.now()+30000;
  await chrome.scripting.executeScript({target:{tabId},files:['wallet-identity.js']});
  let observedName;
  let mismatchSince;
  while(Date.now()<deadline) {
    const [shell]=await chrome.scripting.executeScript({target:{tabId},func:(path,inside)=>{
      if(location.href!==path || /密码登录|访问验证|请重新登录/.test(document.body?.innerText||'')) return {auth:true};
      const name=globalThis.readWalletCompany?.();
      if (!inside) return {name};
      const frame=document.querySelector('iframe#wallet-iframe');
      if (!frame || !frame.getClientRects().length || !frame.getAttribute('src')) return {name};
      const url=new URL(frame.src);
      let index=-1;
      for(let i=0;i<window.length;i++) if(window.frames[i]===frame.contentWindow) index=i;
      return {name,index,origin:url.origin,path:url.pathname};
    },args:[path,inside]});
    const meta=shell?.result;
    if (meta?.auth) throw Error('需要登录或完成访问验证');
    if (company && meta?.name && meta.name!==company) {
      observedName=meta.name;
      mismatchSince ??= Date.now();
      if (Date.now()-mismatchSince>5000) break;
      await sleep(200);
      continue;
    }
    mismatchSince=undefined;
    observedName=undefined;
    if (meta?.name && !inside) return {documentIds:[shell.documentId],embedded:false};
    if (meta?.name && meta.index>=0 && meta.path===walletPath) {
      if (!['https://www.paijitang.com','https://pay-pc.aihuishou.com'].includes(meta.origin)) throw Error('未识别的钱包内页来源');
      if (!await chrome.permissions.contains({origins:[meta.origin+'/*']})) throw Error('请在 Edge 允许扩展读取官方钱包内页 '+meta.origin);
      const frames=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:(index,origin,pathname)=>
        self!==top && parent===top && location.origin===origin && location.pathname===pathname &&
        parent.frames[index]===self,args:[meta.index,meta.origin,meta.path]});
      const match=frames.find(f=>f.result===true);
      if (match) return {documentIds:[match.documentId],embedded:true};
    }
    await sleep(200);
  }
  if (observedName) throw Error('拍机堂公司已切换，本次采集公司为 '+company+'，页面显示 '+observedName.slice(0,80));
  if (!inside) throw Error('未能从拍机堂账号问候栏读取公司名称，请在官网确认登录后重新识别');
  throw Error('钱包内页尚未就绪，请检查该配置文件的网站访问权限');
}
class IdentityTabUnloaded extends Error {}

async function visit(tabId, kind, company, day, live=false, end=day) {
  const url = officialUrl(kind);
  await chrome.tabs.update(tabId, { url });
  const limit = Date.now() + 45000;
  while (true) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && tab.url === url && !tab.pendingUrl) break;
    if (tab.status === 'complete' && /\/login\b|\/verify\b/.test(tab.url || '')) throw Error('需要登录或完成访问验证');
    // Edge can abort a background navigation and leave the tab permanently unloaded.
    if (kind==='identify' && tab.status==='unloaded' && !tab.pendingUrl) {
      throw new IdentityTabUnloaded('拍机堂账号核对页未能加载，请重试');
    }
    if (Date.now() >= limit) throw Error('钱包未打开，请检查网络、登录状态和访问验证');
    await sleep(300);
  }
  const {documentIds,embedded}=await walletTarget(tabId,kind,company);
  const [answer]=await chrome.scripting.executeScript({target:{tabId,documentIds},func:readPage,args:[kind,company,day,embedded,live,end]});
  if (answer?.result?.problem || answer?.result?.value == null) throw Error(answer?.result?.problem || '未取得页面结果，请检查登录及访问验证');
  if (kind==='identify' || kind==='bill') return answer.result.value;
  const after=await walletTarget(tabId,kind,company);
  if (after.documentIds[0]!==documentIds[0]) throw Error('钱包内页在读取时已切换，请重试');
  return answer.result.value;
}
async function readCurrentWallet(kind,company='') {
  await ready;
  // Only retry the read-only identity check, in a fresh tab. Never replay the caller's task.
  for (let attempt=0; ; attempt++) {
    const tab=await chrome.tabs.create({active:false,url:'about:blank'});
    try {
      return await visit(tab.id,kind,company,dayAt());
    } catch (error) {
      if (attempt !== 0 || !(error instanceof IdentityTabUnloaded)) throw error;
    } finally {
      await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
}

async function checkCompany(expected) {
  let company;
  try {
    company=await readCurrentWallet('identify');
    if (company!==expected) throw Error('拍机堂账号已切换，请核对公司后重新同步');
  } catch (error) {
    chrome.runtime.sendMessage({mode:'wallet-identity-changed',company,error:error.message}).catch(()=>{});
    throw error;
  }
}

async function run(mode,company,input) {
  const stateKey=key(company,'archive','state');
  const saved=(await db.get(stateKey))[stateKey] || {};
  const yesterday = shiftDay(dayAt(), -1);
  const due = mode === 'manual' ? yesterday : dueDay();
  let day = saved.nextDay || yesterday;
  const cursor = day;
  const requested = mode==='reexport';
  if (requested) {
    if (typeof input!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(input) || input>yesterday ||
        shiftDay(input,0)!==input) throw Error('仅可重导已结束的账期');
    day=input;
  } else {
    if (day > due && mode !== 'manual') {
      const previous=key(company,'day',due);
      if (!(await db.get(previous))[previous] || (await db.get(previous))[previous].version>=2) return;
    }
    if (day > due) day=due;
    // A stalled older export must not prevent the next day's scheduled export.
    if (day<due && !(await db.get(key(company,'day',due)))[key(company,'day',due)]?.version) day=due;
  }
  // A browser-session-only tab ID lets a restarted worker clean up its own abandoned tab.
  const { workTab } = await chrome.storage.session.get('workTab');
  if (workTab != null) await chrome.tabs.remove(workTab).catch(() => {});
  const tab = await chrome.tabs.create({ active:false, url:'about:blank' });
  await chrome.storage.session.set({ workTab: tab.id });
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    await status(company,'正在采集 ' + day, '…');
    const latestKey = key(company,'funds','latest');
    const issueKey = key(company,'funds','issue');
    const balance = await visit(tab.id, 'funds', company, day).catch(async error=>{
      await db.set({[issueKey]:error.message});
      return null;
    });
    // A missed historical balance cannot be reconstructed; always use the observation date.
    if (balance) {
      const balanceDate = dayAt(Date.parse(balance.capturedAt));
      const balanceKey = key(company,'balance',balanceDate);
      const update = {[latestKey]:balance, [issueKey]:'', [stateKey]:{...saved,latestBalance:balanceDate}};
      if (!(await db.get(balanceKey))[balanceKey]) update[balanceKey]=balance;
      await db.set(update);
      saved.latestBalance=balanceDate;
    }
    const root=await getArchive();
    const bill=await exportStatement(tab.id,root,company,day,day);
    const manual = mode==='manual';
    const batch = manual ? await readStatementRange(bill.bytes,company,day,day) : null;
    const report = batch?.parsed ?? parseStatement(bill.bytes,{company,start:day});
    const files={bill:bill.relative};
    let nextDay=day===cursor?shiftDay(day,1):cursor;
    // Skip already archived days when an older gap has just been filled.
    while (nextDay<=due && (await db.get(key(company,'day',nextDay)))[key(company,'day',nextDay)]?.version>=2) {
      nextDay=shiftDay(nextDay,1);
    }
    const capturedAt=new Date().toISOString();
    const snapshot = batch && balance ? {company,reportDay:day,capturedAt,balance:null,
      movement:{...batch.movement,observedBalance:balance}} : null;
    const pendingKey=key(company,'xlsx-pending',day+'/'+day);
    await db.set({ [key(company,'day',day)]:{ ...report, day, files, syncedAt:capturedAt },
      ...(snapshot && {[pendingKey]:snapshot}),
      [stateKey]:{...saved,latestDay:saved.latestDay > day ? saved.latestDay : day,nextDay,lastIssue:''} });
    await chrome.notifications.clear('wallet-issue');
    await chrome.alarms.clear(retry);
    if (nextDay <= due) await chrome.alarms.create(retry,{ delayInMinutes:1 });
    if (manual) {
      if (!snapshot) {
        await status(company,day+' 账单已归档。本次余额读取失败，请重新点击「立即采集」同步余额和账单。','!');
        return;
      }
      try {
        await uploadStatement(snapshot,pendingKey);
      } catch (error) {
        await status(company,day+' 账单已归档，未确认入库 · '+error.message+'。可选此单日区间重传本次采集结果。','!');
        return;
      }
      const message=company+' · '+day+' 账单 · 本次可用资金 ¥'+balance.amounts.总可用资金;
      await status(company,'hc-admin 已入库 · '+message);
      await chrome.notifications.create('wallet-manual-synced',{type:'basic',iconUrl:'wallet.png',title:'拍机堂钱包 · 同步成功',message}).catch(()=>{});
    } else {
      await status(company,'已归档 '+day+' · 交易账单净变动 '+(report.billCents/100).toFixed(2)+' 元');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const text = company + ' · ' + message;
    await status(company,text, '!');
    if (saved.lastIssue !== text) {
      await chrome.notifications.create('wallet-issue',{
        type:'basic', iconUrl:'wallet.png', title:'拍机堂采集需要处理', message:text
      }).catch(() => {});
    }
    await db.set({[stateKey]:{...(await db.get(stateKey))[stateKey],lastIssue:text}});
    await chrome.alarms.create(retry,{ delayInMinutes:30 });
  } finally {
    clearInterval(keepAlive);
    await chrome.tabs.remove(tab.id).catch(() => {});
    await chrome.storage.session.remove('workTab');
  }
}
async function exportStatement(tabId,root,company,start,end) {
  await visit(tabId,'bill',company,start,false,end);
  return captureExport({kind:'bill',company,day:start===end ? start : start+'至'+end,root,batch:crypto.randomUUID()},async()=>{
    const {documentIds,embedded}=await walletTarget(tabId,'bill',company);
    const [ack]=await chrome.scripting.executeScript({target:{tabId,documentIds},func:clickExport,args:['bill',company,start,embedded,end]});
    if (!ack?.result) throw Error('导出前账号、账期或按钮状态发生变化');
  });
}

async function syncStatementRange(company,start,end) {
  await ready;
  rangeLength(start,end);
  const keepAlive=setInterval(()=>chrome.runtime.getPlatformInfo(),20000);
  try {
    const result=await syncAvailableDates(start,end,
      (first,last)=>syncPublishedRange(company,first,last),
      day=>db.set({[key(company,'bill-read',day)]:{issue:'待出账',capturedAt:new Date().toISOString()}}));
    await status(company,result || start+' 至 '+end+' · 所选账期待出账');
  } finally {
    clearInterval(keepAlive);
  }
}

async function syncPublishedRange(company,start,end) {
  const pendingKey=key(company,'xlsx-pending',start+'/'+end);
  let snapshot=(await db.get(pendingKey))[pendingKey];
  if (snapshot && snapshot.company!==company) throw Error('待上传账单与当前公司不符');
  if (!snapshot) {
    const root=await getArchive();
    await status(company,'正在导出 '+start+' 至 '+end+' 的整体交易账单','…');
    const tab=await chrome.tabs.create({active:false,url:'about:blank'});
    try {
      const {bytes,relative}=await exportStatement(tab.id,root,company,start,end);
      const {days,movement}=await readStatementRange(bytes,company,start,end);
      const capturedAt=new Date().toISOString();
      const observation=await visit(tab.id,'funds',company,dayAt()).catch(()=>null);
      if (observation) {
        movement.observedBalance=observation;
        await db.set({[key(company,'funds','latest')]:observation,[key(company,'funds','issue')]:''});
      }
      snapshot={company,reportDay:end,capturedAt,balance:null,movement};
      const localDays=Object.fromEntries(days.map(({day,bill})=>[key(company,'bill-read',day),{bill,capturedAt,file:relative}]));
      await db.set({...localDays,[pendingKey]:snapshot});
    } finally {
      await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
  await uploadStatement(snapshot,pendingKey);
  const balanceNote=snapshot.movement.observedBalance ? '已同步采集时余额' : '未取得采集时余额';
  return 'hc-admin 已入库 · '+company+' · '+start+' 至 '+end+' · '+balanceNote;
}

async function uploadAndRecord(snapshot) {
  await checkCompany(snapshot.company);
  await uploadToAdmin(snapshot);
  const capturedAt=snapshot.capturedAt || snapshot.balance?.capturedAt;
  const confirmedDays=snapshot.movement.days.filter(day=>day.totals && !day.billError);
  const previous=await db.get(confirmedDays.map(({day})=>key(snapshot.company,'bill-receipt',day)));
  const updates={};
  for (const {day,income,expense} of confirmedDays) {
    const id=key(snapshot.company,'bill-receipt',day);
    if (!previous[id] || previous[id].capturedAt<=capturedAt)
      updates[id]={capturedAt,income,expense};
  }
  await db.set(updates);
}

async function uploadStatement(snapshot,pendingKey) {
  const {start,end}=snapshot.movement.statementFile;
  await status(snapshot.company,'正在同步 '+(start===end ? start : start+' 至 '+end)+' 账单到 hc-admin','…');
  await uploadAndRecord(snapshot);
  await db.remove(pendingKey);
}

async function collectForAdmin(view, selectedDay, expectedCompany) {
  await ready;
  const tab = await chrome.tabs.create({active:false,url:'about:blank'});
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    const today = dayAt();
    if (selectedDay && (view!=='movement' || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDay) ||
        shiftDay(selectedDay,0)!==selectedDay || selectedDay>=today)) throw Error('请选择已结束的账期');
    const reportDay=selectedDay ? shiftDay(selectedDay,1) : today;
    const company = await visit(tab.id, 'identify', '', today);
    if (expectedCompany && expectedCompany!==company) throw Error('所选公司与本浏览器账户不一致');
    if (view === 'balance') return {company,balance:await visit(tab.id,'funds',company,today)};
    // Balance is an independent observation. Its absence cannot invalidate a transaction bill.
    const observeBalance = () => visit(tab.id,'funds',company,today).catch(()=>null);
    const before = reportDay===today ? await observeBalance() : null;
    const days = [];
    for (const day of [shiftDay(reportDay,-1),reportDay]) {
      try {
        const bill = await visit(tab.id,'bill',company,day,true);
        days.push({day,bill});
      } catch (err) {
        if (!/平台暂未开放该账期/.test(err.message)) throw err;
        days.push({day,bill:null,billError:err.message});
      }
    }
    const balance = reportDay===today ? await observeBalance() : null;
    const capturedAt = balance?.capturedAt || new Date().toISOString();
    if (dayAt(Date.parse(capturedAt)) !== today) throw Error('采集期间已跨日，请重新同步');
    return {company,balance,capturedAt,reportDay,movement:buildMovement(days,before,balance)};
  } finally {
    clearInterval(keepAlive);
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function clearCache(excelCompany) {
  const localKeys=await db.getKeys();
  let filesMessage='已保留归档原件和待上传批次。';
  if (excelCompany) {
    await checkCompany(excelCompany);
    const pendingKeys=localKeys.filter(id=>id.startsWith('[') && JSON.parse(id)[0]===excelCompany && JSON.parse(id)[1]==='xlsx-pending');
    const pending=Object.values(await db.get(pendingKeys));
    const hashes=pending.map(batch=>batch.movement?.statementFile?.sha256);
    if (hashes.some(hash=>!hash)) throw Error('待上传文件无法识别，已取消清理');
    const counts=await deleteConfirmedExcels({root:await getArchive(),company:excelCompany,pendingHashes:new Set(hashes),
      lookup:confirmedStatementHashes,checkCompany});
    filesMessage=excelCompany+'：已删除 '+counts.removed+' 份已入库 Excel，保留 '+counts.kept+' 份'+
      (counts.failed?'，另有 '+counts.failed+' 份读取或删除失败':'')+'。';
  }
  const cacheTypes=new Set(['balance','funds','day','bill-read','bill-receipt']);
  const remove=localKeys.filter(id=>{
    if (['status','lastIssue','latestBalance','latestDay','nextDay'].includes(id)) return true;
    if (!id.startsWith('[')) return false;
    const [,type,name]=JSON.parse(id);
    return cacheTypes.has(type) || (type==='archive' && name==='state') || (['hc-sync','popup'].includes(type) && name==='status');
  });
  await db.remove(remove);
  const dates=(await chrome.storage.session.getKeys()).filter(id=>id.startsWith('[') && JSON.parse(id)[1]==='popup');
  await chrome.storage.session.remove(dates);
  await chrome.action.setBadgeText({text:''});
  await chrome.action.setTitle({title:'拍机堂钱包'});
  await Promise.all(['wallet-issue','wallet-hc-issue','wallet-manual-synced'].map(id=>chrome.notifications.clear(id)));
  return '已清理 '+(remove.length+dates.length)+' 项缓存。'+filesMessage;
}
function finishTask() {
  task=null;
  chrome.runtime.sendMessage({mode:'wallet-idle'}).catch(()=>{});
}
async function syncCurrentCompany(company) {
  if (!(await db.get('hcAccount')).hcAccount?.uid) return;
  const statusKey = key(company,'hc-sync','status');
  const keepAlive = setInterval(()=>chrome.runtime.getPlatformInfo(),20000);
  try {
    // Leave a recovery alarm in place if the browser stops during collection/upload.
    await chrome.alarms.create(hcRetry,{delayInMinutes:30});
    const last = await syncDueWallet({company,storage:db,collect:view=>collectForAdmin(view,undefined,company),upload:uploadAndRecord});
    if (last) {
      await db.set({[statusKey]:last.day+' 已同步 · 采集于 '+new Date(last.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+(last.complete?'':' · 部分明细待复核')});
    }
    await chrome.notifications.clear('wallet-hc-issue');
    await chrome.alarms.clear(hcRetry);
  } catch (error) {
    const message = error.message+'；30 分钟后重试';
    if ((await db.get(statusKey))[statusKey] !== message) {
      await chrome.notifications.create('wallet-hc-issue',{type:'basic',iconUrl:'wallet.png',title:company+' · hc-admin 同步',message}).catch(()=>{});
    }
    await db.set({[statusKey]:message});
    await chrome.alarms.create(hcRetry,{delayInMinutes:30});
  } finally {
    clearInterval(keepAlive);
  }
}
function scheduled({hc, archive}) {
  if (task) {
    if (hc) chrome.alarms.create(hcRetry,{delayInMinutes:1});
    if (archive) chrome.alarms.create(retry,{delayInMinutes:1});
    return;
  }
  task = (async()=>{
    await ready;
    if (!(await db.get('walletEnabled')).walletEnabled) return;
    const company=await readCurrentWallet('identify');
    try { if (hc) await syncCurrentCompany(company); }
    finally { if (archive) await run('auto',company); }
  })().catch(async error=>{
    await status(null,error.message,'!');
    if (hc) await chrome.alarms.create(hcRetry,{delayInMinutes:30});
    if (archive) await chrome.alarms.create(retry,{delayInMinutes:30});
  }).finally(finishTask);
  return task;
}
chrome.runtime.onInstalled.addListener(async () => {
  await db.remove(['hcGrant','hcSession','hcDeviceId','hcUsername']);
  await chrome.storage.session.remove('walletAuthorization');
  dailyAlarm(); scheduled({hc:true});
});
chrome.runtime.onStartup.addListener(() => { dailyAlarm(); scheduled({hc:true,archive:true}); });
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === alarm) { dailyAlarm(); scheduled({hc:true,archive:true}); }
  if (a.name === retry) scheduled({archive:true});
  if (a.name === hcRetry) scheduled({hc:true});
});
chrome.notifications.onClicked.addListener(id => {
  if (id === 'wallet-hc-issue') chrome.tabs.create({url:adminUrl});
  if (id === 'wallet-issue') chrome.tabs.create({ url:site + 'funds' });
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.mode === 'admin-wallet' && sender.frameId === 0 &&
      ['https://hc-admin-4s3.pages.dev','https://cloud1-8gvbotkt966e5e19-1405003451.tcloudbaseapp.com'].includes(sender.origin) &&
      ['balance','movement'].includes(msg.view)) {
    if (task) { reply({error:'当前配置文件正在采集，请稍后再试'}); return; }
    task = collectForAdmin(msg.view,msg.selectedDay,msg.expectedCompany).then(data => reply({data}), err => reply({error:err.message})).finally(() => {task=null;});
    return true;
  }
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  if (msg.mode==='wallet-account-ready') {
    chrome.alarms.create(hcRetry,{delayInMinutes:1}).then(()=>reply({ok:true}),err=>reply({error:err.message}));
    return true;
  }
  if (msg.mode==='hc-login' || msg.mode==='open-hc-authorization' || msg.mode==='hc-logout') {
    reply({error:'登录入口已更新，请重新打开拍机堂钱包。'});
    return;
  }
  if (msg.mode==='clear-cache') {
    if (task) { reply({error:'当前任务完成后请重试'}); return; }
    const keepAlive=setInterval(()=>chrome.runtime.getPlatformInfo(),20000);
    task=ready.then(()=>clearCache(msg.excelCompany)).then(message=>reply({message}),error=>reply({error:error.message})).finally(()=>{
      clearInterval(keepAlive);
      finishTask();
    });
    return true;
  }
  if (msg.mode==='read-current-balance') {
    if (!msg.company) { reply({error:'请先识别拍机堂当前公司'}); return; }
    readCurrentWallet('funds',msg.company).then(balance=>reply({balance}),error=>reply({error:error.message}));
    return true;
  }
  if (msg.mode==='identify-company') {
    readCurrentWallet('identify').then(async company=>{
      await db.set({walletEnabled:true});
      return {company};
    }).catch(error=>({error:error.message})).then(reply);
    return true;
  }
  if (msg.mode==='wallet-busy') { reply(Boolean(task)); return; }
  if (['manual','reexport','sync-xlsx'].includes(msg.mode)) {
    if (task) { reply('正在采集，请稍候'); return; }
    const company=msg.company;
    if (!company) { reply('请先识别拍机堂当前公司'); return; }
    task=(async()=>{
      await checkCompany(company);
      if (msg.mode==='sync-xlsx') await syncStatementRange(company,msg.start,msg.end);
      else await run(msg.mode,company,msg.day);
    })().catch(error=>status(company,error.message,'!')).finally(finishTask);
    reply('正在核对拍机堂当前公司…');
  }
});
dailyAlarm();
