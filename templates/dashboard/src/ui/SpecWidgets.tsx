import { formatMetric } from './formatMetric';
import { BarChart, Bar, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export function MetricCard({ label, value }: { label: string; value: number }) {
  return (
    <article className="card kpi-card">
      <span className="kpi-label">{label}</span>
      <output className="kpi-value" style={{ overflowWrap: 'anywhere' }}>
        {formatMetric(value)}
      </output>
    </article>
  );
}

interface ChartProps {
  label: string;
  type: 'bar' | 'column';
  data: { name: string; value: number }[];
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const shorten = (s: string) => (s.length > 14 ? s.slice(0, 13) + '…' : s);
const axis = { stroke: 'var(--text-muted)', fontSize: 12, tickLine: false, axisLine: false };

export function ChartCard({ label, type, data }: ChartProps) {
  const horizontal = type === 'bar';
  const category = { ...axis, type: 'category' as const, dataKey: 'name', tickFormatter: shorten };
  const numeric = { ...axis, type: 'number' as const, tickFormatter: (v: number) => compact.format(v) };
  return (
    <section className="card" style={{ minWidth: 0 }}>
      <h3 className="card-title">{label}</h3>
      {!data.length ? (
        <p>No matching rows</p>
      ) : (
        <>
          <div className="chart-container" style={{ overflow: 'auto' }} aria-label={label}>
            <div
              style={{
                height: horizontal ? Math.max(280, data.length * 42) : 280,
                minWidth: horizontal ? 0 : data.length * 72,
              }}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data}
                  layout={horizontal ? 'vertical' : 'horizontal'}
                  margin={{ top: 12, right: 22, bottom: 8, left: 0 }}
                >
                  <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" />
                  {horizontal ? <XAxis {...numeric} /> : <XAxis {...category} minTickGap={14} />}
                  {horizontal ? <YAxis {...category} width={100} /> : <YAxis {...numeric} width={50} />}
                  <Tooltip
                    formatter={(value) => formatMetric(Number(value))}
                    cursor={{ fill: 'var(--accent-tint)' }}
                    contentStyle={{ background: 'var(--bg-card)', borderColor: 'var(--border)' }}
                    itemStyle={{ color: 'var(--text-primary)' }}
                  />
                  <Bar dataKey="value" name={label} maxBarSize={56} isAnimationActive={false}>
                    {data.map(({ value }, i) => (
                      <Cell key={i} fill={value < 0 ? 'var(--danger)' : 'var(--chart-1)'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          <details>
            <summary className="kpi-label" style={{ cursor: 'pointer' }}>
              View values
            </summary>
            <table className="data-table">
              <tbody>
                {data.map(({ name, value }, i) => (
                  <tr key={i}>
                    <th scope="row">{name}</th>
                    <td>{formatMetric(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
