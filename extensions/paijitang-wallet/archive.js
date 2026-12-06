export const archiveName = '拍机堂对账';
function archiveDB() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('wallet-archive',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('settings');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
export async function archiveHandle(handle) {
  const db=await archiveDB();
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('settings',handle?'readwrite':'readonly');
      const store=tx.objectStore('settings');
      const request=handle?store.put(handle,'root'):store.get('root');
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error);
    });
  } finally { db.close(); }
}
export async function getArchive() {
  const root=await archiveHandle();
  if (!root || await root.queryPermission({mode:'read'})!=='granted') throw Error('请先在“归档目录”中授权读取下载目录内的「拍机堂对账」文件夹');
  return root;
}
export async function archivedFile(root,relative) {
  const [top,...components]=relative.split('/');
  if (top!==archiveName || components.some(v=>!v||v==='.'||v==='..')) throw Error('下载位置与归档目录不符');
  const name=components.pop();
  let dir=root;
  for (const part of components) dir=await dir.getDirectoryHandle(part);
  return (await dir.getFileHandle(name)).getFile();
}
