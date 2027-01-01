'use client';

import { useState } from 'react';
import DaySlotBoard from '@/components/day-planner/DaySlotBoard';
import type { SceneToolViews } from '@/components/day-planner/useSceneToolViews';
import { TrashRecentlyDeleted, useTrash } from '@/components/trash/TrashRecentlyDeleted';
import { Button } from '@/components/ui/Button';
import type { useScenePage } from '@/hooks/day-planner/useScenePage';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import { CLIP_FAILED_MARK, CLIP_TALKED_MARK } from '@/lib/day/animate-kept';
import {
  shownSceneTakes,
  takeClipFailed,
  takeClipRejected,
  type SavedScene,
  type SceneTake,
} from '@/lib/day/scenes';
import {
  CLIP_LINE_STALE_TEXT,
  sceneShotGroups,
  staleMarkText,
  takeStaleness,
} from '@/lib/day/take-made-from';
import { useHeldGalleryPromptIds } from '@/hooks/gallery/useHeldGalleryPromptIds';
import { trashedTakesOf } from '@/lib/gallery/trash';
import {
  SceneTakeCompareDialog,
  SceneTakeProvenanceDialog,
} from '@/components/day-planner/SceneTakeProvenance';

type Vm = ReturnType<typeof useDayPlannerToolOrchestration>;
type Page = ReturnType<typeof useScenePage>;

/**
 * The take on the card — Day's board on the scene's one slot: the live render preview, the pose
 * and face checks, and the ⋯ tools (redo, touch up, make it move).
 */
export function SceneTakeCard({
  vm,
  page,
  views,
  compact = false,
  onEditShot,
}: {
  vm: Vm;
  page: Page;
  views: SceneToolViews;
  compact?: boolean;
  onEditShot: () => void;
}) {
  const { character, slots, stills, busy, slotMedia, queueSlot } = vm;
  const { slot } = page;
  return (
    <DaySlotBoard
      castName={character?.name}
      castId={character?.id}
      leadNoun={vm.leadNoun}
      slots={slots}
      stills={stills}
      activeSlotId={slot.id}
      busy={busy}
      queueBlocked={views.queueBlocked}
      compact={compact}
      clipJobFeature="scene"
      onSelectSlot={() => undefined}
      onEditSlot={onEditShot}
      // Its clip when one finished (as Day), else the still.
      onOpenStill={views.openCard}
      onRetrySlot={entry => void queueSlot(entry, { byPlayer: true })}
      onAnimateSlot={() => views.setAnimateOpen(true)}
      onAddVoice={vm.addVoiceToSlot}
      voicingSlotId={vm.voicingSlotId}
      onExtendClip={vm.extendSlotClip}
      extendRequestFor={vm.extendRequestFor}
      extending={vm.extending}
      extendResult={vm.extendResult}
      onQueueSlot={entry => void queueSlot(entry, { byPlayer: true })}
      onRerollSlot={entry => vm.rerollActiveSlotScene({ slotId: entry.id })}
      qualityLedger={vm.qualityLedger}
      poseRedoMarks={vm.poseRedoMarks}
      clipChecks={vm.clipChecks}
      onPickTwoTake={vm.pickTwoTake}
      onShowWaitedTake={vm.showWaitedTake}
      onLooksWrong={entry => void vm.looksWrongSlot(entry.id)}
      onFixArea={entry => views.setFixAreaTarget(vm.fixAreaTargetForSlot(entry.id))}
      mediaTools={{
        busy: slotMedia.busy,
        finish: slotMedia.finishSlotClip,
        realism: slotMedia.realismSlotClip,
        restyle: slotMedia.restyleSlotClip,
        moves: slotMedia.copyMovesToSlot,
        dance: slotMedia.danceSlot,
        lipSync: slotMedia.lipSyncSlot,
        relight: slotMedia.relightSlot,
        upscale: slotMedia.upscaleSlot,
        sketch: slotMedia.applySketchToSlot,
      }}
    />
  );
}

/**
 * The scene's takes: tap one to put it on the card, ★ keeps it (Cut uses it, Make it move starts
 * from it), i says how it was made, × drops it from the scene (it stays in the Gallery, and Recently
 * deleted puts it back for 14 days). Good and Reject are your verdict, without rendering again
 * (M7 T3): rejected takes are hidden until shown, and restorable; Compare puts two side by side. `strip`: one swipeable row with 44 px tall
 * buttons (the phone); else a wrapping grid.
 */
export function SceneTakeList({ page, strip = false }: { page: Page; strip?: boolean }) {
  const { still, showTake, keepTake, reviewTake, noteTake, removeTake, restoreTake } = page;
  const [madeIndex, setMadeIndex] = useState<number | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  const [comparing, setComparing] = useState(false);
  const trash = useTrash();
  // A take the adult check holds or withheld (a legacy 'unchecked' one too) is left out until its
  // re-check passes it — shown only; the scene's stored takes are unchanged.
  const held = useHeldGalleryPromptIds();
  const active = page.active
    ? { ...page.active, takes: shownSceneTakes(page.active.takes, held) }
    : null;
  if (!active) return null;
  // Takes removed from this scene (M10 T2): Restore puts one back where it stood. Keyed, so it
  // stays open as the first take comes back.
  const removed = (
    <TrashRecentlyDeleted
      key="trash"
      items={trashedTakesOf(trash, active.id)}
      what="takes"
      onRestore={item => restoreTake(item.id)}
      testId="scene-takes-trash"
    />
  );
  const waits = active.checkingTakeIds?.length ? (
    <p
      className="type-caption mt-2 text-[var(--text-muted)]"
      role="status"
      data-testid="scene-takes-waiting"
    >
      {active.checkingTakeIds.length === 1
        ? 'A take is waiting for its adult check. Once it passes it is listed here.'
        : `${active.checkingTakeIds.length} takes are waiting for their adult check. Once they pass they are listed here.`}
    </p>
  ) : null;
  if (active.takes.length === 0)
    return (
      <>
        {waits}
        {removed}
      </>
    );
  const madeTake = madeIndex === null ? null : (active.takes[madeIndex] ?? null);
  // What each take was made from, against the shot now (stale takes): read once for the list.
  const shotNow = sceneShotGroups(active);
  const rejected = active.takes.filter(take => take.review === 'rejected').length;
  const linkButton = strip
    ? 'ui-text-link type-caption flex min-h-11 flex-1 items-center justify-center no-underline'
    : 'ui-text-link type-caption whitespace-nowrap rounded px-1 py-0.5 hover:bg-[var(--bg-hover)]';
  return (
    <>
      {waits}
      <ol
        className={
          strip
            ? '-mx-4 flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-4 pb-1 [scrollbar-width:none]'
            : 'mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4'
        }
        data-testid="scene-take-list"
        aria-label="Takes"
      >
        {active.takes.map((take, index) => {
          const isKept = take.id === active.keptTakeId;
          const onCard = Boolean(still?.promptId && still.promptId === take.promptId);
          const isRejected = take.review === 'rejected';
          // A rejected take is hidden — but not while it's on the card.
          if (isRejected && !showRejected && !onCard) return null;
          // Made before the shot changed (its still), or its clip before the line changed.
          const stale = takeStaleness(take, active, shotNow, page.castScenes);
          const staleText = staleMarkText(stale.still);
          // Its clip failed to render (a run's, or Animate's): said, never silent.
          const clipFailed = takeClipFailed(take);
          // Its clip talked on every try (no line): set aside, the still shown — said.
          const clipTalked = takeClipRejected(take);
          return (
            <li
              key={take.id}
              className={`group/take relative shrink-0 snap-start overflow-hidden rounded-[var(--radius-md)] border-2 ${
                strip ? 'w-36' : 'w-full'
              } ${
                onCard
                  ? 'border-[var(--accent-border)]'
                  : isKept
                    ? 'border-[var(--accent-muted)]'
                    : 'border-[var(--border-subtle)]'
              }`}
              data-testid="scene-take"
              data-take={take.id}
              data-kept={isKept ? 'true' : 'false'}
              data-on-card={onCard ? 'true' : 'false'}
              data-review={take.review ?? 'candidate'}
            >
              {/* The picture and what sits over it (badges, hover actions); the notes go under it. */}
              <div className="relative">
                <button
                  type="button"
                  className="ui-btn-ghost relative block w-full !p-0"
                  title={onCard ? 'On the card' : 'Show this take on the card'}
                  aria-label={`Take ${index + 1}${onCard ? ' (on the card)' : ''}${
                    isRejected ? ', rejected' : take.review === 'approved' ? ', good' : ''
                  }${staleText ? `, ${staleText.toLowerCase()}` : ''}${
                    stale.clip ? ', its clip made before the line changed' : ''
                  }${clipFailed ? `, ${CLIP_FAILED_MARK.toLowerCase()}: ${clipFailed}` : ''}${
                    clipTalked ? `, ${CLIP_TALKED_MARK.toLowerCase()}` : ''
                  }`}
                  aria-pressed={onCard}
                  data-testid={`scene-take-show-${index}`}
                  onClick={() => showTake(take)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- ComfyUI view URL */}
                  <img
                    src={take.imageUrl}
                    alt=""
                    className={`aspect-[3/4] w-full object-cover ${isRejected ? 'opacity-40' : ''}`}
                    loading="lazy"
                  />
                  {isRejected || take.review === 'approved' ? (
                    <span
                      className={`type-caption pointer-events-none absolute bottom-1 left-1 rounded bg-[var(--bg-base)]/85 px-1 ${
                        isRejected
                          ? '!text-[var(--text-muted)]'
                          : '!text-[var(--tint-success-text)]'
                      }`}
                    >
                      {isRejected ? 'Rejected' : '✓ Good'}
                    </span>
                  ) : null}
                  {take.tier === 'preview' ? (
                    // A Preview run's draft (run-tier.ts): the animatic's, never kept by a run.
                    <span
                      className="type-caption pointer-events-none absolute right-1 bottom-1 rounded bg-[var(--bg-base)]/85 px-1 !text-[var(--text-muted)]"
                      data-testid={`scene-take-preview-${index}`}
                    >
                      Preview
                    </span>
                  ) : null}
                </button>
                {/* One row that wraps: on a narrow take the two badges stack instead of overlapping. */}
                {onCard || isKept ? (
                  <div className="pointer-events-none absolute inset-x-1 top-1 flex flex-wrap items-start justify-between gap-0.5">
                    {onCard ? (
                      <span className="type-caption rounded bg-[var(--bg-base)]/85 px-1 !text-[var(--accent-text)]">
                        On card
                      </span>
                    ) : null}
                    {isKept ? (
                      <span
                        className="type-caption ml-auto rounded bg-[var(--accent)] px-1.5 font-medium !text-[var(--on-accent)]"
                        data-testid={`scene-take-kept-badge-${index}`}
                      >
                        ★ Kept
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {/* Quick actions on hover (or keyboard focus): keep it or reject it from the picture. */}
                {!strip && !isRejected ? (
                  <div
                    className="pointer-events-none absolute inset-x-1 top-[calc(100%-5.5rem)] z-10 flex justify-center gap-1 opacity-0 transition-opacity group-hover/take:pointer-events-auto group-hover/take:opacity-100 group-focus-within/take:pointer-events-auto group-focus-within/take:opacity-100"
                    data-testid={`scene-take-quick-${index}`}
                  >
                    {!isKept ? (
                      <Button
                        size="sm"
                        variant="overlay"
                        title="Keep this take (K)"
                        data-testid={`scene-take-quick-keep-${index}`}
                        onClick={() => keepTake(take.id)}
                      >
                        ★ Keep
                      </Button>
                    ) : null}
                    {!isKept ? (
                      <Button
                        size="sm"
                        variant="overlay"
                        title="Reject — hide it from the takes (X)"
                        data-testid={`scene-take-quick-reject-${index}`}
                        onClick={() => reviewTake(take.id, 'rejected')}
                      >
                        Reject
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <div
                  className={`flex items-center justify-between ${strip ? '' : 'gap-1 px-1 py-0.5'}`}
                >
                  <button
                    type="button"
                    className={
                      strip
                        ? 'ui-text-link type-caption flex min-h-11 flex-1 items-center justify-center whitespace-nowrap font-medium no-underline'
                        : 'ui-text-link type-caption rounded px-1 py-0.5 hover:bg-[var(--bg-hover)]'
                    }
                    aria-pressed={isKept}
                    data-testid={`scene-take-keep-${index}`}
                    title={isKept ? 'Kept — tap to let it go' : 'Keep this take'}
                    onClick={() => keepTake(take.id)}
                  >
                    {isKept ? '★ Kept' : '☆ Keep'}
                  </button>
                  <button
                    type="button"
                    className={
                      strip
                        ? 'ui-text-link type-caption flex min-h-11 min-w-9 items-center justify-center no-underline'
                        : 'ui-text-link type-caption'
                    }
                    aria-label={`How take ${index + 1} was made`}
                    title="How this take was made"
                    data-testid={`scene-take-made-${index}`}
                    onClick={() => setMadeIndex(index)}
                  >
                    i
                  </button>
                  <button
                    type="button"
                    className={
                      strip
                        ? 'ui-text-link type-caption flex min-h-11 min-w-9 items-center justify-center no-underline'
                        : 'ui-text-link type-caption'
                    }
                    aria-label={`Remove take ${index + 1}`}
                    title="Remove from the shot (stays in Recently deleted; ordinary takes stay in the Gallery and cuts from a scene’s master stay in ComfyUI’s output folder)"
                    data-testid={`scene-take-remove-${index}`}
                    onClick={() => void removeTake(take.id)}
                  >
                    ×
                  </button>
                </div>
                <div
                  className={`flex items-center justify-between ${strip ? '' : 'gap-1 px-1 pb-0.5'}`}
                >
                  {isRejected ? (
                    <button
                      type="button"
                      className={linkButton}
                      data-testid={`scene-take-restore-${index}`}
                      title="Put it back with the other takes"
                      onClick={() => reviewTake(take.id, null)}
                    >
                      Restore
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={linkButton}
                        aria-pressed={take.review === 'approved'}
                        aria-label={`Take ${index + 1} is good`}
                        data-testid={`scene-take-approve-${index}`}
                        title={
                          take.review === 'approved'
                            ? 'Marked good — tap to make it a candidate again'
                            : 'Good — a take you could use'
                        }
                        onClick={() =>
                          reviewTake(take.id, take.review === 'approved' ? null : 'approved')
                        }
                      >
                        Good
                      </button>
                      <button
                        type="button"
                        className={`${linkButton} disabled:cursor-not-allowed disabled:opacity-40`}
                        aria-label={`Reject take ${index + 1}`}
                        data-testid={`scene-take-reject-${index}`}
                        disabled={isKept}
                        title={
                          isKept
                            ? 'Keep another take first — Cut uses this one'
                            : take.tier === 'preview'
                              ? 'Reject — change it: a Final run leaves this shot out until it is previewed again (it stays hidden on the shot)'
                              : 'Reject — hide it from the takes (it stays hidden on the shot)'
                        }
                        onClick={() => reviewTake(take.id, 'rejected')}
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
                <TakeStaleMarks index={index} still={staleText} clip={stale.clip} strip={strip} />
                <TakeClipFailedMark
                  reason={clipFailed}
                  testId={`scene-take-clip-failed-${index}`}
                  className={strip ? 'px-1 pb-1' : 'px-1 pb-0.5'}
                />
                <TakeClipTalkedMark
                  talked={Boolean(clipTalked)}
                  testId={`scene-take-clip-talked-${index}`}
                  className={strip ? 'px-1 pb-1' : 'px-1 pb-0.5'}
                />
              </div>
              {!strip ? (
                <SceneTakeNotes
                  index={index}
                  stars={take.stars}
                  note={take.note}
                  onChange={patch => noteTake(take.id, patch)}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      {rejected > 0 || active.takes.length - rejected >= 2 ? (
        <div className="mt-1 flex flex-wrap gap-3">
          {active.takes.length - rejected >= 2 ? (
            <Button
              size="sm"
              variant="secondary"
              data-testid="scene-takes-compare"
              title="Two takes side by side, to pick the better"
              onClick={() => setComparing(true)}
            >
              Compare takes
            </Button>
          ) : null}
          {rejected > 0 ? (
            <button
              type="button"
              className="ui-text-link type-caption"
              aria-pressed={showRejected}
              data-testid="scene-takes-show-rejected"
              onClick={() => setShowRejected(value => !value)}
            >
              {showRejected ? 'Hide rejected' : `Show ${rejected} rejected`}
            </button>
          ) : null}
        </div>
      ) : null}
      {comparing ? (
        <SceneTakeCompareDialog
          open
          takes={active.takes}
          keptTakeId={active.keptTakeId}
          castId={active.castId}
          onKeep={takeId => keepTake(takeId)}
          onReview={reviewTake}
          onClose={() => setComparing(false)}
        />
      ) : null}
      <SceneTakeProvenanceDialog
        take={madeTake}
        index={madeIndex ?? 0}
        castId={active.castId}
        onClose={() => setMadeIndex(null)}
      />
      {removed}
    </>
  );
}

/**
 * A take's stale marks (take-made-from.ts): its still made before the shot changed ("Made before
 * the beat changed"), its clip before the line changed. Nothing when it matches or is unknown.
 */
function TakeStaleMarks({
  index,
  still,
  clip,
  strip = false,
}: {
  index: number;
  still: string;
  clip: boolean;
  strip?: boolean;
}) {
  if (!still && !clip) return null;
  return (
    <div
      className={`type-caption space-y-0.5 leading-snug text-[var(--tint-warning-text)] ${strip ? 'px-1 pb-1' : 'px-1 pb-0.5'}`}
    >
      {still ? (
        <p
          data-testid={`scene-take-stale-${index}`}
          title="The shot changed after this take was made — a new take matches it"
        >
          {still}
        </p>
      ) : null}
      {clip ? (
        <p
          data-testid={`scene-take-clip-stale-${index}`}
          title="The line changed after this clip was made — animate it again to say the new line"
        >
          Clip: {CLIP_LINE_STALE_TEXT.charAt(0).toLowerCase() + CLIP_LINE_STALE_TEXT.slice(1)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A take's "Clip failed, showing the still" (scenes.ts takeClipFailed), with why in its accessible
 * text and its tooltip. Nothing when its clip didn't fail, or one landed since.
 */
export function TakeClipFailedMark({
  reason,
  testId,
  className = '',
}: {
  reason: string | null;
  testId: string;
  className?: string;
}) {
  if (!reason) return null;
  return (
    <p
      className={`type-caption leading-snug text-[var(--tint-warning-text)] ${className}`}
      data-testid={testId}
      data-reason={reason}
      title={`${CLIP_FAILED_MARK}: ${reason}. Animate it again to try once more.`}
    >
      {CLIP_FAILED_MARK}
      <span className="sr-only">: {reason}</span>
    </p>
  );
}

/**
 * A take whose clip talked on every try though its shot has no line (scenes.ts takeClipRejected):
 * "Clip talked on every try — showing the still". The run's To check has Use the clip anyway and
 * Make another. Nothing otherwise.
 */
export function TakeClipTalkedMark({
  talked,
  testId,
  className = '',
}: {
  talked: boolean;
  testId: string;
  className?: string;
}) {
  if (!talked) return null;
  return (
    <p
      className={`type-caption leading-snug text-[var(--tint-warning-text)] ${className}`}
      data-testid={testId}
      title={`${CLIP_TALKED_MARK}. The clip is kept: on the run's To check, use it anyway or make another.`}
    >
      {CLIP_TALKED_MARK}
    </p>
  );
}

/**
 * The kept take in Make it move: its picture and its clip. Tapping either opens the clip in the
 * lightbox when there is one (a still-only take opens the still); an mp4 clip also plays inline.
 */
export function SceneKeptPreview({
  take,
  views,
  phone = false,
  scene,
  scenes,
}: {
  take: SceneTake;
  views: SceneToolViews;
  phone?: boolean;
  /** Its Scene: the take's stale marks are read against its shot (none without it). */
  scene?: SavedScene | null;
  /** The Cast's Scenes: a take cut from a master is read against its master take too. */
  scenes?: readonly SavedScene[];
}) {
  const clip = take.clipUrl?.trim() || '';
  const stale = scene ? takeStaleness(take, scene, undefined, scenes) : { still: [], clip: false };
  const staleText = staleMarkText(stale.still);
  const box = phone ? 'h-28' : 'h-32';
  const open = () => views.openTake(take);
  return (
    <div className="flex flex-wrap items-start gap-3" data-testid="scene-kept">
      <Button
        variant="ghost"
        className={`!min-h-0 shrink-0 overflow-hidden !p-0 ${box} ${phone ? 'w-20' : 'w-24'}`}
        aria-label={clip ? 'Play the kept take’s clip' : 'Open the kept take'}
        data-testid="scene-kept-open"
        onClick={open}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- ComfyUI view URL */}
        <img src={take.imageUrl} alt="Kept take" className="h-full w-full object-cover" />
      </Button>
      {clip ? (
        clipUrlIsVideo(clip, { promptId: take.clipPromptId }) ? (
          <video
            src={clip}
            controls
            loop
            playsInline
            className={`${box} min-w-0 rounded-[var(--radius-md)]`}
            data-testid="scene-kept-clip"
          />
        ) : (
          <Button
            variant="ghost"
            className={`!min-h-0 min-w-0 overflow-hidden !p-0 ${box}`}
            aria-label="Play the kept take’s clip"
            data-testid="scene-kept-clip-open"
            onClick={open}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- animated clip */}
            <img
              src={clip}
              alt="Kept take's clip"
              className="h-full w-auto"
              data-testid="scene-kept-clip"
            />
          </Button>
        )
      ) : null}
      <TakeClipFailedMark
        reason={takeClipFailed(take)}
        testId="scene-kept-clip-failed"
        className="basis-full"
      />
      <TakeClipTalkedMark
        talked={Boolean(takeClipRejected(take))}
        testId="scene-kept-clip-talked"
        className="basis-full"
      />
      {staleText || stale.clip ? (
        <div className="type-caption basis-full space-y-0.5 text-[var(--tint-warning-text)]">
          {staleText ? (
            <p data-testid="scene-kept-stale">Kept take: {staleText.toLowerCase()}.</p>
          ) : null}
          {stale.clip ? (
            <p data-testid="scene-kept-clip-stale">
              Its clip: {CLIP_LINE_STALE_TEXT.toLowerCase()} — animate it again to say the new line.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A take's stars (1–5; the same star again clears) and a short note, under its picture. */
function SceneTakeNotes({
  index,
  stars,
  note,
  onChange,
}: {
  index: number;
  stars?: number;
  note?: string;
  onChange: (patch: { stars?: number | null; note?: string }) => void;
}) {
  return (
    <div className="space-y-1 px-1 pb-1 pt-0.5">
      <div
        className="flex items-center gap-0.5"
        role="radiogroup"
        aria-label={`Rating for take ${index + 1}`}
        data-testid={`scene-take-stars-${index}`}
      >
        {[1, 2, 3, 4, 5].map(value => (
          <Button
            key={value}
            variant="quiet"
            role="radio"
            aria-checked={stars === value}
            aria-label={`${value} star${value === 1 ? '' : 's'}`}
            title={stars === value ? 'Clear the rating' : `${value} of 5`}
            className={`!min-h-0 !p-0 text-sm leading-none ${
              (stars ?? 0) >= value ? 'text-[var(--tint-warning-text)]' : 'text-[var(--text-muted)]'
            } hover:text-[var(--tint-warning-text)]`}
            data-testid={`scene-take-star-${index}-${value}`}
            onClick={() => onChange({ stars: stars === value ? null : value })}
          >
            {(stars ?? 0) >= value ? '★' : '☆'}
          </Button>
        ))}
      </div>
      <input
        type="text"
        maxLength={200}
        defaultValue={note ?? ''}
        key={note ?? ''}
        placeholder="A note — hands wrong, best face…"
        aria-label={`Note for take ${index + 1}`}
        className="ui-input h-6 w-full min-w-0 px-1.5 text-xs"
        data-testid={`scene-take-note-${index}`}
        onBlur={event => {
          if (event.target.value.trim() !== (note ?? '')) onChange({ note: event.target.value });
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </div>
  );
}
