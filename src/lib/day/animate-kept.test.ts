/**
 * A run's kept take animated (animate-kept.ts): heard and checked for drift, animated again at most
 * twice — the same loop for the page's run and the server's.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  animateKeptWithChecks,
  CLIP_FAILED_REASON_MAX,
  CLIP_HEAR_RETRIES,
  CLIP_TALKED_FLAG,
  clipFailedReason,
  clipFailedText,
  HOLD_THE_SHOT_DIRECTION,
  type AnimateKeptSteps,
  withVoiceNote,
} from './animate-kept';

function steps(input: {
  hearings?: Array<{ wrong: boolean; unheard?: string; transcript?: string; lineEndSec?: number; talksAtSec?: number } | null>;
  drifts?: Array<{ drifted: boolean; reasons: string[] } | { unchecked: 'busy' | 'off' } | null>;
  renders?: Array<boolean | { ok: false; reason: string }>;
}) {
  const calls: Array<{ direction?: string; holdShot?: boolean }> = [];
  const logs: string[] = [];
  const checks: Array<[string, unknown]> = [];
  let clip = 0;
  const s: AnimateKeptSteps = {
    animateOnce: async (direction, holdShot) => {
      calls.push({ direction, holdShot });
      const ok = input.renders?.[calls.length - 1] ?? true;
      if (ok === true) clip += 1;
      return ok;
    },
    kept: () => (clip ? { clipUrl: `/clip-${clip}.mp4`, clipPromptId: `clip-${clip}` } : null),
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

  it('no line, heard talking, and the next try can’t start: set aside, never kept with its babble', async () => {
    const { s, calls, checks } = steps({
      hearings: [{ wrong: true, transcript: 'Words nobody wrote.', talksAtSec: 0.7 }],
      renders: [true, { ok: false, reason: 'its still is held for the adult check' }],
    });
    const out = await animateKeptWithChecks({ name: 'Desk', line: '', steps: s });
    assert.equal(calls.length, 2);
    assert.equal(out.ok, true);
    assert.equal(out.event, 'flagged');
    assert.equal(out.flag, CLIP_TALKED_FLAG);
    assert.match(out.detail, /its still is held for the adult check/);
    assert.deepEqual(out.rejected, {
      clipUrl: '/clip-1.mp4',
      clipPromptId: 'clip-1',
      reason: 'talked',
      talksAtSec: 0.7,
    });
    assert.deepEqual(checks, [['clip-1', { clipTalks: true, clipTalksAt: 0.7 }]]);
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

  it('a clip that never renders: flagged, the still is used — with a reason, never silent', async () => {
    const { s } = steps({ renders: [false] });
    const out = await animateKeptWithChecks({ name: 'Door', line: '', steps: s });
    assert.equal(out.ok, false);
    assert.equal(out.event, 'flagged');
    assert.equal(out.clipFailed, 'it didn’t render');
    assert.equal(out.flag, 'clip failed: it didn’t render; showing the still');
    assert.equal(out.detail, 'Door: clip failed: it didn’t render; showing the still');
  });

  it('a clip that failed says why (the step’s reason), in the flag and What it did', async () => {
    const why = clipFailedReason('not-queued', 'Attempted to call x() from the server');
    const { s } = steps({ renders: [{ ok: false, reason: why }] });
    const out = await animateKeptWithChecks({ name: 'Door', line: 'Hi.', steps: s });
    assert.equal(out.clipFailed, 'it didn’t queue — Attempted to call x() from the server');
    assert.equal(
      out.detail,
      'Door: clip failed: it didn’t queue — Attempted to call x() from the server; showing the still'
    );
  });

  it('a retry that fails after a clip landed: its earlier clip stays, said so', async () => {
    const { s } = steps({
      drifts: [{ drifted: true, reasons: ['a door appears'] }],
      renders: [true, { ok: false, reason: clipFailedReason('out-of-memory') }],
    });
    const out = await animateKeptWithChecks({ name: 'Door', line: '', steps: s });
    assert.equal(out.ok, false);
    assert.equal(out.flag, 'clip failed: ComfyUI ran out of memory; its earlier clip stays');
  });

  it('each cause has one short reason; what ComfyUI said is cut to fit', () => {
    assert.equal(clipFailedReason('stopped'), 'the run stopped before it landed');
    assert.equal(clipFailedReason('comfy-error', '  bad \n node  '), 'ComfyUI failed it — bad node');
    const long = clipFailedReason('comfy-error', 'x'.repeat(500));
    assert.equal(long.length, CLIP_FAILED_REASON_MAX);
    assert.ok(long.endsWith('…'));
    assert.equal(clipFailedText('it took too long'), 'clip failed: it took too long; showing the still');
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

  describe('a shot with no line heard talking (the user’s decision, 2026-12-08)', () => {
    const talking = (talksAtSec?: number) => ({
      wrong: true,
      transcript: 'Some words here',
      ...(talksAtSec !== undefined ? { talksAtSec } : {}),
    });

    it('talks on every try: the clip set aside, flagged "talked on every try", What it did says the still is shown', async () => {
      const { s, calls, logs, checks } = steps({
        hearings: [talking(), talking(), talking(1.5)],
      });
      const out = await animateKeptWithChecks({ name: 'Window', line: '', steps: s });
      assert.equal(calls.length, CLIP_HEAR_RETRIES + 1);
      assert.deepEqual(out, {
        ok: true,
        flag: CLIP_TALKED_FLAG,
        event: 'flagged',
        detail: 'Window: talked on every try — showing the still; the clip is kept to check',
        rejected: { clipUrl: '/clip-3.mp4', clipPromptId: 'clip-3', reason: 'talked', talksAtSec: 1.5 },
      });
      assert.equal(logs.filter(entry => entry.startsWith('redo')).length, CLIP_HEAR_RETRIES);
      // Its Gallery entry still says it talks (a page run's clip), as before.
      assert.deepEqual(checks.at(-1), ['clip-3', { clipTalks: true, clipTalksAt: 1.5 }]);
    });

    it('not heard where it talks: set aside all the same, no talksAtSec', async () => {
      const { s } = steps({ hearings: [talking(), talking(), talking()] });
      const out = await animateKeptWithChecks({ name: 'Window', line: '', steps: s });
      assert.deepEqual(out.rejected, { clipUrl: '/clip-3.mp4', clipPromptId: 'clip-3', reason: 'talked' });
    });

    it('a try that becomes quiet: kept as before, nothing set aside', async () => {
      const { s, calls } = steps({ hearings: [talking(), { wrong: false }] });
      const out = await animateKeptWithChecks({ name: 'Window', line: '', steps: s });
      assert.equal(calls.length, 2);
      assert.deepEqual(out, { ok: true, event: 'animated', detail: 'Window: animated' });
    });

    it('a shot with its own line that never says it: flagged as before, never set aside', async () => {
      const wrong = { wrong: true, transcript: 'Other words' };
      const { s } = steps({ hearings: [wrong, wrong, wrong] });
      const out = await animateKeptWithChecks({ name: 'Door', line: 'Hello there.', steps: s });
      assert.equal(out.rejected, undefined);
      assert.equal(out.flag, 'its clip says “Other words”');
      assert.equal(out.detail, 'Door: its clip still doesn’t say its line — kept for review');
    });
  });
});

describe('a clip that couldn’t be heard (#240, owner 2026-12-11)', () => {
  it('is flagged "not heard" with why, to check — never passed, never redone', async () => {
    const { s, calls } = steps({ hearings: [{ wrong: false, unheard: 'ComfyUI has no Whisper (transcribe) node' }] });
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.deepEqual(out, {
      ok: true,
      flag: 'not heard — ComfyUI has no Whisper (transcribe) node',
      event: 'flagged',
      detail: 'Kitchen: its clip couldn’t be heard (ComfyUI has no Whisper (transcribe) node) — kept to check',
    });
    assert.equal(calls.length, 1);
  });
  it('a clip with no line that couldn’t be heard is flagged too', async () => {
    const { s } = steps({ hearings: [{ wrong: false, unheard: 'its clip couldn’t be fetched' }] });
    const out = await animateKeptWithChecks({ name: 'Porch', line: '', steps: s });
    assert.equal(out.event, 'flagged');
    assert.equal((out as { flag?: string }).flag, 'not heard — its clip couldn’t be fetched');
  });
});

describe('a clip not heard still gets its drift check, and says so on the clip (#240 review)', () => {
  const why = 'ComfyUI has no Whisper (transcribe) node';
  it('drift is checked and recorded; the hearing is on the clip as its speech check', async () => {
    const { s, calls, checks } = steps({
      hearings: [{ wrong: false, unheard: why }],
      drifts: [{ drifted: false, reasons: [] }],
    });
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.equal(out.flag, `not heard — ${why}`);
    assert.equal(calls.length, 1, 'never animated again: nothing was heard wrong');
    assert.deepEqual(checks, [
      ['clip-1', { clipSpeechMiss: `couldn’t be heard — ${why}`, clipDrift: '' }],
    ]);
  });
  it('a drifted clip that wasn’t heard says both', async () => {
    const { s, checks } = steps({
      hearings: [{ wrong: false, unheard: why }],
      drifts: [{ drifted: true, reasons: ['a second man appears'] }],
    });
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.equal(out.event, 'flagged');
    assert.equal(
      out.detail,
      `Kitchen: its clip couldn’t be heard (${why}); its clip drifts — a second man appears — kept to check`
    );
    assert.deepEqual(checks, [
      ['clip-1', { clipSpeechMiss: `couldn’t be heard — ${why}`, clipDrift: 'a second man appears' }],
    ]);
  });
  it('drift that couldn’t be checked either: recorded unchecked, never "held its shot"', async () => {
    const { s, checks } = steps({
      hearings: [{ wrong: false, unheard: why }],
      drifts: [{ unchecked: 'busy' }],
    });
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.deepEqual(out.unchecked, { unchecked: 'busy' });
    assert.equal(checks.length, 1);
    const [id, recorded] = checks[0] as [string, { clipSpeechMiss?: string; unchecked?: Array<{ check: string; reason: string }> }];
    assert.equal(id, 'clip-1');
    assert.equal(recorded.clipSpeechMiss, `couldn’t be heard — ${why}`);
    assert.deepEqual(
      recorded.unchecked?.map(entry => [entry.check, entry.reason]),
      [['drift', 'busy']]
    );
    assert.match(out.detail, /its clip’s drift not checked/);
  });
});

describe('the page and server runs read a hearing the same way (#240 review, parity)', () => {
  // As hearClip answers (the server's run) — the route sends these same objects as JSON (the page's).
  const answers = [
    { heard: true, wrong: false, transcript: 'Hello.' },
    { heard: true, wrong: true, transcript: 'Hello. Hello.', lineEndSec: 1.25 },
    { heard: true, wrong: true, transcript: 'mm hm', talksAtSec: 0.5 },
    { heard: false, wrong: false, why: 'ComfyUI has no Whisper (transcribe) node' },
    { heard: false, wrong: false, why: 'its clip couldn’t be fetched' },
    { heard: false, wrong: false },
  ];
  it('the route’s JSON reads as the server’s answer does', async () => {
    const { clipHearingVerdict } = await import('./animate-kept');
    for (const answer of answers) {
      assert.deepEqual(
        clipHearingVerdict(JSON.parse(JSON.stringify(answer))),
        clipHearingVerdict(answer)
      );
    }
  });
  it('not heard is "unheard — why" on both, never a pass (null)', async () => {
    const { clipHearingVerdict } = await import('./animate-kept');
    assert.deepEqual(clipHearingVerdict(answers[3]), {
      wrong: false,
      unheard: 'ComfyUI has no Whisper (transcribe) node',
    });
    assert.deepEqual(clipHearingVerdict({ heard: false, wrong: false }), {
      wrong: false,
      unheard: 'the hearing failed',
    });
    // No answer at all (the route failed, hearClip threw).
    assert.deepEqual(clipHearingVerdict(null), { wrong: false, unheard: 'the hearing failed' });
  });
  it('a clip not heard is flagged the same on either run', async () => {
    const { clipHearingVerdict } = await import('./animate-kept');
    const outs = [];
    for (const answer of [answers[3], JSON.parse(JSON.stringify(answers[3]))]) {
      const { s } = steps({});
      s.hear = async () => clipHearingVerdict(answer);
      outs.push(await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s }));
    }
    assert.equal(outs[0].flag, 'not heard — ComfyUI has no Whisper (transcribe) node');
    assert.deepEqual(outs[0], outs[1]);
  });
});

describe('a try’s line not read in the kept voice, in What it did (#281)', () => {
  const note = 'Oriel’s kept voice wasn’t used for this line — the voice engine failed';

  it('said once while each try says the same; a landed clip is still landed', async () => {
    const { s, logs } = steps({ hearings: [{ wrong: true, transcript: 'Hi' }, { wrong: false }] });
    const plain = s.animateOnce;
    s.animateOnce = async (direction, holdShot) => {
      const result = await plain(direction, holdShot);
      return result === true ? withVoiceNote(true, note) : result;
    };
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.equal(out.ok, true);
    assert.equal(out.detail, 'Kitchen: animated');
    assert.deepEqual(
      logs.filter(entry => entry.includes('kept voice')),
      [`animated: Kitchen: ${note}`]
    );
  });

  it('a try that failed after its read was missed: both said', async () => {
    const { s, logs } = steps({});
    s.animateOnce = async () => withVoiceNote({ ok: false, reason: 'ComfyUI failed it' }, note);
    const out = await animateKeptWithChecks({ name: 'Kitchen', line: 'Hello.', steps: s });
    assert.equal(out.clipFailed, 'ComfyUI failed it');
    assert.deepEqual(logs, [`animated: Kitchen: ${note}`]);
  });

  it('no note: the answer is as it was', () => {
    assert.equal(withVoiceNote(true, undefined), true);
    assert.deepEqual(withVoiceNote({ ok: false, reason: 'x' }, ' '), { ok: false, reason: 'x' });
  });
});
