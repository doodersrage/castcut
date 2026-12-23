import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

/**
 * A scene removed on Script, while the Short's board still has its card: Short empties the card
 * only once the server's scripts are read. Another card edited meanwhile put the scene back.
 */
const browser = installSyncTestBrowser();
after(() => browser.restore());

const day = {
  stillsCharacterId: 'mara',
  dayLength: 2,
  slots: [
    { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
  ],
  stills: [],
} as unknown as DayToolCache;
const edited = (id: string, sceneHints: string) =>
  ({
    ...day,
    slots: day.slots!.map(slot => (slot.id === id ? { ...slot, sceneHints } : slot)),
  }) as DayToolCache;

const load = async () => ({
  ...(await import('./scene-links')),
  ...(await import('./scene-script-store-client')),
  ...(await import('./day-as-short')),
  ...(await import('../settings/cache')),
});

/** The Short's script with the kitchen removed, and what the board writes into it after `board`. */
async function written(board: DayToolCache): Promise<string> {
  const m = await load();
  const made = m.saveDayAsShort({ day, castId: 'mara', leadName: 'Mara', fresh: true });
  assert.ok('link' in made);
  const stored = () =>
    m.loadSceneScriptStore().scripts.find(entry => entry.id === made.scriptId)!;
  const script = stored();
  const bedroom = script.source.indexOf('INT. BEDROOM');
  assert.ok(script.source.indexOf('INT. KITCHEN') < bedroom);
  m.applySceneScriptsPatch({
    scripts: [
      {
        ...script,
        source: script.source.slice(bedroom),
        shots: script.shots?.filter(shot => shot.madeSceneId !== sceneOf(m, 'morning')),
        updatedAt: script.updatedAt + 1,
      },
    ],
  });
  assert.doesNotMatch(stored().source, /KITCHEN/);
  const result = m.saveDayAsShort({ day: board, castId: 'mara', leadName: 'Mara', link: made.link });
  assert.ok('link' in result);
  return stored().source;
}
const sceneOf = (m: Awaited<ReturnType<typeof load>>, slotId: string) =>
  (m.loadToolSettings('scene', {} as never).scenes ?? []).find(
    scene => scene.fromDaySlot === slotId
  )?.id;

describe('a scene removed on Script, its card not emptied yet', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('stays removed when another card is edited', async () => {
    const source = await written(edited('night', 'writes a letter'));
    assert.match(source, /writes a letter/i);
    assert.doesNotMatch(source, /KITCHEN/);
  });

  it('is written again when its own card was edited: the edit isn’t lost', async () => {
    const source = await written(edited('morning', 'burns the toast'));
    assert.match(source, /KITCHEN/);
    assert.match(source, /burns the toast/i);
    assert.match(source, /reads in bed/i);
  });
});
