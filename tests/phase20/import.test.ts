import { describe, it, expect, afterEach, vi } from 'vitest';
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { DataParserService } from '../../src/services/data/DataParserService.js';
import { model, specSchema } from '../../src/services/external/Renderer.js';
import example from '../../skills/openboard/example.json';

// Observe the actual file handle, rather than relying on POSIX file removal
// semantics (Windows cannot remove a file until the read stream closes).
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});

describe('validated external sources', () => {
  let dir: string;
  function input(ext: string, text: string) {
    dir = mkdtempSync(join(tmpdir(), 'import-'));
    const path = join(dir, 'input.' + ext);
    writeFileSync(path, text);
    return path;
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const parse = (path: string) => DataParserService.parse(path, { strict: true });
  it.each([
    ['csv', 'a,b,b\nA,1,2', /duplicate/],
    ['csv', 'a,,c\nA,1,2', /blank/],
    ['csv', 'a,b\nA,1,2', /row 2.*expected 2/],
    ['csv', 'a,b\nA\nB,1', /row 2.*expected 2/],
    ['json', '[{"a":1,"a":2}]', /duplicate/],
    ['json', '[{"a":1,"\\u0061":1}]', /duplicate/],
    ['json', '[{"a":1},null]', /row 2/],
    ['json', '[{},42]', /row 2/],
    ['json', '[{},[]]', /row 2/],
    ['json', '[{},{"a":{}}]', /row 2.*nested/],
    ['json', '[{"a":[1]}]', /row 1.*nested/],
    ['json', '[{"a":9007199254740993}]', /unsafe/],
    ['json', '[{"a":1e999}]', /unsafe/],
    ['json', '[{"a":1e-999}]', /precision/],
    ['json', '[{"a":1.00000000000000001}]', /precision/],
    ['json', '[{"a":-9007199254740992}]', /unsafe/],
  ] as const)('rejects %s %s', async (ext, text, error) => {
    await expect(parse(input(ext, text))).rejects.toThrow(error);
  });
  it('closes the source stream before an early validation rejection settles', async () => {
    const path = input('csv', 'a,b,b\n' + 'A,1,2\n'.repeat(20000));
    await expect(parse(path)).rejects.toThrow(/duplicate/);
    const stream = vi.mocked(createReadStream).mock.results.at(-1)?.value;
    expect(stream?.closed).toBe(true);
  });
  it('retains quoted Unicode, empty fields and text identifiers', async () => {
    const data = await parse(
      input('csv', '\ufeffid,merchant,amount\r\n007,"東京,\r\nCafé",\r\n9007199254740993,X,0.20'),
    );
    expect(data.rows).toEqual([
      { id: '007', merchant: '東京,\r\nCafé', amount: '' },
      { id: '9007199254740993', merchant: 'X', amount: 0.2 },
    ]);
  });
  it('captures late fields and exact safe values in wrapped JSON', async () => {
    const data = await parse(
      input(
        'json',
        JSON.stringify({ records: [...Array(200).fill({ a: 1 }), { b: Number.MAX_SAFE_INTEGER }] }),
      ),
    );
    expect(data.headers).toEqual(['a', 'b']);
    expect(data.rows[200].b).toBe(Number.MAX_SAFE_INTEGER);
  });
  it.each([
    { header: ['a', 'b', 'b'], row: [1, 2, 3], error: /duplicate/ },
    { header: ['a', null, 'b'], row: [1, 2, 3], error: /blank/ },
    { header: ['a', 'b'], row: [1, 2, 3], error: /row 2, column 3/ },
    { header: ['a', 'b'], row: [1, 1e18], error: /unsafe/ },
    { header: ['a', 'b', 'c'], row: [1, null, 3], error: null },
  ])('checks Excel columns before mapping $header', async ({ header, row, error }) => {
    const path = input('xlsx', '');
    const book = new ExcelJS.Workbook();
    book.addWorksheet('test').addRows([header, row]);
    await book.xlsx.writeFile(path);
    if (error) await expect(parse(path)).rejects.toThrow(error);
    else expect((await parse(path)).rows).toEqual([{ a: 1, b: '', c: 3 }]);
  });
  function total(values: number[], op = 'sum') {
    const spec = specSchema.parse({
      ...example,
      charts: [{ ...example.charts[0], op }],
      kpis: [{ ...example.kpis[0], op }],
    });
    return model({ title: 'Test', selector: 'test', spec, rows: values.map((amount) => ({ amount })) }, [])
      .metrics[0].value;
  }
  it('sums decimals before projecting onto the chart', () => {
    expect(total([0.1, 0.2, -0.3])).toBe(0);
    expect(total([Number.MAX_SAFE_INTEGER, 0.1, -Number.MAX_SAFE_INTEGER])).toBe(0.1);
    expect(total([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], 'mean')).toBe(Number.MAX_SAFE_INTEGER);
    expect(total([0, 0, 1], 'mean')).toBe(0.333333333333333);
    expect(() => total([Number.MAX_SAFE_INTEGER, 1])).toThrow(/unsafe/);
    expect(() => total([Number.MAX_SAFE_INTEGER, 0.1])).toThrow(/precision/);
  });
});
