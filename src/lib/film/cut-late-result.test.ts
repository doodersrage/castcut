/**
 * Late-finishing Cut renders update only their own extra and shots on the stored edit (#828):
 * credits, other shots, removed extras, and sound effects (including #838's 60-sound list) stay
 * intact, and an already-settled result is never applied twice.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_FILM_CUT_OPTIONS, type FilmCutOptionsValue } from '@/components/FilmCutOptionsControls';
import { withCutLateRender } from './cut-late-result';
import type { CutExtra } from './cut-room';

const baseOptions = (): FilmCutOptionsValue => ({
  ...DEFAULT_FILM_CUT_OPTIONS,
  credits: 'Directed by Alice',
  sound: {
    effects: Array.from({ length: 60 }, (_, i) => ({
      id: `sfx-${i}`,
      url: `/s${i}.wav`,
      name: `SFX ${i}`,
      atSec: i,
      level: 0.5,
    })),
  },
  shotEdits: {
    shots: {
      'shot-1': { include: true, trimEndSec: 4 },
      'shot-2': { include: true, caption: 'Keep me' },
    },
  },
});

describe('withCutLateRender keeps edits made meanwhile (#828)', () => {
  it('longer copy updates only its own extra and shots, keeping credits and 60 sounds', () => {
    const ext: CutExtra = {
      key: 'x:ext-1',
      kind: 'extended',
      bySec: 4,
      of: 'shot-1',
      status: 'rendering',
      jobId: 'job-1',
    };
    const stored = { extras: [ext], options: baseOptions() };
    const result = withCutLateRender(stored, ext.key, {
      status: 'ready',
      url: '/api/comfyui/view?filename=long.mp4&type=output',
    });
    assert.ok(result);
    assert.equal(result.edit.options.credits, 'Directed by Alice');
    assert.equal(result.edit.options.sound?.effects?.length, 60);
    assert.equal(result.edit.options.shotEdits?.shots?.['shot-2']?.caption, 'Keep me');
    assert.equal(result.edit.options.shotEdits?.shots?.['shot-1']?.include, false);
    assert.equal(result.edit.options.shotEdits?.shots?.['x:ext-1']?.include, true);
    assert.equal(result.edit.options.shotEdits?.shots?.['x:ext-1']?.trimEndSec, undefined);
  });

  it('removed extra returns null so it stays removed and the caller warns', () => {
    const stored = { extras: [] as CutExtra[], options: baseOptions() };
    const result = withCutLateRender(stored, 'x:removed', {
      status: 'ready',
      url: '/api/comfyui/view?filename=gone.mp4&type=output',
    });
    assert.equal(result, null);
  });

  it('already-ready extra is left untouched (only one page picks it up)', () => {
    const ext: CutExtra = {
      key: 'x:ext-1',
      kind: 'extended',
      bySec: 4,
      of: 'shot-1',
      status: 'ready',
      url: '/first.mp4',
      jobId: 'job-1',
    };
    const stored = { extras: [ext], options: baseOptions() };
    const result = withCutLateRender(stored, ext.key, {
      status: 'ready',
      url: '/second.mp4',
    });
    assert.ok(result);
    assert.equal(result.edit, stored);
  });

  it('removed original added shot stays removed (targetGone)', () => {
    const ext: CutExtra = {
      key: 'x:ext-1',
      kind: 'extended',
      bySec: 4,
      of: 'x:deleted-shot',
      status: 'rendering',
      jobId: 'job-1',
    };
    const stored = { extras: [ext], options: baseOptions() };
    const result = withCutLateRender(stored, ext.key, { status: 'ready', url: '/long.mp4' });
    assert.ok(result);
    assert.equal(result.targetGone, true);
    assert.equal(result.edit.options.shotEdits?.shots?.['x:deleted-shot'], undefined);
  });

  it('bridge ready updates only the join on its target shot and keeps other edits', () => {
    const bridge: CutExtra = {
      key: 'x:bridge-1',
      kind: 'bridge',
      from: 'shot-1',
      to: 'shot-2',
      status: 'rendering',
      promptId: 'p-1',
    };
    const stored = { extras: [bridge], options: baseOptions() };
    const result = withCutLateRender(stored, bridge.key, { status: 'ready', url: '/bridge.mp4' });
    assert.ok(result);
    assert.equal(result.edit.options.credits, 'Directed by Alice');
    assert.equal(result.edit.options.sound?.effects?.length, 60);
    assert.equal(result.edit.options.shotEdits?.shots?.['shot-2']?.caption, 'Keep me');
    assert.equal(result.edit.options.shotEdits?.shots?.['shot-2']?.transition, 'cut');
  });

  it('unplayable extended copy leaves original shot included and flags unplayable', () => {
    const ext: CutExtra = {
      key: 'x:ext-1',
      kind: 'extended',
      bySec: 4,
      of: 'shot-1',
      status: 'rendering',
      jobId: 'job-1',
    };
    const stored = { extras: [ext], options: baseOptions() };
    const result = withCutLateRender(
      stored,
      ext.key,
      { status: 'ready', url: '/bad.mp4' },
      { playableCopy: () => null }
    );
    assert.ok(result);
    assert.equal(result.unplayable, true);
    assert.equal(result.edit.options.shotEdits?.shots?.['shot-1']?.include, true);
  });
});
