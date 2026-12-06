// Available only on the two hc-admin production origins listed in the manifest.
window.addEventListener('hc-wallet-request', async event => {
  const {id, view, selectedDay, expectedCompany} = event.detail || {};
  if (typeof id !== 'string' || !['balance','movement'].includes(view)) return;
  window.dispatchEvent(new CustomEvent('hc-wallet-ready', {detail:id}));
  let result;
  try { result = await chrome.runtime.sendMessage({mode:'admin-wallet',view,selectedDay,expectedCompany}); }
  catch (error) { result = {error:error.message}; }
  window.dispatchEvent(new CustomEvent('hc-wallet-result',{detail:{id,...result}}));
});
