// Run against an installed CLI on PATH, in a disposable test install.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  unlinkSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { verifySales, viewport } from './qa-parity.mjs';
const dir = mkdtempSync(join(tmpdir(), 'obqa-'));
const env = { ...process.env, OPENBOARD_CONFIG_DIR: dir, HOME: dir };
const data = join(dir, 'sales.csv');
writeFileSync(
  data,
  'merchant,category,amount\nShop,Shopping,1299\nShop,Shopping,699\nTaxi,Rides,310\nTaxi,Rides,240\n',
);
let gate;
let hang = false,
  started;
const server = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (gate) {
    started();
    await gate;
  }
  if (hang) {
    started();
    return;
  }
  const master = text.includes('Registered dashboards (ALL');
  const component = master ? 'MasterDashboard' : 'SalesDashboard';
  const code = `//CODE_START
--- FILE: components/${component}.tsx ---
import {useState} from 'react'
import {useProtectedDashboardData} from '../hooks/useProtectedDashboardData'
import {DashboardHeader} from './DashboardHeader'
import {MetricCard,ChartCard} from '../ui/SpecWidgets'
export default function ${component}(){
 const {data}=useProtectedDashboardData<{amount:number;category:string}>('sales')
 const [filter,setFilter]=useState('')
 if(!data)return <p>Loading</p>
 const categories=Array.from(new Set(data.rows.map(r=>r.category)))
 const rows=data.rows.filter(r=>!filter||r.category===filter)
 const totals=categories.filter(name=>!filter||name===filter).map(name=>({name,value:rows.filter(r=>r.category===name).reduce((s,r)=>s+r.amount,0)}))
 return <>
  <DashboardHeader title="${master ? 'Overview' : 'Sales'}" rowCount={data.rows.length} generatedAt={data.generatedAt}/>
  <form className="card-header-row" style={{justifyContent:'flex-start',alignItems:'end',marginBottom:'1.5rem'}} onSubmit={e=>{e.preventDefault();setFilter(String(new FormData(e.currentTarget).get('category')))}} >
   <label className="kpi-label">category<select name="category" className="input-field" style={{display:'block',marginTop:4}}><option value="">All</option>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
   <button className="btn-primary">Filter</button>
  </form>
  <div className="grid-2"><MetricCard label="Total" value={rows.reduce((s,r)=>s+r.amount,0)}/><MetricCard label="Purchases" value={rows.length}/></div>
  <ChartCard label="By category" type="bar" data={totals}/>
 </>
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
  const args = ['create', '--type', 'finance', '--name', 'Sales', '--data', data];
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
  // Prepare while the other process is already generating. The final
  // provider registration must reject the reservation and roll back.
  let release;
  gate = new Promise((ok) => {
    release = ok;
  });
  const ready = new Promise((ok) => {
    started = ok;
  });
  const racing = start(args);
  await Promise.race([
    ready,
    racing.result.then((r) => {
      throw Error(JSON.stringify(r));
    }),
  ]);
  const reserved = await cli('prepare', '--name', 'Sales!', '--data', data);
  release();
  gate = undefined;
  const rejected = await racing.result;
  assert.equal(rejected.success, false);
  assert.match(rejected.error, /reserved/);
  assert.equal((await cli('list')).dashboards.length, 0);
  await cli('cancel', '--run', reserved.runId);
  console.log('Provider registration race rejected and rolled back');
  const made = await cli(...args);
  console.log(made);
  assert(existsSync(join(made.projectDir, 'src/components/SalesDashboard.tsx')));
  assert((await cli('resume', made.runId)).reused);
  preview = start(['preview', '--dashboard', 'sales']);
  const { url } = await preview.result;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport, colorScheme: 'dark' });
  await page.goto(url);
  await page.locator('input').first().fill('tester');
  await page.locator('input[type=password]').fill('passw0rd-test');
  await page.locator('button[type=submit]').click();
  await page.locator('.tab-group-btn').click();
  await page.locator('#tab-sales').click();
  await verifySales(page, 'provider');
  await page.getByRole('button', { name: 'Logout' }).click();
  await page.locator('input[type=password]').waitFor();
  console.log('Login and logout passed');
  const stopped = new Promise((ok) => preview.proc.once('exit', ok));
  preview.proc.kill();
  await stopped;
  await new Promise((ok) => setTimeout(ok, 500));
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(2000) }));
  console.log('Preview stopped');
  const prep = ['prepare', '--data', data, '--name'];
  for (const name of ['Sales', 'SALES!', made.boardId ?? (await cli('list')).dashboards[0].id])
    assert.equal((await start([...prep, name]).result).success, false);
  const local = await cli(...prep, 'Other Sales');
  const artifact = join(dir, 'spec.json');
  copyFileSync(new URL('../../skills/openboard/example.json', import.meta.url), artifact);
  await cli('apply', '--run', local.runId, '--artifact', artifact);
  assert.equal((await start(['create', '--data', data, '--name', 'OTHER_SALES']).result).success, false);
  // Reconstruct an earlier ambiguous config without generating another board.
  const path = join(dir, 'external', 'registry.json');
  const state = JSON.parse(readFileSync(path));
  for (const item of [...state.boards, ...state.runs]) {
    item.selector = 'sales';
    item.title = 'Sales';
    delete item.createdAt;
    delete item.updatedAt;
  }
  writeFileSync(path, JSON.stringify(state));
  for (const action of ['status', 'update', 'preview', 'rollback'])
    assert.match((await start([action, '--dashboard', 'sales']).result).error, /Ambiguous/);
  const list = (await cli('list')).dashboards;
  assert.equal(list.length, 2);
  assert.equal(new Set(list.map((b) => b.dashboardSelector)).size, 2);
  for (const item of list)
    assert.equal((await cli('status', '--dashboard', item.qualifiedSelector)).generation, item.generation);
  const lock = join(made.projectDir, '.openboard.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), {
    flag: 'wx',
  });
  assert.equal((await start(['remove', '--all']).result).success, false);
  assert.equal((await cli('list')).dashboards.length, 2);
  unlinkSync(lock);
  assert.equal((await cli('remove', '--all')).removedExternal, 1);
  assert.equal((await cli('list')).dashboards.length, 0);
  assert.equal(JSON.parse(readFileSync(path)).runs.length, 0);
  assert(existsSync(data));
  console.log('Mixed aliases, qualified legacy lookup, locked failure and remove-all passed');
} finally {
  preview?.proc.kill();
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
