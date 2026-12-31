import type { Page } from '@playwright/test';
import { SHORT_SCENE_SWITCH_KEYS } from '../../src/lib/day/short-scene-switches';
import { readToolsEdit, withToolsEdit, type ToolsRow } from '../../src/lib/storage/unsaved-tools';

/**
 * Write app KV rows into Dexie so IDB-authoritative keys survive hydrate.
 *
 * Opened at the app's own schema (src/lib/app/db.ts: Dexie version 1 = IndexedDB version 10,
 * `galleryEntries` and `kv`) and the stores created when they are missing. Opening without a
 * version and skipping a missing `kv` store silently dropped the seed whenever the app page
 * before had not finished creating the database — under a parallel run that was most of the
 * time (the habit nudge seed, 8 of 12 repeats).
 */
export async function putAppKv(page: Page, entries: Record<string, unknown>): Promise<void> {
  await page.evaluate(async pairs => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('comfy-prompt-studio-v1', 10);
      request.onerror = () => reject(request.error ?? new Error('idb open failed'));
      request.onblocked = () => reject(new Error('idb open blocked by another connection'));
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('galleryEntries')) {
          const gallery = db.createObjectStore('galleryEntries', { keyPath: 'id' });
          for (const index of [
            'queuedAt',
            'status',
            'favorite',
            'tool',
            'projectId',
            'completedAt',
            'reviewRating',
          ]) {
            gallery.createIndex(index, index);
          }
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv', { keyPath: 'key' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.close();
          reject(new Error('idb kv store missing after open'));
          return;
        }
        const tx = db.transaction('kv', 'readwrite');
        const store = tx.objectStore('kv');
        for (const [key, value] of Object.entries(pairs)) {
          store.put({ key, value });
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error ?? new Error('idb kv put failed'));
      };
    });
  }, entries);
}

/**
 * Changes the stored tool settings as another page would, with no app page open: leaves for a
 * static file, then edits the tools row. A write the page left unfinished is in its unsaved-writes
 * journal (src/lib/storage/browser-storage.ts), which the app replays before it changes anything.
 * An edit of the older row, stamped now, beat that journal: the Short's new link was dropped and
 * the board made a second Short. So the row is edited with a newer journaled edit in it, and that
 * edit leaves the journal.
 */
export async function editStoredTools(
  page: Page,
  edit: (tools: Record<string, Record<string, unknown>>) => void
): Promise<void> {
  await page.goto('/manifest.json');
  const key = 'comfy-prompt-tool-settings-tools-v1';
  type Write = { key: string; value?: ToolsRow; toolsEdit?: unknown };
  const { stored, writes } = await page.evaluate(async key => {
    const writes: Write[] = [];
    for (const name of Object.keys(localStorage).sort()) {
      if (!name.startsWith('castcut-unsaved-writes-v1:')) continue;
      const journal = JSON.parse(localStorage.getItem(name) ?? '{}') as { writes?: Write[] };
      writes.push(...(journal.writes ?? []).filter(write => write.key === key));
      const others = (journal.writes ?? []).filter(write => write.key !== key);
      localStorage.setItem(name, JSON.stringify({ ...journal, writes: others }));
    }
    const stored = await new Promise<ToolsRow>((resolve, reject) => {
      const request = indexedDB.open('comfy-prompt-studio-v1');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const get = db.transaction('kv').objectStore('kv').get(key);
        get.onerror = () => reject(get.error);
        get.onsuccess = () => {
          db.close();
          resolve(get.result.value as ToolsRow);
        };
      };
    });
    return { stored, writes };
  }, key);
  let row = stored;
  const storedAt = stored.updatedAt ?? 0;
  for (const write of writes) {
    const change = readToolsEdit(write.toolsEdit);
    if (change && change.updatedAt >= storedAt) row = withToolsEdit(row, change);
    else if (write.value && (write.value.updatedAt ?? 0) > storedAt) row = write.value;
  }
  edit(row.tools as Record<string, Record<string, unknown>>);
  await putAppKv(page, { [key]: { ...row, updatedAt: Date.now() } });
}

/**
 * Seed settings after auth. Tool slices live in the tools sidecar — writing only
 * `comfy-prompt-tool-settings-v1.tools` loses to an empty IDB sidecar on hydrate.
 */
export async function seedSettingsCache(
  page: Page,
  cache: {
    shared?: Record<string, unknown>;
    tools?: Record<string, unknown>;
    characters?: unknown;
  }
): Promise<void> {
  const updatedAt = Date.now();
  const entries: Record<string, unknown> = {
    'comfy-prompt-tool-settings-v1': {
      shared: cache.shared ?? {},
      tools: {},
      updatedAt,
    },
    'comfy-prompt-tool-settings-tools-v1': {
      tools: withShortSwitchesOnBothSides(cache.tools ?? {}),
      updatedAt,
    },
  };
  if (cache.characters !== undefined) {
    entries['comfy-prompt-characters-v1'] = cache.characters;
  }
  await putAppKv(page, entries);
}

/**
 * Register an init script that writes settings KV before the app hydrates on
 * the next navigation — avoids pagehide flush from the current page overwriting
 * a mid-session putAppKv seed.
 */
/**
 * Short's quality switches live in Scene's settings (settings-parity B2), and Short asks which to
 * keep when the two are used differently. A seed that sets a switch on one side only gets the same
 * value on the other, so a spec sees the ask only when it seeds the two differently on purpose
 * (e2e/short-scene-switches.spec.ts). Seeds that set both are left as they are.
 */
export function withShortSwitchesOnBothSides(
  tools: Record<string, unknown>
): Record<string, unknown> {
  const rec = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const day = rec(tools.day);
  const scene = rec(tools.scene);
  if (!day && !scene) return tools;
  const nextDay = { ...(day ?? {}) };
  const nextScene = { ...(scene ?? {}) };
  let changed = false;
  for (const key of SHORT_SCENE_SWITCH_KEYS) {
    if (key in nextDay && !(key in nextScene)) {
      nextScene[key] = nextDay[key];
      changed = true;
    } else if (key in nextScene && !(key in nextDay)) {
      nextDay[key] = nextScene[key];
      changed = true;
    }
  }
  return changed ? { ...tools, day: nextDay, scene: nextScene } : tools;
}

export async function seedSettingsCacheOnNextLoad(
  page: Page,
  cache: {
    shared?: Record<string, unknown>;
    tools?: Record<string, unknown>;
    characters?: unknown;
    /** ComfyUI's settings (Settings → ComfyUI): e.g. `apiUrl` of a stand-in ComfyUI. */
    comfyUi?: Record<string, unknown>;
    /** Other app kv keys, as stored (e.g. the scripts store `castcut-scene-scripts-v1`). */
    kv?: Record<string, unknown>;
  },
  /** `once`: seed only the tab's first load (a reload keeps what the app saved since). */
  options: { once?: boolean } = {}
): Promise<void> {
  const updatedAt = Date.now();
  const entries: Record<string, unknown> = {
    'comfy-prompt-tool-settings-v1': {
      shared: cache.shared ?? {},
      tools: {},
      updatedAt,
    },
    'comfy-prompt-tool-settings-tools-v1': {
      tools: withShortSwitchesOnBothSides(cache.tools ?? {}),
      updatedAt,
    },
  };
  if (cache.characters !== undefined) {
    entries['comfy-prompt-characters-v1'] = cache.characters;
  }
  if (cache.comfyUi !== undefined) {
    entries['comfyui-settings-v4'] = cache.comfyUi;
  }
  Object.assign(entries, cache.kv ?? {});
  // The init-script write below is async and can lose the race with the app's own hydrate (a
  // localStorage-only seed lost outright). When an app page is already open, also write now
  // from a static same-origin file — no app code is running there, and leaving the app page
  // first means its pagehide settings flush can't land on top of the seed.
  if (/^https?:/.test(page.url())) {
    await page.goto('/manifest.json');
    await putAppKv(page, entries);
  }
  await page.addInitScript(
    async ({ pairs, once }) => {
      if (once) {
        try {
          if (window.sessionStorage.getItem('e2e-settings-seeded')) return;
          window.sessionStorage.setItem('e2e-settings-seeded', '1');
        } catch {
          /* storage unavailable on this page: seed as usual */
        }
      }
      // Each store also keeps a localStorage mirror, and an empty one left by an earlier page load
      // could win over the IndexedDB seed at boot (the Cast or a tool's settings came up empty in
      // about a third of parallel runs). Seed the mirrors too, synchronously, before app code runs.
      const all = pairs as Record<string, unknown>;
      const mirrors: Record<string, unknown> = {
        'comfy-prompt-characters-v1': all['comfy-prompt-characters-v1'],
        'comfy-prompt-tool-settings-tools-v1': all['comfy-prompt-tool-settings-tools-v1'],
        'comfy-prompt-tool-settings-v1': all['comfy-prompt-tool-settings-v1']
          ? {
              ...(all['comfy-prompt-tool-settings-v1'] as Record<string, unknown>),
              tools:
                (all['comfy-prompt-tool-settings-tools-v1'] as { tools?: unknown } | undefined)
                  ?.tools ?? {},
            }
          : undefined,
      };
      for (const [key, value] of Object.entries(mirrors)) {
        if (value === undefined) continue;
        try {
          window.localStorage.setItem(key, JSON.stringify(value));
        } catch {
          /* storage unavailable on this page */
        }
      }
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve();
            return;
          }
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          for (const [key, value] of Object.entries(pairs)) {
            store.put({ key, value });
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error ?? new Error('idb kv put failed'));
        };
      });
    },
    { pairs: entries, once: Boolean(options.once) }
  );
}

/** Replace gallery Dexie rows + localStorage mirror. */
export async function replaceGalleryIdb(
  page: Page,
  entries: Record<string, unknown>[]
): Promise<void> {
  await page.evaluate(async items => {
    try {
      localStorage.setItem('comfyui-gallery-v1', JSON.stringify(items));
    } catch {
      // ignore
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('comfy-prompt-studio-v1');
      request.onerror = () => reject(request.error ?? new Error('idb open failed'));
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('galleryEntries')) {
          db.close();
          resolve();
          return;
        }
        const tx = db.transaction('galleryEntries', 'readwrite');
        const store = tx.objectStore('galleryEntries');
        store.clear();
        for (const entry of items) {
          store.put(entry);
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error ?? new Error('idb gallery put failed'));
      };
    });
    window.dispatchEvent(new Event('comfyui-gallery-updated'));
  }, entries);
}
