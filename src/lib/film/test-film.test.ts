import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseCastFile } from '../cast/transfer';
import { draftShots } from '../day/script-shots';
import { parseScript } from '../script/parse';
import {
  clipsMade,
  continuousTakeProblems,
  parseTestFilmShotList,
  shotListDifferences,
  signInMismatch,
  testFilmClipShots,
  testFilmCredentials,
  testFilmPass,
  type TestFilmShot,
} from './test-film';

const DIR = join(import.meta.dirname, '..', '..', '..', 'scripts', 'testfilm');
const script = readFileSync(join(DIR, 'script.fountain'), 'utf8');
const list = parseTestFilmShotList(JSON.parse(readFileSync(join(DIR, 'shots.json'), 'utf8')));
const castFiles = readdirSync(join(DIR, 'cast'))
  .filter(name => /\.castcut(?:-cast)?\.json$/.test(name))
  .map(name => ({ name, file: parseCastFile(JSON.parse(readFileSync(join(DIR, 'cast', name), 'utf8'))) }));

describe('the test film fixtures', () => {
  it('the rules draft exactly the fixture shot list from the script (no LLM)', () => {
    const drafted = parseScript(script).scenes.flatMap(scene => draftShots(scene));
    assert.deepEqual(shotListDifferences(list.shots, drafted), []);
  });

  it('cover the brief: a solo shot, two people with coverage, a talking clip, a continuous take', () => {
    const scenes = new Map<string, TestFilmShot[]>();
    for (const shot of list.shots) scenes.set(shot.sceneId, [...(scenes.get(shot.sceneId) ?? []), shot]);
    const solo = [...scenes.values()].find(
      shots => shots.length === 1 && shots[0]!.render === 'clip'
    );
    assert.ok(solo, 'a scene of one shot with a clip');
    const two = [...scenes.values()].find(shots =>
      shots.some(shot => shot.who.length === 2 && shot.render === 'clip')
    );
    assert.ok(two, 'a master of two people with a clip');
    assert.ok(
      new Set(two.filter(shot => shot.who.length === 1).map(shot => shot.who[0])).size === 2,
      'a single of each'
    );
    const talking = list.shots.filter(shot => shot.render === 'talking');
    assert.equal(talking.length, 1);
    assert.ok(talking[0]!.line && talking[0]!.speaker, 'the talking clip has a line');
    assert.equal(list.shots.filter(shot => shot.render === 'continuous').length, 1);
    assert.deepEqual(continuousTakeProblems(list), []);
  });

  it('keep the run small: nine stills, five clips', () => {
    assert.equal(list.shots.length, 9);
    assert.equal(testFilmClipShots(list).length, 5);
  });

  it('ship one importable made-up Cast file per speaking part, ids as the shot list says', () => {
    assert.equal(castFiles.length, Object.keys(list.cast).length);
    for (const { name, file } of castFiles) {
      assert.ok(file, `${name} parses as a Cast file`);
      const cue = Object.entries(list.cast).find(([, id]) => id === file.character.id)?.[0];
      assert.ok(cue, `${name}: its id ${file.character.id} is in the shot list`);
      assert.equal(file.character.name.split(' ')[0]!.toUpperCase(), cue);
      assert.ok(file.character.descriptor, `${name} has a description to render its plate from`);
      // No picture: the plate renders on the first run (the owner accepts it with that run).
      assert.equal(file.picture, undefined);
    }
  });

  it('the script cues are the shot list’s Cast', () => {
    const cues = new Set(
      parseScript(script).scenes.flatMap(scene =>
        scene.elements.flatMap(element =>
          element.kind === 'dialogue' && element.speaker ? [element.speaker.toUpperCase()] : []
        )
      )
    );
    assert.deepEqual([...cues].sort(), Object.keys(list.cast).sort());
  });
});

describe('shotListDifferences', () => {
  const base = list.shots.slice(0, 2);

  it('says which field changed', () => {
    const drafted = base.map(shot => ({ ...shot }));
    drafted[1] = { ...drafted[1]!, framing: 'head' };
    assert.deepEqual(shotListDifferences(base, drafted), [
      `${base[1]!.id}: framing is "head", the fixture has "${base[1]!.framing}"`,
    ]);
  });

  it('says a shot is missing, or extra', () => {
    assert.deepEqual(shotListDifferences(base, [base[0]!, { id: 'x~9', sceneId: 'x' }]), [
      `${base[1]!.id}: not drafted`,
      'x~9: drafted, not in the fixture',
    ]);
  });

  it('ignores what is not the film (seconds, the made Scene, the render mark)', () => {
    const drafted = base.map(shot => ({ ...shot, seconds: 99, madeSceneId: 'scene-1' }));
    assert.deepEqual(shotListDifferences(base, drafted), []);
  });
});

describe('parseTestFilmShotList', () => {
  const good = JSON.parse(readFileSync(join(DIR, 'shots.json'), 'utf8')) as Record<string, unknown>;

  it('refuses a broken fixture', () => {
    assert.throws(() => parseTestFilmShotList({ ...good, version: 2 }), /version/);
    assert.throws(() => parseTestFilmShotList({ ...good, shots: [] }), /empty/);
    assert.throws(() => parseTestFilmShotList({ ...good, cast: {} }), /no Cast/);
    const shots = list.shots.map(shot => ({ ...shot }));
    shots[0] = { ...shots[0]!, render: 'film' as never };
    assert.throws(() => parseTestFilmShotList({ ...good, shots }), /renders "film"/);
    assert.throws(
      () => parseTestFilmShotList({ ...good, shots: [list.shots[0], list.shots[0]] }),
      /twice/
    );
    const stranger = list.shots.map(shot => ({ ...shot, who: ['NOBODY'] }));
    assert.throws(() => parseTestFilmShotList({ ...good, shots: stranger }), /NOBODY/);
  });
});

describe('continuousTakeProblems', () => {
  it('a continuous take needs a clip before it in its own scene', () => {
    const [a, b] = list.shots.filter(shot => shot.sceneId === 'ext-garden-path-dusk');
    assert.deepEqual(continuousTakeProblems({ shots: [{ ...a!, render: 'still' }, b!] }), [
      `${b!.id}: continues ${a!.id}, which gets no clip`,
    ]);
    assert.deepEqual(continuousTakeProblems({ shots: [list.shots[0]!, b!] }), [
      `${b!.id}: a continuous take with no shot before it in its scene`,
    ]);
  });
});

describe('the passes', () => {
  it('TESTFILM_SIGNIN must be said', () => {
    assert.equal(testFilmPass('on'), 'signin-on');
    assert.equal(testFilmPass(' OFF '), 'signin-off');
    assert.equal(testFilmPass('1'), 'signin-on');
    assert.throws(() => testFilmPass(undefined), /on or off/);
    assert.throws(() => testFilmPass('maybe'), /on or off/);
  });

  it('a pass whose server does the other thing is flagged', () => {
    assert.equal(signInMismatch('signin-on', true), null);
    assert.equal(signInMismatch('signin-off', false), null);
    assert.match(signInMismatch('signin-on', false) ?? '', /does not ask/);
    assert.match(signInMismatch('signin-off', true) ?? '', /asks for a sign-in/);
  });

  it('the sign-in: the run’s own first, then the admin’s; no password, none', () => {
    assert.deepEqual(
      testFilmCredentials({ SCENE_USERNAME: 'tester', SCENE_PASSWORD: 'p1', PROMPT_ADMIN_PASSWORD: 'p2' }),
      { username: 'tester', password: 'p1' }
    );
    assert.deepEqual(testFilmCredentials({ PROMPT_ADMIN_PASSWORD: 'p2' }), {
      username: 'admin',
      password: 'p2',
    });
    assert.equal(testFilmCredentials({ SCENE_USERNAME: 'tester' }), null);
  });
});

describe('clipsMade (#222)', () => {
  const scene = (id: string, clipUrl?: string, kept = 't1') => ({
    id,
    keptTakeId: kept,
    takes: [{ id: 't1', ...(clipUrl ? { clipUrl } : {}) }, { id: 't2', clipUrl: '/other.mp4' }],
  });

  it('counts the run’s Shots whose kept take has a new clip, not log lines', () => {
    const before = [scene('a'), scene('b'), scene('c', '/old.mp4'), scene('d')];
    const after = [scene('a', '/a.mp4'), scene('b'), scene('c', '/old.mp4'), scene('d', '/d.mp4')];
    assert.equal(clipsMade(before, after, ['a', 'b', 'c']), 1, 'd is not in the run');
    assert.equal(clipsMade(before, after, ['a', 'b', 'c', 'd']), 2);
  });

  it('a clip rendered again at the same url counts by its new job; the same job does not', () => {
    const at = (job: string) => ({
      id: 'f',
      keptTakeId: 't1',
      takes: [{ id: 't1', clipUrl: '/same.mp4', clipPromptId: job }],
    });
    assert.equal(clipsMade([at('job-1')], [at('job-2')], ['f']), 1);
    assert.equal(clipsMade([at('job-1')], [at('job-1')], ['f']), 0);
  });

  it('a clip made again (a new url) counts; a Shot gone or with no kept take does not', () => {
    const before = [scene('c', '/old.mp4'), scene('e')];
    const after = [scene('c', '/new.mp4'), { id: 'e', takes: [] }];
    assert.equal(clipsMade(before, after, ['c', 'e', 'gone']), 1);
  });
});
