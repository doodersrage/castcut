import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CastVoice, CharacterRecord } from '../character/os';
import { sceneCutShots, scriptScenesInOrder, type SavedScene } from '../day/scenes';
import { storyboard } from '../day/storyboard';
import { parseScript } from '../script/parse';
import { cutScriptShots } from './cut-scripts';
import { applyCutShotEdits } from './cut-plan';
import {
  cutSpeakerOf,
  lineCastOf,
  lineSpeakerNames,
  spokenLineNeeded,
  spokenLinesToRead,
  spokenReadOf,
} from './cut-lines';
import {
  cutReadyCandidates,
  cutReadyCoverageLine,
  cutReadyHref,
  cutReadyNotice,
  cutReadyShots,
  cutReadySpeakers,
  estimateCutReady,
  normalizeCutReadyMark,
  planCutReadyLines,
  CUT_READY_CUE_SECONDS,
  CUT_READY_PAGE_LINE_SECONDS,
} from './cut-ready';

const voice = (sample: string, extra: Partial<CastVoice> = {}): CastVoice =>
  ({ sample, at: 1, ...extra }) as CastVoice;
const person = (id: string, name: string, extra: Partial<CharacterRecord> = {}): CharacterRecord =>
  ({ id, name, version: 1, updatedAt: 1, ...extra }) as CharacterRecord;

const mara = person('mara', 'Mara', { traits: { sex: 'woman' } as never, voice: voice('mara.wav') });
const rob = person('rob', 'Rob', { traits: { sex: 'man' } as never, voice: voice('rob.wav', { base: true }) });
const june = person('june', 'June', { traits: { sex: 'woman' } as never });
/** The Cast as the page has it (every member, in the store's order). */
const cast = [person('other', 'Pia'), mara, rob, june];

const SOURCE = `Title: The Spare Key

INT. KITCHEN - NIGHT

Mara waits.

MARA
Where were you?

ROB
Out.

INT. HALL - NIGHT

JUNE
Leave him be.
`;
const script = { id: 'ep', castId: 'mara', name: 'The Spare Key', source: SOURCE, updatedAt: 1 };

const scene = (id: string, slot: Record<string, unknown>, extra: Partial<SavedScene> = {}): SavedScene =>
  ({
    id,
    castId: 'mara',
    name: id,
    slot: { id: 'morning', label: 'Morning', ...slot },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/${id}.png`, at: 1 }],
    keptTakeId: `${id}-t`,
    fromScript: { scriptId: 'ep', sceneId: 'int-kitchen-night', shotId: `${id}~1` },
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }) as SavedScene;

const scenes: SavedScene[] = [
  scene('s1', { line: 'Where were you?', sceneHints: 'She waits by the door.' }),
  scene('s2', { sceneHints: 'Rob says: “Out.” He shrugs.' }),
  scene('s3', { sceneHints: 'June says: “Leave him be.”' }),
  scene('s4', { sceneHints: 'Teo says: “Nobody asked me.”' }),
  scene('s5', { sceneHints: 'An empty hall.' }),
  // Not the run's: another script's, and one with no kept take.
  scene('x1', { line: 'Not this one.' }, { fromScript: { scriptId: 'other', sceneId: 'a', shotId: 'a~1' } }),
  scene('s6', { line: 'Not kept yet.' }, { takes: [], keptTakeId: undefined }),
];
const run = {
  id: 'run-1',
  castId: 'mara',
  scriptId: 'ep',
  items: ['s1', 's2', 's3', 's4', 's5', 's6'].map(sceneId => ({ sceneId, include: true })),
};

/** The page's shots for this script's cut (useCutRoom: its script's Scenes in order, edits on). */
function pageShots() {
  const rows = storyboard({ scenes: parseScript(script.source).scenes, shots: [], made: scenes });
  const made = sceneCutShots(scriptScenesInOrder(scenes, script), 'mara', 3, true);
  return applyCutShotEdits(cutScriptShots({ rows, made, cards: new Map() }), undefined);
}

/** The page's key for each still line (its whole Cast; deliveries as kept). */
function pageKeys(deliveries: Record<string, string>, people = cast) {
  const lookup = (id: string) => people.find(entry => entry.id === id);
  const ctx = {
    speakerOf: (said: Parameters<typeof cutSpeakerOf>[0]) =>
      cutSpeakerOf(said, { lead: lookup('mara'), people }),
    voiceOf: (id: string) => {
      const kept = lookup(id)?.voice;
      return kept?.sample?.trim() ? kept : null;
    },
    deliveries,
    castSex: lookup('mara')?.traits?.sex,
  };
  return new Map(
    pageShots().flatMap(shot => {
      const read = spokenReadOf(shot, ctx);
      return read ? [[shot.key, read.cacheKey] as const] : [];
    })
  );
}

/** The run's bundle at Start: the lead and partner, and who its lines name. */
const bundleCast = { castId: 'mara', cast: [mara], lineCast: lineCastOf(lineSpeakerNames(scenes), cast) };

describe('reading ahead: every line the server reads has the key the page builds', () => {
  const deliveries = { 'scenes:s1': 'sharp', 'scenes:s2': 'flat', 'scenes:s4': 'bored' };
  it('the run’s own Scenes of its script with a kept take, keyed as Cut keys them', () => {
    assert.deepEqual(
      cutReadyShots(run, scenes).map(shot => shot.key).sort(),
      ['scenes:s1', 'scenes:s2', 'scenes:s3', 'scenes:s4', 'scenes:s5']
    );
    assert.deepEqual(cutReadyShots({ ...run, scriptId: undefined }, scenes), []);
  });

  it('same fixture, both paths: each line read ahead under the page’s key; the rest left, and why', () => {
    const speakers = cutReadySpeakers(bundleCast);
    const candidates = cutReadyCandidates(cutReadyShots(run, scenes), speakers);
    const plan = planCutReadyLines({ candidates, speakers, deliveries });
    const page = pageKeys(deliveries);
    // s1 (the lead), s2 (Rob, a base voice), s4 (Teo: not in the Cast) read ahead.
    assert.equal(plan.lines.length, 3);
    for (const candidate of candidates) {
      const built = plan.lines.find(line => line.input.line === candidate.said.text);
      if (built) assert.equal(built.key, page.get(candidate.shot.key), candidate.shot.key);
    }
    assert.deepEqual(new Set(plan.builtKeys), new Set([...page.values()].filter(key => plan.builtKeys.includes(key))));
    // June has no voice (Cut gives her one first); s5 says nothing.
    assert.deepEqual(plan.left, { noVoice: 1, unbuilt: 0 });
    assert.equal(plan.total, 4);
    // And the page's list for the same cut holds every key the server read.
    const pageList = spokenLinesToRead(pageShots(), {
      speakerOf: said => cutSpeakerOf(said, { lead: mara, people: cast }),
      voiceOf: id => cast.find(entry => entry.id === id)?.voice ?? null,
      deliveries,
      castSex: 'woman',
    });
    for (const line of plan.lines) {
      assert.ok(
        pageList.some(entry => entry.key === line.key && entry.secsKey === line.secsKey),
        line.key
      );
      assert.deepEqual(pageList.find(entry => entry.key === line.key)!.input, line.input);
    }
  });

  it('with a voice given before the run, her line is read ahead too, under the page’s key', () => {
    const voiced = person('june', 'June', { traits: { sex: 'woman' } as never, voice: voice('june-base.wav', { base: true }) });
    const people = cast.map(member => (member.id === 'june' ? voiced : member));
    const speakers = cutReadySpeakers({ ...bundleCast, lineCast: lineCastOf(lineSpeakerNames(scenes), people) });
    const all = { ...deliveries, 'scenes:s3': 'gentle' };
    const plan = planCutReadyLines({ candidates: cutReadyCandidates(cutReadyShots(run, scenes), speakers), speakers, deliveries: all });
    assert.deepEqual(plan.left, { noVoice: 0, unbuilt: 0 });
    const page = pageKeys(all, people);
    assert.ok(plan.lines.some(line => line.key === page.get('scenes:s3')));
  });

  it('a line whose key can’t be built here is left: no delivery, a bundle from before, no lead', () => {
    const speakers = cutReadySpeakers(bundleCast);
    const candidates = cutReadyCandidates(cutReadyShots(run, scenes), speakers);
    const noDelivery = planCutReadyLines({ candidates, speakers, deliveries: { 'scenes:s1': 'sharp' } });
    assert.deepEqual(noDelivery.left, { noVoice: 1, unbuilt: 2 });
    // A bundle saved before lineCast: only the lead's own lines.
    const old = cutReadySpeakers({ castId: 'mara', cast: [mara] });
    const oldPlan = planCutReadyLines({ candidates: cutReadyCandidates(cutReadyShots(run, scenes), old), speakers: old, deliveries });
    assert.equal(oldPlan.lines.length, 1);
    assert.deepEqual(oldPlan.left, { noVoice: 0, unbuilt: 3 });
    // The lead's record missing: nothing can be said for sure.
    const none = cutReadySpeakers({ castId: 'mara', cast: [], lineCast: bundleCast.lineCast });
    assert.equal(
      planCutReadyLines({ candidates: cutReadyCandidates(cutReadyShots(run, scenes), none), speakers: none, deliveries }).lines.length,
      0
    );
  });
});

describe('a voice changed after the read-ahead (a stills-only run): that speaker’s lines are read again', () => {
  it('the changed speaker’s key changes and the page reads it; the others’ keys stay', () => {
    const deliveries = { 'scenes:s1': 'sharp', 'scenes:s2': 'flat', 'scenes:s4': 'bored' };
    const speakers = cutReadySpeakers(bundleCast);
    const ahead = planCutReadyLines({
      candidates: cutReadyCandidates(cutReadyShots(run, scenes), speakers),
      speakers,
      deliveries,
    });
    // What the server kept, under the keys it read with.
    const known = Object.fromEntries(ahead.lines.map(line => [line.key, '/read.wav']));
    // Rob's base voice swapped for one heard on the Cast page (Hear other voices → Use this voice).
    const changed = cast.map(member =>
      member.id === 'rob' ? { ...member, voice: voice('rob-audition.wav') } : member
    );
    const before = pageKeys(deliveries);
    const after = pageKeys(deliveries, changed);
    assert.notEqual(after.get('scenes:s2'), before.get('scenes:s2'));
    for (const key of ['scenes:s1', 'scenes:s4']) assert.equal(after.get(key), before.get(key), key);
    // The page's list for the cut now: Rob's line is needed (no read kept under its new key)…
    const pageList = spokenLinesToRead(pageShots(), {
      speakerOf: said => cutSpeakerOf(said, { lead: mara, people: changed }),
      voiceOf: id => changed.find(entry => entry.id === id)?.voice ?? null,
      deliveries,
      castSex: 'woman',
    });
    const needed = pageList.filter(line => spokenLineNeeded(line, known)).map(line => line.input.line);
    assert.ok(needed.includes('Out.'));
    // …in the new voice (its sample, no longer a base voice); Mara's and Teo's reads are used.
    const rob = pageList.find(line => line.input.line === 'Out.')!;
    assert.equal(rob.input.voiceSample, 'rob-audition.wav');
    assert.equal(rob.input.voiceBase, undefined);
    assert.ok(!needed.includes('Where were you?'));
    assert.ok(!needed.includes('Nobody asked me.'));
  });
});

describe('the time the page’s cut still takes (an estimate)', () => {
  it('layout, a cue a scene at most, the lines left to the page, the encode from the length', () => {
    const shots = [
      { kind: 'still', sceneGroup: 'ep|a' },
      { kind: 'still', sceneGroup: 'ep|a' },
      { kind: 'clip', sceneGroup: 'ep|b' },
    ];
    const none = estimateCutReady({ shots, pageLines: 0 });
    assert.equal(none.filmSec, 10);
    assert.equal(none.cues, 2);
    const some = estimateCutReady({ shots, pageLines: 3 });
    assert.equal(some.seconds - none.seconds, 3 * CUT_READY_PAGE_LINE_SECONDS);
    assert.ok(none.seconds >= 2 * CUT_READY_CUE_SECONDS);
    // A long line holds its still longer: a longer film, a longer encode.
    assert.ok(estimateCutReady({ shots, lineWords: [40], pageLines: 0 }).filmSec > none.filmSec);
    assert.equal(estimateCutReady({ shots: [], pageLines: 0 }).cues, 1);
  });
});

describe('the ready-to-cut mark as stored (normalizeCutReadyMark)', () => {
  it('reads a full mark as written', () => {
    const mark = {
      id: 'run-1',
      status: 'ready',
      castId: 'mara',
      scriptId: 'ep',
      label: 'The Spare Key',
      step: 'reading',
      linesJobId: 'job-1',
      coverage: { total: 4, ahead: 3, left: { noVoice: 1, unbuilt: 0, failed: 0 } },
      estimate: { seconds: 300, filmSec: 60, cues: 2, pageLines: 1 },
      startedAt: 1,
      updatedAt: 2,
      readyAt: 2,
    };
    assert.deepEqual(normalizeCutReadyMark({ ...mark, scope: 'global', owner: null, plan: {} }), mark);
  });
  it('an older or partial row: defaults, no made-up coverage', () => {
    assert.deepEqual(normalizeCutReadyMark({ id: 'r', castId: 'c' }), {
      id: 'r',
      status: 'running',
      castId: 'c',
      label: 'your episode',
      startedAt: 0,
      updatedAt: 0,
    });
    const odd = normalizeCutReadyMark({
      id: 'r',
      castId: 'c',
      status: 'weird',
      step: 'nope',
      coverage: { total: -2, ahead: 'x', left: null },
      estimate: { seconds: Number.NaN },
      readyAt: 'soon',
    })!;
    assert.equal(odd.status, 'running');
    assert.equal(odd.step, undefined);
    assert.deepEqual(odd.coverage, { total: 0, ahead: 0, left: { noVoice: 0, unbuilt: 0, failed: 0 } });
    assert.equal(odd.estimate?.seconds, 0);
    assert.equal(odd.readyAt, undefined);
  });
  it('malformed: null', () => {
    for (const raw of [null, undefined, 'x', 3, [], {}, { id: 'r' }, { castId: 'c' }, { id: ' ', castId: 'c' }]) {
      assert.equal(normalizeCutReadyMark(raw), null);
    }
  });
});

describe('what the notice and the banner say', () => {
  it('read ahead, what is left and why; the estimate; Cut it now’s link', () => {
    const coverage = { total: 46, ahead: 40, left: { noVoice: 2, unbuilt: 3, failed: 1 } };
    assert.equal(
      cutReadyCoverageLine(coverage),
      'read ahead: 40 of 46 lines; 6 left to the page (2 no voice yet, 3 key couldn’t be built, 1 not read (the server couldn’t))'
    );
    assert.equal(
      cutReadyCoverageLine({ total: 1, ahead: 1, left: { noVoice: 0, unbuilt: 0, failed: 0 } }),
      'read ahead: 1 of 1 line'
    );
    const notice = cutReadyNotice({
      id: 'r',
      status: 'ready',
      castId: 'mara',
      label: 'The Spare Key',
      coverage,
      estimate: { seconds: 400, filmSec: 120, cues: 3, pageLines: 6 },
      startedAt: 1,
      updatedAt: 1,
    });
    assert.equal(notice.title, 'Your episode is ready to cut');
    assert.match(notice.body, /The Spare Key — read ahead: 40 of 46 lines/);
    assert.match(notice.body, /about 7 minutes \(an estimate: music by scene, the encode, and the lines left to the page\)/);
    assert.equal(
      cutReadyHref({ castId: 'mara', scriptId: 'e p' }),
      '/cut?from=scenes&character=mara&script=e%20p&autocut=1'
    );
    assert.equal(cutReadyHref({ castId: 'mara' }), '/cut?from=scenes&character=mara&autocut=1');
  });
});
