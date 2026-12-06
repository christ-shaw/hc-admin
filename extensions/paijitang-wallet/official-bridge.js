// Only installed on the project's dedicated, top-level HTTPS wallet page.
if (location.hash==='#authorize') {
  window.addEventListener('wallet-connect-check',async()=>{
    const result=await chrome.runtime.sendMessage({mode:'wallet-auth-context'}).catch(()=>null);
    window.dispatchEvent(new CustomEvent('wallet-connect-context',{detail:result}));
  });
  window.addEventListener('wallet-connect-approved',async event=>{
    const {grant,username}=event.detail || {};
    const result=await chrome.runtime.sendMessage({mode:'wallet-auth-approved',grant,username}).catch(()=>null);
    window.dispatchEvent(new CustomEvent('wallet-connect-receipt',{detail:result}));
  });
  window.dispatchEvent(new Event('wallet-connect-available'));
}
if (location.hash==='#sync') {
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if (sender.id!==chrome.runtime.id) return;
    if (msg.mode==='wallet-page-ready') { reply(document.documentElement.dataset.walletReady==='true'); return; }
    if (msg.mode!=='wallet-page-request') return;
    const id=crypto.randomUUID();
    const finish=event=>{
      if (event.detail?.id!==id) return;
      clearTimeout(timer);
      window.removeEventListener('wallet-connect-result',finish);
      reply(event.detail.result);
    };
    const timer=setTimeout(()=>{
      window.removeEventListener('wallet-connect-result',finish);
      reply({error:'等待 hc-admin 回执超时'});
    },180000);
    window.addEventListener('wallet-connect-result',finish);
    window.dispatchEvent(new CustomEvent('wallet-connect-command',{detail:{id,command:msg.command}}));
    return true;
  });
}
