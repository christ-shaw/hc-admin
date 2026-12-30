import { PageHeader } from '../components/ui/PageHeader';
import { useState } from 'react';
import { Button, Table, Loading } from 'tdesign-react';
import { Search } from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { useStats } from '../hooks/useStats';
import { ModelStatsItem } from '../types';

export function RentalTrends() {
  const { loading, fetchStatsData } = useStats();
  const [failed, setFailed] = useState(false);
  const [chartData, setChartData] = useState<Array<Record<string, unknown>>>([]);

  const handleLoadChart = async () => {
    const data = await fetchStatsData(7);
    setFailed(!data);
    if (data) {
      setChartData(data.dates.map((date, i) => ({
        date,
        入库记录: data.inboundCounts[i],
        入库手机: data.inboundPhones[i],
        出库记录: data.outboundCounts[i],
        出库手机: data.outboundPhones[i],
      })));
    }
  };

  return (
    <div className="glass-card space-y-3 p-4 tabular-nums">
      <PageHeader title="租赁趋势" summary="近 7 天 · 手机数量（台）与记录数（条）">
        <Button theme="primary" icon={<Search size={16} />} onClick={handleLoadChart} loading={loading}>
          加载趋势
        </Button>
      </PageHeader>

      {failed && <p role="alert" className="text-danger">趋势加载失败，请重新加载。{chartData.length > 0 && '下方为上次结果。'}</p>}
      {chartData.length > 0 ? (
        <ResponsiveContainer width="100%" height={340}>
          <LineChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="date" fontSize={12} />
            <YAxis fontSize={12} />
            <Tooltip />
            <Legend />
            <Line type="monotone" dataKey="入库手机" stroke="#059669" strokeWidth={2} dot={{ r: 4 }} />
            <Line type="monotone" dataKey="出库手机" stroke="#DC2626" strokeWidth={2} dot={{ r: 4 }} />
            <Line type="monotone" dataKey="入库记录" stroke="#2563EB" strokeWidth={2} strokeDasharray="5 5" />
            <Line type="monotone" dataKey="出库记录" stroke="#D97706" strokeWidth={2} strokeDasharray="5 5" />
          </LineChart>
        </ResponsiveContainer>
      ) : (
        <div className="flex items-center justify-center h-[300px] text-slate-500">
          {loading ? '正在加载趋势…' : '点击「加载趋势」查看近 7 天数据'}
        </div>
      )}
    </div>
  );
}

export function ModelStats() {
  const { loading, fetchModelStats, modelStats } = useStats();
  const [failed, setFailed] = useState(false);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof fetchModelStats>>>(null);
  const resultDate = summary?.date;
  const [statsDate, setStatsDate] = useState('');

  const handleModelStats = async () => {
    if (!statsDate || loading) return;
    setFailed(false);
    const result = await fetchModelStats(statsDate);
    setFailed(!result);
    if (result) setSummary(result);
  };

  const modelColumns = [
    { colKey: 'model', title: '手机型号', ellipsis: true },
    { colKey: 'inbound', title: '入库数量', align: 'right' as const, width: 100, cell: ({ row }: { row: ModelStatsItem }) => (
      <span className="text-success font-medium">{row.inbound}</span>
    )},
    { colKey: 'outbound', title: '出库数量', align: 'right' as const, width: 100, cell: ({ row }: { row: ModelStatsItem }) => (
      <span className="text-danger font-medium">{row.outbound}</span>
    )},
    { colKey: 'change', title: '变动', align: 'right' as const, width: 80, cell: ({ row }: { row: ModelStatsItem }) => (
      <span className={row.change > 0 ? 'text-success' : row.change < 0 ? 'text-danger' : 'text-slate-500'}>
        {row.change > 0 ? '+' : ''}{row.change}
      </span>
    )},
    { colKey: 'inboundOrders', title: '入库订单', align: 'right' as const, width: 100 },
    { colKey: 'outboundOrders', title: '出库订单', align: 'right' as const, width: 100 },
  ];

  return (
    <div className="glass-card space-y-3 p-4 tabular-nums">
      <PageHeader title="手机型号统计" summary="数量（台）· 订单（单）">
        <input
          type="date" aria-label="统计日期"
          className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-primary"
          value={statsDate}
          onChange={(e) => setStatsDate(e.target.value)}
        />
        <Button theme="primary" disabled={!statsDate} onClick={handleModelStats} loading={loading}>查询</Button>
      </PageHeader>

      {failed && <p role="alert" className="text-danger">查询失败，请重试。</p>}
      {resultDate && <p className="text-sm text-muted">结果日期 · {resultDate}</p>}
      {loading ? (
        <div className="flex justify-center py-8"><Loading /></div>
      ) : modelStats && modelStats.length > 0 ? (
        <Table data={modelStats} columns={modelColumns} rowKey="model" stripe hover />
      ) : failed ? null : (
        <p className="text-center text-slate-500 py-8">{resultDate ? '当日无记录' : '请选择日期查询'}</p>
      )}

      {/* 订单数统计 */}
      {!loading && summary && (
        <div className="mt-6 grid grid-cols-2 gap-4">
          <div className="bg-success/5 rounded-xl p-4 text-center">
            <p className="text-sm text-gray-500">入库订单数</p>
            <p className="text-2xl font-bold text-success mt-1">{summary.totalInboundOrders}</p>
          </div>
          <div className="bg-danger/5 rounded-xl p-4 text-center">
            <p className="text-sm text-gray-500">出库订单数</p>
            <p className="text-2xl font-bold text-danger mt-1">{summary.totalOutboundOrders}</p>
          </div>
        </div>
      )}
    </div>
  );
}
