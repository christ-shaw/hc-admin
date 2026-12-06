import {archiveName, archivedFile} from './archive.js';

let pending;
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sources=new Set(['https://www.paijitang.com','https://pay-pc.aihuishou.com']);
function siteDownload(item) {
  try { return !item.byExtensionId && sources.has(new URL(item.referrer).origin); }
  catch { return false; }
}
chrome.downloads.onDeterminingFilename.addListener((item,suggest)=>{
  const job=pending;
  if (!job || !siteDownload(item) || !item.filename.toLowerCase().endsWith('.'+job.ext) ||
      Date.parse(item.startTime)<job.start) return;
  if (job.id!==undefined) {job.ambiguous=true;return;}
  job.id=item.id;
  suggest({filename:job.relative,conflictAction:'uniquify'});
});
export async function captureExport({kind,company,day,root,batch}, trigger) {
  const ext=kind==='bill'?'xlsx':'csv';
  const safeCompany=company.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_');
  const relative=[archiveName,safeCompany,day,batch,(kind==='bill'?'整体交易账单':'资金流水')+'.'+ext].join('/');
  const job={ext,relative,start:Date.now()};
  if (pending) throw Error('已有导出正在执行');
  pending=job;
  try {
    await trigger();
    const deadline=Date.now()+90000;
    while(Date.now()<deadline) {
      if(job.ambiguous) throw Error('检测到同时导出的文件，请单独重试');
      if(job.id!==undefined) {
        const [item]=await chrome.downloads.search({id:job.id});
        if(!item || item.state==='interrupted') throw Error('浏览器下载中断，请检查 Edge 下载记录');
        if(item.state==='complete' && item.exists) {
          if(!item.filename.replaceAll('\\','/').endsWith('/'+relative)) throw Error('下载路径被更改，请检查 Edge 下载位置');
          const f=await archivedFile(root,relative);
          if (!f.size || (item.fileSize>0 && f.size!==item.fileSize)) throw Error('导出文件大小不符');
          return { relative, bytes:new Uint8Array(await f.arrayBuffer()) };
        }
      }
      await pause(350);
    }
    throw Error('官方导出未完成，请检查 Edge 下载提示和归档目录');
  } finally { pending=null; }
}
