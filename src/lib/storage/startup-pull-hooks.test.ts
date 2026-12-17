import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  pullThenRunHooks,
  registerStartupPullHook,
  runStartupPullHooks,
} from './startup-pull-hooks';

describe('startup pull hooks', () => {
  it('each hook is told whether the pull happened; one that throws does not stop the rest', () => {
    const seen: boolean[] = [];
    registerStartupPullHook('test-throws', () => {
      throw new Error('boom');
    });
    registerStartupPullHook('test-sees', ({ pulled }) => void seen.push(pulled));
    runStartupPullHooks({ pulled: false });
    runStartupPullHooks({ pulled: true });
    assert.deepEqual(seen, [false, true]);
  });

  it('after the pull: pulled only when it finished, is in, and nothing conflicts', async () => {
    const seen: boolean[] = [];
    registerStartupPullHook('test-sees', ({ pulled }) => void seen.push(pulled));
    registerStartupPullHook('test-throws', () => undefined);
    await pullThenRunHooks(async () => ({ conflicts: [] }), () => true);
    await pullThenRunHooks(async () => ({ conflicts: [1] }), () => true);
    await pullThenRunHooks(async () => ({ conflicts: [] }), () => false);
    assert.deepEqual(seen, [true, false, false]);
  });

  it('a pull that throws still tells them it did not pull, then throws as before', async () => {
    const seen: boolean[] = [];
    registerStartupPullHook('test-sees', ({ pulled }) => void seen.push(pulled));
    await assert.rejects(
      pullThenRunHooks(async () => {
        throw new Error('offline');
      }, () => true),
      /offline/
    );
    assert.deepEqual(seen, [false]);
  });

  it('the startup sync calls them, and Play registers the Cast → Places import', () => {
    const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    assert.match(
      read('components/AutoStorageSyncInit.tsx'),
      /await pullThenRunHooks\(autoPullStorageIfEmpty, isSettingsSyncedWithServer\)/
    );
    assert.match(
      read('lib/play/features.ts'),
      /registerStartupPullHook\('cast-place-import', input => void runCastPlaceImport\(input\)\)/
    );
  });
});
