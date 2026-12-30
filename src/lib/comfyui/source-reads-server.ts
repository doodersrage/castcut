import { AsyncLocalStorage } from 'node:async_hooks';

import type { ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import type { ComfyReader } from './file-access-server';

/**
 * What one backup or one ZIP has read already to ask about what its files were made from
 * (file-read-server.ts). Many files share a source, and each asks about it: its content is read
 * once, then judged again from its hash each time, so a hold or an answer that comes in between
 * counts. It lives as long as that one piece of work.
 *
 * Only for sources. A file that leaves is always read and judged itself, also when it is another
 * one's source. Remembered: content that was read, and no answer. A file that is gone, another
 * account's or refused is asked about again.
 *
 * A ComfyUI that didn't answer twice in a row counts as not answering for the rest: what depends
 * on it waits, and says so. Any answer starts the count again.
 */
export type SourceRead = {
  sha256: string;
  contentType: string | null;
  modifiedMs: number | null;
};
export type SourceReads = {
  /** By sourceKey. */
  known: Map<string, SourceRead | 'no answer'>;
  /** Times in a row each ComfyUI didn't answer. */
  unanswered: Map<string, number>;
};

const SILENT_AFTER = 2;
const STORE_KEY = Symbol.for('castcut.source-reads');
/** One for the process: each route's bundle has its own copy of this module. */
const store = ((globalThis as Record<symbol, unknown>)[STORE_KEY] ??=
  new AsyncLocalStorage<SourceReads>()) as AsyncLocalStorage<SourceReads>;

const newSourceReads = (): SourceReads => ({ known: new Map(), unanswered: new Map() });

/** `work` with a memory of its own. */
export function withSourceReads<T>(work: () => T): T {
  return store.run(newSourceReads(), work);
}

/** withSourceReads for what is made piece by piece, each piece asked for from elsewhere. */
export async function* streamWithSourceReads<T>(pieces: AsyncGenerator<T>): AsyncGenerator<T> {
  const reads = newSourceReads();
  try {
    for (;;) {
      const next = await store.run(reads, () => pieces.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await store.run(reads, () => pieces.return(undefined));
  }
}

const addressOf = (comfyUrl: string): string => comfyUrl.replace(/\/+$/, '');

/** The memory of the work going on; null: none, and nothing is remembered. */
export const sourceReads = (): SourceReads | null => store.getStore() ?? null;

/** One reader's read of one file on one ComfyUI. */
export function sourceKey(reader: ComfyReader, comfyUrl: string, file: ComfyFileRef): string {
  const who = reader?.kind === 'user' ? ['user', reader.id] : [reader?.kind ?? ''];
  return JSON.stringify([who, addressOf(comfyUrl), file.type, file.subfolder, file.filename]);
}

/** A source whose content was read before, and may go: what it held, in place of its bytes. */
export class SourceMayGo extends Error {
  constructor(readonly sha256: string) {
    super('Read already: only what it held is known.');
    this.name = 'SourceMayGo';
  }
}

/** It didn't answer earlier in this work, so it isn't asked again. */
export class ComfyDidNotAnswer extends Error {
  constructor() {
    super('ComfyUI did not answer.');
    this.name = 'ComfyDidNotAnswer';
  }
}

/** Did this read fail because nothing answered (too slow, no connection, cut off)? */
export function isNoAnswer(error: unknown): boolean {
  if (error instanceof ComfyDidNotAnswer) return true;
  // What fetch and reading a reply's body throw; an error status or an empty file is an answer.
  if (error instanceof TypeError) return true;
  const name = (error as { name?: string } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/** Ask a ComfyUI for a file, its reply's body included, counting whether it answers. */
export async function askComfy<T>(comfyUrl: string, ask: () => Promise<T>): Promise<T> {
  const unanswered = sourceReads()?.unanswered;
  const address = addressOf(comfyUrl);
  try {
    const answer = await ask();
    unanswered?.delete(address);
    return answer;
  } catch (error) {
    if (isNoAnswer(error)) unanswered?.set(address, (unanswered.get(address) ?? 0) + 1);
    else unanswered?.delete(address);
    throw error;
  }
}

/** It didn't answer the last time it was asked in this work. */
export const comfyLastUnanswered = (comfyUrl: string): boolean =>
  (sourceReads()?.unanswered.get(addressOf(comfyUrl)) ?? 0) > 0;

/** It counts as not answering for the rest of this work. */
export const comfySilent = (comfyUrl: string): boolean =>
  (sourceReads()?.unanswered.get(addressOf(comfyUrl)) ?? 0) >= SILENT_AFTER;
