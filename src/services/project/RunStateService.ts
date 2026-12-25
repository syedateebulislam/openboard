/**
 * RunStateService — persistent per-run state under ~/.openboard/runs/.
 *
 * One JSON file per pipeline run. Powers:
 *  - `openboard agent resume <run-id>` (continue from the failed phase)
 *  - idempotency keys (`agent create --idempotency-key`)
 *  - run history + typical phase durations (/doctor, progress ETAs)
 *  - token accounting per run
 */

import { renameSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PipelinePhase } from './pipelinePhases.js';

export type RunAction = 'create' | 'update' | 'refresh' | 'remove' | 'rollback';
export type RunStatus = 'running' | 'failed' | 'succeeded' | 'cancelled';

export interface RunPhaseRecord {
  completedAt: string;
  durationMs: number;
}

export interface RunTokenUsage {
  promptTokens: number;
  completionTokens: number;
  /** True when counts are chars/4 estimates rather than provider-reported. */
  estimated: boolean;
}

export interface RunRecord {
  pid?: number;
  heartbeat?: number;
  artifactHash?: string;
  runId: string;
  action: RunAction;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  /** Original options, replayable on resume. */
  options: Record<string, unknown>;
  idempotencyKey?: string;
  boardId?: string;
  boardName?: string;
  boardTitle?: string;
  projectDir?: string;
  currentPhase?: PipelinePhase;
  phases: Partial<Record<PipelinePhase, RunPhaseRecord>>;
  writtenFiles?: string[];
  deployUrl?: string;
  error?: string;
  errorCode?: string;
  tokenUsage?: RunTokenUsage;
}

const MAX_RUNS_KEPT = 100;

export class RunStateService {
  private cleanup = new Map<string, () => void>();
  private runsDir: string;

  constructor(configDir?: string) {
    const root = configDir
      ?? process.env.OPENBOARD_CONFIG_DIR
      ?? join(homedir(), '.openboard');
    this.runsDir = join(root, 'runs');
  }

  createRun(action: RunAction, options: Record<string, unknown>, idempotencyKey?: string): RunRecord {
    const now = new Date().toISOString();
    const record: RunRecord = {
      runId: `run-${now.slice(0, 10)}-${randomUUID().slice(0, 8)}`,
      action,
      status: 'running',
      createdAt: now,
      updatedAt: now,
      options,
      idempotencyKey,
      phases: {},
    };
    this.save(record);
    this.prune();
    return record;
  }

  save(record: RunRecord): void {
    record.updatedAt = new Date().toISOString();
    if (record.status === 'running') {
      record.pid = process.pid;
      if (!this.cleanup.has(record.runId)) {
        const stop = () => this.cancel(record, 'Interrupted by signal');
        process.prependOnceListener('SIGINT', stop);
        process.prependOnceListener('SIGTERM', stop);
        const timer = setInterval(() => this.persist(record), 10000).unref();
        this.cleanup.set(record.runId, () => {
          process.off('SIGINT', stop);
          process.off('SIGTERM', stop);
          clearInterval(timer);
        });
      }
    } else {
      this.cleanup.get(record.runId)?.();
      this.cleanup.delete(record.runId);
    }
    this.persist(record);
  }

  private persist(record: RunRecord) {
    if (record.status === 'running') record.heartbeat = Date.now();
    try {
      mkdirSync(this.runsDir, { recursive: true });
      const path = this.runPath(record.runId);
      const temp = path + '.' + process.pid;
      writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
      renameSync(temp, path);
    } catch {
      // Best-effort history. Never truncate the last usable checkpoint.
    }
  }

  private recover(record: RunRecord) {
    if (record.status !== 'running') return record;
    let stale = Date.now() - (record.heartbeat ?? Date.parse(record.updatedAt)) > 120000;
    if (record.pid) {
      try { process.kill(record.pid, 0); }
      catch (err) { if ((err as NodeJS.ErrnoException).code === 'ESRCH') stale = true; }
    }
    if (stale) this.fail(record, 'Interrupted before completion', 'E_INTERRUPTED');
    return record;
  }

  get(runId: string): RunRecord | undefined {
    const path = this.runPath(runId);
    if (!existsSync(path)) return undefined;
    try {
      return this.recover(JSON.parse(readFileSync(path, 'utf-8')));
    } catch {
      return undefined;
    }
  }

  /** Discard a run that turned out not to need tracking (e.g. a chat turn that wrote no files). */
  remove(runId: string): void {
    this.cleanup.get(runId)?.();
    this.cleanup.delete(runId);
    try {
      const path = this.runPath(runId);
      if (existsSync(path)) unlinkSync(path);
    } catch {
      // best-effort
    }
  }

  list(limit = 20): RunRecord[] {
    if (!existsSync(this.runsDir)) return [];
    const records: RunRecord[] = [];
    for (const file of readdirSync(this.runsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        records.push(this.recover(JSON.parse(readFileSync(join(this.runsDir, file), 'utf-8'))));
      } catch {
        // skip unreadable record
      }
    }
    return records
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  /** Latest succeeded run for an idempotency key, if any. */
  findByIdempotencyKey(key: string): RunRecord | undefined {
    return this.list(MAX_RUNS_KEPT).find(
      (run) => run.idempotencyKey === key && run.status === 'succeeded',
    );
  }

  /**
   * Mark a phase as started; completes the previous phase with its duration.
   */
  markPhase(record: RunRecord, phase: PipelinePhase): void {
    const now = new Date();
    if (record.currentPhase && record.currentPhase !== phase && record.currentPhase !== 'done') {
      const started = new Date(record.updatedAt).getTime();
      record.phases[record.currentPhase] = {
        completedAt: now.toISOString(),
        durationMs: Math.max(0, now.getTime() - started),
      };
    }
    record.currentPhase = phase;
    this.save(record);
  }

  complete(record: RunRecord, fields: Partial<RunRecord> = {}): void {
    Object.assign(record, fields);
    record.status = 'succeeded';
    record.currentPhase = 'done';
    this.save(record);
  }

  fail(record: RunRecord, error: string, errorCode?: string, fields: Partial<RunRecord> = {}): void {
    Object.assign(record, fields);
    record.status = 'failed';
    record.error = error;
    record.errorCode = errorCode;
    this.save(record);
  }

  /** Mark a run as stopped by the user (e.g. /stop) — the "leftover task" record /resume looks for. */
  cancel(record: RunRecord, note?: string, fields: Partial<RunRecord> = {}): void {
    Object.assign(record, fields);
    record.status = 'cancelled';
    record.error = note ?? 'Stopped by user';
    this.save(record);
  }

  addTokenUsage(record: RunRecord, usage: RunTokenUsage): void {
    const existing = record.tokenUsage;
    record.tokenUsage = existing
      ? {
          promptTokens: existing.promptTokens + usage.promptTokens,
          completionTokens: existing.completionTokens + usage.completionTokens,
          estimated: existing.estimated || usage.estimated,
        }
      : usage;
    this.save(record);
  }

  /** Median duration of a phase across recent succeeded runs (ms), if known. */
  typicalPhaseDuration(phase: PipelinePhase): number | undefined {
    const durations = this.list(MAX_RUNS_KEPT)
      .filter((run) => run.status === 'succeeded')
      .map((run) => run.phases[phase]?.durationMs)
      .filter((ms): ms is number => typeof ms === 'number' && ms > 0)
      .sort((a, b) => a - b);
    if (durations.length === 0) return undefined;
    return durations[Math.floor(durations.length / 2)];
  }

  /** Aggregate stats for /doctor: counts and most common failure phase. */
  summarize(limit = 50): {
    total: number;
    succeeded: number;
    failed: number;
    failuresByPhase: Record<string, number>;
    totalTokens: number;
  } {
    const runs = this.list(limit);
    const failuresByPhase: Record<string, number> = {};
    let totalTokens = 0;
    let succeeded = 0;
    let failed = 0;
    for (const run of runs) {
      if (run.status === 'succeeded') succeeded++;
      if (run.status === 'failed') {
        failed++;
        const phase = run.currentPhase ?? 'unknown';
        failuresByPhase[phase] = (failuresByPhase[phase] ?? 0) + 1;
      }
      if (run.tokenUsage) {
        totalTokens += run.tokenUsage.promptTokens + run.tokenUsage.completionTokens;
      }
    }
    return { total: runs.length, succeeded, failed, failuresByPhase, totalTokens };
  }

  private prune(): void {
    try {
      const all = this.list(Number.MAX_SAFE_INTEGER);
      for (const stale of all.slice(MAX_RUNS_KEPT)) {
        if (stale.status !== 'running') unlinkSync(this.runPath(stale.runId));
      }
    } catch {
      // best-effort
    }
  }

  private runPath(runId: string): string {
    // runIds are generated internally (date + uuid slice); sanitize anyway.
    const safe = runId.replace(/[^A-Za-z0-9_-]/g, '');
    return join(this.runsDir, `${safe}.json`);
  }
}

export default RunStateService;
