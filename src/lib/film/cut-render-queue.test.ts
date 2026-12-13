import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUT_RENDER_READY,
  cutRenderDoneProgress,
  cutRenderSoundNote,
  CUT_RENDER_KEEP_MS,
  cutRenderFilename,
  cutRenderKeptUntil,
  cutRendersAfterRestart,
  expiredCutRenders,
  isCutRenderId,
  newCutRenderId,
  nextCutRender,
  normalizeCutRenders,
  publicCutRender,
  visibleCutRenders,
  type CutRender,
} from './cut-render-queue';

const entry = (id: string, over: Partial<CutRender> = {}): CutRender => ({
  id,
  label: id,
  filename: 'film',
  status: 'waiting',
  ratio: 0,
  progress: '',
  createdAt: 1,
  ...over,
});

describe('cut render queue', () => {
  it('ids are safe file names', () => {
    const id = newCutRenderId(1_700_000_000_000, 0.5);
    assert.ok(isCutRenderId(id), id);
    for (const bad of ['../x', 'r12', 'Rabcdefg', 'rabc/defg', 7, null]) {
      assert.equal(isCutRenderId(bad), false, String(bad));
    }
  });

  it('download names keep letters, digits, dot, dash; never a folder', () => {
    assert.equal(cutRenderFilename('rae-film-2026-12-02.mp4'), 'rae-film-2026-12-02');
    assert.equal(cutRenderFilename('../../etc/passwd'), 'etc-passwd');
    assert.equal(cutRenderFilename('a "quoted" name'), 'a-quoted-name');
    assert.equal(cutRenderFilename(''), 'film');
    assert.equal(cutRenderFilename(undefined), 'film');
  });

  it('reads back a stored list, dropping what does not read', () => {
    const list = normalizeCutRenders([
      { id: 'rabcdef1', label: ' Vertical ', status: 'done', createdAt: 5, finishedAt: 9, extension: 'mov', hasStems: true, ratio: 3 },
      { id: 'rabcdef1', status: 'waiting', createdAt: 6 },
      { id: '../evil', status: 'waiting', createdAt: 1 },
      { id: 'rabcdef2', status: 'lost', createdAt: 1 },
      { id: 'rabcdef3', status: 'waiting' },
      'nope',
    ]);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      id: 'rabcdef1',
      label: 'Vertical',
      filename: 'film',
      status: 'done',
      ratio: 1,
      progress: '',
      createdAt: 5,
      finishedAt: 9,
      extension: 'mov',
      hasStems: true,
    });
    assert.deepEqual(normalizeCutRenders('x'), []);
  });

  it('one at a time, oldest first', () => {
    const list = [entry('rbbbbbb1', { createdAt: 3 }), entry('raaaaaa1', { createdAt: 2 })];
    assert.equal(nextCutRender(list)?.id, 'raaaaaa1');
    assert.equal(nextCutRender([...list, entry('rcccccc1', { status: 'running' })]), null);
    assert.equal(nextCutRender([entry('rdddddd1', { status: 'done' })]), null);
  });

  it('a render the restart cut short starts again', () => {
    const [again, done] = cutRendersAfterRestart([
      entry('raaaaaa1', { status: 'running', ratio: 0.6, startedAt: 4 }),
      entry('rbbbbbb1', { status: 'done', ratio: 1 }),
    ]);
    assert.equal(again!.status, 'waiting');
    assert.equal(again!.ratio, 0);
    assert.equal(again!.startedAt, undefined);
    assert.match(again!.progress, /restarted/);
    assert.equal(done!.status, 'done');
  });

  it('finished renders go after a week, or the oldest past the cap; waiting ones never', () => {
    const now = 10 * CUT_RENDER_KEEP_MS;
    const list = [
      entry('rold0001', { status: 'done', finishedAt: now - CUT_RENDER_KEEP_MS - 1 }),
      entry('rnew0001', { status: 'done', finishedAt: now - 1000 }),
      entry('rerr0001', { status: 'error', finishedAt: now - CUT_RENDER_KEEP_MS - 1 }),
      entry('rwait001', { createdAt: 0 }),
    ];
    assert.deepEqual(expiredCutRenders(list, now).sort(), ['rerr0001', 'rold0001']);
    const crowded = [
      entry('rwait001'),
      entry('rwait002'),
      entry('rdone001', { status: 'done', finishedAt: now - 30 }),
      entry('rdone002', { status: 'done', finishedAt: now - 20 }),
    ];
    assert.deepEqual(expiredCutRenders(crowded, now, CUT_RENDER_KEEP_MS, 3), ['rdone001']);
    assert.deepEqual(expiredCutRenders([entry('rwait001'), entry('rwait002')], now, 1, 1), []);
  });

  it('says how long a finished render is kept', () => {
    assert.equal(cutRenderKeptUntil(entry('raaaaaa1', { status: 'done', finishedAt: 100 })), 100 + CUT_RENDER_KEEP_MS);
    assert.equal(cutRenderKeptUntil(entry('raaaaaa1')), null);
  });

  it('with sign-in each sees their own, and never the address or owner', () => {
    const list = [
      entry('raaaaaa1', { userId: 'u1', origin: 'http://127.0.0.1:1' }),
      entry('rbbbbbb1', { userId: 'u2' }),
    ];
    assert.deepEqual(visibleCutRenders(list, 'u1').map(e => e.id), ['raaaaaa1']);
    assert.equal(visibleCutRenders(list, null).length, 2);
    const shown = publicCutRender(list[0]!);
    assert.equal('origin' in shown, false);
    assert.equal('userId' in shown, false);
  });

  it('a finished render shows the sound-only raise note; anything else shows none (#313)', () => {
    const note = 'raised 1 sound-only line to sit just under the spoken lines (−14.0 LUFS)';
    assert.equal(cutRenderDoneProgress(note), note);
    assert.equal(cutRenderDoneProgress(`  ${note}  `), note);
    assert.equal(cutRenderDoneProgress(undefined), CUT_RENDER_READY);
    assert.equal(cutRenderDoneProgress('   '), CUT_RENDER_READY);
    assert.equal(cutRenderDoneProgress('x'.repeat(500)).length, 300);
    assert.equal(cutRenderSoundNote({ status: 'done', progress: note }), note);
    assert.equal(cutRenderSoundNote({ status: 'done', progress: CUT_RENDER_READY }), null);
    assert.equal(cutRenderSoundNote({ status: 'done', progress: '' }), null);
    // Earlier versions' finished entries read as before.
    assert.equal(cutRenderSoundNote({ status: 'running', progress: 'Encoding shot 3 of 12…' }), null);
    assert.equal(cutRenderSoundNote({ status: 'waiting', progress: 'Waiting' }), null);
  });
});
