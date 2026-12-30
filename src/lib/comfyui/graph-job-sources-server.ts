/**
 * What a queued job is made from, kept against its prompt id from the graph the server sends (the
 * only point where the graph is known and the page can't change it), so its outputs follow each
 * source's holds when they are recorded (file-owner-server.ts noteComfyJobOutputs →
 * sqlite/adult-held.ts linkAdultJobOutputs). An own upload loaded by a plain LoadImage graph would
 * otherwise make an output with no link to it.
 *
 * Which files: graph-file-access-server.ts graphJobSources (the owner rule's loader list).
 * A source that needs the picture check (an own upload, an untraced file) is read now as its owner
 * reads it in the app: its check starts here, so its hold is there for the output to follow. A
 * graph that loads what the app can't follow (LoadImageFromUrl, an unknown loader), or a source
 * whose read is refused, makes the outputs get the picture check themselves (fail closed). The
 * content hash is taken as the bytes are loaded, before the verdict, so a refused source is linked
 * by its content too. One with neither a hash nor a hold on its address is not sent
 * (JobSourceNotChecked). An upload whose check already answered for the bytes the app wrote is not
 * downloaded again.
 *
 * Server code, but not marked server-only: the ComfyUI client loads it (as file-access-server.ts);
 * the file reader is loaded only when a source needs reading.
 */

import { createHash } from 'node:crypto';
import { ownedFileNeedsPictureCheck } from '@/lib/adult/tool-output-check';
import {
  adultFileLinkedInAny,
  adultFileMadeFrom,
  adultFileNeedsFullCheck,
  adultHeldIndexForUser,
  recordAdultJobSources,
} from '@/lib/sqlite/adult-held';
import { adultFileKey } from '@/lib/gallery/adult-check';
import {
  comfyFileOwners,
  readComfyInputSha,
  readComfyInputVerdict,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import type { ComfyReader } from './file-access-server';
import { adultListOwner, currentComfyOwner } from './file-owner-server';
import { graphJobSources, graphSoundFiles } from './graph-file-access-server';

export type PreparedJobSources = {
  sources: { url: string; sha256?: string }[];
  /** The outputs get the picture check themselves. */
  ownCheck: boolean;
};

/** A source that could not be checked: the job is not sent. */
export class JobSourceNotChecked extends Error {
  constructor(missing = false) {
    super(
      missing
        ? "The job was not sent: this ComfyUI doesn't have the picture it is made from. Add the picture again."
        : "The job was not sent: couldn't check the picture it is made from. Try again."
    );
    this.name = 'JobSourceNotChecked';
  }
}

function viewParams(ref: ComfyFileRef): URLSearchParams {
  return new URLSearchParams({
    filename: ref.filename ?? '',
    subfolder: ref.subfolder ?? '',
    type: ref.type || 'input',
  });
}

/** Does this source get the picture check (no owner, untraced, an own upload…)? Never throws. */
function sourceNeedsPictureCheck(ref: ComfyFileRef): boolean {
  try {
    const rows = comfyFileOwners(ref);
    if (rows.length === 0 || rows.every(row => row.origin === 'untraced')) return true;
    return ownedFileNeedsPictureCheck(ref, rows);
  } catch {
    return true;
  }
}

/**
 * A file whose bytes the app wrote (comfy-input-upload-server.ts) and whose picture check already
 * answered for them: their hash and the verdict, so it isn't downloaded again. Null: read it.
 * Never throws.
 */
function knownVerdict(ref: ComfyFileRef): { sha256: string; state: 'clear' | 'withheld' } | null {
  try {
    const key = adultFileKey(ref);
    // One that needs the full check is judged by its read, not by an earlier picture check.
    if (!key || adultFileNeedsFullCheck(ref)) return null;
    // A ComfyUI file's check is kept under its bare file key (untracedCheckKey with no engine).
    return readComfyInputVerdict(key, key);
  } catch {
    return null;
  }
}

/** The content hash the app recorded when it wrote this input file; null when it has none. */
function writtenHash(ref: ComfyFileRef): string | null {
  try {
    const key = adultFileKey(ref);
    return key ? readComfyInputSha(key) : null;
  } catch {
    return null;
  }
}

/** Is there a hold on this address for the reader? A held list that can't be read is no. */
function addressHeld(reader: ComfyReader, url: string): boolean {
  try {
    return adultHeldIndexForUser(reader?.kind === 'user' ? reader.id : null).held({ url });
  } catch {
    return false;
  }
}

/**
 * Did the server record what this sound was made from (a voice sample cut from a clip:
 * cast-voice/route.ts)? Your own recording or music has no such record. A record that can't be read
 * is yes: following a sound that was made from nothing holds nothing.
 */
export function soundHasSource(reader: ComfyReader, ref: ComfyFileRef, url: string): boolean {
  const owner = reader?.kind === 'user' ? reader.id : null;
  try {
    // Throws when the record can't be read; the other one only says no. It also reads the
    // operator's earlier list.
    return adultFileMadeFrom(owner, url).length > 0 || adultFileLinkedInAny([owner], ref);
  } catch {
    return true;
  }
}

/** Tests: the recorder a queue uses (null: the real one). */
let recorderForTests: typeof recordAdultJobSources | null = null;
export function setJobSourcesRecorderForTests(recorder: typeof recordAdultJobSources | null): void {
  recorderForTests = recorder;
}

/**
 * A graph's sources, before it is sent: each file's address (and content hash when read), and
 * whether its outputs get their own check. Throws JobSourceNotChecked when a source that needs its
 * check gives neither a content hash nor an address that is held: the caller sends nothing.
 */
export async function prepareGraphJobSources(
  graph: unknown,
  options: {
    comfyUrl: string;
    reader: ComfyReader;
    fetchImpl?: typeof fetch;
    /** A clip or picture: it follows a sound it loads as well, when the server made that sound. */
    sounds?: boolean;
  }
): Promise<PreparedJobSources> {
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
    return { sources: [], ownCheck: false };
  }
  const found = graphJobSources(graph as Record<string, unknown>);
  let ownCheck = found.ownCheck;
  const sources: PreparedJobSources['sources'] = [];
  const base = options.comfyUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  for (const ref of found.files) {
    const params = viewParams(ref);
    const url = `/api/comfyui/view?${params.toString()}`;
    if (!sourceNeedsPictureCheck(ref)) {
      sources.push({ url });
      continue;
    }
    // Its check already answered for this content: linked by its hash, not read again.
    const known = knownVerdict(ref);
    if (known) {
      sources.push({ url, sha256: known.sha256 });
      // Withheld: the outputs are also checked themselves, as when it is read.
      if (known.state === 'withheld') ownCheck = true;
      continue;
    }
    const read: { sha256?: string } = {};
    let missing = false;
    try {
      const { readComfyFileFor } = await import('./file-read-server');
      const loaded = await readComfyFileFor(
        options.reader,
        ref,
        { comfyUrl: base, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) },
        async () => {
          const response = await fetchImpl(`${base}/view?${params.toString()}`, {
            signal: AbortSignal.timeout(30_000),
          });
          missing = response.status === 404;
          if (!response.ok) return null;
          const bytes = new Uint8Array(await response.arrayBuffer());
          // Taken before the verdict: a refused read still says what the picture is.
          read.sha256 = createHash('sha256').update(bytes).digest('hex');
          return {
            bytes,
            contentType: response.headers.get('content-type'),
          };
        }
      );
      if (loaded) {
        sources.push({ url, ...read });
        continue;
      }
    } catch {
      // Withheld, or its hold couldn't be written, or ComfyUI didn't answer: below.
    }
    // Refused or not read: linked by its content and its address (their holds are followed), and
    // the outputs are checked themselves, since its own check may not have started.
    const sha256 = read.sha256 ?? writtenHash(ref);
    // Not one only an unknown loader names: it may be no ComfyUI file, and the outputs' own check
    // is what covers it.
    if (!sha256 && !found.guessed?.includes(ref) && !addressHeld(options.reader, url)) {
      throw new JobSourceNotChecked(missing);
    }
    sources.push({ url, ...(sha256 ? { sha256 } : {}) });
    ownCheck = true;
  }
  if (options.sounds) {
    for (const ref of graphSoundFiles(graph as Record<string, unknown>)) {
      const url = `/api/comfyui/view?${viewParams(ref).toString()}`;
      // By its name: a sound has no picture to check.
      if (soundHasSource(options.reader, ref, url)) sources.push({ url });
    }
  }
  return { sources, ownCheck };
}

/**
 * Keep what a job is made from under its prompt id, for `owner` (unset: the work's owner, as
 * noteQueuedComfyJob records it). Called before the graph is sent, under the id the job is sent
 * with. Throws when it can't be kept: the caller then sends nothing.
 */
export async function recordGraphJobSources(
  promptId: string | null | undefined,
  prepared: PreparedJobSources,
  owner?: string | null
): Promise<void> {
  const id = promptId?.trim();
  if (!id || (prepared.sources.length === 0 && !prepared.ownCheck)) return;
  const who = owner !== undefined ? owner : await currentComfyOwner();
  (recorderForTests ?? recordAdultJobSources)(id, adultListOwner(who), prepared.sources, {
    ownCheck: prepared.ownCheck,
  });
}
