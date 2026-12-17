import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  checkForAppUpdate,
  compareSemver,
  CURRENT_APP_VERSION,
  getUpdateCheckRepoSlug,
  isNewerVersion,
  parseSemver,
} from './version';

describe('app-version semver helpers', () => {
  it('parses vX.Y.Z and X.Y.Z, ignoring pre-release/build suffixes', () => {
    assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3]);
    assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
    assert.deepEqual(parseSemver('v1.2.3-beta.1'), [1, 2, 3]);
    assert.deepEqual(parseSemver('v1.2.3+build.5'), [1, 2, 3]);
    assert.equal(parseSemver('Initial-Release'), null);
    assert.equal(parseSemver('latest'), null);
  });

  it('compares versions numerically, not lexically', () => {
    assert.equal(compareSemver('1.9.0', '1.10.0'), -1);
    assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
    assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
    assert.equal(compareSemver('v0.3.4', '0.3.4'), 0);
    assert.equal(compareSemver('bogus', '1.0.0'), null);
  });

  it('flags a newer candidate version', () => {
    assert.equal(isNewerVersion('0.3.4', '0.4.0'), true);
    assert.equal(isNewerVersion('0.3.4', '0.3.4'), false);
    assert.equal(isNewerVersion('0.3.4', '0.3.0'), false);
    assert.equal(isNewerVersion('0.3.4', 'Initial-Release'), false);
  });
});

describe('the release check asks GitHub, except in an e2e build (#438)', () => {
  const realFetch = globalThis.fetch;
  const saved = {
    playwright: process.env.NEXT_PUBLIC_PLAYWRIGHT,
    enabled: process.env.UPDATE_CHECK_ENABLED,
  };
  let asked: string[] = [];

  beforeEach(() => {
    asked = [];
    delete process.env.UPDATE_CHECK_ENABLED;
    globalThis.fetch = (async (url: string | URL | Request) => {
      asked.push(String(url));
      return new Response(
        JSON.stringify([
          { tag_name: 'v999.0.0', name: 'v999.0.0', html_url: 'https://example.test/release' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [key, value] of [
      ['NEXT_PUBLIC_PLAYWRIGHT', saved.playwright],
      ['UPDATE_CHECK_ENABLED', saved.enabled],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('the real app asks GitHub’s releases, as before, and says a newer one is there', async () => {
    delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
    const result = await checkForAppUpdate({ force: true });
    assert.deepEqual(asked, [
      `https://api.github.com/repos/${getUpdateCheckRepoSlug()}/releases?per_page=10`,
    ]);
    assert.equal(result.enabled, true);
    assert.equal(result.latestVersion, '999.0.0');
    assert.equal(result.updateAvailable, true);
    assert.equal(result.currentVersion, CURRENT_APP_VERSION);
  });

  it('an e2e build never asks GitHub, and says no update', async () => {
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    const result = await checkForAppUpdate({ force: true });
    assert.deepEqual(asked, []);
    assert.equal(result.enabled, false);
    assert.equal(result.updateAvailable, false);
    assert.equal(result.latestVersion, null);
  });

  it('UPDATE_CHECK_ENABLED=false still turns it off in the real app', async () => {
    delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
    process.env.UPDATE_CHECK_ENABLED = 'false';
    const result = await checkForAppUpdate({ force: true });
    assert.deepEqual(asked, []);
    assert.equal(result.enabled, false);
  });
});
