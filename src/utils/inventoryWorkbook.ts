import * as XLSX from 'xlsx';

export const TAB_NAME_MAP = {
  semiFinished: '半成品库存',
  finished: '成品库存',
  repair: '维修仓',
} as const;
export type WarehouseTabKey = keyof typeof TAB_NAME_MAP;
export const TAB_KEYS = Object.keys(TAB_NAME_MAP) as WarehouseTabKey[];
const columns = ['货品编号', '货品名称', '规格', '原始库存', '现有库存'] as const;
export interface InventoryItem {
  _id: string;
  productCode: string;
  productName: string;
  specification: string;
  originalStock: number;
  currentStock: number;
  blanks: string[];
}

export function readInventory(workbook: XLSX.WorkBook) {
  const data: Record<WarehouseTabKey, InventoryItem[]> = { semiFinished: [], finished: [], repair: [] };
  const present: WarehouseTabKey[] = [];
  const warnings: string[] = [];
  for (const key of TAB_KEYS) {
    const name = TAB_NAME_MAP[key];
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    present.push(key);
    const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, raw: true });
    const header = (rows[0] || []).map(value => String(value ?? '').trim());
    const indices = columns.map(label => {
      const index = header.indexOf(label);
      if (index < 0 || header.lastIndexOf(label) !== index) {
        throw new Error(name + ' 第 ' + (range.s.r + 1) + ' 行' + (index < 0 ? '缺少' : '重复') + '列「' + label + '」');
      }
      return index;
    });
    rows.forEach((row, offset) => {
      if (!offset) return;
      const value = (i: number) => String(row[indices[i]] ?? '').trim();
      if (!value(0) && !value(1)) return;
      const rowNumber = range.s.r + offset + 1;
      const codeCell = sheet[XLSX.utils.encode_cell({ r: rowNumber - 1, c: range.s.c + indices[0] })];
      const rawCode = row[indices[0]];
      if (typeof rawCode === 'number' && (!Number.isSafeInteger(rawCode) || Math.abs(rawCode) >= 1e15)) {
        throw new Error(`${name} 第 ${rowNumber} 行的货品编号可能丢失精度，请将该列设为文本后重新填入原始编号`);
      }
      // Retain Excel's zero padding without adopting scientific notation or rounding the stock columns.
      const formatted = typeof rawCode === 'number' ? XLSX.utils.format_cell(codeCell) : '';
      const productCode = /^0\d+$/.test(formatted) && Number(formatted) === rawCode ? formatted : value(0);
      const blanks: string[] = [];
      const stock = (i: 3 | 4) => {
        const cell = XLSX.utils.encode_cell({ r: rowNumber - 1, c: range.s.c + indices[i] });
        const position = name + ' 第 ' + rowNumber + ' 行 · ' + columns[i] + '（' + cell + '）';
        const raw = row[indices[i]];
        if (sheet[cell]?.t === 'e' || (sheet[cell]?.f && raw == null)) throw new Error(position + ' 公式结果无效');
        if (!value(i)) {
          blanks.push(columns[i]);
          warnings.push(position);
          return 0;
        }
        if (!['string', 'number'].includes(typeof raw) || !Number.isFinite(Number(raw))) {
          throw new Error(position + ' 不是有效数字');
        }
        return Number(raw);
      };
      data[key].push({ _id: key + '-' + rowNumber, productCode, productName: value(1),
        specification: value(2), originalStock: stock(3), currentStock: stock(4), blanks });
    });
  }
  if (!present.length) throw new Error('未找到半成品库存、成品库存或维修仓工作表');
  const first = present.find(key => data[key].length) || present[0];
  return { data, first, present, warnings };
}
