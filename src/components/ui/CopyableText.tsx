import { Copy } from 'lucide-react';
import { MessagePlugin } from 'tdesign-react';

export function CopyableText({ value, label }: { value?: string; label: string }) {
  if (!value) return <span className="text-muted">—</span>;
  return <button type="button" className="hc-copy" title={`复制${label} · ${value}`} aria-label={`复制${label} ${value}`}
    onClick={async event => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(value);
        MessagePlugin.success(`${label}已复制`);
      } catch {
        MessagePlugin.warning('复制失败，请选中编号手动复制');
      }
    }}>
    <span>{value}</span><Copy size={12} aria-hidden />
  </button>;
}
