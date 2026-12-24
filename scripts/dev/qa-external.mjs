// Set PATH to the packed install's node_modules/.bin and CHROMIUM_PATH if needed.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import ExcelJS from 'exceljs';
import { verifySales, viewport } from './qa-parity.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'external-'));
const env = { PATH: process.env.PATH, HOME: cwd, OPENBOARD_CONFIG_DIR: join(cwd, 'config') };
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
const sales = cli('prepare --name Sales --data sales.csv --type finance --quality high');
assert.equal(sales.contract.design.source, 'prompts/dashboard/finance.md');
assert(sales.contract.design.suggestions.length);
apply(sales.runId, spec);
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
  const page = await browser.newPage({ viewport, colorScheme: 'dark' });
  const requests = [];
  page.on('request', (r) => requests.push(new URL(r.url()).origin));
  const response = await page.goto(url);
  assert(response.headers()['content-security-policy'].includes("script-src 'self'"));
  assert.equal(await page.locator('input[type=password]').count(), 0);
  assert.equal(await page.locator('output').first().innerText(), '2549');
  await page.getByText('Summary').waitFor();
  await page.locator('.tab-group-btn').filter({ hasText: 'Finance' }).click();
  await page.locator('#tab-sales').click();
  await verifySales(page, 'external');
  for (const name of ['json', 'xlsx']) {
    await page.locator('.tab-group-btn').filter({ hasText: 'Other' }).click();
    await page.locator('#tab-' + name).click();
    await page.locator('.recharts-bar-rectangle path').first().waitFor();
    assert.deepEqual(await page.locator('output').allTextContents(), ['2548', '4']);
    await page.locator('details summary').click();
    assert.deepEqual(await page.locator('.data-table td').allTextContents(), ['1998', '550']);
  }
  assert(requests.every((origin) => origin === new URL(url).origin));
  assert.equal((await fetch(new URL('/assets/app.js', url))).status, 404);
  console.log('browser, retry, update, cancellation, refresh passed');
} finally {
  p.kill();
  await browser?.close();
}
