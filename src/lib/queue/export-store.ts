import fs from 'node:fs';
import path from 'node:path';
import type { PublicQueueExportConfig, StoredQueueExportConfig } from './export-types';
import { isServerStorageEnabled } from '../storage/server-storage';
import { readKv, writeKv } from '../sqlite/kv';
import { resolvePromptDataDir } from '../prompt/data-paths';

/** Shown when Settings names an export folder outside the data folder. */
export const QUEUE_EXPORT_OUTSIDE_DATA_MESSAGE =
  'Settings can only choose an export folder inside the data folder (PROMPT_DATA_DIR). For a folder anywhere else, set COMFYUI_QUEUE_EXPORT_DIR on the server and restart Castcut.';

/** The real path of `target`, or of its nearest existing parent with the rest appended. */
function realPathOfNearest(target: string): string {
  let existing = target;
  const rest: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try {
    real = fs.realpathSync(existing);
  } catch {
    // keep the resolved path
  }
  return path.join(real, ...rest);
}

/**
 * A Settings export folder: absolute, and inside the data folder (not the data folder itself),
 * symlinks followed — so the page never chooses where on disk the server writes. Anything else
 * comes from COMFYUI_QUEUE_EXPORT_DIR on the server.
 */
export function assertQueueExportDirInDataFolder(raw: string): string {
  const resolved = assertSafeQueueExportDir(raw);
  const dataDir = resolvePromptDataDir();
  const realData = realPathOfNearest(dataDir);
  const realTarget = realPathOfNearest(resolved);
  if (!realTarget.startsWith(`${realData}${path.sep}`)) {
    throw new Error(QUEUE_EXPORT_OUTSIDE_DATA_MESSAGE);
  }
  return resolved;
}

export type { PublicQueueExportConfig, StoredQueueExportConfig } from './export-types';

const BLOCKED_PREFIXES = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/boot',
  '/dev',
  '/proc',
  '/sys',
  '/root',
];

export function assertSafeQueueExportDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Export directory is empty.');
  }
  if (trimmed.includes('\0')) {
    throw new Error('Export directory is invalid.');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('Export directory must be an absolute path.');
  }
  const resolved = path.resolve(trimmed);
  const blocked = BLOCKED_PREFIXES.some(
    prefix => resolved === prefix || resolved.startsWith(`${prefix}${path.sep}`)
  );
  if (blocked) {
    throw new Error('Export directory cannot be a system path.');
  }
  return resolved;
}

export function readStoredQueueExportConfig(): StoredQueueExportConfig | null {
  if (!isServerStorageEnabled()) {
    return null;
  }
  return readKv<StoredQueueExportConfig>('global', 'queue-export');
}

export function writeStoredQueueExportConfig(input: StoredQueueExportConfig): {
  persisted: boolean;
  config: StoredQueueExportConfig;
} {
  const next: StoredQueueExportConfig = { ...readStoredQueueExportConfig(), ...input };
  if (typeof next.dir === 'string' && next.dir.trim()) {
    next.dir = assertQueueExportDirInDataFolder(next.dir);
  } else {
    next.dir = undefined;
  }
  if (!isServerStorageEnabled()) {
    return { persisted: false, config: next };
  }
  writeKv('global', 'queue-export', next);
  return { persisted: true, config: next };
}

export function resolveQueueExportDir(
  stored: StoredQueueExportConfig | null = readStoredQueueExportConfig()
): string | null {
  const envDir = process.env.COMFYUI_QUEUE_EXPORT_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (stored?.enabled === false) {
    return null;
  }
  const overlayDir = stored?.dir?.trim();
  if (!overlayDir) {
    return null;
  }
  // A folder saved by an earlier version outside the data folder is not used (Settings says why).
  return assertQueueExportDirInDataFolder(overlayDir);
}

export function toPublicQueueExportConfig(
  stored: StoredQueueExportConfig | null,
  persisted: boolean
): PublicQueueExportConfig {
  const envDir = process.env.COMFYUI_QUEUE_EXPORT_DIR?.trim() ?? '';
  let resolved = '';
  let refused: string | undefined;
  try {
    resolved = resolveQueueExportDir(stored) ?? '';
  } catch (error) {
    refused = error instanceof Error ? error.message : 'This export folder is not used.';
  }
  return {
    persisted,
    enabled: Boolean(resolved),
    dir: resolved || (refused ? (stored?.dir?.trim() ?? '') : ''),
    envDir,
    envWins: Boolean(envDir),
    ...(refused ? { refused } : {}),
  };
}
