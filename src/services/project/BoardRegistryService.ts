import { existsSync } from 'node:fs';
import { assertProviderAvailable, lockSelectors, overlaps } from './Selectors.js';
import { dirname, join } from 'node:path';
import { ConfigService } from '../config/ConfigService.js';
import type { BoardConfig } from '../../types/board.js';
import { PromptHistoryService } from './PromptHistoryService.js';
import { DashboardPromptService } from './DashboardPromptService.js';

function isBoardConfig(value: unknown): value is BoardConfig {
  if (!value || typeof value !== 'object') return false;
  const board = value as Partial<BoardConfig>;
  return (
    typeof board.id === 'string' &&
    typeof board.name === 'string' &&
    typeof board.title === 'string' &&
    typeof board.outputDir === 'string' &&
    Array.isArray(board.dataFiles)
  );
}

export class BoardRegistryService {
  private config: ConfigService;

  constructor(config?: ConfigService) {
    this.config = config ?? new ConfigService();
  }

  listBoards(): BoardConfig[] {
    const raw = this.config.get('boards');
    if (!Array.isArray(raw)) return [];
    return raw.filter(isBoardConfig);
  }

  upsertBoard(board: BoardConfig): BoardConfig[] {
    const root = this.config.configPath ? dirname(this.config.configPath) : undefined;
    const lock = lockSelectors(root);
    let updated: BoardConfig[];
    try {
      const boards = this.listBoards();
      const index = boards.findIndex((b) => b.id === board.id);
      if (index < 0 || boards[index].name !== board.name || boards[index].title !== board.title) {
        assertProviderAvailable(board, root);
        if (boards.some((b, i) => i !== index && overlaps(board, b)))
          throw Error('Dashboard selector already exists. Choose another name or use update.');
      }
      updated = index >= 0 ? boards.map((b, i) => (i === index ? board : b)) : [...boards, board];
      this.config.set('boards', updated);
    } finally {
      lock.release();
    }
    new PromptHistoryService(this.config).ensure(board.id);
    return updated;
  }

  /** Restore an exact registry snapshot after a failed workspace mutation. */
  replaceBoards(boards: BoardConfig[]): BoardConfig[] {
    this.config.set('boards', boards);
    return boards;
  }

  removeBoard(id: string): BoardConfig[] {
    const updated = this.listBoards().filter((board) => board.id !== id);
    this.config.set('boards', updated);
    new PromptHistoryService(this.config).delete(id);
    new DashboardPromptService(this.config).delete(id);
    return updated;
  }

  /**
   * Master-tab generation state: a hash of the dashboard set the master
   * Overview tab was last generated against, so unchanged sets skip the
   * regeneration LLM call.
   */
  getMasterState(): { hash: string; generatedAt: string } | undefined {
    const raw = this.config.get('workspace.masterState');
    if (!raw || typeof raw !== 'object') return undefined;
    const state = raw as { hash?: unknown; generatedAt?: unknown };
    if (typeof state.hash !== 'string' || typeof state.generatedAt !== 'string') return undefined;
    return { hash: state.hash, generatedAt: state.generatedAt };
  }

  setMasterState(state: { hash: string; generatedAt: string } | undefined): void {
    if (!state) {
      this.config.delete('workspace.masterState');
      return;
    }
    this.config.set('workspace.masterState', state);
  }

  getSharedProjectDir(): string | undefined {
    const projectDir = this.config.get('workspace.projectDir');
    if (typeof projectDir !== 'string') return undefined;
    if (!existsSync(join(projectDir, 'package.json'))) return undefined;
    return projectDir;
  }

  setSharedProjectDir(projectDir: string): void {
    this.config.set('workspace.projectDir', projectDir);
  }
}

export default BoardRegistryService;
