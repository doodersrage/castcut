/**
 * The row that says the server sent a job as a tool's (sqlite/tool-jobs.ts): which jobs get one,
 * under which id, and that nothing but the server writes it. A stand-in ComfyUI; made-up pictures.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { COMFY, MODES, SENDERS, setUpExits, TAKE, userOf, view, type Who } from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  tools: await import('../sqlite/tool-jobs'),
  ownerCtx: await import('../comfyui/file-owner-server'),
  graphs: await import('../sqlite/submitted-graphs'),
  gallery: await import('../sqlite/gallery'),
  fix: await import('../edit/fix-area-server'),
  storage: await import('../../app/api/storage/route'),
});
let m: Awaited<ReturnType<typeof load>>;
beforeEach(async () => {
  m = await load();
});

const rows = () =>
  (
    m.db
      .getStudioDb()
      .prepare("SELECT scope, key, json FROM kv WHERE key LIKE '%adult-job-tool%' ORDER BY key")
      .all() as { scope: string; key: string; json: string }[]
  ).map(row => `${row.scope} ${row.key} ${row.json}`);
const rowOf = (promptId: string) => `global adult-job-tool:${promptId} {"v":1}`;

const GRAPH = {
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a-model.safetensors' } },
  '4': {
    class_type: 'TextEncodeQwenImageEditPlus',
    inputs: { prompt: 'A woman reads.', clip: ['1', 1], image1: ['900', 0] },
  },
  '5': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { prompt: 'moire', clip: ['1', 1] } },
  '8': {
    class_type: 'KSampler',
    inputs: {
      ...{ seed: 1, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 },
      ...{ model: ['1', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['905', 0] },
    },
  },
  '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['1', 2] } },
  '10': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'Castcut' } },
  '900': { class_type: 'LoadImage', inputs: { image: `${TAKE} [output]` } },
  '905': { class_type: 'EmptySD3LatentImage', inputs: { width: 256, height: 256, batch_size: 1 } },
};
async function fix(who: Who, face = false): Promise<string> {
  const flat = (side: number, background: string) =>
    sharp({ create: { width: side, height: side, channels: 3, background } }).png();
  const input = await flat(40, '#ffffff').toBuffer();
  const mask = await flat(256, '#000000').composite([{ input, left: 100, top: 100 }]).toBuffer();
  const queued = await m.ownerCtx.runAsComfyOwner(who.userId ?? '', () =>
    m.fix.queueFixAreaInComfy({
      ...{ imageUrl: view(TAKE), workflow: GRAPH, comfyUrl: COMFY, candidates: 1, seeds: [7] },
      mask: `data:image/png;base64,${mask.toString('base64')}`,
      fileReader: who.userId ? { kind: 'user', id: who.userId } : { kind: 'local' },
      ...(face ? { mode: 'face', faceUrl: view(TAKE) } : {}),
    })
  );
  assert.ok(queued.available, JSON.stringify(queued));
  return queued.jobs[0]!.promptId;
}
const TOOLS: Record<string, (who: Who) => Promise<string>> = {
  'Fix an area': who => fix(who),
  'Fix the face': who => fix(who, true),
  'a shared tool job': async who =>
    (await SENDERS['a utility graph'](who, `${TAKE} [output]`))!.promptId,
};

for (const mode of MODES)
  describe(`the row of a tool's job (${mode})`, () => {
    for (const [tool, send] of Object.entries(TOOLS)) {
      it(`${tool}: one row, under the id ComfyUI runs it as`, async () => {
        assert.deepEqual(rows(), []);
        const promptId = await send(userOf(mode));
        assert.deepEqual(rows(), [rowOf(promptId)]);
        assert.equal(m.graphs.readSubmittedGraph(promptId), null);
      });

      it(`${tool}: it can't be written: the job is sent, and there is no row`, async t => {
        const log = t.mock.method(console, 'error', () => undefined);
        const who = userOf(mode);
        m.db.getStudioDb().exec(
          `CREATE TRIGGER no_row BEFORE INSERT ON kv WHEN NEW.key LIKE 'adult-job-tool:%'
           BEGIN SELECT RAISE(ABORT, 'full'); END`
        );
        assert.ok(await send(who));
        assert.deepEqual(rows(), []);
        assert.equal(
          log.mock.calls.filter(call => /tool-jobs/.test(String(call.arguments[0]))).length,
          1
        );
      });
    }

    for (const [result, outputs] of Object.entries({
      'a preview': { '9': { images: [{ filename: 'p.png', subfolder: '', type: 'temp' }] } },
      'words alone': { '9': { text: ['0.7'] } },
    }))
      it(`a shared tool job that gives ${result}: no row`, async () => {
        const who = userOf(mode);
        const inner = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          const answer = await inner(input, init);
          if (!url.pathname.startsWith('/history/')) return answer;
          const told = (await answer.json()) as Record<string, object>;
          return Response.json(
            Object.fromEntries(Object.entries(told).map(([id, each]) => [id, { ...each, outputs }]))
          );
        }) as typeof fetch;
        assert.ok(await TOOLS['a shared tool job']!(who));
        assert.deepEqual(rows(), []);
      });

    it('ComfyUI runs it under another id: the row has that one', async () => {
      const inner = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname !== '/prompt') return inner(input, init);
        const body = JSON.parse(String(init?.body));
        return inner(input, { ...init, body: JSON.stringify({ ...body, prompt_id: 'its-own-id' }) });
      }) as typeof fetch;
      assert.equal(await TOOLS['a shared tool job']!(userOf(mode)), 'its-own-id');
      assert.deepEqual(rows(), [rowOf('its-own-id')]);
    });

    for (const sender of ['the queue', 'the run watcher'] as const)
      it(`${sender}: no row, its graph is kept`, async () => {
        const made = (await SENDERS[sender](userOf(mode), `${TAKE} [output]`))!;
        assert.ok(m.graphs.readSubmittedGraph(made.promptId));
        assert.deepEqual(rows(), []);
      });

    it('a page can’t write one', async () => {
      const who = userOf(mode);
      const headers: Record<string, string> = who.cookie ? { cookie: who.cookie } : {};
      for (const namespace of ['adult-job-tool:a', 'adult-job-tool']) {
        const body = JSON.stringify({ namespace, data: { v: 1 } });
        const answer = await m.storage.POST(
          new Request('http://castcut.test/api/storage', { method: 'POST', headers, body })
        );
        assert.equal(answer.status, 400);
      }
      m.gallery.upsertGalleryEntries(who.userId ?? '', [
        {
          ...{ id: 'adult-job-tool:a', promptId: 'adult-job-tool:a', prompt: 'x', images: [] },
          ...{ status: 'completed', queuedAt: 1, completedAt: 2, 'adult-job-tool:a': { v: 1 } },
        } as never,
      ]);
      assert.deepEqual(rows(), []);
    });
  });

it('as many rows as asked for, oldest out first', () => {
  for (const [at, id] of ['a', 'b', 'c'].entries()) m.tools.noteToolJob(id, { now: at, limit: 2 });
  assert.deepEqual(rows(), [rowOf('b'), rowOf('c')]);
});
