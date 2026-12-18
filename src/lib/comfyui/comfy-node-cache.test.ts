/**
 * A node lookup ComfyUI didn't answer is never cached as "no node" (#294): one slow /object_info
 * read made every later heard check say "ComfyUI has no Whisper (transcribe) node" until the app
 * restarted. Only answers are cached — a hit, or a confirmed absence — and both expire. No real
 * ComfyUI: fetch is stubbed.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it, mock } from 'node:test';

// hear-server.ts and extend-server.ts are marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

type Graph = typeof import('./comfy-utility-graph-server');
let resolveComfyNode: Graph['resolveComfyNode'];
let checkComfyNode: Graph['checkComfyNode'];
let hearClip: typeof import('../clip/hear-server')['hearClip'];
let partHeardWrong: typeof import('../clip/extend-server')['partHeardWrong'];
let countDuoStillInComfy: typeof import('../checks/duo-still-check-server')['countDuoStillInComfy'];
before(async () => {
  ({ resolveComfyNode, checkComfyNode } = await import('./comfy-utility-graph-server'));
  ({ hearClip } = await import('../clip/hear-server'));
  ({ partHeardWrong } = await import('../clip/extend-server'));
  ({ countDuoStillInComfy } = await import('../checks/duo-still-check-server'));
});

const realFetch = globalThis.fetch;
let calls = 0;
/** fetch answers `/object_info/<node>` by `answer`; every call is counted. */
function stubObjectInfo(answer: (node: string) => Response | Error): void {
  calls = 0;
  globalThis.fetch = (async (url: string | URL) => {
    calls += 1;
    const node = String(url).split('/object_info/')[1] ?? '';
    const result = answer(node);
    if (result instanceof Error) throw result;
    return result;
  }) as typeof fetch;
}
const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');
const has = (node: string) => new Response(JSON.stringify({ [node]: { input: { required: {} } } }));
const FIVE_MINUTES = 5 * 60 * 1000;

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

describe('a node lookup ComfyUI did not answer (#294)', () => {
  it('a timeout is not cached: the next lookup asks ComfyUI again', async () => {
    const base = 'http://comfy-timeout.test';
    let slow = true;
    stubObjectInfo(node => (slow ? timeout() : has(node)));
    assert.equal(await resolveComfyNode(base, ['NodeA']), null);
    slow = false;
    assert.equal((await resolveComfyNode(base, ['NodeA']))?.node, 'NodeA');
    assert.equal(calls, 2);
  });

  it('an error or a non-OK answer is not cached either', async () => {
    const base = 'http://comfy-error.test';
    let mode: 'down' | '502' | 'up' = 'down';
    stubObjectInfo(node =>
      mode === 'down'
        ? new TypeError('fetch failed')
        : mode === '502'
          ? new Response('bad gateway', { status: 502 })
          : has(node)
    );
    assert.equal(await resolveComfyNode(base, ['NodeB']), null);
    mode = '502';
    assert.equal(await resolveComfyNode(base, ['NodeB']), null);
    mode = 'up';
    assert.equal((await resolveComfyNode(base, ['NodeB']))?.node, 'NodeB');
    assert.equal(calls, 3);
  });

  it('says why it could not check: slow, unreachable or a bad answer', async () => {
    stubObjectInfo(() => timeout());
    assert.deepEqual(await checkComfyNode('http://comfy-why1.test', ['N']), {
      state: 'unknown',
      why: 'ComfyUI was slow to answer',
    });
    stubObjectInfo(() => new TypeError('fetch failed'));
    assert.deepEqual(await checkComfyNode('http://comfy-why2.test', ['N']), {
      state: 'unknown',
      why: 'ComfyUI couldn’t be reached',
    });
    stubObjectInfo(() => new Response('oops', { status: 500 }));
    assert.deepEqual(await checkComfyNode('http://comfy-why3.test', ['N']), {
      state: 'unknown',
      why: 'ComfyUI answered 500',
    });
  });

  it('one candidate unanswered and none found is unknown, not missing', async () => {
    stubObjectInfo(node => (node === 'First' ? new Response('{}') : timeout()));
    const check = await checkComfyNode('http://comfy-mixed.test', ['First', 'Second']);
    assert.equal(check.state, 'unknown');
  });
});

describe('a node lookup ComfyUI answered', () => {
  it('a confirmed absence is cached, and expires like a hit', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const base = 'http://comfy-absent.test';
    let installed = false;
    stubObjectInfo(node => (installed ? has(node) : new Response('{}')));
    assert.deepEqual(await checkComfyNode(base, ['NodeC']), { state: 'missing' });
    installed = true;
    // Cached within five minutes: ComfyUI is not asked again.
    mock.timers.tick(FIVE_MINUTES - 1000);
    assert.equal(await resolveComfyNode(base, ['NodeC']), null);
    assert.equal(calls, 1);
    // Expired: asked again, and found.
    mock.timers.tick(2000);
    assert.equal((await resolveComfyNode(base, ['NodeC']))?.node, 'NodeC');
    assert.equal(calls, 2);
  });

  it('a hit is cached as before, and expires', async () => {
    mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
    const base = 'http://comfy-hit.test';
    stubObjectInfo(node => has(node));
    assert.equal((await resolveComfyNode(base, ['NodeD']))?.node, 'NodeD');
    assert.equal((await resolveComfyNode(base, ['NodeD']))?.node, 'NodeD');
    assert.equal(calls, 1);
    mock.timers.tick(FIVE_MINUTES + 1000);
    assert.equal((await resolveComfyNode(base, ['NodeD']))?.node, 'NodeD');
    assert.equal(calls, 2);
  });
});

describe('the heard check when ComfyUI is slow (#294)', () => {
  it('a clip is not heard, and says it could not check — not "no node"', async () => {
    stubObjectInfo(() => timeout());
    const hearing = await hearClip({ url: '/api/never-fetched.mp4', line: 'Hello there.' });
    assert.equal(hearing.heard, false);
    assert.equal(hearing.wrong, false);
    assert.match(hearing.why ?? '', /^couldn’t check ComfyUI for its Whisper \(transcribe\) node: ComfyUI was slow to answer$/);
    assert.doesNotMatch(hearing.why ?? '', /has no/);
  });

  it('a Make longer part is unheard, and says it could not check', async () => {
    stubObjectInfo(() => timeout());
    const verdict = await partHeardWrong('ffmpeg', 'http://comfy-part.test', '/nope.mp4', 'Hello.');
    assert.equal(verdict.wrong, false);
    assert.match(verdict.unheard ?? '', /couldn’t check ComfyUI for its Whisper \(transcribe\) node: ComfyUI was slow to answer/);
    assert.doesNotMatch(verdict.unheard ?? '', /has no/);
  });

  it('a node ComfyUI confirmed missing still says "has no … node"', async () => {
    stubObjectInfo(() => new Response('{}'));
    const verdict = await partHeardWrong('ffmpeg', 'http://comfy-part2.test', '/nope.mp4', 'Hi.');
    assert.equal(verdict.unheard, 'ComfyUI has no Whisper (transcribe) node');
  });
});

describe('the Two takes count when ComfyUI is slow (#294)', () => {
  const still = '/api/comfyui/view?filename=duo_00001_.png&subfolder=&type=output';

  it('a timeout throws "couldn’t check" — not available: false, which switches it off', async () => {
    stubObjectInfo(() => timeout());
    await assert.rejects(
      countDuoStillInComfy({ imageUrl: still }),
      { message: 'Couldn’t check ComfyUI for DWPose: ComfyUI was slow to answer.' }
    );
  });

  it('a node ComfyUI confirmed missing is still available: false', async () => {
    stubObjectInfo(() => new Response('{}'));
    assert.deepEqual(
      await countDuoStillInComfy({ imageUrl: still }),
      { available: false, reason: 'DWPose not installed in ComfyUI (comfyui_controlnet_aux).' }
    );
  });
});
