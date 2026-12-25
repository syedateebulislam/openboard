import { describe, expect, it } from 'vitest';
import { releaseDecision } from '../../scripts/check-npm-release.mjs';

const metadata = {
  'dist-tags': { latest: '2.4.10' },
  versions: { '2.4.9': {}, '2.4.10': {} },
};

describe('npm release gate', () => {
  it('publishes only a new stable version', () => {
    expect(releaseDecision('2.5.0', metadata)).toEqual({
      version: '2.5.0', publish: true, reason: 'unpublished stable version',
    });
  });
  it('skips versions already published, including earlier versions', () => {
    expect(releaseDecision('2.4.10', metadata).publish).toBe(false);
    expect(releaseDecision('2.4.9', metadata).publish).toBe(false);
  });
  it('refuses an unpublished downgrade', () => {
    expect(() => releaseDecision('2.4.8', metadata)).toThrow(/not newer/);
  });
  it('compares versions numerically', () => {
    expect(releaseDecision('2.4.11', metadata).publish).toBe(true);
    expect(releaseDecision('2.10.0', metadata).publish).toBe(true);
  });
  it.each(['2.5.0-beta.1', '02.5.0', '2.5', 'not-a-version'])('rejects non-stable %s', (version) => {
    expect(() => releaseDecision(version, metadata)).toThrow(/stable x.y.z/);
  });
  it('fails closed if registry data is unavailable or incomplete', () => {
    expect(() => releaseDecision('2.5.0', {})).toThrow(/metadata/);
    expect(() => releaseDecision('2.5.0', { versions: {} })).toThrow(/stable x.y.z/);
  });
});
