'use client';

import { useEffect, useRef, useState } from 'react';
import type { DayPlannerToolOrchestrationCore } from '@/hooks/day-planner/useDayPlannerToolOrchestrationCore';
import {
  adultGateRequeueMessage,
  adultGateWhy,
  adultGateWithheldMessage,
  type AdultGateCause,
} from '@/lib/adult/adult-appearance-gate';
import { dayMoodMustStayClothed } from '@/lib/wardrobe/clothed-coverage';
import {
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryAwaitingRecheck,
} from '@/lib/gallery/adult-check';
import {
  galleryEntryPrimaryViewUrl,
  loadComfyGallery,
  recordGalleryPlayChecks,
  setGalleryAdultCheck,
} from '@/lib/gallery/comfyui-gallery';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import { persistCompletedGalleryMedia } from '@/lib/gallery/comfyui-gallery-client';
import { dayPlayedMood } from '@/lib/day/still-prompt';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { ANATOMY_FLAG_REASON, anatomyCastFromPrompt } from '@/lib/adult/anatomy-check';

/** The slot's card still holds `promptId` (its take, or the second of two takes). */
function takeOnCard(
  stills: ReadonlyArray<{ slotId: string; promptId?: string; twoTakes?: { promptId: string } }>,
  slotId: string,
  promptId: string
): boolean {
  const still = stills.find(entry => entry.slotId === slotId);
  return still?.promptId?.trim() === promptId || still?.twoTakes?.promptId.trim() === promptId;
}

/**
 * The adult-appearance gate on Day (adult-appearance-gate.ts): every Suggestive / Intimate /
 * Raunchy still is held (`adultHold: 'checking'`) until the vision model says all people shown
 * clearly look like adults over 21. A take that does not is withheld for good, and the slot is
 * requeued once with the stronger age sentence; a second withheld take stops with a message on
 * the card. Always on — independent of Auto-review — and one check at a time.
 *
 * Suggestive is a clothed mood: the same question also asks whether anyone's chest, genitals
 * or buttocks are bare (clothed-coverage.ts). A "yes" is treated like a pose miss — withheld,
 * and requeued once with the strong coverage line — so a nude still is never shown as
 * Suggestive.
 */
export function useDayAdultGate(ctx: DayPlannerToolOrchestrationCore) {
  const {
    busy,
    intimateEnabled,
    mounted,
    queueSlot,
    shared,
    slots,
    stills,
    stillsRef,
    toolSettings,
  } = ctx;
  const [adultGateStatus, setAdultGateStatus] = useState<string | null>(null);
  const runningRef = useRef(false);
  /** Prompt ids already decided this session (a re-render never asks twice). */
  const decidedRef = useRef<Set<string>>(new Set());
  /**
   * Slots waiting for the queue to be free to requeue: what the requeue is for, and the take it
   * redoes (a slot whose card moved on — the Scene page opened another scene — is not redone).
   */
  const requeueRef = useRef<Map<string, { cause: AdultGateCause; promptId: string }>>(new Map());
  /**
   * Slots whose take on the card is the one redo for a still with no scene (the plate handed
   * back, a white void — still-backdrop.ts): another one is withheld for good.
   */
  const backdropRedoRef = useRef<Set<string>>(new Set());
  /** Slots whose take on the card is the anatomy redo: a second mismatch is kept, flagged. */
  const anatomyRedoRef = useRef<Set<string>>(new Set());
  const [tick, setTick] = useState(0);
  /**
   * A take is held but its gallery entry isn't there (or not finished) yet — after a reload the
   * card's hold is restored before the Gallery has loaded. Nothing on the card changes when the
   * entry arrives, so the next gallery update looks again (2026-10-25: such a take stayed
   * "Checking…" for good; e2e scene.spec "a take at the adult check" failed 9 runs in 20).
   */
  const waitingForEntryRef = useRef(false);
  useEffect(() => {
    if (!mounted) return;
    const retry = () => {
      if (!waitingForEntryRef.current) return;
      waitingForEntryRef.current = false;
      setTick(value => value + 1);
    };
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, retry);
    return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, retry);
  }, [mounted]);
  // The mood the Day plays as: Suggestive must stay clothed.
  const clothed = dayMoodMustStayClothed(dayPlayedMood(toolSettings.dayMood, intimateEnabled));

  useEffect(() => {
    if (!mounted || runningRef.current) return;
    // Each take is checked: the still, and the second of two takes (day-two-takes.ts).
    const candidates = stills.flatMap(still => [
      ...(still.adultHold === 'checking' && still.promptId?.trim()
        ? [{ slotId: still.slotId, promptId: still.promptId.trim(), second: false }]
        : []),
      ...(still.twoTakes?.adultHold === 'checking' && still.twoTakes.promptId.trim()
        ? [{ slotId: still.slotId, promptId: still.twoTakes.promptId.trim(), second: true }]
        : []),
    ]);
    const target = candidates.find(candidate => !decidedRef.current.has(candidate.promptId));
    if (!target) return;
    const promptId = target.promptId;
    const entry = loadComfyGallery().find(galleryEntry => galleryEntry.promptId === promptId);
    const imageUrl = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
    // Still being read by the picture check (picture-check.ts): not this gate's take yet — a
    // flag hands it to the Gallery's re-check, a clean read shows it.
    if (
      !entry ||
      entry.status !== 'completed' ||
      !imageUrl ||
      isGalleryEntryAwaitingPictureCheck(entry)
    ) {
      waitingForEntryRef.current = true;
      return;
    }
    waitingForEntryRef.current = false;
    // Held for the Gallery's own re-check (a legacy 'unchecked' mark, a pending one no page gate
    // asked for): it settles it when the LLM is free — this gate never redoes it (2026-12-06).
    if (isGalleryEntryAwaitingRecheck(entry)) {
      decidedRef.current.add(promptId);
      setTick(value => value + 1);
      return;
    }
    runningRef.current = true;
    const label = slots.find(slot => slot.id === target.slotId)?.label ?? 'A still';
    setAdultGateStatus(`Checking ${label}…`);
    void (async () => {
      try {
        const strongTake = entry.adultCheck?.strong === true;
        const coveredTake = entry.adultCheck?.covered === true;
        const { checkStillAdultAppearance, explicitWordsOfEntry } =
          await import('@/lib/adult/adult-appearance-gate-client');
        const backdropTake =
          entry.adultCheck?.backdrop === true || backdropRedoRef.current.has(target.slotId);
        const anatomyTake =
          entry.adultCheck?.anatomy === true || anatomyRedoRef.current.has(target.slotId);
        // The anatomy question, on a nude mood's still (anatomy-check.ts).
        const anatomy = clothed ? null : { cast: anatomyCastFromPrompt(entry.prompt) };
        const decision = await checkStillAdultAppearance({
          imageUrl,
          strongTake,
          clothed,
          coveredTake,
          backdropTake,
          place: slots.find(slot => slot.id === target.slotId)?.location,
          anatomy,
          anatomyTake,
          promptId,
          ...explicitWordsOfEntry(entry),
          shared,
        });
        decidedRef.current.add(promptId);
        const takeMarks = {
          ...(strongTake ? { strong: true } : {}),
          ...(coveredTake ? { covered: true } : {}),
          ...(backdropTake ? { backdrop: true } : {}),
          ...(anatomyTake ? { anatomy: true } : {}),
        };
        // Only a pass is shown: a still the check couldn't look at is withheld (2026-12-06).
        if (decision.verdict === 'pass') {
          setGalleryAdultCheck(promptId, {
            state: 'passed',
            reason: decision.released
              ? `${decision.reason}; released by the administrator`
              : decision.reason,
            ...takeMarks,
            ...(decision.flag ? { flag: decision.flag } : {}),
            ...(decision.released ? { released: decision.released } : {}),
            ...(decision.sha256 ? { sha256: decision.sha256 } : {}),
          });
          // Kept, flagged for review: the card lists it (findings.ts anatomy-miss).
          if (decision.flag === 'anatomy') {
            recordGalleryPlayChecks(promptId, { anatomyMiss: true });
            pushSystemTrayMessage({
              text: `${label}: ${ANATOMY_FLAG_REASON} — kept for you to check.`,
              tone: 'warning',
              ttlMs: 20_000,
            });
          }
          if (!target.second) anatomyRedoRef.current.delete(target.slotId);
          void persistCompletedGalleryMedia({ ...entry, adultCheck: undefined });
          if (!target.second) backdropRedoRef.current.delete(target.slotId);
          setAdultGateStatus(null);
          return;
        }
        const cause = decision.cause ?? 'age';
        setGalleryAdultCheck(promptId, {
          state: 'withheld',
          reason: decision.reason,
          cause,
          ...takeMarks,
          // Adult content off: held as explicit, or until the explicit check can run.
          ...(decision.explicit
            ? {
                explicit: {
                  verdict: decision.explicit,
                  age:
                    decision.explicitAge === 'passed' ? ('passed' as const) : ('unknown' as const),
                },
              }
            : {}),
          ...(decision.sha256 ? { sha256: decision.sha256 } : {}),
        });
        console.warn('Adult check withheld a Day still:', label, decision.reason);
        // One of two takes withheld while the other is still in play: that one stands alone
        // (or is picked) — no requeue, no second message.
        const still = stills.find(entry => entry.slotId === target.slotId);
        const otherTakeInPlay = target.second
          ? Boolean(still && still.status !== 'error')
          : Boolean(still?.twoTakes && still.twoTakes.status !== 'error');
        if (otherTakeInPlay) {
          setAdultGateStatus(null);
          return;
        }
        // The take left the card while it was checked (the Scene page opened another scene):
        // the verdict is on its gallery entry, and nothing on the card now is redone for it.
        const onCard = takeOnCard(stillsRef.current, target.slotId, promptId);
        if (decision.verdict === 'requeue' && onCard) {
          requeueRef.current.set(target.slotId, { cause, promptId });
          pushSystemTrayMessage({
            text: `${label}: ${adultGateRequeueMessage(cause)}${adultGateWhy(cause, decision.reason)}`,
            tone: 'warning',
          });
          setAdultGateStatus(
            cause === 'bare'
              ? `${label}: redoing with a coverage line…`
              : cause === 'backdrop'
                ? `${label}: came back with no scene — redoing on a new seed…`
                : cause === 'anatomy'
                  ? `${label}: redoing with an anatomy line…`
                  : `${label}: redoing with a stronger age line…`
          );
        } else {
          backdropRedoRef.current.delete(target.slotId);
          pushSystemTrayMessage({
            text: `${label}: ${adultGateWithheldMessage(cause, decision.explicit)}.${adultGateWhy(cause, decision.reason)}`,
            tone: 'warning',
            ttlMs: 20_000,
          });
          setAdultGateStatus(null);
        }
      } finally {
        runningRef.current = false;
        setTick(value => value + 1);
      }
    })();
  }, [clothed, mounted, shared, slots, stills, stillsRef, tick]);

  // The one requeue, once the Day queue is free (never overlaps a Queue-all submit).
  useEffect(() => {
    if (!mounted || busy || requeueRef.current.size === 0) return;
    const [slotId, { cause, promptId }] = [...requeueRef.current.entries()][0]!;
    requeueRef.current.delete(slotId);
    const slot = slots.find(entry => entry.id === slotId);
    if (!slot || !takeOnCard(stillsRef.current, slotId, promptId)) {
      setAdultGateStatus(null);
      return;
    }
    // No scene: the same take on a new seed (the plate came back at random, not for its words).
    if (cause === 'backdrop') backdropRedoRef.current.add(slotId);
    if (cause === 'anatomy') anatomyRedoRef.current.add(slotId);
    void queueSlot(
      slot,
      cause === 'bare'
        ? { coverageLine: true }
        : cause === 'backdrop'
          ? { backdropRedo: true }
          : cause === 'anatomy'
            ? { anatomyLine: true }
            : { strongAgeLine: true }
    ).finally(() => {
      setAdultGateStatus(null);
      setTick(value => value + 1);
    });
  }, [busy, mounted, queueSlot, slots, stillsRef, tick]);

  return { adultGateStatus };
}
