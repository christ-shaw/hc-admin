// This page owns a wallet-only session on the official hc-admin origin.
// Only a wallet grant and the authenticated display name go back to the extension.
const gateway='https://cloud1-8gvbotkt966e5e19.api.tcloudbasegateway.com';
const sessionKey='hc-wallet:authorized-session:v1';
const deviceKey='hc-wallet:device';
const el=id=>document.getElementById(id);
const renew='钱包授权已过期，请在插件中重新授权';

async function post(path,body,device,token) {
  const response=await fetch(gateway+path,{
    method:'POST',credentials:'omit',redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(60000),
    headers:{'Content-Type':'application/json','x-device-id':device,...(token && {Authorization:'Bearer '+token})},
    body:JSON.stringify(body)
  });
  const data=await response.json().catch(()=>null);
  if (!response.ok || data?.error) {
    const code=data?.error?.code || data?.error || data?.code;
    const error=Error(code==='invalid_username_or_password'?'hc-admin 用户名或密码有误':
      data?.error_description || data?.error?.message || data?.message || 'hc-admin 请求失败（HTTP '+response.status+'）');
    error.status=response.status;
    error.code=code;
    throw error;
  }
  return data;
}

function credentials(reply) {
  if (!reply?.access_token || !reply.refresh_token || !(Number(reply.expires_in)>0)) throw Error('hc-admin 未返回有效登录凭据');
  return {access:reply.access_token,refresh:reply.refresh_token,expires:Date.now()+reply.expires_in*1000};
}

function save(session) { localStorage.setItem(sessionKey,JSON.stringify(session)); }

function authorize() {
  let grant;
  const check=()=>window.dispatchEvent(new Event('wallet-connect-check'));
  window.addEventListener('wallet-connect-available',check,{once:true});
  window.addEventListener('wallet-connect-context',event=>{
    grant=event.detail?.grant;
    if (!grant) {
      el('status').textContent=event.detail?.error || '未连接钱包插件，请从插件重新打开授权窗口。';
      return;
    }
    el('authorize').hidden=false;
    el('status').textContent='';
  });
  check();
  window.addEventListener('wallet-connect-receipt',event=>{
    if (!event.detail?.ok) {
      el('status').textContent=event.detail?.error || '插件未确认授权，请从插件重新打开窗口。';
      return;
    }
    el('authorize').hidden=true;
    el('status').textContent='授权成功。现在可以关闭窗口，在插件中点击「立即采集」。';
    el('close').hidden=false;
  });
  el('close').onclick=()=>window.close();
  el('authorize').onsubmit=async event=>{
    event.preventDefault();
    if (!grant || el('submit').disabled) return;
    el('submit').disabled=true;
    const username=el('username').value.trim(), password=el('password').value;
    el('password').value='';
    el('status').textContent='正在验证账号…';
    try {
      const device=localStorage.getItem(deviceKey) || crypto.randomUUID();
      localStorage.setItem(deviceKey,device);
      const auth=await post('/auth/v1/signin',{username,password},device);
      await navigator.locks.request(sessionKey,()=>save({grant,device,...credentials(auth)}));
      el('status').textContent='正在返回插件…';
      window.dispatchEvent(new CustomEvent('wallet-connect-approved',{detail:{grant,username}}));
    } catch(error) {
      el('status').textContent=error.message;
      el('submit').disabled=false;
    }
  };
}

async function dispatch(command) {
  const session=JSON.parse(localStorage.getItem(sessionKey) || 'null');
  if (!session || session.grant!==command?.grant) return {expired:true};
  if (command.action==='logout') {
    localStorage.removeItem(sessionKey);
    await post('/auth/v1/user/signout',{},session.device,session.access).catch(()=>{});
    return {ok:true};
  }
  if (command.action!=='sync' || command.body?.action!=='sync' || command.body.view!=='movement') throw Error('无效的钱包操作');
  async function refresh() {
    try {
      const data=await post('/auth/v1/token',{grant_type:'refresh_token',refresh_token:session.refresh},session.device);
      Object.assign(session,credentials(data));
      save(session);
    } catch(error) {
      if (error.status===401 || ['invalid_refresh_token','invalid_grant'].includes(error.code)) {
        localStorage.removeItem(sessionKey);
        throw Object.assign(Error(renew),{expired:true});
      }
      throw error;
    }
  }
  if (session.expires<=Date.now()+60000) await refresh();
  const send=()=>post('/v1/functions/managePaijitangWallet',command.body,session.device,session.access);
  try { return await send(); }
  catch(error) {
    if (error.status!==401) throw error;
    await refresh();
    return send();
  }
}

if (window===top && location.hash==='#authorize') authorize();
if (window===top && location.hash==='#sync') {
  window.addEventListener('wallet-connect-command',async event=>{
    const {id,command}=event.detail;
    let result;
    try { result=await navigator.locks.request(sessionKey,()=>dispatch(command)); }
    catch(error) { result={error:error.message,expired:error.expired===true}; }
    window.dispatchEvent(new CustomEvent('wallet-connect-result',{detail:{id,result}}));
  });
  document.documentElement.dataset.walletReady='true';
  el('status').textContent='等待钱包插件同步。';
}
