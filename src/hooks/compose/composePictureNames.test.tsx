/**
 * Compose with two or more pictures on Qwen-Image 2.1: the pictures are read before the queue and
 * their names added to the person's words (without them the model copies Image 1). The real hook and
 * result section, mounted, over the real route; stand-ins: the vision model, the queue, and the
 * buttons' shells, whose handlers the rows press. Only strings and numbers are asserted on.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/** As much of a page as React needs. */
class FakeNode extends EventTarget {
  nodeType = 1;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = { setProperty() {} };
  nodeName: string;
  tagName: string;
  constructor(name = 'DIV') {
    super();
    this.nodeName = this.tagName = name.toUpperCase();
  }
  get ownerDocument() {
    return document;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  set textContent(_text: string) {
    this.childNodes = [];
  }
  setAttribute() {}
  removeAttribute() {}
  contains() {
    return false;
  }
  appendChild(node: FakeNode) {
    return this.insertBefore(node, null);
  }
  insertBefore(node: FakeNode, next: FakeNode | null) {
    node.parentNode?.removeChild(node);
    const at = next ? this.childNodes.indexOf(next) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node: FakeNode) {
    this.childNodes = this.childNodes.filter(child => child !== node);
    node.parentNode = null;
    return node;
  }
}

const TURBO = 'qwen-image-2.1-edit-turbo-8';
const SEEN: Record<string, object> = {
  woman: {
    people: [{ who: 'woman', hair: 'black hair', clothes: { top: 'red sweater' } }],
    place: 'white kitchen',
  },
  man: {
    people: [{ who: 'man', looks: 'white beard', clothes: { outer: 'green rain jacket' } }],
    place: 'sandy beach',
  },
  'cut-out': {
    people: [{ who: 'woman', hair: 'black hair', clothes: { top: 'red sweater' } }],
    place: 'plain white background',
  },
  boy: { people: [{ who: 'boy', clothes: { top: 'yellow shirt' } }], place: 'park' },
};
const WORDS = 'Keep the person from Image 1. Replace the clothes with the outfit from Image 2.';
const PEOPLE = 'Keep the pose from Image 1. Replace the person with the person from Image 2.';
const NAMED = `${WORDS} Replace the red sweater with the clothes from Image 2: the green rain jacket.`;

type Options = { anotherPictureLeads?: boolean; inputImages?: unknown[] };
type Sent = { by: string; prompt: string; options: Options };
let sent: Sent[] = [];
let reads: string[] = [];
let visionFails = '';
let holdVision: Promise<void> | null = null;
const send = (by: string, prompt: string, options: Options = {}) =>
  void sent.push({ by, prompt, options });
const actions = {
  sendComfyUi: async (prompt: string, _sport: unknown, _id: unknown, options: Options) =>
    send('queue', prompt, options),
  sendSeedVariationBatch: async (prompt: string, _n: number, _s: unknown, options: Options) =>
    send('seeds', prompt, options),
  runExportPipeline: async (prompt: string, _set: unknown, options: Options) =>
    send('pipeline', prompt, options),
  comfyUiStatus: null,
};

type Handlers = Record<string, (() => void) | undefined>;
let desk: Handlers & { output?: string } = {};
let phone: Handlers & { status?: string | null } = {};
let vm: ReturnType<typeof import('./useComposeToolOrchestrationCore').useComposeToolOrchestrationCore> &
  ReturnType<typeof import('./useComposeToolOrchestrationPart2').useComposeToolOrchestrationPart2>;
let settingsCache: typeof import('../../lib/settings/cache');
let createRoot: typeof import('react-dom/client').createRoot;
let root: ReturnType<typeof createRoot> | null = null;
let Page: () => ReturnType<typeof createElement>;
let Note: typeof import('../../components/compose/sections/ComposeNamesNote').ComposeNamesNote;

const settle = (ms = 30) => act(async () => void (await new Promise(done => setTimeout(done, ms))));
const note = () => renderToStaticMarkup(createElement(Note, { note: vm.namesNote }));
const last = () => sent.at(-1)?.prompt ?? '';

async function open(
  tool: Record<string, unknown> = {},
  shared: Record<string, unknown> = {},
  files = ['woman', 'man']
) {
  settingsCache.saveSharedSettings({
    ...settingsCache.DEFAULT_SHARED_SETTINGS,
    model: TURBO,
    ...shared,
  } as never);
  settingsCache.saveToolSettings('imageCompose', {
    ...settingsCache.DEFAULT_IMAGE_COMPOSE_TOOL_CACHE,
    isolateSubject: false,
    instruction: WORDS,
    ...tool,
  } as never);
  root = createRoot(new FakeNode() as never);
  await act(async () => root!.render(createElement(Page)));
  await settle();
  for (const [index, name] of files.entries()) await put(index, name);
}
const put = async (index: number, name: string) => {
  await act(async () => vm.assignFigure(index, new File([name], `${name}.png`, { type: 'image/png' })));
  await settle();
};
const press = async (run: (() => void) | undefined) => {
  await act(async () => run!());
  await settle(60);
};

before(async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const view = Object.assign(new EventTarget(), {
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
    location: { pathname: '/compose', search: '', href: 'http://localhost/compose', origin: 'http://localhost' },
    navigator,
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms).unref(),
    setInterval: (run: () => void, ms?: number) => setInterval(run, ms).unref(),
    clearTimeout,
    clearInterval,
  });
  const doc = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    querySelector: () => null,
    createElement: (name: string) => new FakeNode(name),
    createElementNS: (_ns: string, name: string) => new FakeNode(name),
    createTextNode: () => Object.assign(new FakeNode('#text'), { nodeType: 3 }),
  });
  Object.assign(view, { window: view, document: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: view });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, BroadcastChannel: undefined });
  process.env.LLM_ENABLED = 'true';
  process.env.LLM_VISION_MODEL = 'stand-in';

  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  mock.module('../usePromptResultActions', {
    namedExports: { usePromptResultActions: () => actions },
  });
  mock.module('../useGalleryHandoff', { namedExports: { useGalleryHandoff: () => undefined } });
  mock.module('../../components/LazyEnhancedPromptResult', {
    defaultExport: (props: Handlers) => {
      desk = props;
      return null;
    },
  });
  mock.module('../../components/MobileStickyQueueBar', {
    defaultExport: (props: Handlers) => {
      phone = props;
      return null;
    },
  });
  const isolate = await import('../../lib/edit/isolate-subject');
  const { default: _c, ...isolateNamed } = isolate as typeof isolate & { default?: unknown };
  mock.module('../../lib/edit/isolate-subject', {
    namedExports: {
      ...isolateNamed,
      isolateSubjectOnWhite: async () => new File(['cut-out'], 'cut.png', { type: 'image/png' }),
    },
  });
  // The browser's canvas step: the picture's bytes as they are.
  const still = await import('../../lib/vision/scan-still');
  const { default: _a, ...stillNamed } = still as typeof still & { default?: unknown };
  mock.module('../../lib/vision/scan-still', {
    namedExports: {
      ...stillNamed,
      resolveStillFileForVisionScan: async ({ file }: { file: File }) => file,
      prepareVisionScanImagePayload: async (file: File) => ({
        image: `data:image/png;base64,${Buffer.from(await file.text()).toString('base64')}`,
        mimeType: 'image/png',
      }),
    },
  });
  const client = await import('../../lib/llm/client');
  const { default: _b, ...clientNamed } = client as typeof client & { default?: unknown };
  mock.module('../../lib/llm/client', {
    namedExports: {
      ...clientNamed,
      visionCompletion: async ({ imageDataUrl }: { imageDataUrl: string }) => {
        const name = Buffer.from(imageDataUrl.split(',')[1]!, 'base64').toString();
        reads.push(name);
        await holdVision;
        if (visionFails) throw new Error(visionFails);
        return JSON.stringify(SEEN[name]);
      },
      chatCompletion: async () => {
        throw new Error('no text model');
      },
    },
  });
  const { POST } = await import('../../app/api/compose/transfer-scan/route');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    String(input) === '/api/compose/transfer-scan'
      ? POST(new Request('http://localhost/api/compose/transfer-scan', init))
      : Response.json({ data: null })) as typeof fetch;
  settingsCache = await import('../../lib/settings/cache');
  ({ createRoot } = await import('react-dom/client'));
  ({ ComposeNamesNote: Note } = await import('../../components/compose/sections/ComposeNamesNote'));
  const { useComposeToolOrchestration } = await import('../useComposeToolOrchestration');
  const { ComposeToolResultSection } =
    await import('../../components/compose/sections/ComposeToolResultSection');
  Page = function ComposeRows() {
    vm = useComposeToolOrchestration() as never;
    return createElement(ComposeToolResultSection, vm as never);
  };
});
beforeEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  sent = [];
  reads = [];
  visionFails = '';
  holdVision = null;
});
after(async () => {
  await act(async () => root?.unmount());
});

describe('Compose reads the pictures before a transfer is queued (Qwen-Image 2.1)', () => {
  it('queues the person’s own words with what goes and what comes, and shows them', async () => {
    await open();
    await press(desk.onSendComfyUi);
    assert.equal(last(), NAMED);
    assert.deepEqual(reads.sort(), ['man', 'woman']);
    assert.equal(vm.instruction, WORDS);
    assert.equal(desk.output, NAMED);
    assert.ok(note().includes(NAMED));
  });

  it('every way to queue sends the same completed words', async () => {
    await open();
    await press(desk.onSendComfyUi);
    await press(desk.onRunPipeline);
    await press(desk.onQueueSeedBatch);
    await press(phone.onQueue);
    assert.deepEqual(
      sent.map(({ by, prompt }) => [by, prompt === NAMED]),
      [
        ['queue', true],
        ['pipeline', true],
        ['seeds', true],
        ['queue', true],
      ]
    );
    assert.equal(reads.length, 2);
  });

  for (const way of ['onRunPipeline', 'onQueueSeedBatch', 'onQueue'] as const) {
    it(`reads them when ${way} is pressed first, too`, async () => {
      await open();
      await press(way === 'onQueue' ? phone.onQueue : desk[way]);
      assert.equal(last(), NAMED);
    });
  }

  it('a changed picture is read, the others are not read again', async () => {
    await open();
    await press(desk.onSendComfyUi);
    reads = [];
    await put(1, 'boy');
    assert.equal(desk.output, WORDS);
    await press(desk.onSendComfyUi);
    assert.deepEqual(reads, ['boy']);
    assert.equal(
      last(),
      `${WORDS} Replace the red sweater with the clothes from Image 2: the yellow shirt.`
    );
  });

  it('a picture changed after the scan: its instruction is written anew', async () => {
    await open({ instruction: 'at sunset', transferScanRecipe: 'outfit-from-2' });
    await act(async () => vm.scanTransferWithVision());
    await settle();
    await put(1, 'boy');
    await press(desk.onSendComfyUi);
    assert.match(last(), /Image 2: the yellow shirt\. at sunset$/);
    assert.equal(/green rain jacket/.test(last()), false);
    assert.equal(vm.instruction, last());
  });

  it('a picture changed while they are read: the pressed job goes, the box keeps the words', async () => {
    let go = () => {};
    holdVision = new Promise(done => (go = done));
    await open();
    await press(desk.onSendComfyUi);
    await put(1, 'boy');
    go();
    await settle(60);
    assert.equal(last(), NAMED);
    assert.equal(desk.output, WORDS);
    await press(desk.onSendComfyUi);
    assert.equal(
      last(),
      `${WORDS} Replace the red sweater with the clothes from Image 2: the yellow shirt.`
    );
  });

  it('the same while a scan’s instruction is written anew', async () => {
    await open({ instruction: 'at sunset', transferScanRecipe: 'outfit-from-2' });
    await act(async () => vm.scanTransferWithVision());
    await settle();
    const scanned = vm.instruction;
    await put(1, 'boy');
    let go = () => {};
    holdVision = new Promise(done => (go = done));
    await press(desk.onSendComfyUi);
    await put(1, 'cut-out');
    go();
    await settle(60);
    assert.match(last(), /Image 2: the yellow shirt\. at sunset$/);
    assert.equal(vm.instruction, scanned);
    await press(desk.onSendComfyUi);
    assert.match(last(), /Image 2: the red sweater\. at sunset$/);
    assert.equal(/yellow|green/.test(last()), false);
    assert.equal(vm.instruction, last());
  });

  it('changed words are completed again without reading', async () => {
    await open();
    await press(desk.onSendComfyUi);
    await act(async () => vm.setInstruction('Put her in the place from Image 2.'));
    await settle();
    await press(desk.onSendComfyUi);
    assert.equal(reads.length, 2);
    assert.match(last(), /Replace the white kitchen with the place from Image 2: the sandy beach\./);
    assert.equal(sent.at(-1)!.options.anotherPictureLeads, true);
    assert.equal(sent[0]!.options.anotherPictureLeads, undefined);
  });

  it('with Isolate on white (the default): the cut-out is read, and its lead-in stays in front', async () => {
    await open({ isolateSubject: true, instruction: PEOPLE });
    assert.equal(vm.slots[0]!.isolated, true);
    await press(desk.onSendComfyUi);
    assert.deepEqual(reads.sort(), ['cut-out', 'man']);
    assert.equal(
      last(),
      `Image 1 is the subject isolated on a blank white backdrop (pose only). Replace the white; do not keep a studio void. ${PEOPLE} Replace the woman with the man from Image 2: white beard and green rain jacket. The woman is not in the photo.`
    );
  });

  it('what the scan wrote is queued as it is', async () => {
    await open({ instruction: '', transferScanRecipe: 'outfit-from-2' });
    await act(async () => vm.scanTransferWithVision());
    await settle();
    const scanned = vm.instruction;
    assert.match(scanned, /Replace the red sweater with/);
    await press(desk.onSendComfyUi);
    assert.equal(last(), scanned);
    assert.equal(reads.length, 2);
  });

  it('a scan over the person’s own instruction offers it back', async () => {
    await open({ transferScanRecipe: 'background-from-2' });
    await act(async () => vm.scanTransferWithVision());
    await settle();
    assert.match(vm.instruction, /Replace the white kitchen with the place/);
    await act(async () => vm.putWordsBack());
    await settle();
    assert.equal(vm.instruction, WORDS);
  });

  it('says it is reading, and a second press meanwhile queues nothing more', async () => {
    let go = () => {};
    holdVision = new Promise(done => (go = done));
    await open();
    await press(desk.onSendComfyUi);
    assert.match(note(), /Reading your pictures/);
    assert.match(String(phone.status), /Reading your pictures/);
    await press(phone.onQueue);
    assert.equal(sent.length, 0);
    go();
    await settle(60);
    assert.equal(sent.length, 1);
  });

  it('no vision answer: queued as written, and the page says so and what to do', async () => {
    visionFails = 'The vision model is not loaded';
    await open();
    await press(desk.onSendComfyUi);
    assert.equal(last(), WORDS);
    assert.match(note(), /couldn’t read the pictures.*queued as you wrote it.*not loaded.*Settings → LLM/);
  });

  it('a picture whose part is unclear is named on the page', async () => {
    await open({ instruction: 'Make her look like Image 2.' });
    await press(desk.onSendComfyUi);
    assert.equal(last(), 'Make her look like Image 2.');
    assert.match(note(), /couldn’t tell what should come from Image 2/);
  });

  it('an online language model gets the pictures only from the scan button', async () => {
    await open({}, { sessionLlmProvider: 'openrouter', sessionLlmApiKey: 'k' });
    await press(desk.onSendComfyUi);
    assert.equal(last(), WORDS);
    assert.equal(reads.length, 0);
    assert.match(note(), /online language model/);
  });

  it('Modify, one picture and Edit 2511 queue as before', async () => {
    await open({ mode: 'modify', instruction: 'make the sweater blue' });
    const built = desk.output;
    await press(desk.onSendComfyUi);
    assert.equal(last(), built);
    await act(async () => root!.unmount());
    await open({}, { model: 'qwen-image-edit-2511-lightning-8' });
    await press(desk.onSendComfyUi);
    assert.equal(last(), WORDS);
    await act(async () => root!.unmount());
    await open({ instruction: 'make it blue' }, {}, ['woman']);
    await press(desk.onSendComfyUi);
    assert.equal(sent.length, 2, 'a transfer with one picture is refused, as before');
    assert.equal(reads.length, 0);
    assert.equal(note().includes('<p'), false);
  });
});
