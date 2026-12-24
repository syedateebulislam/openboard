import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  AGENT_DEFAULT_PROMPT,
  DASHBOARD_PROMPTS,
  type DashboardType,
} from '../../config/dashboardPrompts.js';
import { SYSTEM_PROMPT, SYSTEM_PROMPT_LOW } from '../llm/prompts/systemPrompt.js';
import { createBoardConfig } from '../../config/boardPresets.js';
import { DataParserService } from '../data/DataParserService.js';
import { ProjectLockService } from '../project/ProjectLockService.js';
import { profile, render, specSchema, tags, validate, type View } from './Renderer.js';

const dir = join(process.env.OPENBOARD_CONFIG_DIR ?? join(homedir(), '.openboard'), 'external');
const path = join(dir, 'registry.json');
type Source = { file: string; fingerprint: string; fields: ReturnType<typeof profile>; rowCount: number };
type Design = { category?: DashboardType; quality?: 'high' | 'low' };
type Run = Source &
  Design & {
    id: string;
    selector: string;
    title: string;
    base?: string;
    intent: string;
    key?: string;
    status: 'awaiting_artifact' | 'cancelled' | 'succeeded';
    artifactHash?: string;
  };
type Board = View & Source & Design & { revision: string; runId: string; artifactHash: string };
type State = { boards: Board[]; runs: Run[] };
export type Options = {
  dashboard?: string;
  name?: string;
  type?: string;
  quality?: string;
  data?: string;
  run?: string;
  prompt?: string;
  artifact?: string;
  idempotencyKey?: string;
};
function read(): State {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { boards: [], runs: [] };
}
function save(state: State) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function filePath(input: string, artifact = false) {
  if (input.split(/[\\/]/).includes('..')) throw Error('Parent traversal is not allowed');
  const file = resolve(input);
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.size > (artifact ? 65536 : 16777216) ||
    !(artifact ? ['.json'] : ['.csv', '.json', '.xlsx']).includes(extname(file).toLowerCase())
  )
    throw Error('Unsupported file type, link or size');
  return file;
}
async function load(input: string) {
  const file = filePath(input);
  const fingerprint = hash(readFileSync(file));
  const parsed = await DataParserService.parse(file, { maxRows: 100000 });
  if (hash(readFileSync(file)) !== fingerprint) throw Error('Input changed while parsing');
  return {
    source: { file, fingerprint, fields: profile(parsed), rowCount: parsed.rows.length },
    rows: parsed.rows,
  };
}
function summary(b: Board) {
  return {
    dashboard: b.title,
    dashboardSelector: b.selector,
    generation: 'external',
    target: 'local',
    runId: b.runId,
    artifactHash: b.artifactHash,
    inputFingerprint: b.fingerprint,
    rowCount: b.rowCount,
    revision: b.revision,
  };
}
export function externalBoards() {
  return read().boards.map(summary);
}
// Export only static package guidance. Never compose a provider request here:
// the latter may contain prompt history, local filenames and sampled rows.
export function designContract({ category, quality = 'high' }: Design) {
  const prompt = category ? DASHBOARD_PROMPTS[category] : AGENT_DEFAULT_PROMPT;
  const lines = prompt.split('\n');
  return {
    version: 1,
    category: category ?? 'agent-default',
    quality,
    source: 'prompts/dashboard/' + (category ?? 'agent-default') + '.md',
    purpose: lines[0],
    suggestions: lines.filter((line) => /^- Choose .*?(KPI|Recharts)/i.test(line)),
    style: SYSTEM_PROMPT.split('\n').find((line) => line.startsWith('- Visual language:')),
    layout:
      quality === 'low'
        ? SYSTEM_PROMPT_LOW.split('\n').filter((line) => /^[23]\. /.test(line))
        : SYSTEM_PROMPT.split('\n').filter((line) => /^-( After the header| Every chart lives)/.test(line)),
    instructions:
      'Return DashboardSpec v1 JSON only. Use exact field names. Native shell supplies navigation, theme, DashboardHeader, metric cards and Recharts. Only bar and column charts are supported. For low quality choose 1–3 metrics and one chart. Skip unsupported suggestions.',
    slots: ['Metrics', 'Charts'],
  };
}
function describe(r: Run) {
  return {
    runId: r.id,
    status: r.status,
    dashboardSelector: r.selector,
    title: r.title,
    inputFingerprint: r.fingerprint,
    artifactHash: r.artifactHash,
    intent: r.intent,
    profile: { fields: r.fields, rowCount: r.rowCount },
    contract: {
      version: 1,
      generation: 'external',
      target: 'local',
      design: designContract(r),
      schema: zodToJsonSchema(specSchema),
      tags,
    },
  };
}

// The preview holds one immutable snapshot. Only capability-prefixed GETs
// can select registered views. Fixed assets are built from trusted templates
// at package build time. Never resolve a request path on the filesystem.
async function serve(state: State, board: Board, keep: boolean) {
  const prefix = '/' + randomUUID() + '/';
  const base = new URL(
    import.meta.url.endsWith('.ts') ? '../../../dist/preview/' : './preview/',
    import.meta.url,
  );
  const assets = new Map([
    ['assets/app.js', { type: 'text/javascript', bytes: readFileSync(new URL('app.js', base)) }],
    ['assets/style.css', { type: 'text/css', bytes: readFileSync(new URL('style.css', base)) }],
  ]);
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const target = state.boards.find((b) => url.pathname === prefix + b.selector);
      const asset = assets.get(url.pathname.slice(prefix.length));
      if (
        !url.pathname.startsWith(prefix) ||
        (!target && !asset) ||
        req.method !== 'GET' ||
        req.headers.host !== '127.0.0.1:' + port
      ) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (asset) {
        res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store' }).end(asset.bytes);
        return;
      }
      if (!target) throw new Error('Missing preview target');
      const html = render(target, state.boards, url.searchParams);
      res
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'content-security-policy':
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        })
        .end(html);
    } catch {
      res.writeHead(500).end();
    }
  });
  let port = 0;
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ok);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw Error('Preview unavailable');
  }
  port = address.port;
  const url = 'http://127.0.0.1:' + port + prefix + board.selector;
  try {
    for (const [name, asset] of assets) {
      const response = await fetch(new URL('./' + name, url), { signal: AbortSignal.timeout(10000) });
      if (
        !response.ok ||
        !asset.bytes.length ||
        !asset.bytes.equals(Buffer.from(await response.arrayBuffer()))
      )
        throw Error('Missing preview asset ' + name);
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok || !(await response.text()).includes('data-dashboard="' + board.selector + '"'))
      throw Error('Preview failed health check');
  } catch (error) {
    server.close();
    throw error;
  }
  if (!keep) server.close();
  return { url, health: 'ok', pid: process.pid, dashboardSelector: board.selector };
}

export async function external(action: string, o: Options, checkPath?: (file: string) => void) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = ProjectLockService.acquire(dir);
  if (!lock.success) throw Error(lock.error);
  try {
    const state = read(),
      board = state.boards.find((b) => b.selector === o.dashboard);
    if (action === 'prepare') {
      if (o.dashboard && !board) throw Error('Unknown dashboard');
      if (o.dashboard && o.name) throw Error('Choose --name for create or --dashboard for update');
      const { name: selector, title } = createBoardConfig(board?.title ?? o.name ?? '');
      const name = board?.selector ?? selector;
      if (!name || name.length > 80) throw Error('Use a short alphanumeric dashboard name');
      if (!o.data && !board) throw Error('Provide --data and --name for create');
      checkPath?.(o.data ?? board!.file);
      const { source } = await load(o.data ?? board?.file ?? '');
      const category = o.type ?? board?.category;
      if (category !== undefined && !Object.hasOwn(DASHBOARD_PROMPTS, category))
        throw Error('Unknown dashboard type');
      const quality = o.quality ?? board?.quality ?? 'high';
      if (quality !== 'high' && quality !== 'low') throw Error('Choose high or low quality');
      const intent = o.prompt ?? '';
      if (
        /(?:sk-|ghp_|github_pat_|Bearer\s+|(?:password|secret|token|api.?key)\s*[:=])/i.test(
          title + ' ' + intent,
        )
      )
        throw Error('Remove credentials from the title and prompt');
      const existing = o.idempotencyKey && state.runs.find((r) => r.key === o.idempotencyKey);
      if (existing) {
        if (
          existing.category !== category ||
          (existing.quality ?? 'high') !== quality ||
          existing.selector !== name ||
          existing.fingerprint !== source.fingerprint ||
          existing.file !== source.file ||
          existing.intent !== intent ||
          existing.title !== title ||
          !!existing.base !== !!board
        )
          throw Error('Idempotency key conflict');
        return describe(existing);
      }
      if (!board && state.boards.some((b) => b.selector === name))
        throw Error('Already exists. Prepare with --dashboard to update');
      const run: Run = {
        ...source,
        category: category as DashboardType | undefined,
        quality,
        id: 'ext-' + randomUUID(),
        selector: name,
        title,
        intent,
        key: o.idempotencyKey,
        base: board?.revision,
        status: 'awaiting_artifact',
      };
      state.runs.push(run);
      save(state);
      return describe(run);
    }
    if (action === 'preview' || action === 'refresh' || (action === 'status' && !o.run)) {
      if (!board) throw Error('Unknown dashboard');
      if (checkPath) for (const b of state.boards) checkPath(b.file);
      if (action === 'preview') return await serve(state, board, true);
      if (action === 'status')
        return {
          ...summary(board),
          status: 'ready',
          dataStale: !existsSync(board.file) || hash(readFileSync(board.file)) !== board.fingerprint,
        };
      if (board.fingerprint === hash(readFileSync(filePath(board.file))))
        return { ...summary(board), reused: true };
      const { source, rows } = await load(board.file);
      const shape = (s: Source) => JSON.stringify(s.fields.map((f) => [f.name, f.type]).sort());
      if (shape(board) !== shape(source))
        throw Error('Schema changed. Prepare a new artifact with --dashboard');
      Object.assign(board, source, { generatedAt: new Date().toISOString(), rows, revision: randomUUID() });
      await serve(state, board, false);
      if (hash(readFileSync(board.file)) !== board.fingerprint) throw Error('Input changed. Retry refresh');
      save(state);
      return summary(board);
    }
    const run = state.runs.find((r) => r.id === o.run);
    if (!run) throw Error('Unknown external run');
    checkPath?.(run.file);
    if (action === 'status' || action === 'resume') return describe(run);
    if (action === 'cancel') {
      if (run.status === 'succeeded') throw Error('Already committed');
      run.status = 'cancelled';
      save(state);
      return describe(run);
    }
    if (action !== 'apply' || run.status === 'cancelled') throw Error('Expected an active apply run');
    if (!o.artifact) throw Error('Provide --artifact dashboard.json');
    const bytes = readFileSync(filePath(o.artifact, true));
    const artifactHash = hash(bytes);
    const current = state.boards.find((b) => b.selector === run.selector);
    if (run.status === 'succeeded') {
      if (
        current?.runId !== run.id ||
        run.artifactHash !== artifactHash ||
        current.fingerprint !== run.fingerprint ||
        hash(readFileSync(run.file)) !== run.fingerprint
      )
        throw Error('Already committed or superseded');
      return { ...summary(current), reused: true };
    }
    if (current?.revision !== run.base) throw Error('Dashboard changed. Prepare again');
    const { source, rows } = await load(run.file);
    if (source.fingerprint !== run.fingerprint) throw Error('Input changed. Prepare again');
    let input: unknown;
    try {
      input = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw Error('Malformed artifact JSON');
    }
    const spec = specSchema.parse(input);
    validate(spec, source.fields);
    const next: Board = {
      ...source,
      category: run.category,
      quality: run.quality,
      generatedAt: new Date().toISOString(),
      selector: run.selector,
      title: run.title,
      rows,
      spec,
      artifactHash,
      revision: randomUUID(),
      runId: run.id,
    };
    if (current) state.boards[state.boards.indexOf(current)] = next;
    else state.boards.push(next);
    render(next, state.boards);
    await serve(state, next, false);
    if (hash(readFileSync(run.file)) !== run.fingerprint) throw Error('Input changed. Prepare again');
    run.status = 'succeeded';
    run.artifactHash = artifactHash;
    save(state);
    return { ...summary(next), status: run.status, health: 'ok' };
  } finally {
    lock.release();
  }
}
