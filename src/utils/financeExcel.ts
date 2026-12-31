import * as XLSX from 'xlsx';
import { cols, reason } from '../lib/rrzu';
import { columns, detailStatus, displayTime, paymentChannel } from '../lib/zanchen';
import { describeQuery, type ExportRows, type FinanceQuery } from '../lib/financeExport';

type Cell = string | number | null;
type Row = Cell[];
const text = (value: string | number | null | undefined) => value == null ? '' : String(value);
function yuan(cents?: number | null) {
  if (cents == null) return null;
  if (!Number.isSafeInteger(cents)) throw new Error('金额格式异常，请重新查询');
  return cents / 100;
}

function append(book: XLSX.WorkBook, name: string, headers: string[], rows: Row[], options: {
  info?: Row[]; total?: Row;
} = {}) {
  const info = options.info ?? [];
  const content = [...info, headers, ...rows];
  if (options.total) content.push(options.total);
  if (!rows.length && !options.total) content.push(['暂无记录（0 条）']);
  if (content.length > 1048576) throw new Error(name + '超出 Excel 行数限制，请缩小查询范围');
  // Only primitives enter the sheet. External descriptions and identifiers stay literal text.
  const sheet = XLSX.utils.aoa_to_sheet(content);
  const widths = headers.map(() => 16);
  content.forEach((row, r) => row.forEach((value, c) => {
    if (typeof value === 'number') sheet[XLSX.utils.encode_cell({ r, c })].z = '#,##0.00';
    if (typeof value === 'string') {
      widths[c] = Math.max(widths[c], Math.min(48, value.replace(/[^\x00-\xff]/g, 'xx').length + 3));
    }
  }));
  sheet['!cols'] = widths.map(wch => ({ wch }));
  sheet['!autofilter'] = { ref: XLSX.utils.encode_range({
    s: { r: info.length, c: 0 }, e: { r: info.length + rows.length, c: headers.length - 1 },
  }) };
  XLSX.utils.book_append_sheet(book, sheet, name);
}

export function saveFinanceExcel(data: FinanceQuery, details?: ExportRows) {
  const q = describeQuery(data);
  const book = XLSX.utils.book_new();
  const info: Row[] = [
    [q.title, q.owner],
    ['统计期间', q.start + ' 至 ' + q.end, q.grouping],
    ['导出时间（北京时间）', displayTime(new Date().toISOString()), '金额单位（元）'],
    ['数据覆盖', q.coverage],
  ];
  for (let i = 0; i < q.missing.length; i += 3) info.push(['缺失日期', q.missing.slice(i, i + 3).join('、')]);
  for (const note of q.notes) info.push(['账日提示', note]);
  if (data.platform === 'rrzu') {
    const { rows, total } = data.report;
    const keys = Object.keys(cols) as (keyof typeof cols)[];
    const row = (r: typeof total) => [r.period, String(r.covered), ...keys.map(k => r.covered ? yuan(r[k]) : null)];
    append(book, '收支汇总', ['期间', '已发布天数', ...Object.values(cols)],
      q.grain === 'range' ? [row(total)] : rows.map(row), { info, total: q.grain === 'range' ? undefined : row(total) });
    if (details?.platform === 'rrzu') {
      append(book, '收支流水', ['账日','生成时间','收支 ID','订单号','期次','账户','交易说明','收支金额','关联账单 ID','核对提示'],
        details.ledger.map(r => [r.day,r.createdAt,text(r.id),text(r.order),text(r.period),r.account,r.description,
          yuan(r.amount),text(r.billId),r.kind === 'excluded' ? '非租金，已排除' : r.problem.map(reason).join('、')]));
      append(book, '分期账单', ['账日','账单 ID','订单号','期次','账单金额','用户实付','原结算','累计退款','支付状态','退款状态'],
        details.bill.map(r => [r.day,text(r.id),text(r.order),text(r.period),yuan(r.billed),yuan(r.paid),
          yuan(r.settlement),yuan(r.refunded),r.payStatus,r.refundStatus]),
        { info: [['仅供核对，同一账单可能出现在多个账日，不重复计入收入。']] });
    }
  } else {
    const { rows, total } = data.report;
    const row = (r: typeof total) => [r.period, ...columns.map(([key]) =>
      r.coveredDays && r[key] == null && (key === 'rentReceivedCents' || key === 'rentRefundCents')
        ? '未拆分' : yuan(r[key]))];
    append(book, '租金汇总', ['期间', ...columns.map(([, title]) => title)],
      q.grain === 'range' ? [row(total)] : rows.map(row), { info, total: q.grain === 'range' ? undefined : row(total) });
    if (details?.platform === 'zanchen') {
      append(book, '交易流水', ['交易时间','订单号','交易号','交易说明','支付渠道','交易金额','服务费用','计入情况'],
        details.trade.map(r => [r.tradeTime ? displayTime(r.tradeTime) : r.bizDate,text(r.orderNo),text(r.tradeNo),
          text(r.description),paymentChannel(r.channelType),yuan(r.amountCents),yuan(r.serviceFeeCents),detailStatus(r)]));
      append(book, '技术服务费', ['生成时间','订单号','对账单编号','交易说明','发生金额','计入情况'],
        details.bill.map(r => [r.generatedAt ? displayTime(r.generatedAt) : r.bizDate,text(r.orderNo),text(r.sourceId),
          text(r.description),yuan(r.amountCents),detailStatus(r)]));
      append(book, '线下订单', ['订单日期','订单序号','商户名称','货品名称','订单金额','计入情况'],
        details.hc.map(r => [r.bizDate,text(r.serialNumber),data.merchantName(r.salesChannel),text(r.productName),
          yuan(r.amountCents),detailStatus(r)]));
    }
  }
  const owner = q.owner.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  const dates = (q.start + '_' + q.end).replace(/-/g, '').replace('_', '-');
  XLSX.writeFile(book, [q.title, owner, dates, q.grouping, details ? '含明细' : '仅汇总'].join('_') + '.xlsx');
}
