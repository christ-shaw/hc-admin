// Run the same parser as the extension against an official transaction statement, optionally comparing an older CSV export.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parseStatement, reconcile } from '../../extensions/paijitang-wallet/reconcile.js';
const [company,start,end,bill,flow]=process.argv.slice(2);
if (!bill?.endsWith('.xlsx') || (flow && !flow.endsWith('.csv'))) throw Error('用法：node reconcile-exports.mjs 公司 起始日 结束日 整体账单.xlsx [资金流水.csv]');
const xlsx=await readFile(bill);
const csv=flow ? await readFile(flow) : null;
const report=csv ? reconcile(xlsx,csv,{company,start,end}) : parseStatement(xlsx,{company,start,end});
const source=(path,bytes)=>({file:basename(path),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
const sources=[source(bill,xlsx)];
if (csv) sources.push(source(flow,csv));
console.log(JSON.stringify({...report,sources},null,2));
if (report.matched===false) process.exitCode=2;
