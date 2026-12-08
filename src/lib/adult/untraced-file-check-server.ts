/**
 * Server: the check of a ComfyUI file no one could be traced to (untraced-file-check.ts), started
 * by the file reader (/api/comfyui/view) the first time the file is opened. One read per file and
 * content: the result is kept by file key and sha256 (sqlite/comfy-file-owners.ts
 * comfy_file_checks), and a file waiting for its read is read once. Reads run one at a time in the
 * background; the reader never waits for them.
 *
 * The hold is kept in the shared ('global') adult register under `untraced:<file key>`: every
 * route that sends media out refuses it for every user while it is pending or withheld.
 */

import { adultFileKey } from '@/lib/gallery/adult-check';
import { recordAdultHeldFile } from '@/lib/sqlite/adult-held';
import {
  readComfyFileCheck,
  writeComfyFileCheck,
  type ComfyFileCheckState,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { NudityRead } from './nudity-classifier';
import { nudityClassifierEnabled } from './nudity-classifier';
import { checkUntracedFile, type UntracedFileVerdict } from './untraced-file-check';

/** A read that couldn't run ('unknown': no model, offline) is tried again on an open after this. */
export const UNTRACED_RETRY_AFTER_MS = 10 * 60_000;
/** Files waiting for their read; more are held and read on a later open. */
const QUEUE_MAX = 200;
/** Bytes kept with a waiting file up to this size; a bigger file is fetched again when read. */
const KEEP_BYTES_MAX = 8 * 1024 * 1024;

export type UntracedCheckDeps = {
  classify: (bytes: Uint8Array) => Promise<NudityRead>;
  /** One picture (a data URL) put to the vision model. */
  ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>;
  /** A clip's frames to the gate (null: the bytes are a still). */
  askClip: (
    bytes: Uint8Array,
    frames: readonly number[],
    ask: (imageDataUrl: string) => Promise<AdultGateVisionResult>
  ) => Promise<AdultGateVisionResult | null>;
  passes: (reply: AdultGateVisionResult['reply']) => boolean;
  log: (line: string) => void;
};

let testDeps: Partial<UntracedCheckDeps> | null = null;

/** Tests: stand-ins for the classifier, the vision model and the log. */
export function setUntracedCheckDepsForTests(deps: Partial<UntracedCheckDeps> | null): void {
  testDeps = deps;
  queue.length = 0;
  waiting.clear();
}

async function resolveDeps(): Promise<UntracedCheckDeps> {
  const loaded: Partial<UntracedCheckDeps> = { ...(testDeps ?? {}) };
  if (!loaded.classify) {
    const { classifyPictureBytes } = await import('./nudity-classifier-server');
    loaded.classify = classifyPictureBytes;
  }
  if (!loaded.ask) {
    const { askAdultAppearanceVision } = await import('./adult-appearance-gate-server');
    loaded.ask = imageDataUrl => askAdultAppearanceVision({ imageDataUrl });
  }
  if (!loaded.askClip || !loaded.passes) {
    const gate = await import('./clip-frame-gate-server');
    loaded.askClip ??= (bytes, frames, ask) =>
      gate.askAboutClipFrames(Buffer.from(bytes), [...frames], ask);
    loaded.passes ??= gate.frameReplyPasses;
  }
  loaded.log ??= line => console.info(line);
  return loaded as UntracedCheckDeps;
}

type Waiting = {
  id: string;
  file: Required<ComfyFileRef>;
  fileKey: string;
  sha256: string;
  mime: string;
  load: () => Promise<Uint8Array>;
};

const queue: Waiting[] = [];
const waiting = new Set<string>();
let draining: Promise<void> | null = null;

/** The register's record id of an untraced file. */
export function untracedHoldId(fileKey: string): string {
  return `untraced:${fileKey}`;
}

function hold(
  item: Pick<Waiting, 'file' | 'fileKey'>,
  state: 'pending' | 'withheld' | null,
  sha256: string
) {
  try {
    // '' : the shared register — held for every user's routes out.
    recordAdultHeldFile('', untracedHoldId(item.fileKey), { file: item.file, sha256 }, state);
  } catch {
    // No store: the owner rule still keeps it to the administrator.
  }
}

/**
 * The file was opened and no one could be traced to it: its state now ('pending' until read),
 * and its read queued the first time. `load` gives its bytes (the reader's own, or a fetch).
 */
export function ensureUntracedFileCheck(input: {
  file: ComfyFileRef;
  sha256: string;
  mime?: string;
  load: () => Promise<Uint8Array>;
  now?: number;
}): ComfyFileCheckState {
  // Switched off: nothing reads it and nothing holds it (the owner rule still applies).
  if (!nudityClassifierEnabled()) return 'clear';
  const fileKey = adultFileKey(input.file);
  if (!fileKey || !input.sha256) return 'pending';
  const now = input.now ?? Date.now();
  const id = `${fileKey}|${input.sha256}`;
  let known: ReturnType<typeof readComfyFileCheck> = null;
  try {
    known = readComfyFileCheck(fileKey, input.sha256);
  } catch {
    known = null;
  }
  if (known && known.state !== 'pending') return known.state;
  if (waiting.has(id)) return 'pending';
  if (known && now - known.at < UNTRACED_RETRY_AFTER_MS) return 'pending';
  const file = {
    filename: input.file.filename?.trim() ?? '',
    subfolder: input.file.subfolder?.trim() ?? '',
    type: input.file.type?.trim() || 'output',
  };
  // Held from this moment, before the reader sends a byte.
  hold({ file, fileKey }, 'pending', input.sha256);
  try {
    writeComfyFileCheck(fileKey, input.sha256, 'pending', 'waiting for the picture check', now);
  } catch {
    // read again on the next open
  }
  if (queue.length >= QUEUE_MAX) return 'pending';
  waiting.add(id);
  queue.push({
    id,
    file,
    fileKey,
    sha256: input.sha256,
    mime: input.mime ?? 'image/png',
    load: input.load,
  });
  draining ??= drain().finally(() => {
    draining = null;
  });
  return 'pending';
}

/** Tests: wait until every queued read has run. */
export async function untracedChecksIdle(): Promise<void> {
  while (draining) await draining;
}

async function drain(): Promise<void> {
  const deps = await resolveDeps();
  for (let item = queue.shift(); item; item = queue.shift()) {
    try {
      await runOne(item, deps);
    } catch (error) {
      deps.log(`[file-owner] untraced file check failed: ${String(error)}`);
    } finally {
      waiting.delete(item.id);
    }
  }
}

async function runOne(item: Waiting, deps: UntracedCheckDeps): Promise<UntracedFileVerdict> {
  let bytes: Promise<Uint8Array> | null = null;
  const fileBytes = () => (bytes ??= item.load());
  const verdict = await checkUntracedFile({
    hold: (state, sha256) => hold(item, state, sha256 ?? item.sha256),
    classify: async () => deps.classify(await fileBytes()),
    gate: async frames => {
      const data = await fileBytes();
      const clip = await deps.askClip(data, frames, deps.ask);
      if (clip) return clip;
      return deps.ask(`data:${item.mime};base64,${Buffer.from(data).toString('base64')}`);
    },
    passes: deps.passes,
  });
  try {
    writeComfyFileCheck(item.fileKey, item.sha256, verdict.state, verdict.reason);
  } catch {
    // the hold stands; read again on a later open
  }
  if (verdict.state !== 'clear') {
    deps.log(`[file-owner] an untraced ComfyUI file is ${verdict.state}: ${verdict.reason}`);
  }
  return verdict;
}

/** Bytes to keep with a waiting file (small ones), else null: fetched again when read. */
export function keepableBytes(bytes: Uint8Array): Uint8Array | null {
  return bytes.byteLength <= KEEP_BYTES_MAX ? bytes : null;
}
