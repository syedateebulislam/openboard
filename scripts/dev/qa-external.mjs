// Set PATH to the packed install's node_modules/.bin and CHROMIUM_PATH if needed.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import ExcelJS from 'exceljs';
import { PNG } from 'pngjs';

const cwd = mkdtempSync(join(tmpdir(), 'external-'));
const env = { ...process.env, HOME: cwd, OPENBOARD_CONFIG_DIR: join(cwd, 'config') };
const spec = JSON.parse(readFileSync(new URL('../../skills/openboard/example.json', import.meta.url)));
const rows = [
  ['merchant', 'category', 'amount'],
  ['Shop', 'Shopping', 1299],
  ['Shop', 'Shopping', 699],
  ['Taxi', 'Rides', 310],
  ['Taxi', 'Rides', 240],
];
const csv = rows.map((r) => r.join(',')).join('\n');
const put = (name, v) => writeFileSync(join(cwd, name), typeof v === 'string' ? v : JSON.stringify(v));
put('sales.csv', csv);
put(
  'sales.json',
  rows.slice(1).map((r) => Object.fromEntries(rows[0].map((k, i) => [k, r[i]]))),
);
const book = new ExcelJS.Workbook();
book.addWorksheet('Sales').addRows(rows);
await book.xlsx.writeFile(join(cwd, 'sales.xlsx'));
function cli(args, ok = true) {
  let out;
  try {
    out = execFileSync('openboard', ['agent', ...args.split(' '), '--json'], { cwd, env, encoding: 'utf8' });
  } catch (e) {
    out = e.stdout;
  }
  const result = JSON.parse(out);
  assert.equal(result.success, ok, out);
  return result;
}
function apply(id, v, ok = true) {
  put('spec.json', v);
  return cli('apply --run ' + id + ' --artifact spec.json', ok);
}
for (const format of ['csv', 'json', 'xlsx']) {
  const args = 'prepare --data sales.' + format + ' --name ' + format + ' --idempotency-key ' + format;
  const run = cli(args);
  assert(!JSON.stringify(run).includes('Shopping'));
  assert.equal(run.runId, cli(args).runId);
  assert.equal(run.profile.rowCount, 4);
  assert.equal(cli('resume ' + run.runId).status, 'awaiting_artifact');
  assert.equal(apply(run.runId, spec).health, 'ok');
  assert.equal(apply(run.runId, spec).reused, true);
  assert.equal(cli('refresh --dashboard ' + format).reused, true);
  console.log(format, 'passed');
}
const status = () => cli('status --dashboard csv');
const prior = status();
const update = cli('prepare --dashboard csv');
for (const bad of [
  { ...spec, postinstall: 'run' },
  { ...spec, layoutTsx: '<section>{fetch("https://invalid")}</section>' },
  { ...spec, layoutTsx: '<img src="foo"/>' },
  { ...spec, filters: ['unknown'] },
])
  apply(update.runId, bad, false);
cli('apply --run ' + update.runId + ' --artifact ../spec.json', false);
assert.equal(status().revision, prior.revision);
apply(update.runId, { ...spec, layoutTsx: '<section><h2>Summary</h2><Charts/><Metrics/></section>' });
const cancel = cli('prepare --dashboard csv');
cli('cancel --run ' + cancel.runId);
apply(cancel.runId, spec, false);
put('sales.csv', csv);
assert.equal(cli('refresh --dashboard csv').reused, true);
const stale = cli('prepare --dashboard csv');
put('sales.csv', csv.replace('amount', 'total'));
apply(stale.runId, spec, false);
cli('refresh --dashboard csv', false);
put('sales.csv', csv.replace('1299', '1300'));
cli('refresh --dashboard csv');
const p = spawn('openboard', ['agent', 'preview', '--dashboard', 'csv', '--json'], { cwd, env });
let browser;
try {
  let text = '';
  const url = await new Promise((resolve, reject) => {
    p.on('exit', () => reject(Error(text)));
    p.stdout.on('data', (d) => {
      text += d;
      try {
        resolve(JSON.parse(text).url);
      } catch {}
    });
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  await page.goto(url);
  assert.equal(await page.locator('output').first().innerText(), '2549');
  await page.getByText('Summary').waitFor();
  for (const name of ['json', 'xlsx']) {
    await page.getByRole('link', { name }).click();
    assert.deepEqual(await page.locator('output').allTextContents(), ['2548', '4']);
    for (const label of ['Shopping 1998', 'Rides 550']) {
      const img = PNG.sync.read(await page.getByRole('img', { name: label }).screenshot());
      let pixels = 0;
      for (let i = 0; i < img.data.length; i += 4)
        if (img.data[i] === 23 && img.data[i + 1] === 104 && img.data[i + 2] === 206) pixels++;
      assert(pixels > 500);
    }
    await page.locator('select').selectOption({ label: 'Rides' });
    await page.getByRole('button', { name: 'Filter' }).click();
    assert.deepEqual(await page.locator('output').allTextContents(), ['550', '2']);
  }
  console.log('browser, retry, update, cancellation, refresh passed');
} finally {
  p.kill();
  await browser?.close();
}
