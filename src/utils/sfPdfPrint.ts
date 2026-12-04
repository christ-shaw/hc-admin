/** Shared browser printing for order waybills and independent direct shipments. */
export async function printSfPdf<T extends { pdfBase64?: string; mimeType?: string }>(
  requestPdf: () => Promise<T>,
  preparedWindow?: Window | null,
): Promise<T> {
  // Open synchronously from the click, before making a network request.
  const printWindow = preparedWindow || window.open('', '_blank');
  if (!printWindow) throw new Error('浏览器已拦截打印窗口，请允许本站弹出窗口后重试');
  let pdfUrl = '';
  try {
    printWindow.document.title = '正在生成顺丰丰密面单';
    printWindow.document.body.innerHTML = '<p style="font:14px sans-serif;padding:24px;color:#4b5563">正在生成顺丰丰密面单，请稍候…</p>';
    const result = await requestPdf();
    if (!result.pdfBase64) throw new Error('顺丰未返回面单 PDF');
    if (printWindow.closed) throw new Error('打印窗口已关闭，请重新点击打印');
    const binary = window.atob(result.pdfBase64);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    pdfUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    printWindow.addEventListener('load', () => {
      window.setTimeout(() => {
        try { printWindow.focus(); printWindow.print(); } catch { /* PDF remains available for manual printing. */ }
      }, 500);
    }, { once: true });
    printWindow.location.replace(pdfUrl);
    window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 5 * 60 * 1000);
    return result;
  } catch (error) {
    printWindow.close();
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    throw error;
  }
}
