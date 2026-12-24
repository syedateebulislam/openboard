import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseExpression } from '@babel/parser';
import { z } from 'zod';
import type { ParsedData } from '../data/DataParserService.js';

const label = z.string().trim().min(1).max(100);
const metric = z.object({ label, field: label, op: z.enum(['count', 'sum', 'mean', 'min', 'max']) }).strict();
export const specSchema = z
  .object({
    version: z.literal(1),
    kpis: z.array(metric).min(1).max(12),
    charts: z
      .array(metric.extend({ groupBy: label, type: z.enum(['bar', 'column']) }))
      .min(1)
      .max(8),
    filters: z.array(label).max(6),
    columns: z.number().int().min(1).max(4),
    layoutTsx: z.string().max(4096).optional(),
  })
  .strict();
export type Spec = z.infer<typeof specSchema>;
type Rows = ParsedData['rows'];
export type View = { title: string; selector: string; rows: Rows; spec: Spec };
export const tags = ['section', 'article', 'header', 'h2', 'h3', 'p', 'strong', 'em', 'Metrics', 'Charts'];

export function profile({ headers, rows }: ParsedData) {
  if (!rows.length || !headers.length || headers.length > 200)
    throw Error('Expected 1–200 columns and at least one row');
  return headers.map((name) => {
    if (
      !/^[\p{L}\p{N} _.-]{1,100}$/u.test(name) ||
      name.trim() !== name ||
      /password|token|secret|api.?key|authorization|__proto__|constructor/i.test(name)
    )
      throw Error('Rename sensitive or unsupported headers before preparing');
    let numeric = true,
      present = 0;
    for (const row of rows) {
      const value = row[name];
      if (value == null || value === '') continue;
      if (typeof value === 'object' && !(value instanceof Date)) throw Error('Use flat records');
      present++;
      if (!Number.isFinite(value)) numeric = false;
    }
    return { name, type: numeric && present ? 'number' : 'text', missing: rows.length - present };
  });
}

export function validate(spec: Spec, fields: ReturnType<typeof profile>) {
  for (const field of [...spec.filters, ...spec.charts.map((c) => c.groupBy)])
    if (!fields.some((f) => f.name === field)) throw Error('Unknown grouping or filter column: ' + field);
  for (const m of [...spec.kpis, ...spec.charts]) {
    const f = fields.find((f) => f.name === m.field);
    if (!f || (m.op !== 'count' && f.type !== 'number'))
      throw Error('Invalid column for ' + m.op + ': ' + m.field);
  }
}

function aggregate(rows: Rows, m: Spec['kpis'][number]) {
  if (m.op === 'count') return rows.length;
  let total = 0,
    count = 0,
    min = Infinity,
    max = -Infinity;
  for (const row of rows) {
    const n = row[m.field];
    if (typeof n !== 'number') continue;
    total += n;
    count++;
    min = Math.min(min, n);
    max = Math.max(max, n);
  }
  if (!count) return 0;
  const result = { sum: total, mean: total / count, min, max }[m.op];
  if (!Number.isFinite(result)) throw Error('Numeric overflow');
  return result;
}

// Interpret a closed JSX grammar. No source is compiled into JavaScript or HTML.
function layout(source: string, metrics: React.ReactElement, charts: React.ReactElement) {
  const root = parseExpression(source, { plugins: ['jsx', 'typescript'] });
  const seen = new Set<string>();
  function visit(node: typeof root | { type: string }, depth: number, key: number): React.ReactNode {
    if (depth > 16) throw Error('Layout too deep');
    if (node.type === 'JSXText' && 'value' in node) return String(node.value);
    if (node.type !== 'JSXElement' || !('openingElement' in node))
      throw Error('Expected static JSX without expressions');
    const el = node.openingElement;
    if (
      el.name.type !== 'JSXIdentifier' ||
      !tags.includes(el.name.name) ||
      el.attributes.length ||
      el.typeParameters
    )
      throw Error('Unsupported element or attributes');
    const tag = el.name.name;
    if (tag === 'Charts' || tag === 'Metrics') {
      if (!el.selfClosing || seen.has(tag)) throw Error('Use each slot once, self closing');
      seen.add(tag);
      return React.cloneElement(tag === 'Charts' ? charts : metrics, { key });
    }
    return React.createElement(
      tag,
      { key },
      node.children.map((child, i) => visit(child, depth + 1, i)),
    );
  }
  const result = visit(root, 0, 0);
  if (seen.size !== 2) throw Error('Include <Metrics/> and <Charts/>');
  return result;
}

const css = `
body{font:16px system-ui;background:#f2f5fa;color:#192944;margin:4vw auto;max-width:1100px;padding:1rem}
nav,form{display:flex;gap:1rem;flex-wrap:wrap}a{color:#164db3}a[aria-current]{font-weight:bold}
select,button{padding:.55rem;border:1px solid #697591;border-radius:.5rem;background:white}
.grid{display:grid;gap:1rem;margin:1rem 0}
article,figure{background:white;padding:1.4rem;margin:0;border-radius:1rem;overflow-wrap:anywhere}
output{display:block;font:bold 2rem system-ui}svg{display:block;width:100%;height:130px}
.bars{display:flex;align-items:end;gap:.6rem;overflow:auto}.bars>div{min-width:6rem;flex:1}
@media(max-width:640px){.grid{grid-template-columns:1fr!important}}
`;

export function render(view: View, boards: View[], query = new URLSearchParams()) {
  const { spec, selector, rows } = view;
  const value = (row: Rows[number], key: string) => String(row[key] ?? '');
  const subset = rows.filter((r) =>
    spec.filters.every((f, i) => !query.get('f' + i) || '=' + value(r, f) === query.get('f' + i)),
  );
  const metrics = (
    <div className="grid" style={{ gridTemplateColumns: 'repeat(' + spec.columns + ',minmax(0,1fr))' }}>
      {spec.kpis.map((m, i) => (
        <article key={i}>
          {m.label}
          <output>{aggregate(subset, m)}</output>
        </article>
      ))}
    </div>
  );
  const charts = (
    <div className="grid">
      {spec.charts.map((c, i) => {
        const groups = new Map<string, Rows>();
        for (const r of subset) {
          const k = value(r, c.groupBy);
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k)!.push(r);
        }
        if (groups.size > 500) throw Error('Choose a grouping with at most 500 values');
        const data = [...groups].map(([k, v]) => ({ k, n: aggregate(v, c) }));
        const max = Math.max(0, ...data.map((d) => Math.abs(d.n))) || 1;
        return (
          <figure key={i}>
            <h2>{c.label}</h2>
            <div className={c.type === 'column' ? 'bars' : ''}>
              {data.map(({ k, n }) => {
                const size = (100 * Math.abs(n)) / max;
                const vertical = c.type === 'column';
                return (
                  <div key={k}>
                    {k} · {n}
                    <svg
                      role="img"
                      aria-label={k + ' ' + n}
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      style={{ height: vertical ? 130 : 24 }}
                    >
                      <rect
                        y={vertical ? 100 - size : 0}
                        width={vertical ? 100 : size}
                        height={vertical ? size : 100}
                        fill={n < 0 ? '#bd3941' : '#1768ce'}
                      />
                    </svg>
                  </div>
                );
              })}
            </div>
          </figure>
        );
      })}
    </div>
  );
  return (
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>{view.title}</title>
          <style>{css}</style>
        </head>
        <body>
          <nav>
            {boards.map((b) => (
              <a
                key={b.selector}
                href={'./' + b.selector}
                aria-current={selector === b.selector ? 'page' : undefined}
              >
                {b.title}
              </a>
            ))}
          </nav>
          <main data-dashboard={selector}>
            <h1>{view.title}</h1>
            {spec.filters.length > 0 && (
              <form>
                {spec.filters.map((key, i) => (
                  <label key={i}>
                    {key}{' '}
                    <select name={'f' + i} defaultValue={query.get('f' + i) ?? ''}>
                      <option value="">All</option>
                      {[...new Set(rows.map((r) => value(r, key)))].map((v) => (
                        <option key={v} value={'=' + v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <button>Filter</button>
              </form>
            )}
            <p>{subset.length} rows</p>
            {layout(spec.layoutTsx ?? '<section><Metrics/><Charts/></section>', metrics, charts)}
          </main>
        </body>
      </html>,
    )
  );
}
