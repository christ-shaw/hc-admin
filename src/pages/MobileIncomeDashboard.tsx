import { useEffect, useState } from 'react';
import { Building2, RefreshCw, Search } from 'lucide-react';
import { getIncomeScopes, queryMobileIncome, type IncomeQuery, type IncomeReport } from '../lib/mobileIncome';
import { IncomeResults } from '../components/IncomeResults';
import '../styles/mobile-income.css';

type Range = Pick<IncomeQuery, 'start' | 'end'>;
const presets = ['昨日', '近7天', '近30天', '本月', '上月', '近3个月'] as const;
type Preset = (typeof presets)[number];

// Do all calendar arithmetic on Beijing date labels, independent of the browser's time zone.
function rangeFor(preset: Preset): Range {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const day = (from: string, offset: number) =>
    new Date(Date.parse(from) + offset * 86400000).toISOString().slice(0, 10);
  const first = today.slice(0, 7) + '-01';
  const yesterday = day(today, -1);
  if (preset === '本月') return { start: first, end: yesterday };
  if (preset === '上月') {
    const end = day(first, -1);
    return { start: end.slice(0, 7) + '-01', end };
  }
  if (preset === '近3个月') {
    const start = new Date(yesterday.slice(0, 7) + '-01');
    start.setUTCMonth(start.getUTCMonth() - 2);
    return { start: start.toISOString().slice(0, 10), end: yesterday };
  }
  const days = { 昨日: 1, 近7天: 7, 近30天: 30 }[preset];
  return { start: day(today, -days), end: yesterday };
}

function validRange({ start, end }: Range) {
  return (
    [start, end].every(
      (d) =>
        /^20\d\d-\d\d-\d\d$/.test(d) &&
        Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().slice(0, 10) === d,
    ) &&
    start <= end &&
    Date.parse(end) - Date.parse(start) < 366 * 86400000
  );
}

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

function Report({ query, retry }: { query: IncomeQuery; retry: () => void }) {
  const [report, setReport] = useState<IncomeReport>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    queryMobileIncome(query)
      .then((data) => {
        if (!active) return;
        if (
          data.companyId !== query.companyId ||
          data.start !== query.start ||
          data.end !== query.end ||
          data.granularity !== query.granularity
        ) {
          throw Error('返回的收入报表与查询条件不符，请重新查询');
        }
        setReport(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [query]);
  if (error) return <Loading message={error} retry={retry} />;
  if (!report) return <Loading message="正在读取收入数据…" />;
  return <IncomeResults report={report} />;
}

function Dashboard({ companies }: { companies: string[] }) {
  const [query, setQuery] = useState<IncomeQuery>(() => ({
    companyId: companies[0],
    granularity: 'day',
    ...rangeFor('近7天'),
  }));
  const [draft, setDraft] = useState<Range>({ start: query.start, end: query.end });
  const [revision, setRevision] = useState(0);
  const dirty = draft.start !== query.start || draft.end !== query.end;
  const valid = validRange(draft);
  function run(next: IncomeQuery) {
    setDraft({ start: next.start, end: next.end });
    setQuery(next);
    setRevision((n) => n + 1);
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">收入看板</h1>
        <div className="flex flex-wrap items-center gap-2 text-muted">
          <Building2 size={16} aria-hidden />
          {companies.length === 1 ? (
            query.companyId
          ) : (
            <select
              aria-label="授权公司"
              value={query.companyId}
              onChange={(e) => run({ ...query, companyId: e.target.value })}
            >
              {companies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          )}
          <span className="ml-1 border-l border-line pl-3">北京时间 · 人民币（元）</span>
        </div>
      </header>
      <form
        className="glass-card mi-filter"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) run({ ...query, ...draft });
        }}
      >
        <div role="group" aria-label="汇总方式" className="mi-grain">
          {(['day', 'month'] as const).map((g) => (
            <button
              type="button"
              key={g}
              aria-pressed={query.granularity === g}
              disabled={!valid}
              onClick={() => run({ ...query, ...draft, granularity: g })}
            >
              {g === 'day' ? '按日' : '按月'}
            </button>
          ))}
        </div>
        <div role="group" aria-label="快捷日期" className="mi-shortcuts">
          {presets.map((name) => {
            const range = rangeFor(name);
            return (
              <button
                key={name}
                type="button"
                disabled={range.start > range.end}
                title={name === '本月' ? '本月截至昨日' : undefined}
                aria-pressed={draft.start === range.start && draft.end === range.end}
                onClick={() => run({ ...query, ...range })}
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
            required
            value={draft.start}
            onChange={(e) => setDraft({ ...draft, start: e.target.value })}
          />
          <span className="text-muted">至</span>
          <input
            aria-label="结束日期"
            type="date"
            required
            value={draft.end}
            onChange={(e) => setDraft({ ...draft, end: e.target.value })}
          />
          <button disabled={!valid} className="mi-submit">
            {dirty ? <Search size={15} /> : <RefreshCw size={15} />}
            {dirty ? '查询' : '刷新'}
          </button>
        </div>
        {!valid && (
          <p className="w-full text-danger" role="alert">
            请选择有效的日期范围，起止日合计最多 366 天。
          </p>
        )}
        {dirty && valid && (
          <p className="w-full text-muted" role="status">
            日期已修改，点击查询后更新下方报表。
          </p>
        )}
      </form>
      <Report key={revision} query={query} retry={() => run(query)} />
    </>
  );
}

export function MobileIncomeDashboard() {
  const [companies, setCompanies] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    getIncomeScopes()
      .then((data) => {
        if (!data.companies.length) throw Error('当前账号没有可查询的公司');
        if (active) setCompanies(data.companies);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  return (
    <div className="mi-dashboard space-y-4 text-sm text-ink tabular-nums">
      {companies.length ? (
        <Dashboard companies={companies} />
      ) : (
        <>
          <h1 className="text-2xl font-semibold">收入看板</h1>
          {error ? (
            <Loading
              message={error}
              retry={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            />
          ) : (
            <Loading message="正在查询授权…" />
          )}
        </>
      )}
    </div>
  );
}
