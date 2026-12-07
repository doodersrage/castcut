/**
 * Every path that makes or brings in a picture marks an adult one pending for the adult check
 * (adult-check-needed.ts), whatever a mood setting says (2026-12-06). The Short / Story pages and
 * the server run have their own tests (adult-check-needed.test.ts, run-loop-server.test.ts).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { mergeHistoryImportItems, registeredJobAdultCheck } from './comfyui-gallery-client';
import { withArrivalAdultCheck } from './server-sync';
import {
  importedEntryAdultCheck,
  isGalleryEntryAwaitingRecheck,
  isGalleryEntryHidden,
} from './adult-check';
import { adultCheckNeeded } from '../adult/adult-check-needed';
import type { ComfyHistoryImportItem } from '../comfyui/status';
import { serverBatchGalleryEntry } from '../batch/server-scheduled-batch';

const ADULT = 'a woman lying naked on the bed, sultry light';
const PLAIN = 'a lighthouse on a cliff at dusk';

const held = (check: ComfyGalleryEntry['adultCheck']) => {
  assert.equal(check?.state, 'pending');
  assert.equal(check?.sweep, true, 'the Gallery re-check owns it');
  assert.ok(isGalleryEntryAwaitingRecheck({ adultCheck: check }));
  assert.ok(isGalleryEntryHidden({ adultCheck: check }));
};

describe('every render path marks an adult picture pending', () => {
  it('Generate page (a plain queue): adult words → pending; plain → no mark', () => {
    held(registeredJobAdultCheck({ prompt: ADULT, tool: 'generate' }));
    assert.equal(registeredJobAdultCheck({ prompt: PLAIN, tool: 'generate' }), undefined);
  });

  it('the Adult generator page', () => {
    held(registeredJobAdultCheck({ prompt: PLAIN, tool: 'nsfw-generator' }));
  });

  it('scheduled batch (this browser): the Adult generator target marks it, even with plain words', () => {
    held(registeredJobAdultCheck({ prompt: PLAIN, tool: 'scheduled-batch', adultTarget: true }));
    held(registeredJobAdultCheck({ prompt: ADULT, tool: 'scheduled-batch' }));
    assert.equal(registeredJobAdultCheck({ prompt: PLAIN, tool: 'scheduled-batch' }), undefined);
  });

  it('Gallery requeue / variation of an adult still: the parent marks it (a passed one too)', () => {
    const parent = { adultCheck: { state: 'passed' as const, at: 1 } };
    held(registeredJobAdultCheck({ prompt: PLAIN, tool: 'day', derivedKind: 'variation' }, parent));
    held(registeredJobAdultCheck({ prompt: PLAIN, tool: 'day' }, parent));
    // A plain requeue of a plain still: nothing.
    assert.equal(registeredJobAdultCheck({ prompt: PLAIN, tool: 'day' }, {}), undefined);
  });

  it('the graph sent is read too (a re-render whose prompt field is empty)', () => {
    const workflowJson = JSON.stringify({ '6': { inputs: { text: ADULT } } });
    held(registeredJobAdultCheck({ prompt: '', tool: 'generate', workflowJson }));
  });

  it('a job made from a picture (clip, upscale, edit) is left to its parent mark (inheritedAdultCheck)', () => {
    const parent = { adultCheck: { state: 'passed' as const, at: 1 } };
    for (const derivedKind of ['i2v', 'upscale', 'refine', 'extend'] as const) {
      assert.equal(
        registeredJobAdultCheck({ prompt: ADULT, tool: 'day', derivedKind }, parent),
        undefined,
        derivedKind
      );
    }
  });

  it('claim a ComfyUI host job: no prompt (a placeholder) → pending; adult words → pending', () => {
    held(registeredJobAdultCheck({ prompt: 'Host job 1a2b3c4d', tool: 'comfyui-import' }));
    held(registeredJobAdultCheck({ prompt: ADULT, tool: 'comfyui-import' }));
    assert.equal(registeredJobAdultCheck({ prompt: PLAIN, tool: 'comfyui-import' }), undefined);
  });

  it('autopilot / server run: a Scene with Everyday played and adult words is checked', () => {
    // The autopilot drafts, then the page starts a Scene run (page or server): the same decision.
    assert.equal(adultCheckNeeded({ mood: 'everyday', prompt: ADULT }), true);
    assert.equal(adultCheckNeeded({ mood: 'suggestive', prompt: PLAIN }), true);
  });
});

describe('every path that brings a picture in', () => {
  const item = (promptId: string, prompt: string, workflowJson?: string): ComfyHistoryImportItem => ({
    promptId,
    prompt,
    comfyUrl: 'http://127.0.0.1:8188',
    images: [{ filename: `${promptId}.png`, type: 'output', subfolder: '' }],
    ...(workflowJson ? { workflowJson } : {}),
  });

  it('ComfyUI history import (and a claim with pictures): adult or unknown → pending; plain → read by the picture check', () => {
    const { entries } = mergeHistoryImportItems(
      [],
      [
        item('a', ADULT),
        item('b', ''),
        item('c', PLAIN),
        item('d', '', JSON.stringify({ '6': { inputs: { text: ADULT } } })),
      ],
      (() => {
        let id = 0;
        return () => `id-${(id += 1)}`;
      })(),
      () => 5
    );
    const byPrompt = new Map(entries.map(entry => [entry.promptId, entry]));
    held(byPrompt.get('a')!.adultCheck);
    held(byPrompt.get('b')!.adultCheck);
    // Plain words: held only while its picture is read (picture-check.ts, 2026-12-07).
    assert.equal(byPrompt.get('c')!.adultCheck?.classify, true);
    assert.equal(byPrompt.get('c')!.adultCheck?.sweep, undefined);
    held(byPrompt.get('d')!.adultCheck);
  });

  it('a server-run take claimed before its verdict arrives held (its words are adult)', () => {
    const { entries } = mergeHistoryImportItems([], [item('run-1', `${ADULT}\nMOOD: suggestive heat`)]);
    held(entries[0]!.adultCheck);
  });

  it('upload: no prompt of its own (a file name) → pending; its PNG prompt decides otherwise', () => {
    held(importedEntryAdultCheck({ prompt: '' }));
    held(importedEntryAdultCheck({ prompt: ADULT }));
    assert.equal(importedEntryAdultCheck({ prompt: PLAIN }), undefined);
  });

  it("Cast transfer: a carried 'passed' mark can't be shown to be ours → re-checked; withheld stays", () => {
    held(importedEntryAdultCheck({ prompt: PLAIN, adultCheck: { state: 'passed', at: 1 } }));
    held(importedEntryAdultCheck({ prompt: ADULT, adultCheck: { state: 'unchecked', at: 1 } }));
    assert.equal(
      importedEntryAdultCheck({ prompt: ADULT, adultCheck: { state: 'withheld', reason: 'x', at: 1 } })
        ?.state,
      'withheld'
    );
    assert.equal(importedEntryAdultCheck({ prompt: PLAIN }), undefined);
  });

  it('server pull (a server scheduled batch, another browser): unmarked adult arrives held; a server mark is kept', () => {
    const base: Omit<ComfyGalleryEntry, 'prompt'> = {
      id: 'x',
      promptId: 'p-x',
      comfyUrl: '',
      status: 'completed',
      queuedAt: 1,
      images: [],
    };
    held(withArrivalAdultCheck({ ...base, prompt: ADULT, tool: 'scheduled-batch' }).adultCheck);
    assert.equal(withArrivalAdultCheck({ ...base, prompt: PLAIN }).adultCheck, undefined);
    // The server batch's Adult generator target rides on the row: held even with plain words.
    held(withArrivalAdultCheck({ ...base, prompt: PLAIN, adultTarget: true }).adultCheck);
    const passed = { ...base, prompt: ADULT, adultCheck: { state: 'passed' as const, at: 1 } };
    assert.equal(withArrivalAdultCheck(passed), passed);
  });
});

describe('server scheduled batch with the Adult generator target', () => {
  const row = (target: 'nsfw-generator' | 'random-scene', prompt: string) =>
    serverBatchGalleryEntry({ id: 'b1', promptId: 'pb1', prompt, target, queuedAt: 1 });

  it('the row carries the target; the browser holds it on arrival whatever its words say', () => {
    const adult = row('nsfw-generator', PLAIN);
    assert.equal(adult.adultTarget, true);
    held(withArrivalAdultCheck(adult).adultCheck);
    const plain = row('random-scene', PLAIN);
    assert.equal('adultTarget' in plain, false);
    assert.equal(withArrivalAdultCheck(plain).adultCheck, undefined);
    held(withArrivalAdultCheck(row('random-scene', ADULT)).adultCheck);
  });
});
