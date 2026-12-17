import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { registerStartupPullHook, runStartupPullHooks } from './startup-pull-hooks';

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

  it('the startup sync calls them, and Play registers the Cast → Places import', () => {
    const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    assert.match(
      read('components/AutoStorageSyncInit.tsx'),
      /runStartupPullHooks\(\{\s*pulled: isSettingsSyncedWithServer\(\) && result\.conflicts\.length === 0,?\s*\}\)/
    );
    assert.match(
      read('lib/play/features.ts'),
      /registerStartupPullHook\('cast-place-import', input => void runCastPlaceImport\(input\)\)/
    );
  });
});
