import { useEffect, useState } from 'react';
import { Button, Dialog, Input, MessagePlugin } from 'tdesign-react';
import { ChevronLeft, ChevronRight, FileDown } from 'lucide-react';

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getDefaultDateRange() {
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 183);
  return { startDate: formatLocalDate(start), endDate: formatLocalDate(today) };
}

export interface ExportFilterSummaryItem {
  label: string;
  value: string;
}

export function RecordExportDialog({
  visible,
  recordLabel,
  exporting,
  personFilterLabel = '姓名',
  initialPersonName = '',
  initialStartDate = '',
  initialEndDate = '',
  extraFilterSummary = [],
  onClose,
  onExport,
}: {
  visible: boolean;
  recordLabel: '入库记录' | '出库记录';
  exporting: boolean;
  personFilterLabel?: string;
  initialPersonName?: string;
  initialStartDate?: string;
  initialEndDate?: string;
  extraFilterSummary?: ExportFilterSummaryItem[];
  onClose: () => void;
  onExport: (startDate: string, endDate: string, personName: string) => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [personName, setPersonName] = useState('');

  useEffect(() => {
    if (!visible) return;
    setStep(1);
    const trimmedStart = initialStartDate.trim();
    const trimmedEnd = initialEndDate.trim();
    if (!trimmedStart && !trimmedEnd) {
      const range = getDefaultDateRange();
      setStartDate(range.startDate);
      setEndDate(range.endDate);
    } else {
      setStartDate(trimmedStart);
      setEndDate(trimmedEnd);
    }
    setPersonName(initialPersonName.trim());
  }, [initialEndDate, initialPersonName, initialStartDate, visible]);

  const validateDateRange = (): string | null => {
    if (!startDate && endDate) return '请补齐开始日期';
    if (startDate && !endDate) return '请补齐结束日期';
    if (!startDate || !endDate) return '请选择完整的日期范围';
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (start > end) return '开始日期不能晚于结束日期';
    return null;
  };

  const handleNext = () => {
    const error = validateDateRange();
    if (error) {
      MessagePlugin.warning(error);
      return;
    }
    setStep(2);
  };

  const setQuickRange = (days: number) => {
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - days);
    setStartDate(formatLocalDate(start));
    setEndDate(formatLocalDate(today));
  };

  const hasSingleEndDate = (!!startDate && !endDate) || (!startDate && !!endDate);

  return (
    <Dialog
      className="order-form-dialog"
      header={`导出${recordLabel}`}
      visible={visible}
      onClose={() => { if (!exporting) onClose(); }}
      closeOnEscKeydown={!exporting}
      closeOnOverlayClick={!exporting}
      closeBtn={!exporting}
      width="560px"
      footer={null}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-center gap-0 mb-2">
          {[1, 2].map(item => (
            <div key={item} className="flex items-center">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                item <= step ? 'bg-primary text-white' : 'bg-[#EEF0F2] text-muted'
              }`}>
                {item < step ? '✓' : item}
              </div>
              {item < 2 && <div className={`w-20 h-0.5 mx-1 ${item < step ? 'bg-primary' : 'bg-[#E7EAF0]'}`} />}
            </div>
          ))}
        </div>
        <div className="text-center text-xs text-muted mb-4">
          {step === 1 ? '选择日期范围与人员条件' : '确认导出信息'}
        </div>

        {step === 1 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">可自选开始和结束日期，导出范围包含首尾两天；此处修改仅对本次导出生效。</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-muted mb-1">
                  开始日期 <span className="text-[#AD3040]">*</span>
                </label>
                <input
                  type="date"
                  className="order-basic-date-input w-full px-3 border border-gray-300 rounded-lg text-sm tabular-nums focus:outline-none focus:border-primary"
                  value={startDate}
                  onChange={event => setStartDate(event.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">
                  结束日期 <span className="text-[#AD3040]">*</span>
                </label>
                <input
                  type="date"
                  className="order-basic-date-input w-full px-3 border border-gray-300 rounded-lg text-sm tabular-nums focus:outline-none focus:border-primary"
                  value={endDate}
                  onChange={event => setEndDate(event.target.value)}
                />
              </div>
            </div>
            {hasSingleEndDate && (
              <p className="text-xs text-[#904507]">已带入列表中的单端日期，请补齐另一端日期后再继续。</p>
            )}
            <div>
              <label className="block text-xs font-medium text-muted mb-1">{personFilterLabel}（可选）</label>
              <Input
                clearable
                value={personName}
                onChange={value => setPersonName(String(value))}
                placeholder={`输入${personFilterLabel}，支持部分名称`}
              />
              <p className="mt-1 text-xs text-muted">留空时导出日期范围内的全部{personFilterLabel}记录。</p>
            </div>
            <div className="flex gap-2 flex-wrap">
              {[{ label: '近 1 个月', days: 30 }, { label: '近 3 个月', days: 90 }, { label: '近半年', days: 183 }].map(option => (
                <Button key={option.days} size="small" variant="outline" onClick={() => setQuickRange(option.days)}>
                  {option.label}
                </Button>
              ))}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">请确认本次导出条件，系统将导出全部匹配页的记录。</p>
            <div className="rounded-xl border border-[#DCE8FF] bg-[#F5F9FF] p-4 text-sm space-y-1">
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted shrink-0">数据类型</span>
                <span className="font-medium text-ink text-right">{recordLabel}</span>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted shrink-0">日期范围</span>
                <span className="font-medium tabular-nums text-ink text-right">{startDate} 至 {endDate}</span>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted shrink-0">{personFilterLabel}</span>
                <span className="font-medium text-ink text-right">{personName.trim() || '全部'}</span>
              </div>
              {extraFilterSummary.map(item => (
                <div key={item.label} className="flex justify-between gap-4 py-1">
                  <span className="text-muted shrink-0">{item.label}</span>
                  <span className="font-medium text-ink text-right break-all">{item.value}</span>
                </div>
              ))}
              <div className="flex justify-between gap-4 py-1 border-t border-[#DCE8FF] pt-2 mt-1">
                <span className="text-muted shrink-0">文件格式</span>
                <span className="font-medium text-ink text-right">Excel（.xlsx）</span>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-4 border-t border-[#EEF0F2]">
          <div>
            {step === 2 && (
              <Button variant="outline" icon={<ChevronLeft size={14} />} disabled={exporting} onClick={() => setStep(1)}>上一步</Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={exporting} onClick={onClose}>取消</Button>
            {step === 1 ? (
              <Button theme="primary" icon={<ChevronRight size={14} />} onClick={handleNext}>下一步</Button>
            ) : (
              <Button theme="primary" icon={<FileDown size={14} />} loading={exporting}
                disabled={exporting} onClick={() => onExport(startDate, endDate, personName.trim())}>
                导出 Excel
              </Button>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
