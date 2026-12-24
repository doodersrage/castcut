/** Whose the board is, on every mix of mark, link and put-away Shorts (board-owner.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { boardIsTheirs } from './board-owner';
import { swapDayForCast } from './cast-park';

type Day = Partial<DayToolCache>;
const board = (mark?: string, linked?: string, away: string[] = []) =>
  ({
    dayLength: 1,
    slots: [{ id: 'morning', label: 'Morning', sceneHints: 'the board' }],
    stills: [{ slotId: 'morning', status: 'completed', promptId: 'board' }],
    stillsCharacterId: mark,
    ...(linked ? { shortLink: { castId: linked, scriptId: 's', fingerprint: '', syncedAt: 1 } } : {}),
    parkedDays: Object.fromEntries(away.map(cast => [cast, { at: 1, slots: [], stills: [] }])),
  }) as Day;

describe('whose board it is', () => {
  const cases: Array<[string, Day, boolean]> = [
    ['no mark', board(), true],
    ['their own mark', board('mia'), true],
    ['another’s mark', board('nora'), false],
    ['another’s mark, that one’s Short put away: a late job’s', board('nora', undefined, ['nora']), true],
    ['the same, their own put away too', board('nora', undefined, ['nora', 'mia']), false],
    ['their link, whatever the mark', board('nora', 'mia'), true],
    ['another’s link', board(undefined, 'nora'), true],
    ['another’s link, their own put away', board(undefined, 'nora', ['mia']), false],
    ['another’s mark and link', board('nora', 'nora', ['nora']), false],
  ];
  for (const [name, day, theirs] of cases)
    it(name, () => assert.equal(boardIsTheirs(day, 'mia', 'mia'), theirs));

  it('never while another Cast is open', () => {
    assert.equal(boardIsTheirs(board('mia', 'mia'), 'nora', 'mia'), false);
    assert.equal(boardIsTheirs(board('mia', 'mia'), undefined, 'mia'), false);
  });

  it('is put away under them, unless a late job of another Cast marked it', () => {
    let compared = 0;
    for (const mark of [undefined, 'mia', 'nora', 'zoe'])
      for (const linked of [undefined, 'mia', 'nora', 'zoe'])
        for (let bits = 0; bits < 8; bits += 1) {
          const away = ['mia', 'nora', 'zoe'].filter((_, index) => bits & (1 << index));
          const day = board(mark, linked, away);
          // A wrong mark is the one thing cast-park.ts still goes by here (#690).
          if ((mark && mark !== 'mia') || !boardIsTheirs(day, 'mia', 'mia')) continue;
          compared += 1;
          const parked = swapDayForCast(day as DayToolCache, 'mia', 'next').parkedDays ?? {};
          assert.equal(parked.mia?.stills?.[0]?.promptId, 'board', JSON.stringify({ mark, linked, away }));
        }
    assert.ok(compared > 30, `${compared} compared`);
  });
});
