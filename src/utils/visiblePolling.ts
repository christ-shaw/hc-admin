/** 首次可见和重新回到前台时立即刷新，后台不保留定时器。 */
export function startVisiblePolling(refresh: () => void, interval = 60_000) {
  let timer: number | undefined;
  function stop() {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
  }
  function sync() {
    stop();
    if (document.hidden) return;
    refresh();
    timer = window.setInterval(refresh, interval);
  }
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    stop();
    document.removeEventListener('visibilitychange', sync);
  };
}
