// Run against an installed CLI on PATH, in a disposable test install.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { PNG } from 'pngjs';
const dir = mkdtempSync(join(tmpdir(), 'obqa-'));
const env = { ...process.env, OPENBOARD_CONFIG_DIR: dir, HOME: dir };
const data = join(dir, 'sales.csv');
writeFileSync(
  data,
  'merchant,category,amount\nShop,Shopping,1299\nShop,Shopping,699\nTaxi,Rides,310\nTaxi,Rides,240\n',
);
let hang = false,
  started;
const server = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (hang) {
    started();
    return;
  }
  const master = text.includes('Registered dashboards (ALL');
  const component = master ? 'MasterDashboard' : 'SalesDashboard';
  const code = `//CODE_START
--- FILE: components/${component}.tsx ---
import {BarChart,Bar,ResponsiveContainer,XAxis} from "recharts"
export default function ${component}(){
return <div style={{height:320,width:"100%"}}><h2>${component}</h2><ResponsiveContainer width="100%" height={250}><BarChart data={[{name:"Shopping",value:1998},{name:"Rides",value:550}]}><XAxis dataKey="name"/><Bar dataKey="value" fill="#1768ce"/></BarChart></ResponsiveContainer></div>
}
--- END FILE ---
//CODE_END`;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: code } }] }));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
function start(args, extra = {}) {
  const proc = spawn('openboard', ['agent', ...args, '--json'], { env: { ...env, ...extra } });
  let out = '',
    err = '';
  proc.stderr.on('data', (d) => {
    err += d;
  });
  const result = new Promise((ok, fail) => {
    proc.stdout.on('data', (d) => {
      out += d;
      try {
        ok(JSON.parse(out));
      } catch {}
    });
    proc.on('exit', () => fail(Error(out + err.slice(-600))));
  });
  return { proc, result };
}
async function cli(...args) {
  const r = await start(args).result;
  assert(r.success, JSON.stringify(r));
  return r;
}
let preview, browser;
try {
  console.log(dir);
  await cli(
    'setup',
    'all',
    '--mode',
    'local',
    '--provider',
    'lmstudio',
    '--model',
    'fixture',
    '--base-url',
    'http://127.0.0.1:' + server.address().port + '/v1',
    '--username',
    'tester',
    '--password',
    'passw0rd-test',
  );
  const args = ['create', '--name', 'Sales', '--data', data];
  for (const sig of ['SIGKILL', 'SIGTERM']) {
    hang = true;
    const ready = new Promise((ok) => {
      started = ok;
    });
    const job = start(args);
    job.result.catch(() => {});
    await Promise.race([
      ready,
      job.result.then((r) => {
        throw Error(JSON.stringify(r));
      }),
    ]);
    job.proc.kill(sig);
    await new Promise((ok) => job.proc.once('exit', ok));
    hang = false;
    const r = (await cli('runs')).runs[0];
    console.log(sig, r);
    assert.equal(r.status, sig === 'SIGKILL' ? 'failed' : 'cancelled');
    assert.equal((await cli('list')).dashboards.length, 0);
  }
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nexit 31\n', { mode: 0o755 });
  const failed = await start(args, { PATH: bin + ':' + env.PATH }).result;
  console.log(failed);
  assert.equal(failed.errorCode, 'E_INSTALL_FAILED');
  const resumed = await start(['resume', failed.runId]).result;
  console.log(resumed);
  assert.equal(resumed.success, false);
  assert.equal((await cli('list')).dashboards.length, 0);
  const made = await cli(...args);
  console.log(made);
  assert(existsSync(join(made.projectDir, 'src/components/SalesDashboard.tsx')));
  assert((await cli('resume', made.runId)).reused);
  preview = start(['preview', '--dashboard', 'sales']);
  const { url } = await preview.result;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  await page.goto(url);
  await page.locator('input').first().fill('tester');
  await page.locator('input[type=password]').fill('passw0rd-test');
  await page.locator('button[type=submit]').click();
  await page.locator('.tab-group-btn').click();
  await page.locator('#tab-sales').click();
  await page.locator('.recharts-bar-rectangle path').first().waitFor();
  await page.waitForTimeout(2000);
  const img = PNG.sync.read(await page.screenshot({ path: join(dir, 'bars.png') }));
  let pixels = 0;
  for (let i = 0; i < img.data.length; i += 4)
    if (img.data[i] === 23 && img.data[i + 1] === 104 && img.data[i + 2] === 206) pixels++;
  console.log({ pixels });
  assert(pixels > 500);
  const stopped = new Promise((ok) => preview.proc.once('exit', ok));
  preview.proc.kill();
  await stopped;
  await new Promise((ok) => setTimeout(ok, 500));
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(2000) }));
  console.log('Preview stopped');
} finally {
  preview?.proc.kill();
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
