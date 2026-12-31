import { useEffect, useState } from 'react';
import { FinanceDateFilter, useDateDraft } from '../components/FinanceFilters';
import { beijingRange } from '../lib/financeDates';
import { getIncomeScopes, queryMobileIncome, type IncomeQuery, type IncomeReport } from '../lib/mobileIncome';
import { IncomeResults } from '../components/IncomeResults';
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

function Report({ query, retry, onGroup }: {
  query: IncomeQuery;
  retry: () => void;
  onGroup: (granularity: IncomeQuery['granularity']) => void;
}) {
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
  return <IncomeResults report={report} onGroup={onGroup} />;
}

function Dashboard({ companyId }: { companyId: string }) {
  const [query, setQuery] = useState<IncomeQuery>(() => ({
    companyId,
    granularity: 'day',
    ...beijingRange('近7天'),
  }));
  const dates = useDateDraft(query);
  const [revision, setRevision] = useState(0);
  function run(next: IncomeQuery) {
    setQuery(next);
    setRevision((n) => n + 1);
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">收入看板</h1>
        <span className="text-muted">北京时间 · 人民币（元）</span>
      </header>
      <FinanceDateFilter query={query} dates={dates} onApply={(range) => run({ ...query, ...range })} />
      <Report
        key={revision}
        query={query}
        retry={() => setRevision((n) => n + 1)}
        onGroup={(granularity) => {
          if (granularity === query.granularity) return;
          run({ ...query, granularity });
        }}
      />
    </>
  );
}

export function MobileIncomeDashboard() {
  const [companyId, setCompanyId] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    getIncomeScopes()
      .then((data) => {
        if (active) setCompanyId(singleFinanceScope(data.companies, id => id));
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
      {companyId ? (
        <Dashboard companyId={companyId} />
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
            <Loading message="正在加载报表…" />
          )}
        </>
      )}
    </div>
  );
}
