'use client';

import { NavLink, StepButton } from '@/components/ui/clickables';
import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import { useId, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { SplitAction } from '@/components/ui/SplitAction';
import { useDayShortSync } from '@/components/day-planner/useDayShortSync';
import { ScriptNotOnServerNotice } from '@/components/day-planner/ScriptNotOnServerNotice';
import type { EpisodeAutopilot } from '@/lib/day/episode-autopilot';
import { storyArcCheck } from '@/lib/day/story-shape';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadSettingsCache, loadToolSettings } from '@/lib/settings/cache';
import { normalizeSceneRun, scriptRunProgress } from '@/lib/day/scene-run';
import {
  animaticReady,
  animateEstimate,
  chosenAnimateScenes,
  clipSecondsOn,
  shortAnimaticShots,
} from '@/lib/day/animatic-review';
import { startShortAnimate } from '@/lib/day/scene-links';
import { resolveDayClipEngine } from '@/hooks/day-planner/useDayEndPose';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { formatEta } from '@/lib/queue/eta';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { normalizeSavedScenes, sceneScriptPartners, sceneScriptRooms } from '@/lib/day/scenes';
import { shortReadiness, type ShortReadinessItem } from '@/lib/day/short-readiness';
import { parkedPlanOwner } from '@/lib/day/cast-park';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import { shortTwoPeople } from '@/lib/fitting/two-people';
import type { DayToolCache } from '@/lib/play/settings';
import { DAY_LENGTH_MAX, type DaySlot, type DaySlotStill } from '@/lib/day/planner';
import {
  ensureLinkedShortScript,
  normalizeDayShortLink,
  saveDayAsShort,
  scenePagePath,
  scriptPagePath,
  type DayShortLink,
} from '@/lib/day/scene-links';
import { loadDayBoard } from '@/lib/day/day-board-client';

// The Scene page's records and runner, only while a short's run is live here (ShortRun.tsx).
const CastPairOutfits = dynamic(
  () => import('@/components/fitting/TwoPeopleOutfits').then(mod => mod.CastPairOutfits),
  { ssr: false }
);
const ShortRun = dynamic(() => import('@/components/day-planner/ShortRun'), { ssr: false });

/** A run that can still render (listed, going, paused, handed to the engine). */
const LIVE_RUN = new Set(['prepared', 'running', 'paused', 'handed']);

/**
 * The Day's short on the Short page (day-as-short.ts): one panel under the cards, just above the
 * action bar (which stays one line over the board) — its title ("Script: <name> · the board and its shots stay in step"),
 * **Render the short** and what it makes, the other way to render these moments (on the script
 * road: checks, the best take kept, a redo, the cut); **Short options ▾** with Its script, Cut
 * this short, Add to a cut, Write its next short (or These moments as a script before there is
 * one) and One room a scene; then how its run is going. The hook (useDayShort) holds it; the Day
 * stays as it is.
 */
export type DayShortView = ReturnType<typeof useDayShort>;

export function useDayShort(input: {
  character: CharacterRecord | null | undefined;
  toolSettings: DayToolCache;
  slots: DaySlot[];
  stills: DaySlotStill[];
  /** The Day's settings written (its shortLink, the short's kept takes as its stills). */
  updateDay: (patch: Partial<DayToolCache>) => void;
}) {
  const { character, toolSettings, slots, stills, updateDay } = input;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  /** Make the short's clips: none (a talking animatic), the moments with a line, or all. */
  // Every shot animated, in real time as near as it gets (Step 5d, the user: by default).
  // Stills first: the animatic is watched, then the moments to animate are picked (review below).
  const [animate, setAnimate] = useState<EpisodeAutopilot['animate']>('none');
  /** Moments left as stills in the review before animating (their slot ids). */
  const [stillsOnly, setStillsOnly] = useState<ReadonlySet<string>>(new Set());
  // One room a scene (2026-11-11): asked for — it trades the pose map for the room.
  const [oneRoom, setOneRoom] = useState(false);
  /** The short and the board both changed the same moments since: which to go on with. */
  /** The run Make the short just started here (ShortRun mounts on it). */
  const [startedHere, setStartedHere] = useState<string | null>(null);
  const link = normalizeDayShortLink(toolSettings.shortLink);
  // The Day and its short kept one (useDayShortSync).
  const sync = useDayShortSync({ character, toolSettings, slots, stills, link, updateDay });
  // The plan's check before it renders: does anything change from the first moment to the last?
  // A note to read, never a block (story-shape.ts).
  const arc = storyArcCheck(slots.map(slot => ({ beat: slot.sceneHints, setting: slot.location })));
  const castId = character?.id ?? '';
  // The Day's short, for this Cast — and its script here to open (Its script, Cut, the next one).
  const ours = Boolean(castId && link?.castId === castId);
  const linked = ours && Boolean(sync.scriptName);
  // Whose moments are on the board when this Cast has no Short of their own (#778).
  const boardOwnerId = !ours
    ? link?.castId?.trim() ||
      toolSettings.stillsCharacterId?.trim() ||
      parkedPlanOwner({ ...toolSettings, slots, stills }) ||
      ''
    : '';
  const otherCastName =
    castId && boardOwnerId && boardOwnerId !== castId
      ? getCharacter(boardOwnerId)?.name?.trim() || 'another Cast'
      : null;
  // How many shots the short has (a moment written as a scene has several): what a render takes.
  const shotCount =
    linked && link
      ? (loadSceneScriptStore().scripts.find(entry => entry.id === link.scriptId)?.shots?.length ??
        0)
      : 0;
  // The short's run (Make the short), as Scene left it: how far it got.
  const storedRun =
    ours && link
      ? normalizeSceneRun(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).run)
      : null;
  const progress = storedRun && link ? scriptRunProgress(storedRun, link.scriptId) : null;
  // Done while Short was closed (the server rendered it), its cut still asked for: the run's
  // controls mount once more, and Cut cuts the short (useSceneRunStart).
  // The review before animating: the short's stills kept, a clip still to make, no run going.
  const shots =
    storedRun !== undefined && ours && link
      ? shortAnimaticShots(
          normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes),
          link.scriptId,
          slots
        )
      : [];
  const reviewing =
    !startedHere && !(progress && LIVE_RUN.has(progress.state)) && animaticReady(shots);
  const estimate = reviewing
    ? animateEstimate(shots, shot =>
        clipSecondsOn(
          resolveDayClipEngine({
            dayMood: toolSettings.dayMood,
            sharedModel: loadSettingsCache().shared.model,
            speaking: shot.line,
          }),
          loadComfyGallery()
        )
      )
    : null;
  const animateChosen = () => {
    if (!link) return;
    const result = startShortAnimate({
      scriptId: link.scriptId,
      sceneIds: chosenAnimateScenes(shots, stillsOnly),
    });
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setError(null);
    const url = new URL(window.location.href);
    url.searchParams.set('start', result.runId);
    window.history.replaceState(window.history.state, '', url);
    setStartedHere(result.runId);
  };
  const cutPending =
    progress?.state === 'done' && storedRun?.auto?.cutWhenDone === true && Boolean(castId);
  const savingRef = useRef(false);
  const go = async (render: boolean) => {
    if (!castId || savingRef.current) return;
    savingRef.current = true;
    try {
      const checked = await ensureLinkedShortScript(link, castId);
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      const activeNow = loadSettingsCache().shared.activeCharacterId?.trim() ?? '';
      if (activeNow && activeNow !== castId) return;
      const latestDay = loadDayBoard();
      let result: ReturnType<typeof saveDayAsShort>;
      try {
        result = saveDayAsShort({
          day: checked.asked ? latestDay : { ...toolSettings, slots, stills },
          castId,
          leadName: character?.name ?? '',
          ...(link ? { link } : {}),
          ...(checked.linkGone ? { linkGone: true } : {}),
          // Make the short: an episode run over the moments with no still kept — the best take by
          // its checks, a redo when it misses one, then the cut (episode-autopilot.ts).
          ...(render
            ? {
                render: {
                  makeCast: false,
                  redo: 1,
                  animate,
                  cutWhenDone: true,
                  ...(oneRoom ? { oneRoom: true } : {}),
                  // The server renders it — stills, their checks and their clips — so Short can be
                  // closed; a server without its storage hands it back to this page.
                  onServer: true,
                },
              }
            : {}),
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'The saved Shots can’t be read, so nothing was saved over them.'
        );
        return;
      }
      if ('error' in result) {
        setError(result.error);
        return;
      }
      setError(null);
      updateDay({ ...result.stills, shortLink: result.link satisfies DayShortLink });
      if (result.runId) {
        // Its run renders here (ShortRun): started by ?start=, as on Scene.
        const url = new URL(window.location.href);
        url.searchParams.set('start', result.runId);
        window.history.replaceState(window.history.state, '', url);
        setStartedHere(result.runId);
        return;
      }
      // A script with no run yet opens on Script.
      const params = new URLSearchParams({ character: castId, script: result.scriptId });
      router.push(`${scriptPagePath()}?${params.toString()}`);
    } finally {
      savingRef.current = false;
    }
  };
  const scenePath = (extra: Record<string, string> = {}) =>
    link
      ? `${scenePagePath()}?${new URLSearchParams({ character: castId, script: link.scriptId, ...extra }).toString()}`
      : scenePagePath();
  // Its next short is written on Script (the run's page stays Scene).
  const scriptPath = (extra: Record<string, string> = {}) =>
    link
      ? `${scriptPagePath()}?${new URLSearchParams({ character: castId, script: link.scriptId, ...extra }).toString()}`
      : scriptPagePath();
  // The short's run renders on Short while it is live (or just started here).
  const runHere = Boolean(
    ours && link && (startedHere || cutPending || (progress && LIVE_RUN.has(progress.state)))
  );
  return {
    castId,
    link,
    linked,
    otherCastName,
    runHere,
    startedHere,
    review: reviewing
      ? {
          shots,
          estimate: estimate!,
          stillsOnly,
          toggle: (slotId: string) =>
            setStillsOnly(previous => {
              const next = new Set(previous);
              if (next.has(slotId)) next.delete(slotId);
              else next.add(slotId);
              return next;
            }),
          animate: animateChosen,
          chosen: chosenAnimateScenes(shots, stillsOnly).length,
        }
      : null,
    arcNote: arc && !arc.changes ? arc.note : '',
    twoPeople: shortTwoPeople(
      toolSettings,
      loadSettingsCache().shared.lockedWardrobeId,
      castId,
      id => Boolean(getCharacter(id))
    ),
    sync,
    progress,
    animate,
    setAnimate,
    oneRoom,
    setOneRoom,
    shotCount,
    error,
    go,
    scenePath,
    scriptPath,
    cutPath: link
      ? `/cut?${new URLSearchParams({ from: 'scenes', character: castId, script: link.scriptId }).toString()}`
      : '/cut',
  };
}

/** What Render the short makes (the run's `animate`): stills first by default (Step 5d). */
const RENDER_MAKES = [
  { value: 'none', label: 'Stills' },
  { value: 'lines', label: 'Animate the lines' },
  { value: 'all', label: 'Animate every shot' },
] as const;

/**
 * Render the short, with what it makes joined to its right edge (one split control, Short row A,
 * 2026-12-12) — the other way to render these moments. Outlined: the page's one solid button is
 * Short's main action (short-main-action.ts). Not held back by what holds Queue day: Scene renders
 * it, and says what stops it.
 */
export function DayShortBarActions({ short, busy }: { short: DayShortView; busy?: boolean }) {
  if (!short.castId) return null;
  return (
    <SplitAction
      disabled={busy}
      testId="day-make-short"
      title="Render these moments as a short, here: every shot of each, its best take kept by its checks, one redo, then the cut"
      onClick={() => short.go(true)}
      value={short.animate}
      options={RENDER_MAKES}
      onChange={value => short.setAnimate(value as EpisodeAutopilot['animate'])}
      selectLabel="What Render the short makes"
      selectTestId="day-make-short-animate"
      selectTitle="Each kept take animated before the next (a talking clip for a line) — many times longer than stills"
    >
      Render the short
      {short.shotCount > 1 ? (
        <span
          // Left out when the row is too narrow for it (the readiness line still counts rooms).
          className="font-normal text-[var(--text-muted)] @max-[18rem]:hidden"
          data-testid="day-make-short-shots"
        >
          {' '}
          ({short.shotCount} shots)
        </span>
      ) : null}
    </SplitAction>
  );
}

const SHORT_OPTION_ITEM = `${ACTION_MENU_ITEM_CLASS} max-md:!min-h-11`;
const SHORT_OPTION_GROUP_LABEL = 'px-3 pt-1 pb-0.5 text-[0.6875rem] text-[var(--text-muted)]';

/**
 * Short options ▾ (Short row A, 2026-12-12): the row's links and its rarer render choice, out of
 * the row. Its script first (the owner opens it most), then Cut this short, Add to a cut, Write its
 * next short; before there is a script, These moments as a script. Then One room a scene, a
 * checkbox item that toggles with the menu left open. Reachable during a run too.
 */
function DayShortOptions({ short, busy }: { short: DayShortView; busy?: boolean }) {
  const goTo = useId();
  const whenRenders = useId();
  const { linked, link } = short;
  return (
    <ActionMenu
      portal
      align="left"
      label="Short options"
      testId="day-short-options"
      panelTestId="day-short-options-panel"
      // The same grey-bordered look as Advanced ▾ (a ▾ opener is line 3, a step).
      summaryClassName="ui-btn-secondary ui-btn-sm max-md:!min-h-11"
      panelClassName="max-md:min-w-[16rem]"
    >
      <div role="group" aria-labelledby={goTo} className="flex flex-col gap-0.5">
        <div id={goTo} className={SHORT_OPTION_GROUP_LABEL}>
          Go to
        </div>
        {linked ? (
          <>
            <Button
              variant="plain"
              role="menuitem"
              className={SHORT_OPTION_ITEM}
              disabled={busy}
              data-testid="day-as-short"
              title="Open it on Script (the board’s changes go in first)"
              onClick={() => short.go(false)}
            >
              Its script →
            </Button>
            <a
              role="menuitem"
              className={SHORT_OPTION_ITEM}
              href={short.cutPath}
              data-testid="day-cut-short"
              title="Cut on this short's shots only, in its order"
            >
              Cut this short →
            </a>
            {link ? (
              <a
                role="menuitem"
                className={SHORT_OPTION_ITEM}
                href={`/cut?${new URLSearchParams({ add: link.scriptId }).toString()}`}
                data-testid="day-add-to-cut"
                title="Put one of its scenes into the cut you have open on Cut (an episode's), after the scene you pick"
              >
                Add to a cut →
              </a>
            ) : null}
            <a
              role="menuitem"
              className={SHORT_OPTION_ITEM}
              href={short.scriptPath({ write: 'next' })}
              data-testid="day-next-short"
              title="Write the short that comes after this one — how it ended, as many scenes, its mood"
            >
              Write its next short →
            </a>
          </>
        ) : (
          <Button
            variant="plain"
            role="menuitem"
            className={SHORT_OPTION_ITEM}
            disabled={busy}
            data-testid="day-as-short"
            title="Copy these moments into a script on Script — a shot each, any still its kept take — without rendering"
            onClick={() => short.go(false)}
          >
            These moments as a script →
          </Button>
        )}
      </div>
      <div
        role="group"
        aria-labelledby={whenRenders}
        className="mt-1 flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1"
      >
        <div id={whenRenders} className={SHORT_OPTION_GROUP_LABEL}>
          When it renders
        </div>
        <Button
          variant="plain"
          role="menuitemcheckbox"
          aria-checked={short.oneRoom}
          className={`${SHORT_OPTION_ITEM} gap-2`}
          disabled={busy}
          data-testid="day-make-short-one-room"
          title="Render each scene's empty room once and set every shot of that scene in it — the same room shot to shot. It takes the pose map's place (the pose is kept in words)."
          onClick={() => short.setOneRoom(!short.oneRoom)}
        >
          <span
            aria-hidden
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border text-[0.6875rem] leading-none ${
              short.oneRoom
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                : 'border-[var(--border-strong)]'
            }`}
          >
            {short.oneRoom ? '✓' : ''}
          </span>
          One room a scene
        </Button>
      </div>
    </ActionMenu>
  );
}

/**
 * Before animating: the short's stills are kept — watch them as a talking animatic first (Cut,
 * the lines read on the stills), then pick the moments to animate, with how long it takes.
 */
function AnimaticReview({ short }: { short: DayShortView }) {
  const review = short.review!;
  const moments = [
    ...new Map(review.shots.filter(shot => !shot.clip).map(shot => [shot.slotId, shot])).values(),
  ];
  const watch = `${short.cutPath}${short.cutPath.includes('?') ? '&' : '?'}readLines=1`;
  return (
    <div className="space-y-1.5" data-testid="day-short-animatic">
      <p className="type-caption">
        Its stills are kept.{' '}
        <NavLink href={watch} testId="day-short-animatic-watch">
          Watch the animatic
        </NavLink>{' '}
        <span className="text-[var(--text-muted)]">
          (Cut, its lines read over the stills) before any clip is made.
        </span>
      </p>
      <p className="type-caption text-[var(--text-muted)]" data-testid="day-short-animate-estimate">
        Animating takes about {formatEta(review.estimate.lines.sec)} for the lines (
        {review.estimate.lines.count} clip{review.estimate.lines.count === 1 ? '' : 's'}), about{' '}
        {formatEta(review.estimate.all.sec)} for every moment ({review.estimate.all.count} clip
        {review.estimate.all.count === 1 ? '' : 's'}) — more when a clip is redone.
      </p>
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1"
        role="group"
        aria-label="Moments to animate"
      >
        {moments.map(shot => (
          <label key={shot.slotId} className="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              checked={!review.stillsOnly.has(shot.slotId)}
              data-testid={`day-short-animate-moment-${shot.slotId}`}
              onChange={() => review.toggle(shot.slotId)}
            />
            {shot.label}
            {shot.line ? (
              <span className="type-caption text-[var(--text-muted)]">· a line</span>
            ) : null}
          </label>
        ))}
        <StepButton
          size="sm"
          disabledReason={review.chosen === 0 ? 'Tick a moment to animate.' : null}
          testId="day-short-animate-go"
          title="Animate the ticked moments on the server (this page can be closed); the unticked stay stills. Cut cuts the short again when they're done."
          onClick={review.animate}
        >
          Animate {review.chosen} shot{review.chosen === 1 ? '' : 's'}
        </StepButton>
      </div>
    </div>
  );
}

/** Its short, under the cards: in step or not, its run, its links — or the question to answer. */
const READINESS_MARK: Record<ShortReadinessItem['state'], string> = {
  ready: '✓',
  'at-start': '◌',
  missing: '⚠',
};
const READINESS_TONE: Record<ShortReadinessItem['state'], string> = {
  ready: 'text-[var(--tint-success-text)]',
  'at-start': 'text-[var(--text-muted)]',
  missing: 'text-[var(--tint-warning-text)]',
};

/**
 * Before Render the short (UI audit 2026-11-12): her plate, the outfit, a face for each other
 * person on screen, a room for each scene — ✓ ready, ◌ made when the run starts, ⚠ missing.
 */
function ShortReadinessLine({
  items,
  className = '',
}: {
  items: readonly ShortReadinessItem[];
  className?: string;
}) {
  if (!items.length) return null;
  return (
    <ul
      className={`type-caption flex flex-wrap gap-x-3 gap-y-0.5 ${className}`}
      aria-label="What the run needs"
      data-testid="day-short-readiness"
    >
      {items.map(item => (
        <li
          key={item.id}
          className={READINESS_TONE[item.state]}
          title={item.detail}
          data-state={item.state}
          data-testid={`day-short-readiness-${item.id}`}
        >
          <span aria-hidden>{READINESS_MARK[item.state]} </span>
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export function DayShortPanel({
  short,
  busy,
  leadName,
  hasPlate,
  outfit,
  folded = false,
  solidRunStart = true,
}: {
  short: DayShortView;
  /** Its run's Start / Resume is the page's one solid button (short-main-action.ts). */
  solidRunStart?: boolean;
  busy?: boolean;
  leadName?: string;
  hasPlate?: boolean;
  /** The phone: the two people's outfits start folded. */
  folded?: boolean;
  /** The short's outfit (a kit or photo set for every moment), or unset. */
  outfit?: { set: boolean; summary: string };
}) {
  const { linked, sync, progress, error } = short;
  const scriptId = short.link?.scriptId ?? '';
  const outfitSet = outfit?.set === true;
  const outfitSummary = outfit?.summary ?? '';
  const readiness = useMemo(() => {
    if (!short.castId || hasPlate === undefined || typeof window === 'undefined') return [];
    void sync.scriptName;
    const script = scriptId
      ? (loadSceneScriptStore().scripts.find(entry => entry.id === scriptId) ?? null)
      : null;
    const sceneTool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE) as {
      scriptPartners?: unknown;
      scriptRooms?: unknown;
    };
    return shortReadiness({
      leadName: leadName ?? '',
      hasPlate,
      outfit: { set: outfitSet, summary: outfitSummary },
      script: script
        ? { id: script.id, source: script.source, castMap: script.castMap ?? {} }
        : null,
      castId: short.castId,
      scriptPartners: sceneScriptPartners(sceneTool.scriptPartners),
      scriptRooms: sceneScriptRooms(sceneTool.scriptRooms),
    });
  }, [hasPlate, leadName, outfitSet, outfitSummary, scriptId, short.castId, sync.scriptName]);
  if (!short.castId) return null;
  return (
    <div
      className="mt-3 space-y-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
      data-testid="day-short-panel"
    >
      {/*
        Short row A (2026-12-12): the title, then Render the short and what it makes as one split
        control, Short options ▾ beside it, the readiness line under them. On a phone the menu
        drops to its own line after the readiness line, at the content edge.
      */}
      <div
        className="@container flex flex-wrap items-center gap-x-3 gap-y-1.5"
        data-testid="day-short-head"
      >
        {short.otherCastName ? (
          <p
            className="type-caption basis-full text-[var(--tint-warning-text,var(--accent-text))]"
            role="status"
            data-testid="day-short-other-cast"
          >
            These moments are from {short.otherCastName}.
          </p>
        ) : null}
        {linked ? (
          <p className="type-caption basis-full" data-testid="day-short-sync">
            <span className="text-[var(--text-secondary)]">Script:</span>{' '}
            <span
              className="font-medium text-[var(--text-primary)]"
              data-testid="day-short-script-name"
            >
              {sync.scriptName}
            </span>
            <span className="text-[var(--text-muted)]">
              {' · the board and its shots stay in step'}
            </span>
            {sync.cardless ? (
              <span
                className="block text-[var(--tint-warning-text,var(--accent-text))]"
                role="status"
                data-testid="day-short-cardless"
              >
                {sync.cardless === 1 ? 'One scene' : `${sync.cardless} scenes`} of it{' '}
                {sync.cardless === 1 ? 'has' : 'have'} no card: the board holds {DAY_LENGTH_MAX}{' '}
                moments. {sync.cardless === 1 ? 'It is' : 'They are'} still in the script — open it
                on Script.
              </span>
            ) : null}
          </p>
        ) : (
          <p className="type-caption basis-full" data-testid="day-short-title">
            <span className="text-[var(--text-secondary)]">Script:</span>{' '}
            <span className="font-medium text-[var(--text-primary)]">none yet</span>
            <span className="text-[var(--text-muted)] max-md:hidden">
              {' · '}Renders these moments here — the best take of each by its checks — and cuts
              them; or copy them as a script.
            </span>
          </p>
        )}
        <DayShortBarActions short={short} busy={busy} />
        {/* On a phone its text lines up with the title's: the ghost padding and border pulled back. */}
        <div className="max-md:order-last max-md:-ml-[calc(var(--space-4)+1px)]">
          <DayShortOptions short={short} busy={busy} />
        </div>
        <ShortReadinessLine items={readiness} className="basis-full" />
      </div>
      {/* Before it renders: the lead and the Cast partner side by side (Outfit brief item 6). */}
      {short.twoPeople && !short.runHere ? (
        <CastPairOutfits
          leadId={short.castId}
          partnerId={short.twoPeople.partnerId}
          leadShot={short.twoPeople.leadShot}
          folded={folded}
        />
      ) : null}
      {short.review ? <AnimaticReview short={short} /> : null}
      {scriptId ? <ScriptNotOnServerNotice scriptId={scriptId} /> : null}
      {short.arcNote ? (
        <p
          className="type-caption text-[var(--text-muted)]"
          role="note"
          data-testid="day-short-arc-note"
        >
          {short.arcNote}
        </p>
      ) : null}
      {short.runHere && short.link ? (
        // Rendered here: the run's own controls and how far it has got.
        <ShortRun
          key={short.startedHere ?? short.link.scriptId}
          scriptId={short.link.scriptId}
          solidStart={solidRunStart}
        />
      ) : progress ? (
        <p className="type-caption" role="status" data-testid="day-short-run">
          {progress.state === 'done'
            ? `Its run is done — ${progress.failed ? `${progress.of - progress.failed} of ${progress.of}` : progress.of} shot${progress.of === 1 ? '' : 's'}${progress.failed ? `, ${progress.failed} failed — redo ${progress.failed === 1 ? 'it' : 'them'} on Shot` : ''}${progress.flagged ? `, ${progress.flagged} to check on Shot` : ''}.`
            : progress.state === 'cancelled'
              ? `Its run was cancelled at ${progress.done} of ${progress.of}.`
              : `Making the short: ${progress.done} of ${progress.of} done — ${
                  progress.onServer
                    ? 'it renders on the server, so this page can be closed.'
                    : 'it renders with the Shot page open.'
                }`}{' '}
          {progress.state !== 'done' && progress.state !== 'cancelled' ? (
            <NavLink
              href={
                short.link
                  ? `/script?${new URLSearchParams({ script: short.link.scriptId }).toString()}#run`
                  : short.scenePath()
              }
              testId="day-short-run-open"
            >
              The run on Script
            </NavLink>
          ) : null}
        </p>
      ) : null}
      {error || sync.autoError ? (
        <p
          className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
          role="status"
          data-testid="day-as-short-error"
        >
          {error ?? sync.autoError}
        </p>
      ) : null}
    </div>
  );
}
