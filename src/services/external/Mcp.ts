import { createInterface } from 'node:readline';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { closePreviews, external } from './External.js';

const text = z.string().min(1).max(1024);
const run = z.object({ run: text }).strict();
const dashboard = z.object({ dashboard: text }).strict();
const inputs = {
  prepare: z
    .object({
      name: text.optional(),
      type: text.optional(),
      quality: z.enum(['high', 'low']).optional(),
      dashboard: text.optional(),
      data: text.optional(),
      prompt: text.optional(),
      idempotencyKey: text.optional(),
    })
    .strict(),
  apply: run.extend({ artifact: text }),
  preview: dashboard,
  stop_preview: z.object({ previewId: text }).strict(),
  status: z.object({ dashboard: text.optional(), run: text.optional() }).strict(),
  refresh: dashboard,
  cancel: run,
};
const output = z
  .object({
    success: z.boolean(),
    dashboardSelector: text.optional(),
    runId: text.optional(),
    status: text.optional(),
    url: text.optional(),
    previewId: text.optional(),
    health: text.optional(),
    rowCount: z.number().optional(),
    inputFingerprint: text.optional(),
  })
  .passthrough();
const tools = Object.entries(inputs).map(([name, schema]) => ({
  name,
  description: 'OpenBoard local external dashboard ' + name,
  inputSchema: zodToJsonSchema(schema),
  outputSchema: zodToJsonSchema(output),
}));

// Stdio clients can only supply files inside their authorized working directory.
function checkPath(file: string) {
  const rel = relative(realpathSync('.'), realpathSync(resolve(file)));
  if (isAbsolute(rel) || rel.startsWith('..') || rel.split(/[\\/]/).some((part) => part.startsWith('.')))
    throw Error('Use a non-hidden file under the MCP working directory');
}

export async function mcp() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let id: unknown = null;
    const send = (value: object) =>
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...value }) + '\n');
    try {
      const req = JSON.parse(line);
      if (req.id === undefined) continue;
      id = req.id;
      if (req.method === 'initialize')
        send({
          result: {
            protocolVersion: '2025-06-18',
            serverInfo: { name: 'openboard', version: '1.0.0' },
            capabilities: { tools: {} },
          },
        });
      else if (req.method === 'ping') send({ result: {} });
      else if (req.method === 'tools/list') send({ result: { tools } });
      else if (req.method === 'tools/call') {
        const name = req.params.name as keyof typeof inputs;
        if (!Object.hasOwn(inputs, name)) throw Error('Unknown tool');
        const args = inputs[name].parse(req.params.arguments);
        if ('data' in args && args.data) checkPath(args.data);
        if ('artifact' in args && typeof args.artifact === 'string') checkPath(args.artifact);
        const structuredContent = output.parse({ success: true, ...(await external(name, args, checkPath)) });
        send({
          result: { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] },
        });
      } else send({ error: { code: -32601, message: 'Unknown method' } });
    } catch (error) {
      if (error instanceof SyntaxError && id === null)
        send({ error: { code: -32700, message: 'Invalid JSON' } });
      else
        send({
          result: {
            isError: true,
            content: [{ type: 'text', text: error instanceof Error ? error.message : 'Invalid request' }],
          },
        });
    }
  }
  closePreviews();
  process.exit(0);
}
