import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { installSyncTestBrowser } from '../storage/sync-test-browser';

/**
 * A Short's mood and its script's. The board's went into the script on every save, so an older
 * board (another browser's) with one card edited put its old mood over the newer one. Only a mood
 * changed on the board since the script last took it goes in now.
 */
const browser = installSyncTestBrowser();
after(() => browser.restore());

const board = (dayMood: string | undefined, beat = 'pours coffee') =>
  ({
    stillsCharacterId: 'mara',
    dayLength: 2,
    ...(dayMood === undefined ? {} : { dayMood }),
    slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: beat }],
    stills: [],
  }) as unknown as DayToolCache;

const load = async () => ({
  ...(await import('./scene-links')),
  ...(await import('./scene-script-store-client')),
  ...(await import('./day-as-short')),
  ...(await import('./short-write-through')),
  ...(await import('./script-shots-llm')),
  ...(await import('./short-mood-pick')),
  ...(await import('../settings/cache')),
});

/** A Short made with `mood`, and its script's mood and text now. */
async function made(mood: string | undefined) {
  const m = await load();
  const first = m.saveDayAsShort({
    day: board(mood),
    castId: 'mara',
    leadName: 'Mara',
    fresh: true,
  });
  assert.ok('link' in first);
  const script = () => m.loadSceneScriptStore().scripts.find(s => s.id === first.scriptId)!;
  const save = (day: DayToolCache, link = first.link) => {
    const result = m.saveDayAsShort({ day, castId: 'mara', leadName: 'Mara', link });
    assert.ok('link' in result);
    return result.link;
  };
  /** Another browser's change of the script, here since the board last went in. */
  const elsewhere = (patch: { mood?: string; source?: string }) =>
    m.applySceneScriptsPatch({
      scripts: [{ ...script(), ...patch, updatedAt: script().updatedAt + 5000 }],
    });
  return { m, link: first.link, script, save, elsewhere };
}

describe('a Short’s mood and its script’s', () => {
  beforeEach(() => window.localStorage.clear());

  it('an older board with a card edited: its text goes in, the script’s newer mood stays', async () => {
    const { script, save, elsewhere } = await made('sport');
    elsewhere({ mood: 'vacation' });
    const link = save(board('sport', 'burns the toast'));
    assert.match(script().source, /burns the toast/i);
    assert.equal(script().mood, 'vacation');
    // And at the next edit, now that the board has gone in.
    save(board('sport', 'burns the eggs'), link);
    assert.match(script().source, /burns the eggs/i);
    assert.equal(script().mood, 'vacation');
  });

  it('a mood changed on the board goes in, with or without an edited card', async () => {
    const { script, save } = await made('sport');
    const link = save(board('vacation'));
    assert.equal(script().mood, 'vacation');
    save(board('everyday', 'burns the toast'), link);
    assert.equal(script().mood, 'everyday');
    assert.match(script().source, /burns the toast/i);
  });

  it('a mood changed on the board goes in when only the script’s text changed elsewhere', async () => {
    const { script, save, elsewhere } = await made('sport');
    elsewhere({ source: `${script().source}\nINT. HALL - DAY\n\nShe waits.\n` });
    save(board('vacation'));
    assert.equal(script().mood, 'vacation');
    assert.match(script().source, /She waits/);
  });

  it('changed in both: the script’s stays, as a card’s field does; one picked after it goes in', async () => {
    const { script, save, elsewhere } = await made('sport');
    elsewhere({ mood: 'vacation' });
    const link = save(board('suggestive', 'burns the toast'));
    assert.equal(script().mood, 'vacation');
    assert.match(script().source, /burns the toast/i);
    save(board('everyday', 'burns the toast'), link);
    assert.equal(script().mood, 'everyday');
  });

  it('a mood picked by hand goes in, though the two differ and the script was edited since', async () => {
    const { m, script, save, elsewhere } = await made('sport');
    elsewhere({ mood: 'vacation' });
    const link = save(board('sport', 'burns the toast'));
    // Edited on Script since, its mood still another than the board's.
    elsewhere({ source: `${script().source}\nINT. HALL - DAY\n\nShe waits.\n` });
    m.noteShortMoodPicked('mara', board('sport'), { dayMood: 'suggestive' });
    const after = save(board('suggestive', 'burns the toast'), link);
    assert.equal(script().mood, 'suggestive');
    assert.match(script().source, /She waits/);
    // Taken once: the same mood on an older board later is not a pick again.
    elsewhere({ mood: 'vacation' });
    save(board('suggestive', 'burns the eggs'), after);
    assert.equal(script().mood, 'vacation');
  });

  it('picked away and back, while the script has another: the one picked goes in', async () => {
    const { m, script, save, elsewhere } = await made('sport');
    elsewhere({ mood: 'vacation' });
    m.noteShortMoodPicked('mara', board('sport'), { dayMood: 'sport' });
    save(board('sport'));
    assert.equal(script().mood, 'sport');
  });

  it('Playful switched off or on by hand goes into the script', async () => {
    const { m, script, save, elsewhere } = await made('raunchy');
    elsewhere({ source: `${script().source}\nINT. HALL - DAY\n\nShe waits.\n` });
    const playful = { ...board('intimate'), intimatePlayful: true } as DayToolCache;
    const plain = { ...playful, intimatePlayful: false } as DayToolCache;
    m.noteShortMoodPicked('mara', playful, { dayMood: 'intimate', intimatePlayful: false });
    const link = save(plain);
    assert.equal(script().mood, 'intimate');
    m.noteShortMoodPicked('mara', plain, { dayMood: 'raunchy', intimatePlayful: true });
    save(playful, link);
    assert.equal(script().mood, 'raunchy');
  });

  it('Intimate with Playful on, as stored, is the mood the page wrote: in step, and kept', async () => {
    const { m, script, save, link } = await made('raunchy');
    const stored = (beat?: string) =>
      ({ ...board('intimate', beat), intimatePlayful: true }) as DayToolCache;
    m.saveToolSettings('day', { ...stored(), shortLink: link });
    const before = script();
    assert.deepEqual(m.writeBoardIntoShort(), { wrote: false, why: 'in step' });
    assert.deepEqual(script(), before);
    save(stored('burns the toast'));
    assert.match(script().source, /burns the toast/i);
    assert.equal(script().mood, 'raunchy');
  });

  it('a link that doesn’t say the mood: nothing is written over, but one picked by hand goes in', async () => {
    const { m, script, save, elsewhere, link } = await made('sport');
    elsewhere({ mood: 'vacation' });
    const old = { ...link, fingerprint: '' };
    save(board('sport', 'burns the toast'), old);
    assert.equal(script().mood, 'vacation');
    assert.match(script().source, /burns the toast/i);
    m.noteShortMoodPicked('mara', board('sport'), { dayMood: 'everyday' });
    save(board('everyday'), old);
    assert.equal(script().mood, 'everyday');
  });

  it('a line written with its dialogue: a mood picked meanwhile is still to go in', async () => {
    const { m, script, save, link } = await made('raunchy');
    const playful = { ...board('intimate'), intimatePlayful: true } as DayToolCache;
    const slots = playful.slots!.map(slot => ({ ...slot, line: 'Morning.' }));
    // None picked: in step, nothing left to write.
    const quiet = m.shortLinkAfterLine(link, playful, slots, script().updatedAt);
    assert.equal(quiet.fingerprint, m.dayShortFingerprint({ ...playful, slots }));
    const now = { ...playful, dayMood: 'everyday', slots } as DayToolCache;
    const moved = m.shortLinkAfterLine(link, now, slots, script().updatedAt);
    assert.equal(m.shortLinkMood(moved), 'raunchy');
    assert.notEqual(moved.fingerprint, m.dayShortFingerprint(now));
    save(now, moved);
    assert.equal(script().mood, 'everyday');
  });

  it('a line written with its dialogue, the link not saying the mood: the script keeps its own', async () => {
    const { m, script, save, elsewhere, link } = await made('intimate');
    elsewhere({ mood: 'everyday' });
    const slots = board('intimate').slots!.map(slot => ({ ...slot, line: 'Morning.' }));
    const now = { ...board('intimate'), slots } as DayToolCache;
    const old = { ...link, fingerprint: '' };
    const moved = m.shortLinkAfterLine(old, now, slots, script().updatedAt);
    save({ ...now, slots: slots.map(slot => ({ ...slot, sceneHints: 'burns the toast' })) }, moved);
    assert.match(script().source, /burns the toast/i);
    assert.equal(script().mood, 'everyday');
    // One picked meanwhile still goes in.
    m.noteShortMoodPicked('mara', now, { dayMood: 'sport' });
    save({ ...now, dayMood: 'sport' } as DayToolCache, moved);
    assert.equal(script().mood, 'sport');
  });

  it('an old board doesn’t turn adult writing back on; picked by hand, it does', async () => {
    for (const adult of ['intimate', 'raunchy']) {
      const { m, script, save, elsewhere } = await made(adult);
      assert.equal(m.scriptMoodIsAdult(script().mood), true);
      elsewhere({ mood: 'everyday' });
      for (const intimatePlayful of [false, true]) {
        const beat = intimatePlayful ? 'burns the eggs' : 'burns the toast';
        save({ ...board('intimate', beat), intimatePlayful } as DayToolCache);
        assert.match(script().source, new RegExp(beat, 'i'));
        assert.equal(m.scriptMoodIsAdult(script().mood), false);
      }
      m.noteShortMoodPicked('mara', board('everyday'), { dayMood: 'intimate' });
      save(board('intimate'));
      assert.equal(m.scriptMoodIsAdult(script().mood), true);
    }
  });

  it('nor when the link doesn’t say, or the board had no mood', async () => {
    const { m, script, save, elsewhere, link } = await made('intimate');
    elsewhere({ mood: 'everyday' });
    save(board('intimate', 'burns the toast'), { ...link, fingerprint: '' });
    assert.equal(m.scriptMoodIsAdult(script().mood), false);
    // No mood is Everyday on the page: shown the same, not a change.
    const none = await made(undefined);
    none.elsewhere({ mood: 'sport' });
    none.save(board('everyday', 'burns the toast'));
    assert.equal(none.script().mood, 'sport');
  });

  it('the app’s own writes keep the rule: the board shown, and those put away', async () => {
    const { m, script, link, elsewhere } = await made('intimate');
    elsewhere({ mood: 'everyday' });
    m.saveToolSettings('day', { ...board('intimate', 'burns the toast'), shortLink: link });
    assert.equal(m.writeBoardIntoShort().wrote, true);
    assert.match(script().source, /burns the toast/i);
    assert.equal(script().mood, 'everyday');

    const away = await made('intimate');
    away.elsewhere({ mood: 'everyday' });
    m.saveToolSettings('day', {
      shortLink: undefined,
      parkedDays: { mara: { ...board('intimate', 'burns the eggs'), shortLink: away.link, at: 1 } },
    } as never);
    assert.equal(m.writeParkedBoardsIntoShorts().filter(one => one.wrote).length, 1);
    assert.equal(away.script().mood, 'everyday');
  });

  it('what the link says of the mood', async () => {
    const m = await load();
    const print = (mood?: string) => ({ fingerprint: m.dayShortFingerprint(board(mood)) });
    assert.equal(m.shortLinkMood(print('sport')), 'sport');
    assert.equal(m.shortLinkMood(print()), '');
    assert.equal(m.shortLinkMood({ fingerprint: '' }), undefined);
    assert.equal(m.shortLinkMood(undefined), undefined);
  });
});
