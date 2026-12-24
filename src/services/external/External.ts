import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { createBoardConfig } from '../../config/boardPresets.js';
import { DataParserService } from '../data/DataParserService.js';
import { ProjectLockService } from '../project/ProjectLockService.js';
import { profile, render, specSchema, tags, validate, type View } from './Renderer.js';

const dir = join(process.env.OPENBOARD_CONFIG_DIR ?? join(homedir(), '.openboard'), 'external');
const path = join(dir, 'registry.json');
type Source = { file: string; fingerprint: string; fields: ReturnType<typeof profile>; rowCount: number };
type Run = Source & {
  id: string;
  selector: string;
  title: string;
  base?: string;
  intent: string;
  key?: string;
  status: 'awaiting_artifact' | 'cancelled' | 'succeeded';
  artifactHash?: string;
};
type Board = View & Source & { revision: string; runId: string; artifactHash: string };
type State = { boards: Board[]; runs: Run[] };
export type Options = {
  dashboard?: string;
  name?: string;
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
      schema: zodToJsonSchema(specSchema),
      tags,
    },
  };
}

// The preview holds one immutable snapshot. Only capability-prefixed GETs
// can select registered views. No filesystem routing or client-side scripts.
async function serve(state: State, board: Board, keep: boolean) {
  const prefix = '/' + randomUUID() + '/';
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const target = state.boards.find((b) => url.pathname === prefix + b.selector);
      if (!target || req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + port) {
        res.writeHead(404).end();
        return;
      }
      const html = render(target, state.boards, url.searchParams);
      res
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'content-security-policy':
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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
      Object.assign(board, source, { rows, revision: randomUUID() });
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
