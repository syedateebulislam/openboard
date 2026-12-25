import { createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '../templates/dashboard/src/index.css';
import { DashboardShell } from '../templates/dashboard/src/App';
import { DashboardHeader } from '../templates/dashboard/src/components/DashboardHeader';
import { ChartCard, MetricCard } from '../templates/dashboard/src/ui/SpecWidgets';
import type { Layout, model } from '../src/services/external/Renderer';

const data: ReturnType<typeof model> = JSON.parse(
  document.querySelector<HTMLTemplateElement>('#dashboard-model')!.content.textContent!,
);
function widget(node: Layout, key = 0): ReactNode {
  if (typeof node === 'string') return node;
  if (node.tag === 'Metrics')
    return (
      <div key={key} className={data.columns === 1 ? '' : 'grid-' + data.columns}>
        {data.metrics.map((metric, i) => (
          <MetricCard key={i} {...metric} />
        ))}
      </div>
    );
  if (node.tag === 'Charts')
    return (
      <div key={key} className={data.charts.length > 1 ? 'grid-2' : ''}>
        {data.charts.map((chart, i) => (
          <ChartCard key={i} {...chart} />
        ))}
      </div>
    );
  if (!['section', 'article', 'header', 'h2', 'h3', 'p', 'strong', 'em'].includes(node.tag))
    throw Error('Unsupported layout');
  return createElement(node.tag, { key }, node.children.map(widget));
}

function SpecTab() {
  return (
    <>
      <DashboardHeader title={data.title} rowCount={data.rowCount} generatedAt={data.generatedAt} />
      {data.filters.length > 0 && (
        <form
          className="card-header-row"
          style={{ justifyContent: 'flex-start', alignItems: 'end', marginBottom: '1.5rem' }}
        >
          {data.filters.map(({ field, selected, values }, i) => (
            <label key={i} className="kpi-label" style={{ minWidth: 0, maxWidth: '100%' }}>
              {field}
              <select
                name={'f' + i}
                className="input-field"
                defaultValue={selected}
                style={{ display: 'block', marginTop: 4 }}
              >
                <option value="">All</option>
                {values.map((v) => (
                  <option key={v} value={'=' + v}>
                    {v || '(blank)'}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <button className="btn-primary">Filter</button>
          {data.matching !== data.rowCount && (
            <>
              <a className="btn-ghost" href={'./' + data.selector}>
                Reset
              </a>
              <span role="status">{data.matching} matching rows</span>
            </>
          )}
        </form>
      )}
      {widget(data.layout)}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <DashboardShell
    items={data.tabs}
    selected={data.selector}
    navigate={(id) => location.assign('./' + encodeURIComponent(id))}
    renderTab={() => <SpecTab />}
  />,
);
