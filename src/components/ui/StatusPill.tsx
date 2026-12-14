// 状态胶囊配色（取自设计稿 Records Redesign）
const STATUS_PILL_COLORS: Record<'success' | 'warning' | 'danger' | 'info' | 'default', { fg: string; bg: string }> = {
  success: { fg: '#006747', bg: '#E8F8F2' },
  warning: { fg: '#904507', bg: '#FFF3E8' },
  danger: { fg: '#AD3040', bg: '#FDECEC' },
  info: { fg: '#0052D9', bg: '#EBF2FF' },
  default: { fg: '#596579', bg: '#F0F1F3' },
};

/** 圆点胶囊状态标签（设计稿样式：圆角胶囊 + currentColor 圆点） */
export function StatusPill({ theme, label }: { theme: 'success' | 'warning' | 'danger' | 'info' | 'default'; label: string }) {
  const colors = STATUS_PILL_COLORS[theme];
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap"
      style={{ backgroundColor: colors.bg, color: colors.fg }}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />
      {label}
    </span>
  );
}
