// Optional release check. Install @modelcontextprotocol/sdk in a disposable
// directory alongside a copy of this script. Put the packed CLI on PATH.
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const cwd = mkdtempSync(join(tmpdir(), 'sdk-'));
const env = { HOME: cwd, PATH: process.env.PATH, OPENBOARD_CONFIG_DIR: join(cwd, '.cfg') };
const client = new Client({ name: 'qa', version: '1' });
const transport = new StdioClientTransport({ command: 'openboard', args: ['agent', 'mcp'], cwd, env });
writeFileSync(join(cwd, 'data.csv'), 'merchant,amount\nA,0.1\nA,0.2\n');
writeFileSync(
  join(cwd, 'spec.json'),
  JSON.stringify({
    version: 1,
    filters: [],
    columns: 1,
    kpis: [{ label: 'Total', op: 'sum', field: 'amount' }],
    charts: [{ label: 'Totals', type: 'bar', groupBy: 'merchant', op: 'sum', field: 'amount' }],
  }),
);
async function call(name, args, fail = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(!!result.isError, fail, JSON.stringify(result.content).slice(0, 300));
  return result.structuredContent;
}
let final;
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
  writeFileSync(join(cwd, 'bad.json'), '[{"amount":1,"amount":2}]');
  writeFileSync(join(cwd, '.hidden.csv'), 'name,n\nA,1');
  symlinkSync(join(cwd, '.hidden.csv'), join(cwd, 'link.csv'));
  for (const data of ['bad.json', '.hidden.csv', 'link.csv', '../data.csv'])
    await call('prepare', { name: 'Reject', data }, true);
  await call('prepare', { name: 'Reject', data: 'data.csv', command: 'invalid' }, true);
  console.log('Duplicate JSON, hidden paths, hidden symlink, traversal and unknown arguments rejected');
  const { runId: run } = await call('prepare', { name: 'Credit', data: 'data.csv' });
  assert.equal((await call('status', { run })).status, 'awaiting_artifact');
  writeFileSync(join(cwd, 'data.csv'), 'merchant,amount,amount\nA,10,90');
  await call('apply', { run, artifact: 'spec.json' }, true);
  writeFileSync(join(cwd, 'data.csv'), 'merchant,amount\nA,0.1\nA,0.2\n');
  await call('apply', { run, artifact: 'spec.json' });
  const args = { dashboard: 'credit' };
  assert((await call('refresh', args)).reused);
  const before = await call('status', args);
  writeFileSync(join(cwd, 'data.csv'), 'merchant,amount\nA,10,99');
  await call('refresh', args, true);
  assert.equal((await call('status', args)).revision, before.revision);
  writeFileSync(join(cwd, 'data.csv'), 'merchant,amount\nA,0.1\nA,0.2\n');
  const update = await call('prepare', args);
  await call('cancel', { run: update.runId });
  const first = await call('preview', args);
  const second = await call('preview', args);
  assert.equal((await fetch(first.url)).status, 200);
  await call('stop_preview', { previewId: 'unknown' }, true);
  await call('stop_preview', { previewId: first.previewId });
  await assert.rejects(fetch(first.url));
  assert.equal((await fetch(second.url)).status, 200);
  await call('stop_preview', { previewId: first.previewId }, true);
  const removed = JSON.parse(execFileSync('openboard', ['agent', 'remove', '--all', '--json'], { env, cwd }));
  assert.equal(removed.removedExternal, 1);
  await assert.rejects(fetch(second.url));
  const next = await call('prepare', { name: 'Credit', data: 'data.csv' });
  await call('apply', { run: next.runId, artifact: 'spec.json' });
  console.log('Cross-process deletion revoked SDK preview before recreation');
  const other = await call('preview', args);
  assert.equal((await fetch(other.url)).status, 200);
  final = other.url;
  console.log('Official SDK discovery and all seven tools passed. Selective stop and unknown ID verified.');
} finally {
  await client.close();
}
await assert.rejects(fetch(final));
console.log('Client shutdown revoked remaining preview');
