// Uses the production direct-shipping service with an isolated carrier substitute.
const { createRuntime } = require('../sf-local/runtime.cjs');
const { createService } = require('../../cloud_functions/manageDirectSf/service');
function testPdf(waybill) {
  const stream = `BT /F1 12 Tf 20 180 Td (LOCAL TEST - NOT A SHIPPING LABEL: ${waybill}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 240] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf).toString('base64');
}
function createDirectRuntime({ mockPlugin = false } = {}) {
  const runtime = createRuntime(), carrier = new Map();
  const provider = {
    options: async () => ({ sfConfigProfile: 'hongcheng', env: 'sandbox', label: '鸿城', expressTypeId: 2, prepaidEnabled: true,
      senderMap: { local: { contact: '本地测试寄件人', tel: '13800000000', address: '广东省深圳市南山区测试仓库（虚构地址）' } } }),
    request: async (record, action) => {
      if (action === 'create') carrier.set(record.sfOrderId, { waybillNo: `LOCAL-DIRECT-${String(carrier.size + 1).padStart(4, '0')}` });
      if (action === 'create' && record.parcel.remark === '模拟超时') throw new Error('模拟顺丰侧已创建后的网络超时');
      return carrier.has(record.sfOrderId) ? { success: true, ...carrier.get(record.sfOrderId) } : { success: false, errMsg: '模拟运单不存在' };
    },
    pluginConfig: async record => ({ partnerID: 'LOCAL-MOCK', sfConfigProfile: record.sfConfigProfile, env: record.env, pluginPrintEnabled: mockPlugin }),
    pluginPrepare: async record => {
      if (!mockPlugin) throw new Error('本地未开启插件模拟');
      return { partnerID: 'LOCAL-MOCK', sfConfigProfile: record.sfConfigProfile, env: record.env, pluginPrintEnabled: true,
        accessToken: 'LOCAL-MOCK-NOT-A-TOKEN', expiresAt: Date.now() + 600000, templateCode: 'LOCAL-MOCK', version: '2.0',
        documents: [{ masterWaybillNo: record.waybillNo, remark: record.parcel.remark }] };
    },
    print: async record => ({ pdfBase64: testPdf(record.waybillNo), fileName: `LOCAL-TEST-${record.waybillNo}.pdf`, mimeType: 'application/pdf' }),
  };
  return { main: createService({ db: runtime.db, provider, getUser: async () => ({ id: 'local-admin' }) }), runtime };
}
module.exports = { createDirectRuntime };
