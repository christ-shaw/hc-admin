const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'cloud_functions');
const files = ['orderIngestion.js', 'orderPermission.js', 'repository.js', 'cluster.js', 'matcher.js', 'normalizers.js', 'errors.js', 'identityRevision.js'];
let changed = false;
for (const name of ['saveOrders', 'updateOrder', 'importOrderFromAssist', 'manageAfterSaleOrders']) {
  const directory = path.join(root, name, 'customer');
  if (!process.argv.includes('--check')) fs.mkdirSync(directory, { recursive: true });
  for (const file of [...files, ...(name === 'saveOrders' ? ['orderArchive.js', 'orderArchiveCheck.js', 'records.js'] : [])]) {
    const source = fs.readFileSync(path.join(root, 'manageCustomers', file), 'utf8');
    const target = path.join(directory, file);
    if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== source) {
      if (process.argv.includes('--check')) { console.error(`客户模块未同步: ${name}/customer/${file}`); changed = true; }
      else fs.writeFileSync(target, source);
    }
  }
}
// The cancellation preflight and all financial writers must use the same receipt rules.
const finance = fs.readFileSync(path.join(root, 'manageOrderCancellation', 'orderFinance.js'), 'utf8');
for (const name of ['saveOrders', 'updateOrder', 'importOrderFromAssist']) {
  const target = path.join(root, name, 'orderFinance.js');
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== finance) {
    if (process.argv.includes('--check')) { console.error(`收款规则未同步: ${name}`); changed = true; }
    else fs.writeFileSync(target, finance);
  }
}
if (changed) process.exitCode = 1;
