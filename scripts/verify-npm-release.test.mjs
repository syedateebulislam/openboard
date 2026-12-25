import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkPublicRelease, waitForPublicRelease } from './verify-npm-release.mjs';
const version = '2.5.0';
const url = 'https://registry.npmjs.org/openboard-cli/-/openboard-cli-2.5.0.tgz';
const bytes = Buffer.from('verified test tarball');
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
const metadata = (latest = version, visible = true) => ({ 'dist-tags': { latest }, versions: visible ? { [version]: { dist: { integrity, tarball: url } } } : {} });
const fetchSequence = (...responses) => async () => {
  assert.ok(responses.length, 'unexpected extra fetch');
  return responses.shift();
};
const json = (data) => Response.json(data);
const tar = () => new Response(bytes);
const missing = () => new Response(null, { status: 404 });
test('validating version and stale latest are pending, not success', async () => {
  assert.equal((await checkPublicRelease({ version, fetchFn: fetchSequence(json(metadata('2.4.10', false))) })).ready, false);
  assert.equal((await checkPublicRelease({ version, fetchFn: fetchSequence(json(metadata('2.4.10'))) })).ready, false);
});
test('public metadata alone is insufficient when tarball CDN returns 404', async () => {
  assert.equal((await checkPublicRelease({ version, fetchFn: fetchSequence(json(metadata()), missing()) })).ready, false);
});
test('accepts latest, exact version and matching tested artifact', async () => {
  assert.deepEqual(await checkPublicRelease({ version, expectedSha256, fetchFn: fetchSequence(json(metadata()), tar()) }), { ready: true, latest: version });
});
test('unchanged older published version can be verified without changing latest', async () => {
  assert.equal((await checkPublicRelease({ version, requireLatest: false, fetchFn: fetchSequence(json(metadata('2.6.0')), tar()) })).ready, true);
});
test('rejects corrupt tarball or mismatch against the tested CI artifact', async () => {
  await assert.rejects(checkPublicRelease({ version, fetchFn: fetchSequence(json(metadata()), new Response('wrong')) }), /integrity mismatch/);
  await assert.rejects(checkPublicRelease({ version, expectedSha256: '0'.repeat(64), fetchFn: fetchSequence(json(metadata()), tar()) }), /differs from/);
});
test('recovery polls public metadata then returns when exact tarball is available', async () => {
  let time = 0;
  const result = await waitForPublicRelease({ version, expectedSha256, fetchFn: fetchSequence(json(metadata('2.4.10', false)), json(metadata()), missing(), json(metadata()), tar()) }, { timeoutMs: 100, intervalMs: 10, now: () => time, sleep: async ms => { time += ms; }, log: () => {} });
  assert.equal(result.ready, true);
  assert.equal(time, 20);
});
test('timeout instructs verification-only retry, without publishing', async () => {
  let time = 0;
  await assert.rejects(waitForPublicRelease({ version, fetchFn: async () => missing() }, { timeoutMs: 25, intervalMs: 10, now: () => time, sleep: async ms => { time += ms; }, log: () => {} }), /rerun only this verification job, not publishing/);
  assert.equal(time, 25);
});
