import { useState, type ReactNode } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { beijingRange, presets, validRange, type FinanceGrain, type FinanceRange, type Preset } from '../lib/financeDates';
import '../styles/finance-filters.css';

export function useDateDraft({ start, end }: FinanceRange) {
  const [draft, setDraft] = useState({ start, end });
  return { draft, setDraft, dirty: draft.start !== start || draft.end !== end };
}

export function FinanceDateFilter({ query, dates, onApply, busy = false, children }: {
  query: FinanceRange;
  dates: ReturnType<typeof useDateDraft>;
  onApply: (range: FinanceRange) => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  const { draft, setDraft, dirty } = dates;
  const [shortcut, setShortcut] = useState<Preset | null>('近7天');
  const valid = validRange(draft);
  return (
    <form
      className="glass-card mi-filter"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || busy) return;
        if (dirty) setShortcut(null);
        onApply(draft);
      }}
    >
      <div role="group" aria-label="快捷日期" className="mi-shortcuts">
        {presets.map((name) => {
          const range = beijingRange(name);
          return (
            <button
              key={name}
              type="button"
              disabled={busy || range.start > range.end}
              title={name === '本月' ? '本月截至昨日' : undefined}
              aria-pressed={shortcut === name && draft.start === range.start && draft.end === range.end}
              onClick={() => {
                const next = beijingRange(name);
                if (!validRange(next)) return;
                setShortcut(name);
                setDraft(next);
                onApply(next);
              }}
            >
              {name}
            </button>
          );
        })}
      </div>
      <div className="mi-range">
        <input
          aria-label="开始日期"
          type="date"
          disabled={busy}
          required
          value={draft.start}
          onChange={(e) => setDraft({ ...draft, start: e.target.value })}
        />
        <span className="text-muted">至</span>
        <input
          aria-label="结束日期"
          type="date"
          disabled={busy}
          required
          value={draft.end}
          onChange={(e) => setDraft({ ...draft, end: e.target.value })}
        />
        <button disabled={busy || !valid} className="mi-submit">
          {dirty ? <Search size={15} /> : <RefreshCw size={15} />}
          {dirty ? '查询' : '刷新'}
        </button>
        {children}
      </div>
      {!valid && (
        <p className="w-full text-danger" role="alert">
          请选择有效的日期范围，起止日合计最多 366 天。
        </p>
      )}
      {dirty && (
        <p className="w-full text-muted" role="status">
          {valid ? '日期已修改，请点击查询。' : ''}上次查询为 {query.start} 至 {query.end}
        </p>
      )}
    </form>
  );
}

const groups = { day: '按日', month: '按月', range: '区间合计' };

export function RentGrouping({ value, onChange, busy }: {
  value: FinanceGrain;
  onChange: (value: FinanceGrain) => void;
  busy?: boolean;
}) {
  return (
    <div role="group" aria-label="汇总方式" className="mi-grain">
      {(Object.keys(groups) as FinanceGrain[]).map((key) => (
        <button
          key={key}
          type="button"
          disabled={busy}
          aria-pressed={key === value}
          onClick={() => { if (key !== value) onChange(key); }}
        >
          {groups[key]}
        </button>
      ))}
    </div>
  );
}
