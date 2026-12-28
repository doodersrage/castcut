/**
 * The Gallery's own check of a held picture: a Suggestive scene is asked about bare skin too,
 * whether its words say so or only the rating its job was sent with. The real check runs here on a
 * page with no elements, against the real route; ComfyUI and the vision model are stand-ins.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import * as realScan from '../vision/scan-still';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
// (The hashes of the marks are another check's.)
mock.module('../gallery/adult-seal-client', {
  namedExports: { runAdultSealRound: async () => undefined },
});
// (Making a picture smaller needs a browser.)
mock.module('../vision/scan-still', {
  namedExports: {
    ...realScan,
    resolveStillFileForVisionScan: async () => null,
    prepareVisionScanImagePayload: async () => ({
      image: PNG.toString('base64'),
      mimeType: 'image/png',
    }),
  },
});

const COMFY = 'http://127.0.0.1:8188';
const FILE = { filename: 'made.png', subfolder: '', type: 'output' };
const PNG = Buffer.from('\x89PNG made up', 'latin1');
const PLAIN = 'A woman on a sofa at dusk.';
const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'COMFYUI_API_URL',
] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  graphs: await import('../sqlite/submitted-graphs'),
  owners: await import('../sqlite/comfy-file-owners'),
  rows: await import('../sqlite/gallery'),
  media: await import('../gallery/media-store'),
  verdicts: await import('./server-verdict-server'),
  auth: await import('../auth/store'),
  session: await import('../auth/session'),
  check: await import('../../app/api/adult-check/route'),
  gallery: await import('../gallery/comfyui-gallery'),
  storage: await import('../storage/browser-storage'),
});
let m: Awaited<ReturnType<typeof load>>;
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let folder = '';
let cookie = '';
let owner = '';
/** What the vision model was asked: with the bare-skin question or without. */
let asked: boolean[] = [];
/** The page sends the picture's bytes. */
let onlyBytes = false;
let later: { run: () => void; ms?: number }[] = [];

before(async () => {
  const kept = new Map<string, string>();
  const store = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: store,
    sessionStorage: store,
    location: { pathname: '/gallery', search: '', hash: '', href: 'http://localhost/gallery' },
    navigator,
    HTMLIFrameElement: class {},
    setTimeout: (run: () => void, ms?: number) => later.push({ run, ms }),
    setInterval: () => 0,
    clearTimeout: () => undefined,
    clearInterval: () => undefined,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    querySelector: () => null,
    documentElement: { style: {}, dataset: {} },
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  });
  Object.assign(view, { window: view, document: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  ({ createRoot } = await import('react-dom/client'));
  m = await load();
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-recheck-'));
  process.env.PROMPT_DATA_DIR = folder;
  process.env.COMFYUI_API_URL = COMFY;
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  delete process.env.PROMPT_AUTH_ENABLED;
  cookie = '';
  owner = '';
  asked = [];
  onlyBytes = false;
  later = [];
  window.localStorage.clear();
  m.storage.resetBrowserStorageCache();
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  // Everyone is an adult; there is bare skin, said when it is asked.
  m.verdicts.setServerGateAskForTests(async ({ clothed }) => {
    asked.push(clothed);
    const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 32 };
    return { available: true, reply: clothed ? { ...reply, bare: 'yes' } : reply } as never;
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw, 'http://castcut.test');
    if (url.pathname === '/view' || url.pathname === '/api/comfyui/view') {
      return new Response(new Uint8Array(PNG), { headers: { 'content-type': 'image/png' } });
    }
    if (url.pathname !== '/api/adult-check') return Response.json({});
    if (init?.method !== 'POST') return Response.json({ llmFree: true, runGoing: false });
    if (onlyBytes && !JSON.parse(String(init.body)).image) {
      return Response.json({ error: 'too large' }, { status: 400 });
    }
    const headers = { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) };
    return m.check.POST(new Request(url, { method: 'POST', headers, body: init.body }));
  }) as typeof fetch;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  m.verdicts.setServerGateAskForTests(null);
  m.db.closeStudioDb();
  fs.rmSync(folder, { recursive: true, force: true });
});
after(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function signIn() {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.auth.invalidateAuthStoreCache();
  const users = ['admin', 'alice'].map(name =>
    m.auth.upsertUser({
      id: name,
      username: name,
      password: `${name}-password-long-enough`,
      role: name === 'admin' ? 'admin' : 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
    })
  );
  const { id, username, role } = users[1]!;
  cookie = `prompt-studio-session=${m.session.createSessionToken({ userId: id, username, role })}`;
  owner = 'alice';
}

type Take = { text?: string; prompt?: string; rating?: string; kept?: boolean; sent?: boolean };
/** The take as it waits: the server's record of its job, and its row in the Gallery. */
function take({ text = PLAIN, prompt = text, rating, kept, sent = true }: Take) {
  if (sent) {
    m.graphs.recordSubmittedGraph({
      promptId: 'job-1',
      graph: {
        1: { class_type: 'CLIPTextEncode', inputs: { text } },
        3: { class_type: 'KSampler', inputs: { positive: ['1', 0], latent_image: ['4', 0] } },
      },
      scene: { rating },
    });
  }
  m.owners.recordComfyFileOwner(FILE, owner, 'job' as never, sent ? { promptId: 'job-1' } : {});
  const entry = {
    id: 'the-take',
    promptId: 'job-1',
    prompt,
    tool: 'image-prompt',
    comfyUrl: COMFY,
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [FILE],
    adultCheck: { state: 'pending', sweep: true, at: 1 },
  } as unknown as ComfyGalleryEntry;
  if (kept) {
    // Only its kept copy is left, and the server knows the take by its Gallery row.
    entry.durableOriginalPath = m.media.persistGalleryOriginalFile({
      userId: owner || null,
      entryId: entry.id,
      buffer: PNG,
      contentType: 'image/png',
      filename: 'made.png',
    }).relativePath;
    m.rows.upsertGalleryEntries(owner, [entry]);
  }
  m.gallery.saveComfyGallery([entry]);
}
async function look() {
  const { default: Recheck } = await import('../../components/GalleryAdultRecheck');
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document,
  });
  root = createRoot(container as never);
  await act(async () => root!.render(createElement(Recheck)));
  later.find(({ ms }) => ms === 15_000)!.run();
  const mark = () => m.gallery.loadComfyGallery()[0]!.adultCheck;
  for (let i = 0; i < 200 && mark()?.state === 'pending'; i += 1) {
    await new Promise(done => setTimeout(done, 10));
  }
  return { state: mark()?.state, cause: mark()?.cause, asked };
}
/** The picture as a page names it. */
const named = () => ({
  pictureUrl: `/api/comfyui/view?filename=${FILE.filename}&subfolder=&type=output`,
});
const KEPT_IN = { state: 'withheld', cause: 'bare', asked: [true] };
const LET_GO = { state: 'passed', cause: undefined, asked: [false] };

for (const signedIn of [false, true]) {
  describe(`a held picture, sign-in ${signedIn ? 'on' : 'off'}`, () => {
    beforeEach(() => {
      if (signedIn) signIn();
    });
    const ROWS: { name: string; take: Take; so: object }[] = [
      { name: 'a Suggestive scene by its rating alone', take: { rating: 'suggestive' }, so: KEPT_IN },
      {
        name: 'a Suggestive scene by its rating alone, its kept copy',
        take: { rating: 'suggestive', kept: true },
        so: KEPT_IN,
      },
      {
        name: 'a Suggestive scene by the words that were sent',
        take: { text: `MOOD: suggestive heat. ${PLAIN}`, prompt: PLAIN },
        so: KEPT_IN,
      },
      {
        name: 'a Suggestive scene the server has no record of',
        take: { prompt: `MOOD: suggestive heat. ${PLAIN}`, sent: false },
        so: KEPT_IN,
      },
      { name: 'a sultry scene', take: { rating: 'sultry' }, so: LET_GO },
      { name: 'an everyday scene', take: { rating: 'everyday' }, so: LET_GO },
      { name: 'a scene with no rating', take: {}, so: LET_GO },
    ];
    for (const { name, take: made, so } of ROWS) {
      it(name, async () => {
        take(made);
        assert.deepEqual(await look(), so);
      });
    }
    it('the server asks by its own record', async () => {
      take({ rating: 'suggestive' });
      const { pictureUrl } = named();
      for (const said of [{}, { clothed: false }, { image: PNG.toString('base64') }]) {
        // Each as a first ask: an answer that is kept stands.
        m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks').run();
        const response = await fetch('/api/adult-check', {
          method: 'POST',
          body: JSON.stringify({ pictureUrl, ...said }),
        });
        assert.equal((await response.json()).clothed, true);
      }
      assert.deepEqual(asked, [true, true, true]);
    });
    it('sent as bytes: the page still names the picture', async () => {
      take({ rating: 'suggestive' });
      onlyBytes = true;
      assert.deepEqual(await look(), KEPT_IN);
    });
    it('a variation of a Suggestive scene, as the page registers it, comes to this check', async () => {
      take({ rating: 'suggestive' });
      const { registeredJobAdultCheck } = await import('../gallery/comfyui-gallery-client');
      const mark = registeredJobAdultCheck({
        prompt: PLAIN,
        tool: 'image-prompt',
        mood: 'suggestive',
        derivedKind: 'variation',
      });
      m.gallery.saveComfyGallery([{ ...m.gallery.loadComfyGallery()[0]!, adultCheck: mark }]);
      assert.deepEqual(await look(), KEPT_IN);
    });
    it('two answers about age that differ: it waits, and later rounds ask and say nothing', async () => {
      take({ rating: 'suggestive' });
      m.verdicts.setServerGateAskForTests(async ({ clothed }) => {
        asked.push(clothed);
        const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 32 };
        const no = { answer: 'no', confidence: 90, people: 1, youngestAge: 24, bare: 'no' };
        return { available: true, reply: clothed ? no : reply } as never;
      });
      const tray = await import('../app/system-tray-messages');
      const said = tray.getSystemTrayMessages().length;
      const before = m.gallery.loadComfyGallery()[0]!.adultCheck;
      for (let round = 0; round < 3; round += 1) {
        assert.equal((await look()).state, 'pending');
        assert.deepEqual(asked, [true, false]);
        await act(async () => root?.unmount());
        root = null;
        later = [];
        // The app starts again.
        if (round === 1) m.db.closeStudioDb();
      }
      assert.deepEqual(m.gallery.loadComfyGallery()[0]!.adultCheck, before);
      assert.equal(tray.getSystemTrayMessages().length, said);
      assert.equal(m.verdicts.unsettledContents().size, 1);
    });
    it("a page's own word still makes it stricter", async () => {
      take({ rating: 'sultry' });
      await fetch('/api/adult-check', {
        method: 'POST',
        body: JSON.stringify({ ...named(), clothed: true }),
      });
      assert.deepEqual(asked, [true]);
    });
    it("Story's own check: asked by the record too, and its page decides on age as before", async () => {
      take({ rating: 'suggestive' });
      const { checkStillAdultAppearance } =
        await import('./adult-appearance-gate-client');
      const decision = await checkStillAdultAppearance({
        imageUrl: named().pictureUrl,
        strongTake: false,
        skipBackdrop: true,
      });
      assert.deepEqual([asked, decision.verdict], [[true], 'pass']);
    });
  });
}
