import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

import { join, resolve, extname } from 'node:path';
import { existsSync, lstatSync, statSync, rmSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  AGENT_DEFAULT_PROMPT,
  DASHBOARD_PROMPTS,
  type DashboardType,
} from '../../config/dashboardPrompts.js';
import { SYSTEM_PROMPT, SYSTEM_PROMPT_LOW } from '../llm/prompts/systemPrompt.js';
import { createBoardConfig } from '../../config/boardPresets.js';
import { DataParserService } from '../data/DataParserService.js';
import { externalDir, lockSelectors, overlaps } from '../project/Selectors.js';
import { BoardRegistryService } from '../project/BoardRegistryService.js';
import { profile, render, specSchema, tags, validate, type View } from './Renderer.js';

const dir = externalDir();
const path = join(dir, 'registry.json');
type Source = {
  validatedImport?: boolean;
  file: string;
  fingerprint: string;
  fields: ReturnType<typeof profile>;
  rowCount: number;
};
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
    createdAt?: string;
    updatedAt?: string;
  };
type Board = View & Source & Design & { revision: string; runId: string; artifactHash: string };
type State = { epoch?: string; boards: Board[]; runs: Run[] };
export type Options = {
  dashboard?: string;
  name?: string;
  type?: string;
  quality?: string;
  data?: string;
  run?: string;
  previewId?: string;
  prompt?: string;
  artifact?: string;
  idempotencyKey?: string;
};
function read(): State {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { boards: [], runs: [] };
}
function save(state: State) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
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
  const parsed = await DataParserService.parse(file, {
    maxRows: 100000,
    strict: true,
    maxJsonBytes: 16777216,
  });
  if (hash(readFileSync(file)) !== fingerprint) throw Error('Input changed while parsing');
  return {
    source: {
      validatedImport: true,
      file,
      fingerprint,
      fields: profile(parsed),
      rowCount: parsed.rows.length,
    },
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

export function externalRuns() {
  const state = read();
  return state.runs.map((r) => ({
    runId: r.id,
    dashboard: r.title,
    dashboardSelector: r.selector,
    generation: 'external',
    action: r.base ? 'update' : 'create',
    status: r.status,
    createdAt: r.createdAt ?? null,
    updatedAt: r.updatedAt ?? null,
  }));
}

function checkName(state: State, identity: { selector: string; title: string }, except?: Run) {
  if (new BoardRegistryService().listBoards().some((b) => overlaps(b, identity)))
    throw Error('Selector belongs to a provider dashboard. Choose another name.');
  if (state.boards.some((b) => overlaps(b, identity)))
    throw Error('Already exists. Prepare with --dashboard to update');
  if (
    state.runs.some(
      (r) =>
        !r.base &&
        r.status === 'awaiting_artifact' &&
        r !== except &&
        overlaps({ title: r.title, selector: r.selector }, identity),
    )
  )
    throw Error('Selector reserved. Resume or cancel the pending run in agent runs.');
}

function resolveBoard(state: State, selector: string) {
  if (selector.startsWith('external:')) return state.boards.find((b) => b.selector === selector.slice(9));
  if (selector.startsWith('provider:')) return undefined;
  const matches = state.boards.filter((b) => overlaps(b, { title: selector }));
  if (
    matches.length > 1 ||
    (matches.length && new BoardRegistryService().listBoards().some((b) => overlaps(b, { title: selector })))
  )
    throw Error('Ambiguous dashboard. Use external:<slug> or provider:<id> from agent list.');
  return matches[0];
}
export function isExternal(selector: string) {
  return !!resolveBoard(read(), selector);
}

// Provider removal may involve an existing deployment. Do it first and
// preserve local snapshots on failure. Report partial effects to the CLI.
export async function removeDashboards(selector: string | undefined, removeProvider: () => Promise<void>) {
  const lock = lockSelectors();
  try {
    const state = read();
    const board = selector ? resolveBoard(state, selector) : undefined;
    if (selector && !board) throw Error('Unknown external dashboard. Use agent list.');
    const provider = !selector && new BoardRegistryService().listBoards().length > 0;
    if (!provider && !state.boards.length && !state.runs.length) throw Error('No dashboards are registered.');
    if (provider) {
      await removeProvider();
      if (new BoardRegistryService().listBoards().length) throw Error('Provider dashboards remain');
    }
    const remaining = board ? state.boards.filter((b) => b !== board) : [];
    const runs = board ? state.runs.filter((r) => r.selector !== board.selector) : [];
    if (state.boards.length || state.runs.length) save({ boards: remaining, runs, epoch: randomUUID() });
    return {
      removedExternal: state.boards.length - remaining.length,
      removedExternalRuns: state.runs.length - runs.length,
    };
  } finally {
    lock.release();
  }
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
    generation: 'external',
    createdAt: r.createdAt ?? null,
    updatedAt: r.updatedAt ?? null,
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
const previews = new Map<string, () => void>();
export function closePreviews() {
  for (const stop of previews.values()) stop();
}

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
  const previewId = randomUUID();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stamp: string | undefined;
  function stop() {
    clearInterval(timer);
    previews.delete(previewId);
    server.close();
    server.closeAllConnections();
  }
  // A deletion changes the epoch of the entire multi-tab snapshot.
  // Recheck before serving bytes, even between periodic shutdown checks.
  function valid() {
    if (!keep) return true;
    try {
      const stat = statSync(path, { bigint: true });
      const next = stat.ino + ':' + stat.ctimeNs;
      if (stamp !== next && read().epoch !== state.epoch) return false;
      stamp = next;
      return true;
    } catch {
      return false;
    }
  }
  const server = createServer((req, res) => {
    try {
      if (!valid()) {
        stop();
        return;
      }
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
  else {
    timer = setInterval(() => {
      if (!valid()) stop();
    }, 500);
    previews.set(previewId, stop);
  }
  return { previewId, url, health: 'ok', pid: process.pid, dashboardSelector: board.selector };
}

export async function external(action: string, o: Options, checkPath?: (file: string) => void) {
  if (action === 'stop_preview') {
    const stop = previews.get(o.previewId ?? '');
    if (!stop) throw Error('Unknown preview in this session');
    stop();
    return { previewId: o.previewId, status: 'stopped' };
  }
  const lock = lockSelectors();
  try {
    const state = read();
    if (o.run && o.dashboard) throw Error('Choose a run or dashboard, not both');
    const board = o.dashboard ? resolveBoard(state, o.dashboard) : undefined;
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
      if (!board) checkName(state, { selector: name, title });
      const now = new Date().toISOString();
      const run: Run = {
        ...source,
        createdAt: now,
        updatedAt: now,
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
      if (board.validatedImport && board.fingerprint === hash(readFileSync(filePath(board.file))))
        return { ...summary(board), reused: true };
      const { source, rows } = await load(board.file);
      const shape = (s: Source) => JSON.stringify(s.fields.map((f) => [f.name, f.type]).sort());
      if (shape(board) !== shape(source))
        throw Error('Schema changed. Prepare a new artifact with --dashboard');
      Object.assign(board, source, { generatedAt: new Date().toISOString(), rows, revision: randomUUID() });
      render(board, state.boards);
      await serve(state, board, false);
      if (hash(readFileSync(board.file)) !== board.fingerprint) throw Error('Input changed. Retry refresh');
      save(state);
      return summary(board);
    }
    const run = state.runs.find((r) => r.id === o.run);
    if (!run) throw Error('Unknown external run');
    checkPath?.(run.file);
    if (action === 'resume' && run.status === 'cancelled') throw Error('Run cancelled. Prepare a new run.');
    if (action === 'status' || action === 'resume') return describe(run);
    if (action === 'cancel') {
      if (run.status === 'succeeded') throw Error('Already committed');
      if (run.status !== 'cancelled') run.updatedAt = new Date().toISOString();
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
      if (!current.validatedImport) await load(run.file);
      return { ...summary(current), reused: true };
    }
    if (current?.revision !== run.base) throw Error('Dashboard changed. Prepare again');
    if (!run.base) checkName(state, { selector: run.selector, title: run.title }, run);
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
    run.updatedAt = new Date().toISOString();
    run.status = 'succeeded';
    run.artifactHash = artifactHash;
    save(state);
    return { ...summary(next), status: run.status, health: 'ok' };
  } finally {
    lock.release();
  }
}
