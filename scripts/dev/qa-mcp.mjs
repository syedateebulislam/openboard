// Exercise all tools over a real installed stdio transport.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const cwd = mkdtempSync(join(tmpdir(), 'openboard-mcp-'));
writeFileSync(
  join(cwd, 'sales.csv'),
  'merchant,category,amount\nShop,Shopping,1299\nShop,Shopping,699\nTaxi,Rides,310\nTaxi,Rides,240\n',
);
copyFileSync(new URL('../../skills/openboard/example.json', import.meta.url), join(cwd, 'spec.json'));
const p = spawn('openboard', ['agent', 'mcp'], {
  cwd,
  env: { PATH: process.env.PATH, HOME: cwd, OPENBOARD_CONFIG_DIR: join(cwd, '.config') },
});
p.stderr.pipe(process.stderr);
const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
let id = 0;
async function rpc(method, params = {}) {
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
  const response = JSON.parse((await lines.next()).value);
  assert.equal(response.id, id);
  return response.result;
}
async function tool(name, args) {
  const result = await rpc('tools/call', { name, arguments: args });
  assert(!result.isError, JSON.stringify(result));
  return result.structuredContent;
}
try {
  await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'qa', version: '1' },
  });
  p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const { tools } = await rpc('tools/list');
  assert.equal(tools.length, 7);
  assert(tools.every((t) => t.inputSchema.type === 'object' && t.outputSchema.type === 'object'));
  const { runId: run, contract } = await tool('prepare', {
    data: 'sales.csv',
    name: 'Sales',
    type: 'finance',
    quality: 'low',
  });
  assert.equal(contract.design.category, 'finance');
  assert.equal(contract.design.quality, 'low');
  assert.equal((await tool('status', { run })).status, 'awaiting_artifact');
  const { dashboardSelector: dashboard } = await tool('apply', { run, artifact: 'spec.json' });
  const { url, previewId } = await tool('preview', { dashboard });
  assert((await (await fetch(url)).text()).includes('<output>2548</output>'));
  assert.equal((await tool('stop_preview', { previewId })).status, 'stopped');
  await assert.rejects(fetch(url));
  assert((await tool('refresh', { dashboard })).reused);
  const update = await tool('prepare', { dashboard });
  assert.equal((await tool('cancel', { run: update.runId })).status, 'cancelled');
  assert(
    (await rpc('tools/call', { name: 'prepare', arguments: { name: 'Bad', data: '../sales.csv' } })).isError,
  );
  console.log('MCP tools passed');
} finally {
  p.stdin.end();
}
