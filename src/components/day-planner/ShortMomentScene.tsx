'use client';

import { ButtonLink } from '@/components/ui/Button';
import { CardAction, NavLink } from '@/components/ui/clickables';
import { useEffect, useMemo, useState } from 'react';
import type { DayShortLink } from '@/lib/day/scene-links';
import { coverShortMoment, planShortMomentWithLlm, scenePagePath } from '@/lib/day/scene-links';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { sceneScriptSides, screenSideKey, withScreenSideSwapped } from '@/lib/day/screen-sides';
import { normalizeSavedScenes, takeClipFailed } from '@/lib/day/scenes';
import { CLIP_FAILED_MARK } from '@/lib/day/animate-kept';
import { keptStaleLine, keptTakeStaleness } from '@/lib/day/take-made-from';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { SCENE_SCRIPTS_CHANGED_EVENT } from '@/lib/day/scene-script-store';
import { shortMomentHasMore, shortMomentsOf, type ShortMoment } from '@/lib/day/short-moments';
import { cueAsName } from '@/lib/day/script-shots';
import type { DaySlotId } from '@/lib/day/planner';

/**
 * A linked Short's moments as its script has them (Step 5b-i, 2026-11-09), by the board moment
 * each was made from. `stamp` is what changes when they may have (the board's stills, its slots):
 * the script and Scenes are read again then.
 */
export function useShortMoments(
  link: DayShortLink | undefined,
  castId: string,
  stamp: string
): {
  bySlot: Partial<Record<DaySlotId, ShortMoment>>;
  /** Every moment of the script, in script order (the shot list reads them all). */
  moments: ShortMoment[];
  leadSpeakers: string[];
  /** The last run's takes to check, by Scene id: why (2026-11-11, flags on the card's strip). */
  flagged: Record<string, string>;
} {
  const scriptId = castId && link?.castId === castId ? link.scriptId : '';
  // Its script changed here (Cover this moment, Script in another tab): read again.
  const [scriptsSeen, setScriptsSeen] = useState(0);
  useEffect(() => {
    const read = () => setScriptsSeen(n => n + 1);
    window.addEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
    return () => window.removeEventListener(SCENE_SCRIPTS_CHANGED_EVENT, read);
  }, []);
  return useMemo(() => {
    void stamp;
    void scriptsSeen;
    const none = { bySlot: {}, moments: [], leadSpeakers: [], flagged: {} };
    if (!scriptId || typeof window === 'undefined') return none;
    const script = loadSceneScriptStore().scripts.find(entry => entry.id === scriptId);
    if (!script) return none;
    const sceneTool = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const scenes = normalizeSavedScenes(sceneTool.scenes);
    // The run of this short (its script) says which kept takes to check.
    const run = sceneTool.run?.scriptId === scriptId ? sceneTool.run : undefined;
    const flagged = Object.fromEntries(
      Object.entries(run?.flagged ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1])
      )
    );
    const out: Partial<Record<DaySlotId, ShortMoment>> = {};
    const moments = shortMomentsOf(script, scenes);
    for (const moment of moments) {
      if (moment.daySlot && !out[moment.daySlot]) out[moment.daySlot] = moment;
    }
    // The lead's speaking part(s): Who's who's for this Cast.
    const leadSpeakers = Object.entries(script.castMap ?? {})
      .filter(([, id]) => id === castId)
      .map(([speaker]) => speaker.toUpperCase());
    return { bySlot: out, moments, leadSpeakers, flagged };
  }, [castId, scriptId, stamp, scriptsSeen]);
}

/**
 * On a Short card whose shot was changed both here and elsewhere (Scene revision design, step 3:
 * the card's edit and the Scene's, or the script's, each since the other — SavedScene.pendingEdit):
 * a badge that opens the shot on Shot, where both versions are shown to choose from.
 */
export function ShortTwoVersionsBadge({
  moment,
  castId,
}: {
  moment: ShortMoment | undefined;
  castId: string;
}) {
  if (!moment) return null;
  const scenes = [...moment.shots.map(entry => entry.scene), ...moment.loose];
  const waiting =
    scenes.find(scene => scene?.pendingEdit && scene.fromDaySlot === moment.daySlot) ??
    scenes.find(scene => scene?.pendingEdit);
  if (!waiting) return null;
  const href = `${scenePagePath()}?${new URLSearchParams({ character: castId, scene: waiting.id }).toString()}`;
  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-1.5">
      <p
        className="type-caption inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-2 py-0.5 text-[var(--tint-warning-text)]"
        title="This moment was changed here and elsewhere since — both are kept; choose one on Shot"
      >
        <NavLink href={href} testId={`short-two-versions-${moment.daySlot ?? moment.sceneId}`}>
          Two versions — choose on Shot
        </NavLink>
      </p>
    </div>
  );
}

/**
 * On a Short card whose kept take was made before its shot changed, or whose clip before its line
 * changed (stale takes, take-made-from.ts): a mark that opens the shot on Shot. Takes made before
 * the record was kept are unknown and never marked.
 */
export function ShortStaleTakeBadge({
  moment,
  castId,
}: {
  moment: ShortMoment | undefined;
  castId: string;
}) {
  if (!moment) return null;
  const scenes = [...moment.shots.map(entry => entry.scene), ...moment.loose].filter(
    (scene): scene is NonNullable<typeof scene> => Boolean(scene)
  );
  const stale = scenes
    // The moment's Scenes hold its masters: a cut is read against its master take too.
    .map(scene => ({ scene, line: keptStaleLine(keptTakeStaleness(scene, scenes)) }))
    .filter(entry => entry.line);
  const first = stale[0];
  if (!first) return null;
  const href = `${scenePagePath()}?${new URLSearchParams({ character: castId, scene: first.scene.id }).toString()}`;
  const more = stale.length > 1 ? ` (+${stale.length - 1} more)` : '';
  const named = scenes.length > 1 ? `${first.scene.name}: ` : '';
  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-1.5">
      <p
        className="type-caption inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-2 py-0.5 text-[var(--tint-warning-text)]"
        title="The shot changed after its kept take was made — open it on Shot to make a new take or clip, or keep it as it is"
      >
        <NavLink href={href} testId={`short-stale-take-${moment.daySlot ?? moment.sceneId}`}>
          {named}
          {first.line}
          {more}
        </NavLink>
      </p>
    </div>
  );
}

/**
 * On a Short card whose shot's kept take has a clip that failed to render (scenes.ts
 * takeClipFailed): "Clip failed, showing the still", with why in its accessible text — never
 * silent (the user's rule, 2026-12-08). Opens the shot on Shot to animate it again. Gone once a
 * clip lands.
 */
export function ShortClipFailedBadge({
  moment,
  castId,
}: {
  moment: ShortMoment | undefined;
  castId: string;
}) {
  if (!moment) return null;
  const scenes = [...moment.shots.map(entry => entry.scene), ...moment.loose].filter(
    (scene): scene is NonNullable<typeof scene> => Boolean(scene)
  );
  const failed = scenes
    .map(scene => ({
      scene,
      reason: takeClipFailed(scene.takes.find(take => take.id === scene.keptTakeId)),
    }))
    .filter((entry): entry is { scene: (typeof scenes)[number]; reason: string } =>
      Boolean(entry.reason)
    );
  const first = failed[0];
  if (!first) return null;
  const href = `${scenePagePath()}?${new URLSearchParams({ character: castId, scene: first.scene.id }).toString()}`;
  const more = failed.length > 1 ? ` (+${failed.length - 1} more)` : '';
  const named = scenes.length > 1 ? `${first.scene.name}: ` : '';
  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-1.5">
      <p
        className="type-caption inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-2 py-0.5 text-[var(--tint-warning-text)]"
        data-reason={first.reason}
        title={`${CLIP_FAILED_MARK}: ${first.reason}. Open it on Shot to animate it again.`}
      >
        <NavLink href={href} testId={`short-clip-failed-${moment.daySlot ?? moment.sceneId}`}>
          {named}
          {CLIP_FAILED_MARK}
          <span className="sr-only">: {first.reason}</span>
          {more}
        </NavLink>
      </p>
    </div>
  );
}

/**
 * Under a Short card: the moment as a scene — its lines by speaker, its shots with the take kept
 * on each (a shot opens its Scene). Shown only when there is more than the card says already; a
 * moment that is one shot offers Cover this moment (its wide, a close, a reaction).
 */
export default function ShortMomentScene({
  moment,
  castId,
  leadSpeakers,
  flagged = {},
}: {
  moment: ShortMoment | undefined;
  castId: string;
  leadSpeakers: readonly string[];
  /** Kept takes the run listed to check, by Scene id: why. */
  flagged?: Readonly<Record<string, string>>;
}) {
  if (!moment) return null;
  if (!shortMomentHasMore(moment, leadSpeakers)) {
    const scriptId = moment.shots[0]?.scene?.fromScript?.scriptId;
    const ruled = moment.shots.some(entry => entry.shot.byRules);
    if (ruled)
      return (
        <div className="border-t border-[var(--border-subtle)] px-3 py-1.5">
          <RulesReplan moment={moment} />
        </div>
      );
    return scriptId && moment.shots.length === 1 ? (
      <CoverMoment moment={moment} scriptId={scriptId} leadSpeakers={leadSpeakers} />
    ) : null;
  }
  const toCheck = moment.shots.filter(entry => entry.scene && flagged[entry.scene.id]).length;
  const sceneHref = (sceneId: string) =>
    `${scenePagePath()}?${new URLSearchParams({ character: castId, scene: sceneId }).toString()}`;
  return (
    <div
      className="border-t border-[var(--border-subtle)] px-3 py-2"
      data-testid={`short-moment-scene-${moment.daySlot ?? moment.sceneId}`}
    >
      {moment.lines.length ? (
        <ul className="space-y-0.5" aria-label="Lines">
          {moment.lines.map((line, index) => (
            <li key={index} className="type-caption leading-snug">
              {/* As a name ("Mr Harris"), not the script's cue ("MR. HARRIS"). */}
              <span className="font-medium">{cueAsName(line.speaker)}</span>
              {line.offscreen ? <span className="text-[var(--text-muted)]"> (V.O.)</span> : null}
              {line.how ? (
                <span className="italic text-[var(--text-muted)]">
                  {' '}
                  ({line.how.charAt(0).toLowerCase() + line.how.slice(1)})
                </span>
              ) : null}
              <span className="text-[var(--text-muted)]">: </span>
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
      <ScreenSideSwap moment={moment} leadSpeakers={leadSpeakers} />
      <RulesReplan moment={moment} />
      {moment.shots.length > 1 ? (
        <div className="mt-1.5">
          <p className="type-caption text-[var(--text-muted)]">
            {moment.shots.length} shots · {moment.rendered} kept
            {toCheck ? (
              <span className="text-[var(--tint-warning-text)]" data-testid="short-moment-to-check">
                {' '}
                · {toCheck} to check
              </span>
            ) : null}
          </p>
          <ol className="mt-1 flex gap-1 overflow-x-auto" aria-label="Shots">
            {moment.shots.map((entry, index) => {
              const why = entry.scene ? flagged[entry.scene.id] : undefined;
              const label = `Shot ${index + 1}: ${entry.shot.purpose}${entry.shot.speaker ? `, ${entry.shot.speaker}` : ''}${why ? ` — to check: ${why}` : ''}`;
              const thumb = entry.kept ? (
                // eslint-disable-next-line @next/next/no-img-element -- a ComfyUI take, not a static asset
                <img
                  src={entry.kept.framedUrl || entry.kept.imageUrl}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="type-caption text-[var(--text-muted)]">{index + 1}</span>
              );
              return (
                <li key={entry.shot.id} className="shrink-0">
                  {entry.scene ? (
                    <ButtonLink
                      variant="plain"
                      href={sceneHref(entry.scene.id)}
                      data-flagged={why ? 'true' : undefined}
                      className={`flex h-10 w-14 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] bg-[var(--bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${why ? 'ring-2 ring-[var(--tint-warning-border)]' : ''}`}
                      aria-label={`${label} — open on Shot`}
                      title={label}
                    >
                      {thumb}
                    </ButtonLink>
                  ) : (
                    <span
                      className="flex h-10 w-14 items-center justify-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)]"
                      aria-label={`${label} — not made yet`}
                      title={label}
                    >
                      {thumb}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

/** Cover this moment: the one-shot moment planned as its wide, a close and a reaction. */
function CoverMoment({
  moment,
  scriptId,
  leadSpeakers,
}: {
  moment: ShortMoment;
  scriptId: string;
  leadSpeakers: readonly string[];
}) {
  const [error, setError] = useState<string | null>(null);
  const slot = moment.daySlot ?? moment.sceneId;
  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-1.5">
      <CardAction
        label="Cover this moment"
        testId={`short-cover-${slot}`}
        title="Plan this moment as two or three shots — its wide, a close on her, a reaction on whoever else speaks — cut together in order; Render the short makes them"
        onClick={() =>
          setError(coverShortMoment({ scriptId, sceneId: moment.sceneId, leadSpeakers }))
        }
      />
      {error ? (
        <p className="type-caption text-[var(--text-muted)]" role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The scene's screen direction (screen-sides.ts): which side she is on in its two-person shots,
 * read from its first kept one — her alone then looks toward the other side. Swap it here when
 * the read is wrong (kept as set). Only for a moment with someone else in it.
 */
function ScreenSideSwap({
  moment,
  leadSpeakers,
}: {
  moment: ShortMoment;
  leadSpeakers: readonly string[];
}) {
  const [, setSeen] = useState(0);
  const scriptId = moment.shots.find(entry => entry.scene?.fromScript)?.scene?.fromScript?.scriptId;
  const key = screenSideKey(scriptId ? { scriptId, sceneId: moment.sceneId } : undefined);
  const leads = new Set(leadSpeakers.map(name => name.toUpperCase()));
  const withSomeone =
    moment.speakers.some(speaker => !leads.has(speaker.toUpperCase())) ||
    moment.shots.some(entry => entry.scene?.slot.poseLead);
  if (!key || typeof window === 'undefined') return null;
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const sides = sceneScriptSides(cache.scriptSides);
  const side = sides[key];
  if (!side && !withSomeone) return null;
  const swap = () => {
    const now = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const current = sceneScriptSides(now.scriptSides)[key]?.lead ?? 'left';
    saveToolSettings('scene', {
      ...now,
      scriptSides: withScreenSideSwapped(now.scriptSides as never, key, current),
    });
    setSeen(n => n + 1);
  };
  return (
    <p
      className="type-caption mt-1 text-[var(--text-muted)]"
      data-testid={`short-side-${moment.daySlot ?? moment.sceneId}`}
    >
      {side
        ? `Her side in its two-shots: ${side.lead}${side.set ? ' (set)' : ' (read)'} — her shots alone look ${side.lead === 'left' ? 'right' : 'left'}. `
        : 'Her side in its two-shots: read from the first one kept. '}
      <CardAction
        label="Swap"
        testId={`short-side-swap-${moment.daySlot ?? moment.sceneId}`}
        title="Put her on the other side in this scene's shots rendered from now on (kept as set)"
        onClick={swap}
      />
    </p>
  );
}

/**
 * The moment's shots the rules planned again after an edit (2026-12-06): said, with Plan with the
 * LLM — the shots that still matched stay as they were.
 */
function RulesReplan({ moment }: { moment: ShortMoment }) {
  const adultAllowed = useNsfwGeneratorEnabled();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ruled = moment.shots.filter(entry => entry.shot.byRules);
  const scriptId = moment.shots.find(entry => entry.scene?.fromScript)?.scene?.fromScript?.scriptId;
  if (!ruled.length || !scriptId) return null;
  const slot = moment.daySlot ?? moment.sceneId;
  const which = ruled
    .map(entry => moment.shots.indexOf(entry) + 1)
    .map(n => `shot ${n}`)
    .join(', ');
  return (
    <div
      className="mt-1.5 flex flex-wrap items-center gap-2"
      role="status"
      data-testid={`short-rules-replan-${slot}`}
    >
      <p className="type-caption text-[var(--text-muted)]">
        After your edit, {ruled.length === 1 ? `${which} was` : `${which} were`} planned again by
        the rules, not the LLM.
      </p>
      <CardAction
        label="Plan with the LLM"
        loading={busy}
        loadingLabel="Planning"
        testId={`short-plan-llm-${slot}`}
        title="Ask the LLM to plan this moment's shots; the ones that still matched stay as they are"
        onClick={() => {
          setBusy(true);
          setError(null);
          void planShortMomentWithLlm({ scriptId, sceneId: moment.sceneId, adultAllowed })
            .then(setError)
            .catch(err =>
              setError(
                err instanceof Error ? err.message : 'Could not plan the moment with the LLM.'
              )
            )
            .finally(() => setBusy(false));
        }}
      />
      {error ? (
        <p className="type-caption ui-status-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
