import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import type { DayToolCache } from '../play/settings';
import { dayAsShort } from './day-as-short';
import { coverMomentShots } from './short-scene-edit';
import { shortMomentsOf } from './short-moments';
import type { PlannedShot } from './script-shots';

/** Cover this moment (item 5 of the Short brief, 2026-12-03). */
describe('Cover this moment', () => {
  const day = {
    stillsCharacterId: 'mara',
    dayLength: 2,
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee by the window' },
      { id: 'night', label: 'Night', location: 'bar', sceneHints: 'meets Tom', line: 'You came.', replyLine: 'Of course.' },
    ],
  } as unknown as DayToolCache;
  const made = () => dayAsShort({ day, castId: 'mara', leadName: 'Mara', now: 1000 })!;
  const sceneOf = (source: string, heading: RegExp) => parseScript(source).scenes.find(scene => heading.test(scene.heading))!;

  it('a lead-alone moment: the wide (its own shot and Scene) and a close on her', () => {
    const short = made();
    const scene = sceneOf(short.script.source, /KITCHEN/);
    const own = short.shots.filter(shot => shot.sceneId === scene.id);
    assert.equal(own.length, 1);
    const covered = coverMomentShots(scene, short.shots, ['MARA'])!;
    assert.deepEqual(
      covered.map(shot => `${shot.purpose}|${shot.framing}|${shot.who.join('+')}|${shot.cover ? 'cover' : ''}`),
      ['establishing|full||', 'action|head|MARA|cover']
    );
    // The wide shows everyone in it (nobody named: all of them); the card's shot is the wide —
    // its id and its Scene.
    assert.equal(covered[0]!.id, own[0]!.id);
    assert.equal(covered[0]!.madeSceneId, own[0]!.madeSceneId);
    // Covered once is covered: nothing more to add.
    assert.equal(coverMomentShots(scene, covered, ['MARA']), null);
  });

  it('a scene where someone else speaks (Write it): a close on her and a reaction on him', () => {
    // A moment Write it wrote: she and Tom both speak. Its one shot, the card's.
    const scene = parseScript('INT. BAR - NIGHT\n\nShe waits at the counter.\n\nMARA\nYou came.\n\nTOM\nOf course.\n').scenes[0]!;
    const one: PlannedShot = { id: `${scene.id}-moment`, sceneId: scene.id, purpose: 'dialogue', framing: 'waist', who: ['MARA'], line: 'You came.', speaker: 'MARA', seconds: 3, madeSceneId: 'card' };
    const covered = coverMomentShots(scene, [one], ['MARA'])!;
    const kinds = covered.map(shot => `${shot.purpose}|${shot.framing}|${shot.who.join('+')}${shot.cover ? '|cover' : ''}`);
    // As its text plans it (wide, both lines, her reaction: a head shot on her already, so no
    // second close), then his reaction.
    assert.equal(kinds[0], 'establishing|full|MARA+TOM');
    assert.ok(!kinds.includes('action|head|MARA|cover'), kinds.join(', '));
    assert.ok(kinds.includes('reaction|head|TOM|cover'), kinds.join(', '));
    // The card's Scene stays on one of them.
    assert.equal(covered.filter(shot => shot.madeSceneId === 'card').length, 1);
    assert.equal(new Set(covered.map(shot => shot.id)).size, covered.length);
  });

  it('a board edit afterwards keeps the coverage and the card on its shot', () => {
    const short = made();
    const scene = sceneOf(short.script.source, /KITCHEN/);
    const covered = coverMomentShots(scene, short.shots, ['MARA'])!;
    const shots: PlannedShot[] = [...short.shots.filter(shot => shot.sceneId !== scene.id), ...covered];
    const script = { ...short.script, shots };
    // A word added to the beat on the board (not a new moment).
    const edited = {
      ...day,
      slots: day.slots!.map(slot => (slot.id === 'morning' ? { ...slot, sceneHints: 'pours coffee by the window, humming' } : slot)),
    } as DayToolCache;
    const again = dayAsShort({ day: edited, castId: 'mara', leadName: 'Mara', now: 2000, existing: { script, scenes: short.scenes } })!;
    const morning = shortMomentsOf({ ...again.script, shots: again.shots }, again.scenes).find(moment => moment.daySlot === 'morning')!;
    assert.deepEqual(
      morning.shots.map(entry => `${entry.shot.framing}|${entry.shot.cover ? 'cover' : ''}`),
      ['full|', 'head|cover']
    );
    // The card's Scene is still the wide's.
    assert.equal(morning.shots[0]!.scene?.fromDaySlot, 'morning');
  });
});
