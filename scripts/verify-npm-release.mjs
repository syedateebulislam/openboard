/** Public, credential-free verification. An accepted npm publish can remain under review. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const registry = 'https://registry.npmjs.org';
const name = 'openboard-cli';
const hash = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding);

export async function checkPublicRelease({ version, requireLatest = true, expectedSha256, fetchFn = fetch }) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Expected a stable release version');
  const request = async (url, accept) => {
    try {
      const response = await fetchFn(url, { headers: { accept, 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(10000) });
      return response.ok ? response : null;
    } catch { return null; }
  };
  const metadataResponse = await request(registry + '/' + name, 'application/vnd.npm.install-v1+json');
  if (!metadataResponse) return { ready: false, reason: 'registry metadata unavailable' };
  let metadata;
  try { metadata = await metadataResponse.json(); } catch { return { ready: false, reason: 'registry metadata unreadable' }; }
  const release = metadata?.versions?.[version];
  const latest = metadata?.['dist-tags']?.latest;
  if (!release) return { ready: false, reason: 'exact version not public yet' };
  if (requireLatest && latest !== version) return { ready: false, reason: 'latest tag has not reached ' + version };
  // Verify the tarball itself: metadata can become visible before the CDN serves the file.
  const url = registry + '/' + name + '/-/' + name + '-' + version + '.tgz';
  const integrity = release.dist?.integrity;
  if (release.dist?.tarball !== url || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity ?? '')) throw new Error('Unexpected public tarball URL or missing SHA-512 integrity');
  const tarballResponse = await request(url, 'application/octet-stream');
  if (!tarballResponse) return { ready: false, reason: 'public tarball not available yet' };
  let bytes;
  try { bytes = Buffer.from(await tarballResponse.arrayBuffer()); } catch { return { ready: false, reason: 'tarball download incomplete' }; }
  if ('sha512-' + hash('sha512', bytes, 'base64') !== integrity) throw new Error('Public tarball integrity mismatch');
  if (expectedSha256 && hash('sha256', bytes, 'hex') !== expectedSha256) throw new Error('Public tarball differs from the tested CI artifact');
  return { ready: true, latest };
}

export async function waitForPublicRelease(options, { timeoutMs = 3600000, intervalMs = 30000, now = Date.now, sleep = delay, log = console.log } = {}) {
  const deadline = now() + timeoutMs;
  while (true) {
    const result = await checkPublicRelease(options);
    if (result.ready) return result;
    log('Waiting for npm public availability: ' + result.reason);
    const remaining = deadline - now();
    if (remaining <= 0) throw new Error('Public verification timed out. Check npm Versions for automated validation; rerun only this verification job, not publishing.');
    await sleep(Math.min(intervalMs, remaining));
  }
}

async function main() {
  const version = process.env.VERSION;
  const requireLatest = process.env.REQUIRE_LATEST === 'true';
  let expectedSha256;
  if (process.env.RELEASE_CHECKSUM_FILE) {
    const text = await readFile(process.env.RELEASE_CHECKSUM_FILE, 'utf8');
    const match = /^([a-f0-9]{64})  release\/openboard-cli-(\d+\.\d+\.\d+)\.tgz\s*$/.exec(text);
    if (!match || match[2] !== version) throw new Error('Invalid expected artifact checksum');
    expectedSha256 = match[1];
  }
  const result = await waitForPublicRelease({ version, requireLatest, expectedSha256 });
  console.log('Verified public ' + name + '@' + version + ' (latest=' + result.latest + ') and tarball integrity');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
