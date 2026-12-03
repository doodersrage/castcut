import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '@/lib/script/parse';
import {
  TABLE_READ_HEADING_SECONDS,
  actionReadSeconds,
  lineReadSeconds,
  tableReadElapsed,
  tableReadItems,
  tableReadSceneStart,
  tableReadVoices,
} from './table-read';

/** The table read (Script brief item 4, 2026-12-03). */
const parsed = parseScript(`INT. BAKERY - NIGHT

Mara counts the till.

JONAH
Hey, Mara. Long time.

MARA
Three years.

EXT. STREET - DAY

Jonah waits outside.

MR. HANCOCK
Am I early?
`);

describe('the script as it plays', () => {
  it('each scene: its heading, its action as text, its lines — each for its time', () => {
    const items = tableReadItems(parsed);
    assert.deepEqual(
      items.map(item => [item.sceneIndex, item.kind, item.speaker ?? '', item.text]),
      [
        [0, 'heading', '', 'INT. BAKERY - NIGHT'],
        [0, 'action', '', 'Mara counts the till.'],
        [0, 'line', 'JONAH', 'Hey, Mara. Long time.'],
        [0, 'line', 'MARA', 'Three years.'],
        [1, 'heading', '', 'EXT. STREET - DAY'],
        [1, 'action', '', 'Jonah waits outside.'],
        [1, 'line', 'MR. HANCOCK', 'Am I early?'],
      ]
    );
    assert.equal(items[0]!.seconds, TABLE_READ_HEADING_SECONDS);
    assert.equal(lineReadSeconds('Three years.'), 1.1);
    assert.equal(lineReadSeconds('Hi'), 1);
    assert.equal(actionReadSeconds('Mara counts the till.'), 1.5);
    assert.equal(actionReadSeconds('word '.repeat(100)), 8);
  });

  it('plays from any scene; the time so far counts what was heard at its real length', () => {
    const items = tableReadItems(parsed);
    assert.equal(tableReadSceneStart(items, 1), 4);
    assert.equal(tableReadSceneStart(items, 9), -1);
    const before = tableReadElapsed(items, 4);
    assert.equal(before, Math.round(items.slice(0, 4).reduce((sum, item) => sum + item.seconds, 0) * 10) / 10);
    // Jonah's line took 3 s as read, not its estimate.
    assert.equal(tableReadElapsed(items, 4, new Map([[2, 3]])), Math.round((before - items[2]!.seconds + 3) * 10) / 10);
  });
});

describe('the voices', () => {
  it('a Cast member’s kept voice; a part with none, a stand-in of its own — never theirs', () => {
    const voices = tableReadVoices({
      speakers: ['MARA', 'JONAH', 'Jonah', 'MR. HANCOCK'],
      castMap: { MARA: 'mara', JONAH: 'jonah' },
      cast: [
        { id: 'mara', name: 'Mara Lane', sex: 'woman', voice: { sample: '/voices/mara.wav' } },
        { id: 'jonah', name: 'Jonah Reyes', sex: 'man', voice: null },
      ],
      leadSex: 'woman',
    });
    assert.equal(voices.size, 3);
    assert.deepEqual(
      { ...voices.get('MARA')!, seed: 0 },
      { name: 'Mara Lane', sex: 'woman', seed: 0, sample: '/voices/mara.wav', standIn: false }
    );
    const jonah = voices.get('JONAH')!;
    assert.equal(jonah.name, 'Jonah Reyes');
    assert.equal(jonah.sex, 'man');
    assert.equal(jonah.standIn, true);
    assert.equal(jonah.sample, undefined);
    // Not in the Cast: the cue as a name, the lead's other sex, a stand-in.
    const hancock = voices.get('MR. HANCOCK')!;
    assert.deepEqual([hancock.name, hancock.sex, hancock.standIn], ['Mr. Hancock', 'man', true]);
    // Each stand-in its own seed, the same each read.
    assert.notEqual(jonah.seed, hancock.seed);
    assert.equal(
      tableReadVoices({ speakers: ['JONAH'], castMap: { JONAH: 'jonah' }, cast: [{ id: 'jonah', name: 'Jonah Reyes' }] }).get('JONAH')!.seed,
      jonah.seed
    );
  });
});
