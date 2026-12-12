import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import type { CutRender } from './cut-render-queue';
import {
  cutRenderBytes,
  cutRenderClearQuestion,
  cutRenderRemoveQuestion,
} from './cut-render-loss';

const render = (over: Partial<CutRender>): CutRender => ({
  id: 'rabc1234',
  label: 'Review copy',
  filename: 'rae-film-2026-12-02',
  status: 'done',
  ratio: 1,
  progress: '',
  createdAt: 1,
  extension: 'mp4',
  ...over,
});

const ask = (input: ReturnType<typeof cutRenderRemoveQuestion>) => lossQuestion(input!);

describe('Cut render queue: what Remove and Clear finished ask', () => {
  it('Remove names the file, its size and the stems, and says the cut stays', () => {
    const q = ask(cutRenderRemoveQuestion(render({ byteLength: 412e6, hasStems: true })));
    assert.equal(
      q.title,
      'Remove this render and delete its file (rae-film-2026-12-02.mp4, 412 MB) and its stems?'
    );
    assert.equal(q.body, 'Your cut stays; you can render it again as it is now.');
    assert.equal(q.tone, 'danger');
    assert.equal(q.confirmLabel, 'Delete');
  });

  it('Remove without a known size or stems; a master is a .mov', () => {
    const q = ask(cutRenderRemoveQuestion(render({ extension: 'mov' })));
    assert.equal(q.title, 'Remove this render and delete its file (rae-film-2026-12-02.mov)?');
  });

  it('asks nothing when nothing on disk is lost: waiting or failed', () => {
    assert.equal(cutRenderRemoveQuestion(render({ status: 'waiting' })), null);
    assert.equal(cutRenderRemoveQuestion(render({ status: 'error', error: 'x' })), null);
    assert.equal(cutRenderClearQuestion([render({ status: 'error' })]), null);
    assert.equal(cutRenderClearQuestion([]), null);
  });

  it('Clear finished counts the renders and adds up their sizes', () => {
    const q = ask(
      cutRenderClearQuestion([
        render({ id: 'r1aaaaaa', byteLength: 0.5e9 }),
        render({ id: 'r2aaaaaa', byteLength: 0.4e9 }),
        render({ id: 'r3aaaaaa', byteLength: 0.3e9 }),
        render({ id: 'r4aaaaaa', status: 'waiting' }),
      ])
    );
    assert.equal(q.title, 'Delete 3 finished renders and their files (1.2 GB)?');
    assert.equal(q.body, 'Your cuts stay; you can render them again as they are now.');
  });

  it('Clear finished: one render, stems, an unknown size, and failed ones', () => {
    const one = ask(cutRenderClearQuestion([render({ byteLength: 412e6, hasStems: true }), render({ id: 'r9aaaaaa', status: 'error' })]));
    assert.equal(one.title, 'Delete 1 finished render, its file (412 MB) and its stems?');
    assert.equal(
      one.body,
      'Your cut stays; you can render it again as it is now. The failed render goes too; it has no file.'
    );
    const two = ask(
      cutRenderClearQuestion([
        render({ id: 'r1aaaaaa', byteLength: 1e6 }),
        render({ id: 'r2aaaaaa' }),
        render({ id: 'r3aaaaaa', status: 'error' }),
        render({ id: 'r4aaaaaa', status: 'error' }),
      ])
    );
    assert.equal(two.title, 'Delete 2 finished renders and their files?');
    assert.match(two.body!, /The 2 failed renders go too; they have no files\.$/);
  });

  it('formats sizes as the queue shows them', () => {
    assert.equal(cutRenderBytes(undefined), '');
    assert.equal(cutRenderBytes(1), '1 MB');
    assert.equal(cutRenderBytes(412_300_000), '412 MB');
    assert.equal(cutRenderBytes(1_230_000_000), '1.2 GB');
  });
});
