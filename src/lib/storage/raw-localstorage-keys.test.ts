import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * Files that write localStorage directly, and the keys they write. browser-storage.ts must list
 * each key in RAW_LOCALSTORAGE_KEYS (or a prefix), or every load moves it into IndexedDB and the
 * next load puts the first moved value back (the key "keeps resetting").
 *
 * A new file here: list its key in RAW_LOCALSTORAGE_KEYS and below, or use
 * readBrowserValue / writeBrowserValue instead.
 */
const RAW_WRITERS: Record<string, readonly string[]> = {
  // Reads its key only (a spec sets it); its setItem is sessionStorage's.
  'src/components/AutoStorageSyncInit.tsx': ['castcut-e2e-startup-sync'],
  'src/components/character/PlateStanceNudge.tsx': ['plate-stance-nudge-dismissed'],
  'src/components/pose/PoseEditor.tsx': ['castcut-pose-editor-mode-v1'],
  'src/components/play/ServerClipBackfillWatcher.tsx': ['castcut-clip-backfill-lock'],
  'src/components/pose/pose-joint-editor-model.ts': [
    'comfy-pose-editor-backdrop-v1',
    'comfy-pose-editor-start-ghost-v1',
    'comfy-pose-editor-backdrop-opacity-v1',
  ],
  'src/hooks/usePlateCheck.ts': ['plate-check-v1'],
  'src/lib/checks/reference-check-client.ts': ['castcut-reference-checks-v1'],
  // A standalone page opened from disk (#111): its script is in a template string.
  'src/lib/checks/review-sheet.ts': ['castcut-review-sheet:'],
  'src/lib/app/server-notices-client.ts': [
    'castcut-server-notice-seq-v1',
    'castcut-server-notice-said-v1',
  ],
  'src/lib/comfyui/comfy-inventory-auto-sync.ts': ['castcut.comfyInventoryFingerprint.v1'],
  'src/lib/day/run-lock.ts': ['castcut-run-lock-v1'],
  'src/lib/day/run-notice-client.ts': ['castcut-run-end-said:'],
  'src/lib/day/run-patches-client.ts': ['castcut-server-run-seq:'],
  'src/lib/gallery/auto-vision-tags.ts': ['castcut-autotag-after-run-v1'],
  'src/lib/gallery/manage-mode.ts': ['comfy-gallery-manage-v1'],
  'src/lib/gallery/session-state.ts': ['comfy-gallery-session-v1'],
  'src/lib/gallery/stack-view.ts': ['gallery-stacks-v1'],
  'src/lib/pose/library.ts': ['castcut.poseLibrary.v1'],
  'src/lib/pose/outcome-stats.ts': ['castcut.poseOutcomes.device'],
  'src/lib/storage/held-edits.ts': ['castcut-held-edit-keys-v1'],
  'src/lib/storage/reset-pull-first.ts': ['castcut-local-reset-pull-first-v1'],
  'src/lib/storage/sync-status.ts': ['comfy-prompt-sync-status-v1'],
  'src/lib/wardrobe/kit-picker.ts': ['wardrobe-kit-recent-ids'],
};

/** Writes localStorage directly, but only an IndexedDB-only key's sidecar copy (handled apart). */
const SIDECAR_WRITERS = new Set(['src/lib/settings/cache.ts', 'src/lib/storage/browser-storage.ts']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe('raw localStorage keys', () => {
  it('every file that writes localStorage directly has its key listed in browser-storage', async () => {
    const { isRawLocalStorageKey } = await import('./browser-storage');
    const root = process.cwd();
    const writers = sourceFiles(path.join(root, 'src'))
      .map(file => path.relative(root, file).split(path.sep).join('/'))
      .filter(file => {
        const text = readFileSync(path.join(root, file), 'utf8');
        return /localStorage/.test(text) && /\.setItem\(/.test(text);
      })
      .filter(file => !SIDECAR_WRITERS.has(file));
    const unknown = writers.filter(file => !(file in RAW_WRITERS));
    assert.deepEqual(unknown, [], 'writes localStorage directly but is not listed here');
    for (const [file, keys] of Object.entries(RAW_WRITERS)) {
      const text = readFileSync(path.join(root, file), 'utf8');
      for (const key of keys) {
        assert.ok(
          text.includes(`'${key}`) || text.includes(`\`${key}`),
          `${file} no longer names ${key}`
        );
        const probe = key.endsWith(':') ? `${key}x` : key;
        assert.ok(isRawLocalStorageKey(probe), `${key} is missing from RAW_LOCALSTORAGE_KEYS`);
      }
    }
  });
});
