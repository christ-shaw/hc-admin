// Only enabled by DIRECT_SF_PLUGIN_MOCK=1 on the isolated local server.
// Never loads the real SDK or sends a job to a physical printer.
import type { SfPluginPrintData } from '../../src/utils/sfPrintPlugin';
export const detectSfPrintPlatform = () => 'windows' as const;
export const getSfPrintPlugin = async (partnerID: string) => {
  if (partnerID !== 'LOCAL-MOCK') throw new Error('本地模拟禁止使用真实顺丰账号');
  return { instance: {}, initResult: { code: 1 } };
};
export const getSfPrinters = async () => ({ code: 1, printers: [{ index: 0, name: '本地模拟打印机（不会出纸）' }] });
export const setSfPrinter = (_: unknown, name: string) => { if (name !== '本地模拟打印机（不会出纸）') throw new Error('禁止真实打印'); };
export const isTrustedSfDownloadUrl = () => false;
export const executeSfPluginPrint = async (_: unknown, data: SfPluginPrintData, operation: string) => {
  if (data.accessToken !== 'LOCAL-MOCK-NOT-A-TOKEN' || !data.documents[0].masterWaybillNo.startsWith('LOCAL-DIRECT-')) throw new Error('禁止发送真实面单');
  return { code: operation === 'preview' ? 15 : 1, msg: '本地模拟插件回调' };
};
