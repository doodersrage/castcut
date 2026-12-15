import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextProductionActions } from './production-next';
import type { ProductionOverview } from './production-overview';

const overview = (patch: Partial<ProductionOverview> = {}): ProductionOverview => ({
  castId: 'nora',
  scenes: {
    total: 3,
    planned: 1,
    rendering: 0,
    toReview: 1,
    kept: 1,
    keptLooksWrong: 1,
    inCut: 1,
    items: [
      { id: 's-new', name: 'Hallway', state: 'planned', takes: 0, keptLooksWrong: false, inCut: false },
      { id: 's-rev', name: 'Kitchen', state: 'to-review', takes: 2, keptLooksWrong: false, inCut: false },
      { id: 's-bad', name: 'Rooftop', state: 'kept', takes: 1, keptLooksWrong: true, inCut: true },
    ],
  },
  script: {
    scripts: 1,
    scenes: 2,
    planned: 1,
    shots: 4,
    made: 0,
    kept: 0,
    openFindings: 2,
    uncovered: [{ scriptId: 'sc1', scriptName: 'Draft', sceneId: 'int-bar', heading: 'INT. BAR - NIGHT' }],
  },
  jobs: { waiting: 0, running: 0, failed: 1, lost: 1, problems: [{ promptId: 'p', outcome: 'failed', message: 'Out of memory', at: 1 }] },
  continuity: { open: 1, accepted: 0, sceneIds: ['s-bad'] },
  cut: { versions: 0, films: 0 },
  ...patch,
});

describe('Film Director next actions (M5 W2)', () => {
  it('ranks what blocks first, and links each to the exact place', () => {
    const actions = nextProductionActions(overview(), { name: 'Nora', hasReference: false });
    assert.deepEqual(
      actions.map(action => action.kind),
      ['cast-reference', 'retry-jobs', 'replace-wrong', 'review-takes', 'continuity', 'first-take', 'cover-gap', 'coverage-findings']
    );
    const byKind = Object.fromEntries(actions.map(action => [action.kind, action]));
    assert.equal(byKind['cast-reference']!.href, '/characters/nora');
    assert.equal(byKind['retry-jobs']!.title, '2 jobs failed or were lost');
    assert.match(byKind['retry-jobs']!.detail, /Out of memory/);
    assert.equal(byKind['replace-wrong']!.href, '/scene?character=nora&scene=s-bad');
    assert.equal(byKind['review-takes']!.title, 'Review 2 takes of Kitchen');
    assert.equal(byKind['review-takes']!.href, '/scene?character=nora&scene=s-rev');
    assert.equal(byKind['continuity']!.href, '/cut?from=scenes#cut-continuity-section');
    assert.equal(byKind['cover-gap']!.href, '/scene?character=nora&script=sc1');
  });

  it('a paused run comes right after failed jobs', () => {
    const actions = nextProductionActions(
      overview(),
      { hasReference: true },
      { label: 'Draft', state: 'paused', stopReason: 'Kitchen’s take failed.' }
    );
    assert.deepEqual(actions.slice(0, 2).map(action => action.kind), ['retry-jobs', 'run-paused']);
    assert.equal(actions[1]!.detail, 'Kitchen’s take failed.');
    assert.equal(
      nextProductionActions(overview(), { hasReference: true }, { label: 'x', state: 'done' }).some(
        action => action.kind === 'run-paused'
      ),
      false
    );
  });

  it('says nothing when nothing waits', () => {
    const calm = overview({
      scenes: { total: 1, planned: 0, rendering: 0, toReview: 0, kept: 1, keptLooksWrong: 0, inCut: 1, items: [{ id: 's', name: 'S', state: 'kept', takes: 1, keptLooksWrong: false, inCut: true }] },
      script: { scripts: 0, scenes: 0, planned: 0, shots: 0, made: 0, kept: 0, openFindings: 0, uncovered: [] },
      jobs: { waiting: 1, running: 1, failed: 0, lost: 0, problems: [] },
      continuity: { open: 0, accepted: 2, sceneIds: [] },
    });
    assert.deepEqual(nextProductionActions(calm, { hasReference: true }), []);
  });

  it('lists a shot with two versions waiting (Scene revisions), linked to the shot, near the top', () => {
    const base = overview();
    const withTwo = overview({
      scenes: {
        ...base.scenes,
        items: base.scenes.items.map(item => (item.id === 's-rev' ? { ...item, twoVersions: true } : item)),
      },
    });
    const actions = nextProductionActions(withTwo, { hasReference: true });
    const choose = actions.find(action => action.kind === 'choose-version')!;
    assert.equal(choose.id, 'choose-version:s-rev');
    assert.equal(choose.title, 'Kitchen has two versions');
    assert.equal(choose.href, '/scene?character=nora&scene=s-rev');
    assert.equal(actions[0]!.kind, 'choose-version');
    // None waiting: none listed.
    assert.equal(nextProductionActions(base, { hasReference: true }).some(action => action.kind === 'choose-version'), false);
  });
  it('lists a kept take made before its shot or line changed (stale takes), linked to the shot', () => {
    const base = overview();
    const withStale = overview({
      scenes: {
        ...base.scenes,
        items: base.scenes.items.map(item =>
          item.id === 's-rev' ? { ...item, keptStale: 'Kept take’s clip made before the line changed' } : item
        ),
      },
    });
    const stale = nextProductionActions(withStale, { hasReference: true }).find(
      action => action.kind === 'stale-take'
    )!;
    assert.equal(stale.id, 'stale-take:s-rev');
    assert.equal(stale.title, 'Kitchen: kept take’s clip made before the line changed');
    assert.equal(stale.href, '/scene?character=nora&scene=s-rev');
    assert.match(stale.detail, /Animate it again/);
    assert.equal(nextProductionActions(base, { hasReference: true }).some(action => action.kind === 'stale-take'), false);
  });

  it('lists running clip jobs and open review notes (Film item 2), ranked among the rest', () => {
    const actions = nextProductionActions(overview(), { hasReference: true }, null, {
      clipJobs: [{ label: 'Make more realistic · Morning', progress: 'Rendering part 2 of 4' }],
      reviewNotes: [
        { name: 'Sam', text: 'The kitchen cut is too long' },
        { name: 'Ana', text: 'Love the ending' },
      ],
      notesHref: '/cut?from=day',
    });
    assert.deepEqual(
      actions.map(action => action.kind),
      ['retry-jobs', 'clip-running', 'replace-wrong', 'review-takes', 'review-notes', 'continuity', 'first-take', 'cover-gap', 'coverage-findings']
    );
    const clip = actions.find(action => action.kind === 'clip-running')!;
    assert.equal(clip.title, '“Make more realistic · Morning” is still rendering');
    assert.equal(clip.detail, 'Rendering part 2 of 4');
    // Nothing to open while it renders: no link, no button label.
    assert.equal(clip.href, undefined);
    assert.equal(clip.cta, undefined);
    const notes = actions.find(action => action.kind === 'review-notes')!;
    assert.equal(notes.title, '2 review notes to look at');
    assert.equal(notes.detail, 'Sam: “The kitchen cut is too long”');
    assert.equal(notes.href, '/cut?from=day');
    assert.equal(notes.cta, 'Open in Cut');
  });

  it('one clip-jobs item, its count in the title (so Later on two does not hide a third)', () => {
    const jobs = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ label: `Clip ${index + 1}`, progress: `${index}0%` }));
    const two = nextProductionActions(overview(), { hasReference: true }, null, { clipJobs: jobs(2) });
    const five = nextProductionActions(overview(), { hasReference: true }, null, { clipJobs: jobs(5) });
    const clipTwo = two.filter(action => action.kind === 'clip-running');
    assert.equal(clipTwo.length, 1);
    assert.equal(clipTwo[0]!.title, '2 clip jobs still rendering');
    assert.equal(clipTwo[0]!.detail, 'Clip 1 · 00% — Clip 2 · 10%');
    const clipFive = five.find(action => action.kind === 'clip-running')!;
    assert.equal(clipFive.title, '5 clip jobs still rendering');
    assert.match(clipFive.detail, / — and 2 more$/);
    assert.equal(clipTwo[0]!.id, clipFive.id);
    assert.notEqual(clipTwo[0]!.title, clipFive.title);
  });

  it('adds nothing when no clip job runs and no note is open', () => {
    const plain = nextProductionActions(overview(), { hasReference: true });
    const empty = nextProductionActions(overview(), { hasReference: true }, null, { clipJobs: [], reviewNotes: [] });
    assert.deepEqual(empty, plain);
    assert.equal(plain.some(action => action.kind === 'clip-running' || action.kind === 'review-notes'), false);
  });
});
