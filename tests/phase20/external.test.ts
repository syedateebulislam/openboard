import { describe, it, expect } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dashboardDataNeedsRefresh } from '../../src/services/billers/BillerFetcherService.js';
import { sourceHash } from '../../src/services/project/DashboardUpdateService.js';
import { profile, render, specSchema, validate } from '../../src/services/external/Renderer.js';
import example from '../../skills/openboard/example.json';
import schema from '../../skills/openboard/dashboard-v1.schema.json';
import type { BoardConfig } from '../../src/types/board.js';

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
