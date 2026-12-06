const db=chrome.storage.local;
const loginRequired='请在拍机堂钱包插件内登录 hc-admin';
// Alarms run without a popup. Use a temporary, inactive extension page to
// invoke the Web SDK with the same extension-local session as the login form.
async function callWithSdk(command) {
  const url=chrome.runtime.getURL('sdk-context.html');
  const tab=await chrome.tabs.create({active:false,url:'about:blank'});
  let connect,timer,removed;
  try {
    const result=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('钱包上传超时，请稍后重试')),120000);
      removed=id=>{if (id===tab.id) reject(Error('钱包上传页已关闭'));};
      connect=port=>{
        if (port.name!=='wallet-sdk' || port.sender?.url!==url || port.sender.tab?.id!==tab.id) return;
        port.onMessage.addListener(resolve);
        port.onDisconnect.addListener(()=>reject(Error('钱包上传服务已断开，请重试')));
        port.postMessage(command);
      };
      chrome.runtime.onConnect.addListener(connect);
      chrome.tabs.onRemoved.addListener(removed);
      chrome.tabs.update(tab.id,{url}).catch(reject);
    });
    if (result.expired) {
      if ((await db.get('hcAccount')).hcAccount?.uid===command.expected.uid) await db.remove('hcAccount');
      throw Error(loginRequired);
    }
    if (result.error) throw Error(result.error);
    return result;
  } finally {
    clearTimeout(timer);
    chrome.runtime.onConnect.removeListener(connect);
    chrome.tabs.onRemoved.removeListener(removed);
    await chrome.tabs.remove(tab.id).catch(()=>{});
  }
}

export async function uploadToAdmin({company,reportDay,capturedAt,balance,movement}) {
  const {hcAccount}=await db.get('hcAccount');
  if (!hcAccount?.uid) throw Error(loginRequired);
  const gzip=new Blob([JSON.stringify(movement)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes=new Uint8Array(await new Response(gzip).arrayBuffer());
  const chunks=[];
  for (let i=0;i<bytes.length;i+=32768) chunks.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
  const body={view:'movement',action:'sync',company,balance,reportDay,capturedAt:balance?.capturedAt || capturedAt,packed:btoa(chunks.join(''))};
  const {receipt}=await callWithSdk({action:'sync',expected:hcAccount,body});
  if (receipt?.success!==true || receipt.company!==company) throw Error(receipt?.errMsg || '未取得本公司账单的 hc-admin 入库确认');
}

export async function confirmedStatementHashes(company,hashes) {
  const {hcAccount}=await db.get('hcAccount');
  if (!hcAccount?.uid) throw Error(loginRequired);
  const body={view:'movement',action:'confirmedFiles',company,hashes};
  const {receipt}=await callWithSdk({action:'sync',expected:hcAccount,body});
  if (receipt?.success!==true || receipt.company!==company || !Array.isArray(receipt.hashes) ||
      !receipt.hashes.every(hash=>hashes.includes(hash))) throw Error(receipt?.errMsg || '未能核对 Excel 入库记录');
  return receipt.hashes;
}
