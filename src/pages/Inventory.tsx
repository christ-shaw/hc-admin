import { useMemo, useRef, useState } from 'react';
import { Table, Button, Input, MessagePlugin } from 'tdesign-react';
import { Upload, RotateCcw, Download, Trash2, FileSpreadsheet, Search } from 'lucide-react';
import * as XLSX from 'xlsx';
import { PageHeader } from '../components/ui/PageHeader';

import { readInventory, TAB_KEYS, TAB_NAME_MAP, type WarehouseTabKey, type InventoryItem } from '../utils/inventoryWorkbook';
export type { InventoryItem } from '../utils/inventoryWorkbook';

export function Inventory() {
  const [inventoryData, setInventoryData] = useState<Record<WarehouseTabKey, InventoryItem[]>>({
    semiFinished: [],
    finished: [],
    repair: [],
  });
  const [activeTab, setActiveTab] = useState<WarehouseTabKey>('semiFinished');
  const [keyword, setKeyword] = useState('');
  const [fileName, setFileName] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const request = useRef(0);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [present, setPresent] = useState<WarehouseTabKey[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    const id = ++request.current;
    setReading(true);
    setError('');
    try {
      const bytes = await file.arrayBuffer();
      if (id !== request.current) return;
      const result = readInventory(XLSX.read(bytes, { type: 'array' }));
      setInventoryData(result.data);
      setFileName(file.name);
      setActiveTab(result.first);
      setPresent(result.present);
      setWarnings(result.warnings);
      setKeyword('');
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : '文件无法读取');
    } finally {
      if (id === request.current) setReading(false);
    }
  };

  /** 获取当前 tab 的数据（含关键词实时筛选） */
  const filteredData = useMemo(() => {
    const data = inventoryData[activeTab] || [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return data;
    return data.filter(
      item =>
        item.productCode.toLowerCase().includes(kw) ||
        item.productName.toLowerCase().includes(kw) ||
        item.specification.toLowerCase().includes(kw),
    );
  }, [activeTab, inventoryData, keyword]);

  const warehouseStats = useMemo(() => {
    return TAB_KEYS.map(key => {
      const list = inventoryData[key] || [];
      const totalCurrentStock = list.reduce((sum, item) => sum + (Number(item.currentStock) || 0), 0);
      return {
        key,
        name: TAB_NAME_MAP[key],
        rowCount: list.length,
        totalCurrentStock,
      };
    });
  }, [inventoryData]);

  const totalCount = useMemo(
    () => TAB_KEYS.reduce((sum, key) => sum + inventoryData[key].length, 0),
    [inventoryData],
  );

  /** 清空数据 */
  const handleClear = () => {
    ++request.current;
    setReading(false);
    setError('');
    setWarnings([]);
    setPresent([]);
    setActiveTab('semiFinished');
    setInventoryData({ semiFinished: [], finished: [], repair: [] });
    setFileName('');
    setKeyword('');
    MessagePlugin.success('已清空所有数据');
  };

  /** 导出当前 tab 筛选结果为 Excel */
  const handleExport = () => {
    if (filteredData.length === 0) {
      MessagePlugin.warning('当前仓库没有可导出的数据');
      return;
    }

    const exportData = filteredData.map(item => ({
      货品编号: item.productCode,
      货品名称: item.productName,
      规格: item.specification,
      原始库存: item.originalStock,
      现有库存: item.currentStock,
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, TAB_NAME_MAP[activeTab]);
    XLSX.writeFile(wb, `${TAB_NAME_MAP[activeTab]}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    MessagePlugin.success(`已导出 ${filteredData.length} 条${TAB_NAME_MAP[activeTab]}明细`);
  };

  const columns = [
    { colKey: 'productCode', title: '货品编号', width: 160, ellipsis: true },
    { colKey: 'productName', title: '货品名称', width: 220, ellipsis: true },
    { colKey: 'specification', title: '规格', width: 170, ellipsis: true },
    {
      colKey: 'originalStock', title: '原始库存', width: 110, align: 'right' as const,
      cell: ({ row }: { row: InventoryItem }) => (
        <span className={`tabular-nums ${row.originalStock < 0 ? 'text-[#AD3040] font-medium' : 'text-ink'}`}>
          {row.originalStock}{row.blanks.includes("原始库存") && "（补零）"}
        </span>
      ),
    },
    {
      colKey: 'currentStock', title: '现有库存', width: 110, align: 'right' as const,
      cell: ({ row }: { row: InventoryItem }) => {
        const cls = row.currentStock <= 0
          ? 'text-[#AD3040] font-semibold'
          : row.currentStock < row.originalStock * 0.2
            ? 'text-[#904507] font-semibold'
            : 'text-ink font-medium';
        const label = row.blanks.includes('现有库存') ? '补零' : row.currentStock < 0 ? '负库存' :
          row.currentStock === 0 ? '零库存' : row.currentStock < row.originalStock * 0.2 ? '低库存' : '';
        return <span className={`tabular-nums ${cls}`}>{row.currentStock} {label}</span>;
      },
    },
    {
      colKey: 'diff', title: '库存变动', width: 110, align: 'right' as const,
      cell: ({ row }: { row: InventoryItem }) => {
        const diff = row.currentStock - row.originalStock;
        if (diff > 0) return <span className="tabular-nums text-[#006747] font-medium">+{diff}</span>;
        if (diff < 0) return <span className="tabular-nums text-[#AD3040] font-medium">{diff}</span>;
        return <span className="tabular-nums text-muted">0</span>;
      },
    },
  ];

  const headerSummary = fileName
    ? `当前文件：${fileName} · 库存明细 ${totalCount} 条`
    : '导入 Excel 查看半成品库存、成品库存与维修仓明细';

  return (
    <div className="min-w-0 space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls"
        className="hidden"
        title="导入库存 Excel"
        aria-label="导入库存 Excel"
        onChange={handleFileUpload}
      />

      <PageHeader title="库存管理" summary={headerSummary}>
        <Button
          theme="primary"
          className="h-9 rounded-lg"
          icon={<Upload size={16} />}
          onClick={() => fileInputRef.current?.click()}
        >
          导入 Excel
        </Button>
        <Button
          variant="outline"
          className="h-9 rounded-lg"
          icon={<Download size={16} />}
          onClick={handleExport}
          disabled={filteredData.length === 0}
        >
          导出当前表
        </Button>
        <Button
          variant="outline"
          theme="danger"
          className="h-9 rounded-lg"
          icon={<Trash2 size={16} />}
          onClick={handleClear}
          disabled={!fileName && !reading}
        >
          清空数据
        </Button>
      </PageHeader>

      <div className="text-sm text-muted space-y-2">
        <p role="status">{reading ? '正在读取文件…' : '文件仅在本页处理，刷新或关闭后需重新导入。'}</p>
        {error && <p role="alert" className="text-red-800">导入失败，{error}{fileName && '。仍显示上次导入结果。'}</p>}
        {fileName && <p>已识别 {present.map(key => TAB_NAME_MAP[key]).join('、')}
          {present.length < TAB_KEYS.length && '。缺少 ' + TAB_KEYS.filter(key => !present.includes(key)).map(key => TAB_NAME_MAP[key]).join('、')}</p>}
        {!!warnings.length && <details className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
          <summary className="cursor-pointer">{warnings.length} 个库存单元格为空，已按 0 计入汇总与导出，展开核对位置</summary>
          <ul className="max-h-40 overflow-auto">{warnings.map(item => <li key={item}>{item}</li>)}</ul>
        </details>}
      </div>

      {/* 仓库汇总卡片（有数据时显示，支持点击切换仓库） */}
      {fileName && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {warehouseStats.map(({ key, name, rowCount, totalCurrentStock }) => {
            const isActive = activeTab === key;
            const iconStyle = key === 'semiFinished'
              ? 'bg-[#EBF2FF] text-primary'
              : key === 'finished'
                ? 'bg-[#E8F8F2] text-[#006747]'
                : 'bg-[#FFF3E8] text-[#904507]';
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                aria-pressed={isActive}
                className={`stat-card text-left transition-colors cursor-pointer ${
                  isActive
                    ? '!border-primary/60 !bg-[#F8FBFF]'
                    : 'hover:border-primary/30'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={`text-sm font-medium ${isActive ? 'text-primary' : 'text-muted'}`}>{name}</p>
                    <p className="mt-1.5 text-2xl font-bold tabular-nums text-ink">
                      {present.includes(key) ? rowCount : "—"}
                      <span className="ml-1 text-xs font-normal text-muted">条明细</span>
                    </p>
                    <p className="mt-1 text-xs tabular-nums text-muted">
                      {!present.includes(key) ? '未导入' : !rowCount ? '空表' : <>现有库存合计 <span className="font-semibold text-ink">{totalCurrentStock}</span> 台</>}
                    </p>
                  </div>
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconStyle}`}>
                    <FileSpreadsheet size={18} />
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* 一体化 Tab + 搜索 + 表格卡片 */}
      <section className="glass-card order-table order-filter-panel min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF0F2] px-4 py-3">
          <div role="tablist" aria-label="仓库分类" className="flex flex-wrap items-center gap-1.5">
            {warehouseStats.map(({ key, name, rowCount }) => {
              const isActive = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onKeyDown={event => {
                    const index = TAB_KEYS.indexOf(key);
                    const next = event.key === 'ArrowRight' ? (index + 1) % TAB_KEYS.length
                      : event.key === 'ArrowLeft' ? (index + TAB_KEYS.length - 1) % TAB_KEYS.length : -1;
                    if (next < 0) return;
                    event.preventDefault();
                    setActiveTab(TAB_KEYS[next]);
                    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next].focus();
                  }}
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#EBF2FF] font-medium text-primary'
                      : 'text-muted hover:bg-[#F7F8FA] hover:text-ink'
                  }`}
                >
                  <span>{name}</span>
                  <span className={`rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
                    isActive ? 'bg-white/80 text-primary' : 'bg-[#F0F1F3] text-muted'
                  }`}>
                    {present.includes(key) ? rowCount : "—"}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
            <div className="min-w-0 flex-1 sm:w-60 sm:flex-none">
              <Input
                clearable
                prefixIcon={<Search size={15} className="text-muted" />}
                placeholder="搜索编号 / 名称 / 规格"
                value={keyword}
                onChange={(val) => setKeyword(val as string)}
              />
            </div>
            <Button
              variant="outline"
              icon={<RotateCcw size={15} />}
              disabled={!keyword}
              onClick={() => setKeyword('')}
            >
              重置
            </Button>
          </div>
        </div>

        {!fileName ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#EBF2FF] text-primary flex items-center justify-center mb-3">
              <FileSpreadsheet size={24} />
            </div>
            <h2 className="text-base font-semibold text-ink">尚未导入库存文件</h2>
            <p className="mt-1.5 max-w-lg text-sm text-muted leading-6">
              支持导入包含「半成品库存」「成品库存」「维修仓」工作表的 Excel（.xlsx / .xls），
              表头列名为：货品编号、货品名称、规格、原始库存、现有库存。
            </p>
            <Button
              theme="primary"
              className="mt-4 h-9 rounded-lg"
              icon={<Upload size={16} />}
              onClick={() => fileInputRef.current?.click()}
            >
              选择 Excel 文件
            </Button>
          </div>
        ) : (
          <>
            <div className="min-w-0">
              <Table
                data={filteredData}
                columns={columns}
                size="small"
                rowKey="_id"
                tableLayout="fixed"
                hover
                stripe
                empty={!present.includes(activeTab) ? '本文件未包含该工作表' : !inventoryData[activeTab].length ? '该工作表没有明细' : keyword.trim() ? '未找到匹配的库存明细' : `${TAB_NAME_MAP[activeTab]}暂无明细`}
              />
            </div>
            {!!filteredData.length && <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-xs tabular-nums text-muted">
              <span>
                {TAB_NAME_MAP[activeTab]}：当前显示 <strong className="font-medium text-ink">{filteredData.length}</strong> 条明细
                {keyword.trim() ? `（筛选自本仓共 ${inventoryData[activeTab].length} 条）` : ''}
              </span>
              <span>
                当前列表现有库存合计 <strong className="font-medium text-ink">
                  {filteredData.reduce((sum, item) => sum + (Number(item.currentStock) || 0), 0)}
                </strong> 台
              </span>
            </footer>}
          </>
        )}
      </section>
    </div>
  );
}
