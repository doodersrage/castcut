import 'server-only';

/**
 * What /api/adult-check and /api/adult-classify do with a check they ran on a file the server
 * read itself (by its app address — never page-sent bytes): record the result on the content's
 * row and apply the record's decision to that file's holds (adult-check-worker-server.ts
 * settleAdultCheckRef). The page gets the decision back to show; it decides nothing.
 */

import { ageResultOf, settleAdultCheckRef } from './adult-check-worker-server';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { AdultRecordDecision } from './adult-check-record';
import type { NudityRead } from './nudity-classifier';
import {
  enqueueAdultCheck,
  recordAdultAge,
  recordAdultClassifier,
} from '@/lib/sqlite/adult-check-records';
import { adultOwnerScope } from '@/lib/sqlite/adult-held';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

/**
 * The age question was asked about `ref` (read by the server, content `sha256`) for `userId`.
 * `pageLlmOff`: the page has its LLM switched off and nothing was asked — the picture is queued
 * for the server's own check (with the server's LLM), whatever the page's setting.
 */
export function recordRouteAgeCheck(input: {
  userId: string | null;
  ref: string;
  sha256: string;
  vision: AdultGateVisionResult | null;
  pageLlmOff?: boolean;
}): AdultRecordDecision | null {
  // Server storage off: no server register or record — the page's own marks are all there is.
  if (!isServerStorageEnabled()) return null;
  try {
    const owner = adultOwnerScope(input.userId);
    if (input.pageLlmOff || !input.vision) {
      enqueueAdultCheck({ owner, ref: input.ref, need: 'age', used: true });
      return { state: 'pending', reason: 'waiting for the server’s check' };
    }
    recordAdultAge(input.sha256, ageResultOf(input.vision));
    return settleAdultCheckRef({
      owner,
      ref: input.ref,
      sha256: input.sha256,
      need: 'age',
      queueIfPending: true,
    });
  } catch {
    // No studio database (server storage off): the page's own marks are all there is.
    return null;
  }
}

/** The picture check read `ref` (content `sha256`): recorded, and a queued take settled. */
export function recordRouteClassifierRead(input: {
  userId: string | null;
  ref: string;
  sha256: string;
  read: Pick<NudityRead, 'flag' | 'score'>;
}): AdultRecordDecision | null {
  if (!isServerStorageEnabled()) return null;
  try {
    recordAdultClassifier(input.sha256, input.read);
    return settleAdultCheckRef({
      owner: adultOwnerScope(input.userId),
      ref: input.ref,
      sha256: input.sha256,
      need: 'classify',
    });
  } catch {
    return null;
  }
}
