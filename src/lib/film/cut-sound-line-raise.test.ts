/**
 * Cut's monitor asking for raises (cut-sound-line-raise.ts fetchSoundLineRaises): a server with no
 * ffmpeg is a reason ('no-ffmpeg') the monitor's line says, a failed request is 'server', and a
 * cut with no sound-only line asks nothing. fetch is a stand-in.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { fetchSoundLineRaises } from './cut-sound-line-raise';
import { cutRaiseMissNote } from './cut-meter';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const answering = (status: number, body: unknown) => {
  let asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return () => asked;
};
const shots = [
  { url: '/a.mp4', kind: 'clip', spoken: 'Hello there.' },
  { url: '/b.mp4', kind: 'clip', spoken: 'Mmm...' },
];

describe('fetchSoundLineRaises', () => {
  it("says 'no-ffmpeg' when the server has none, and the monitor's line names it", async () => {
    answering(200, { ok: true, raises: [null, null], unraised: 'no-ffmpeg' });
    const answer = await fetchSoundLineRaises(shots);
    assert.equal(answer.failed, 'no-ffmpeg');
    assert.deepEqual(answer.raises, [null, null]);
    assert.match(cutRaiseMissNote(1, 'no-ffmpeg') ?? '', /^1 sound-only line plays .*no ffmpeg/);
  });

  it("says 'server' when the request fails", async () => {
    answering(500, { error: 'no' });
    assert.equal((await fetchSoundLineRaises(shots)).failed, 'server');
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    assert.equal((await fetchSoundLineRaises(shots)).failed, 'server');
  });

  it('reads raises with no reason when the server works them out', async () => {
    answering(200, {
      ok: true,
      raises: [
        null,
        { raised: true, gainDb: 4.3, limitDbtp: null, capped: false, targetLufs: -15 },
      ],
    });
    const answer = await fetchSoundLineRaises(shots);
    assert.equal(answer.failed, undefined);
    assert.equal(answer.raises[0], null);
    assert.equal(answer.raises[1]?.raised, true);
  });

  it('asks nothing when no shot is a sound-only line', async () => {
    const asked = answering(200, {});
    const answer = await fetchSoundLineRaises([shots[0]!]);
    assert.equal(asked(), 0);
    assert.equal(answer.failed, undefined);
  });
});
