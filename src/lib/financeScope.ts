// 没有范围选择器时，不能根据返回顺序猜测要查询的公司或商户。
export function singleFinanceScope<T>(scopes: T[], getId: (scope: T) => string): T {
  if (Array.isArray(scopes) && scopes.length === 0) {
    throw new Error('当前账号暂无此报表的查看权限');
  }
  if (Array.isArray(scopes) && scopes.length === 1 && scopes[0] != null) {
    const id = getId(scopes[0]);
    if (typeof id === 'string' && id.trim()) return scopes[0];
  }
  throw new Error('报表数据范围配置异常，请联系管理员');
}
