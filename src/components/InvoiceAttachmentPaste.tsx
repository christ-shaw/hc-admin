import { useEffect, useRef, useState } from 'react';
import { Button, MessagePlugin } from 'tdesign-react';
import { ClipboardPaste } from 'lucide-react';
import { getPastedFiles, clipboardImageFile } from '../utils/invoiceClipboard';

/** 使用与文件选择相同的待上传列表，粘贴后由用户统一提交。 */
export function InvoiceAttachmentPaste({ onFiles, acceptFile, rejectionMessage }: { onFiles: (files: File[]) => void; acceptFile?: (file: File) => boolean; rejectionMessage?: string }) {
  const area = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [reading, setReading] = useState(false);
  function append(files: File[]) {
    if (!files.length) return;
    const accepted = acceptFile ? files.filter(acceptFile) : files;
    if (accepted.length < files.length) MessagePlugin.warning(rejectionMessage || '部分文件格式不支持');
    if (!accepted.length) return;
    onFiles(accepted);
    MessagePlugin.success(`已添加 ${accepted.length} 个粘贴附件`);
  }
  async function readImages() {
    area.current?.focus();
    if (!navigator.clipboard?.read) {
      MessagePlugin.info('请在此区域按 Ctrl+V 或 ⌘+V 粘贴截图或文件');
      return;
    }
    setReading(true);
    try {
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const item of items) {
        // 同一个截图可能同时提供多个格式，只取一种，避免重复附件。
        const type = item.types.find(type => type.startsWith('image/'));
        if (type) files.push(clipboardImageFile(await item.getType(type), files.length));
      }
      if (!mounted.current) return;
      if (files.length) append(files);
      else MessagePlugin.info('剪贴板中没有图片。复制的文件请在此区域按 Ctrl+V 或 ⌘+V 粘贴，或使用选择附件');
    } catch {
      if (!mounted.current) return;
      MessagePlugin.info('未能读取剪贴板，请在此区域按 Ctrl+V 或 ⌘+V 粘贴，或使用选择附件');
    } finally {
      if (mounted.current) setReading(false);
    }
  }
  return <div
    ref={area}
    tabIndex={0}
    role="group"
    aria-label="粘贴发票附件"
    className="mt-3 rounded-lg border border-dashed border-blue-200 bg-blue-50/40 p-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
    onClick={event => { if (!(event.target as HTMLElement).closest('button')) area.current?.focus(); }}
    onPaste={event => {
      const files = getPastedFiles(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      append(files);
    }}
  >
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="small" icon={<ClipboardPaste size={15} />} loading={reading} onClick={() => void readImages()}>粘贴截图</Button>
      <span className="text-xs text-gray-500">点击此区域后按 Ctrl+V / ⌘+V，支持粘贴截图或剪贴板中的文件</span>
    </div>
    <p className="mt-2 text-xs text-gray-400">粘贴后加入下方附件列表，提交时统一上传；纯文字不会作为附件添加。</p>
  </div>;
}
