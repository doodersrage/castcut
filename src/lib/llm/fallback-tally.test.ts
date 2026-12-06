import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addFallbackTallies,
  countFallback,
  fallbackLine,
  llmFailureReason,
  newFallbackTally,
  normalizeFallbackTally,
} from './fallback-tally';

describe('LLM fallbacks, counted and said (no silent fallbacks)', () => {
  it('reads the reason from what the LLM call threw', () => {
    const busy = new Error('The LLM is busy handling other requests. Please retry shortly.');
    busy.name = 'LlmBusyError';
    assert.equal(llmFailureReason(busy), 'busy');
    assert.equal(
      llmFailureReason(new Error('LLM request failed (400): Failed to load model "x". Error: Failed to load model.')),
      'gpu'
    );
    assert.equal(llmFailureReason(new Error('unable to allocate CUDA0 buffer')), 'gpu');
    assert.equal(llmFailureReason(new Error('The LLM request timed out after 240s')), 'timeout');
    assert.equal(llmFailureReason(new TypeError('fetch failed')), 'unreachable');
    assert.equal(llmFailureReason(new Error('The LLM did not write a usable shot list.')), 'unreadable');
    assert.equal(llmFailureReason(new Error('Drafting shots needs the LLM — turn it on')), 'off');
    assert.equal(
      llmFailureReason(new Error('This scene has no action or lines to draft.')),
      'nothing'
    );
    // No vision model is not the LLM off (the marks check's and the slot review's words).
    assert.equal(
      llmFailureReason(new Error('The marks check needs a vision model on the LLM server.')),
      'novision'
    );
    assert.equal(
      llmFailureReason(new Error('No vision model found on the LLM server. Pull one (e.g. qwen2.5vl)')),
      'novision'
    );
    assert.equal(llmFailureReason(new Error('The marks check needs a vision-capable LLM.')), 'off');
    assert.equal(llmFailureReason(new Error('something odd')), 'other');
    assert.equal(llmFailureReason(undefined), 'other');
  });

  it('says how many of how many, and why, most common reason first', () => {
    let tally = newFallbackTally('Shot plans', 'planned by the rules', 'scene');
    assert.equal(fallbackLine(tally), null, 'nothing fell back: nothing said');
    for (let i = 0; i < 3; i += 1) tally = countFallback(tally, null);
    tally = countFallback(tally, 'gpu');
    for (let i = 0; i < 2; i += 1) tally = countFallback(tally, 'busy');
    assert.equal(
      fallbackLine(tally),
      'Shot plans: 3 of 6 scenes planned by the rules, not the LLM — the LLM was busy with other requests (2), the LLM could not load (the GPU was full) (1).'
    );
    const one = countFallback(newFallbackTally('The read-through', 'skipped', 'pass'), 'unreadable');
    assert.equal(
      fallbackLine(one),
      'The read-through: 1 pass skipped, not the LLM — its reply could not be read.'
    );
  });

  it('adds the server’s and the page’s, and reads back what was stored', () => {
    const a = countFallback(newFallbackTally('Shot plans', 'planned by the rules', 'scene'), 'busy');
    const b = countFallback(countFallback(newFallbackTally('Shot plans', 'planned by the rules', 'scene'), 'busy'), null);
    const sum = addFallbackTallies(a, b);
    assert.deepEqual({ fellBack: sum.fellBack, of: sum.of, reasons: sum.reasons }, { fellBack: 2, of: 3, reasons: { busy: 2 } });
    assert.deepEqual(normalizeFallbackTally(JSON.parse(JSON.stringify(sum))), sum);
    assert.equal(normalizeFallbackTally({ fellBack: 2 }), null);
    assert.deepEqual(normalizeFallbackTally({ step: 'X', reasons: { nope: 3, busy: -1, gpu: 2 } })?.reasons, { gpu: 2 });
  });

  it('says no vision model apart from the LLM off; a take tally says no "not the LLM"', () => {
    let tally = newFallbackTally('Take checks', 'kept unchecked, to check', 'take');
    tally = countFallback(tally, null);
    tally = countFallback(tally, 'novision');
    assert.equal(
      fallbackLine(tally, { notTheLlm: false }),
      'Take checks: 1 of 2 takes kept unchecked, to check — no vision model is set up.'
    );
    // Stored before novision: still read; stored with it: kept.
    assert.deepEqual(normalizeFallbackTally({ step: 'S', of: 2, fellBack: 1, reasons: { off: 1 } })?.reasons, {
      off: 1,
    });
    assert.deepEqual(normalizeFallbackTally(JSON.parse(JSON.stringify(tally)))?.reasons, { novision: 1 });
  });
});
