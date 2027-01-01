import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

// narration-server.ts reaches modules marked server-only, which throw outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

let engineUp = true;
let reads = 0;
/** What each read throws, in order; past the end (or null): the line is read. */
let failures: Array<string | null> | null = null;
/** The rooms made and reads tried, in the order they happened. */
let steps: string[] = [];
/** ComfyUI has a job: free-server sends no free and answers false. */
let comfyBusy = false;
mock.module('../comfyui/free-server', {
  namedExports: {
    freeComfyUiMemoryServer: async (comfyUrl?: string) => {
      if (comfyBusy) {
        steps.push('busy');
        return false;
      }
      steps.push(`free ${comfyUrl ?? ''}`.trim());
      return true;
    },
  },
});
mock.module('../audio/voice-engine-server', {
  namedExports: {
    voiceEngineReady: async () => engineUp,
    forgetVoiceEngineHealth: () => {},
    readLineWithVoiceEngine: async () => {
      reads += 1;
      steps.push('read');
      if (failures) {
        const said = failures[reads - 1];
        if (said) throw new Error(said);
        return { url: '/api/comfyui/view?filename=line.wav&type=input', seconds: 2, lineSeconds: 2 };
      }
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

describe('a voice engine with no graphics memory left gets room before the second try', () => {
  const OOM =
    "The voice engine couldn't read that line: OutOfMemoryError: CUDA out of memory. Tried to allocate 24.00 MiB.";
  const read = async (throws: Array<string | null>) => {
    const { renderNarration } = await import('./narration-server');
    engineUp = true;
    reads = 0;
    steps = [];
    failures = throws;
    const warn = mock.method(console, 'warn', () => {});
    try {
      return await renderNarration({
        line: 'Hello there.',
        voiceSample: 'voice/a.wav',
        engineOnly: true,
        comfyUrl: 'http://127.0.0.1:8188',
      }).catch((error: Error) => error.message);
    } finally {
      warn.mock.restore();
      failures = null;
    }
  };

  it('out of memory: ComfyUI is freed once, at the run’s address, then the line is read', async () => {
    const done = await read([OOM, null]);
    assert.deepEqual(steps, ['read', 'free http://127.0.0.1:8188', 'read']);
    assert.equal(typeof done === 'object' && done.url.includes('line.wav'), true);
  });

  it('still out of memory: freed once only, and the reason is said', async () => {
    const done = await read([OOM, OOM]);
    assert.deepEqual(steps, ['read', 'free http://127.0.0.1:8188', 'read']);
    assert.equal(done, OOM);
  });

  it('ComfyUI has a job: nothing is freed, and the line is still tried once more', async () => {
    comfyBusy = true;
    try {
      await read([OOM, null]);
    } finally {
      comfyBusy = false;
    }
    assert.deepEqual(steps, ['read', 'busy', 'read']);
  });

  it('any other failure frees nothing', async () => {
    await read(['fetch failed', null]);
    assert.deepEqual(steps, ['read', 'read']);
  });

  it('a read that works the first time frees nothing', async () => {
    await read([null]);
    assert.deepEqual(steps, ['read']);
  });
});
