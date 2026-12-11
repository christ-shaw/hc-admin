const rows = Array.from({length:45}, (_, i) => ({_id:String(i+1), inboundDate:'2026-09-27',customerName:i<25?'大汉烟酒（测试）':'其他客户',shopName:'测试渠道',type:'afterSale',trackingNumber:`TEST${String(i+1).padStart(4,'0')}`,phoneModels:[{model:'测试型号',quantity:1}]}));
export async function callFunction(name:string, {data}:any) {
  if(name !== 'queryRecords') throw Error('本地验证不允许写入');
  await new Promise(resolve=>setTimeout(resolve, 150));
  const records = rows.filter(row => !data.customerName || row.customerName.includes(data.customerName));
  const offset = Number(data.cursor)||0;
  return {success:true,data:records.slice(offset,offset+data.limit),total:records.length,cursor:offset+data.limit<records.length?offset+data.limit:null,hasMore:offset+data.limit<records.length};
}
export const getCurrentPermissionUserPayload = async()=>null;
export const getCurrentOperatorName = async()=>'本地测试';
export const useLogs = ()=>({saveOperationLog:async()=>null});
export const useStorage = ()=>({notifyRecordChange:async()=>null});
export const DICT_CODES = {channelType:'channelType'};
export const useDictionaries = ()=>({getOptions:(_:any,first:any)=>[first],getLabel:(_:any,value:string)=>value});
export const useTabDirty=()=>{};
export const RecordDetail=()=>null;
export const RecordEdit=()=>null;
export const RecordExportDialog=()=>null;
