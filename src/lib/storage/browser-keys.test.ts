import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/**
 * The browser-key list (browser-keys.json) against what the app does — the parts the text scan in
 * scripts/check-browser-storage-keys.mjs can't see:
 *
 * - the store lists in browser-storage.ts and durable-sync-keys.ts match the list;
 * - round trip: a value written to every `synced` key shows up in what the app pushes to the
 *   server (autoPushStorageDebounced, with fetch captured), except the known sync gaps, each
 *   with a reason;
 * - a few small trees run through the scan, so its failure cases stay failures.
 */

type KeyEntry = {
  key?: string;
  prefix?: string;
  store: 'kv' | 'idb' | 'local' | 'session' | 'cookie';
  class: 'synced' | 'view' | 'cache' | 'device' | 'tab' | 'legacy';
  syncs: string;
  owner: string;
  why: string;
};
type KeyList = { knownSyncGaps: { key: string; reason: string }[]; keys: KeyEntry[] };

const ROOT = process.cwd();
const LIST: KeyList = JSON.parse(
  readFileSync(path.join(ROOT, 'src/lib/storage/browser-keys.json'), 'utf8')
);
const GAPS = new Set(LIST.knownSyncGaps.map(gap => gap.key));
const SERVER_STORE_RE = /^server store: ([a-z_]+) via (\/api\/[\w/-]+)$/;

const sorted = (values: Iterable<string>) => [...values].sort();

// The scan is plain .mjs outside the TypeScript project (run by `npm run lint`): loaded by path,
// typed here.
const SCRIPT = '../../../scripts/check-browser-storage-keys.mjs';
type Scan = {
  checkBrowserStorageKeys: (
    root: string,
    list: KeyList,
    baseline?: { file: string; reason: string }[],
    storeBaseline?: { file: string; key: string; reason: string }[]
  ) => { problems: string[]; counts: Record<string, number>; total: number };
};
const loadScan = async () => (await import(SCRIPT)) as Scan;

describe('browser-keys.json', () => {
  it('the scan passes on this tree', async () => {
    const scan = await loadScan();
    const { problems } = scan.checkBrowserStorageKeys(ROOT, LIST);
    assert.deepEqual(problems, []);
  });

  it('lists every key on the durable push list as synced, and no other wrapper key', async () => {
    const { DURABLE_BROWSER_SYNC_KEYS } = await import('./durable-sync-keys');
    const { SYNC_STORAGE_NAMESPACES } = await import('./namespaces');
    const viaNamespace = LIST.keys.filter(
      e =>
        e.class === 'synced' &&
        (e.store === 'kv' || e.store === 'idb') &&
        (SYNC_STORAGE_NAMESPACES.includes(e.syncs as never) || GAPS.has(e.key!))
    );
    assert.deepEqual(sorted(DURABLE_BROWSER_SYNC_KEYS), sorted(viaNamespace.map(e => e.key!)));
  });

  it('lists the IndexedDB-only keys as store "idb", and the raw localStorage keys as "local"', async () => {
    const { IDB_ONLY_KEYS, RAW_LOCALSTORAGE_KEYS, isRawLocalStorageKey } = await import(
      './browser-storage'
    );
    assert.deepEqual(
      sorted(IDB_ONLY_KEYS),
      sorted(LIST.keys.filter(e => e.store === 'idb').map(e => e.key!))
    );
    // browser-storage.ts's own journal and the read-only legacy flag are not raw writers' keys.
    const local = LIST.keys.filter(
      e => e.store === 'local' && e.owner !== 'src/lib/storage/browser-storage.ts' && e.class !== 'legacy'
    );
    assert.deepEqual(
      sorted(RAW_LOCALSTORAGE_KEYS),
      sorted(local.filter(e => e.key).map(e => e.key!))
    );
    for (const e of local.filter(entry => entry.prefix)) {
      assert.ok(isRawLocalStorageKey(`${e.prefix}x`), `${e.prefix} is not a raw localStorage prefix`);
    }
  });

  it('names a real namespace or server store for every synced key', async () => {
    const { SYNC_STORAGE_NAMESPACES } = await import('./namespaces');
    for (const e of LIST.keys.filter(entry => entry.class === 'synced')) {
      if (GAPS.has(e.key!)) continue;
      if (SYNC_STORAGE_NAMESPACES.includes(e.syncs as never)) continue;
      const own = SERVER_STORE_RE.exec(e.syncs);
      assert.ok(own, `${e.key}: syncs "${e.syncs}" is neither a sync namespace nor a server store`);
      const [, table, route] = own;
      assert.ok(
        existsSync(path.join(ROOT, 'src/app', route.replace(/^\//, ''), 'route.ts')),
        `${e.key}: no route ${route}`
      );
      assert.match(
        readFileSync(path.join(ROOT, 'src/lib/sqlite/studio-db.ts'), 'utf8'),
        new RegExp(`\\b${table}\\b`),
        `${e.key}: no ${table} table in studio-db.ts`
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Round trip: write each synced key, run the app's push, find the value in what was sent.

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

/** Values to try for a key, most specific first; the marker must come back in the push. */
function candidates(marker: string): unknown[] {
  const record = {
    id: marker,
    name: marker,
    label: marker,
    title: marker,
    key: marker,
    value: marker,
    text: marker,
    prompt: marker,
    url: marker,
    href: marker,
    route: marker,
    path: marker,
    token: marker,
    origin: marker,
    message: marker,
    characterId: marker,
    createdAt: 1,
    savedAt: 1,
    updatedAt: 1,
    at: 1,
    score: 1,
  };
  return [
    marker,
    [marker],
    [record],
    record,
    { [marker]: true },
    { [marker]: record },
    { version: 1, items: [record], entries: [record], records: [record], list: [record] },
  ];
}

/**
 * Keys whose stored shape the generic candidates above don't meet: one valid value each, with the
 * marker in a field the push keeps. `with` writes keys the read also needs (the settings
 * sidecars are only read beside a main settings blob), fresh each time.
 */
const now = Date.now();
const FIXTURES: Record<
  string,
  { values: (marker: string) => unknown[]; with?: () => Record<string, unknown> }
> = {};
const withSettingsBlob = () => ({ 'comfy-prompt-tool-settings-v1': { shared: {}, tools: {} } });
const point = { x: 0.5, y: 0.5 };
Object.assign(FIXTURES, {
  'comfy-prompt-tool-settings-v1': { values: (m: string) => [{ shared: { [m]: m }, tools: {} }] },
  'comfy-prompt-tool-settings-tools-v1': {
    values: (m: string) => [{ tools: { day: { [m]: m } }, updatedAt: now }],
    with: withSettingsBlob,
  },
  'comfy-prompt-tool-settings-plugins-v1': {
    values: (m: string) => [{ installedPlugins: [{ id: m, name: m }], updatedAt: now }],
    with: withSettingsBlob,
  },
  'comfy-prompt-tool-settings-maps-v1': {
    values: (m: string) => [{ modelCheckpointMap: { [m]: m }, updatedAt: now }],
    with: withSettingsBlob,
  },
  'comfy-use-system-workflows-v1': { values: () => ['0', '1'], with: withSettingsBlob },
  'comfy-session-lora-prefs-v1': {
    values: (m: string) => [{ sessionActiveLoraIdsByModel: { qwen: [m] } }],
    with: withSettingsBlob,
  },
  'comfy-prompt-characters-v1': {
    values: (m: string) => [{ version: 1, characters: [{ id: m, name: m }] }],
  },
  'castcut-trash-v1': {
    values: (m: string) => [[{ id: m, kind: 'scene-take', at: now, sceneId: m, take: { id: m } }]],
  },
  'comfy-continuity-decisions-v1': {
    values: (m: string) => [[{ id: m, decision: 'dismissed', at: now }]],
  },
  'comfy-my-poses-v1': {
    values: (m: string) => [[{ id: m, name: m, pose: { aspect: 0.75, people: [[point]] } }]],
  },
  'footwear-saved': { values: (m: string) => [[{ id: m, imageFilename: m, savedAt: now }]] },
  'comfyui-workflow-files-trash-v1': {
    values: (m: string) => [[{ file: { id: m, name: m }, deletedAt: now }]],
  },
  'comfy-pose-outcomes-v1': { values: (m: string) => [{ devices: { [m]: { seq: 1, cells: {} } } }] },
  'comfy-prompt-session-recipes-v1': {
    values: (m: string) => [[{ id: m, label: m, savedAt: now, shared: { model: 'qwen' } }]],
  },
  'comfy-prompt-user-nsfw-presets-v1': {
    values: (m: string) => [[{ id: m, label: m, hints: m, createdAt: now }]],
  },
  'comfy-prompt-nsfw-preset-prefs-v1': { values: (m: string) => [{ favoriteIds: [m], recentIds: [m] }] },
  'comfyui-gallery-view-v1': { values: () => [{ sort: 'rating-desc' }, { sort: 'tool-asc' }] },
  'comfy-gallery-lightbox-ui-v1': { values: () => [{ tutorialSeen: true }] },
  'comfy-plugin-origin-allowlist-v1': { values: (m: string) => [[`https://${m}.example`]] },
  'comfy-tool-context-memory-v1': {
    values: (m: string) => [{ day: { selectedWorkflowFileId: m } }],
  },
  'comfy-last-tool-draft-v1': {
    values: (m: string) => [{ toolKey: 'day', label: m, href: '/day', preview: m, updatedAt: now }],
  },
  'comfy-local-observability-v1': { values: () => [{ firstQueueSuccess: 7 }] },
  'fitting-saved-garments': { values: (m: string) => [[{ id: m, imageFilename: m, savedAt: now }]] },
  'dress-plates': { values: (m: string) => [[{ key: m, filename: m, at: now }]] },
  'comfy-my-pose-packs-v1': { values: (m: string) => [[{ id: m, name: m, entries: [{ layout: m }] }]] },
  'day-templates': { values: (m: string) => [[{ id: m, name: m, slots: [{ id: m }] }]] },
  'play-campaign-v1': { values: (m: string) => [{ version: 1, characterId: m, updatedAt: now }] },
  'comfy-play-metrics-v1': { values: () => [{ version: 1, firstFilmCutAt: 1234 }] },
  // A season as Short saves it, so the test notices when seasons start to reach the server.
  'play-series-v1': {
    values: (m: string) => [{ version: 1, series: [{ id: m, characterId: m, title: m, createdAt: now }] }],
  },
  'castcut.poseLibrary.v1': {
    values: (m: string) => [[{ id: m, key: m, aspect: 0.75, people: [[point]] }]],
  },
});

/** Values for keys that hold a flag or a choice: the push must change, as the marker can't show. */
const SCALARS: unknown[] = [
  true,
  false,
  1,
  42,
  '1',
  'dark',
  'light',
  'studio',
  'full',
  'compact',
  'off',
  'high',
  '/scene',
  '/gallery',
];

describe('round trip: every synced key reaches the server', () => {
  const sent: { namespace: string; data: unknown }[] = [];
  let pushNow: () => Promise<string>;
  let write: (entry: KeyEntry, value: unknown) => void;
  let clear: (entry: KeyEntry) => void;

  before(async () => {
    // Import first, with no window: appDb (Dexie) stays null, as in every other unit test.
    const storage = await import('./browser-storage');
    const auto = await import('./auto-storage-sync');
    const sync = await import('./sync');
    const pushFlush = await import('../settings/push-flush');
    // Play's studio-extras section, registered the way the app registers it.
    await import('../play/features');
    const { starterFigure } = await import('../director/poses');
    FIXTURES['castcut-directions-v2'] = {
      values: (m: string) => [
        [
          {
            id: m,
            castId: m,
            name: m,
            direction: { beats: [{ kind: 'pose', figure: starterFigure('stand', 'female') }] },
          },
        ],
      ],
    };

    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const win = Object.assign(new EventTarget(), {
      localStorage: local,
      sessionStorage: session,
      location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' },
      setTimeout: () => 0,
      clearTimeout: () => {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: session });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async (url: string, init?: { body?: string }) => {
        if (String(url).startsWith('/api/health'))
          return new Response(JSON.stringify({ storage: { enabled: true } }));
        if (String(url).startsWith('/api/storage') && init?.body) {
          sent.push(JSON.parse(init.body));
          return new Response('{}');
        }
        if (String(url).startsWith('/api/storage')) return new Response('{"data":null}');
        return new Response('{}', { status: 404 });
      },
    });
    storage.resetBrowserStorageCache();
    pushFlush.markSettingsSyncedWithServer();

    pushNow = async () => {
      sent.length = 0;
      sync.resetServerStorageFingerprints();
      await auto.autoPushStorageDebounced();
      return JSON.stringify(
        sent.map(({ namespace, data }) =>
          namespace === 'studio-extras' ? { ...(data as object), updatedAt: 0 } : data
        )
      );
    };
    write = (entry, value) =>
      storage.withSuppressedDurableSyncPush(() => {
        if (entry.store === 'local') local.setItem(entry.key!, JSON.stringify(value));
        else storage.writeBrowserValue(entry.key!, value);
      });
    clear = entry =>
      storage.withSuppressedDurableSyncPush(() => {
        if (entry.store === 'local') local.removeItem(entry.key!);
        else storage.removeBrowserKey(entry.key!);
      });
  });

  // The stubs stay in place: a push the app schedules on its own may still land after the last
  // test (each test file runs in its own process).

  it('pushes all five namespaces', async () => {
    await pushNow();
    assert.deepEqual(
      sorted(sent.map(s => s.namespace)),
      sorted(['settings-cache', 'studio-extras', 'gallery-deleted-ids', 'prompt-history', 'comfy-gallery'])
    );
  });

  it('a value written to each synced key shows up in the push', async () => {
    // Every synced key but the two with a server store of their own (their browser key is a
    // cache of the server rows, checked above).
    const synced = LIST.keys.filter(e => e.class === 'synced' && !SERVER_STORE_RE.test(e.syncs));
    const missing: string[] = [];
    const gapsThatSync: string[] = [];
    for (const entry of synced) {
      const fixture = FIXTURES[entry.key!];
      const context = () => {
        for (const [key, value] of Object.entries(fixture?.with?.() ?? {}))
          write({ ...entry, key, store: 'kv' }, value);
      };
      const clearContext = () => {
        for (const key of Object.keys(fixture?.with?.() ?? {})) clear({ ...entry, key, store: 'kv' });
      };
      context();
      const baseline = await pushNow();
      const marker = `bk-${entry.key}-marker`;
      let reached = false;
      for (const value of [...(fixture?.values(marker) ?? []), ...candidates(marker)]) {
        context();
        write(entry, value);
        // A collector may throw on a shape it doesn't expect: that value did not reach it.
        const pushed = await pushNow().catch(() => '');
        clear(entry);
        if (pushed.includes(marker)) {
          reached = true;
          break;
        }
      }
      for (const value of reached ? [] : [...(fixture?.values(marker) ?? []), ...SCALARS]) {
        context();
        write(entry, value);
        const pushed = await pushNow().catch(() => baseline);
        clear(entry);
        if (pushed !== baseline) {
          reached = true;
          break;
        }
      }
      clearContext();
      if (GAPS.has(entry.key!)) {
        if (reached) gapsThatSync.push(entry.key!);
      } else if (!reached) {
        missing.push(`${entry.key} (${entry.syncs})`);
      }
    }
    assert.deepEqual(missing, [], 'synced keys whose value never reaches the server');
    assert.deepEqual(
      gapsThatSync,
      [],
      'known sync gaps that now reach the server: remove them from knownSyncGaps'
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The scan's failure cases, on small trees.

describe('check-browser-storage-keys on small trees', () => {
  let dir = '';
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  const entry = (over: Partial<KeyEntry>): KeyEntry => ({
    key: 'a-key',
    store: 'kv',
    class: 'view',
    syncs: 'no: view preference for this device',
    owner: 'src/a.ts',
    why: 'a test key',
    ...over,
  });
  const run = async (keys: KeyEntry[], gaps: KeyList['knownSyncGaps'] = []) => {
    const scan = await loadScan();
    return scan.checkBrowserStorageKeys(dir, { keys, knownSyncGaps: gaps }, [], []).problems;
  };

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'castcut-browser-keys-scan-'));
    put(
      'src/keys.ts',
      "export const SHARED_KEY = 'shared-key';\nexport const PREFIX = 'run-seq:';\n"
    );
    put(
      'src/a.ts',
      [
        "import { readBrowserValue, writeBrowserValue } from './storage';",
        "import { SHARED_KEY, PREFIX } from './keys';",
        "const KEY = 'a-key';",
        'const seqKey = (id: string) => `${PREFIX}${id}`;',
        'export function f(id: string) {',
        '  writeBrowserValue(KEY, 1);',
        '  readBrowserValue(SHARED_KEY);',
        '  window.localStorage.setItem(seqKey(id), "1");',
        "  window.sessionStorage.getItem('tab-key');",
        '}',
      ].join('\n')
    );
    put('src/storage.ts', 'export function readBrowserValue(key: string) {}\n');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const listed = () => [
    entry({}),
    entry({ key: 'shared-key', owner: 'src/keys.ts' }),
    entry({ key: undefined, prefix: 'run-seq:', store: 'local', class: 'device', syncs: 'no: x', owner: 'src/keys.ts' }),
    entry({ key: 'tab-key', store: 'session', class: 'tab', syncs: 'no: x' }),
  ];

  it('passes when every key is listed', async () => {
    assert.deepEqual(await run(listed()), []);
  });

  it('fails on a key that is not listed, including one imported from another file', async () => {
    const problems = await run(listed().filter(e => e.key !== 'shared-key'));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /src\/a\.ts:7: kv\/idb key "shared-key" is not in/);
  });

  it('fails on a key family built by a helper when its prefix is not listed', async () => {
    const problems = await run(listed().filter(e => e.prefix !== 'run-seq:'));
    assert.match(problems.join('\n'), /local key "run-seq:…" is not in/);
  });

  it('fails on a stale entry and on a write to a legacy key', async () => {
    const problems = await run([
      ...listed().map(e => (e.key === 'a-key' ? { ...e, class: 'legacy' as const, syncs: 'no: moved' } : e)),
      entry({ key: 'gone-key' }),
    ]);
    assert.match(problems.join('\n'), /stale list entry: src\/a\.ts no longer names gone-key/);
    assert.match(problems.join('\n'), /writes legacy key "a-key"/);
  });

  it('fails on a key it cannot resolve, and on a malformed entry', async () => {
    put('src/b.ts', "export function g(k: string) { readBrowserValue(k); }\nconst X = 'synced-key';\n");
    try {
      const problems = await run([
        ...listed(),
        entry({ key: 'synced-key', owner: 'src/b.ts', class: 'synced', syncs: 'no: oops' }),
      ]);
      assert.match(problems.join('\n'), /src\/b\.ts:1: can't tell which key readBrowserValue\(k\) uses/);
      assert.match(problems.join('\n'), /synced-key: a synced key names its namespace/);
    } finally {
      rmSync(path.join(dir, 'src/b.ts'));
    }
  });
});
