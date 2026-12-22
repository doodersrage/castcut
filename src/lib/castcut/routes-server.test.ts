import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  castcutCanAnalyze,
  castcutFaceBoxes,
  castcutFaceDistances,
  castcutFaceProbe,
  castcutHealth,
  castcutInputDelete,
  castcutFallbackCounts,
  castcutObjectInfoFingerprint,
  castcutPersonPoses,
  castcutDuoCounts,
  castcutPngPrompt,
  castcutPoseJson,
  castcutRoutes,
  castcutStageAsInput,
  forgetCastcutRoutes,
  parseCastcutRoutesInfo,
  resetCastcutFallbackCounts,
} from './routes-server';
import { namesAllowedToDelete } from '../comfyui/comfy-input-cleanup';
import { describeCastcutHealth, describeCastcutUsage } from './nodes-setup';
import { queueContextFromJobList } from '../comfyui/status';
import { measureFaceMatchInComfy } from '../face/match-server';
import { saveEngineAddress } from '../server/engine-addresses';

const BASE = 'http://comfy.test:8188';
// A configured address: the server contacts no other (engine-addresses.ts).
saveEngineAddress('comfyui', BASE);
const INFO = {
  name: 'castcut-nodes',
  version: '1.2.0',
  routes: ['info', 'analyze', 'stage', 'object-info-fingerprint'],
  analyze: { faceAnalysis: true, ops: ['face-distance', 'face-boxes'] },
};

type Call = { url: string; method: string; body: unknown };

/** A fetch that answers by path and records what was asked. */
function fakeFetch(answers: Record<string, (body: unknown) => [number, unknown]>) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url).pathname;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    const answer = answers[path];
    if (!answer) return new Response('not found', { status: 404 });
    const [status, payload] = answer(body);
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { impl, calls };
}

afterEach(() => forgetCastcutRoutes());

describe('Castcut node pack routes', () => {
  it('reads the info payload, and refuses anything else', () => {
    assert.deepEqual(parseCastcutRoutesInfo(INFO), {
      version: '1.2.0',
      routes: INFO.routes,
      faceAnalysis: true,
      dwpose: false,
      personRead: false,
      duoCounts: false,
      ops: ['face-distance', 'face-boxes'],
    });
    assert.equal(parseCastcutRoutesInfo({ version: 1 }), null);
    assert.equal(parseCastcutRoutesInfo('nope'), null);
    assert.equal(parseCastcutRoutesInfo({ version: '1.2.0', routes: [] })?.faceAnalysis, false);
  });

  it('asks a ComfyUI once, and treats a missing pack as no routes', async () => {
    const withPack = fakeFetch({ '/castcut/info': () => [200, INFO] });
    assert.equal((await castcutRoutes(BASE, withPack.impl))?.version, '1.2.0');
    await castcutRoutes(`${BASE}/`, withPack.impl);
    assert.equal(withPack.calls.length, 1);

    const without = fakeFetch({});
    assert.equal(await castcutRoutes('http://other.test', without.impl), null);
    assert.equal(await castcutRoutes('http://other.test', without.impl), null);
    assert.equal(without.calls.length, 1);
  });

  it('a ComfyUI that did not answer is asked again, never cached as "no pack" (#294)', async () => {
    let calls = 0;
    const slow = (async () => {
      calls += 1;
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }) as typeof fetch;
    assert.equal(await castcutRoutes(BASE, slow), null);
    const failing = fakeFetch({ '/castcut/info': () => [502, {}] });
    assert.equal(await castcutRoutes(BASE, failing.impl), null);
    const withPack = fakeFetch({ '/castcut/info': () => [200, INFO] });
    assert.equal((await castcutRoutes(BASE, withPack.impl))?.version, '1.2.0');
    assert.equal(calls, 1);
    assert.equal(failing.calls.length, 1);
    assert.equal(withPack.calls.length, 1);
  });

  it('face distances: CPU, both pictures read in place, no face in the reference is null', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/analyze': body =>
        (body as { reference: { filename: string } }).reference.filename === 'hair.png'
          ? [200, { op: 'face-distance', error: 'no-face-in-reference' }]
          : [200, { op: 'face-distance', metric: 'cosine', distances: [0.29, 100] }],
    });
    const ref = { filename: 'plate.png', subfolder: '', type: 'input' };
    const still = { filename: 'Castcut_1.png', subfolder: 'day', type: 'output' };
    assert.deepEqual(
      await castcutFaceDistances(BASE, { reference: ref, images: [still, still] }, impl),
      [0.29, 100]
    );
    assert.deepEqual(calls[0]!.body, {
      op: 'face-distance',
      provider: 'CPU',
      reference: ref,
      images: [still, still],
    });
    assert.equal(
      await castcutFaceDistances(
        BASE,
        { reference: { ...ref, filename: 'hair.png' }, images: [still] },
        impl
      ),
      null
    );
  });

  it('face boxes send the bytes and the turns; an error answer throws', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/analyze': () => [
        200,
        { op: 'face-boxes', results: [{ rotation: 'none', boxes: [] }] },
      ],
    });
    const turns = await castcutFaceBoxes(
      BASE,
      { image: { data: 'QUJD' }, rotations: ['none', '90 degrees'] },
      impl
    );
    assert.deepEqual(turns, [{ rotation: 'none', boxes: [] }]);
    assert.deepEqual(calls[0]!.body, {
      op: 'face-boxes',
      provider: 'CPU',
      image: { data: 'QUJD' },
      rotations: ['none', '90 degrees'],
      stopAtFirst: true,
    });
    const failing = fakeFetch({ '/castcut/analyze': () => [400, { error: 'Invalid type.' }] });
    await assert.rejects(
      castcutFaceBoxes(BASE, { image: { data: 'x' }, rotations: ['none'] }, failing.impl),
      /HTTP 400\): Invalid type/
    );
  });

  it('stage sends the cleaned name prefix the app gives uploads', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/stage': () => [200, { name: 'face-check-0123456789abcdef.png', subfolder: '' }],
    });
    const name = await castcutStageAsInput(
      BASE,
      { filename: 'Castcut_02887_.PNG', subfolder: '', type: 'output' },
      'face-check',
      impl
    );
    assert.equal(name, 'face-check-0123456789abcdef.png');
    assert.deepEqual(calls[0]!.body, {
      filename: 'Castcut_02887_.PNG',
      subfolder: '',
      type: 'output',
      prefix: 'face-check',
      extension: '.png',
    });
  });

  it('the object_info fingerprint needs the route', async () => {
    const withRoute = fakeFetch({
      '/castcut/info': () => [200, INFO],
      '/castcut/object-info-fingerprint': () => [200, { fingerprint: 'abc123' }],
    });
    assert.equal(await castcutObjectInfoFingerprint(BASE, withRoute.impl), 'abc123');
    forgetCastcutRoutes();
    const older = fakeFetch({ '/castcut/info': () => [200, { ...INFO, routes: ['info'] }] });
    assert.equal(await castcutObjectInfoFingerprint(BASE, older.impl), null);
    assert.equal(older.calls.length, 1);
  });
});

describe('queue position from the jobs list', () => {
  const jobs = {
    jobs: [
      { id: 'late', status: 'pending', priority: 12 },
      { id: 'front', status: 'pending', priority: -2_208_697_404_041 },
      { id: 'running', status: 'in_progress', priority: 3 },
      { id: 'next', status: 'pending', priority: -395 },
    ],
  };

  it('orders pending jobs by priority, the queue number ComfyUI runs first', () => {
    assert.deepEqual(queueContextFromJobList('front', jobs), {
      isRunning: false,
      pendingPosition: 1,
    });
    assert.deepEqual(queueContextFromJobList('late', jobs), {
      isRunning: false,
      pendingPosition: 3,
    });
    assert.deepEqual(queueContextFromJobList('running', jobs), {
      isRunning: true,
      pendingPosition: null,
    });
    assert.equal(queueContextFromJobList('gone', jobs), null);
  });

  it('no jobs list (older ComfyUI) is undefined, so /queue is read', () => {
    assert.equal(queueContextFromJobList('x', { error: 'nope' }), undefined);
    assert.equal(queueContextFromJobList('x', null), undefined);
  });
});

describe('face match through the pack route', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const urls = {
    referenceUrl: '/api/comfyui/view?filename=plate.png&subfolder=&type=input',
    imageUrl: '/api/comfyui/view?filename=Castcut_1.png&subfolder=&type=output',
    comfyUrl: BASE,
  };

  it('answers from /castcut/analyze without queueing a graph', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/info': () => [200, INFO],
      '/castcut/analyze': () => [200, { distances: [0.3] }],
    });
    globalThis.fetch = impl;
    const result = await measureFaceMatchInComfy(urls);
    assert.equal(result.available, true);
    assert.equal(result.available && result.distance, 0.3);
    assert.ok(!calls.some(call => call.url.includes('/prompt')));
  });

  it('falls back to the graph when the route fails', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/info': () => [200, INFO],
      '/castcut/analyze': () => [500, { error: 'boom' }],
    });
    globalThis.fetch = impl;
    const result = await measureFaceMatchInComfy(urls);
    // The fake ComfyUI has no FaceAnalysis nodes either: the graph path says so.
    assert.equal(result.available, false);
    assert.ok(calls.some(call => call.url.includes('/object_info/')));
  });
});

describe('Castcut nodes 1.3.0 routes', () => {
  const INFO_13 = {
    ...INFO,
    version: '1.3.0',
    routes: [...INFO.routes, 'input-delete', 'health'],
    analyze: {
      faceAnalysis: true,
      dwpose: false,
      ops: ['face-distance', 'face-boxes', 'face-probe', 'pose'],
    },
  };

  it('knows which ops this pack answers, and what each needs', () => {
    const info = parseCastcutRoutesInfo(INFO_13);
    assert.equal(castcutCanAnalyze(info, 'face-probe'), true);
    // DWPose missing on this ComfyUI: no pose op, whatever the list says.
    assert.equal(castcutCanAnalyze(info, 'pose'), false);
    assert.equal(castcutCanAnalyze(parseCastcutRoutesInfo({ ...INFO_13, analyze: { ...INFO_13.analyze, dwpose: true } }), 'pose'), true);
    // A 1.2.0 pack (no ops list) answers the two face ops only.
    const older = parseCastcutRoutesInfo(INFO);
    assert.equal(castcutCanAnalyze(older, 'face-distance'), true);
    assert.equal(castcutCanAnalyze(older, 'face-probe'), false);
    assert.equal(castcutCanAnalyze(null, 'face-distance'), false);
  });

  it('face probe and pose: the bodies the graphs stood for, and their "none" answers', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/analyze': body => {
        const op = (body as { op: string }).op;
        if (op === 'face-probe') return [200, { faces: [{ x: 4, distance: 0.3 }, { x: 90, distance: 0.8 }] }];
        return [200, { op: 'pose', error: 'no-dwpose' }];
      },
    });
    const still = { filename: 'day-still-1.png', subfolder: '', type: 'input' };
    const face = { filename: 'cast-face-crop-1.png', subfolder: '', type: 'input' };
    assert.deepEqual(await castcutFaceProbe(BASE, { image: still, reference: face }, impl), [
      { x: 4, distance: 0.3 },
      { x: 90, distance: 0.8 },
    ]);
    assert.deepEqual(calls[0]!.body, {
      op: 'face-probe',
      provider: 'CPU',
      image: still,
      reference: face,
      paddingPercent: 0.3,
      count: 2,
    });
    assert.equal(await castcutPoseJson(BASE, { image: still }, impl), null);
    assert.deepEqual(calls[1]!.body, { op: 'pose', image: still, hands: true, body: true, face: false });
  });

  it('input delete passes the names and the minimum age; health needs its route', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/info': () => [200, INFO_13],
      '/castcut/input-delete': () => [200, { deleted: ['pose-check-a.png'], freedBytes: 10, skipped: [{ name: 'b.png', reason: 'in-queue' }] }],
      '/castcut/health': () => [200, { version: '1.3.0', queue: { running: 1, pending: 2 }, faceAnalysis: true, dwpose: true }],
    });
    const result = await castcutInputDelete(BASE, { names: ['pose-check-a.png', 'b.png'], minAgeSeconds: 604800 }, impl);
    assert.deepEqual(result.deleted, ['pose-check-a.png']);
    assert.deepEqual(calls[0]!.body, { names: ['pose-check-a.png', 'b.png'], minAgeSeconds: 604800 });
    assert.deepEqual((await castcutHealth(BASE, impl))?.queue, { running: 1, pending: 2 });
    forgetCastcutRoutes();
    const older = fakeFetch({ '/castcut/info': () => [200, INFO] });
    assert.equal(await castcutHealth(BASE, older.impl), null);
  });
});

describe('input folder delete allow-list', () => {
  const report = {
    removable: [
      { name: 'pose-check-aaaa.png' },
      { name: 'face-check-0123456789abcdef.png' },
    ],
    sources: { browser: 1, serverStorage: true, comfyQueue: true },
  };

  it('deletes only what the fresh scan offers', () => {
    assert.deepEqual(
      namesAllowedToDelete(report, [
        'pose-check-aaaa.png',
        'pose-check-aaaa.png',
        'cast-plate-mine.png',
        '../etc/passwd',
        'face-check-0123456789abcdef.png',
      ]),
      ['pose-check-aaaa.png', 'face-check-0123456789abcdef.png']
    );
  });

  it('nothing when the queue could not be read', () => {
    assert.deepEqual(
      namesAllowedToDelete({ ...report, sources: { ...report.sources, comfyQueue: false } }, [
        'pose-check-aaaa.png',
      ]),
      []
    );
  });

  it('the card says which checks skip the queue', () => {
    assert.equal(describeCastcutHealth(null), null);
    assert.equal(
      describeCastcutHealth({
        faceAnalysis: true,
        dwpose: true,
        vram: { freeBytes: 4 * 1024 ** 3, totalBytes: 24 * 1024 ** 3 },
      }),
      'Without the queue: face checks and pose checks · GPU memory free: 4.0 of 24 GB.'
    );
  });
});

describe('Castcut nodes 1.4.0', () => {
  afterEach(() => resetCastcutFallbackCounts());

  it('person poses: one JSON per person read; "none" when the packs are missing', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/analyze': body =>
        (body as { model: string }).model === 'missing'
          ? [200, { op: 'person-poses', error: 'no-person-read' }]
          : [200, { op: 'person-poses', openpose_json: ['[{"people":[]}]', '[{"people":[]}]'] }],
    });
    const image = { filename: 'Castcut_1.png', subfolder: '', type: 'output' };
    assert.equal(
      (await castcutPersonPoses(BASE, { image, model: 'segm/person_yolov8m-seg.pt', count: 2 }, impl))?.length,
      2
    );
    assert.deepEqual(calls[0]!.body, {
      op: 'person-poses',
      image,
      model: 'segm/person_yolov8m-seg.pt',
      count: 2,
    });
    assert.equal(await castcutPersonPoses(BASE, { image, model: 'missing', count: 2 }, impl), null);
  });

  it('png text: the prompt chunk, undefined without the route, and a failure is counted', async () => {
    const ref = { filename: 'Castcut_1.png', subfolder: '', type: 'output' };
    const withRoute = fakeFetch({
      '/castcut/info': () => [200, { ...INFO, routes: [...INFO.routes, 'png-text'] }],
      '/castcut/png-text': () => [200, { prompt: '{"1":{}}' }],
    });
    assert.equal(await castcutPngPrompt(BASE, ref, withRoute.impl), '{"1":{}}');
    assert.match(withRoute.calls[1]!.url, /keys=prompt/);
    forgetCastcutRoutes();
    const older = fakeFetch({ '/castcut/info': () => [200, INFO] });
    assert.equal(await castcutPngPrompt(BASE, ref, older.impl), undefined);
    forgetCastcutRoutes();
    const failing = fakeFetch({
      '/castcut/info': () => [200, { ...INFO, routes: [...INFO.routes, 'png-text'] }],
      '/castcut/png-text': () => [500, { error: 'boom' }],
    });
    assert.equal(await castcutPngPrompt(BASE, ref, failing.impl), undefined);
    assert.deepEqual(castcutFallbackCounts(), { 'png-text': 1 });
  });

  it('person-poses needs DWPose and the person read', () => {
    const info = parseCastcutRoutesInfo({
      ...INFO,
      analyze: { faceAnalysis: true, dwpose: true, personRead: false, ops: ['person-poses'] },
    });
    assert.equal(castcutCanAnalyze(info, 'person-poses'), false);
    assert.equal(castcutCanAnalyze({ ...info!, personRead: true }, 'person-poses'), true);
  });

  it('duo counts (1.6.0): counts and the body read, null without the nodes, gated on duoCounts', async () => {
    const { impl, calls } = fakeFetch({
      '/castcut/analyze': body =>
        (body as { threshold: number }).threshold === 0.9
          ? [200, { op: 'duo-counts', error: 'no-duo-counts' }]
          : [200, { op: 'duo-counts', counts: { faces: 2, hands: 3, junk: 'x' }, openpose_json: '[]' }],
    });
    const image = { filename: 'Castcut_1.png', subfolder: '', type: 'output' };
    const models = { faces: { model: 'bbox/face_yolov8m.pt', segm: false } };
    assert.deepEqual(await castcutDuoCounts(BASE, { image, models, threshold: 0.5 }, impl), {
      counts: { faces: 2, hands: 3 },
      openposeJson: '[]',
    });
    assert.deepEqual(calls[0]!.body, { op: 'duo-counts', image, models, threshold: 0.5 });
    assert.equal(await castcutDuoCounts(BASE, { image, models, threshold: 0.9 }, impl), null);
    const info = parseCastcutRoutesInfo({
      ...INFO,
      analyze: { faceAnalysis: true, dwpose: true, personRead: true, ops: ['duo-counts'] },
    });
    assert.equal(castcutCanAnalyze(info, 'duo-counts'), false);
    assert.equal(castcutCanAnalyze({ ...info!, duoCounts: true }, 'duo-counts'), true);
  });

  it('a pack reply reads like the count graph (a live pair, 2026-10-08)', async () => {
    const { duoCountOutputsFromPack } = await import('../checks/duo-still-check-server');
    const { readDuoCountReplies } = await import('../checks/duo-still-check');
    const { readFileSync } = await import('node:fs');
    const fixture = JSON.parse(
      readFileSync(new URL('../__fixtures__/castcut-duo-counts.json', import.meta.url), 'utf8')
    ) as { counts: Record<string, number>; openposeJson: string; graphCounts: unknown };
    assert.deepEqual(readDuoCountReplies(duoCountOutputsFromPack(fixture)), fixture.graphCounts);
  });

  it('the card line says what was answered and what fell back', () => {
    assert.equal(describeCastcutUsage(null, {}), null);
    assert.equal(
      describeCastcutUsage({ routes: {} }, {}),
      'Since ComfyUI started: nothing asked of the pack yet.'
    );
    assert.equal(
      describeCastcutUsage(
        {
          routes: {
            'analyze:pose': { served: 12, errors: 0, avgMs: 412.4 },
            'analyze:face-distance': { served: 30, errors: 1, avgMs: 520 },
          },
        },
        { pose: 2 }
      ),
      'Since ComfyUI started: 42 answered without the queue — face match 30 (~520 ms), pose 12 (~412 ms); 1 failed; this app fell back to the queue 2 times.'
    );
    // Every analyze op the pack counts has a label, not its raw key.
    assert.equal(
      describeCastcutUsage(
        { routes: { 'analyze:duo-counts': { served: 4, errors: 0, avgMs: 900 } } },
        {}
      ),
      'Since ComfyUI started: 4 answered without the queue — two-person counts 4 (~900 ms).'
    );
  });
});
