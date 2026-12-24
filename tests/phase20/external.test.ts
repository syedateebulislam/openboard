import { describe, it, expect } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardDataNeedsRefresh } from '../../src/services/billers/BillerFetcherService.js';
import { sourceHash } from '../../src/services/project/DashboardUpdateService.js';
import { designContract } from '../../src/services/external/External.js';
import { model, profile, render, specSchema, validate } from '../../src/services/external/Renderer.js';
import example from '../../skills/openboard/example.json';
import schema from '../../skills/openboard/dashboard-v1.schema.json';
import type { BoardConfig } from '../../src/types/board.js';
import { formatMetric } from '../../templates/dashboard/src/ui/formatMetric.js';
import { overlaps } from '../../src/services/project/Selectors.js';

const amounts = [1299, 699, 310, 240];
const rows = amounts.map((amount, i) => ({
  merchant: 'Shop',
  category: i < 2 ? 'Shopping' : 'Rides',
  amount,
}));
const spec = specSchema.parse(example);
const board = { selector: 'sales', title: 'Sales', rows, spec };
describe('external dashboards', () => {
  it('keeps the packaged contract aligned with the renderer', () => {
    expect(zodToJsonSchema(specSchema)).toEqual(schema);
    const fields = profile({ rows, headers: Object.keys(rows[0]), format: 'csv' });
    expect(JSON.stringify(fields)).not.toContain('Shop');
    validate(spec, fields);
    expect(() => validate(spec, fields.slice(0, 2))).toThrow();
  });
  it('aggregates repeated merchants and filters before calculating KPIs', () => {
    const html = render(board, [board]);
    expect(html).toContain('<output>2548</output>');
    expect(html).toContain('Shopping 1998');
    expect(html).toContain('Rides 550');
    expect(render(board, [board], new URLSearchParams({ f0: '=Rides' }))).toContain('<output>550</output>');
  });
  it.each([
    '<script/>',
    '<section onClick="x"/>',
    '<section>{process.env}</section>',
    '<section><Metrics/></section>',
    '<section {...props}/>',
  ])('rejects %s', (layoutTsx) => {
    expect(() => render({ ...board, spec: { ...spec, layoutTsx } }, [board])).toThrow();
  });
  it('exposes package guidance, including category and quality, without provider requests', () => {
    const finance = designContract({ category: 'finance', quality: 'low' });
    expect(finance.source).toBe('prompts/dashboard/finance.md');
    expect(finance.layout.join(' ')).toContain('Exactly ONE chart');
    expect(finance.purpose).toContain('spend-analytics');
    expect(designContract({}).source).toContain('agent-default');
    expect(designContract({}).style).toContain('copper');
  });

  it('sends only the tab manifest, derived values and interpreted layout to the shell', () => {
    const input = { ...board, category: 'finance' as const };
    const data = model(input, [input]);
    expect(data.tabs).toEqual([{ id: 'sales', label: 'Sales', group: 'Finance' }]);
    expect(data.charts[0].data).toEqual([
      { name: 'Shopping', value: 1998 },
      { name: 'Rides', value: 550 },
    ]);
    expect(JSON.stringify(data)).not.toContain('1299');
    expect(data).not.toHaveProperty('rows');
  });

  it('keeps malicious labels inert in both fallback and browser payloads', () => {
    const attack = '</template><script src="https://invalid/"></script>';
    const view = { ...board, title: attack, rows: [{ ...rows[0], category: attack }] };
    const html = render(view, [view]);
    expect(html).not.toContain(attack);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('./assets/app.js');
    expect(html).toContain('&lt;/template&gt;');
  });

  it('ignores mtime changes but detects different content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ob-hash-'));
    try {
      const file = join(dir, 'data.csv');
      writeFileSync(file, 'amount\n1');
      const board = { generatedAt: new Date(0).toISOString(), sourceHash: sourceHash(file) } as BoardConfig;
      utimesSync(file, new Date(), new Date());
      expect(dashboardDataNeedsRefresh(file, board, false)).toBe(false);
      writeFileSync(file, 'amount\n2');
      expect(dashboardDataNeedsRefresh(file, board, false)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('selector and display boundaries', () => {
  it('protects selectors, titles, IDs and normalized aliases', () => {
    const board = { title: 'Net Sales!', name: 'net-sales', id: 'board-123' };
    for (const title of ['Net_Sales', 'NET---sales', 'Net Sales!', 'board 123']) {
      expect(overlaps(board, { title })).toBe(true);
    }
    expect(overlaps(board, { title: 'Returns' })).toBe(false);
  });
  it.each([
    [0.1 + 0.2, '0.3'],
    [-0.1 - 0.2, '-0.3'],
    [-0, '0'],
    [0, '0'],
    [4, '4'],
    [1.23e-15, '1.23E-15'],
    [1e22, '1E22'],
    [Number.MAX_SAFE_INTEGER, '9007199254740991'],
  ] as const)('formats %s without inventing units', (value, expected) => {
    expect(formatMetric(value)).toBe(expected);
  });
  it('keeps the numeric model and formats the preview without float noise', () => {
    const decimal = { ...board, rows: rows.slice(0, 2).map((r, i) => ({ ...r, amount: (i + 1) / 10 })) };
    expect(model(decimal, [decimal]).metrics[0].value).toBe(0.1 + 0.2);
    const html = render(decimal, [decimal]);
    expect(html).toContain('<output>0.3</output>');
    expect(html).not.toContain('0.30000000000000004');
  });
});
