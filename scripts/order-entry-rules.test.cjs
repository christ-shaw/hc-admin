const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync('src/pages/Orders.tsx', 'utf8');
const functions = ['calcChannelCategory', 'normalizeShippingFeeValue', 'hasCompleteOutboundDetails', 'getRecipientFieldsForSave'].map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n}`))[0]);
const context = {};
vm.runInNewContext(ts.transpileModule(source.match(/const PLATFORM_CHANNELS = [^\n]+/)[0] + '\nconst CONSIGNEE_PHONE_PATTERN = /^\\d{6,20}$/;\n' + functions.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, context);
test('R企业租按平台处理，支持字典编码与显示名称', () => {
  assert.equal(context.calcChannelCategory('R企业租'), 'platform');
  assert.equal(context.calcChannelCategory('custom-r', { 'custom-r': 'R企业租' }), 'platform');
  assert.equal(context.calcChannelCategory('aRrz'), 'platform');
  assert.equal(context.calcChannelCategory('线下'), 'offline');
});
test('自提空收件资料可继续；寄送仍要求有效姓名电话和地址', () => {
  const empty = { consignee: '', consigneePhone: '', consigneeAddress: '' };
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: 'pickup' }), true);
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: '自提' }), true);
  assert.equal(context.hasCompleteOutboundDetails({ ...empty, shippingFee: 'prepaid' }), false);
  assert.equal(context.hasCompleteOutboundDetails({ consignee: '客户', consigneePhone: '13800138000', consigneeAddress: '地址', shippingFee: 'prepaid' }), true);
});
test('保存自提订单时清空历史收件资料，寄送订单保留并去除首尾空格', () => {
  const fields = {
    needsOutbound: true,
    consignee: ' 客户 ',
    consigneePhone: ' 13800138000 ',
    consigneeAddress: ' 地址 ',
    recipientProfileId: 'recipient-1',
  };
  assert.equal(
    JSON.stringify(context.getRecipientFieldsForSave({ ...fields, shippingFee: 'pickup' })),
    JSON.stringify({ consignee: '', consigneePhone: '', consigneeAddress: '', recipientProfileId: '' }),
  );
  assert.equal(
    JSON.stringify(context.getRecipientFieldsForSave({ ...fields, shippingFee: 'prepaid' })),
    JSON.stringify({ consignee: '客户', consigneePhone: '13800138000', consigneeAddress: '地址', recipientProfileId: 'recipient-1' }),
  );
});

test('订单总额不抵扣已付款，历史拆分、真实零元与缺失金额在界面和导出中可区分', () => {
  const load = (name, resolve) => {
    const code = ts.transpileModule(fs.readFileSync('src/utils/' + name + '.ts', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const api = {};
    new Function('exports', 'require', code)(api, resolve);
    return api;
  };
  const products = load('orderProducts');
  const XLSX = require('xlsx');
  let output;
  const excel = load('orderExcel', id => {
    if (id === 'xlsx') return { ...XLSX, writeFile: book => { output = book; } };
    if (id === './orderProducts') return products;
    if (id === '../data/dict') return { getProductLabel: s => s, getBrandLabel: s => s };
    throw Error(id);
  });
  const records = [
    { amount: 1000, paymentAccount: '未收款' },
    { amount: 1000, paymentSplits: [{ account: '现金', amount: 800 }] },
    { products: [{ amount: 800, paymentSplits: '[{"account":"现金","amount":800}]' }, { amount: 200, paymentAccount: '未收款' }] },
    { amount: 0 }, { productName: '缺失金额' }, { products: [{ amount: 0 }, {}] },
  ];
  assert.deepEqual(records.map(products.displayOrderAmount), ['¥1,000.00','¥1,000.00','¥1,000.00','¥0.00','—','—']);
  excel.exportOrderExcel(records);
  const [header, ...rows] = XLSX.utils.sheet_to_json(output.Sheets['订单明细'], { header: 1, defval: '' });
  assert.deepEqual(rows.map(row => row[header.indexOf('金额')]), [1000, 1000, 800, 200, 0, '', 0, '']);
});
