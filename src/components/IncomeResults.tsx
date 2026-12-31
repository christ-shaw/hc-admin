import { formatCents as money } from '../utils/format';
import { useState } from 'react';
import { AlertCircle, ChevronDown, CircleDollarSign, Landmark, ReceiptText, Wallet } from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  Rectangle,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { IncomeMetrics, IncomePeriod, IncomeReport, IncomeState } from '../lib/mobileIncome';

const platforms = [
  { key: 'zanchen', label: '赞晨', color: '#2563eb' },
  { key: 'rrzu', label: '人人租', color: '#0d9986' },
] as const;
const labels = { complete: '已确认', partial: '不完整', missing: '缺报', review: '待核' };
const income = (m: IncomeMetrics) => (m.state === 'complete' ? m.actualRentCents : m.knownNetCents);
// The HC reader can return zero candidates even if neither platform has reported.
const offline = (m: IncomeMetrics) => (m.knownNetCents == null ? null : m.offlineRentCents);
const interval = (p: IncomePeriod) => (p.start === p.end ? p.start : p.start + ' 至 ' + p.end);

function Status({ state }: { state: IncomeState }) {
  return <span className={'mi-status mi-' + state}>{labels[state]}</span>;
}
function Net({ value }: { value: IncomeMetrics }) {
  const n = income(value);
  return (
    <span className={n !== null && n < 0 ? 'text-danger' : ''}>
      {n !== null && value.state !== 'complete' && <small className="mr-1 text-amber-800">暂计</small>}
      {money(n)}
    </span>
  );
}

function Overview({ total }: { total: IncomePeriod }) {
  const m = total.combined;
  const cards = [
    {
      title: m.state === 'complete' ? '合并实收' : income(m) == null ? '合并收入' : '合并收入（暂计）',
      amount: income(m),
      icon: Wallet,
      description: '已确认 ' + m.completeDays + ' / ' + total.days + ' 天',
    },
    {
      title: '线上净收入',
      amount: m.onlineNetCents,
      icon: CircleDollarSign,
      description: '线上租金 ' + money(m.onlineRentCents),
    },
    {
      title: '线下租金',
      amount: offline(m),
      icon: Landmark,
      description: offline(m) == null ? '暂无可确认数据' : '计入 HC 订单 ' + m.includedCount + ' 笔',
    },
    {
      title: '平台成本',
      amount: m.costCents,
      icon: ReceiptText,
      description: m.costCents == null ? '暂无成本数据' : '已从线上租金中扣除',
    },
  ];
  return (
    <section className="mi-cards" aria-label="收入总览">
      {cards.map(({ title, amount, icon: Icon, description }) => (
        <div key={title} className="glass-card mi-card">
          <div className="flex items-center justify-between">
            {title}
            <Icon size={19} aria-hidden />
          </div>
          <strong>{money(amount)}</strong>
          <div className="text-xs">{description}</div>
        </div>
      ))}
    </section>
  );
}

function reason(d: IncomeReport['dates'][number]['rrzu']) {
  if (['pending', 'running', 'retry'].includes(d.status)) return d.published ? '重算中' : '核算中';
  if (d.state === 'review') return '待核';
  if (!d.published) return d.state === 'partial' ? '仅有线下租金' : '缺少日报';
  return labels[d.state];
}

function Coverage({ report }: { report: IncomeReport }) {
  const m = report.total.combined;
  if (m.state === 'complete') return null;
  const issues = report.dates.filter((d) => d.state !== 'complete');
  return (
    <details className="mi-alert">
      <summary>
        <AlertCircle size={16} aria-hidden />
        <span>
          {[
            m.reviewDays && m.reviewDays + ' 天待核',
            m.partialDays && m.partialDays + ' 天数据不完整',
            m.missingDays && m.missingDays + ' 天缺报',
          ]
            .filter(Boolean)
            .join('，')}
          。仅汇总已知金额，缺报不计为零。
        </span>
        <span className="ml-auto whitespace-nowrap">查看日期</span>
        <ChevronDown size={15} aria-hidden />
      </summary>
      {m.overlapCount > 0 && (
        <p className="mb-2">
          疑似线上线下重复 {m.overlapCount} 笔，共 {money(m.overlapCents)}，仍包含在暂计收入中。
        </p>
      )}
      <div className="max-h-56 overflow-auto">
        <table className="w-full text-left">
          <thead>
            <tr>
              <th>账日</th>
              <th>赞晨</th>
              <th>人人租</th>
            </tr>
          </thead>
          <tbody>
            {issues.map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                <td>{reason(d.zanchen)}</td>
                <td>{reason(d.rrzu)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function IncomeBar({
  x = 0,
  y = 0,
  width = 0,
  height,
  fill,
  value,
}: {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  value?: number | null;
}) {
  if (value == null) return null;
  if (value === 0)
    return (
      <circle
        className="mi-zero"
        cx={x + width / 2}
        cy={y}
        r={3}
        fill="white"
        stroke={fill}
        strokeWidth={2}
      />
    );
  return <Rectangle x={x} y={y} width={width} height={height} fill={fill} radius={[3, 3, 0, 0]} />;
}

type ResultsProps = {
  report: IncomeReport;
  onGroup: (granularity: IncomeReport['granularity']) => void;
};

function Trend({ report, onGroup }: ResultsProps) {
  const daily = report.granularity === 'day';
  const data = report.rows.map((p) => ({
    period: p.period,
    zanchen: income(p.zanchen),
    rrzu: income(p.rrzu),
  }));
  const hasAmounts = data.some((d) => d.rrzu !== null || d.zanchen !== null);
  const dense = data.length > 31;
  const showYear = !daily || report.start.slice(0, 4) !== report.end.slice(0, 4);
  return (
    <section className="glass-card mi-panel" aria-label="收入趋势">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2>收入趋势</h2>
          <div role="group" aria-label="趋势和明细汇总方式" className="mi-grain">
            {(['day', 'month'] as const).map((grain) => (
              <button
                key={grain}
                type="button"
                aria-pressed={report.granularity === grain}
                onClick={() => onGroup(grain)}
              >
                {grain === 'day' ? '按日' : '按月'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-4 text-xs text-muted">
          {platforms.map((p) => (
            <span key={p.key}>
              <i className="mi-dot" style={{ background: p.color }} />
              {p.label}
            </span>
          ))}
        </div>
      </div>
      <div className="mt-4 h-[218px]">
        {hasAmounts ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barGap={3}>
              <CartesianGrid vertical={false} stroke="#e4e9f2" strokeDasharray="4 4" />
              <XAxis
                dataKey="period"
                axisLine={false}
                tickLine={false}
                minTickGap={12}
                tickMargin={9}
                tick={{ fontSize: 11, fill: '#596579' }}
                tickFormatter={(v) => (showYear ? v : v.slice(5).replace('-', '/'))}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#596579' }}
                axisLine={false}
                tickLine={false}
                width={60}
                tickFormatter={(n) =>
                  Math.abs(n) >= 1000000
                    ? +(n / 1000000).toFixed(2) + '万'
                    : (n / 100).toLocaleString('zh-CN')
                }
              />
              <ReferenceLine y={0} stroke="#d6ddea" />
              <Tooltip
                cursor={{ fill: '#f0f5fc' }}
                filterNull={false}
                content={({ active, label }) => {
                  const row = report.rows.find((p) => p.period === label);
                  if (!active || !row) return null;
                  return (
                    <div className="glass-card space-y-2 p-3 text-xs shadow-md">
                      <b>{interval(row)}</b>
                      {platforms.map((p) => (
                        <div key={p.key} className="flex justify-between gap-5">
                          <span>
                            <i className="mi-dot" style={{ background: p.color }} />
                            {p.label}
                          </span>
                          <Net value={row[p.key]} />
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
              {platforms.map((p) =>
                dense ? (
                  <Line
                    key={p.key}
                    dataKey={p.key}
                    stroke={p.color}
                    strokeWidth={2}
                    dot={{ r: 1.6, fill: p.color }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ) : (
                  <Bar
                    key={p.key}
                    dataKey={p.key}
                    fill={p.color}
                    maxBarSize={36}
                    shape={<IncomeBar />}
                    isAnimationActive={false}
                  />
                ),
              )}
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <p className="grid h-full place-items-center text-muted">所选期间暂无收入数据</p>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">
        收入 = 线上净收入 + 线下租金
        {hasAmounts && report.total.combined.state !== 'complete' ? '，含暂计金额' : ''}
        {!dense && data.some((d) => d.zanchen === 0 || d.rrzu === 0) && ' · 空心圆表示零收入'}
      </p>
    </section>
  );
}

function Comparison({ total }: { total: IncomePeriod }) {
  const metrics = [
    ['线上租金', 'onlineRentCents'],
    ['平台成本', 'costCents'],
    ['线上净收入', 'onlineNetCents'],
    ['线下租金', 'offlineRentCents'],
  ] as const;
  return (
    <section className="glass-card mi-panel" aria-label="平台对比">
      <h2>平台对比</h2>
      <table className="mi-comparison">
        <thead>
          <tr>
            <th>收入构成</th>
            {platforms.map((p) => (
              <th key={p.key}>
                <i className="mi-dot" style={{ background: p.color }} />
                {p.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {metrics.map(([name, field]) => (
            <tr key={field}>
              <th scope="row">{name}</th>
              {platforms.map((p) => (
                <td key={p.key}>
                  {money(field === 'offlineRentCents' ? offline(total[p.key]) : total[p.key][field])}
                </td>
              ))}
            </tr>
          ))}
          <tr className="mi-total">
            <th scope="row">收入合计</th>
            {platforms.map((p) => (
              <td key={p.key}>
                <Net value={total[p.key]} />
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">已确认天数</th>
            {platforms.map((p) => (
              <td key={p.key}>
                {total[p.key].completeDays} / {total.days}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function PeriodTable({ report }: { report: IncomeReport }) {
  const [onlyIssues, setOnlyIssues] = useState(false);
  const daily = report.granularity === 'day';
  const rows = report.rows.filter((d) => !onlyIssues || d.combined.state !== 'complete').reverse();
  return (
    <section className="glass-card overflow-hidden" aria-label="分期统计">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
        <h2>
          {daily ? '按日统计' : '按月统计'}
          <span className="ml-3 text-xs font-normal text-muted">
            共 {rows.length} {daily ? '天' : '个月'}
          </span>
        </h2>
        {report.total.combined.state !== 'complete' && (
          <label className="flex items-center gap-2 text-muted">
            <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
            仅看未确认
          </label>
        )}
      </div>
      <div className="max-h-[520px] overflow-auto">
        <table className="mi-periods">
          <thead>
            <tr>
              <th>{daily ? '账日' : '月份'}</th>
              <th>合并收入</th>
              <th>状态</th>
              <th>赞晨收入</th>
              <th>人人租收入</th>
              <th>线上净收入</th>
              <th>线下租金</th>
              <th>平台成本</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.period}>
                <th scope="row">
                  {p.period}
                  {!daily && (
                    <span className="block text-xs text-muted">
                      {p.start.slice(5)} 至 {p.end.slice(5)}
                    </span>
                  )}
                </th>
                <td className="font-semibold text-primary">
                  <Net value={p.combined} />
                </td>
                <td>
                  <Status state={p.combined.state} />
                  {!daily && (
                    <span className="block text-xs text-muted">
                      {p.combined.completeDays}/{p.days} 天已确认
                    </span>
                  )}
                </td>
                {platforms.map(({ key }) => (
                  <td key={key}>
                    <Net value={p[key]} />
                  </td>
                ))}
                <td>{money(p.combined.onlineNetCents)}</td>
                <td>{money(offline(p.combined))}</td>
                <td>{money(p.combined.costCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function IncomeResults({ report, onGroup }: ResultsProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h2>收入总览</h2>
        <span className="text-muted">{interval(report.total)}</span>
        <Status state={report.total.combined.state} />
      </div>
      <Overview total={report.total} />
      <Coverage report={report} />
      <div className="mi-panels">
        <Trend report={report} onGroup={onGroup} />
        <Comparison total={report.total} />
      </div>
      <PeriodTable report={report} />
    </>
  );
}
