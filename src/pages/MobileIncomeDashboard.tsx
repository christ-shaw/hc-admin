import { useEffect, useState } from 'react';
import { FinanceDateFilter, useDateDraft } from '../components/FinanceFilters';
import type { FinanceRange, Preset } from '../lib/financeDates';
import { incomeFilterKey, initialIncomeFilter, saveIncomePreset, type IncomeMode } from '../lib/incomeFilters';
import { getCurrentPermissionUserPayload } from '../lib/cloudbase';
import { getIncomeScopes, queryMobileIncome, type IncomeQuery, type IncomeReport } from '../lib/mobileIncome';
import { IncomeResults, Status } from '../components/IncomeResults';
import { singleFinanceScope } from '../lib/financeScope';
import '../styles/mobile-income.css';

function Loading({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div
      className="glass-card flex flex-wrap items-center justify-center gap-3 p-10 text-muted"
      role={retry ? 'alert' : 'status'}
    >
      {message}
      {retry && (
        <button type="button" className="text-primary" onClick={retry}>
          重试
        </button>
      )}
    </div>
  );
}

type Scope = { companyId: string; userId: string };

function useIncomeFilter({ companyId, userId }: Scope, mode: IncomeMode) {
  const key = incomeFilterKey(userId, companyId, mode);
  const [initial] = useState(() => initialIncomeFilter(key, mode));
  const [fallback, setFallback] = useState(initial.fallback);
  const [query, setQuery] = useState<IncomeQuery>(() => ({
    companyId,
    granularity: mode === 'month' ? 'month' : 'day',
    ...initial.range,
  }));
  const dates = useDateDraft(query, initial.preset);

  function apply(range: FinanceRange, preset?: Preset | null) {
    // Refresh and retry use the applied dates without replacing a saved 本月 fallback.
    if (preset !== undefined) {
      saveIncomePreset(key, preset);
      setFallback(false);
    }
    setQuery({ ...query, ...range });
  }

  return { mode, query, dates, apply, options: initial.options, fallback };
}

// Share only pending requests, within this authorized dashboard instance.
function createLoader() {
  const pending = new Map<string, Promise<IncomeReport>>();
  return (query: IncomeQuery) => {
    const key = JSON.stringify([query.companyId, query.start, query.end, query.granularity]);
    const current = pending.get(key);
    if (current) return current;
    const request = queryMobileIncome(query).then((data) => {
      if (data.companyId !== query.companyId || data.start !== query.start ||
          data.end !== query.end || data.granularity !== query.granularity) {
        throw Error('返回的收入报表与查询条件不符，请重新查询');
      }
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

type PanelProps = {
  filter: ReturnType<typeof useIncomeFilter>;
  load: ReturnType<typeof createLoader>;
  onDenied: (message: string) => void;
  onGroup?: (grain: IncomeQuery['granularity']) => void;
};

function IncomePanel({ filter, load, onDenied, onGroup }: PanelProps) {
  const { query, dates, apply, options, mode, fallback } = filter;
  const overview = mode === 'overview';
  const title = overview ? '收入总览' : '收入趋势';
  const [response, setResponse] = useState<{ query: IncomeQuery; report?: IncomeReport; error?: string }>();
  useEffect(() => {
    let active = true;
    load(query).then(
      (report) => { if (active) setResponse({ query, report }); },
      (error) => {
        if (error.code === 'DENIED') onDenied(error.message);
        else if (active) setResponse({ query, error: error.message });
      },
    );
    return () => { active = false; };
  }, [query, load, onDenied]);

  const result = response?.query === query ? response : undefined;
  return (
    <section aria-label={title} className="mi-section space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2>{title}</h2>
        {onGroup && (
          <div role="group" aria-label="趋势和明细汇总方式" className="mi-grain">
            {(['day', 'month'] as const).map((grain) => (
              <button key={grain} type="button" aria-pressed={mode === grain} onClick={() => onGroup(grain)}>
                {grain === 'day' ? '按日' : '按月'}
              </button>
            ))}
          </div>
        )}
        <span className="text-muted">{query.start} 至 {query.end}</span>
        {result?.report && <Status state={result.report.total.combined.state} />}
      </div>
      <FinanceDateFilter query={query} dates={dates} onApply={apply} options={options}
        prefix={overview ? '总览' : '趋势'} />
      {fallback && (
        <p className="text-muted" role="status">本月暂无已结束的账日，暂时显示{dates.shortcut}。</p>
      )}
      {result?.error ? (
        <Loading message={result.error} retry={() => apply(query)} />
      ) : result?.report ? (
        <IncomeResults report={result.report} overview={overview} />
      ) : (
        <Loading message="正在读取收入数据…" />
      )}
    </section>
  );
}

function Dashboard({ scope, onDenied }: { scope: Scope; onDenied: (message: string) => void }) {
  const [load] = useState(createLoader);
  const [grain, setGrain] = useState<IncomeQuery['granularity']>('day');
  const overview = useIncomeFilter(scope, 'overview');
  const day = useIncomeFilter(scope, 'day');
  const month = useIncomeFilter(scope, 'month');
  return (
    <>
      <IncomePanel filter={overview} load={load} onDenied={onDenied} />
      <IncomePanel filter={grain === 'day' ? day : month} load={load} onDenied={onDenied} onGroup={setGrain} />
    </>
  );
}

export function MobileIncomeDashboard() {
  const [scope, setScope] = useState<Scope>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([getIncomeScopes(), getCurrentPermissionUserPayload().catch(() => null)])
      .then(([data, user]) => {
        if (active) setScope({
          companyId: singleFinanceScope(data.companies, id => id),
          userId: user?.id || user?.userId || user?.openid || '',
        });
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => { active = false; };
  }, [attempt]);
  return (
    <div className="mi-dashboard space-y-4 text-sm text-ink tabular-nums">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">收入看板</h1>
        <span className="text-muted">北京时间 · 人民币（元）</span>
      </header>
      {error ? (
        <Loading message={error} retry={() => {
          setScope(undefined);
          setError('');
          setAttempt((n) => n + 1);
        }} />
      ) : scope ? (
        <Dashboard scope={scope} onDenied={setError} />
      ) : (
        <Loading message="正在加载报表…" />
      )}
    </div>
  );
}
