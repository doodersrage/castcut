/**
 * One face reading per take on a server run (run-face-match-server.ts; Castcut nodes review
 * 2026-12-21, item 2): the run's checks and its Auto-review measure the same still against the
 * same plate — the review reads the outcome the checks got, each with its own handling of it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { FaceMatchResult } from '../face/match';
import type { StillReviewChecks } from './still-review';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const COMFY = 'http://127.0.0.1:9';
const IMAGE = '/api/comfyui/view?filename=take-1.png&subfolder=&type=output';

const report = () =>
  ({
    prompt: 'a woman stirring a pot',
    drawnPeople: 1,
    slot: { id: 'evening', label: 'Evening', sceneHints: 'stirring a pot', location: 'kitchen' },
    toolSettings: { dayMood: 'everyday', autoReviewStills: true },
    character: { id: 'c', name: 'Mara' },
    leadNoun: 'woman',
    plate: { filename: 'mara-plate.png', imageUrl: '/gallery/mara-plate.png' },
    wardrobeLabel: () => '',
  }) as never;
const io = { loadBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) };

/** The review's other checks: no pose, a clean look, a good review. */
const otherChecks: Omit<StillReviewChecks, 'faceMatch'> = {
  detectPose: async () => ({ available: false, reason: 'no DWPose' }),
  askGesture: async () => ({ answers: null, realism: 5, place: { match: true, seen: 'a kitchen' } }),
  facePair: async () => 'data:image/jpeg;base64,PAIR',
  slotReview: async () => ({ faceIntegrity: 5, outfitMatch: 5, anatomy: 5, flags: [], note: '' }),
};

/** Times dropped, for comparing two runs of the same take. */
function withoutTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTimes);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'at')
      .map(([key, entry]) => [key, withoutTimes(entry)])
  );
}

type Measure = typeof import('../face/match-server').measureFaceMatchInComfy;

/** A take checked, then Auto-reviewed, as the server run does: both with `forCheck`/`forReview`. */
async function checkThenReview(forCheck: Measure, forReview: Measure) {
  const { checkServerTake } = await import('./run-checks-server');
  const { reviewServerTake, serverReviewChecks } = await import('./run-review-server');
  const notes: unknown[] = [];
  const checks = await checkServerTake({
    imageUrl: IMAGE,
    report: report(),
    shared: {} as never,
    comfyUrl: COMFY,
    io,
    skipMarks: true,
    outfitCheck: async () => null as never,
    faceMatch: forCheck,
    record: note => notes.push(note),
  });
  const reviewed = await reviewServerTake({
    imageUrl: IMAGE,
    report: report(),
    shared: {} as never,
    comfyUrl: COMFY,
    io,
    locations: [],
    rerollsUsed: 0,
    realismRedone: false,
    checks: {
      ...otherChecks,
      faceMatch: serverReviewChecks({ io, comfyUrl: COMFY, measureFace: forReview }).faceMatch,
    },
  });
  return { checks, notes, reviewed };
}

describe('a take’s face read once on a server run', () => {
  it('checked, then Auto-reviewed: one face reading from ComfyUI, not two', async () => {
    const previousComfy = process.env.COMFYUI_API_URL;
    process.env.COMFYUI_API_URL = COMFY;
    const asked: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      if (target.pathname === '/castcut/info') {
        return Response.json({
          version: '1.11.0',
          routes: ['analyze', 'stage'],
          analyze: { faceAnalysis: true, ops: ['face-distance', 'face-boxes', 'face-probe'] },
        });
      }
      if (target.pathname === '/castcut/analyze') {
        const body = JSON.parse(String(init?.body)) as { op?: string };
        asked.push(String(body.op));
        return Response.json({ distances: [0.25] });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    try {
      const { takeFaceMatchMemo } = await import('./run-face-match-server');
      // As run-service-server.ts wires it: one per run, given to the checks and the review.
      const faceMatch = takeFaceMatchMemo();
      const { checks, reviewed } = await checkThenReview(faceMatch, faceMatch);
      assert.equal(checks?.faceMiss, false);
      assert.equal(reviewed?.review.faceMatch, checks?.face);
      assert.deepEqual(asked, ['face-distance'], 'the review read the checks’ reading');
    } finally {
      globalThis.fetch = original;
      if (previousComfy === undefined) delete process.env.COMFYUI_API_URL;
      else process.env.COMFYUI_API_URL = previousComfy;
    }
  });

  // What ComfyUI's face match can come back with (match-server.ts).
  const pass: FaceMatchResult = { available: true, similarity: 0.78, distance: 0.22, metric: 'cosine' };
  const miss: FaceMatchResult = { available: true, similarity: 0.21, distance: 0.79, metric: 'cosine' };
  const outcomes: Array<[string, () => Promise<FaceMatchResult>]> = [
    ['a pass', async () => pass],
    ['a miss', async () => miss],
    ['the face nodes missing (unavailable)', async () => ({ available: false, reason: 'no pack' })],
    [
      'no face in the still',
      async () => {
        const { FaceMatchNoFaceError } = await import('../face/match-server');
        throw new FaceMatchNoFaceError();
      },
    ],
    [
      'no face in the plate',
      async () => {
        throw new Error('Face check failed in ComfyUI — No face detected in reference image.');
      },
    ],
    [
      'timed out',
      async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    ],
    [
      'ComfyUI unreachable',
      async () => {
        throw new Error('connect ECONNREFUSED');
      },
    ],
  ];

  for (const [name, answer] of outcomes) {
    it(`${name}: the take’s checks and review are the same with and without the shared reading`, async () => {
      const { takeFaceMatchMemo } = await import('./run-face-match-server');
      let calls = 0;
      const measure: Measure = () => {
        calls += 1;
        return answer();
      };
      const apart = await checkThenReview(measure, measure);
      assert.equal(calls, 2);
      calls = 0;
      const memo = takeFaceMatchMemo(measure);
      const shared = await checkThenReview(memo, memo);
      assert.equal(calls, 1, 'measured once');
      assert.deepEqual(withoutTimes(shared.checks), withoutTimes(apart.checks));
      assert.deepEqual(shared.notes, apart.notes);
      assert.deepEqual(withoutTimes(shared.reviewed), withoutTimes(apart.reviewed));
    });
  }

  it('a failed first reading stays “could not check” in both — never a pass, even if a second would pass', async () => {
    const { takeFaceMatchMemo } = await import('./run-face-match-server');
    let calls = 0;
    const flaky: Measure = async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return pass;
    };
    const memo = takeFaceMatchMemo(flaky);
    const { checks, notes, reviewed } = await checkThenReview(memo, memo);
    assert.equal(calls, 1);
    assert.deepEqual(notes, [{ face: 'could-not-check' }]);
    assert.equal(checks?.face, undefined);
    assert.equal(reviewed?.review.faceMatch, null, 'the review has no face reading either');
    assert.equal(reviewed?.checks.face, undefined);
  });

  it('another take, or another plate: measured again', async () => {
    const { takeFaceMatchMemo } = await import('./run-face-match-server');
    const asked: string[] = [];
    const memo = takeFaceMatchMemo(async input => {
      asked.push(`${input.referenceUrl} ${input.imageUrl}`);
      return pass;
    });
    const plate = '/api/comfyui/view?filename=plate.png&subfolder=&type=input';
    const other = '/api/comfyui/view?filename=other-plate.png&subfolder=&type=input';
    await memo({ referenceUrl: plate, imageUrl: IMAGE });
    // The same files, written another way: the same reading.
    await memo({
      referenceUrl: '/api/comfyui/view?type=input&filename=plate.png',
      imageUrl: '/api/comfyui/view?type=output&filename=take-1.png',
    });
    await memo({ referenceUrl: plate, imageUrl: IMAGE.replace('take-1', 'take-2') });
    await memo({ referenceUrl: other, imageUrl: IMAGE });
    assert.equal(asked.length, 3);
  });
});

describe('Auto-review’s record: the page’s run and the server’s run agree', () => {
  // The page asks /api/face-match (face/match-client.ts): the route answers 422 for no face in
  // the still or the plate, 502 for other failures, else the reading.
  const routeAnswers: Array<[string, () => Response, () => Promise<FaceMatchResult>]> = [
    [
      'a pass',
      () => Response.json({ available: true, similarity: 0.78, distance: 0.22, metric: 'cosine' }),
      async () => ({ available: true, similarity: 0.78, distance: 0.22, metric: 'cosine' }),
    ],
    [
      'a miss',
      () => Response.json({ available: true, similarity: 0.21, distance: 0.79, metric: 'cosine' }),
      async () => ({ available: true, similarity: 0.21, distance: 0.79, metric: 'cosine' }),
    ],
    [
      'the face nodes missing',
      () => Response.json({ available: false, reason: 'no pack' }),
      async () => ({ available: false, reason: 'no pack' }),
    ],
    [
      'no face in the still',
      () => Response.json({ error: 'No face detected in the still.' }, { status: 422 }),
      async () => {
        const { FaceMatchNoFaceError } = await import('../face/match-server');
        throw new FaceMatchNoFaceError();
      },
    ],
    [
      'no face in the plate',
      () => Response.json({ error: 'Face check failed in ComfyUI' }, { status: 422 }),
      async () => {
        throw new Error('Face check failed in ComfyUI — No face detected in reference image.');
      },
    ],
    [
      'ComfyUI unreachable',
      () => Response.json({ error: 'connect ECONNREFUSED' }, { status: 502 }),
      async () => {
        throw new Error('connect ECONNREFUSED');
      },
    ],
  ];

  for (const [name, route, server] of routeAnswers) {
    it(`${name}: the same review`, async () => {
      const { reviewStill } = await import('./still-review');
      const { serverReviewInput, serverReviewChecks } = await import('./run-review-server');
      const { measureStillFaceMatch } = await import('../face/match-client');
      const { takeFaceMatchMemo } = await import('./run-face-match-server');
      const input = serverReviewInput({
        imageUrl: IMAGE,
        report: report(),
        shared: {},
        locations: [],
        rerollsUsed: 0,
        realismRedone: false,
      });
      const original = globalThis.fetch;
      globalThis.fetch = (async (url: string | URL | Request) => {
        assert.equal(String(url), '/api/face-match');
        return route();
      }) as typeof fetch;
      let page;
      try {
        page = await reviewStill(input, { ...otherChecks, faceMatch: measureStillFaceMatch });
      } finally {
        globalThis.fetch = original;
      }
      // The server's review reads the reading its checks already took.
      const memo = takeFaceMatchMemo(server);
      await memo({ referenceUrl: input.faceReferenceUrl!, imageUrl: IMAGE }).catch(() => null);
      const onServer = await reviewStill(input, {
        ...otherChecks,
        faceMatch: serverReviewChecks({ io, comfyUrl: COMFY, measureFace: memo }).faceMatch,
      });
      assert.deepEqual(withoutTimes(onServer), withoutTimes(page));
    });
  }
});

describe('run-service-server wires one reading per take to both paths', () => {
  /** The argument object of each `name({ … })` call in `text`, braces matched. */
  const callArguments = (text: string, name: string) =>
    [...text.matchAll(new RegExp(`\\b${name}\\(\\{`, 'g'))].map(match => {
      let depth = 0;
      const start = match.index! + match[0].length - 1;
      for (let at = start; at < text.length; at += 1) {
        if (text[at] === '{') depth += 1;
        if (text[at] === '}') depth -= 1;
        if (depth === 0) return text.slice(start, at + 1);
      }
      return text.slice(start);
    });

  /** What is wrong with the wiring in `text`, or [] when right. */
  const wiringProblems = (text: string) => {
    const problems: string[] = [];
    const made = [...text.matchAll(/takeFaceMatchMemo\(/g)];
    if (made.length !== 1) problems.push(`takeFaceMatchMemo() made ${made.length} times`);
    if (!/const faceMatch = takeFaceMatchMemo\(\);/.test(text)) {
      problems.push('the run’s memo is not `const faceMatch = takeFaceMatchMemo();`');
    }
    for (const name of ['checkServerTake', 'reviewServerTake']) {
      const calls = callArguments(text, name);
      if (calls.length !== 1) problems.push(`${name} called ${calls.length} times`);
      for (const call of calls) {
        // The shorthand `faceMatch,` (or its last line `faceMatch` before the brace).
        if (!/\bfaceMatch\s*(,|\})/.test(call)) problems.push(`${name} is not given faceMatch`);
      }
    }
    return problems;
  };

  it('one takeFaceMatchMemo() per run, the same faceMatch given to the checks and the review', () => {
    const text = fs.readFileSync(new URL('./run-service-server.ts', import.meta.url), 'utf8');
    assert.deepEqual(wiringProblems(text), []);
    // The guard itself: either path without it is caught.
    const lines = text.split('\n');
    const given = lines
      .map((line, index) => (line.trim() === 'faceMatch,' ? index : -1))
      .filter(index => index >= 0);
    assert.equal(given.length, 2, 'two `faceMatch,` lines: the checks and the review');
    for (const index of given) {
      const without = lines.filter((_, at) => at !== index).join('\n');
      assert.notDeepEqual(wiringProblems(without), [], `line ${index + 1} removed`);
    }
  });
});
