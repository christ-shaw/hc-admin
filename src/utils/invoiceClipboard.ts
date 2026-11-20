/** 从粘贴事件提取真实文件；优先使用 files，避免同一附件在 items 中重复添加。 */
export function getPastedFiles(data: Pick<DataTransfer, 'files' | 'items'>): File[] {
  const files = Array.from(data.files || []);
  if (files.length) return files;
  return Array.from(data.items || [])
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile())
    .filter((file): file is File => file !== null);
}

export function clipboardImageFile(blob: Blob, index: number): File {
  const subtype = blob.type.split('/')[1]?.split(';')[0] || 'png';
  const extension = subtype === 'jpeg' ? 'jpg' : subtype === 'svg+xml' ? 'svg' : subtype;
  return new File([blob], `粘贴截图-${Date.now()}-${index + 1}.${extension}`, { type: blob.type || 'image/png' });
}
