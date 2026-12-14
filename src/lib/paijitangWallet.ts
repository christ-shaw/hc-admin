import { gzipSync, gunzipSync, strFromU8, strToU8 } from 'fflate';
import { callFunction } from './cloudbase';

export type WalletView = 'balance' | 'movement';
export type Balance = {capturedAt:string; amounts:Record<string,string>};
export interface WalletDay {
  day:string; billError:string; totals:Record<string,number> | null;
  income:number|null; expense:number|null; recharge:number; rechargeFee:number; shipping:number; unmatchedShipping:number;
}
interface Shipping {id:string; time:string; amount:number}
interface Item {
  day:string; time:string; purchaseDate:string; type:string; name:string; product:string; imei:string;
  price:number; service:number; net:number;
}
interface Order {id:string; items:Item[]; shipping:Shipping[]; net:number}
export interface Movement {statementFile?:{start:string;end:string;sha256:string}; source?:string; orderError?:string; yesterdayPurchases:{orders:number;units:number;lateDebits:number;unknown:number}; days:WalletDay[]; orders:Order[]; unmatched:Shipping[]; stable:boolean; totalClose:number|null; buyerClose?:number|null}
export interface WalletSnapshot {company:string; capturedAt?:string; reportDay?:string; balance:Balance|null; movement?:Movement}
export interface CalendarDay { day:string; net?:number; direction?:number; balance?:Balance; close?:number; reportDay?:string; reportId?:string }
export interface PurchaseQuery {company:string; start:string; end:string; model:string}
export interface PurchaseResult {
  records:(Item & {orderId:string})[]; total:number; page:number; pageSize:number; coveredDays:number; rangeDays:number;
}
interface Result {days?:CalendarDay[]; success:boolean; errMsg?:string; companies?:string[]; snapshot?:(WalletSnapshot & {packed?:string})|null}

export function shanghaiDay() { return new Date(Date.now()+8*3600000).toISOString().slice(0,10); }
async function request(view:WalletView, action:string, input:Record<string,unknown> = {}) {
  const result = await callFunction<Result>('managePaijitangWallet',{view,action,...input});
  if (!result?.success) throw Error(result?.errMsg || '拍机堂钱包读取失败');
  return result;
}
export async function searchWalletPurchases(query:PurchaseQuery, page:number) {
  const result = await callFunction<PurchaseResult & Result>('managePaijitangWallet',{view:'movement',action:'purchases',...query,page});
  if (!result?.success) throw Error(result?.errMsg || '采购记录查询失败');
  return result;
}
export async function listWalletCompanies(view:WalletView) {
  return (await request(view,'companies')).companies || [];
}
export async function readWalletMonth(view:WalletView, company:string, month:string) {
  return (await request(view,'month',{company,month})).days || [];
}
export async function readWallet(view:WalletView,company:string,day:string,reportId?:string) {
  const record = (await request(view,'get',{company,day,...(reportId && {reportId})})).snapshot;
  if (!record) return null;
  if (record.packed) {
    const bytes = Uint8Array.from(atob(record.packed),v=>v.charCodeAt(0));
    record.movement = JSON.parse(strFromU8(gunzipSync(bytes)));
  }
  return record;
}
async function collect(view:WalletView,selectedDay?:string,expectedCompany?:string): Promise<WalletSnapshot> {
  return new Promise((resolve,reject) => {
    const id = crypto.randomUUID();
    let timeout = window.setTimeout(() => fail('未连接拍机堂钱包扩展，请在当前 Edge 配置文件加载新版扩展并刷新页面。'),1500);
    function cleanup() {
      window.clearTimeout(timeout);
      window.removeEventListener('hc-wallet-ready', ready);
      window.removeEventListener('hc-wallet-result', result);
    }
    function fail(message:string) { cleanup(); reject(Error(message)); }
    function ready(event:Event) {
      if ((event as CustomEvent).detail !== id) return;
      window.clearTimeout(timeout);
      timeout = window.setTimeout(()=>fail('采集超时，请检查拍机堂页面后重试。'), 10*60*1000);
    }
    function result(event:Event) {
      const reply = (event as CustomEvent).detail;
      if (reply?.id !== id) return;
      if (!reply.data) return fail(reply.error || '采集失败');
      cleanup();
      resolve(reply.data);
    }
    window.addEventListener('hc-wallet-ready', ready);
    window.addEventListener('hc-wallet-result', result);
    window.dispatchEvent(new CustomEvent('hc-wallet-request',{detail:{id,view,selectedDay,expectedCompany}}));
  });
}
export async function syncWallet(view:WalletView,selectedDay?:string,expectedCompany?:string) {
  const snapshot=await collect(view,selectedDay,expectedCompany);
  if (selectedDay && (snapshot.company!==expectedCompany || snapshot.movement?.days[0]?.day!==selectedDay || !snapshot.reportDay)) throw Error('请重新加载新版钱包插件，再补采所选日期');
  return saveWalletSnapshot(view,snapshot);
}
export async function saveWalletSnapshot(view:WalletView, {company,balance,movement,capturedAt,reportDay}:WalletSnapshot) {
  let packed:string|undefined;
  if (movement) packed = btoa(strFromU8(gzipSync(strToU8(JSON.stringify(movement))),true));
  const time=balance?.capturedAt || capturedAt;
  if (!time) throw Error('缺少账单采集时间');
  await request(view,'sync',{company,balance,packed,capturedAt:time,...(reportDay && {reportDay})});
  return {company,day:reportDay || new Date(Date.parse(time)+8*3600000).toISOString().slice(0,10)};
}
