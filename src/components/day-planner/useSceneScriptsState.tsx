'use client';

import {
  archiveSceneScript,
  listArchivedSceneScripts,
  loadSceneScriptStore,
  restoreArchivedSceneScript,
  type ArchivedScript,
} from '@/lib/day/scene-script-store-client';
import { scriptsCacheOf } from '@/lib/day/scene-script-store';
import { castMeanwhileNotes, partStands } from '@/lib/day/script-cast-meanwhile';
import { carryThroughScript } from '@/lib/day/story-carry';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { findingDecisionMap, subscribeFindingDecisions } from '@/lib/checks/finding-decisions';
import {
  coverageFindings,
  coverageSubject,
  sceneCoverage,
  unsetPlaceShots,
} from '@/lib/day/script-coverage';
import { scriptNotes } from '@/lib/day/script-notes';
import type { ContinuityFinding } from '@/lib/checks/findings';
import { loadSettingsCache } from '@/lib/settings/cache';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import {
  nextEpisodeSeed,
  readEpisodeWriteSeed,
  type EpisodeWriteSeed,
} from '@/lib/day/episode-writer';
import { orphanedShots } from '@/lib/day/script-reimport';
import { requestShotDraft, scriptMoodIsAdult } from '@/lib/day/script-shots-llm';
import { RUN_MAX_ITEMS, shotsToPrepare, type SceneRun } from '@/lib/day/scene-run';
import {
  autopilotMinutesBeforeRun,
  autopilotRun,
  partsToConfirm,
  sceneTextOf,
  scenesInRun,
  scenesToRedraft,
  type EpisodeAutopilot,
} from '@/lib/day/episode-autopilot';
import {
  countFallback,
  fallbackLines,
  LLM_FALLBACK_REASON_TEXT,
  llmFailureReason,
  newFallbackTally,
  tallyFromOutcomes,
  type LlmFallbackReason,
  type LlmFallbackTally,
} from '@/lib/llm/fallback-tally';
import {
  carryOnAutopilotOnServer,
  fetchAutopilotJob,
  markAutopilotStartedOnServer,
  markAutopilotVoicesOnServer,
  startAutopilotOnServer,
  stopAutopilotOnServer,
  type AutopilotJob,
} from '@/lib/day/autopilot-job-client';
import type { PlannedShot } from '@/lib/day/script-shots';
import type { SavedScene, SceneScriptLink } from '@/lib/day/scenes';
import {
  draftShots,
  shotSceneDraft,
  shotsForScene,
  shotsMark,
  withSceneShots,
  type ShotSceneDraft,
} from '@/lib/day/script-shots';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { normalizeScriptBible } from '@/lib/day/script-bible';
import { scriptDeleteQuestion } from '@/lib/day/script-loss';
import {
  addScriptPatch,
  createScript,
  normalizeSavedScripts,
  removeScriptPatch,
  SCRIPTS_PER_CAST,
  scriptArchiveFilename,
  scriptArchiveText,
  setScriptCastPatch,
  setScriptShotsPatch,
  SCRIPT_SOURCE_MAX,
  scriptsForCast,
  seriesSoFar,
  type ScriptsCache,
  scriptDroppedByAdding,
  scriptsInUse,
} from '@/lib/day/scene-scripts';
import { parseScript, type ParsedScript, type ScriptScene } from '@/lib/script/parse';
import { resolveSpeakers, speakerKey, type ScriptCastMember } from '@/lib/day/script-cast';
import { castVoiceOf } from '@/lib/cast/voice';
import { membersToVoice, voiceGivenNoteFor, voicesWaitBeforeRun } from '@/lib/cast/voice-given';
import { normalizeSavedScenes, scenesForCast } from '@/lib/day/scenes';
import { giveBaseVoices } from '@/lib/film/base-voices-client';
import { useLocations } from '@/components/location/useLocations';
import type { SavedScript } from '@/lib/day/scene-scripts';
import {
  partDisplayName,
  recurringScriptParts,
  scriptPartExcerpt,
} from '@/lib/day/script-new-cast';
import {
  createBlankCharacter,
  type CharacterRecord,
  getCharacter,
  loadCharacters,
  upsertCharacter,
} from '@/lib/character/os';
import { syncSharedIdentityToCast } from '@/lib/character/identity';
import type { CharacterAppearanceFormDraft } from '@/lib/character/appearance';
import { queueCastLookPlate } from '@/lib/cast/plate-queue';
import { supportingPartFields } from '@/lib/character/role';
import { tryAttachPendingOutfitPlate } from '@/lib/look/outfit-plate';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { DEFAULT_FITTING_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { withWriterEdits, writerEditsBetween } from '@/lib/day/writer-edits';

import { NO_DECISIONS, decisionsSnapshot } from '@/components/day-planner/SceneScriptParts';

/** The scripts as stored now: after a wait, this render's `cache` is from before it. */
export const storedScripts = (): ScriptsCache => scriptsCacheOf(loadSceneScriptStore());
export const storedScript = (id: string): SavedScript | null =>
  storedScripts().scripts?.find(entry => entry.id === id) ?? null;

/** How often the text may change under the autopilot's planning before it stops and says so. */
const PLAN_AGAIN_MAX = 10;

export type SceneScriptsProps = {
  /** Start a prepared run as given (the episode autopilot's, its settings on it). */
  onStartRun?: (run: SceneRun, options?: { wideStills?: boolean }) => void;
  /** Renders a new Cast member's plate (Make them Cast). */
  sendComfyUi?: Parameters<typeof queueCastLookPlate>[0]['sendComfyUi'];
  castId: string;
  castName?: string;
  /** The Cast, for matching speaking parts. */
  cast: readonly ScriptCastMember[];
  cache: ScriptsCache;
  update: (patch: ScriptsCache) => void;
  /** The Cast's Scenes (what each planned shot became). */
  scenes: readonly SavedScene[];
  /** Make a Scene from a shot and open it; `also` links the shot in the same write. */
  makeScene: (
    input: Pick<ShotSceneDraft, 'name' | 'slot' | 'partnerCharacterId'> & {
      fromScript: SceneScriptLink;
      mood?: string;
    },
    also: (sceneId: string) => ScriptsCache | null
  ) => string | null;
  openScene: (sceneId: string) => void;
  /** Prepare a run over the script (M5 W3): its planned shots made into Scenes, nothing rendered. */
  prepareRun?: (
    script: SavedScript,
    made: Array<{ shot: PlannedShot; draft: ShotSceneDraft }>,
    onlySceneId?: string
  ) => { created: number; run: SceneRun } | null;
  /** The Shots as stored now, every Cast's (null: they can't be read); unset: `scenes`. */
  scenesNow?: () => SavedScene[] | null;
  /** The LLM settings a request carries (Draft with the LLM); unset: that button is not shown. */
  llmBody?: Record<string, unknown>;
  /**
   * The run, where the open script shows it (Script brief item 6): its panel, or a line pointing
   * to it. `openId` null: no script open.
   */
  runPanel?: (openId: string | null, openScript: (id: string) => void) => import('react').ReactNode;
};

/**
 * The Script section's state: what SceneScripts and its reading part read, worked out from its
 * props (split out of SceneScripts.tsx, which was 1,550 lines; no behaviour change: the same hooks
 * in the same order).
 */
export function useSceneScriptsState(props: SceneScriptsProps) {
  const {
    castId,
    castName,
    cast,
    cache,
    update,
    scenes,
    makeScene,
    openScene,
    prepareRun,
    scenesNow,
    llmBody,
    sendComfyUi,
    onStartRun,
    runPanel,
  } = props;
  // The store hands them over clean: only their per-Cast cap is applied here (M6 V7).
  const scripts = useMemo(
    () =>
      scriptsForCast(
        normalizeSavedScripts(cache.scripts, undefined, new Set<unknown>(cache.scripts)),
        castId
      ),
    [cache.scripts, castId]
  );
  // Each script's line (2026-11-12): two "Oriel’s day" read the same with names alone.
  const scriptMeta = useMemo(() => {
    const out = new Map<string, string>();
    for (const script of scripts) {
      const sceneCount = parseScript(script.source).scenes.length;
      const shotCount = script.shots?.length ?? 0;
      const kept = scenes.filter(
        scene => scene.fromScript?.scriptId === script.id && scene.keptTakeId
      ).length;
      const when = new Date(script.updatedAt || script.createdAt).toLocaleDateString(undefined, {
        dateStyle: 'medium',
      });
      out.set(
        script.id,
        [
          `${sceneCount} scene${sceneCount === 1 ? '' : 's'}`,
          shotCount ? `${shotCount} shot${shotCount === 1 ? '' : 's'}` : '',
          kept ? `${kept} kept` : '',
          when,
        ]
          .filter(Boolean)
          .join(' · ')
      );
    }
    return out;
  }, [scenes, scripts]);
  // /script?script=<id> opens that script (Film Director's next actions, M5 W2).
  const locations = useLocations();
  const [openId, setOpenId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const id = new URLSearchParams(window.location.search).get('script')?.trim() || null;
    // ?script=import is Short's Import a script… (the import box below), not a script's id.
    return id === 'import' ? null : id;
  });
  const [draft, setDraft] = useState<string | null>(null);
  // What the writer handed to the box, as it wrote it: what you change before keeping it is
  // kept for the writer to learn from (writer-edits.ts).
  const writtenRef = useRef<{ text: string; tone?: string } | null>(null);
  // A box closed, or another script put in it, isn't the writer's any more.
  useEffect(() => {
    if (draft === null) writtenRef.current = null;
  }, [draft]);
  /** The mood of a short written from Short, kept with its script (its Scenes made in it). */
  const [draftMoodAsked, setDraftMood] = useState<string | null>(null);
  /** A written episode's summary and the script it follows (the series), kept with it. */
  // The script the writer just wrote, to read through once (ScriptReadPanel).
  const [readAfterKeep, setReadAfterKeep] = useState<string | null>(null);
  const [draftSeries, setDraftSeries] = useState<{
    summary?: string;
    follows?: string;
    bible?: import('@/lib/day/script-bible').ScriptBible;
  } | null>(null);
  // An adult mood (Intimate) is kept only where the server allows adult content.
  const adultAllowed = useNsfwGeneratorEnabled();
  const moodKept = (mood: string | null | undefined) =>
    mood && (adultAllowed || !['intimate', 'raunchy'].includes(mood.toLowerCase())) ? mood : null;
  const draftMood = moodKept(draftMoodAsked);
  const [writingEpisode, setWritingEpisode] = useState(false);
  /** The Script section unfolded (it is under the Scene page's More) and brought into view. */
  const revealScripts = () => {
    const section = document.querySelector<HTMLElement>('[data-testid="scene-scripts"]');
    const fold = section?.closest('details');
    if (fold) fold.open = true;
    window.setTimeout(() => section?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  };
  // A short from Day (?write=short&premise=…&scenes=…): the writer opens on it, once.
  const [writeSeed, setWriteSeed] = useState<EpisodeWriteSeed | null>(null);
  /** A new writer for each seed (its fields start from it). */
  const [writeSeedKey, setWriteSeedKey] = useState(0);
  /** A writer job to open (the writer's notice, ?writer=<id>). */
  const [writerJobId, setWriterJobId] = useState<string | null>(null);
  /**
   * The autopilot's steps before the run on the server (autopilot-job-server.ts): this Cast's one
   * still to start its run. One this page started goes on by itself when it's ready; one found
   * here (its notice, a page opened later) waits for the click — the review point.
   */
  const [autopilotJob, setAutopilotJob] = useState<AutopilotJob | null>(null);
  /** The job this page started: it goes on from it by itself. */
  const [drivenId, setDrivenId] = useState<string | null>(null);
  const finishingRef = useRef(false);
  const scriptsRef = useRef(cache.scripts);
  useEffect(() => {
    scriptsRef.current = cache.scripts;
  });
  /** Write the next one: the writer seeded to go on from this script (nextEpisodeSeed). */
  const writeNext = (script: SavedScript) => {
    setWriteSeed(
      nextEpisodeSeed({
        ...script,
        scenes: parseScript(script.source).scenes,
        // The series so far, this one last: the next episode follows on from all of it.
        series: seriesSoFar(script, scriptsRef.current ?? []),
      })
    );
    setWriteSeedKey(key => key + 1);
    setWritingEpisode(true);
  };
  // Or Short's Import a script… (?script=import): the import box opens, once.
  useEffect(() => {
    const asked = () => {
      const params = new URLSearchParams(window.location.search);
      return {
        seed: readEpisodeWriteSeed(window.location.search, { adult: true }),
        importing: params.get('script') === 'import',
        // Short's "Its next short →": ?script=<id>&write=next.
        next: params.get('write') === 'next' ? params.get('script')?.trim() || '' : '',
        // The writer's notice (writer-job-server.ts): ?writer=<job id> opens it as it was.
        writer: params.get('writer')?.trim().slice(0, 80) || '',
      };
    };
    // The autopilot's notice (?autopilot=<job id>): the job, its script open (the review point).
    const pilotId = new URLSearchParams(window.location.search).get('autopilot')?.trim();
    if (pilotId) {
      const url = new URL(window.location.href);
      url.searchParams.delete('autopilot');
      window.history.replaceState(window.history.state, '', url);
      void fetchAutopilotJob({ id: pilotId.slice(0, 80) }).then(got => {
        if (!got?.job) return;
        setAutopilotJob(got.job);
        if (got.job.scriptId) setOpenId(got.job.scriptId);
      });
    }
    const first = asked();
    if (!first.seed && !first.importing && !first.next && !first.writer) return;
    const timer = window.setTimeout(() => {
      const { seed, importing, next, writer } = asked();
      if (!seed && !importing && !next && !writer) return;
      // Off the URL, so a reload doesn't open it again (in the timer: Strict Mode runs this twice).
      const url = new URL(window.location.href);
      for (const key of ['write', 'premise', 'scenes', 'tone', 'mood', 'script', 'writer'])
        url.searchParams.delete(key);
      window.history.replaceState(window.history.state, '', url);
      const following = next ? scriptsRef.current?.find(entry => entry.id === next) : undefined;
      if (writer) {
        setWriterJobId(writer);
        setWriteSeed(null);
        setWriteSeedKey(key => key + 1);
        setWritingEpisode(true);
      } else if (following) {
        writeNext(following);
      } else if (seed) {
        setWriteSeed(seed);
        setWriteSeedKey(key => key + 1);
        setWritingEpisode(true);
      } else if (importing) {
        setDraft(current => current ?? '');
        revealScripts();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [reimporting, setReimporting] = useState(false);
  /** A new version written by "Fix with the LLM", for the review to show (script-notes.ts). */
  const [reimportText, setReimportText] = useState<string | undefined>(undefined);
  const [fixingNote, setFixingNote] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  // The script as it was before the last new version went in, and the version that replaced it:
  // Undo is offered until the script changes again.
  const [reimportUndo, setReimportUndo] = useState<{
    before: SavedScript;
    applied: SavedScript;
    /** What went in (an edit in place says which scene); unset: a new version. */
    label?: string;
  } | null>(null);
  const [prepareNote, setPrepareNote] = useState<string | null>(null);
  const [casting, setCasting] = useState<string | null>(null);
  /** Said after Archive or bringing an archived script back (no script need be open). */
  const [shelfNote, setShelfNote] = useState<string | null>(null);
  /** Where the episode autopilot is (null: not running). */
  const [autopilotNote, setAutopilotNote] = useState<string | null>(null);
  /**
   * Voices just given before the run (cast/voice-given.ts): listed to hear or change. `waiting`:
   * the run makes talking clips, so it waits for Start the run (true) or Don't render it (false);
   * otherwise the run has started and the list stays until Done.
   */
  const [givenVoices, setGivenVoices] = useState<{ ids: string[]; waiting: boolean } | null>(null);
  const givenVoicesAnswerRef = useRef<((start: boolean) => void) | null>(null);
  const answerGivenVoices = (start: boolean) => {
    const answer = givenVoicesAnswerRef.current;
    givenVoicesAnswerRef.current = null;
    setGivenVoices(null);
    answer?.(start);
  };
  // M9 T3: the open script as a storyboard instead of its reading.
  const [board, setBoard] = useState(false);
  const open = scripts.find(script => script.id === openId) ?? null;
  const openParsed = useMemo(() => (open ? parseScript(open.source) : null), [open]);
  const draftParsed = useMemo(() => (draft?.trim() ? parseScript(draft) : null), [draft]);
  const madeSceneIds = useMemo(() => new Set(scenes.map(scene => scene.id)), [scenes]);
  const orphans = useMemo(
    () => (open && openParsed ? orphanedShots(open.shots, openParsed) : []),
    [open, openParsed]
  );
  // Coverage (S5): how far each planned scene has got, and what looks missing.
  const decisions = useSyncExternalStore(
    subscribeFindingDecisions,
    decisionsSnapshot,
    () => NO_DECISIONS
  );
  const coverage = useMemo(() => {
    if (!open || !openParsed) return null;
    const cut = loadSettingsCache().tools.cut;
    const decided = findingDecisionMap(decisions);
    const unsetPlaces = unsetPlaceShots({
      scenes: openParsed.scenes,
      shots: open.shots ?? [],
      placeMap: open.placeMap,
      locations,
    });
    const byScene = new Map(
      openParsed.scenes.map((scene, at) => {
        const shots = shotsForScene(open.shots, scene.id);
        const counts = sceneCoverage(shots, scenes, cut);
        // Script notes (what can't be filmed, by rule) from the words; coverage once it has shots.
        const findings = [
          ...scriptNotes({ scriptId: open.id, scene, earlier: openParsed.scenes.slice(0, at) }),
          ...coverageFindings({
            scriptId: open.id,
            scene,
            shots,
            coverage: counts,
            unsetPlaces,
          }),
        ].map(finding => ({ finding, decision: decided.get(finding.id) }));
        return [scene.id, { counts, findings }] as const;
      })
    );
    const all = [...byScene.values()];
    const planned = all.filter(entry => entry.counts.planned).length;
    const sum = (key: 'made' | 'kept' | 'inCut') =>
      all.reduce((total, entry) => total + entry.counts[key], 0);
    const open_ = all.reduce(
      (total, entry) => total + entry.findings.filter(item => !item.decision).length,
      0
    );
    const total = [
      `${planned} of ${all.length} scene${all.length === 1 ? '' : 's'} planned`,
      `${sum('made')} shot${sum('made') === 1 ? '' : 's'} made`,
      `${sum('kept')} kept`,
      `${sum('inCut')} in the Cut`,
      open_ ? `${open_} to look at` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { byScene, total };
  }, [decisions, locations, open, openParsed, scenes]);

  /**
   * The scripts with room for one more: as they are, or — asked first — without the one changed
   * longest ago among those no Scene uses (a short's script, an episode made into Scenes, never
   * counts or goes). Null when not kept. The one dropped is removed (its deletion syncs), not hidden.
   */
  // Archived scripts (Script brief item 7): kept on the server, listed here, Restore brings one back.
  const [archived, setArchived] = useState<ArchivedScript[] | null>(null);
  const refreshArchived = useCallback(() => {
    void listArchivedSceneScripts().then(list =>
      setArchived(list ? list.filter(entry => entry.castId === castId) : null)
    );
  }, [castId]);
  useEffect(() => {
    refreshArchived();
  }, [refreshArchived]);

  /**
   * Room for one more on the list: at SCRIPTS_PER_CAST (besides the scripts Shots use), the one
   * changed longest ago is archived in the app — asked first; nothing is deleted. False: not kept.
   */
  const roomForScript = async (): Promise<boolean> => {
    const dropped = scriptDroppedByAdding(storedScripts().scripts, castId, scriptsInUse(scenes));
    if (!dropped) return true;
    const ok = await confirmAction({
      title: `Keep script ${SCRIPTS_PER_CAST + 1} for ${castName ?? 'this Cast'}?`,
      body: `A Cast keeps ${SCRIPTS_PER_CAST} scripts on its list besides the ones its shots use. Keeping this one archives the one of those changed longest ago, “${dropped.name}”: it stays in the app under Archived scripts, with its shots, and Restore brings it back.`,
      confirmLabel: `Keep it and archive “${dropped.name.slice(0, 30)}”`,
    });
    if (!ok) return false;
    const asStored = storedScript(dropped.id);
    if (asStored && !(await archiveSceneScript(asStored))) {
      setError(
        `“${dropped.name}” could not be archived (the server keeps archived scripts — is server storage on?). Save it as a file and delete it, or archive another, first.`
      );
      return false;
    }
    refreshArchived();
    return true;
  };

  const keep = async () => {
    if (!draft) return;
    if (!(await roomForScript())) return;
    const script = createScript({
      castId,
      source: draft,
      mood: draftMood,
      // A written episode's summary and series link (kept only with the text it was written as).
      ...(draftSeries ?? {}),
    });
    if (!script) {
      setError(
        draft.length > SCRIPT_SOURCE_MAX
          ? `That script is too long to keep (${draft.length.toLocaleString()} characters; at most ${SCRIPT_SOURCE_MAX.toLocaleString()}).`
          : 'Paste or upload a script first.'
      );
      return;
    }
    update(addScriptPatch(storedScripts(), script));
    // Written by the writer: the editor reads it through once it is kept (Script brief item 2).
    if (draftSeries) setReadAfterKeep(script.id);
    // The scenes of the writer's you rewrote: it writes more like them next time.
    const written = writtenRef.current;
    writtenRef.current = null;
    const edits = written
      ? writerEditsBetween({ written: written.text, kept: draft, tone: written.tone })
      : [];
    if (edits.length) {
      saveToolSettings('scene', {
        writerEdits: withWriterEdits(
          loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).writerEdits,
          edits
        ),
      });
      setShelfNote(
        `Your changes to ${edits.length === 1 ? 'a scene' : `${edits.length} scenes`} are kept for the writer: it writes more like them next time.`
      );
    }
    setDraft(null);
    setDraftMood(null);
    setError(null);
    setOpenId(script.id);
  };

  const remove = async () => {
    if (!open) return;
    const ok = await confirmLoss(
      scriptDeleteQuestion({
        name: open.name,
        sceneCount: openParsed?.scenes.length ?? 0,
        plannedShotCount: open.shots?.length ?? 0,
        hasBible: Boolean(normalizeScriptBible(open.bible)),
      })
    );
    if (!ok) return;
    update(removeScriptPatch(storedScripts(), open.id));
    setOpenId(null);
  };

  /** Save as a file: the whole script (scene-scripts.ts), to keep or move — nothing changes here. */
  const saveAsFile = () => {
    if (!open) return;
    const blob = new Blob([scriptArchiveText(open)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = scriptArchiveFilename(open);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setShelfNote(
      `“${open.name}” is saved as ${scriptArchiveFilename(open)}. Import a script with that file brings it back.`
    );
  };

  /**
   * Archive (Script brief item 7): kept in the app, on the server — off the list, its place freed;
   * its Shots stay, linked. Restore under Archived scripts brings it back.
   */
  const archive = async () => {
    if (!open) return;
    const script = open;
    if (!(await archiveSceneScript(script))) {
      setError(
        `“${script.name}” could not be archived — the server keeps archived scripts (is server storage on?). Save as a file keeps a copy.`
      );
      return;
    }
    setOpenId(null);
    setShelfNote(
      `“${script.name}” is archived — under Archived scripts, with its shots; Restore brings it back.`
    );
    refreshArchived();
  };

  /** An archived script back on the list (asked first when the list is full), and opened. */
  const restoreArchived = async (id: string) => {
    if (!(await roomForScript())) return;
    const script = await restoreArchivedSceneScript(id);
    if (!script) {
      setError('That archived script could not be fetched — try again.');
      return;
    }
    update(addScriptPatch(storedScripts(), script));
    setDraft(null);
    setError(null);
    setOpenId(script.id);
    setShelfNote(`“${script.name}” is back, with its planned shots and the shots made from them.`);
    refreshArchived();
  };

  /** An archived script's file, brought back (asked first at 12 scripts), and opened. */
  const restore = async (script: SavedScript) => {
    if (!storedScript(script.id) && !(await roomForScript())) return;
    update(addScriptPatch(storedScripts(), script));
    setDraft(null);
    setError(null);
    setOpenId(script.id);
    setShelfNote(`“${script.name}” is back, with its planned shots and shots.`);
  };

  /** "Make it a Scene" from a planned shot — the shot list's and the storyboard's (M9 T3). */
  const makeFromShot = (
    scene: ScriptScene,
    sceneIndex: number,
    shot: PlannedShot,
    shotIndex: number
  ) => {
    if (!open) return;
    const sceneShots = shotsForScene(open.shots, scene.id);
    const draft = shotSceneDraft({
      shot,
      scene,
      sceneIndex,
      shotIndex,
      castId,
      cast,
      castMap: open.castMap,
      placeMap: open.placeMap,
      locations,
      ...(openParsed ? { places: openParsed.scenes.map(entry => entry.place) } : {}),
    });
    // What the shot before it carries over (her umbrella, a bandaged hand), for the same time.
    const slot =
      carryThroughScript(open, scenes, new Map([[shot.id, draft.slot]]), castId).get(shot.id) ??
      draft.slot;
    makeScene(
      {
        ...draft,
        slot,
        fromScript: { scriptId: open.id, sceneId: scene.id, shotId: shot.id },
        ...(open.mood ? { mood: open.mood } : {}),
      },
      sceneId =>
        setScriptShotsPatch(
          cache,
          open.id,
          withSceneShots(
            open.shots,
            scene.id,
            sceneShots.map(entry =>
              entry.id === shot.id ? { ...entry, madeSceneId: sceneId } : entry
            )
          )
        )
    );
  };

  /**
   * Make recurring parts Cast members (script-new-cast.ts): each cast by the LLM from their lines,
   * created, their plate queued, and the part pointed at them — one after another, each answer put
   * on the script as it is stored then: what you change meanwhile stays. Returns what to say of
   * the parts that changed meanwhile.
   */
  const makeCast = async (
    speakers: string[],
    /**
     * The script to cast for (the autopilot's, just kept): the open one when not said; and each
     * part's outcome counted (null: cast; else why not).
     */
    on?: {
      script: SavedScript;
      count?: (reason: LlmFallbackReason | null) => void;
    }
  ): Promise<string[]> => {
    const script = on?.script ?? open;
    if (!script || !llmBody) return [];
    const wasCastAs = (speaker: string) => script.castMap?.[speakerKey(speaker)];
    const made: Array<{ name: string; speaker: string; id: string }> = [];
    const skipped: string[] = [];
    const missed: string[] = [];
    const missedWhy: string[] = [];
    const noPlate: string[] = [];
    for (const speaker of speakers) {
      const name = partDisplayName(speaker);
      const asked = storedScript(script.id);
      if (!asked) break;
      if (!partStands(asked, speaker, wasCastAs(speaker))) {
        skipped.push(name);
        continue;
      }
      const parsed = parseScript(asked.source);
      setCasting(`Casting ${name}…`);
      try {
        const response = await fetch('/api/script-episode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            ...llmBody,
            step: 'part',
            speaker,
            excerpt: scriptPartExcerpt(parsed, speaker),
            title: parsed.title.title ?? asked.name,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          draft?: CharacterAppearanceFormDraft;
          error?: string;
        };
        if (!response.ok || !data.draft) {
          throw new Error(data.error ?? 'The LLM did not write a usable part.');
        }
        const now = storedScript(script.id);
        if (!now) break;
        // A supporting part, with the script it came from (Cast brief item 5): the Cast grid
        // keeps it off the leads, and pickers list it with this script's film.
        const record = {
          ...createBlankCharacter(name, data.draft),
          ...supportingPartFields(now),
        };
        upsertCharacter(record);
        // Removed from the text, or cast by hand, meanwhile: the member stays, the script as it is.
        const stands = partStands(now, speaker, wasCastAs(speaker));
        const patch = stands
          ? setScriptCastPatch(storedScripts(), script.id, speaker, record.id)
          : null;
        if (patch) update(patch);
        // One plate at a time: the plate render keeps one pending still (Outfit's), so each is
        // waited for and attached to its own Cast member before the next is queued.
        if (sendComfyUi && !stands) noPlate.push(name);
        else if (sendComfyUi) {
          setCasting(`Rendering ${name}’s plate (${made.length + 1} of ${speakers.length})…`);
          const queued = await queueCastLookPlate({ characterId: record.id, sendComfyUi }).catch(
            () => null
          );
          // The plate render makes its Cast the app's active one (its identity on the job): the
          // lead goes back at once, or the page — and the next render — would be theirs.
          const lead = getCharacter(castId);
          if (lead) syncSharedIdentityToCast(lead);
          const pending = loadToolSettings(
            'fitting',
            DEFAULT_FITTING_TOOL_CACHE
          ).pendingOutfitPlatePromptId?.trim();
          if (queued?.result === 'queued' && pending) {
            await waitForGalleryPromptIds([pending], { timeoutMs: 10 * 60_000, pollMs: 3000 });
            // The lead keeps Outfit's own plate; only the new member's record takes this one.
            tryAttachPendingOutfitPlate(castId);
          } else {
            noPlate.push(name);
          }
        }
        made.push({ name, speaker, id: record.id });
        on?.count?.(null);
      } catch (error) {
        const reason = llmFailureReason(error);
        missed.push(name);
        missedWhy.push(LLM_FALLBACK_REASON_TEXT[reason]);
        on?.count?.(reason);
      }
    }
    setCasting(null);
    const after = storedScript(script.id);
    const used = made.filter(part => !after || partStands(after, part.speaker, part.id));
    const meanwhile = castMeanwhileNotes({
      ...(after ? {} : { gone: script.name }),
      unused: made.filter(part => !used.includes(part)).map(part => part.name),
      skipped,
    });
    // A deleted script has no page to say it on.
    (after ? setPrepareNote : setShelfNote)(
      [
        used.length ? `Cast now: ${used.map(part => part.name).join(', ')}.` : '',
        noPlate.length
          ? `No plate yet for ${noPlate.join(', ')} — make it on their Cast page (Looks).`
          : '',
        missed.length
          ? `Not cast (try again): ${missed
              .map((name, index) => `${name} (${missedWhy[index]})`)
              .join(', ')}.`
          : '',
        ...meanwhile,
      ]
        .filter(Boolean)
        .join(' ')
    );
    return meanwhile;
  };

  /** Make the script's (or one scene's) planned shots into Scenes and list the run. */
  /**
   * A script note fixed by the LLM (script-notes.ts): its scene rewritten as little as the note
   * needs, put back in the script, and shown as a new version to review (Reimport) — nothing is
   * replaced until you apply it there.
   */
  const fixNote = async (finding: ContinuityFinding) => {
    if (!open || !openParsed || !llmBody || fixingNote) return;
    const scene = openParsed.scenes.find(
      entry => coverageSubject(open.id, entry.id) === finding.subject
    );
    if (!scene) return;
    setFixingNote(finding.id);
    setFixError(null);
    try {
      const lines = open.source.split('\n');
      const response = await fetch('/api/script-episode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...llmBody,
          step: 'revise',
          lead: castName ?? 'the lead',
          cast: cast.map(member => ({
            name: member.name,
            ...(member.sex ? { sex: member.sex } : {}),
          })),
          ...(open.mood && scriptMoodIsAdult(open.mood) && adultAllowed ? { adult: true } : {}),
          scene: lines.slice(scene.from - 1, scene.to).join('\n'),
          notes: [`${finding.evidence} — ${finding.suggestion}`],
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!response.ok || !data.text) throw new Error(data.error ?? 'not rewritten');
      const next = [
        ...lines.slice(0, scene.from - 1),
        ...data.text.trimEnd().split('\n'),
        '',
        ...lines.slice(scene.to),
      ].join('\n');
      setReimportText(next);
      setReimporting(true);
    } catch (error) {
      setFixError(
        `Not fixed: ${error instanceof Error ? error.message : 'the LLM did not answer'} — try again.`
      );
    } finally {
      setFixingNote(null);
    }
  };

  const prepare = (onlySceneId?: string) => {
    if (open && openParsed) prepareFor(open, openParsed, onlySceneId);
  };

  const prepareFor = (script: SavedScript, parsed: ParsedScript, onlySceneId?: string) => {
    if (!prepareRun) return null;
    const open = script;
    // The Shots as stored now: the autopilot gets here long after this render.
    const stored = scenesNow ? scenesNow() : props.scenes;
    if (!stored) {
      setPrepareNote('Your Shots couldn’t be read just then: no run was prepared. Try again.');
      return null;
    }
    const scenes = scenesForCast(stored, castId);
    // The Cast as it is now: members made since the page drew (Make … Cast) included.
    const castNow: ScriptCastMember[] = loadCharacters().map(member => ({
      id: member.id,
      name: member.name,
      ...(member.traits?.sex ? { sex: member.traits.sex } : {}),
    }));
    const { fit, overLimit } = shotsToPrepare(open, scenes, onlySceneId);
    const made = fit.flatMap(shot => {
      const sceneIndex = parsed.scenes.findIndex(scene => scene.id === shot.sceneId);
      const scene = parsed.scenes[sceneIndex];
      if (!scene) return [];
      const shotIndex = shotsForScene(open.shots, scene.id).findIndex(
        entry => entry.id === shot.id
      );
      return [
        {
          shot,
          draft: shotSceneDraft({
            shot,
            scene,
            sceneIndex,
            shotIndex,
            castId,
            cast: castNow,
            castMap: open.castMap,
            placeMap: open.placeMap,
            places: parsed.scenes.map(entry => entry.place),
            locations,
          }),
        },
      ];
    });
    // What each carries over from the shot before it (an earlier Scene, or one made just now).
    const carriedSlots = carryThroughScript(
      open,
      scenes,
      new Map(made.map(entry => [entry.shot.id, entry.draft.slot])),
      castId
    );
    const withCarry = made.map(entry => ({
      ...entry,
      draft: { ...entry.draft, slot: carriedSlots.get(entry.shot.id) ?? entry.draft.slot },
    }));
    const result = prepareRun(open, withCarry, onlySceneId);
    setPrepareNote(
      result
        ? [
            result.created
              ? `${result.created} planned shot${result.created === 1 ? '' : 's'} made`
              : 'Every planned shot is made already',
            overLimit ? `${overLimit} not made: a run takes at most ${RUN_MAX_ITEMS} shots` : '',
            'the run is listed below — nothing renders until you start it',
          ]
            .filter(Boolean)
            .join(' · ')
        : null
    );
    return result;
  };

  /** The Cast as it is now (members made since the page drew included), as Who's who reads it. */
  const castNow = (): ScriptCastMember[] =>
    loadCharacters().map(member => ({
      id: member.id,
      name: member.name,
      ...(member.traits?.sex ? { sex: member.traits.sex } : {}),
    }));

  /** The plans the autopilot made (shotsMark): a scene's shots that match none are yours. */
  const plansRef = useRef(new Set<string>());

  /**
   * The episode autopilot from a kept script on (episode-autopilot.ts): confirm Who's who, make the
   * recurring parts Cast, draft the scenes' shots (every scene, or only those the server didn't or
   * that changed since), prepare the run and start it with the episode settings. Each step writes
   * onto the script as stored then: a scene whose text changes is planned again, and planned shots
   * you change stay. The page's own steps, and the page going on from the server's.
   */
  const autopilotOnward = async (
    script: SavedScript,
    pilot: EpisodeAutopilot,
    /** The server's steps: where its LLM gave up (the job's fallbacks, its rules-planned scenes). */
    fromServer?: Pick<AutopilotJob, 'fallbacks' | 'ruledScenes'> &
      Partial<Pick<AutopilotJob, 'id' | 'voices' | 'draftedText' | 'plans'>>
  ): Promise<{ started: SceneRun; notes: string[] }> => {
    // No silent fallbacks: every scene the rules plan, every part not cast — counted, and why.
    const ruled: Record<string, LlmFallbackReason> = { ...fromServer?.ruledScenes };
    let cast = newFallbackTally('Making Cast', 'not cast (make them by hand)', 'part');
    const apply = (patch: ScriptsCache | null) => {
      if (patch) update(patch);
    };
    const now = () => {
      const stored = storedScript(script.id);
      if (!stored) throw new Error(`“${script.name}” was deleted or archived`);
      return stored;
    };
    const parsedNow = () => parseScript(now().source);
    const shotsOf = (sceneId: string) => shotsForScene(now().shots, sceneId);
    let parsed = parsedNow();
    // A job from before plans were marked: its shots count as the autopilot's.
    for (const mark of fromServer?.plans ??
      parsed.scenes.map(scene => shotsMark(shotsOf(scene.id))))
      plansRef.current.add(mark);
    const speakers = () =>
      resolveSpeakers(
        parsed.scenes.flatMap(scene => scene.speakers),
        castNow(),
        now().castMap
      );
    setAutopilotNote('Who’s who…');
    for (const part of partsToConfirm(speakers())) {
      apply(setScriptCastPatch(storedScripts(), script.id, part.speaker, part.castId));
    }
    let castNotes: string[] = [];
    const recurring = recurringScriptParts(parsed, speakers());
    if (pilot.makeCast && recurring.length) {
      setAutopilotNote(
        `Casting ${recurring.length} recurring part${recurring.length === 1 ? '' : 's'}…`
      );
      castNotes = await makeCast(
        recurring.map(part => part.speaker),
        {
          script: now(),
          count: reason => {
            cast = countFallback(cast, reason);
          },
        }
      );
    }
    const plannedText: Record<string, string> = { ...fromServer?.draftedText };
    let done = 0;
    let changes = 0;
    // Every scene whose text now has no plan, one at a time, until none is left.
    const planShots = async () => {
      let before = Infinity;
      for (;;) {
        // An edit made in this moment is stored first.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        const { scenes: all } = parsedNow();
        // Two scenes with one id share its shots: the first is the one the run renders.
        const own = all.filter((scene, at) => all.findIndex(one => one.id === scene.id) === at);
        // A heading changed and changed back: its scene may hold the other heading's plan.
        for (const id of Object.keys(plannedText))
          if (!own.some(scene => scene.id === id)) delete plannedText[id];
        const left = scenesToRedraft({ scenes: own }, plannedText);
        // No fewer than before: the text changed meanwhile.
        if (left.length >= before) changes += 1;
        before = left.length;
        const [scene] = left;
        if (!scene) return;
        if (changes > PLAN_AGAIN_MAX)
          throw new Error('the script’s text kept changing while its shots were planned');
        const mark = shotsMark(shotsOf(scene.id));
        const yours = shotsOf(scene.id).length > 0 && !plansRef.current.has(mark);
        let shots: PlannedShot[] = [];
        let reason: LlmFallbackReason | null = llmBody ? null : 'off';
        if (!yours) {
          setAutopilotNote(`Planning the shots: scene ${done + 1} of ${done + left.length}…`);
          if (llmBody) {
            shots = await requestShotDraft(scene, llmBody, {
              adult: adultAllowed && scriptMoodIsAdult(now().mood),
            }).catch(error => {
              reason = llmFailureReason(error);
              return [];
            });
            if (!shots.length) reason ??= 'empty';
          }
          // Its text changed while it was planned: this plan doesn't fit it.
          const still = parsedNow().scenes.find(entry => entry.id === scene.id);
          if (!still || sceneTextOf(still) !== sceneTextOf(scene)) continue;
        }
        done += 1;
        plannedText[scene.id] = sceneTextOf(scene);
        delete ruled[scene.id];
        // Shots you changed, here or while it was planned, stay.
        if (yours || shotsMark(shotsOf(scene.id)) !== mark) continue;
        if (reason) ruled[scene.id] = reason;
        if (!shots.length) shots = draftShots(scene);
        const planned = withSceneShots(now().shots, scene.id, shots);
        apply(setScriptShotsPatch(storedScripts(), script.id, planned));
        plansRef.current.add(shotsMark(shotsOf(scene.id)));
      }
    };
    await planShots();
    parsed = parsedNow();
    // Voices before the run (stage 1, 2026-12-07): a Cast member in the script who speaks and has
    // no kept voice is given the base voice Cut would give them (the same function, line and
    // seed), so their talking clips and their read lines speak in the same voice — and the server
    // can read their lines ahead of the cut. Anyone with a kept voice is left as they are. A member
    // whose talking clips were made before without one gets a note on their Cast page. Who was
    // given one is listed to hear or change: before the run, which waits for Start the run, when
    // it makes talking clips (voicesWaitBeforeRun); else on the run, which starts straight away.
    const unvoiced = membersToVoice(
      speakers().flatMap(part => (part.status === 'confirmed' && part.castId ? [part.castId] : [])),
      getCharacter
    );
    let given: CharacterRecord[] = [];
    if (unvoiced.length) {
      const at = Date.now();
      const madeScenes = normalizeSavedScenes(
        loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes
      );
      await giveBaseVoices(unvoiced, who => setAutopilotNote(`Giving ${who.name} a voice…`));
      given = unvoiced.filter(member => castVoiceOf(member.id));
      for (const member of given) {
        const note = voiceGivenNoteFor({
          member,
          scenes: madeScenes,
          at,
          script: { id: script.id, name: now().name },
        });
        const record = note ? getCharacter(member.id) : undefined;
        if (note && record) upsertCharacter({ ...record, voiceGivenNote: note });
      }
    }
    // A wait the page left (closed, then opened from the notice): the same people listed again.
    const listed = [
      ...given.map(member => member.id),
      ...(fromServer?.voices ?? [])
        .map(voice => voice.id)
        .filter(id => getCharacter(id) && !given.some(member => member.id === id)),
    ];
    if (voicesWaitBeforeRun({ animate: pilot.animate, given: listed.length })) {
      // The list says it (GivenVoicesList): no second line above it.
      setAutopilotNote(null);
      const jobId = fromServer?.id;
      if (jobId) {
        void markAutopilotVoicesOnServer(
          jobId,
          listed.map(id => ({ id, name: getCharacter(id)?.name ?? id }))
        );
      }
      // Asked while it waits: a page is watching, so the server's notice waits too.
      const beat = jobId
        ? window.setInterval(() => void fetchAutopilotJob({ id: jobId }), 5000)
        : undefined;
      const start = await new Promise<boolean>(resolve => {
        givenVoicesAnswerRef.current = resolve;
        setGivenVoices({ ids: listed, waiting: true });
      }).finally(() => window.clearInterval(beat));
      if (!start) throw new Error('you chose not to render it');
    } else if (listed.length) {
      // Stills only: the run starts now; the list stays on its panel (a voice changed before the
      // cut is read again — its lines' keys name the voice).
      setGivenVoices({ ids: listed, waiting: false });
    }
    // The text may have changed while the voices waited.
    await planShots();
    // The scenes as they are now: one with no planned shots (you removed them, say) isn't in the
    // run, and the notes name it.
    parsed = parsedNow();
    const { planned, note: notInRun } = scenesInRun(parsed.scenes, now().shots);
    if (!planned.length) throw new Error('no scene in the script has planned shots');
    const shotPlans = tallyFromOutcomes(
      newFallbackTally('Shot plans', 'planned by the rules', 'scene'),
      planned.length,
      Object.fromEntries(
        Object.entries(ruled).filter(([id]) => planned.some(scene => scene.id === id))
      )
    );
    // Shots you changed whose heading became quite another: no scene has them now.
    const lost = orphanedShots(now().shots, parsed);
    const kept = lost.filter(
      ({ sceneId }) => !plansRef.current.has(shotsMark(shotsForScene(lost, sceneId)))
    ).length;
    const notes = [
      ...notInRun,
      ...(kept
        ? [
            `Not in this run: ${kept} planned shot${kept === 1 ? ' whose scene is' : 's whose scenes are'} no longer in the script. Script still lists ${kept === 1 ? 'it' : 'them'}.`,
          ]
        : []),
      ...fallbackLines([
        ...(fromServer?.fallbacks ?? []).filter(tally => tally.step !== shotPlans.step),
        shotPlans,
        cast,
      ]),
      ...castNotes,
    ];
    setAutopilotNote('Making the shots…');
    const result = prepareFor(now(), parsed);
    if (!result?.run) throw new Error('the run could not be prepared');
    const started = autopilotRun(result.run, pilot, notes);
    onStartRun?.(started, { wideStills: pilot.wideStills !== false });
    return { started, notes };
  };

  const startedNote = (
    { started, notes }: { started: SceneRun; notes: string[] },
    pilot: EpisodeAutopilot
  ) =>
    [
      `The run has started: ${started.items.length} shots, one at a time. You can close this page now${
        pilot.cutWhenDone ? ' — open when the run ends, it cuts the film too' : ''
      }.`,
      ...notes,
    ].join(' ');
  const stoppedNote = (error: unknown) =>
    `The autopilot stopped: ${error instanceof Error ? error.message : 'something went wrong'} — go on by hand from here.`;
  /** How long the steps before the run take, as the page says it while they go. */
  const keepOpenRef = useRef('');

  /**
   * The episode autopilot: a written episode to a running episode run. Its steps before the run
   * go on the server (autopilot-job-server.ts) — keep the script, Who's who, the notes pass, every
   * scene's shots — and this page goes on from them: makes the Cast and starts the run, which need
   * this browser. A server that can't take them leaves them all to the page, as before.
   */
  const runAutopilot = async (
    source: string,
    pilot: EpisodeAutopilot,
    kept?: {
      summary?: string;
      follows?: string;
      bible?: import('@/lib/day/script-bible').ScriptBible;
    },
    /** Where the LLM gave up writing it (the writer's sheet): said with the autopilot's own. */
    fallbacks?: LlmFallbackTally[]
  ) => {
    if (!(await roomForScript())) {
      setDraft(source);
      writtenRef.current = { text: source, ...(writeSeed?.tone ? { tone: writeSeed.tone } : {}) };
      setDraftMood(writeSeed?.mood ?? null);
      return;
    }
    const parsed = parseScript(source);
    const parts = pilot.makeCast
      ? recurringScriptParts(
          parsed,
          resolveSpeakers(
            parsed.scenes.flatMap(scene => scene.speakers),
            castNow(),
            undefined
          )
        ).length
      : 0;
    const minutes = autopilotMinutesBeforeRun({
      scenes: parsed.scenes.length,
      parts,
      llm: Boolean(llmBody),
    });
    keepOpenRef.current = `Keep this page open until the run starts (about ${minutes} minute${
      minutes === 1 ? '' : 's'
    }). After that you can close it.`;
    const mood = moodKept(writeSeed?.mood);
    const job = await startAutopilotOnServer({
      castId,
      source,
      pilot,
      ...(kept ? { kept } : {}),
      ...(mood ? { mood } : {}),
      cast: castNow(),
      inUse: [...scriptsInUse(scenes)],
      adult: adultAllowed && scriptMoodIsAdult(mood),
      llm: llmBody ?? { llmEnabled: false },
      ...(fallbacks?.length ? { fallbacks } : {}),
    });
    if (job) {
      setDrivenId(job.id);
      setAutopilotJob(job);
      setDraft(null);
      setError(null);
      setAutopilotNote(`${job.stage} ${keepOpenRef.current}`);
      return;
    }
    // Without the server's steps: the page does them all, as before.
    const script = createScript({
      castId,
      source,
      mood,
      ...(kept ?? {}),
    });
    if (!script) {
      setError('The episode could not be kept as a script (too long?).');
      return;
    }
    update(addScriptPatch(storedScripts(), script));
    setDraft(null);
    setError(null);
    setOpenId(script.id);
    try {
      setAutopilotNote(keepOpenRef.current);
      const started = await autopilotOnward(script, pilot, { fallbacks });
      setAutopilotNote(startedNote(started, pilot));
    } catch (error) {
      setAutopilotNote(stoppedNote(error));
    }
  };

  /**
   * Go on from the server's steps: its script taken into this browser's store (a newer copy made
   * here kept), the scenes changed since it drafted them drafted again, the Cast made, the run
   * started — then the server is told, and the page can close.
   */
  const finishAutopilot = async (job: AutopilotJob) => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    try {
      setAutopilotNote('Taking the planned script…');
      const got = await fetchAutopilotJob({ id: job.id, withScript: true });
      const fromServer = got?.script;
      if (!fromServer) throw new Error('its script could not be read from the server');
      const mine = storedScript(fromServer.id);
      // Deleted or archived here since: the server's copy doesn't bring it back.
      if (fromServer.archivedAt || (!mine && storedScripts().removedScriptAt?.[fromServer.id])) {
        throw new Error(`“${fromServer.name}” was deleted or archived`);
      }
      const script = mine && mine.updatedAt > fromServer.updatedAt ? mine : fromServer;
      update(addScriptPatch(storedScripts(), script));
      setOpenId(script.id);
      const started = await autopilotOnward(script, job.pilot, job);
      await markAutopilotStartedOnServer(job.id);
      setDrivenId(null);
      setAutopilotJob(null);
      setAutopilotNote(startedNote(started, job.pilot));
    } catch (error) {
      setAutopilotNote(stoppedNote(error));
    } finally {
      finishingRef.current = false;
    }
  };

  // While the server's steps go: asked every two seconds. One this page started goes on by
  // itself when it's ready; one that stops to ask leaves it to the review panel.
  useEffect(() => {
    const job = autopilotJob;
    if (!job) return;
    const driven = drivenId === job.id;
    if (driven && job.status === 'running') setAutopilotNote(`${job.stage} ${keepOpenRef.current}`);
    if (driven && job.status === 'ready') {
      void finishAutopilot(job);
      return;
    }
    if (driven && job.status !== 'running') {
      setDrivenId(null);
      setAutopilotNote(null);
    }
    if (job.status !== 'running') return;
    let gone = false;
    const timer = window.setTimeout(() => {
      void fetchAutopilotJob({ id: job.id }).then(got => {
        if (!gone && got?.job) setAutopilotJob(got.job);
      });
    }, 2000);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autopilotJob, drivenId]);

  // This Cast's autopilot still to start its run (its page closed): its review point, here.
  useEffect(() => {
    if (!castId) return;
    let gone = false;
    void fetchAutopilotJob({ castId }).then(got => {
      if (!gone && got?.job) setAutopilotJob(current => current ?? got.job);
    });
    return () => {
      gone = true;
    };
  }, [castId]);

  /** What the autopilot chosen at writing start needs past the script (the server's writer). */
  const autopilotHandOn = (pilot: EpisodeAutopilot): Record<string, unknown> => {
    const mood = moodKept(writeSeed?.mood);
    return {
      pilot,
      ...(mood ? { mood } : {}),
      cast: castNow(),
      inUse: [...scriptsInUse(scenes)],
      adult: adultAllowed && scriptMoodIsAdult(mood),
      ...(writeSeed?.follows ? { follows: writeSeed.follows } : {}),
    };
  };
  /**
   * The server's writer handed on to the autopilot while this page watched: the page goes on from
   * it as from one it started (it can still close; the notice is the review point then).
   */
  const followAutopilot = (id: string) => {
    setWritingEpisode(false);
    setDraft(null);
    void fetchAutopilotJob({ id }).then(got => {
      const job = got?.job;
      if (!job) return;
      const minutes = autopilotMinutesBeforeRun({
        scenes: job.scenes,
        parts: job.pilot.makeCast ? job.toCast.length : 0,
        llm: Boolean(llmBody),
      });
      keepOpenRef.current = `Keep this page open until the run starts (about ${minutes} minute${
        minutes === 1 ? '' : 's'
      }), or close it and start the run from its notice.`;
      if (job.scriptId) setOpenId(job.scriptId);
      setDrivenId(job.id);
      setAutopilotJob(job);
    });
  };

  /** The review point's click: make the Cast and start the run. */
  const goAutopilot = () => {
    if (autopilotJob?.status === 'ready') void finishAutopilot(autopilotJob);
  };
  /** Carry on after it stopped to ask (room made here first) or stopped by a restart. */
  const carryOnAutopilot = async () => {
    const job = autopilotJob;
    if (!job) return;
    if (job.status === 'waiting' && job.waiting === 'room' && !(await roomForScript())) return;
    const next = await carryOnAutopilotOnServer(job.id, llmBody ?? { llmEnabled: false });
    if (next) setAutopilotJob(next);
  };
  const stopAutopilot = async () => {
    const job = autopilotJob;
    if (!job) return;
    await stopAutopilotOnServer(job.id);
    setDrivenId(null);
    setAutopilotJob(null);
    setAutopilotNote(null);
  };

  return {
    castId,
    castName,
    cast,
    cache,
    update,
    scenes,
    makeScene,
    openScene,
    prepareRun,
    llmBody,
    archived,
    restoreArchived,
    saveAsFile,
    runPanel,
    readAfterKeep,
    setReadAfterKeep,
    sendComfyUi,
    onStartRun,
    scripts,
    scriptMeta,
    locations,
    openId,
    setOpenId,
    draft,
    setDraft,
    writtenRef,
    draftMoodAsked,
    setDraftMood,
    draftSeries,
    setDraftSeries,
    adultAllowed,
    moodKept,
    draftMood,
    writingEpisode,
    setWritingEpisode,
    revealScripts,
    writeSeed,
    writerJobId,
    setWriteSeed,
    writeSeedKey,
    setWriteSeedKey,
    scriptsRef,
    writeNext,
    error,
    setError,
    reimporting,
    setReimporting,
    reimportText,
    setReimportText,
    fixingNote,
    setFixingNote,
    fixError,
    setFixError,
    reimportUndo,
    setReimportUndo,
    prepareNote,
    setPrepareNote,
    casting,
    setCasting,
    shelfNote,
    setShelfNote,
    autopilotNote,
    setAutopilotNote,
    autopilotJob,
    autopilotDriven: Boolean(autopilotJob && drivenId === autopilotJob.id),
    givenVoices,
    answerGivenVoices,
    goAutopilot,
    carryOnAutopilot,
    stopAutopilot,
    autopilotHandOn,
    followAutopilot,
    board,
    setBoard,
    open,
    openParsed,
    draftParsed,
    madeSceneIds,
    orphans,
    decisions,
    coverage,
    roomForScript,
    keep,
    remove,
    archive,
    restore,
    makeFromShot,
    makeCast,
    runAutopilot,
    fixNote,
    prepare,
    prepareFor,
  };
}

export type SceneScriptsState = ReturnType<typeof useSceneScriptsState>;
