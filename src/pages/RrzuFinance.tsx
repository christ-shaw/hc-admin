import { formatCents as money } from '../utils/format';
import { useEffect, useState } from 'react';
import { CalendarDays, RefreshCw } from 'lucide-react';
import { callFunction } from '../lib/cloudbase';
import { beijingRange } from '../lib/zanchen';

type Scope = { id: string; label: string; detail: boolean; calculate: boolean };
type Day = {
  day: string;
  status: string;
  version: string | null;
  reviewVersion: string | null;
  net: number | null;
  reason?: string;
  updatedAt: number;
  rule?: string;
};
const cols = {
  inflow: '结算流入',
  refund: '租金退款',
  settled: '退款后结算额',
  share: '分账扣款',
  returned: '退回分账',
  netShare: '净分账支出',
  beforeCoupon: '不含券净额',
  coupon: '租金券',
  net: '含券净入账',
};
type Period = Record<keyof typeof cols, number> & {
  period: string;
  covered: number;
  pending: number;
  missing: number;
  review: number;
  ledgerCount: number;
  excludedCount: number;
  noPeriod: number;
};
type Summary = { total: Period; rows: Period[]; dates: Day[] };
type Selection = { day: string; version: string; review: boolean; source: 'ledger' | 'bill'; page: number };
type Line = {
  id: string;
  order: string | null;
  period: string | null;
  createdAt: string;
  description: string;
  account: string;
  amount: number;
  billId: string | null;
  problem: string[];
  kind: string;
  paid: number;
  billed: number;
  settlement: number | null;
  refunded: number;
  payStatus: string;
  refundStatus: string;
};
type Details = { rows: Line[]; page: number; pageSize: number; total: number };
const status: Record<string, string> = {
  missing: '未交付',
  pending: '待核算',
  retry: '等待重试',
  running: '核算中',
  review: '待核对',
  published: '已发布',
};
const reasons: Record<string, string> = {
  unknown: '未识别的交易说明',
  account: '未知账户',
  direction: '收支方向异常',
  pair: '流水配对异常',
  association: '订单或期次待核',
  CHANGED: '历史流水发生变化',
  CROSS_DAY: '跨日重复流水',
  INCOMPLETE: '采集凭据不完整',
  DIGEST: '分页校验失败',
  AMOUNT: '金额异常',
  STORAGE: '读写异常',
  TIMEOUT: '执行超时',
  GAP: '分页数量不符',
  ORDER: '关联订单不符',
};
const reason = (s: string) => reasons[s] || s;
const control = 'h-9 rounded-md border border-gray-300 bg-white px-3 text-sm';
const link = 'text-primary hover:underline disabled:opacity-50';
const cell = 'whitespace-nowrap px-3 py-3 text-left';
const numeric = 'whitespace-nowrap px-3 py-3 text-right tabular-nums';
const amount = (n: number | null) => (n == null ? '—' : money(n));
async function request<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await callFunction<{ success: boolean; data: T; errMsg?: string }>('rrzuFinance', {
    action,
    ...params,
  }).catch(() => null);
  if (!r?.success) throw Error(r?.errMsg || '暂时无法连接人人租财务服务');
  return r.data;
}

export function RrzuFinance() {
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [scope, setScope] = useState('');
  const [error, setError] = useState('');
  const [attempt, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    request<Scope[]>('scopes')
      .then((list) => {
        if (!live) return;
        if (!list.length) throw Error('没有授权的人人租商户');
        setScopes(list);
        setScope(list[0].id);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  const current = scopes.find((s) => s.id === scope);
  return (
    <div className="finance-report rrzu-finance space-y-3 text-sm text-ink tabular-nums">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">人人租收支</h1>
        {current && (
          <label>
            授权商户　
            <select className={control} value={scope} onChange={(e) => setScope(e.target.value)}>
              {scopes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {current ? (
        <Report key={scope} scope={current} />
      ) : error ? (
        <p role="alert">
          {error}{' '}
          <button
            className={link}
            onClick={() => {
              setError('');
              refresh((x) => x + 1);
            }}
          >
            重试
          </button>
        </p>
      ) : (
        <p>正在查询授权…</p>
      )}
    </div>
  );
}

function Report({ scope }: { scope: Scope }) {
  const [range, setRange] = useState(() => beijingRange('本月'));
  const [grain, setGrain] = useState('month');
  const [query, setQuery] = useState({ ...range, grain });
  const [result, setResult] = useState<Summary>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<Selection>();
  const [exceptions, setExceptions] = useState(false);
  const invalid =
    !range.start ||
    !range.end ||
    range.end < range.start ||
    Date.parse(range.end) - Date.parse(range.start) >= 366 * 86400000;
  const dirty = query.start !== range.start || query.end !== range.end || query.grain !== grain;
  function run(next = query) {
    setError('');
    select(undefined);
    setResult(undefined);
    setQuery({ ...next });
  }
  useEffect(() => {
    let live = true;
    request<Summary>('summary', { scope: scope.id, ...query })
      .then((data) => {
        if (live) setResult(data);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [scope.id, query]);
  async function retry(d: Day) {
    if (busy || !window.confirm(`确认重新核算 ${d.day} 的人人租账单吗？`)) return;
    setBusy(true);
    try {
      await request('retry', { scope: scope.id, day: d.day, updatedAt: d.updatedAt });
      run();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const total = result?.total;
  return (
    <>
      <form
        className="rrzu-range glass-card flex flex-wrap items-center gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid && !busy) run({ ...range, grain });
        }}
      >
        <CalendarDays size={18} className="text-muted" />
        <input
          className={control}
          aria-label="开始日期"
          type="date"
          value={range.start}
          onChange={(e) => setRange({ ...range, start: e.target.value })}
        />
        至
        <input
          className={control}
          aria-label="结束日期"
          type="date"
          value={range.end}
          onChange={(e) => setRange({ ...range, end: e.target.value })}
        />
        <select
          className={control}
          aria-label="汇总方式"
          value={grain}
          onChange={(e) => setGrain(e.target.value)}
        >
          <option value="month">按月</option>
          <option value="day">按日</option>
          <option value="range">区间合计</option>
        </select>
        <button
          disabled={invalid || busy}
          className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-white disabled:opacity-50"
        >
          <RefreshCw size={15} />
          {dirty ? '查询' : '刷新'}
        </button>
        {(['本月', '上月', '昨日'] as const).map((name) => (
          <button
            type="button"
            key={name}
            className={link}
            disabled={busy}
            onClick={() => {
              const next = beijingRange(name);
              setRange(next);
              run({ ...next, grain });
            }}
          >
            {name}
          </button>
        ))}
        {invalid && <span className="text-danger">请选择 366 天以内的有效日期区间</span>}
      </form>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {!result && !error && <p role="status">正在读取报表…</p>}
      {total && result && (
        <>
          <section className="glass-card overflow-hidden" aria-label="净入账汇总">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <div className="text-muted">
                  {query.start} 至 {query.end} · 含券净入账
                </div>
                <strong className={'text-2xl tabular-nums ' + (total.net < 0 ? 'text-danger' : 'text-primary')}>
                  {total.covered ? amount(total.net) : '—'}
                </strong>
              </div>
              <div className="text-muted">
                已发布 {total.covered} 天　待核对 {total.review} 天　处理中 {total.pending} 天　未交付{' '}
                {total.missing} 天
              </div>
            </div>
            <p className="px-4 pb-2 text-xs text-muted sm:hidden">左右滑动查看各项收支</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-canvas text-muted">
                  <tr>
                    <th className={cell}>期间</th>
                    <th className={numeric}>已发布天数</th>
                    {Object.values(cols).map((c) => (
                      <th key={c} className={numeric}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(query.grain === 'range' ? [total] : [...result.rows, total]).map((r) => (
                    <tr
                      key={r.period}
                      className={'border-t ' + (r === total ? 'bg-canvas font-semibold' : '')}
                    >
                      <td className={cell}>{r.period}</td>
                      <td className={numeric}>{r.covered}</td>
                      {(Object.keys(cols) as (keyof typeof cols)[]).map((k) => (
                        <td key={k} className={numeric + (k === 'net' ? (r.net < 0 ? ' font-semibold text-danger' : ' font-semibold text-primary') : '')}>
                          {r.covered ? amount(r[k]) : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="p-4 text-xs leading-6 text-muted">
              按北京时间收支生成日汇总，含券净入账 = 退款后结算额 − 净分账支出 +
              租金券。仅合计已发布版本，未交付日期显示为「—」。
              <br />
              已发布流水 {total.ledgerCount} 条，其中无期次 {total.noPeriod} 条，排除非租金流水{' '}
              {total.excludedCount} 条。租金账单仅供核对，不重复计入。
            </p>
          </section>
          <section className="glass-card overflow-hidden">
            <div className="flex justify-between gap-3 p-4">
              <h2 className="font-semibold">账日核对</h2>
              <label className="rrzu-exceptions inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={exceptions}
                  onChange={(e) => setExceptions(e.target.checked)}
                />{' '}
                只看待核对和重试
              </label>
            </div>
            <div className="max-h-80 overflow-auto">
              <table className="rrzu-days w-full">
                <thead className="sticky top-0 bg-canvas">
                  <tr>
                    {[
                      '账日',
                      '核算状态',
                      '已发布净额',
                      '规则版本',
                      '操作',
                    ].map((c) => (
                      <th key={c} className={c === '已发布净额' ? numeric : cell}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.dates
                    .filter((d) => !exceptions || ['retry', 'review'].includes(d.status))
                    .map((d) => (
                      <tr className="border-t" key={d.day}>
                        <td className={cell}>{d.day}</td>
                        <td className={cell + (d.status === 'review' ? ' text-amber-700' : '')}>
                          {status[d.status]} {d.reason && reason(d.reason)}
                          {d.version && d.status !== 'published' ? ' · 保留原版' : ''}
                        </td>
                        <td className={numeric + (d.net != null && d.net < 0 ? ' text-danger' : '')}><span className="text-muted sm:hidden">已发布净额　</span>{amount(d.net)}</td>
                        <td className={cell}><span className="text-muted sm:hidden">规则版本　</span>{d.rule || '—'}</td>
                        <td className={cell + ' space-x-3'}>
                          {scope.detail &&
                            [d.version, d.reviewVersion].map(
                              (v, i) =>
                                v && (
                                  <button
                                    key={v + i}
                                    className={link}
                                    onClick={() =>
                                      select({
                                        day: d.day,
                                        review: !!i,
                                        version: v,
                                        source: 'ledger',
                                        page: 1,
                                      })
                                    }
                                  >
                                    {i ? '待核明细' : '查看明细'}
                                  </button>
                                ),
                            )}
                          {scope.calculate && ['retry', 'review'].includes(d.status) && (
                            <button className={link} disabled={busy} onClick={() => retry(d)}>
                              重试核算
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {exceptions && !result.dates.some((d) => ['retry', 'review'].includes(d.status)) && (
              <p className="p-4 text-muted">没有待核对或重试的账日</p>
            )}
          </section>
          {selected && (
            <Detail key={JSON.stringify(selected)} scope={scope.id} selected={selected} select={select} />
          )}
        </>
      )}
    </>
  );
}

function Detail({
  scope,
  selected,
  select,
}: {
  scope: string;
  selected: Selection;
  select: (s?: Selection) => void;
}) {
  const { day, version, source, page, review } = selected;
  const [detail, setDetail] = useState<Details>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    request<Details>('details', { scope, day, version, source, page })
      .then((d) => {
        if (live) setDetail(d);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [scope, day, version, source, page]);
  const ledger = source === 'ledger';
  const isAmount = (i: number) => ledger ? i === 6 : i >= 3 && i <= 6;
  const columns = ledger
    ? ['生成时间', '收支 ID', '订单号', '期次', '账户', '交易说明', '收支金额', '关联账单 ID', '核对提示']
    : ['账单 ID', '订单号', '期次', '账单金额', '用户实付', '原结算', '累计退款', '支付状态', '退款状态'];
  return (
    <section
      className="glass-card overflow-hidden"
      ref={(el) => {
        if (el && !detail && !error) el.scrollIntoView({ block: 'nearest' });
      }}
    >
      <div className="flex flex-wrap items-center gap-4 p-4">
        <h2 className="font-semibold">
          {day} · {review ? '待核对' : '已发布'}
        </h2>
        {(['ledger', 'bill'] as const).map((k) => (
          <button
            key={k}
            className={link}
            aria-pressed={source === k}
            disabled={source === k}
            onClick={() => select({ ...selected, source: k, page: 1 })}
          >
            {k === 'ledger' ? '收支流水' : '租金账单'}
          </button>
        ))}
        <button className="ml-auto" onClick={() => select()}>
          关闭明细
        </button>
      </div>
      {!ledger && (
        <p className="px-4 pb-3 text-muted">关联订单的全部期次快照，可能包含未支付期次。累计退款仅供核对。</p>
      )}
      {error ? (
        <p role="alert" className="p-4 text-danger">
          {error}
        </p>
      ) : !detail ? (
        <p className="p-4">读取中…</p>
      ) : (
        <>
          <div className="overflow-auto">
            <table className="w-full">
              <thead className="bg-canvas">
                <tr>
                  {columns.map((c, i) => (
                    <th className={isAmount(i) ? numeric : cell} key={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.rows.map((r) => (
                  <tr key={r.id} className="border-t">
                    {(ledger
                      ? [
                          r.createdAt,
                          r.id,
                          r.order,
                          r.period,
                          r.account,
                          r.description,
                          amount(r.amount),
                          r.billId,
                          r.kind === 'excluded' ? '非租金，已排除' : r.problem.map(reason).join('、'),
                        ]
                      : [
                          r.id,
                          r.order,
                          r.period,
                          amount(r.billed),
                          amount(r.paid),
                          amount(r.settlement),
                          amount(r.refunded),
                          r.payStatus,
                          r.refundStatus,
                        ]
                    ).map((v, i) => (
                      <td key={i} className={isAmount(i) ? numeric : cell}>
                        {v || '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-4 p-4">
            共 {detail.total} 条 · 第 {page} 页
            <button
              disabled={page === 1}
              className={link}
              onClick={() => select({ ...selected, page: page - 1 })}
            >
              上一页
            </button>
            <button
              className={link}
              disabled={page * detail.pageSize >= detail.total}
              onClick={() => select({ ...selected, page: page + 1 })}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </section>
  );
}
