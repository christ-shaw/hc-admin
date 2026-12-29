'use strict';
const sdk = require('@cloudbase/node-sdk');
const { check } = require('./contract');
const { reportScopes, getRole } = require('./reader');
const { bound } = require('./offline');
const { adapter } = require('./storage');
const { summary } = require('./report');

const messages = {
  DISABLED: '跨平台收入查询尚未启用',
  DENIED: '未授权或不支持此报表操作',
  RANGE: '请选择有效的按日或按月区间，最多 366 天',
  STALE: '日报或明细版本不一致，请刷新后重试',
  AMOUNT: '日报金额校验未通过，请核对平台日报',
  DUPLICATE_DAY: '同一账日存在重复记录，请核对平台日报',
  HC_UNSTABLE: '线下订单正在变更，请稍后重试',
  HC_SCOPE: '线下渠道或订单范围异常，请检查设置',
  HC_CONFLICT: '同一 HC 订单在两个平台均已计入，请核对销售渠道和账日',
  READ: '收入数据暂时不可用，请稍后重试',
};

function binding(env) {
  check(
    env.MOBILE_INCOME_ENABLED === '1' &&
      env.SCF_NAMESPACE &&
      env.MOBILE_INCOME_ENV === env.SCF_NAMESPACE &&
      env.SCF_FUNCTIONNAME === 'mobileIncomeDashboard' &&
      env.TRIGGER_SRC !== 'timer',
    'DISABLED',
  );
  // Only the approved one-to-one mapping can read the global HC sales channel.
  const scopes = reportScopes(env);
  const scope = scopes.find(bound);
  const enabled = JSON.parse(env.ZANCHEN_FINANCE_V2_COMPANIES || '[]');
  const companies = JSON.parse(env.ZANCHEN_REPORT_SCOPES || '[]');
  check(
    scope &&
      scopes.filter((s) => s.companyId === scope.companyId).length === 1 &&
      Array.isArray(enabled) &&
      enabled.includes(scope.companyId) &&
      Array.isArray(companies) &&
      companies.filter((s) => s?.companyId === scope.companyId).length === 1,
    'DISABLED',
  );
  // Dashboard access is company-scoped and independent of the RRZU detail API.
  const company = companies.find((s) => s?.companyId === scope.companyId);
  return { scope, dashboardRoles: Array.isArray(company.roleIds) ? company.roleIds : [] };
}

exports.main = async (event) => {
  try {
    const { scope, dashboardRoles } = binding(process.env);
    check(event && ['scopes', 'summary'].includes(event.action), 'DENIED');
    const allowed = ['action', 'userInfo', 'tcbContext'];
    if (event.action === 'summary') allowed.push('companyId', 'start', 'end', 'granularity');
    check(
      Object.keys(event).every((k) => allowed.includes(k)),
      'DENIED',
    );

    const app = sdk.init({ env: process.env.SCF_NAMESPACE });
    const db = app.database();
    const assignment = await getRole(db, app.auth().getUserInfo());
    const role = assignment?.role;
    check(
      role && (role.actionPermissions.includes('*') ||
        (dashboardRoles.includes(assignment.roleId) &&
          Array.isArray(role.pagePermissions) &&
          role.pagePermissions.includes('/finance/mobile-income') &&
          role.actionPermissions.includes('mobileIncome:read'))),
      'DENIED',
    );
    if (event.action === 'scopes') return { success: true, data: { companies: [scope.companyId] } };
    check(event.companyId === scope.companyId, 'DENIED');
    const store = adapter(db, scope, event.start, event.end);
    return { success: true, data: await summary(store, scope, event) };
  } catch (e) {
    const code = Object.hasOwn(messages, e?.reason) ? e.reason : 'READ';
    return { success: false, code, errMsg: messages[code] };
  }
};
