import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '@/lib/script/parse';
import { createScript } from './scene-scripts';
import {
  editedScript,
  sceneRewriteMessages,
  sceneSource,
  shotLineInScene,
  withSceneSource,
} from './script-edit';
import { draftShots } from './script-shots';
import { scriptBibleBeforeScene } from './script-bible';

/** Edit in place (Script brief item 3, 2026-12-03). */
const SOURCE = `Title: Closing Time

INT. BAKERY - NIGHT

Mara counts the till.

JONAH
Hey, Mara. Long time.

MARA
Three years.

EXT. STREET - DAY

Jonah waits outside.

JONAH
I'll fix it.
`;

describe('a scene’s own lines', () => {
  const parsed = parseScript(SOURCE);
  it('read from the script and put back, what is around it as it was', () => {
    const [bakery, street] = parsed.scenes;
    assert.match(sceneSource(SOURCE, bakery!), /^INT\. BAKERY - NIGHT\n\nMara counts the till\.[\s\S]*Three years\.$/);
    assert.equal(sceneSource(SOURCE, street!), 'EXT. STREET - DAY\n\nJonah waits outside.\n\nJONAH\nI\'ll fix it.');
    const next = withSceneSource(SOURCE, bakery!, sceneSource(SOURCE, bakery!).replace('Three years.', 'Three years, Jonah.'));
    assert.equal(next, SOURCE.replace('Three years.', 'Three years, Jonah.'));
    // Unchanged in, unchanged out.
    assert.equal(withSceneSource(SOURCE, street!, sceneSource(SOURCE, street!)), SOURCE);
  });

  it('saved as a new version: the shots stay with their scene — a changed heading too', () => {
    const shots = parsed.scenes.flatMap(scene => draftShots(scene).map(shot => ({ ...shot, sceneId: scene.id })));
    const script = { ...createScript({ castId: 'mara', source: SOURCE, now: 1, id: 's1' })!, shots };
    const bakery = parsed.scenes[0]!;
    const edited = sceneSource(SOURCE, bakery).replace('INT. BAKERY - NIGHT', 'INT. BAKERY - LATE NIGHT');
    const { script: next, rows } = editedScript(script, parsed, withSceneSource(SOURCE, bakery, edited), {
      parse: parseScript,
      madeSceneIds: new Set(),
      now: 5,
    });
    const after = parseScript(next.source);
    assert.equal(after.scenes[0]!.heading, 'INT. BAKERY - LATE NIGHT');
    assert.equal(rows.filter(row => row.status === 'removed').length, 0);
    // Every shot is on a scene of the new script, as many as before.
    const ids = new Set(after.scenes.map(scene => scene.id));
    assert.equal(next.shots?.length, shots.length);
    assert.ok(next.shots!.every(shot => ids.has(shot.sceneId)));
    assert.equal(next.updatedAt, 5);
  });
});

describe('a changed line flags its shot', () => {
  it('a line still said (a half of a split line too) is fine; a changed one is flagged', () => {
    const scene = parseScript(SOURCE).scenes[0]!;
    assert.equal(shotLineInScene({ line: 'Three years.' }, scene), true);
    assert.equal(shotLineInScene({ line: 'Hey, Mara.' }, scene), true);
    assert.equal(shotLineInScene({ line: 'Hey,   mara. long time.' }, scene), true);
    assert.equal(shotLineInScene({ line: 'Four years.' }, scene), false);
    assert.equal(shotLineInScene({}, scene), true);
  });
});

describe('Rewrite this scene', () => {
  it('reads the bible as it stood before the scene — no later scene’s reveals', () => {
    const bible = { people: 'Mara', happened: ['Before the script.', 'Scene 1.', 'Scene 2.', 'Scene 3.'], open: '' };
    assert.deepEqual(scriptBibleBeforeScene(bible, 1, 3).happened, ['Before the script.', 'Scene 1.']);
    assert.deepEqual(scriptBibleBeforeScene(bible, 0, 3).happened, ['Before the script.']);
    // Fewer lines than scenes (imported, edited by hand): whole.
    assert.deepEqual(scriptBibleBeforeScene({ ...bible, happened: ['One.'] }, 1, 3).happened, ['One.']);
  });

  it('told the instruction, the bible and the scenes either side — each held to its share', () => {
    const [system, user] = sceneRewriteMessages({
      scene: 'INT. BAKERY - NIGHT\n\nMara counts the till.',
      instruction: 'Make Mara colder.',
      lead: 'Mara',
      cast: [{ name: 'Jonah', about: 'her brother' }],
      before: 'x'.repeat(3000) + 'END OF BEFORE',
      after: 'START OF AFTER' + 'y'.repeat(3000),
      bible: 'The people:\nMara — dry.',
    });
    assert.match(system!.content, /doing what the instruction asks/);
    assert.match(user!.content, /The cast: Mara, Jonah \(her brother\)\./);
    assert.match(user!.content, /The story bible:\nThe people:\nMara — dry\./);
    assert.match(user!.content, /END OF BEFORE/);
    assert.match(user!.content, /The scene after \(starts\):\nSTART OF AFTER/);
    assert.ok(user!.content.length < 4000);
    // The instruction last, after the scene.
    assert.match(user!.content, /The scene as it is now:\nINT\. BAKERY[\s\S]*\n\nRewrite that scene so that: Make Mara colder\.\n/);
    // The first scene: none before.
    const [, first] = sceneRewriteMessages({ scene: 'INT. A - DAY\n\nx', instruction: 'y', lead: 'Mara', cast: [] });
    assert.doesNotMatch(first!.content, /The scene before/);
  });
});
