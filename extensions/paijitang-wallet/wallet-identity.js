// Runs in the extension's isolated world in the wallet's top-level document.
globalThis.readWalletCompany = function readWalletCompany() {
  const greeting = /^你好[，,]/u;
  const nodes = document.evaluate(
    '//text()[starts-with(normalize-space(.),"你好，") or starts-with(normalize-space(.),"你好,")]',
    document.body, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
  const names = new Set();
  for (let i=0; i<nodes.snapshotLength; i++) {
    const element = nodes.snapshotItem(i).parentElement;
    if (!element?.getClientRects().length) continue;
    // Only read the greeting and its immediate wrapper (some pages use a
    // separate span for the name). Never search subsequent lines of the page.
    for (const block of [element, element.parentElement]) {
      if (!block || block===document.body || block===document.documentElement) break;
      const text = block.innerText?.trim() || '';
      if (!greeting.test(text)) break;
      const name = text.replace(greeting, '').trim();
      if (!name) continue;
      if (!/[\r\n\t/／]/u.test(name) && !/^(财务资金|交易账单|资金管理)$/u.test(name) &&
          (!/[\r\n]/u.test(text) || /(?:公司|企业|商行|经营部|工作室|合作社|商店|中心|厂)[）)]?$/u.test(name))) names.add(name);
      break;
    }
  }
  return names.size===1 ? [...names][0] : '';
};
