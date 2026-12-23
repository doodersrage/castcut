/**
 * A pose read the Castcut pack fails, or answers with nothing usable, goes to the slower graph and
 * is counted (Settings, a run's What it did) — #620. The answer that means this ComfyUI has no such
 * read is not a failure. What the check gets back is the graph's either way.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const IMAGE = '/api/comfyui/view?filename=pose-1.png&subfolder=&type=output';
const NOBODY = JSON.stringify([{ people: [], canvas_width: 512, canvas_height: 512 }]);

/** Ports of their own: the pack's info and the node lookups are cached by address. */
let port = 40;

/**
 * A stand-in ComfyUI whose pack answers a pose read with `answer`; it has no DWPose node, so the
 * graph that follows a failed read says why it can't run, and queues nothing.
 */
async function read(
  kind: 'pose' | 'person-poses',
  answer: () => Response
): Promise<{ result: unknown; counted: Record<string, number>; warned: number; graph: boolean }> {
  const routes = await import('../castcut/routes-server');
  const { detectPeopleInComfyStill, detectPoseInComfyStill } = await import('./detect-server');
  routes.resetCastcutFallbackCounts();
  const comfyUrl = `http://127.0.0.1:${(port += 1)}`;
  const previous = process.env.COMFYUI_API_URL;
  process.env.COMFYUI_API_URL = comfyUrl;
  const realFetch = globalThis.fetch;
  let graph = false;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/castcut/info') {
      return Response.json({
        version: '1.11.0',
        routes: ['analyze'],
        analyze: { dwpose: true, personRead: true, ops: ['pose', 'person-poses'] },
      });
    }
    if (pathname === '/castcut/analyze') return answer();
    if (pathname.startsWith('/object_info/')) {
      graph = true;
      return Response.json({});
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  const warn = mock.method(console, 'warn', () => undefined);
  try {
    const detect = kind === 'pose' ? detectPoseInComfyStill : detectPeopleInComfyStill;
    const result = await detect({ imageUrl: IMAGE, comfyUrl });
    return {
      result,
      counted: routes.castcutFallbackCounts(),
      warned: warn.mock.callCount(),
      graph,
    };
  } finally {
    warn.mock.restore();
    globalThis.fetch = realFetch;
    if (previous === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = previous;
  }
}

const NO_GRAPH = {
  available: false,
  reason: 'DWPose not installed in ComfyUI (comfyui_controlnet_aux).',
};

describe('a pose read the Castcut pack can’t give is counted (#620)', () => {
  afterEach(async () => {
    (await import('../castcut/routes-server')).resetCastcutFallbackCounts();
  });

  const reply = (kind: string, openpose_json: unknown) => () =>
    Response.json({ op: kind, openpose_json });
  const cases = {
    pose: {
      empty: '',
      unreadable: 'not json',
      'without a picture size': JSON.stringify([{ people: [] }]),
      nobody: NOBODY,
      cant: 'no-dwpose',
    },
    'person-poses': {
      empty: [],
      unreadable: ['not json', ''],
      'without a picture size': [JSON.stringify([{ people: [] }])],
      nobody: [NOBODY, NOBODY],
      cant: 'no-person-read',
    },
  } as const;

  for (const kind of ['pose', 'person-poses'] as const) {
    const { nobody, cant, ...unusable } = cases[kind];

    it(`${kind}: the call fails`, async () => {
      const got = await read(kind, () => Response.json({ error: 'boom' }, { status: 500 }));
      assert.deepEqual(got, { result: NO_GRAPH, counted: { [kind]: 1 }, warned: 1, graph: true });
    });

    for (const [how, answer] of Object.entries(unusable)) {
      it(`${kind}: the answer is ${how}`, async () => {
        const got = await read(kind, reply(kind, answer));
        assert.deepEqual(got, { result: NO_GRAPH, counted: { [kind]: 1 }, warned: 1, graph: true });
      });
    }

    it(`${kind}: a ComfyUI without that read is not a failure`, async () => {
      const got = await read(kind, () => Response.json({ op: kind, error: cant }));
      assert.deepEqual(got, { result: NO_GRAPH, counted: {}, warned: 0, graph: true });
    });

    it(`${kind}: nobody in the still is an answer`, async () => {
      const got = await read(kind, reply(kind, nobody));
      assert.deepEqual(got, {
        result: { available: true, pose: { canvas: { width: 512, height: 512 }, people: [] } },
        counted: {},
        warned: 0,
        graph: false,
      });
    });
  }
});
