import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '@/lib/script/parse';
import { createScript, normalizeSavedScript, setScriptReadNotesPatch } from './scene-scripts';
import {
  SCRIPT_READ_NOTES_MAX,
  clockOf,
  normalizeScriptReadNotes,
  parseScriptRead,
  scriptReadDigest,
  scriptReadMessages,
  scriptRunningTime,
  scriptReadAnswered,
} from './script-read';
import { draftShots } from './script-shots';

/** The read of the whole script (Script brief item 2, 2026-12-03). */
const SOURCE = `INT. BAKERY - NIGHT

Mara counts the till. The bell rings.

JONAH
Hey, Mara. Long time.

MARA
Three years.

EXT. STREET - DAY

Jonah waits outside, hands in his pockets.

JONAH
I'll fix it. I promise I'll fix all of it, every last thing I broke before I went away.
`;
const scenes = parseScript(SOURCE).scenes;

describe('running time', () => {
  it('per scene and in all, against about 45 seconds a scene', () => {
    const time = scriptRunningTime(scenes, undefined);
    assert.equal(time.scenes.length, 2);
    assert.equal(time.target, 90);
    // With no shots planned: the shots Draft shots would plan, their seconds.
    const first = draftShots(scenes[0]!).reduce((sum, shot) => sum + shot.seconds, 0);
    assert.equal(time.scenes[0]!.seconds, first);
    assert.equal(time.seconds, time.scenes[0]!.seconds + time.scenes[1]!.seconds);
    // Planned shots win over the draft.
    const planned = scriptRunningTime(scenes, [
      { ...draftShots(scenes[0]!)[0]!, sceneId: scenes[0]!.id, seconds: 30 },
    ] as never);
    assert.equal(planned.scenes[0]!.seconds, 30);
    assert.equal(clockOf(65), '1:05');
    assert.equal(clockOf(0), '0:00');
  });
});

describe('the editor’s read', () => {
  it('sends each scene, numbered, with its lines — held to its share', () => {
    const digest = scriptReadDigest(scenes);
    assert.match(digest, /^1\. INT\. BAKERY - NIGHT\nMara counts the till/);
    assert.match(digest, /JONAH: Hey, Mara\. Long time\./);
    assert.match(digest, /\n\n2\. EXT\. STREET - DAY/);
    const long = parseScript(`${SOURCE}\n${'MARA\nYou always say that, and then you are gone again.\n\n'.repeat(20)}`).scenes;
    const short = scriptReadDigest(long, 600);
    assert.ok(short.length <= 600);
    assert.match(short, /…/);
    assert.match(short, /^1\. INT\. BAKERY/);
    assert.match(short, /\n\n2\. EXT\. STREET/);
    const [system, user] = scriptReadMessages({ title: 'Closing Time', digest, bible: 'The people:\nMara' });
    assert.match(system!.content, /TURN/);
    assert.match(system!.content, /REPEAT/);
    assert.match(system!.content, /VOICE/);
    assert.match(system!.content, /BIBLE/);
    assert.match(user!.content, /The story bible:\nThe people:\nMara/);
  });

  it('notes tied to their scenes; the whole script; nonsense and unknown scenes skipped', () => {
    const notes = parseScriptRead(
      [
        'Here are my notes:',
        '**SCENE 2 | VOICE | Jonah sounds like Mara here.**',
        '- SCENE 0 | TURN | Nothing changes by the end.',
        'SCENE 9 | REPEAT | No such scene.',
        'SCENE 1 — WEIRD — Something else.',
      ].join('\n'),
      scenes
    );
    assert.deepEqual(notes, [
      { sceneId: scenes[1]!.id, kind: 'voice', text: 'Jonah sounds like Mara here.' },
      { kind: 'turn', text: 'Nothing changes by the end.' },
      { sceneId: scenes[0]!.id, kind: 'other', text: 'Something else.' },
    ]);
    assert.deepEqual(parseScriptRead('NO NOTES', scenes), []);
    // Tidied as the local writer writes them: a dash, quotes, its kind said again at the end.
    assert.deepEqual(parseScriptRead('SCENE 1 | REPEAT | - "Jonah talks slowly here." (VOICE)', scenes), [
      { sceneId: scenes[0]!.id, kind: 'voice', text: 'Jonah talks slowly here.' },
    ]);
    // The note on the lines under its heading (the local writer's way); NO NOTES after notes ignored.
    assert.deepEqual(parseScriptRead('SCENE 1 | VOICE\nMara is too warm.\nShe should be dry.\n\nSCENE 2 | TURN\nNo payoff.\n\nNO NOTES', scenes), [
      { sceneId: scenes[0]!.id, kind: 'voice', text: 'Mara is too warm. She should be dry.' },
      { sceneId: scenes[1]!.id, kind: 'turn', text: 'No payoff.' },
    ]);
    const many = Array.from({ length: 20 }, () => 'SCENE 1 | TURN | x').join('\n');
    assert.equal(parseScriptRead(many, scenes).length, SCRIPT_READ_NOTES_MAX);
  });

  it('kept with the script, dismissed ones too; a bad one dropped', () => {
    const script = createScript({ castId: 'mara', source: SOURCE, now: 1, id: 's1' })!;
    const cache = { scripts: [script] };
    const patch = setScriptReadNotesPatch(cache, 's1', [
      { sceneId: scenes[0]!.id, kind: 'repeat', text: 'Again.', dismissed: true },
    ])!;
    const kept = normalizeSavedScript(JSON.parse(JSON.stringify(patch.scripts?.[0])))!;
    assert.deepEqual(kept.readNotes, [{ sceneId: scenes[0]!.id, kind: 'repeat', text: 'Again.', dismissed: true }]);
    assert.equal(setScriptReadNotesPatch(cache, 'nope', []), null);
    assert.deepEqual(normalizeScriptReadNotes([{ text: '' }, { text: 'Ok', kind: 'bogus' }]), [{ kind: 'other', text: 'Ok' }]);
    assert.equal(normalizeSavedScript(JSON.parse(JSON.stringify(script)))!.readNotes, undefined);
  });

  it('tells “no notes” apart from a reply it could not read', () => {
    assert.equal(scriptReadAnswered('NO NOTES', []), true);
    assert.equal(scriptReadAnswered('No notes.', []), true);
    assert.equal(scriptReadAnswered('SCENE 1 | REPEAT | x', [{}]), true);
    assert.equal(scriptReadAnswered('Lovely script, well done!', []), false);
    assert.equal(scriptReadAnswered('', []), false);
    assert.equal(scriptReadAnswered(undefined, []), false);
  });
});
