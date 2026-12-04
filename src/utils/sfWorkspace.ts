/** The shared entry does not grant either tab's business permissions. */
export function getSfWorkspaceAccess(pages: string[], actions: string[]) {
  return {
    orders: pages.includes('/orders'),
    direct: actions.includes('*') || (pages.includes('/direct-shipping') && actions.includes('directSf:read')),
  };
}
