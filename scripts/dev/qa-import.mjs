// Run with an isolated packed openboard installation on PATH.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';

const cwd = mkdtempSync(join(tmpdir(), 'qa-import-'));
const env = { PATH: process.env.PATH, HOME: cwd, OPENBOARD_CONFIG_DIR: join(cwd, 'config') };
const registry = join(cwd, 'config/external/registry.json');
const state = () => (existsSync(registry) ? JSON.parse(readFileSync(registry)) : { boards: [], runs: [] });
function cli(args, error) {
  const r = spawnSync('openboard', ['agent', ...args.split(' '), '--json'], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(r.status, error ? 1 : 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.success, !error);
  if (error) assert.match(result.error, error);
  return result;
}
const put = (file, data) => writeFileSync(join(cwd, file), data);
put('spec.json', readFileSync(new URL('../../skills/openboard/example.json', import.meta.url)));
const apply = (id, error) => cli('apply --run ' + id + ' --artifact spec.json', error);
const header = ['merchant', 'category', 'amount'];
const csv = '\ufeffmerchant,category,amount\r\n"A,\r\n東京",x,0.1\r\nB,x,0.2\r\nC,x,';
const late = JSON.stringify([
  ...Array(200).fill({ merchant: 'A', category: 'x' }),
  { merchant: 'B', category: 'x', amount: 4 },
]);
for (const [ext, good, bad] of [
  [
    'csv',
    csv,
    [
      ['merchant,category,amount,amount\nA,x,10,90', /duplicate/],
      ['merchant,category,amount\nA,x,10,99', /row 2.*received 4/],
      ['merchant,category,amount\nA,x\nB,x,20', /row 2.*received 2/],
    ],
  ],
  [
    'json',
    late,
    [
      ['[{"merchant":"A","category":"x","amount":10,"amount":99}]', /duplicate/],
      ['[{"amount":1},42]', /row 2/],
      ['[{},null]', /row 2/],
      ['[{"amount":{"nested":1}}]', /row 1/],
      ['[{"amount":9007199254740993}]', /unsafe/],
      ['[{"amount":1e500}]', /unsafe/],
      ['[{"amount":1e-500}]', /precision/],
    ],
  ],
  [
    'xlsx',
    [header, ['A', null, 10], ['B', 'x']],
    [
      [[header.concat('amount'), ['A', 'x', 10, 90]], /duplicate/],
      [
        [
          ['merchant', null, 'amount'],
          ['A', 'x', 10],
        ],
        /blank/,
      ],
      [[header, ['A', 'x', 10, 90]], /column 4/],
    ],
  ],
]) {
  const file = 'test.' + ext;
  const prepare = 'prepare --data ' + file + ' --name ' + ext;
  async function write(value) {
    if (ext !== 'xlsx') return put(file, value);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sales').addRows(value);
    await wb.xlsx.writeFile(join(cwd, file));
  }
  await write(good);
  const p = cli(prepare);
  assert.equal(p.profile.fields.find((f) => f.name === 'amount').missing, ext === 'json' ? 200 : 1);
  const previous = apply(p.runId);
  const pending = cli('prepare --dashboard ' + ext);
  const baseline = state();
  const board = baseline.boards.find((b) => b.selector === ext);
  if (ext === 'csv') assert.equal(board.rows[0].merchant, 'A,\r\n東京');
  assert.equal(previous.revision, board.revision);
  for (const [invalid, error] of bad) {
    await write(invalid);
    const before = readFileSync(join(cwd, file));
    cli('prepare --dashboard ' + ext, error);
    cli('refresh --dashboard ' + ext, error);
    apply(pending.runId, error);
    assert.deepEqual(state(), baseline);
    assert.deepEqual(before, readFileSync(join(cwd, file)));
  }
  console.log(
    ext,
    bad.length,
    'invalid inputs rejected by prepare, refresh and apply. Source, run history and stored revision unchanged.',
  );
}
put('boundary.json', '[{"merchant":"A","category":"x","amount":9007199254740991}]');
const ok = cli('prepare --name Boundary --data boundary.json');
apply(ok.runId);
put(
  'boundary.json',
  '[{"merchant":"A","category":"x","amount":9007199254740991},{"merchant":"B","category":"x","amount":1}]',
);
const pending = cli('prepare --dashboard boundary');
const previous = state();
apply(pending.runId, /unsafe/);
cli('refresh --dashboard boundary', /unsafe/);
assert.deepEqual(state(), previous);
console.log('Safe integer accepted. Unsafe aggregate rejected by apply and refresh.');
