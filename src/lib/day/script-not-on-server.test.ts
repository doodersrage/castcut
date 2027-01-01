/**
 * Notice when a script isn't on the server (#926).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('sceneScriptNotOnServerMessage (#926)', () => {
  it('returns null when all scripts are on the server, and distinguishes refused vs away', async () => {
    const mod = (await import('./scene-script-store-client')) as {
      sceneScriptNotOnServerMessage?: (
        status: {
          count: number;
          refused: number;
          unreachable: number;
          removed?: number;
          names?: string[];
        },
        options?: { showNames?: boolean }
      ) => string | null;
    };
    assert.equal(typeof mod.sceneScriptNotOnServerMessage, 'function');

    // All well: no line
    assert.equal(mod.sceneScriptNotOnServerMessage!({ count: 0, refused: 0, unreachable: 0 }), null);

    // Server away: saved in browser, not on server yet
    const away = mod.sceneScriptNotOnServerMessage!({ count: 1, refused: 0, unreachable: 1 }) ?? '';
    assert.match(away, /saved in this browser, but not on the server yet/);
    assert.doesNotMatch(away, /refused/i);

    // Server refused: distinct wording saying retrying won’t help by itself
    const refused =
      mod.sceneScriptNotOnServerMessage!(
        { count: 2, refused: 2, unreachable: 0, names: ['Alpha', 'Beta'] },
        { showNames: true }
      ) ?? '';
    assert.match(refused, /refused to save 2 scripts: Alpha, Beta/);
    assert.match(refused, /trying again won’t/i);

    // Removals get their own wording, never "saved in this browser"
    const removal =
      mod.sceneScriptNotOnServerMessage!({ count: 0, refused: 0, unreachable: 0, removed: 1 }) ??
      '';
    assert.match(removal, /1 script removal hasn’t reached the server yet/);
    assert.doesNotMatch(removal, /saved in this browser/i);
  });
});
