/**
 * Decide whether a stable main build is a new public release.
 * Fail closed on invalid metadata/network errors or older versions.
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const registry = 'https://registry.npmjs.org';
const packageName = 'openboard-cli';

function parseStable(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error('Automatic npm release requires a stable x.y.z version; got ' + String(version));
  const parts = version.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) throw new Error('Invalid version number');
  return parts;
}

export function releaseDecision(version, metadata) {
  const next = parseStable(version);
  if (!metadata || typeof metadata.versions !== 'object' || metadata.versions === null)
    throw new Error('Missing npm version metadata');
  const latest = metadata['dist-tags']?.latest;
  const current = parseStable(latest);
  if (Object.hasOwn(metadata.versions, version)) return { version, publish: false, reason: 'already published' };
  const difference = next.findIndex((n, i) => n !== current[i]);
  if (difference === -1 || next[difference] < current[difference])
    throw new Error('Refusing to publish a version not newer than npm latest (' + latest + ')');
  return { version, publish: true, reason: 'unpublished stable version' };
}

async function main() {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  if (pkg.name !== packageName) throw new Error('Unexpected package name');
  const response = await fetch(registry + '/' + packageName, {
    headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('Unable to verify npm registry version: HTTP ' + response.status);
  const result = releaseDecision(pkg.version, await response.json());
  console.error(packageName + '@' + result.version + ': ' + result.reason);
  console.log('version=' + result.version);
  console.log('publish=' + result.publish);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
