import Decimal from 'decimal.js-light';
import { checkedNumber } from '../data/StrictImport.js';
import { formatMetric, displayNumber } from '../../../templates/dashboard/src/ui/formatMetric.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseExpression } from '@babel/parser';
import { z } from 'zod';
import { dashboardGroup } from '../project/DashboardManifestService.js';
import type { DashboardType } from '../../config/dashboardPrompts.js';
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
export type View = {
  category?: DashboardType;
  generatedAt?: string;
  title: string;
  selector: string;
  rows: Rows;
  spec: Spec;
};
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
      const value = Object.hasOwn(row, name) ? row[name] : undefined;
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

// Exact decimal addition across the supported JS exponent range plus
// headroom for 100,000 terms. Never round each addition to a binary float.
const Amount = Decimal.clone({ precision: 360 });
function aggregate(rows: Rows, m: Spec['kpis'][number]) {
  if (m.op === 'count') return rows.length;
  let total = new Amount(0),
    count = 0,
    min = Infinity,
    max = -Infinity;
  for (const row of rows) {
    const n = row[m.field];
    if (typeof n !== 'number') continue;
    if (m.op === 'sum' || m.op === 'mean') total = total.plus(n);
    count++;
    min = Math.min(min, n);
    max = Math.max(max, n);
  }
  if (!count) return 0;
  const where = 'Aggregate ' + m.op;
  if (m.op === 'min' || m.op === 'max') return checkedNumber(m.op === 'min' ? min : max, where);
  const exact = m.op === 'mean' ? total.div(count) : total;
  const result =
    m.op === 'mean' && !exact.isInteger() ? exact.toSignificantDigits(15, Decimal.ROUND_HALF_UP) : exact;
  const value = checkedNumber(result.toNumber(), where);
  if (!result.eq(value) || (!exact.isInteger() && result.isInteger() && !result.eq(exact)))
    throw Error(where + ': result cannot be represented without precision loss');
  return value;
}

// Only plain text, allowlisted element names and the two slots cross the
// server/browser boundary. Never send the original layout source.
export type Layout = string | { tag: string; children: Layout[] };
function layout(source: string): Layout {
  const root = parseExpression(source, { plugins: ['jsx', 'typescript'] });
  const seen = new Set<string>();
  function visit(node: typeof root | { type: string }, depth: number): Layout {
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
    }
    return { tag, children: node.children.map((child) => visit(child, depth + 1)) };
  }
  const result = visit(root, 0);
  if (seen.size !== 2) throw Error('Include <Metrics/> and <Charts/>');
  return result;
}

export function model(view: View, boards: View[], query = new URLSearchParams()) {
  const { spec, selector, rows } = view;
  const value = (row: Rows[number], key: string) => String(Object.hasOwn(row, key) ? (row[key] ?? '') : '');
  const subset = rows.filter((r) =>
    spec.filters.every((f, i) => !query.get('f' + i) || '=' + value(r, f) === query.get('f' + i)),
  );
  const charts = spec.charts.map((c) => {
    const groups = new Map<string, Rows>();
    for (const row of subset) {
      const key = value(row, c.groupBy);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    if (groups.size > 500) throw Error('Choose a grouping with at most 500 values');
    const data = [...groups].map(([name, group]) => ({ name, value: aggregate(group, c) }));
    return { label: c.label, type: c.type, data };
  });
  return {
    selector,
    title: view.title,
    rowCount: rows.length,
    matching: subset.length,
    generatedAt: view.generatedAt,
    tabs: boards.map((b) => ({
      id: b.selector,
      label: b.title,
      group: dashboardGroup(b.category ?? 'custom'),
    })),
    columns: spec.columns,
    charts,
    metrics: spec.kpis.map((m) => ({ label: m.label, value: aggregate(subset, m) })),
    filters: spec.filters.map((field, i) => ({
      field,
      selected: query.get('f' + i) ?? '',
      values: [...new Set(rows.map((r) => value(r, field)))],
    })),
    layout: layout(spec.layoutTsx ?? '<section><Metrics/><Charts/></section>'),
  };
}

// Render JSON as an escaped text node in an inert template. Data cannot
// close the template or supply script markup.
export function render(view: View, boards: View[], query = new URLSearchParams()) {
  const data = model(view, boards, query);
  const json = JSON.stringify(data, (_, v) => (typeof v === 'number' ? displayNumber(v) : v));
  const document = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>{view.title}</title>
        <link rel="stylesheet" href="./assets/style.css" />
      </head>
      <body>
        <div id="root" data-dashboard={view.selector}>
          <h2>{view.title}</h2>
          {data.metrics.map((m, i) => (
            <p key={i}>
              {m.label} <output>{formatMetric(m.value)}</output>
            </p>
          ))}
          {data.charts.map((c, i) => (
            <section key={i}>
              <h3>{c.label}</h3>
              {c.data.map((d, j) => (
                <p key={j}>
                  {d.name} {formatMetric(d.value)}
                </p>
              ))}
            </section>
          ))}
        </div>
        <template id="dashboard-model">{json}</template>
        <script defer src="./assets/app.js" />
      </body>
    </html>,
  );
  return '<!doctype html>' + document;
}
