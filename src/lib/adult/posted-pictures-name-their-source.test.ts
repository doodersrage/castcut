/**
 * A picture the page sends to have its subject cut out, or its face found, is copied to ComfyUI: the
 * copy follows the picture the page read it from, named as every upload names it. A name can only
 * add a wait. Sign-in off and on; ComfyUI and the checks are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { COMFY, MODES, comfyFiles, leavesByItself, setUpExits, userOf, view, type Who } from './copies-of-held-harness';

const load = async () => ({
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  gallery: await import('../sqlite/gallery'),
  register: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  ownerCtx: await import('../comfyui/file-owner-server'),
  ready: await import('./picture-check-ready-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let bytes: Buffer;
before(async () => {
  const flat = { width: 64, height: 32, channels: 3 as const, background: '#aa3333' };
  bytes = await sharp({ create: flat }).png().toBuffer();
});
setUpExits();
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  const reply = { answer: 'yes', confidence: 95, people: 1, bare: 'no', youngestAge: 30 };
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async () => ({ available: true, reply }) as never,
    askClip: async () => null,
    log: () => undefined,
  });
  // A ComfyUI that can cut out and find faces, and then takes no job: the copy is there by then.
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (pathname === '/prompt') return new Response('no', { status: 500 });
    if (pathname !== '/object_info/LoadBackgroundRemovalModel') return comfy(input, init);
    const required = { bg_removal_name: [['birefnet.safetensors']] };
    return Response.json({ LoadBackgroundRemovalModel: { input: { required } } });
  }) as typeof fetch;
});

const NAME = 'the-still.png';
const ref = (filename: string, type = 'output') => ({ filename, subfolder: '', type });
const ROUTES = {
  'its subject is cut out': ['isolate-subject', () => import('../../app/api/isolate-subject/route')],
  'its face is found': ['face-locate', () => import('../../app/api/face-locate/route')],
} as const;
type Ask = keyof typeof ROUTES;
/** What each answers here, with no source named: this ComfyUI takes no job. */
const STATUS: Record<Ask, number> = { 'its subject is cut out': 500, 'its face is found': 502 };

/** A still nothing was ever asked about, of a scene of this rating, made from an ordinary picture. */
function still(who: Who, rating: 'suggestive' | 'clean', owner = who.userId ?? '') {
  comfyFiles.set(NAME, bytes);
  comfyFiles.set('source.png', Buffer.from('an ordinary picture'));
  m.owners.recordComfyFileOwner(ref(NAME), owner, 'output', {});
  const promptId = 'job-of-the-still';
  const inputs = { text: 'a room in the evening' };
  const graph = { '1': { class_type: 'CLIPTextEncode', inputs } };
  m.graphs.recordSubmittedGraph({ promptId, graph, scene: { rating } as never });
  m.gallery.upsertGalleryEntries(owner, [
    {
      ...{ id: 'the-still', promptId, prompt: 'a room', status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY, images: [ref(NAME)] },
    } as never,
  ]);
  const key = m.verdicts.gateKeyOf(m.check.adultFileKey(ref('source.png'))!);
  const sha256 = createHash('sha256').update(comfyFiles.get('source.png')!).digest('hex');
  m.verdicts.writeGateVerdict(key, sha256, 'clear', ['bare'], m.verdicts.ORDINARY_WHY);
  m.register.recordAdultHeldDerived(owner || null, { url: view('source.png'), sha256 }, [ref(NAME)]);
}
/** The page sends it: the answer's status, and the copy in ComfyUI. */
async function sent(who: Who, ask: Ask, sourceUrls: string[]) {
  const had = new Set(comfyFiles.keys());
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'plate.png');
  for (const each of sourceUrls) form.append('sourceUrl', each);
  form.append('width', '64');
  form.append('height', '32');
  const [name, route] = ROUTES[ask];
  const { POST } = await route();
  const headers = who.cookie ? { cookie: who.cookie } : undefined;
  const request = new Request(`http://castcut.test/api/${name}`, { method: 'POST', body: form, headers });
  const answer = await m.ownerCtx.runAsComfyOwner(who.userId ?? '', () => POST(request));
  await answer.arrayBuffer();
  const copies = [...comfyFiles.keys()].filter(each => !had.has(each));
  assert.equal(copies.length, 1, 'one copy in ComfyUI');
  return { status: answer.status, copy: copies[0]! };
}
const leaves = async (who: Who, copy: string) => {
  for (let i = 0; i < 2; i += 1) {
    await leavesByItself(who, view(copy, 'input'));
    await m.untraced.untracedChecksIdle();
  }
  return leavesByItself(who, view(copy, 'input'));
};
const ALL = ['page', 'film', 'zip', 'cloud', 'review'];

for (const mode of MODES)
  for (const ask of Object.keys(ROUTES) as Ask[])
    describe(`a picture the page sends: ${ask} (${mode})`, () => {
      it('a still made from an ordinary picture, never asked about: the copy stays', async () => {
        const who = userOf(mode);
        still(who, 'suggestive');
        const { copy } = await sent(who, ask, [view(NAME)]);
        const seen = m.owners.comfyFileContentsSeen(m.check.adultFileKey(ref(NAME))!);
        assert.equal(seen.length, 0, 'never asked about');
        assert.deepEqual(await leavesByItself(who, view(copy, 'input')), [], 'at once');
        await m.untraced.untracedChecksIdle();
        assert.deepEqual(await leaves(who, copy), []);
      });

      it('an ordinary photo: the copy goes', async () => {
        const who = userOf(mode);
        still(who, 'clean');
        const { copy } = await sent(who, ask, [view(NAME)]);
        assert.deepEqual(await leaves(who, copy), ALL);
      });

      for (const [what, urls] of Object.entries({
        'no address': [],
        'one that is none': ['http://[', 'blob:x', '/api/comfyui/view?', 'not an address'],
        'another site’s': ['https://example.com/a.png'],
      }))
        it(`${what}: as without one`, async () => {
          const who = userOf(mode);
          const { status, copy } = await sent(who, ask, urls);
          assert.equal(status, STATUS[ask]);
          assert.deepEqual(await leaves(who, copy), ALL);
        });

      it('its picture can’t be read now: the look isn’t refused, the copy gets the full check and stays', async () => {
        const who = userOf(mode);
        still(who, 'suggestive');
        comfyFiles.delete(NAME);
        const { status, copy } = await sent(who, ask, [view(NAME)]);
        assert.equal(status, STATUS[ask]);
        const key = m.check.adultFileKey(ref(copy, 'input'))!;
        assert.equal(m.register.adultFileKeyNeedsFullCheck(key), true, 'the full check');
        assert.deepEqual(await leaves(who, copy), []);
      });

      it('its picture is withheld: the look isn’t refused, and the copy stays', async () => {
        const who = userOf(mode);
        still(who, 'clean');
        m.register.recordAdultHeldFile(who.userId, 'a-hold', { file: ref(NAME) }, 'withheld');
        m.register.resetAdultHeldRegisterCache();
        const { status, copy } = await sent(who, ask, [view(NAME)]);
        assert.equal(status, STATUS[ask]);
        assert.deepEqual(await leaves(who, copy), []);
      });
    });

describe('another account’s picture is named', () => {
  for (const ask of Object.keys(ROUTES) as Ask[])
    it(`${ask}: as without one`, async () => {
      const who = userOf(MODES.find(mode => userOf(mode).userId)!);
      still(who, 'suggestive', 'someone-else');
      const { copy } = await sent(who, ask, [view(NAME)]);
      assert.deepEqual(await leaves(who, copy), ALL);
    });
});
