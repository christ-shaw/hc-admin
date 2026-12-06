import {handle,messageOf} from './sdk-account.js';
import { key, shiftDay, dayAt } from './calendar.js';
import { rangeLength, rangeSummary, dailyResult } from './range.js';
const el = id => document.getElementById(id);
const yuan = cents => '¥'+(cents/100).toFixed(2);
let revision=0;
let selectionCompany;
let currentCompany;
let identityRevision=0;
let balancePreview;
async function refreshCurrentBalance(company,token) {
  try {
    const result=await chrome.runtime.sendMessage({mode:'read-current-balance',company});
    if (!result?.balance) throw Error(result?.error || '未取得官网余额');
    if (token===identityRevision) balancePreview={balance:result.balance};
  } catch (error) {
    if (token===identityRevision) balancePreview={error:error.message};
  }
  if (token===identityRevision) refresh();
}
function displayCompany(company,message='') {
  currentCompany=company;
  el('deleteExcels').checked=false;
  el('clearCache').textContent='清理插件缓存';
  el('excelCleanupOption').hidden=!company;
  el('excelCompanyName').textContent=company?'「'+company+'」':'';
  selectionCompany=undefined;
  balancePreview=company ? {loading:true} : undefined;
  el('bound').hidden=true;
  el('name').textContent=company || '尚未识别';
  el('identityStatus').textContent=message;
  el('status').textContent='';
  el('rows').replaceChildren();
  el('summary').textContent='';
  el('cacheStatus').textContent='';
  refresh();
  if (company) void refreshCurrentBalance(company,identityRevision);
}
async function identifyCompany() {
  const token=++identityRevision;
  displayCompany(undefined,'正在识别拍机堂当前账号…');
  try {
    const result=await chrome.runtime.sendMessage({mode:'identify-company'});
    if (token===identityRevision) displayCompany(result?.company,result?.error || '');
  } catch {
    if (token===identityRevision) displayCompany(undefined,'识别失败，请重新识别当前公司');
  }
}

let loggedIn;
let accountBusy=false;

async function showAccess() {
  const version = chrome.runtime.getManifest().version;
  el('loginVersion').textContent='已加载 '+version;
  const granted = await chrome.permissions.contains({origins:['https://pay-pc.aihuishou.com/*']});
  el('runtimeInfo').textContent = '已加载 '+version+' · 钱包内页'+(granted?'已授权':'未授权');
}
showAccess().catch(() => { el('runtimeInfo').textContent = '无法读取插件权限状态'; });

async function readRange(company,start,end) {
  const dates=new Map();
  const keys=[];
  for (const id of await chrome.storage.local.getKeys()) {
    if (!id.startsWith('[')) continue;
    const [owner,type,day]=JSON.parse(id);
    if (owner!==company || !['bill-read','day','bill-receipt'].includes(type) || day<start || day>end) continue;
    if (!dates.has(day)) dates.set(day,{date:day});
    dates.get(day)[type]=id;
    keys.push(id);
  }
  const data=await chrome.storage.local.get(keys);
  return [...dates.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(ids=>{
    return dailyResult(ids.date,data[ids.day],data[ids['bill-read']],data[ids['bill-receipt']]);
  });
}

async function render() {
  const token=++revision;
  const {hcAccount}=await chrome.storage.local.get('hcAccount');
  const company=currentCompany;
  if (token!==revision) return;
  const hcUsername=hcAccount?.username;
  el('account').textContent=hcUsername ? 'hc-admin 账号 · '+hcUsername : 'hc-admin 尚未登录';
  if (loggedIn!==Boolean(hcAccount?.uid)) {
    loggedIn=Boolean(hcAccount?.uid);
    el('loginScreen').hidden=loggedIn;
    el('walletTools').hidden=!loggedIn;
    el('loginStatus').textContent='';
    el('accountStatus').textContent='';
    if (loggedIn) void identifyCompany();
    else {
      identityRevision++;
      currentCompany=undefined;
      selectionCompany=undefined;
      el('bound').hidden=true;
    }
  }
  el('logout').hidden=!hcUsername;
  if (!company) el('bound').hidden=true;
  const busy=await chrome.runtime.sendMessage({mode:'wallet-busy'});
  if (token!==revision) return;
  for (const id of ['identify','run','reexport','clearCache']) el(id).disabled=busy;
  el('logout').disabled=busy || accountBusy;
  el('login').disabled=busy || accountBusy;
  if (!loggedIn || !company) return;
  el('name').textContent=company;
  const today=dayAt();
  if (selectionCompany!==company) {
    const selectionKey=key(company,'popup','range');
    const saved=(await chrome.storage.session.get(selectionKey))[selectionKey];
    if (token!==revision) return;
    el('start').value=saved?.start ?? shiftDay(today,-1);
    el('end').value=saved?.end ?? today;
    selectionCompany=company;
  }
  el('start').max=today; el('end').max=today;
  const start=el('start').value,end=el('end').value;
  const hcKey=key(company,'hc-sync','status'),statusKey=key(company,'popup','status');
  const stateKey=key(company,'archive','state');
  const latestKey=key(company,'funds','latest'),issueKey=key(company,'funds','issue');
  const data=await chrome.storage.local.get([stateKey,latestKey,issueKey,hcKey,statusKey]);
  if (token!==revision) return;
  el('hcStatus').textContent='定时同步 · '+(data[hcKey] || '等待首次自动同步');
  let balance=data[latestKey];
  if (!balance && data[stateKey]?.latestBalance) {
    const balanceKey=key(company,'balance',data[stateKey].latestBalance);
    balance=(await chrome.storage.local.get(balanceKey))[balanceKey];
    if (token!==revision) return;
  }
  el('status').textContent=data[statusKey] || '';
  const preview=balancePreview?.balance;
  if (preview && (!balance || preview.capturedAt>=balance.capturedAt)) balance=preview;
  const balanceText=balance ? '可用资金 ¥'+balance.amounts.总可用资金+' · '+new Date(balance.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}) : '';
  const issue=balancePreview?.error || (!preview && data[issueKey]);
  if (balancePreview?.loading) el('balance').textContent='正在读取拍机堂当前余额…';
  else if (issue) el('balance').textContent='余额读取失败（'+issue+'）'+(balanceText?'。上次记录：'+balanceText:'');
  else el('balance').textContent=balanceText || '尚无资金快照';
  el('reexport').hidden=!(start && start===end && end<today);
  let total;
  try { total=rangeLength(start,end,today); }
  catch(error) {
    el('syncXlsx').disabled=true;
    el('summary').textContent=error.message;
    el('daily').hidden=true;
    el('bound').hidden=false;
    return;
  }
  el('syncXlsx').disabled=busy;
  const days=await readRange(company,start,end);
  if (token!==revision) return;
  const stats=rangeSummary(days,total);
  const collected=days.filter(row=>row.income!=null);
  const showRows=collected.length>0 && collected.every(row=>row.rows!=null);
  el('summary').textContent='已入库 '+stats.booked+' 天 · 待出账 '+stats.unpublished+' 天'+
    (stats.unconfirmed?' · 未确认入库 '+stats.unconfirmed+' 天':'')+
    (showRows?' · '+collected.reduce((sum,row)=>sum+row.rows,0)+' 条账单':'')+
    (collected.length?'\n已采集小计　收入 '+yuan(stats.income)+'　支出 '+yuan(stats.expense)+'\n净变动 '+yuan(stats.income+stats.expense):'');
  el('rows').replaceChildren(...days.map(row=>{
    const tr=document.createElement('tr');
    const amounts=row.income==null ? ['—','—','—'] : [yuan(row.income),yuan(row.expense),yuan(row.income+row.expense)];
    for (const value of [row.day,...amounts,row.state]) {
      const cell=tr.insertCell(); cell.textContent=value;
    }
    return tr;
  }));
  el('daily').hidden=!days.length;
  el('bound').hidden=false;
}
function refresh() {
  render().catch(error=>{
    el('daily').hidden=true;
    el('summary').textContent='读取区间失败 · '+error.message;
  });
}
async function send(mode) {
  const company=currentCompany;
  if (!company || company!==selectionCompany) return;
  el('identityStatus').textContent='';
  try {
    const reply=await chrome.runtime.sendMessage({mode,company,day:el('start').value,start:el('start').value,end:el('end').value});
    if (currentCompany===company) el('status').textContent=reply || '请在 Edge 中重新加载扩展。';
  } catch { el('status').textContent='未连上扩展后台，请在 Edge 中重新加载扩展。'; }
}
async function updateAccount(command) {
  await navigator.locks.request('wallet-account',async()=>{
    const {hcAccount}=await chrome.storage.local.get('hcAccount');
    const {account}=await handle({...command,expected:hcAccount});
    if (account) await chrome.storage.local.set({hcAccount:account});
    else await chrome.storage.local.remove('hcAccount');
  });
}
async function accountAction(action,fields={}) {
  if (accountBusy) return;
  accountBusy=true;
  const login=action==='login';
  const status=el(login?'loginStatus':'accountStatus');
  status.textContent='';
  el(login?'login':'logout').disabled=true;
  if (login) {
    el('login').textContent='登录中…';
  }
  try {
    await updateAccount({action,...fields});
    if (login) await chrome.runtime.sendMessage({mode:'wallet-account-ready'});
  } catch(error) { status.textContent=messageOf(error); }
  finally {
    accountBusy=false;
    if (login) {
      el('login').textContent='登 录';
    }
    refresh();
  }
}
function reveal(visible) {
  el('password').type=visible?'text':'password';
  el('toggle-pwd').setAttribute('aria-pressed',String(visible));
}
el('toggle-pwd').onclick=()=>reveal(el('password').type==='password');
el('loginForm').onsubmit=event=>{
  event.preventDefault();
  if (accountBusy) return;
  const password=el('password').value;
  el('password').value='';
  reveal(false);
  void accountAction('login',{username:el('username').value.trim(),password});
};
el('logout').onclick=()=>accountAction('logout');
el('deleteExcels').onchange=()=>{
  el('clearCache').textContent=el('deleteExcels').checked?'清理缓存并删除已入库 Excel':'清理插件缓存';
};
el('clearCache').onclick=async()=>{
  const button=el('clearCache'), status=el('cacheStatus');
  const excelCompany=el('deleteExcels').checked ? currentCompany : undefined;
  el('deleteExcels').checked=false;
  el('clearCache').textContent='清理插件缓存';
  button.disabled=true;
  status.removeAttribute('data-error');
  status.textContent='正在清理插件缓存…';
  try {
    if (excelCompany) {
      const {archiveHandle}=await import('./archive.js');
      const root=await archiveHandle();
      if (!root || await root.requestPermission({mode:'readwrite'})!=='granted') throw Error('请允许写入「拍机堂对账」归档目录后重试');
      if (currentCompany!==excelCompany) throw Error('公司已切换，请核对后重试');
    }
    const result=await chrome.runtime.sendMessage({mode:'clear-cache',excelCompany});
    if (!result?.message || result.error) throw Error(result?.error || '请在 Edge 扩展管理页重新加载拍机堂钱包后重试');
    selectionCompany=undefined;
    status.textContent=result.message;
  } catch(error) {
    status.setAttribute('data-error','');
    status.textContent='清理未确认 · '+error.message;
  } finally {
    status.scrollIntoView({block:'nearest'});
    refresh();
  }
};
el('identify').onclick=identifyCompany;
el('run').onclick=()=>send('manual');
el('syncXlsx').onclick=()=>send('sync-xlsx');
el('reexport').onclick=()=>send('reexport');
for (const id of ['start','end']) el(id).oninput=()=>{
  chrome.storage.session.set({[key(selectionCompany,'popup','range')]:{start:el('start').value,end:el('end').value}});
  refresh();
};
chrome.runtime.onMessage.addListener((msg,sender)=>{
  if (sender.id!==chrome.runtime.id) return;
  if (msg.mode==='wallet-identity-changed' && loggedIn) {
    identityRevision++;
    displayCompany(msg.company,msg.error);
  }
  if (restored && msg.mode==='wallet-idle') refresh();
});
let restored=false;
chrome.storage.onChanged.addListener((changes,area)=>{
  if (!restored || area!=='local') return;
  if (currentCompany && changes[key(currentCompany,'funds','issue')]?.newValue) balancePreview=undefined;
  refresh();
});
async function init() {
  try {
    await updateAccount({action:'restore'});
    await render();
  } catch(error) {
    el('loginScreen').hidden=false;
    el('loginStatus').textContent=error.message;
  } finally { restored=true; }
}
init();
