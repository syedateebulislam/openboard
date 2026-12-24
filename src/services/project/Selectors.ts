import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizeBoardName } from '../../config/boardPresets.js';
import { ProjectLockService } from './ProjectLockService.js';

export const configRoot = () => process.env.OPENBOARD_CONFIG_DIR ?? join(homedir(), '.openboard');
export const externalDir = (root = configRoot()) => join(root, 'external');

// Preserve legacy space/underscore/hyphen aliases as well as the generated slug.
type Identity = { id?: string; name?: string; title: string; selector?: string };
function keys(value: string) {
  return value.trim()
    ? [
        value
          .trim()
          .toLowerCase()
          .replace(/[\s_-]+/g, '-'),
        sanitizeBoardName(value),
      ].filter(Boolean)
    : [];
}
export function overlaps(a: Identity, b: Identity) {
  const aliases = (i: Identity) => [i.id, i.name, i.selector, i.title].flatMap((v) => keys(v ?? ''));
  const names = new Set(aliases(a));
  return aliases(b).some((k) => names.has(k));
}

// Every new identity is checked under this same lock. Never wait while
// holding another workspace lock. Contenders fail and can retry.
export function lockSelectors(root = configRoot()) {
  const dir = externalDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = ProjectLockService.acquire(dir, true);
  if (!lock.success) throw Error(lock.error);
  return lock;
}

export function assertProviderAvailable(board: Identity, root = configRoot()) {
  const path = join(externalDir(root), 'registry.json');
  if (!existsSync(path)) return;
  const state = JSON.parse(readFileSync(path, 'utf8')) as {
    boards: Identity[];
    runs: (Identity & { status: string })[];
  };
  if (
    state.boards.some((b) => overlaps(board, b)) ||
    state.runs.some(
      (r) => r.status === 'awaiting_artifact' && overlaps(board, { selector: r.selector, title: r.title }),
    )
  )
    throw Error(
      'Selector reserved by an external dashboard or pending run. Choose another name or cancel the pending run.',
    );
}
