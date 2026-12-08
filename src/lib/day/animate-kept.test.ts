/**
 * A run's kept take animated (animate-kept.ts): heard and checked for drift, animated again at most
 * twice — the same loop for the page's run and the server's.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  animateKeptWithChecks,
  CLIP_HEAR_RETRIES,
  HOLD_THE_SHOT_DIRECTION,
  type AnimateKeptSteps,
} from './animate-kept';

function steps(input: {
  hearings?: Array<{ wrong: boolean; transcript?: string; lineEndSec?: number; talksAtSec?: number } | null>;
  drifts?: Array<{ drifted: boolean; reasons: string[] } | { unchecked: 'busy' | 'off' } | null>;
  renders?: boolean[];
}) {
  const calls: Array<{ direction?: string; holdShot?: boolean }> = [];
  const logs: string[] = [];
  const checks: Array<[string, unknown]> = [];
  let clip = 0;
  const s: AnimateKeptSteps = {
    animateOnce: async (direction, holdShot) => {
      calls.push({ direction, holdShot });
      const ok = input.renders?.[calls.length - 1] ?? true;
      if (ok) clip += 1;
      return ok;
    },
    kept: () => ({ clipUrl: `/clip-${clip}.mp4`, clipPromptId: `clip-${clip}` }),
    hear: async () => (input.hearings ?? []).shift() ?? { wrong: false },
    drift: async () => (input.drifts ?? []).shift() ?? { drifted: false, reasons: [] },
    recordChecks: (id, value) => void checks.push([id, value]),
    log: (event, detail) => void logs.push(`${event}: ${detail}`),
  };
  return { s, calls, logs, checks };
}

describe('a kept take animated, heard and checked (shared by the page and server runs)', () => {
  it('right first time: animated once', async () => {
    const { s, calls } = steps({});
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.deepEqual(out, { ok: true, event: 'animated', detail: 'Kitchen: animated' });
    assert.equal(calls.length, 1);
  });

  it('hears the line as the partner’s only when it is one', async () => {
    const asked: Array<[string, boolean]> = [];
    for (const [line, partner] of [
      ['The bus leaves at noon.', true],
      ['The bus leaves at noon.', undefined],
      ['', true],
    ] as const) {
      const { s } = steps({});
      s.hear = async (_kept, said, heardAsPartner) => {
        asked.push([said, heardAsPartner]);
        return { wrong: false };
      };
      await animateKeptWithChecks({ name: 'Porch', line, partner, steps: s });
    }
    assert.deepEqual(asked, [
      ['The bus leaves at noon.', true],
      ['The bus leaves at noon.', false],
      ['', false],
    ]);
  });

  it('heard saying something else: animated again; still wrong after the retries, flagged for review', async () => {
    const wrong = { wrong: true, transcript: 'Hellow orld' };
    const { s, calls, logs } = steps({ hearings: [wrong, wrong, wrong] });
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello world.', steps: s });
    assert.equal(calls.length, CLIP_HEAR_RETRIES + 1);
    assert.equal(out.event, 'flagged');
    assert.match(out.flag ?? '', /Hellow orld/);
    assert.equal(logs.filter(entry => entry.startsWith('redo')).length, CLIP_HEAR_RETRIES);
  });

  it('a wordless clip that drifts: told to hold the shot, pinned to its still', async () => {
    const { s, calls } = steps({ drifts: [{ drifted: true, reasons: ['walked into the lens'] }] });
    const out = await animateKeptWithChecks({ name: 'Window', line: '', steps: s });
    assert.equal(out.ok, true);
    assert.deepEqual(calls[1], { direction: HOLD_THE_SHOT_DIRECTION, holdShot: true });
  });

  it('the line said twice on the last try: kept, Cut ends it after the line', async () => {
    const wrong = { wrong: true, transcript: 'Hi. Hi.' };
    const { s, checks } = steps({ hearings: [wrong, wrong, { ...wrong, lineEndSec: 1.2 }] });
    const out = await animateKeptWithChecks({ name: 'Door', line: 'Hi.', steps: s });
    assert.equal(out.event, 'animated');
    assert.deepEqual(checks.at(-1), ['clip-3', { clipLineEnd: 1.2 }]);
  });

  it('a clip that never renders: flagged, the still is used', async () => {
    const { s } = steps({ renders: [false] });
    const out = await animateKeptWithChecks({ name: 'Door', line: '', steps: s });
    assert.equal(out.ok, false);
    assert.equal(out.flag, 'its clip didn’t render');
  });

  it('its drift couldn’t be checked: unchecked on the clip, flagged with why — not "animated"', async () => {
    const { s, calls, checks } = steps({ drifts: [{ unchecked: 'busy' }] });
    const out = await animateKeptWithChecks({ name: 'Window', line: '', steps: s });
    assert.equal(calls.length, 1, 'not animated again for it');
    assert.equal(out.ok, true);
    assert.equal(out.event, 'flagged');
    assert.equal(out.flag, 'its clip’s drift not checked (the LLM was busy with other requests)');
    assert.deepEqual(out.unchecked, { unchecked: 'busy' });
    const [id, recorded] = checks.at(-1)!;
    assert.equal(id, 'clip-1');
    assert.deepEqual(
      (recorded as { unchecked: Array<{ check: string; reason: string }> }).unchecked.map(entry => [
        entry.check,
        entry.reason,
      ]),
      [['drift', 'busy']]
    );
    // The LLM off by choice: unchecked on the clip and counted, but not flagged to check.
    const off = steps({ drifts: [{ unchecked: 'off' }] });
    const offOut = await animateKeptWithChecks({ name: 'Window', line: '', steps: off.s });
    assert.equal(offOut.event, 'animated');
    assert.equal(offOut.flag, undefined);
    assert.deepEqual(offOut.unchecked, { unchecked: 'off' });
    assert.equal(
      (off.checks.at(-1)![1] as { unchecked: Array<{ reason: string }> }).unchecked[0]!.reason,
      'off'
    );
    // Checked and held: said on the clip ('' — the check ran), so a later look clears unchecked.
    const held = steps({});
    await animateKeptWithChecks({ name: 'Window', line: '', steps: held.s });
    assert.deepEqual(held.checks.at(-1), ['clip-1', { clipDrift: '' }]);
  });
});
