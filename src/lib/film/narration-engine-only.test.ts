import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

// narration-server.ts reaches modules marked server-only, which throw outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

let engineUp = true;
let reads = 0;
mock.module('../audio/voice-engine-server', {
  namedExports: {
    voiceEngineReady: async () => engineUp,
    forgetVoiceEngineHealth: () => {},
    readLineWithVoiceEngine: async () => {
      reads += 1;
      throw new Error("The voice engine couldn't read that line: OutOfMemoryError: CUDA out of memory.");
    },
  },
});

describe('an engine-only read says why it gave nothing (#366)', () => {
  it('the engine ran and failed: says what it said, not "not running"', async () => {
    const { renderNarration } = await import('./narration-server');
    engineUp = true;
    reads = 0;
    const warn = mock.method(console, 'warn', () => {});
    try {
      await assert.rejects(
        renderNarration({ line: 'Hello there.', voiceSample: 'voice/a.wav', engineOnly: true }),
        { message: "The voice engine couldn't read that line: OutOfMemoryError: CUDA out of memory." }
      );
    } finally {
      warn.mock.restore();
    }
    assert.equal(reads, 2, 'tried twice, as before');
  });

  it('the engine was not up: "not running", as before', async () => {
    const { renderNarration } = await import('./narration-server');
    engineUp = false;
    reads = 0;
    await assert.rejects(
      renderNarration({ line: 'Hello there.', voiceSample: 'voice/a.wav', engineOnly: true }),
      { message: 'The voice engine is not running.' }
    );
    assert.equal(reads, 0);
  });

  it('a failure with nothing said still names the engine', async () => {
    const { voiceEngineFailure } = await import('./narration-server');
    assert.equal(voiceEngineFailure(true, undefined), 'The voice engine failed to read the line.');
    assert.equal(voiceEngineFailure(false, new Error('x')), 'The voice engine is not running.');
  });

  it('a bare low-level error gets named; the app’s own wording is never wrapped twice', async () => {
    const { voiceEngineFailure } = await import('./narration-server');
    assert.equal(
      voiceEngineFailure(true, new TypeError('fetch failed')),
      'The voice engine failed: fetch failed.'
    );
    assert.equal(
      voiceEngineFailure(true, new Error('That voice sample is gone from ComfyUI — keep a voice again.')),
      'That voice sample is gone from ComfyUI — keep a voice again.'
    );
  });
});
