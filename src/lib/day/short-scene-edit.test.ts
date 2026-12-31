import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseScript } from '../script/parse';
import { draftShots, shotIdsInUse } from './script-shots';
import { patchedMomentScene, replannedMomentShots, withLlmMomentPlan } from './short-scene-edit';

const SOURCE = [
  'Title: Rooftop',
  '',
  'EXT. ROOFTOP - NIGHT',
  '',
  'Mara leans on the rail.',
  '',
  'Theo brings two cups.',
  '',
  'THEO',
  '(quietly)',
  'You came.',
  '',
  'MARA',
  'I said I would.',
  '',
  'THEO',
  'Cold?',
  '',
].join('\n');

const lines = SOURCE.split('\n');
const scene = parseScript(SOURCE).scenes[0]!;
const base = { leadSpeakers: ['MARA'], leadCue: 'MARA', lineBefore: 'I said I would.' };

describe('a scene moment edited on its card (Step 5b-ii)', () => {
  it('rewrites only the heading, the first action and the lead’s line', () => {
    const out = patchedMomentScene(lines, scene, {
      ...base,
      heading: 'EXT. ROOFTOP - EVENING',
      beat: 'Mara waits at the rail, coat buttoned.',
      line: 'I always do.',
    })!;
    const parsed = parseScript(out.join('\n'));
    const [again] = parsed.scenes;
    assert.equal(again!.heading, 'EXT. ROOFTOP - EVENING');
    const text = (kind: string) =>
      again!.elements.filter(element => element.kind === kind).map(element => element.text);
    assert.deepEqual(text('action'), ['Mara waits at the rail, coat buttoned.', 'Theo brings two cups.']);
    assert.deepEqual(text('dialogue'), ['You came.', 'I always do.', 'Cold?']);
    assert.deepEqual(text('parenthetical'), ['(quietly)']);
    assert.deepEqual(again!.speakers, ['THEO', 'MARA']);
  });

  it('takes the lead’s line away with its cue, and adds one the scene didn’t have', () => {
    const gone = patchedMomentScene(lines, scene, { ...base, heading: scene.heading, line: '' })!;
    const [without] = parseScript(gone.join('\n')).scenes;
    assert.deepEqual(
      without!.elements.filter(element => element.kind === 'dialogue').map(element => element.speaker),
      ['THEO', 'THEO']
    );
    assert.ok(!gone.includes('MARA'));
    // No double blank line where it was.
    assert.ok(!gone.some((text, index) => !text.trim() && index > 0 && !gone[index - 1]!.trim()));
    const quiet = parseScript('INT. KITCHEN - DAY\n\nShe waits.\n').scenes[0]!;
    const added = patchedMomentScene(['INT. KITCHEN - DAY', '', 'She waits.'], quiet, {
      ...base,
      lineBefore: undefined,
      heading: quiet.heading,
      line: 'Finally.',
    })!;
    const [said] = parseScript(added.join('\n')).scenes;
    assert.deepEqual(said!.speakers, ['MARA']);
  });

  it('leaves the scene as written when the card says what it says', () => {
    const same = patchedMomentScene(lines, scene, {
      ...base,
      heading: scene.heading,
      beat: 'Mara leans on the rail.',
      line: 'I said I would.',
    })!;
    assert.deepEqual(same, lines.slice(scene.from - 1, scene.to));
  });

  it('plans the shots again, each carrying its Scene by what it covers', () => {
    const before = draftShots(scene).map((shot, index) => ({ ...shot, madeSceneId: `s-${index}` }));
    // The lead's line rewritten, the time moved (a new scene id from its heading).
    const out = patchedMomentScene(lines, scene, {
      ...base,
      heading: 'EXT. ROOFTOP - EVENING',
      line: 'I always do.',
    })!;
    const moved = parseScript(out.join('\n')).scenes[0]!;
    assert.notEqual(moved.id, scene.id);
    const after = replannedMomentShots(before, moved, shotIdsInUse({ id: '' }, [], ''), {
      speaker: 'MARA',
      from: 'I said I would.',
      to: 'I always do.',
    });
    assert.equal(after.length, before.length);
    // Every Scene still has its shot — the edited line's too — and all on the new scene.
    assert.deepEqual(
      after.map(shot => shot.madeSceneId),
      before.map(shot => shot.madeSceneId)
    );
    assert.ok(after.every(shot => shot.sceneId === moved.id));
    assert.equal(after.find(shot => shot.speaker === 'MARA')!.line, 'I always do.');
    assert.equal(new Set(after.map(shot => shot.id)).size, after.length);
  });

  it('drops a shot no longer planned from the plan, and gives a new one an id of its own', () => {
    const before = draftShots(scene).map((shot, index) => ({ ...shot, madeSceneId: `s-${index}` }));
    const gone = patchedMomentScene(lines, scene, { ...base, heading: scene.heading, line: '' })!;
    const fewer = parseScript(gone.join('\n')).scenes[0]!;
    const after = replannedMomentShots(before, fewer, shotIdsInUse({ id: '' }, [], ''));
    assert.ok(!after.some(shot => shot.speaker === 'MARA' && shot.purpose === 'dialogue'));
    const kept = new Set(after.map(shot => shot.madeSceneId).filter(Boolean));
    const dropped = before.filter(shot => !kept.has(shot.madeSceneId));
    assert.ok(dropped.length >= 1);
    // A new shot never takes a dropped shot's id (its Scene still names it).
    const ids = new Set(after.map(shot => shot.id));
    assert.ok(dropped.every(shot => !ids.has(shot.id) || after.find(entry => entry.id === shot.id)!.madeSceneId === shot.madeSceneId));
    assert.equal(ids.size, after.length);
  });
});

describe('a scene written again whole (Write it, live 2026-11-20)', () => {
  // The bathroom scene of a live Short's script, after Write it: a phone rings ("V.O." over a
  // "(ringing)") and her mother calls ("V.O. - MOM").
  const AFTER = [
    'INT. BATHROOM - DAY',
    '',
    'Dara, mid-thirties, athletic build, long wet hair, towels her face.',
    '',
    'She looks at her reflection in the mirror.',
    '',
    'Dara picks up a phone off the counter.',
    '',
    'V.O.',
    '(ringing)',
    '',
    'She answers it on speaker.',
    '',
    'SUNNY DARA',
    'Yeah?',
    '',
    'V.O. - MOM',
    "Hey sweetie, just checking if you're free for dinner tonight?",
    '',
  ].join('\n');
  // As it was before: the two of them in the bath.
  const BEFORE = [
    'INT. BATHROOM - DAY',
    '',
    "Dara leans back against Rob's chest, his arms around her.",
    '',
    'ROB',
    'Stay a while.',
    '',
    'SUNNY DARA',
    'Yeah?',
    '',
  ].join('\n');
  const after = parseScript(AFTER).scenes[0]!;
  const before = parseScript(BEFORE).scenes[0]!;

  it('draws neither the ringing phone nor the caller in the room', () => {
    const shots = draftShots(after);
    assert.deepEqual(shots[0]!.who, ['SUNNY DARA']);
    const mom = shots.find(shot => shot.line?.startsWith('Hey sweetie'))!;
    assert.equal(mom.speaker, 'MOM');
    assert.equal(mom.offscreen, true);
    assert.deepEqual(mom.who, ['SUNNY DARA']);
    assert.ok(shots.every(shot => !shot.who.includes('V.O.')));
  });

  it("gives the old wide's and reaction's Scenes to no new shot, and keeps her same line's", () => {
    const old = draftShots(before).map((shot, index) => ({ ...shot, madeSceneId: `old-${index}` }));
    const oldLine = old.find(shot => shot.line === 'Yeah?')!;
    const planned = replannedMomentShots(old, after, shotIdsInUse({ id: '' }, [], ''), undefined, before);
    assert.equal(planned.find(shot => shot.purpose === 'establishing')!.madeSceneId, undefined);
    assert.ok(planned.filter(shot => shot.purpose === 'reaction').every(shot => !shot.madeSceneId));
    assert.equal(
      planned.find(shot => shot.line === 'Yeah?')!.madeSceneId,
      oldLine.madeSceneId
    );
    // A board edit (no scene before given) still carries by purpose, as Step 5b-ii does.
    const edited = replannedMomentShots(old, after, shotIdsInUse({ id: '' }, [], ''));
    assert.equal(edited.find(shot => shot.purpose === 'establishing')!.madeSceneId, 'old-0');
  });

  it('keeps a wide whose people and action are the same', () => {
    const old = draftShots(after).map((shot, index) => ({ ...shot, madeSceneId: `old-${index}` }));
    const planned = replannedMomentShots(old, after, shotIdsInUse({ id: '' }, [], ''), undefined, after);
    assert.equal(planned.find(shot => shot.purpose === 'establishing')!.madeSceneId, 'old-0');
  });
});

describe('an edit re-planned by the rules is said, and the LLM can plan it (2026-12-06)', () => {
  const edited = () => {
    const out = patchedMomentScene(lines, scene, { ...base, heading: scene.heading, line: 'I always do.' })!;
    return parseScript(out.join('\n')).scenes[0]!;
  };

  it('marks only the shots no shot it had matched; a cover plan is never marked', () => {
    const before = draftShots(scene).map((shot, index) => ({ ...shot, madeSceneId: `s-${index}` }));
    const after = replannedMomentShots(before, edited(), shotIdsInUse({ id: '' }, [], ''), undefined, undefined, { markByRules: true });
    const ruled = after.filter(shot => shot.byRules);
    assert.deepEqual(
      ruled.map(shot => [shot.speaker, shot.line, shot.madeSceneId]),
      [['MARA', 'I always do.', undefined]]
    );
    assert.ok(after.filter(shot => !shot.byRules).every(shot => shot.madeSceneId));
    // Not asked to mark (Cover this moment's plan), or nothing before: unmarked.
    assert.ok(!replannedMomentShots(before, edited(), shotIdsInUse({ id: '' }, [], '')).some(shot => shot.byRules));
    assert.ok(!replannedMomentShots([], edited(), shotIdsInUse({ id: '' }, [], ''), undefined, undefined, { markByRules: true }).some(shot => shot.byRules));
    // A second edit keeps the first one's mark on a shot it carries.
    const again = replannedMomentShots(after, edited(), shotIdsInUse({ id: '' }, [], ''), undefined, undefined, { markByRules: true });
    assert.ok(again.find(shot => shot.speaker === 'MARA' && shot.purpose === 'dialogue')!.byRules);
  });

  it('Plan with the LLM: the rules’ shots replaced, the kept ones where the LLM has their like', () => {
    const before = draftShots(scene).map((shot, index) => ({ ...shot, madeSceneId: `s-${index}` }));
    const moved = edited();
    const current = replannedMomentShots(before, moved, shotIdsInUse({ id: '' }, [], ''), undefined, undefined, { markByRules: true });
    const theo = current.find(shot => shot.speaker === 'THEO' && shot.line === 'You came.')!;
    const llm = [
      { ...theo, id: 'llm-1', madeSceneId: undefined, framing: 'close' as const },
      { id: 'llm-2', sceneId: moved.id, purpose: 'insert' as never, framing: 'close' as never, who: [], action: 'Two cups steam on the rail.', seconds: 2 },
      { id: 'llm-3', sceneId: moved.id, purpose: 'dialogue' as const, framing: 'medium' as never, who: ['MARA'], speaker: 'MARA', line: 'I always do.', seconds: 3 },
    ];
    const planned = withLlmMomentPlan(current, llm as never, moved.id, shotIdsInUse({ id: '' }, [], ''));
    assert.ok(!planned.some(shot => shot.byRules), 'no shot is the rules’ any more');
    // Theo's line kept its shot and its Scene, in the LLM's place for it.
    assert.equal(planned[0]!.id, theo.id);
    assert.equal(planned[0]!.madeSceneId, theo.madeSceneId);
    // The LLM's insert and her new line are new shots.
    assert.deepEqual(planned.slice(1, 3).map(shot => shot.action ?? shot.line), ['Two cups steam on the rail.', 'I always do.']);
    // A made shot the LLM's plan doesn't have stays at the end: its Scene is never dropped.
    const made = current.filter(shot => shot.madeSceneId).map(shot => shot.madeSceneId).sort();
    assert.deepEqual(planned.filter(shot => shot.madeSceneId).map(shot => shot.madeSceneId).sort(), made);
    assert.equal(new Set(planned.map(shot => shot.id)).size, planned.length);
  });
});

