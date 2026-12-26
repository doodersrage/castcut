import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const people = Array(400).fill('people').join(' ');

/** A stand-in ComfyUI whose transcribe node answers `said`; each base URL is its own (no cache). */
function standIn(said: string, unheard?: string): { base: string; restore: () => void } {
  const base = `http://comfy-${Math.random().toString(36).slice(2)}`;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const at = String(url);
    if (!at.startsWith(base)) return original(url);
    if (at.includes('/object_info/CastcutTranscribe')) {
      return new Response(JSON.stringify({ CastcutTranscribe: { input: { required: {} } } }));
    }
    if (at.includes('/upload/image')) {
      return new Response(JSON.stringify({ name: 'castcut-extend-hear.mp4', subfolder: '' }));
    }
    if (at.endsWith('/prompt')) return new Response(JSON.stringify({ prompt_id: 'hear-1' }));
    if (at.includes('/history/hear-1')) {
      return new Response(
        JSON.stringify({
          'hear-1': {
            outputs: {
              hear3: { castcut_text: [said], ...(unheard ? { castcut_unheard: [unheard] } : {}) },
            },
            status: { completed: true },
          },
        })
      );
    }
    return new Response('{}');
  }) as typeof fetch;
  return { base, restore: () => (globalThis.fetch = original) };
}

describe('a Whisper stuck on one word is not what a clip said (#376)', () => {
  // A graph's input clip is read for its picture check before the send (graph-job-sources-server):
  // its own data folder, and a check that answers without a model.
  const dataDir = mkdtempSync(path.join(tmpdir(), 'castcut-transcript-stuck-'));
  const savedDataDir = process.env.PROMPT_DATA_DIR;
  before(async () => {
    process.env.PROMPT_DATA_DIR = dataDir;
    const { setUntracedCheckDepsForTests } = await import('../adult/untraced-file-check-server');
    setUntracedCheckDepsForTests({
      classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
      ask: async () => ({ reply: 'FAIL', ok: false }) as never,
      askClip: async () => null,
      passes: () => false,
      log: () => undefined,
    });
  });
  after(async () => {
    const { setUntracedCheckDepsForTests, untracedChecksIdle } =
      await import('../adult/untraced-file-check-server');
    await untracedChecksIdle();
    setUntracedCheckDepsForTests(null);
    const { closeStudioDb } = await import('../sqlite/studio-db');
    closeStudioDb();
    if (savedDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = savedDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('reads "people people people …" as stuck', async () => {
    const { transcriptLooksStuck } = await import('./comfy-utility-graph-server');
    assert.equal(transcriptLooksStuck(people), true);
    assert.equal(transcriptLooksStuck(`${Array(30).fill('people').join(' ')} the end`), true);
  });

  it('keeps real lines, sounds and short repeats', async () => {
    const { transcriptLooksStuck } = await import('./comfy-utility-graph-server');
    for (const said of [
      'I love you. I love you.',
      'Hahaha',
      'Heh, heh, heh.',
      'Mm-hmm.',
      '',
      'I honestly, uh...',
      'You always say that, and every single time you say it I believe you again for a while.',
    ]) {
      assert.equal(transcriptLooksStuck(said), false, said);
    }
  });

  it('a chant: one word 12 times reads as stuck (couldn’t hear, never a pass); 11 times does not', async () => {
    const { transcriptLooksStuck } = await import('./comfy-utility-graph-server');
    assert.equal(transcriptLooksStuck(Array(12).fill('no').join(' ')), true);
    assert.equal(transcriptLooksStuck(Array(11).fill('no').join(' ')), false);
  });

  it('transcribeInComfy: a stuck answer is null; a line is its text; silence is ""', async () => {
    const { transcribeInComfy } = await import('./comfy-utility-graph-server');
    const warn = mock.method(console, 'warn', () => {});
    try {
      for (const [said, expected] of [
        [people, null],
        ['You always say that.', 'You always say that.'],
        ['', ''],
      ] as const) {
        const comfy = standIn(said);
        try {
          assert.equal(await transcribeInComfy(comfy.base, 'clip.mp4'), expected, said.slice(0, 20));
        } finally {
          comfy.restore();
        }
      }
    } finally {
      warn.mock.restore();
    }
  });

  it('a Make longer part heard as "people …" is unheard, never heard', async () => {
    const { hearPart } = await import('../clip/extend-server');
    const dir = mkdtempSync(path.join(tmpdir(), 'castcut-hear-stuck-'));
    const file = path.join(dir, 'part.mp4');
    writeFileSync(file, Buffer.from('not really a video'));
    const comfy = standIn(people);
    const warn = mock.method(console, 'warn', () => {});
    try {
      assert.deepEqual(await hearPart(comfy.base, file, { noPicture: 'made up' }), {
        unheard: 'Whisper gave nothing usable back',
      });
    } finally {
      warn.mock.restore();
      comfy.restore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a node that flags its answer as garbled (castcut_unheard) is couldn’t hear, never its words or silence', async () => {
    const { transcribeInComfy } = await import('./comfy-utility-graph-server');
    const warn = mock.method(console, 'warn', () => {});
    try {
      // A phrase loop the app's one-word check doesn't catch, and a garbled answer that is empty.
      for (const said of [Array(20).fill('thank you so much').join(' '), '']) {
        const comfy = standIn(said, 'repeated');
        try {
          assert.equal(await transcribeInComfy(comfy.base, 'clip.mp4'), null, said.slice(0, 20));
        } finally {
          comfy.restore();
        }
      }
      assert.ok(warn.mock.calls.some(call => String(call.arguments[0]).includes('garbled (repeated)')));
    } finally {
      warn.mock.restore();
    }
  });
});
