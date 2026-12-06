import { archiveName } from './archive.js';
import { statementHash } from './statement-range.js';

// Only the layout produced by captureExport is eligible. Keep every directory.
export async function deleteConfirmedExcels({root,company,pendingHashes,lookup,checkCompany}) {
  const folder=company.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_');
  if (!company || !folder || folder==='.' || folder==='..' || root.name!==archiveName) throw Error('无法确认公司归档目录');
  if (await root.queryPermission({mode:'readwrite'})!=='granted') throw Error('缺少归档目录写入权限');
  const counts={removed:0,kept:0,failed:0};
  let directory;
  try { directory=await root.getDirectoryHandle(folder); }
  catch (error) { if (error.name==='NotFoundError') return counts; throw error; }

  const candidates=[];
  const filename='整体交易账单.xlsx';
  for await (const period of directory.values()) {
    if (period.kind!=='directory' || !/^\d{4}-\d{2}-\d{2}(?:至\d{4}-\d{2}-\d{2})?$/.test(period.name)) continue;
    for await (const batch of period.values()) {
      if (batch.kind!=='directory' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(batch.name)) continue;
      try {
        const handle=await batch.getFileHandle(filename);
        const hash=await statementHash(await (await handle.getFile()).arrayBuffer());
        if (pendingHashes.has(hash)) counts.kept++;
        else candidates.push({batch,handle,hash});
      } catch (error) { if (error.name!=='NotFoundError') counts.failed++; }
    }
  }
  const hashes=[...new Set(candidates.map(file=>file.hash))];
  const confirmed=new Set();
  for (let i=0;i<hashes.length;i+=20) {
    for (const hash of await lookup(company,hashes.slice(i,i+20))) confirmed.add(hash);
  }
  if (confirmed.size) await checkCompany(company);
  for (const {batch,handle,hash} of candidates) {
    if (!confirmed.has(hash)) { counts.kept++; continue; }
    try {
      const current=await batch.getFileHandle(filename);
      if (!await current.isSameEntry(handle) || await statementHash(await (await current.getFile()).arrayBuffer())!==hash) {
        counts.kept++;
        continue;
      }
      await batch.removeEntry(filename);
      counts.removed++;
    } catch (error) { if (error.name!=='NotFoundError') counts.failed++; }
  }
  return counts;
}
