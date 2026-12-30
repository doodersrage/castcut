/**
 * A finished face is recorded with both pictures it was made from, the still and the face picture
 * (finish-server.ts), for the lead's pass and the partner's.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  comfyFiles,
  graphs,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  type Who,
  withholdTake,
} from '../adult/copies-of-held-harness';

setUpExits();

const EVERY_WAY = 7;
type Faces = { x: number; distance: number }[];
let probes: Faces[] = [];
/** The pass's own jobs, in order, and what happens as one is sent. */
let passes: string[] = [];
let whenSent: (id: string) => void = () => {};
/** The name ComfyUI saves the result under, when a row gives it. */
let savedAs: string | null = null;
/** The first job is answered from ComfyUI's cache: no output. */
let cachedOnce = false;
const faces = (left: number, right: number): Faces => [
  { x: 100, distance: left },
  { x: 500, distance: right },
];
const MODELS = {
  unet_name: [['qwen_image_edit_2511_fp8_e4m3fn.safetensors']],
  lora_name: [['Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors']],
  clip_name: [['qwen_2.5_vl_7b_fp8_scaled.safetensors']],
  vae_name: [['qwen_image_vae.safetensors']],
};

beforeEach(() => {
  probes = [];
  passes = [];
  whenSent = () => {};
  savedAs = null;
  cachedOnce = false;
  // The stand-in ComfyUI, with the finish models, a face probe, and the pass saving at its node.
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (pathname.startsWith('/object_info/')) {
      return Response.json({ [pathname.split('/').pop()!]: { input: { required: MODELS } } });
    }
    if (pathname === '/castcut/info') {
      const analyze = { faceAnalysis: true, ops: ['face-probe'] };
      return Response.json({ version: '9.9.9', routes: ['analyze'], analyze });
    }
    if (pathname === '/castcut/analyze') return Response.json({ faces: probes.shift() ?? [] });
    const answer = await comfy(input, init);
    if (pathname === '/prompt') {
      const { prompt_id: sent } = (await answer.clone().json()) as { prompt_id: string };
      passes.push(sent);
      whenSent(sent);
      return answer;
    }
    if (!pathname.startsWith('/history/')) return answer;
    const id = decodeURIComponent(pathname.split('/').pop()!);
    type Entry = { status: { messages: unknown[] }; outputs: Record<string, unknown> };
    const body = (await answer.json()) as Record<string, Entry>;
    const entry = body[id];
    if (entry && cachedOnce && id === passes[0]) {
      entry.status.messages = [['execution_cached', { nodes: ['99'] }]];
      entry.outputs = {};
    } else if (entry && savedAs) {
      comfyFiles.set(savedAs, picture(`saved by ${id}`));
      entry.outputs = { '99': { images: [{ filename: savedAs, subfolder: '', type: 'output' }] } };
    } else if (entry) {
      entry.outputs = { '99': entry.outputs['9'] };
    }
    return Response.json(body);
  }) as typeof fetch;
});

async function made(who: Who, filename: string): Promise<string> {
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  comfyFiles.set(filename, picture(filename));
  recordComfyFileOwner({ filename, subfolder: '', type: 'output' }, who.userId ?? '', 'output', {
    promptId: `job-of-${filename}`,
  });
  return filename;
}

const PASSES = {
  'the lead’s face finish': async (who: Who, still: string, face: string, _lead?: string) => {
    const { runFaceFinishInComfy } = await import('./finish-server');
    const result = await runFaceFinishInComfy({
      imageUrl: view(still),
      faceUrl: view(face),
      userId: who.userId,
    });
    assert.ok(result.available, JSON.stringify(result));
    return view(result.image.filename);
  },
  'the partner’s face finish': async (who: Who, still: string, face: string, lead?: string) => {
    const { runPartnerFaceFinishInComfy } = await import('./finish-server');
    probes = [faces(0.2, 0.95), faces(0.95, 0.8), faces(0.2, 0.95), faces(0.95, 0.3)];
    const result = await runPartnerFaceFinishInComfy({
      imageUrl: view(still),
      leadFaceUrl: view(lead ?? (await made(who, 'lead-face.png'))),
      partnerFaceUrl: view(face),
      noun: 'man',
      userId: who.userId,
    });
    assert.ok(result.finished, JSON.stringify(result));
    return view(result.image.filename);
  },
};

/** Each pass with a result that is no closer. */
const rejected: Record<string, (who: Who, still: string, face: string) => Promise<void>> = {
  'the lead’s face finish': async (who, still, face) => {
    const { runFaceFinishInComfy } = await import('./finish-server');
    const probe = [{ x: 100, distance: 0.6 }];
    probes = [[{ x: 100, distance: 0.7 }]];
    const result = await runFaceFinishInComfy({
      imageUrl: view(still),
      faceUrl: view(face),
      userId: who.userId,
      probe,
    });
    assert.equal(result.available, false, JSON.stringify(result));
    assert.match(result.available ? '' : result.reason, /closer/);
  },
  'the partner’s face finish': async (who, still, face) => {
    const { runPartnerFaceFinishInComfy } = await import('./finish-server');
    probes = [faces(0.2, 0.95), faces(0.95, 0.8), faces(0.2, 0.95), faces(0.95, 0.9)];
    const result = await runPartnerFaceFinishInComfy({
      imageUrl: view(still),
      leadFaceUrl: view(await made(who, 'lead-face.png')),
      partnerFaceUrl: view(face),
      noun: 'man',
      userId: who.userId,
    });
    assert.equal(result.finished, false, JSON.stringify(result));
    assert.match(result.finished ? '' : result.reason, /closer/);
  },
};
async function inOwnersName<T>(who: Who, work: () => Promise<T>): Promise<T> {
  const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
  return runAsComfyOwner(who.userId ?? '', work);
}

/** Makes a job's record unreadable. */
async function spoil(): Promise<(id: string) => void> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { ADULT_JOB_SOURCES_KEY } = await import('../sqlite/adult-held');
  return id => {
    const { changes } = getStudioDb()
      .prepare('UPDATE kv SET json = ? WHERE key = ?')
      .run('not a record', `${ADULT_JOB_SOURCES_KEY}:${id}`);
    assert.equal(changes, 1);
  };
}

/** Removes a job's record. */
async function forget(): Promise<(id: string) => void> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { ADULT_JOB_SOURCES_KEY } = await import('../sqlite/adult-held');
  return id => {
    const { changes } = getStudioDb()
      .prepare('DELETE FROM kv WHERE key = ?')
      .run(`${ADULT_JOB_SOURCES_KEY}:${id}`);
    assert.equal(changes, 1);
  };
}

/** Asked twice: the first time the page asks about a file, its check is only started. */
async function waysOf(who: Who, url: string): Promise<number> {
  await leavesBy(who, url);
  return (await leavesBy(who, url)).length;
}

for (const mode of MODES) {
  for (const [name, pass] of Object.entries(PASSES)) {
    describe(`${name} and what it was made from (${mode})`, () => {
      const finish = async (who: Who, still: string, face: string, lead?: string) => {
        const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
        return runAsComfyOwner(who.userId ?? '', () => pass(who, still, face, lead));
      };
      /** The still, the face picture: the take is one of them, the other is another picture. */
      const pictures = async (who: Who, held: string): Promise<[string, string]> =>
        held === 'the still'
          ? [TAKE, await made(who, 'face.png')]
          : [await made(who, 'still.png'), TAKE];

      for (const held of ['the face picture', 'the still'] as const) {
        for (const state of ['pending', 'withheld'] as const) {
          for (const sealed of [true, false]) {
            const content = sealed ? 'with its content' : 'by its name';
            it(`${held} ${state} ${content} after the pass, then passed`, async () => {
              const who = userOf(mode);
              await pictureCheckAnswers();
              const url = await finish(who, ...(await pictures(who, held)));
              assert.equal(await waysOf(who, url), EVERY_WAY, 'before that');
              withholdTake(who, sealed, [TAKE], state);
              assert.equal(await waysOf(who, url), 0);
              letGo(who);
              assert.equal(await waysOf(who, url), EVERY_WAY);
            });
          }
          for (const sealed of [true, false]) {
            const content = sealed ? 'with its content' : 'by its name';
            it(`${held} ${state} ${content} before the pass, then passed`, async () => {
              const who = userOf(mode);
              await pictureCheckAnswers();
              const [still, face] = await pictures(who, held);
              withholdTake(who, sealed, [TAKE], state);
              const url = await finish(who, still, face);
              assert.equal(passes.length, 1);
              assert.equal(await waysOf(who, url), 0);
              letGo(who);
              assert.equal(await waysOf(who, url), EVERY_WAY);
            });
          }
          it(`${held} ${state} while the pass runs, then passed`, async () => {
            const who = userOf(mode);
            await pictureCheckAnswers();
            whenSent = () => withholdTake(who, true, [TAKE], state);
            const url = await finish(who, ...(await pictures(who, held)));
            assert.equal(await waysOf(who, url), 0);
            letGo(who);
            assert.equal(await waysOf(who, url), EVERY_WAY);
          });
        }
      }

      for (const held of ['the face picture', 'the still'] as const) {
        for (const kept of [true, false]) it(`the pass brought the face no closer, its job’s own record ${kept ? 'kept' : 'gone'}: ${held}`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          if (!kept) whenSent = await forget();
          const [still, face] = await pictures(who, held);
          const had = new Set(comfyFiles.keys());
          await inOwnersName(who, () => rejected[name]!(who, still, face));
          assert.equal(passes.length, 1);
          const left = [...comfyFiles.keys()].filter(
            each => !had.has(each) && /^made_|-check-/.test(each)
          );
          assert.equal(left.length, 2, left.join(', '));
          const ways = async () => {
            const counts: number[] = [];
            for (const each of left) {
              const url = view(each);
              const at = each.startsWith('made_') ? url : url.replace('type=output', 'type=input');
              counts.push(await waysOf(who, at));
            }
            return counts;
          };
          assert.ok((await ways()).every(count => count >= 5), 'before that');
          withholdTake(who, true, [TAKE], 'withheld');
          assert.deepEqual(await ways(), [0, 0]);
          letGo(who);
          assert.ok((await ways()).every(count => count >= 5));
        });
      }

      it('a name used again: the new picture has its own pass’s pictures only', async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        savedAs = 'finished.png';
        await finish(who, await made(who, 'still.png'), TAKE);
        const url = await finish(who, await made(who, 'still-2.png'), await made(who, 'face-2.png'));
        withholdTake(who, true, [TAKE], 'withheld');
        assert.equal(await waysOf(who, url), EVERY_WAY);
      });

      it('the job’s record can’t be read: the pass fails, and the still stays as it was', async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const still = await made(who, 'still.png');
        whenSent = await spoil();
        await assert.rejects(finish(who, still, TAKE), /record/);
        assert.equal(await waysOf(who, view(still)), EVERY_WAY);
      });

      it('run again past ComfyUI’s cache: recorded from the job that made it', async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        cachedOnce = true;
        const spoiled = await spoil();
        whenSent = id => {
          if (passes.length === 1) spoiled(id);
        };
        const url = await finish(who, await made(who, 'still.png'), TAKE);
        assert.equal(passes.length, 2);
        withholdTake(who, true, [TAKE], 'withheld');
        assert.equal(await waysOf(who, url), 0);
      });

      if (name === 'the partner’s face finish') {
        it('the lead’s picture is only compared with: it is not a source', async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const still = await made(who, 'still.png');
          const url = await finish(who, still, await made(who, 'face.png'), TAKE);
          withholdTake(who, true, [TAKE], 'withheld');
          assert.equal(await waysOf(who, url), EVERY_WAY);
        });

        it('the still was made from the lead’s picture: the finished picture follows the still', async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const still = await made(who, 'still.png');
          const { recordAdultHeldDerived } = await import('../sqlite/adult-held');
          const file = { filename: still, subfolder: '', type: 'output' };
          recordAdultHeldDerived(who.userId, { url: view(TAKE) }, [file], view(TAKE));
          const url = await finish(who, still, await made(who, 'face.png'), TAKE);
          assert.equal(await waysOf(who, url), EVERY_WAY, 'before that');
          withholdTake(who, true, [TAKE], 'withheld');
          assert.equal(await waysOf(who, url), 0);
          letGo(who);
          assert.equal(await waysOf(who, url), EVERY_WAY);
        });

        it('guard: the pass’s job loads the still and the partner’s picture, never the lead’s', async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          await finish(who, await made(who, 'still.png'), await made(who, 'face.png'), TAKE);
          assert.equal(passes.length, 1);
          // Staged under names that say what each is, and by content (as `finish-server.ts` does).
          const loads = Object.values(graphs.get(passes[0]!)!).flatMap(node =>
            (node as { class_type?: string }).class_type === 'LoadImage'
              ? [String(node.inputs?.image)]
              : []
          );
          const bytes = loads.map(name => comfyFiles.get(name)!);
          assert.equal(loads.length, 2);
          assert.ok(bytes.some(each => each.equals(comfyFiles.get('still.png')!)));
          assert.ok(bytes.some(each => each.equals(comfyFiles.get('face.png')!)));
          assert.ok(!bytes.some(each => each.equals(comfyFiles.get(TAKE)!)));
        });
      }
    });
  }
}
