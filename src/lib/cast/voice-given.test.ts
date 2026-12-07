import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CastVoice, CharacterRecord } from '../character/os';
import { normalizeCharacterRecord } from '../character/os';
import { normalizeCastVoiceGivenNote } from '../character/voice-given-note';
import {
  membersToVoice,
  spokeInClipsBefore,
  voiceGivenNoteFor,
  voiceGivenNoteText,
  voicesWaitBeforeRun,
  type SceneWithClips,
} from './voice-given';

const voice = (extra: Partial<CastVoice> = {}): CastVoice =>
  ({ sample: 'v.wav', at: 1, ...extra }) as CastVoice;
const person = (id: string, name: string, extra: Partial<CharacterRecord> = {}): CharacterRecord =>
  ({ id, name, version: 1, updatedAt: 1, ...extra }) as CharacterRecord;

const people = [
  person('mara', 'Mara'),
  person('rob', 'Rob', { voice: voice() }),
  person('june', 'June', { voice: voice({ fromFile: 'me.m4a' }) }),
  person('ida', 'Ida', { voice: voice({ base: true }) }),
  person('teo', 'Teo', { voice: { sample: '  ', at: 1 } as CastVoice }),
];
const lookup = (id: string) => people.find(member => member.id === id);

describe('voices given before a run: who gets one (cast/voice-given.ts)', () => {
  it('anyone with a kept voice is untouched — auditioned, recorded or a base voice', () => {
    const chosen = membersToVoice(['mara', 'rob', 'june', 'ida', 'teo', 'mara', null, ' ', 'gone'], lookup);
    assert.deepEqual(
      chosen.map(member => member.id),
      ['mara', 'teo']
    );
    for (const kept of ['rob', 'june', 'ida']) {
      assert.ok(!chosen.some(member => member.id === kept), kept);
    }
    assert.deepEqual(membersToVoice(['rob', 'june', 'ida'], lookup), []);
  });
});

const scene = (
  castId: string,
  slot: SceneWithClips['slot'],
  takes: SceneWithClips['takes']
): SceneWithClips => ({ castId, slot, takes });

describe('a note for members who had talking clips made without a voice', () => {
  const before = 1000;
  it('their own line in their own Scene, or a line given to their name, on a clip made before', () => {
    const mara = people[0]!;
    assert.equal(
      spokeInClipsBefore(mara, [scene('mara', { line: 'Hi.' }, [{ clipUrl: '/c.mp4', at: 5 }])], before),
      true
    );
    assert.equal(
      spokeInClipsBefore(
        mara,
        [scene('rob', { sceneHints: 'Mara says: “Hi.”' }, [{ clipUrl: '/c.mp4', at: 5 }])],
        before
      ),
      true
    );
    // Not theirs, no clip, or made after: no note.
    for (const other of [
      scene('rob', { line: 'Hi.' }, [{ clipUrl: '/c.mp4', at: 5 }]),
      scene('mara', { line: 'Hi.' }, [{ at: 5 }]),
      scene('mara', { line: 'Hi.' }, [{ clipUrl: '/c.mp4', at: before + 1 }]),
      scene('mara', { sceneHints: 'She waits.' }, [{ clipUrl: '/c.mp4', at: 5 }]),
      scene('rob', { sceneHints: 'Rob says: “No.”' }, [{ clipUrl: '/c.mp4', at: 5 }]),
    ]) {
      assert.equal(spokeInClipsBefore(mara, [other], before), false);
    }
  });

  it('the note: when, for which script; none without clips before', () => {
    const scenes = [scene('mara', { line: 'Hi.' }, [{ clipUrl: '/c.mp4', at: 5 }])];
    const note = voiceGivenNoteFor({
      member: people[0]!,
      scenes,
      at: Date.UTC(2026, 11, 7, 12),
      script: { id: 'ep', name: ' The Spare Key ' },
    });
    assert.deepEqual(note, { at: Date.UTC(2026, 11, 7, 12), scriptName: 'The Spare Key', scriptId: 'ep' });
    assert.equal(
      voiceGivenNoteText(note!, 'en-GB'),
      'Voice given on 7 Dec 2026 for The Spare Key. Clips made before this may sound different.'
    );
    assert.equal(
      voiceGivenNoteFor({ member: people[0]!, scenes: [], at: 2000, script: { name: 'x' } }),
      null
    );
  });

  it('stored on the Cast record: old records have none; malformed is dropped', () => {
    assert.equal(normalizeCastVoiceGivenNote(undefined), undefined);
    for (const raw of [null, 'x', [], {}, { at: 0, scriptName: 'x' }, { at: 5 }, { at: 5, scriptName: ' ' }]) {
      assert.equal(normalizeCastVoiceGivenNote(raw), undefined);
    }
    assert.deepEqual(normalizeCastVoiceGivenNote({ at: 5, scriptName: ' Ep ', scriptId: 3 }), {
      at: 5,
      scriptName: 'Ep',
    });
    const old = normalizeCharacterRecord(person('mara', 'Mara'));
    assert.ok(!('voiceGivenNote' in old));
    const odd = normalizeCharacterRecord({ ...person('mara', 'Mara'), voiceGivenNote: 'junk' as never });
    assert.equal(odd.voiceGivenNote, undefined);
    const kept = normalizeCharacterRecord({
      ...person('mara', 'Mara'),
      voiceGivenNote: { at: 5, scriptName: 'Ep', scriptId: 'ep' },
    });
    assert.deepEqual(kept.voiceGivenNote, { at: 5, scriptName: 'Ep', scriptId: 'ep' });
  });
});

describe('the run waits on new voices only when it makes talking clips', () => {
  it('someone given a voice and Animate on the lines or every shot: waits; else starts', () => {
    assert.equal(voicesWaitBeforeRun({ animate: 'lines', given: 1 }), true);
    assert.equal(voicesWaitBeforeRun({ animate: 'all', given: 2 }), true);
    assert.equal(voicesWaitBeforeRun({ animate: 'none', given: 3 }), false);
    assert.equal(voicesWaitBeforeRun({ animate: 'lines', given: 0 }), false);
    assert.equal(voicesWaitBeforeRun({ animate: 'all', given: 0 }), false);
  });
});
