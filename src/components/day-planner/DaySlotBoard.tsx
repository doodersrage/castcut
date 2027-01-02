'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import { CardAction } from '@/components/ui/clickables';
import NoteText from '@/components/ui/NoteText';
import { openClipRestyle, type ClipRestyleChoice } from '@/lib/clip/restyle-open';
import { useClipJobProgress } from '@/hooks/useClipJobProgress';
import IdentityMarkChip from '@/components/IdentityMarkChip';
import { DAY_IDENTITY_BARS, identityMark } from '@/lib/character/identity-mark';
import ClipExtendSheet, { type ClipExtendChoice } from '@/components/ClipExtendSheet';
import type { ClipExtendRequest } from '@/lib/clip/extend';
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import { useTakeCastVoice } from '@/hooks/useTakeCastVoice';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import MotionMedia from '@/components/ui/MotionMedia';
import ShotCardMenu, {
  SHOT_CARD_MENU_ITEM_CLASS,
  ShotCardMenuGroup,
} from '@/components/ui/ShotCardMenu';
import StillPromptCheckNote from '@/components/StillPromptCheckNote';
import HeldTakeNote from '@/components/day-planner/HeldTakeNote';
import OpenInComfyButton from '@/components/OpenInComfyButton';
import {
  daySlotBoardCaption,
  daySlotDefaultLabel,
  daySlotTimePhrase,
  daySlotClipProgressState,
  daySlotPlanLabel,
  daySlotProgressState,
  dayStillShownImage,
  type DaySlot,
  type DaySlotId,
  type DaySlotStill,
} from '@/lib/day/planner';
import {
  COMFY_LIVE_PREVIEW_UPDATED_EVENT,
  getComfyLivePreviewUrl,
} from '@/lib/comfyui/live-preview-store';
import { slotQualityBadge, type SlotQualityLedger } from '@/lib/play/slot-quality';
import { clipCheckLabel, type ClipCheck } from '@/lib/clip/quality';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { daySlotJobProgress, type DaySlotJobEntry } from '@/lib/day/slot-progress';
import { getGalleryCache } from '@/lib/gallery/db-store';
import { dayTwoTakesPending, dayTwoTakesReady } from '@/lib/day/two-takes';
import { dayLooksWrongMark } from '@/lib/day/looks-wrong';
import { DayTwoTakesPick } from '@/components/day-planner/DaySameSeedRedo';
import FixAreaSessionChip from '@/components/fix-area/FixAreaSessionChip';
import SlotMediaSheet, { type SlotMediaSheetKind } from '@/components/day-planner/SlotMediaSheet';
import SketchSheet from '@/components/day-planner/SketchSheet';
import dynamic from 'next/dynamic';
import {
  DAY_SLOT_MEDIA_BUSY,
  type DaySlotMediaTool,
} from '@/hooks/day-planner/useDaySlotMediaTools';
import { Button } from '@/components/ui/Button';
import { pickedPostures } from '@/lib/pose/rig3d-posture-points';

// Three.js and the pose body load only when the Director opens.
const DirectorSheet = dynamic(() => import('@/components/director/DirectorSheet'), {
  ssr: false,
});

export type DaySlotBoardProps = {
  slots: DaySlot[];
  stills: DaySlotStill[];
  activeSlotId: DaySlotId;
  busy?: boolean;
  queueBlocked?: boolean;
  compact?: boolean;
  /**
   * More under a card's caption, outside its Edit button (a linked Short: the moment as its
   * scene — lines by speaker, its shots; ShortMomentScene).
   */
  slotFooter?: (slotId: DaySlotId) => ReactNode;
  onSelectSlot: (slotId: DaySlotId) => void;
  /** Open the slot's sheet (Edit on the card, ⋯ → Edit slot, a tap on an unrendered slot). */
  onEditSlot: (slotId: DaySlotId) => void;
  /** A finished still opens full size (the lightbox) on tap. */
  onOpenStill?: (slotId: DaySlotId) => void;
  onRetrySlot?: (slot: DaySlot) => void;
  /**
   * Add voice to a finished silent clip (two-person adult clips render on WAN, without sound).
   * Resolves to an error message, or null when the slot now has the voiced clip.
   */
  onAddVoice?: (slot: DaySlot) => Promise<string | null>;
  /** The slot Day is adding a voice to right now (a tap or the automatic pass). */
  voicingSlotId?: string | null;
  /** "Make it 30 s": the clip grows in chained segments. Resolves to an error, or null. */
  onExtendClip?: (slot: DaySlot, choice?: ClipExtendChoice) => Promise<string | null>;
  /** The slot's clip and scene for the Make it 30 s sheet. */
  extendRequestFor?: (slot: DaySlot) => Omit<ClipExtendRequest, 'direction' | 'beats'> | null;
  /** The slot being made longer, and how far it is. */
  extending?: { slotId: string; note: string } | null;
  /** How a job picked up after a reload ended. */
  extendResult?: { slotId: string; text: string } | null;
  onAnimateSlot?: (slot: DaySlot) => void;
  onRerollSlot?: (slot: DaySlot) => void;
  /** Queue this slot only (an unrendered slot's ⋯ menu). */
  onQueueSlot?: (slot: DaySlot) => void;
  /** Quality-gate outcomes per slot — drives the review badge on each card. */
  qualityLedger?: SlotQualityLedger;
  /** The Cast's name, for the "Looks like …" mark on finished stills. */
  castName?: string;
  /** The Cast's id and who they are, for the Director (saved directions, the body). */
  castId?: string;
  leadNoun?: 'woman' | 'man' | 'person';
  /** "Redo pose misses once" marks by slot id ("Redone for the pose"). */
  poseRedoMarks?: Record<string, string>;
  /** Animate clip checks by slot id (Auto-review). */
  clipChecks?: Record<string, ClipCheck>;
  /** Two takes (intimate stills): the player keeps the first or the second. */
  onPickTwoTake?: (slotId: DaySlotId, keep: 'first' | 'second') => void;
  /** Put a take on its card that waited for its adult check and has passed since. */
  onShowWaitedTake?: (slotId: DaySlotId) => void;
  /** ⋯ → Looks wrong: a bad outcome for the pose, and the slot again on a new seed. */
  onLooksWrong?: (slot: DaySlot) => void;
  /** ⋯ → Fix an area…: paint over what's wrong in the finished still (fix-area.ts). */
  onFixArea?: (slot: DaySlot) => void;
  /**
   * ⋯ → Sharpen & smooth, Make more realistic, Copy moves…, Lip-sync…, Relight… (useDaySlotMediaTools). Each resolves
   * to an error message, or null when the slot has the result.
   */
  mediaTools?: {
    busy: { slotId: string; tool: DaySlotMediaTool } | null;
    finish: (slot: DaySlot) => Promise<string | null>;
    realism: (slot: DaySlot) => Promise<string | null>;
    /** Restyle (the look picked in ClipRestyleHost). */
    restyle?: (slot: DaySlot, choice: ClipRestyleChoice) => Promise<string | null>;
    moves: (
      slot: DaySlot,
      video: Blob,
      options: { motion?: string; keepSound?: boolean; place?: string }
    ) => Promise<string | null>;
    /** Continue the clip with a directed move (the Director on its last frame). */
    continueMoves?: (
      slot: DaySlot,
      video: Blob,
      options: { motion?: string; keepSound?: boolean; place?: string }
    ) => Promise<string | null>;
    lipSync: (slot: DaySlot, audio: Blob, audio2?: Blob | null) => Promise<string | null>;
    dance: (
      slot: DaySlot,
      music: Blob,
      options: { style: string; amplitude: string; start?: number }
    ) => Promise<string | null>;
    relight: (slot: DaySlot, look: string) => Promise<string | null>;
    upscale: (slot: DaySlot) => Promise<string | null>;
    /** Keep a picture drawn in the Sketch sheet as the slot's still. */
    sketch: (slot: DaySlot, url: string) => Promise<string | null>;
  };
  /** Whose clip jobs the cards follow ('day'; Scene's board: 'scene'). */
  clipJobFeature?: string;
};

const MEDIA_DONE: Record<DaySlotMediaTool, string> = {
  finish: 'Done — the clip is sharper and smoother.',
  realism: 'Done — the clip looks more real (the original is in the Gallery).',
  restyle: 'Done — the clip is in its new style (the original is in the Gallery).',
  remove: 'Done — it is gone from the clip (the original is in the Gallery).',
  background: 'Done — the clip has its new background (the original is in the Gallery).',
  motion: 'Done — the still moves along your strokes (the original is in the Gallery).',
  moves: 'Done — the clip now has the copied moves.',
  dance: 'Done — the clip now dances to your song.',
  'lip-sync': 'Done — the clip now says your recording.',
  relight: 'Done — the still has its new light (the original is in the Gallery).',
  sketch: 'Done — the sketched still is shown (the original is in the Gallery).',
  upscale: 'Done — the still is 4K now (the original is in the Gallery).',
};

const NO_GALLERY: ComfyGalleryEntry[] = [];

function subscribeGallery(onChange: () => void): () => void {
  window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
  return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onChange);
}

/**
 * Morning → night board. A card is the still (or its clip, playing in place), the slot's name
 * and beat, its state and check notes, and one ⋯ menu. Tapping a finished still opens it full
 * size; tapping the name, Edit, or a slot with nothing rendered yet opens the slot sheet.
 * In-flight Comfy stills show the live render preview in that time-of-day card.
 */
export default function DaySlotBoard({
  slots,
  stills,
  activeSlotId,
  busy = false,
  queueBlocked = false,
  compact = false,
  slotFooter,
  onSelectSlot,
  onEditSlot,
  onOpenStill,
  onRetrySlot,
  onAnimateSlot,
  onAddVoice,
  voicingSlotId = null,
  onExtendClip,
  extendRequestFor,
  extending = null,
  extendResult = null,
  onRerollSlot,
  onQueueSlot,
  qualityLedger,
  castName,
  castId,
  leadNoun,
  poseRedoMarks,
  clipChecks,
  onPickTwoTake,
  onShowWaitedTake,
  onLooksWrong,
  onFixArea,
  mediaTools,
  clipJobFeature = 'day',
}: DaySlotBoardProps) {
  const [mediaSheet, setMediaSheet] = useState<{ slot: DaySlot; kind: SlotMediaSheetKind } | null>(
    null
  );
  const [mediaNote, setMediaNote] = useState<{ slotId: string; text: string } | null>(null);
  const jobProgress = useClipJobProgress(clipJobFeature);
  const [sketchFor, setSketchFor] = useState<{ slot: DaySlot; stillUrl: string } | null>(null);
  const [directorFor, setDirectorFor] = useState<{
    slot: DaySlot;
    stillUrl: string;
    /** The still is the clip's last frame: the move continues the clip. */
    continuing?: boolean;
  } | null>(null);
  const [continuingFrom, setContinuingFrom] = useState<string | null>(null);
  /** The Director on the clip's last frame, to continue the clip with a directed move. */
  const continueWithDirector = async (slot: DaySlot, clipUrl: string) => {
    setMediaNote(null);
    setContinuingFrom(slot.id);
    try {
      const response = await fetch('/api/clip/frame', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipUrl }),
      });
      const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !data.url) throw new Error(data.error || 'Could not read the clip.');
      setDirectorFor({ slot, stillUrl: data.url, continuing: true });
    } catch (error) {
      setMediaNote({
        slotId: slot.id,
        text: error instanceof Error ? error.message : 'Could not read the clip.',
      });
    } finally {
      setContinuingFrom(null);
    }
  };
  const runMedia = async (
    slot: DaySlot,
    tool: DaySlotMediaTool,
    work: () => Promise<string | null>
  ) => {
    setMediaNote(null);
    const error = await work();
    setMediaNote({ slotId: slot.id, text: error ?? MEDIA_DONE[tool] });
  };
  const voice = useTakeCastVoice();
  const [tapVoicing, setVoicing] = useState<string | null>(null);
  const voicing = tapVoicing ?? voicingSlotId;
  const [voicedNote, setVoicedNote] = useState<{ slotId: string; text: string } | null>(null);
  const [extendNote, setExtendNote] = useState<{ slotId: string; text: string } | null>(null);
  const [extendSheet, setExtendSheet] = useState<DaySlot | null>(null);
  const extendClip = async (slot: DaySlot, choice?: ClipExtendChoice) => {
    if (!onExtendClip) return;
    setExtendNote(null);
    const error = await onExtendClip(slot, choice);
    setExtendNote({ slotId: slot.id, text: error ?? 'Done — the clip is now about 30 seconds.' });
  };
  const addVoice = async (slot: DaySlot) => {
    if (!onAddVoice) return;
    setVoicing(slot.id);
    setVoicedNote(null);
    const error = await onAddVoice(slot);
    setVoicing(null);
    setVoicedNote({
      slotId: slot.id,
      text: error ?? 'Sound added — the clip now has its room sound.',
    });
  };
  const promptKey = useMemo(
    () =>
      stills
        .flatMap(entry => [entry.promptId, entry.clipPromptId])
        .map(id => id?.trim())
        .filter((id): id is string => Boolean(id))
        .join('|'),
    [stills]
  );
  const [liveByPrompt, setLiveByPrompt] = useState<Record<string, string | null>>({});

  useEffect(() => {
    const refresh = () => {
      const next: Record<string, string | null> = {};
      for (const id of promptKey.split('|').filter(Boolean)) {
        next[id] = getComfyLivePreviewUrl(id);
      }
      setLiveByPrompt(next);
    };
    refresh();
    if (typeof window === 'undefined') {
      return;
    }
    window.addEventListener(COMFY_LIVE_PREVIEW_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(COMFY_LIVE_PREVIEW_UPDATED_EVENT, refresh);
  }, [promptKey]);

  // Queue position and sampler progress live on each prompt's gallery entry.
  const gallery = useSyncExternalStore(subscribeGallery, getGalleryCache, () => NO_GALLERY);
  const jobsByPrompt = useMemo(() => {
    const map = new Map<string, DaySlotJobEntry>();
    const wanted = new Set(stills.map(still => still.promptId?.trim()).filter(Boolean));
    if (wanted.size === 0) {
      return map;
    }
    for (const entry of gallery) {
      if (wanted.has(entry.promptId)) {
        map.set(entry.promptId, entry);
      }
    }
    return map;
  }, [gallery, stills]);

  const pad = compact ? 'px-2.5' : 'px-3';
  const mediaClass = compact
    ? 'aspect-video w-full object-cover'
    : 'aspect-[4/3] w-full object-cover';

  const sheetRequest = extendSheet && extendRequestFor ? extendRequestFor(extendSheet) : null;
  return (
    <>
      <ol
        className={
          slots.length === 1
            ? // Scene's board: its one shot, full width.
              'grid grid-cols-1 gap-2'
            : compact
              ? 'grid grid-cols-2 gap-2'
              : // Phones: a swipe row (a card plus a peek of the next) instead of a ~1,200 px
                // column that pushed the plan off the screen. Grid from sm up.
                `max-sm:-mx-1 max-sm:flex max-sm:snap-x max-sm:snap-mandatory max-sm:overflow-x-auto max-sm:px-1 max-sm:pb-1 max-sm:[&>li]:w-[78%] max-sm:[&>li]:shrink-0 max-sm:[&>li]:snap-start ${
                  slots.length === 2
                    ? 'gap-2 sm:grid sm:grid-cols-2'
                    : slots.length === 3 || slots.length === 6
                      ? 'gap-2 sm:grid sm:grid-cols-3'
                      : 'gap-2 sm:grid sm:grid-cols-4'
                }`
        }
        data-testid="day-progress"
        aria-label="Short moments"
      >
        {slots.map(slot => {
          const still = stills.find(entry => entry.slotId === slot.id);
          const state = daySlotProgressState(still);
          const clipState = daySlotClipProgressState(still);
          const stillPromptId = still?.promptId?.trim() || '';
          const clipPromptId = still?.clipPromptId?.trim() || '';
          // An adult still is never previewed live: it waits for the adult-appearance gate.
          const stillLive =
            stillPromptId && state === 'queued' && !still?.adultGated
              ? liveByPrompt[stillPromptId]?.trim() || ''
              : '';
          const clipLive =
            clipPromptId && clipState === 'queued' ? liveByPrompt[clipPromptId]?.trim() || '' : '';
          const doneThumb = state === 'done' ? still?.imageUrl?.trim() || '' : '';
          const showStillLive = Boolean(stillLive);
          const showClipLive = Boolean(clipLive);
          const thumb = doneThumb || stillLive || (!doneThumb && clipLive) || '';
          // A finished clip plays in place of its still, like Story — no scroll to the Day reel.
          const doneClip = clipState === 'done' ? still?.clipUrl?.trim() || '' : '';
          const baseCaption = daySlotBoardCaption(still);
          const planLabel = daySlotPlanLabel(slot, compact ? 72 : 96);
          const planEmpty = !slot.location?.trim() || !slot.sceneHints?.trim();
          // Queue position / render % from the still's gallery entry instead of a flat "Queueing…".
          const job = daySlotJobProgress({
            stillStatus: still?.status,
            entry: stillPromptId ? jobsByPrompt.get(stillPromptId) : null,
            livePreview: showStillLive,
          });
          const label = job ? baseCaption.replace('Queueing…', job.label) : baseCaption;
          const selected = activeSlotId === slot.id;
          const openable = Boolean(doneThumb) && Boolean(onOpenStill);
          const canAnimate =
            state === 'done' && clipState === 'idle' && Boolean(onAnimateSlot) && !queueBlocked;
          const canRequeue =
            Boolean(doneThumb) && Boolean(onRetrySlot) && !queueBlocked && state === 'done';
          const canQueue = state === 'idle' && Boolean(onQueueSlot) && !queueBlocked;
          const reviewBadge = qualityLedger ? slotQualityBadge(qualityLedger, slot.id) : null;
          // Does the shown still look like the Cast (its measured face match)?
          const identity =
            state === 'done' && stillPromptId
              ? identityMark(
                  jobsByPrompt.get(stillPromptId)?.playChecks?.face,
                  DAY_IDENTITY_BARS,
                  castName
                )
              : null;
          const poseRedoMark = poseRedoMarks?.[slot.id];
          const looksWrongMark = dayLooksWrongMark(still);
          const clipCheck = clipChecks?.[slot.id];
          const clipNote = clipCheckLabel(clipCheck);
          const edit = () => {
            onSelectSlot(slot.id);
            onEditSlot(slot.id);
          };
          // Two takes landed: both side by side, the player keeps one (day-two-takes.ts).
          const twoTakesPick =
            still && onPickTwoTake && dayTwoTakesPending(still) && dayTwoTakesReady(still);

          // The still is finished and shown: the tools that work on the picture itself.
          const stillTools = Boolean(doneThumb) && state === 'done' && !still?.adultHold;
          // Grouped in the order a shot is worked on: redo it, touch up the still, make it move,
          // finish the clip. A group with nothing to show is left out.
          const menu = (
            <ShotCardMenu label={slot.label} testId={`day-progress-menu-${slot.id}`}>
              <ShotCardMenuGroup>
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  data-testid={`day-progress-menu-edit-${slot.id}`}
                  onClick={edit}
                >
                  Edit {UI_LABELS.shortCard}
                </button>
                {openable ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    data-testid={`day-progress-open-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onOpenStill?.(slot.id);
                    }}
                  >
                    Open full size
                  </button>
                ) : null}
              </ShotCardMenuGroup>
              <ShotCardMenuGroup label="Redo">
                {canRequeue ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy}
                    title={busy ? 'Wait for the current job to finish.' : undefined}
                    data-testid={`day-progress-requeue-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onRetrySlot?.(slot);
                    }}
                  >
                    Requeue · new seed
                  </button>
                ) : null}
                {canRequeue && onLooksWrong ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy}
                    title="Merged bodies, a mixed-up pose, something off: redo this moment on a new seed, and remember that this pose went wrong on this engine."
                    data-testid={`day-progress-looks-wrong-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onLooksWrong(slot);
                    }}
                  >
                    Looks wrong · redo
                  </button>
                ) : null}
                {state === 'failed' && onRetrySlot ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || queueBlocked}
                    title={
                      busy
                        ? 'Wait for the current job to finish.'
                        : queueBlocked
                          ? 'Fix what is blocking the queue first.'
                          : undefined
                    }
                    data-testid={`day-progress-retry-${slot.id}`}
                    onClick={() => onRetrySlot(slot)}
                  >
                    Retry {slot.label}
                  </button>
                ) : null}
                {canQueue ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy}
                    title={busy ? 'Wait for the current job to finish.' : undefined}
                    data-testid={`day-progress-queue-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onQueueSlot?.(slot);
                    }}
                  >
                    Queue this {UI_LABELS.shortCard} only
                  </button>
                ) : null}
                {onRerollSlot && state === 'idle' ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy}
                    title={busy ? 'Wait for the current job to finish.' : undefined}
                    aria-label={`Reroll ${slot.label} plan`}
                    data-testid={`day-progress-reroll-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onRerollSlot(slot);
                    }}
                  >
                    Reroll plan
                  </button>
                ) : null}
              </ShotCardMenuGroup>
              <ShotCardMenuGroup label="Touch up the still">
                {Boolean(doneThumb) && state === 'done' && onFixArea && !still?.adultHold ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    title="Paint over a wrong hand, a stray object or a glitch and redraw only that area."
                    data-testid={`day-progress-fix-area-${slot.id}`}
                    onClick={() => {
                      onSelectSlot(slot.id);
                      onFixArea(slot);
                    }}
                  >
                    Fix an area…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    title="Draw rough shapes over the still and say what they are — it re-renders as you go."
                    data-testid={`day-progress-sketch-${slot.id}`}
                    onClick={() => setSketchFor({ slot, stillUrl: doneThumb })}
                  >
                    Sketch over this still…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="The same picture in a different light — golden hour, window daylight, lamp at night…"
                    data-testid={`day-progress-relight-${slot.id}`}
                    onClick={() => setMediaSheet({ slot, kind: 'relight' })}
                  >
                    Relight…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="Restore and enlarge the still to 4K — for a poster, a print or a wallpaper."
                    data-testid={`day-progress-upscale-${slot.id}`}
                    onClick={() => void runMedia(slot, 'upscale', () => mediaTools.upscale(slot))}
                  >
                    Upscale to 4K
                  </button>
                ) : null}
              </ShotCardMenuGroup>
              <ShotCardMenuGroup label="Make it move">
                {canAnimate ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy}
                    title={busy ? 'Wait for the current job to finish.' : undefined}
                    data-testid={`day-progress-animate-${slot.id}`}
                    onClick={() => onAnimateSlot?.(slot)}
                  >
                    Animate
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="Film yourself (or pick a video): this still’s person does the same moves."
                    data-testid={`day-progress-moves-${slot.id}`}
                    onClick={() => setMediaSheet({ slot, kind: 'moves' })}
                  >
                    Copy moves from a video…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="Pose a few beats on the 3D body (or pick ready-made moves): this still’s person acts them out."
                    data-testid={`day-progress-director-${slot.id}`}
                    onClick={() => setDirectorFor({ slot, stillUrl: doneThumb })}
                  >
                    Direct a move…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="Pick a song: this still’s person dances to it, on the beat."
                    data-testid={`day-progress-dance-${slot.id}`}
                    onClick={() => setMediaSheet({ slot, kind: 'dance' })}
                  >
                    Dance to music…
                  </button>
                ) : null}
                {mediaTools && stillTools ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={mediaTools.busy !== null}
                    title="Record a line or pick an audio file: this still’s person says it."
                    data-testid={`day-progress-lip-sync-${slot.id}`}
                    onClick={() => setMediaSheet({ slot, kind: 'lip-sync' })}
                  >
                    Lip-sync to a recording…
                  </button>
                ) : null}
              </ShotCardMenuGroup>
              <ShotCardMenuGroup label="The clip">
                {mediaTools && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || mediaTools.busy !== null}
                    title="Upscale the clip (SeedVR2) and give a 16 fps clip twice the frames (RIFE) — a few minutes."
                    data-testid={`day-progress-finish-${slot.id}`}
                    onClick={() => void runMedia(slot, 'finish', () => mediaTools.finish(slot))}
                  >
                    Sharpen &amp; smooth clip
                  </button>
                ) : null}
                {mediaTools && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || mediaTools.busy !== null}
                    title="Re-render the clip at low strength on WAN 2.2 for real skin, water and detail; motion and framing stay — several minutes. Sharpen & smooth it after."
                    data-testid={`day-progress-realism-${slot.id}`}
                    onClick={() => void runMedia(slot, 'realism', () => mediaTools.realism(slot))}
                  >
                    Make more realistic
                  </button>
                ) : null}
                {mediaTools?.restyle && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || mediaTools.busy !== null}
                    title="Repaint the clip in a look (anime, film noir… or your own words); its scene and motion stay — several minutes."
                    data-testid={`day-progress-restyle-${slot.id}`}
                    onClick={() =>
                      openClipRestyle({
                        clipUrl: doneClip,
                        run: choice =>
                          void runMedia(slot, 'restyle', () => mediaTools.restyle!(slot, choice)),
                      })
                    }
                  >
                    Restyle…
                  </button>
                ) : null}
                {onExtendClip && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || extending !== null}
                    title="Carry this clip on to about 30 seconds: what happens next is written from the scene and rendered in parts that continue from each other (a few minutes)."
                    data-testid={`day-progress-extend-${slot.id}`}
                    onClick={() =>
                      extendRequestFor ? setExtendSheet(slot) : void extendClip(slot)
                    }
                  >
                    {extending?.slotId === slot.id ? 'Making it longer…' : 'Make it 30 s'}
                  </button>
                ) : null}
                {mediaTools?.continueMoves && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || mediaTools.busy !== null || continuingFrom !== null}
                    title="Carry the clip on with moves you direct on the 3D body: the Director opens on its last frame, and the move is joined on (a few minutes)."
                    data-testid={`day-progress-continue-director-${slot.id}`}
                    onClick={() => void continueWithDirector(slot, doneClip)}
                  >
                    {continuingFrom === slot.id
                      ? 'Reading the clip…'
                      : 'Continue with a directed move…'}
                  </button>
                ) : null}
                {onAddVoice &&
                clipState === 'done' &&
                doneClip &&
                !clipUrlIsVideo(doneClip, { promptId: still?.clipPromptId }) ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || voicing !== null}
                    title="Give this silent clip its sound — the place around it (birds, traffic, waves, a room), and breathing on intimate clips — with the picture as it is. No words: the picture cannot move the lips."
                    data-testid={`day-progress-add-voice-${slot.id}`}
                    onClick={() => void addVoice(slot)}
                  >
                    {voicing === slot.id ? 'Adding sound…' : 'Add sound'}
                  </button>
                ) : null}
                {slot.line?.trim() && clipState === 'done' && doneClip ? (
                  <button
                    type="button"
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    disabled={busy || voice.taking(slot.id)}
                    title="Keep this clip's voice on the Cast: their later talking clips speak in it."
                    data-testid={`day-progress-take-voice-${slot.id}`}
                    onClick={() => void voice.take(slot.id, doneClip)}
                  >
                    Use this voice
                  </button>
                ) : null}
              </ShotCardMenuGroup>
              <ShotCardMenuGroup>
                {doneThumb && stillPromptId ? (
                  <OpenInComfyButton
                    promptId={stillPromptId}
                    className={SHOT_CARD_MENU_ITEM_CLASS}
                    testId={`day-progress-comfy-${slot.id}`}
                  />
                ) : null}
              </ShotCardMenuGroup>
            </ShotCardMenu>
          );

          return (
            <li key={slot.id} className="min-w-0">
              <div
                data-testid={`day-progress-${slot.id}`}
                data-state={state}
                data-clip={clipState}
                data-live={showStillLive || showClipLive ? 'true' : 'false'}
                data-selected={selected ? 'true' : 'false'}
                data-plan-empty={planEmpty ? 'true' : 'false'}
                className={[
                  'relative rounded-[var(--radius-md)] border transition-[box-shadow,border-color,transform]',
                  selected
                    ? 'border-[var(--accent-border)] bg-[var(--accent-muted)] shadow-[var(--shadow-card)] ring-2 ring-[var(--accent-ring)]'
                    : state === 'done'
                      ? 'border-[var(--tint-success-border)] bg-[var(--tint-success-bg)]'
                      : state === 'failed'
                        ? 'border-[var(--tint-danger-border)] bg-[var(--tint-danger-bg)]'
                        : state === 'queued'
                          ? 'border-[var(--accent-border)]/60 bg-[var(--accent-muted)]/50'
                          : planEmpty
                            ? 'border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]',
                ].join(' ')}
              >
                {twoTakesPick && still ? (
                  <div className="px-1.5 pb-1.5 pt-10">
                    <DayTwoTakesPick
                      slot={slot}
                      still={still}
                      compact
                      testId={`day-two-takes-${slot.id}`}
                      onPick={keep => {
                        onSelectSlot(slot.id);
                        onPickTwoTake?.(slot.id, keep);
                      }}
                    />
                  </div>
                ) : thumb ? (
                  <div className="group/media relative overflow-hidden rounded-t-[var(--radius-md)]">
                    {doneClip ? (
                      <MotionMedia
                        src={doneClip}
                        alt={slot.label}
                        className={mediaClass}
                        autoPlay
                        loop
                        muted
                        controls={false}
                        poster={doneThumb || undefined}
                      />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumb}
                        alt=""
                        data-testid={
                          showStillLive || (showClipLive && !doneThumb)
                            ? `day-progress-live-${slot.id}`
                            : undefined
                        }
                        className={[
                          mediaClass,
                          showStillLive || (showClipLive && !doneThumb) ? 'opacity-80' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      />
                    )}
                    {doneThumb && showClipLive ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={clipLive}
                        alt=""
                        data-testid={`day-progress-live-${slot.id}`}
                        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-70"
                      />
                    ) : null}
                    {showStillLive || showClipLive ? (
                      <span className="type-overline pointer-events-none absolute bottom-1.5 left-1.5 z-10 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)]/85 px-1.5 py-0.5 text-[var(--accent-text)]">
                        Live
                      </span>
                    ) : null}
                    {doneThumb ? (
                      // A Fix of this still rendering out of sight, or landed and not yet compared.
                      <FixAreaSessionChip
                        url={dayStillShownImage(still) || doneThumb}
                        className="absolute bottom-1.5 left-1.5 z-20"
                        testId={`day-fix-area-chip-${slot.id}`}
                      />
                    ) : null}
                    {/* Quick actions on hover (or keyboard focus) — the ⋯ menu has the rest. */}
                    {!compact && (canRequeue || canAnimate || openable) ? (
                      <div
                        className="pointer-events-none absolute inset-x-1.5 bottom-1.5 z-20 flex flex-wrap justify-end gap-1 opacity-0 transition-opacity group-hover/media:pointer-events-auto group-hover/media:opacity-100 group-focus-within/media:pointer-events-auto group-focus-within/media:opacity-100"
                        data-testid={`day-quick-${slot.id}`}
                      >
                        {canRequeue ? (
                          <CardAction
                            label="Retry"
                            on="picture"
                            busy={busy}

                            title="Render this still again with a new seed (Q)"
                            testId={`day-quick-retry-${slot.id}`}
                            onClick={() => {
                              onSelectSlot(slot.id);
                              onRetrySlot?.(slot);
                            }}
                          />
                        ) : null}
                        {canAnimate ? (
                          <CardAction
                            label="Animate"
                            on="picture"
                            busy={busy}

                            title="Animate this still (A)"
                            testId={`day-quick-animate-${slot.id}`}
                            onClick={() => {
                              onSelectSlot(slot.id);
                              onAnimateSlot?.(slot);
                            }}
                          />
                        ) : null}
                        <CardAction
                          label="Edit"
                          on="picture"

                          title="Edit this moment (Enter)"
                          testId={`day-quick-edit-${slot.id}`}
                          onClick={edit}
                        />
                      </div>
                    ) : null}
                    <Button
                      variant="plain"
                      type="button"
                      className={`absolute inset-0 z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-ring)] ${openable ? 'cursor-zoom-in' : ''}`}
                      aria-pressed={selected}
                      aria-label={
                        openable
                          ? `Open ${slot.label} full size`
                          : `Edit ${slot.label} — ${planLabel || label}`
                      }
                      data-testid={`day-slot-select-${slot.id}`}
                      onClick={() => {
                        if (openable) {
                          onSelectSlot(slot.id);
                          onOpenStill?.(slot.id);
                          return;
                        }
                        edit();
                      }}
                    />
                  </div>
                ) : (
                  <Button
                    variant="plain"

                    className={[
                      'flex w-full items-center justify-center rounded-t-[var(--radius-md)] bg-[var(--bg-muted)]/40 text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-ring)]',
                      // The same size as a rendered card, so the row doesn't jump (it was a short strip).
                      compact ? 'aspect-video' : 'aspect-[4/3]',
                    ].join(' ')}
                    aria-pressed={selected}
                    aria-label={
                      state === 'idle' && planEmpty
                        ? `Add a beat for ${slot.label}`
                        : `Edit ${slot.label} — ${planLabel || label}`
                    }
                    data-testid={`day-slot-select-${slot.id}`}
                    onClick={edit}
                  >
                    {state === 'idle' && planEmpty ? (
                      <span
                        className="type-caption inline-flex items-center gap-1 font-medium text-[var(--accent-text)]"
                        data-testid={`day-slot-add-beat-${slot.id}`}
                      >
                        + Add a beat
                      </span>
                    ) : (
                      <span className="type-caption">{label}</span>
                    )}
                  </Button>
                )}
                {/* The one menu, over the picture's top-right corner. */}
                <div className="absolute right-1.5 top-1.5 z-20">{menu}</div>
                <Button
                  variant="plain"
                  className={[
                    'block w-full rounded-b-[var(--radius-md)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-ring)]',
                    compact ? 'px-2.5 py-2' : 'px-3 py-2.5',
                  ].join(' ')}
                  aria-pressed={selected}
                  aria-label={`Edit ${slot.label}`}
                  data-testid={`day-progress-edit-${slot.id}`}
                  onClick={edit}
                >
                  {/* Wraps "Edit" under a long time of day on narrow cards instead of touching it. */}
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <p className="type-heading min-w-0 max-w-full truncate text-sm leading-snug sm:text-base">
                      {slot.label}
                    </p>
                    <span className="type-caption shrink-0 text-[var(--accent-text)]" aria-hidden>
                      Edit
                    </span>
                    {/* Screen-reader only: the accent border already marks the slot being edited. */}
                    {selected ? <span className="sr-only">Editing</span> : null}
                  </div>
                  <p className="type-caption text-[var(--text-muted)]">
                    {/* A titled moment says its time here (an untitled one's title is its time). */}
                    {slot.label.trim().toLowerCase() !== daySlotTimePhrase(slot)
                      ? `${daySlotDefaultLabel(slot.timeOfDay ?? slot.id)} · ${label}`
                      : label}
                  </p>
                  {job?.percent != null ? (
                    <div
                      className="mt-1 h-1 overflow-hidden rounded-full bg-[var(--bg-muted)]"
                      role="progressbar"
                      aria-label={`${slot.label} render progress`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={job.percent}
                      data-testid={`day-slot-progress-${slot.id}`}
                    >
                      <div
                        className="h-full bg-[var(--accent-active)] transition-[width]"
                        style={{ width: `${job.percent}%` }}
                      />
                    </div>
                  ) : null}
                  {planLabel ? (
                    <p
                      className={[
                        'type-caption mt-1 line-clamp-2',
                        planEmpty ? 'text-[var(--accent-text)]' : 'text-[var(--text-secondary)]',
                      ].join(' ')}
                      data-testid={`day-progress-scene-${slot.id}`}
                    >
                      {planLabel}
                    </p>
                  ) : null}
                  {reviewBadge ? (
                    <p
                      className={[
                        'type-overline mt-1',
                        reviewBadge.tone === 'warn'
                          ? 'text-[var(--tint-danger-text)]'
                          : 'text-[var(--text-muted)]',
                      ].join(' ')}
                      title={reviewBadge.detail || undefined}
                      data-testid={`day-progress-review-${slot.id}`}
                    >
                      {reviewBadge.label}
                      {reviewBadge.detail ? ` · ${reviewBadge.detail}` : ''}
                    </p>
                  ) : null}
                  {identity ? (
                    <p className="mt-1">
                      <IdentityMarkChip
                        mark={identity}
                        testId={`day-progress-identity-${slot.id}`}
                      />
                    </p>
                  ) : null}
                  {poseRedoMark ? (
                    <p
                      className="type-overline mt-1 text-[var(--text-muted)]"
                      data-testid={`day-progress-pose-redo-${slot.id}`}
                    >
                      {poseRedoMark}
                    </p>
                  ) : null}
                  {looksWrongMark ? (
                    <p
                      className="type-overline mt-1 text-[var(--text-muted)]"
                      data-testid={`day-progress-redone-${slot.id}`}
                    >
                      {looksWrongMark}
                    </p>
                  ) : null}
                  {clipNote ? (
                    <p
                      className={[
                        'type-overline mt-1',
                        clipCheck?.status === 'warn'
                          ? 'text-[var(--tint-danger-text)]'
                          : 'text-[var(--text-muted)]',
                      ].join(' ')}
                      data-testid={`day-progress-clip-check-${slot.id}`}
                    >
                      {clipNote}
                    </p>
                  ) : null}
                  {clipState === 'done' ? (
                    <p
                      className="type-overline mt-1 text-[var(--tint-success-text)]"
                      data-testid={`day-progress-clip-${slot.id}`}
                    >
                      {slot.line?.trim() ? 'Talking' : 'Motion'}
                    </p>
                  ) : clipState === 'queued' ? (
                    <p
                      className="type-overline mt-1 text-[var(--accent-text)]"
                      data-testid={`day-progress-clip-${slot.id}`}
                    >
                      Animating…
                    </p>
                  ) : clipState === 'failed' ? (
                    <p
                      className="type-overline mt-1 text-[var(--tint-danger-text)]"
                      data-testid={`day-progress-clip-${slot.id}`}
                    >
                      Clip failed
                    </p>
                  ) : null}
                  {mediaTools?.busy?.slotId === slot.id || mediaNote?.slotId === slot.id ? (
                    <p
                      className="type-caption mt-1 text-[var(--text-muted)]"
                      role="status"
                      data-testid={`day-progress-media-note-${slot.id}`}
                    >
                      {mediaTools?.busy?.slotId === slot.id
                        ? `${DAY_SLOT_MEDIA_BUSY[mediaTools.busy.tool]} ${
                            jobProgress[slot.id] ? `— ${jobProgress[slot.id]}` : '(a few minutes)'
                          }`
                        : mediaNote?.text}
                    </p>
                  ) : null}
                  {voicing === slot.id || voicedNote?.slotId === slot.id ? (
                    <p
                      className="type-caption mt-1 text-[var(--text-muted)]"
                      role="status"
                      data-testid={`day-progress-add-voice-note-${slot.id}`}
                    >
                      {voicing === slot.id ? 'Adding sound… (about a minute)' : voicedNote?.text}
                    </p>
                  ) : null}
                  {extending?.slotId === slot.id ||
                  extendNote?.slotId === slot.id ||
                  extendResult?.slotId === slot.id ? (
                    <p
                      className="type-caption mt-1 text-[var(--text-muted)]"
                      role="status"
                      data-testid={`day-progress-extend-note-${slot.id}`}
                    >
                      {extending?.slotId === slot.id
                        ? extending.note
                        : extendNote?.slotId === slot.id
                          ? extendNote.text
                          : extendResult?.text}
                    </p>
                  ) : null}
                  {voice.noteFor(slot.id) ? (
                    <p
                      className="type-caption mt-1 text-[var(--text-muted)]"
                      role="status"
                      data-testid={`day-progress-voice-note-${slot.id}`}
                    >
                      {voice.noteFor(slot.id)}
                    </p>
                  ) : null}
                </Button>
                {slotFooter?.(slot.id) ?? null}
                <HeldTakeNote still={still} className={`${pad} pb-2.5`} onShow={onShowWaitedTake} />
                {still?.engineNote ? (
                  <p
                    className={`type-caption text-[var(--text-muted)] ${pad} pb-1`}
                    data-testid={`day-slot-engine-note-${slot.id}`}
                  >
                    {still.engineNote}
                  </p>
                ) : null}
                {still?.referenceNote ? (
                  <p
                    className={`type-caption text-[var(--tint-warning-text,var(--text-muted))] ${pad} pb-1`}
                    role="status"
                    data-testid={`day-slot-reference-note-${slot.id}`}
                  >
                    <NoteText text={still.referenceNote} />
                  </p>
                ) : null}
                {/* Outside the edit button: the note opens on its own tap. */}
                <StillPromptCheckNote
                  check={still?.promptCheck}
                  testId={`day-slot-prompt-check-${slot.id}`}
                  className={`${pad} pb-2.5`}
                />
              </div>
            </li>
          );
        })}
      </ol>
      {extendSheet && sheetRequest ? (
        <ClipExtendSheet
          key={extendSheet.id}
          open
          onClose={() => setExtendSheet(null)}
          request={sheetRequest}
          onStart={choice => void extendClip(extendSheet, choice)}
          testId="day-extend-sheet"
        />
      ) : null}
      {mediaTools ? (
        <SketchSheet
          open={sketchFor !== null}
          stillUrl={sketchFor?.stillUrl ?? null}
          onClose={() => setSketchFor(null)}
          onUse={url => {
            const slot = sketchFor?.slot;
            if (slot) void runMedia(slot, 'sketch', () => mediaTools.sketch(slot, url));
          }}
          testId="day-sketch-sheet"
        />
      ) : null}
      {mediaTools && directorFor ? (
        <DirectorSheet
          open
          stillUrl={directorFor.stillUrl}
          castId={castId}
          castName={castName}
          body={leadNoun === 'man' ? 'male' : 'female'}
          place={directorFor.slot.location}
          postures={pickedPostures(directorFor.slot)}
          pose3d={directorFor.slot.posePhoto?.rig3d}
          poseId={directorFor.slot.posePhoto ? undefined : directorFor.slot.poseLayout}
          busy={mediaTools.busy !== null}
          onClose={() => setDirectorFor(null)}
          continuing={directorFor.continuing}
          onRender={(video, options) => {
            const slot = directorFor.slot;
            const continueMoves = directorFor.continuing ? mediaTools.continueMoves : undefined;
            void runMedia(slot, 'moves', () =>
              continueMoves
                ? continueMoves(slot, video, options)
                : mediaTools.moves(slot, video, options)
            );
          }}
          testId="day-director"
        />
      ) : null}
      {mediaTools ? (
        <SlotMediaSheet
          kind={mediaSheet?.kind ?? null}
          onClose={() => setMediaSheet(null)}
          onMoves={(video, options) => {
            const slot = mediaSheet?.slot;
            if (slot) void runMedia(slot, 'moves', () => mediaTools.moves(slot, video, options));
          }}
          onLipSync={(audio, audio2) => {
            const slot = mediaSheet?.slot;
            if (slot)
              void runMedia(slot, 'lip-sync', () => mediaTools.lipSync(slot, audio, audio2));
          }}
          onDance={(music, options) => {
            const slot = mediaSheet?.slot;
            if (slot) void runMedia(slot, 'dance', () => mediaTools.dance(slot, music, options));
          }}
          onRelight={look => {
            const slot = mediaSheet?.slot;
            if (slot) void runMedia(slot, 'relight', () => mediaTools.relight(slot, look));
          }}
        />
      ) : null}
    </>
  );
}
