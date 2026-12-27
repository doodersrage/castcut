import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bringBackSetAsideDayPatch,
  dayEpisodeSnapshot,
  episodeDayRows,
  normalizeEpisodeDay,
  OTHER_COPY,
  reopenEpisodeDayPatch,
} from './episode-snapshot';
import type { DayToolCache } from '../play/settings';

const slots = [
  { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
  { id: 'night', label: 'Night', location: 'park', sceneHints: 'reads', line: 'Hi.' },
] as DayToolCache['slots'];

const cutDay: DayToolCache = {
  slots,
  dayMood: 'everyday',
  dayLength: 2,
  stills: [
    {
      slotId: 'morning',
      status: 'completed',
      imageUrl: '/m.png',
      promptId: 'p-m',
      promptCheck: { fixed: ['x'] } as never,
    },
    {
      slotId: 'night',
      status: 'completed',
      imageUrl: 'data:image/png;base64,AAAA',
      clipStatus: 'completed',
      clipUrl: '/a.mp4',
    },
  ],
};

describe('episode Day snapshot', () => {
  it('keeps the plan and slim, server-side stills', () => {
    const snapshot = dayEpisodeSnapshot(cutDay)!;
    assert.equal(snapshot.slots?.length, 2);
    assert.equal(snapshot.dayMood, 'everyday');
    assert.deepEqual(snapshot.stills?.[0], {
      slotId: 'morning',
      promptId: 'p-m',
      imageUrl: '/m.png',
      status: 'completed',
    });
    // A data: URL is dropped; the clip stays.
    assert.equal(snapshot.stills?.[1]?.imageUrl, undefined);
    assert.equal(snapshot.stills?.[1]?.clipUrl, '/a.mp4');
    assert.equal(dayEpisodeSnapshot({ slots }), undefined);
    assert.deepEqual(normalizeEpisodeDay(snapshot), snapshot);
    assert.equal(normalizeEpisodeDay({ slots: 'x' }), undefined);
  });

  it('lists what went into it', () => {
    const rows = episodeDayRows(dayEpisodeSnapshot(cutDay)!);
    assert.deepEqual(
      rows.map(row => [row.label, row.kind, row.place, row.line]),
      [
        ['Morning', 'still', 'kitchen', ''],
        ['Night', 'clip', 'park', 'Hi.'],
      ]
    );
  });
});

describe('opening an episode Day again', () => {
  const snapshot = dayEpisodeSnapshot(cutDay)!;
  const liveDay: DayToolCache = {
    slots: [{ id: 'morning', label: 'Morning', location: 'gym' }] as DayToolCache['slots'],
    stills: [{ slotId: 'morning', status: 'completed', imageUrl: '/now.png' }],
    stillsCharacterId: 'nora',
  };

  it('puts it on the board for the live Cast and sets the current Day aside', () => {
    const patch = reopenEpisodeDayPatch({
      day: liveDay,
      castId: 'nora',
      activeCastId: 'nora',
      snapshot,
      label: 'Season 1, episode 2',
      now: 5,
    });
    assert.equal(patch.stillsCharacterId, 'nora');
    assert.equal(patch.stills?.[0]?.imageUrl, '/m.png');
    assert.equal(patch.setAsideDay?.castId, 'nora');
    assert.equal(patch.setAsideDay?.stills?.[0]?.imageUrl, '/now.png');
    assert.equal(patch.setAsideDay?.reason, 'Season 1, episode 2');
    // Bring it back: the reopened Day is set aside in turn.
    const back = bringBackSetAsideDayPatch({ ...liveDay, ...patch }, 6)!;
    assert.equal(back.stills?.[0]?.imageUrl, '/now.png');
    assert.equal(back.setAsideDay?.stills?.[0]?.imageUrl, '/m.png');
    assert.equal(bringBackSetAsideDayPatch(liveDay), null);
  });

  it("the episode reopened isn't the short it replaces: the link is set aside with that short", () => {
    const link = { castId: 'nora', scriptId: 'script-now', fingerprint: 'f', syncedAt: 1 };
    const day = { ...liveDay, shortLink: link } as typeof liveDay;
    const patch = reopenEpisodeDayPatch({
      day,
      castId: 'nora',
      activeCastId: 'nora',
      snapshot,
      label: 'Season 1, episode 2',
      now: 5,
    });
    // Spread over the board as Cast → Seasons does: the board has no link left to write through.
    const reopened = { ...day, ...patch };
    assert.equal(reopened.shortLink, undefined);
    assert.deepEqual(patch.setAsideDay?.shortLink, link);
    // Brought back, the short has its link again; the episode (no short yet) is set aside without.
    const back = bringBackSetAsideDayPatch(reopened, 6)!;
    const after = { ...reopened, ...back };
    assert.deepEqual(after.shortLink, link);
    assert.equal(after.stills?.[0]?.imageUrl, '/now.png');
    assert.equal(back.setAsideDay?.shortLink, undefined);
    // The episode made its own short since: each keeps its own.
    const episodeLink = { castId: 'nora', scriptId: 'script-ep', fingerprint: 'g', syncedAt: 7 };
    const swapped = bringBackSetAsideDayPatch({ ...reopened, shortLink: episodeLink }, 8)!;
    assert.deepEqual(swapped.shortLink, link);
    assert.deepEqual(swapped.setAsideDay?.shortLink, episodeLink);
    assert.deepEqual(bringBackSetAsideDayPatch({ ...after, ...swapped }, 9)!.shortLink, episodeLink);
  });

  it('a Day set aside by an earlier release (the link left on the board) comes back with it', () => {
    const link = { castId: 'nora', scriptId: 'script-now', fingerprint: 'f', syncedAt: 1 };
    const old = {
      ...liveDay,
      shortLink: link,
      setAsideDay: { at: 1, castId: 'nora', reason: 'S1E2', stills: [{ slotId: 'morning', status: 'completed', imageUrl: '/now.png' }] },
    } as typeof liveDay;
    assert.deepEqual(bringBackSetAsideDayPatch(old, 2)!.shortLink, link);
  });

  it('parks it for another Cast, keeping their parked Day aside', () => {
    const patch = reopenEpisodeDayPatch({
      day: {
        ...liveDay,
        parkedDays: {
          mateo: {
            at: 1,
            stills: [{ slotId: 'morning', status: 'completed', imageUrl: '/t.png' }],
          },
        },
      },
      castId: 'mateo',
      activeCastId: 'nora',
      snapshot,
      label: 'Season 2, episode 1',
      now: 9,
    });
    // The live Day (Nora's) is untouched.
    assert.equal(patch.stills, undefined);
    assert.equal(patch.parkedDays?.mateo?.stills?.[0]?.imageUrl, '/m.png');
    assert.equal(patch.setAsideDay?.castId, 'mateo');
    assert.equal(patch.setAsideDay?.stills?.[0]?.imageUrl, '/t.png');
  });

  const wordsOnly = {
    slots: [{ id: 'morning', label: 'Morning', partnerLine: 'Hello' }],
    stills: [],
    stillsCharacterId: 'nora',
  } as unknown as DayToolCache;
  const said = (day?: Partial<DayToolCache>) => day?.slots?.[0]?.partnerLine;

  for (const reason of ['Season 1, episode 2', OTHER_COPY])
    it(`brings back over a Short with only words, and back again (${reason})`, () => {
      const day = { ...wordsOnly, setAsideDay: { ...liveDay, at: 1, castId: 'nora', reason, ownLink: true } };
      const back = { ...day, ...bringBackSetAsideDayPatch(day, 2)! };
      assert.deepEqual([back.stills?.[0]?.imageUrl, said(back.setAsideDay)], ['/now.png', 'Hello']);
      const again = { ...back, ...bringBackSetAsideDayPatch(back, 3)! };
      assert.deepEqual([said(again), again.setAsideDay?.stills?.[0]?.imageUrl], ['Hello', '/now.png']);
      const third = bringBackSetAsideDayPatch(again, 4)!;
      assert.deepEqual([third.stills?.[0]?.imageUrl, said(third.setAsideDay)], ['/now.png', 'Hello']);
      const kept = reason === OTHER_COPY ? OTHER_COPY : 'the episode you opened';
      assert.deepEqual([back, again, third].map(entry => entry.setAsideDay?.reason), [kept, kept, kept]);
    });

  for (const activeCastId of ['nora', 'mateo'])
    it(`keeps a Short with only words aside, ${activeCastId === 'nora' ? 'open' : 'put away'}`, () => {
      const day =
        activeCastId === 'nora' ? wordsOnly : { ...liveDay, parkedDays: { nora: { ...wordsOnly, at: 1 } } };
      const patch = reopenEpisodeDayPatch({ day, castId: 'nora', activeCastId, snapshot, label: 'S1E2' });
      assert.deepEqual([said(patch.setAsideDay), patch.setAsideDay?.reason], ['Hello', 'S1E2']);
    });

  it('an empty board is not kept aside', () => {
    const day = { ...wordsOnly, slots: [{ id: 'morning', label: 'Morning' }] } as DayToolCache;
    const patch = reopenEpisodeDayPatch({ day, castId: 'nora', activeCastId: 'nora', snapshot, label: 'S1E2' });
    assert.equal(patch.setAsideDay, undefined);
  });
});
