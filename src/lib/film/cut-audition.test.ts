import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SceneTake } from '../day/scenes';
import {
  auditionCutShot,
  cutAuditionStep,
  cutAuditionTakes,
  cutAuditionTrimNote,
} from './cut-audition';
import type { CutShotEdits, KeyedShot } from './cut-plan';
import { takeOfferedCutMedia } from './cut-pins';

const take = (id: string, over: Partial<SceneTake> = {}): SceneTake => ({
  id,
  promptId: id,
  imageUrl: `/${id}.png`,
  at: 1,
  ...over,
});

describe('cutAuditionTakes', () => {
  const current = { url: '/b.mp4', kind: 'clip' as const, title: 'Kitchen' };
  it('the take it plays first, then the Scene’s others newest first, each once', () => {
    const takes = cutAuditionTakes({
      current,
      sceneTakes: [take('a'), take('b', { clipUrl: '/b.mp4' }), take('c', { clipUrl: '/c.mp4' })],
    });
    assert.deepEqual(
      takes.map(entry => [entry.url, entry.kind]),
      [
        ['/b.mp4', 'clip'],
        ['/c.mp4', 'clip'],
        ['/a.png', 'still'],
      ]
    );
    assert.equal(takes[1]!.thumbUrl, '/c.png');
    assert.equal(takes[1]!.entryId, 'c');
    assert.equal(takes[1]!.title, 'Kitchen');
  });
  it('leaves out rejected takes and preview drafts', () => {
    const takes = cutAuditionTakes({
      current,
      sceneTakes: [take('a', { review: 'rejected' }), take('d', { tier: 'preview' }), take('e')],
    });
    assert.deepEqual(
      takes.map(entry => entry.url),
      ['/b.mp4', '/e.png']
    );
  });
  it('adds the takes the shot had before, after its Scene’s', () => {
    const takes = cutAuditionTakes({
      current,
      sceneTakes: [take('e')],
      pin: {
        url: '/b.mp4',
        kind: 'clip',
        at: 2,
        previous: { url: '/old.mp4', kind: 'clip', at: 1, trimStartSec: 1 },
        earlier: [
          { url: '/e.png', kind: 'still', at: 0 },
          { url: '/older.png', kind: 'still', at: 0 },
        ],
      },
    });
    assert.deepEqual(
      takes.map(entry => entry.url),
      ['/b.mp4', '/e.png', '/old.mp4', '/older.png']
    );
  });
  it('a shot with nothing else has one take', () => {
    assert.equal(cutAuditionTakes({ current }).length, 1);
  });
});

describe('cutAuditionStep', () => {
  it('goes round the list both ways', () => {
    assert.equal(cutAuditionStep(0, 3, 1), 1);
    assert.equal(cutAuditionStep(2, 3, 1), 0);
    assert.equal(cutAuditionStep(0, 3, -1), 2);
    assert.equal(cutAuditionStep(0, 0, 1), 0);
  });
});

describe('auditionCutShot', () => {
  const shots: KeyedShot[] = [
    { key: 'scenes:a', title: 'Kitchen', url: '/a.mp4', kind: 'clip', thumbUrl: '/a.png', entryId: 'a' },
    { key: 'scenes:b', title: 'Park', url: '/p.png', kind: 'still' },
  ];
  const edits: CutShotEdits = { shots: { 'scenes:a': { trimStartSec: 1, trimEndSec: 4 } } };
  const media = { url: '/c.mp4', kind: 'clip' as const, thumbUrl: '/c.png', entryId: 'c' };

  it('swaps the shot’s media for the monitor and leaves the others alone', () => {
    const trial = auditionCutShot({ shots, edits, key: 'scenes:a', media, durationSec: 6 });
    assert.equal(trial.shots[0]!.url, '/c.mp4');
    assert.equal(trial.shots[0]!.thumbUrl, '/c.png');
    assert.equal(trial.shots[0]!.entryId, 'c');
    assert.equal(trial.shots[0]!.title, 'Kitchen');
    assert.equal(trial.shots[1], shots[1]);
    assert.equal(shots[0]!.url, '/a.mp4', 'the input is not changed');
  });

  it('fits the trim as Use it here does', () => {
    const fits = auditionCutShot({ shots, edits, key: 'scenes:a', media, durationSec: 6 });
    assert.equal(fits.trim, 'kept');
    assert.equal(fits.edits?.shots?.['scenes:a']?.trimEndSec, 4);
    const short = auditionCutShot({ shots, edits, key: 'scenes:a', media, durationSec: 3 });
    assert.equal(short.trim, 'clamped');
    assert.equal(short.edits?.shots?.['scenes:a']?.trimEndSec, undefined);
    assert.equal(short.edits?.shots?.['scenes:a']?.trimStartSec, 1);
    const unknown = auditionCutShot({ shots, edits, key: 'scenes:a', media, durationSec: null });
    assert.equal(unknown.trim, 'reset');
    assert.equal(unknown.edits?.shots?.['scenes:a']?.trimStartSec, undefined);

    // The same trim "Use it here" would leave on a pinned shot.
    const pinned: CutShotEdits = {
      shots: { 'scenes:a': { ...edits.shots!['scenes:a'], pin: { url: '/a.mp4', kind: 'clip', at: 1 } } },
    };
    const used = takeOfferedCutMedia(pinned, 'scenes:a', { ...media, key: 'scenes:a', title: '' }, {
      offeredDurationSec: 3,
    });
    const trial = auditionCutShot({ shots, edits: pinned, key: 'scenes:a', media, durationSec: 3 });
    const { pin: _a, ...usedEdit } = used.edits!.shots!['scenes:a']!;
    const { pin: _b, ...trialEdit } = trial.edits!.shots!['scenes:a']!;
    assert.deepEqual(trialEdit, usedEdit);
  });

  it('the take it plays already, or an unknown shot, changes nothing', () => {
    const same = auditionCutShot({
      shots,
      edits,
      key: 'scenes:a',
      media: { url: '/a.mp4', kind: 'clip' },
    });
    assert.equal(same.edits, edits);
    assert.equal(same.trim, 'none');
    assert.equal(auditionCutShot({ shots, edits, key: 'x', media }).edits, edits);
  });

  it('says what happened to the trim', () => {
    assert.match(cutAuditionTrimNote('reset'), /reset/);
    assert.match(cutAuditionTrimNote('clamped'), /end moved/);
    assert.equal(cutAuditionTrimNote('none'), '');
  });
});
