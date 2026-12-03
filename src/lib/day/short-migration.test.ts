import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { dayAsShort, dayShortFingerprint, dayStillsFromShort } from './day-as-short';
import { normalizeDayShortLink } from './scene-links';
import type { SavedScene } from './scenes';

/**
 * Item 4 of the Short brief (one record for a short, 2026-12-03): a board ahead of its short —
 * an edit made away from Short, or a choice an earlier release left unmade — is written into its
 * script once (short-write-through.ts, saveDayAsShort → dayAsShort). These are Days as earlier
 * releases stored them, written through: what must come out the other side is the kept takes,
 * "Back to the last take", and the ids Cut pins its shots by.
 */

const board = (slots: DayToolCache['slots'], extra: Partial<DayToolCache> = {}) =>
  ({ stillsCharacterId: 'mara', dayLength: 3, slots, ...extra }) as DayToolCache;

const slots3 = [
  { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee', line: 'Coffee first.' },
  { id: 'afternoon', label: 'Afternoon', location: 'beach', sceneHints: 'walks along the water' },
  { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads in bed' },
] as DayToolCache['slots'];

/** A short as 4.4 left it: made, then takes rendered and kept on its Scenes. */
function shortWithTakes() {
  const made = dayAsShort({ day: board(slots3), castId: 'mara', leadName: 'Mara', now: 1000 })!;
  const scenes: SavedScene[] = made.scenes.map(scene =>
    scene.fromDaySlot === 'morning'
      ? {
          ...scene,
          takes: [
            { id: 'm1', promptId: 'm1', imageUrl: '/m1.png', at: 2 },
            { id: 'm2', promptId: 'm2', imageUrl: '/m2.png', at: 3 },
          ],
          keptTakeId: 'm2',
        }
      : scene.fromDaySlot === 'night'
        ? { ...scene, takes: [{ id: 'n1', promptId: 'n1', imageUrl: '/n1.png', at: 4 }], keptTakeId: 'n1' }
        : scene
  );
  return { script: made.script, scenes };
}

describe('Days as earlier releases stored them, written into their short', () => {
  it('a short behind its board (a beat edited away from Short): kept takes and ids stay', () => {
    const { script, scenes } = shortWithTakes();
    // The board: the night's beat touched up (a word added — not a new moment), its stills the kept
    // takes, the morning's with the take before it still offered back (Back to the last take).
    const day = board(
      slots3!.map(slot => (slot.id === 'night' ? { ...slot, sceneHints: 'reads in bed, smiling' } : slot)),
      {
        stills: [
          {
            slotId: 'morning',
            promptId: 'm2',
            imageUrl: '/m2.png',
            status: 'completed',
            previousTake: { imageUrl: '/m1.png', promptId: 'm1', kind: 'two-takes' },
          },
          { slotId: 'night', promptId: 'n1', imageUrl: '/n1.png', status: 'completed' },
        ],
        // As 3.13–4.4 stored a link never synced on this device: out of step by definition.
        shortLink: normalizeDayShortLink({ castId: 'mara', scriptId: script.id }),
      }
    );
    assert.equal(day.shortLink?.fingerprint, '');
    const before = JSON.stringify(day);
    const out = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 5000, existing: { script, scenes } })!;
    // The script took the edit, nothing else.
    assert.equal(out.script.id, script.id);
    assert.match(out.script.source, /reads in bed, smiling/);
    assert.match(out.script.source, /pours coffee/);
    // Every Scene kept its id (Cut pins `scenes:<id>`) and its card (`day:<slotId>`)…
    const ids = (list: readonly SavedScene[]) =>
      list.map(scene => `${scene.id}|${scene.fromDaySlot}`).sort();
    assert.deepEqual(ids(out.scenes), ids(scenes));
    // …its takes, and its kept take — the night's too: a beat touched up isn't a new moment.
    const of = (slotId: string) => out.scenes.find(scene => scene.fromDaySlot === slotId)!;
    assert.deepEqual(of('morning').takes.map(take => take.id), ['m1', 'm2']);
    assert.equal(of('morning').keptTakeId, 'm2');
    assert.equal(of('night').keptTakeId, 'n1');
    // The board itself isn't changed (only its link is, by the caller): Back to the last take is
    // still there, and pulling the kept takes back onto it changes nothing.
    assert.equal(JSON.stringify(day), before);
    const link = { castId: 'mara', scriptId: script.id };
    assert.equal(dayStillsFromShort({ ...day, slots: day.slots }, out.scenes, link), null);
    assert.deepEqual(day.stills?.[0]?.previousTake, { imageUrl: '/m1.png', promptId: 'm1', kind: 'two-takes' });
    // In step after: the fingerprint the caller stores matches the board.
    assert.ok(dayShortFingerprint(day));
  });

  it('a moment written anew (another place, another beat): its takes stay, none kept', () => {
    const { script, scenes } = shortWithTakes();
    const day = board(
      slots3!.map(slot =>
        slot.id === 'night' ? { ...slot, location: 'rooftop bar', sceneHints: 'dances with friends' } : slot
      ),
      { shortLink: normalizeDayShortLink({ castId: 'mara', scriptId: script.id }) }
    );
    const out = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 5000, existing: { script, scenes } })!;
    const night = out.scenes.find(scene => scene.fromDaySlot === 'night')!;
    // Its old picture is of another place: offered, not kept (as Short does today).
    assert.deepEqual(night.takes.map(take => take.id), ['n1']);
    assert.equal(night.keptTakeId, undefined);
    assert.equal(out.scenes.find(scene => scene.fromDaySlot === 'morning')!.keptTakeId, 'm2');
  });

  it('a Day from before shorts (no link) gets its short with its stills as kept takes, keyed by its cards', () => {
    const day = board(slots3, {
      stills: [{ slotId: 'morning', promptId: 'old-m', imageUrl: '/old-m.png', status: 'completed' }],
    });
    const out = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 5000 })!;
    assert.deepEqual(
      out.scenes.map(scene => scene.fromDaySlot).sort(),
      ['afternoon', 'morning', 'night']
    );
    const morning = out.scenes.find(scene => scene.fromDaySlot === 'morning')!;
    const kept = morning.takes.find(take => take.id === morning.keptTakeId);
    assert.equal(kept?.imageUrl, '/old-m.png');
  });

  it("a Day with another Cast's stills keeps them out of the short", () => {
    const day = board(slots3, {
      stillsCharacterId: 'tomas',
      stills: [{ slotId: 'morning', promptId: 't-m', imageUrl: '/t-m.png', status: 'completed' }],
    });
    const out = dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 5000 })!;
    assert.ok(out.scenes.every(scene => !scene.keptTakeId));
  });
});
