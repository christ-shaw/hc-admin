import { CHANNEL_TYPE_MAP } from '../data/dict';

/** 格式化日期 */
export function formatDate(dateStr: string | Date | { $date: string } | null, withTime: boolean | 'record' = true): string {
  if (!dateStr) return '-';

  const actualDateStr = typeof dateStr === 'object' && '$date' in dateStr ? dateStr.$date : dateStr;

  // 纯日期字符串（YYYY-MM-DD）直接返回，不经 Date 解析，避免浏览器时区偏移
  if (typeof actualDateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(actualDateStr)) {
    if (!withTime || withTime === 'record') return actualDateStr;
    return `${actualDateStr} 00:00`;
  }

  // 小程序的本地时间没有时区，直接保留登记时的时分秒。
  if (withTime === 'record' && typeof actualDateStr === 'string' &&
      /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(actualDateStr)) {
    return actualDateStr.replace('T', ' ');
  }

  const date = new Date(actualDateStr as string);
  if (isNaN(date.getTime())) return '-';

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  if (withTime) {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const time = `${hours}:${minutes}`;
    const seconds = withTime === 'record' ? `:${String(date.getSeconds()).padStart(2, '0')}` : '';
    return `${year}-${month}-${day} ${time}${seconds}`;
  }

  return `${year}-${month}-${day}`;
}

/** 提取日期字符串 YYYY-MM-DD */
export function extractDateString(dateInput: unknown): string | null {
  if (!dateInput) return null;

  const actualDateStr = typeof dateInput === 'object' && dateInput !== null && '$date' in dateInput
    ? (dateInput as { $date: string }).$date
    : dateInput;

  if (typeof actualDateStr === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(actualDateStr)) return actualDateStr;
    const match = actualDateStr.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }

  const date = new Date(actualDateStr as string);
  if (isNaN(date.getTime())) return null;

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 获取手机数量 */
export function getTotalQuantity(record: { phoneModels?: { quantity?: number }[] }): number {
  if (record.phoneModels && Array.isArray(record.phoneModels)) {
    return record.phoneModels.reduce((sum, item) => sum + (item.quantity || 0), 0);
  }
  return 0;
}

/** 出库记录展示收件人；历史/手工记录没有 consignee 时回退 customerName。 */
export function getOutboundRecipientName(record: { consignee?: string; customerName?: string }): string {
  return String(record.consignee || '').trim() || String(record.customerName || '').trim() || '-';
}

/** 获取渠道类型文本 */
export function getChannelTypeText(channelType: string | undefined): string {
  if (!channelType) return '-';
  return CHANNEL_TYPE_MAP[channelType] || CHANNEL_TYPE_MAP[channelType.toLowerCase()] || channelType;
}

const yuan = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function formatCNY(value: number) {
  if (!Number.isFinite(value)) return '—';
  return (value < 0 ? '-¥' : '¥') + yuan.format(Math.abs(value));
}

/** 金额字段以分存储时仅在展示层折算。 */
export function formatCents(cents: number | null | undefined) {
  return typeof cents === 'number' ? formatCNY(cents / 100) : '—';
}
