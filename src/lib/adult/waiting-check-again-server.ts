import 'server-only';

import { adultHeldIndexFor } from '../gallery/adult-held-server';
import type { AdultHeldMark } from '../gallery/adult-check';
import { readAdultHeldRegister } from '../sqlite/adult-held';
import { readComfyFileCheck } from '../sqlite/comfy-file-owners';
import { hadNoUsableAnswer, sawNobodyIn } from './untraced-file-check';
import { untracedWaitingAddresses } from './untraced-egress-server';
import { heldForPictureCheckOnly, UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';
import {
  bareAnswerStands,
  gateAskedLately,
  gateKeyOf,
  readGateVerdict,
} from './server-verdict-server';

/**
 * Files one ask starts a check again for, at most: those that waited longest. It counts the files
 * asked about, not the ones they were made from.
 */
const STARTS_MAX = 8;
/** After this many starts with no usable answer, only once an hour. */
const QUICK_TRIES = 3;
const SLOW_RETRY_MS = 60 * 60_000;

/** By content: how often a page's ask started its check, and when last. In memory only. */
const tries = new Map<string, { count: number; at: number }>();
/** By account and content: when this account's ask last had the file read. */
const lastRead = new Map<string, number>();

/** Tests: as after a restart. */
export function resetWaitingCheckTries(): void {
  tries.clear();
  lastRead.clear();
}

/** The check this hold waits for, when it may be asked again now; told without reading the file. */
function dueCheck(mark: Pick<AdultHeldMark, 'id'>, now: number): { id: string; at: number } | null {
  const checkKey = /^untraced:(.+)$/.exec(mark.id)?.[1];
  const fileKey = /(?:^|:)(f:[^:]+)$/.exec(checkKey ?? '')?.[1];
  // Its bytes as they were held: a kept copy's mark doesn't carry them.
  const sha256 = readAdultHeldRegister('').entries[mark.id]?.h;
  if (!checkKey || !fileKey || !sha256) return null;
  const id = `${checkKey}|${sha256}`;
  const known = readComfyFileCheck(checkKey, sha256);
  const gate = readGateVerdict(gateKeyOf(fileKey), sha256);
  // Answered (withheld, nobody seen, bare skin): that stands.
  if (
    known?.state !== 'pending' ||
    !hadNoUsableAnswer(known.reason) ||
    gate?.state === 'withheld' ||
    sawNobodyIn(gate?.why) ||
    bareAnswerStands(gate)
  ) {
    tries.delete(id);
    return null;
  }
  const tried = tries.get(id);
  const slow = tried && tried.count >= QUICK_TRIES && now - tried.at < SLOW_RETRY_MS;
  if (slow || now - known.at < UNTRACED_RETRY_AFTER_MS || gateAskedLately(gate, now)) return null;
  return { id, at: known.at };
}

/**
 * Of the addresses a page asked about: those held only while the server's own picture check waits,
 * whose last try gave no usable answer and is long enough ago, have it started again, as their next
 * way out would. Read as the asking account: someone else's file is not read. Never throws.
 */
export async function startWaitingChecksAgain(
  urls: readonly string[],
  userId: string | null
): Promise<void> {
  try {
    const now = Date.now();
    const index = adultHeldIndexFor(userId);
    const due = new Map<string, { url: string; at: number }>();
    for (const url of urls) {
      if (!heldForPictureCheckOnly(index, { url })) continue;
      for (const mark of index.marks?.({ url }) ?? []) {
        const check = dueCheck(mark, now);
        const reader = `${userId ?? ''}|${check?.id}`;
        if (!check || now - (lastRead.get(reader) ?? -Infinity) < UNTRACED_RETRY_AFTER_MS) continue;
        if (!due.has(check.id)) due.set(check.id, { url, at: check.at });
      }
    }
    const first = [...due].sort(([, a], [, b]) => a.at - b.at).slice(0, STARTS_MAX);
    // Noted before anything is awaited: the page's next ask finds them started.
    for (const [id] of first) lastRead.set(`${userId ?? ''}|${id}`, now);
    for (const [id, { url }] of first) {
      const verdict = (await untracedWaitingAddresses([url], { userId })).get(url);
      if (verdict !== 'unread') tries.set(id, { count: (tries.get(id)?.count ?? 0) + 1, at: now });
    }
  } catch (error) {
    console.error('[adult-check] a waiting check could not be started again:', error);
  }
}
