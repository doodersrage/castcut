'use client';

import { confirmLoss } from '@/components/ui/confirm-loss';
import {
  forgetWriterEditsQuestion,
  newOutlineQuestion,
  takeOutSceneQuestion,
} from '@/lib/day/short-loss-questions';
import { useEffect, useRef, useState } from 'react';
import ScriptBibleFields from '@/components/day-planner/ScriptBibleFields';
import {
  BIBLE_PROMPT_MAX,
  bibleAfterDraft,
  scriptBibleForPrompt,
  scriptBibleFromCast,
  scriptPeopleFromCast,
  scriptPeopleShortenedNote,
  type ScriptBible,
} from '@/lib/day/script-bible';
import {
  CardAction,
  DangerAction,
  MainButton,
  StepButton,
  StepOrMain,
} from '@/components/ui/clickables';
import { FieldError, FieldLabel, TextInput } from '@/components/ui/Field';
import SideSheet from '@/components/ui/SideSheet';
import {
  EPISODE_MINUTES_MAX,
  EPISODE_MINUTES_MIN,
  episodeFountain,
  episodeOutlineOverrunNote,
  episodeSceneCount,
  episodeStorySoFar,
  EPISODE_SCENES_MAX,
  EPISODE_SCENES_MIN,
  EPISODE_SECONDS_PER_SCENE,
  type EpisodeCastMember,
  type EpisodeOutline,
  type EpisodeOutlineOverrun,
  type EpisodeWriteSeed,
} from '@/lib/day/episode-writer';
import { DEFAULT_EPISODE_AUTOPILOT, type EpisodeAutopilot } from '@/lib/day/episode-autopilot';
import { fallbackLines, type LlmFallbackTally } from '@/lib/llm/fallback-tally';
import { SCENE_EDITOR_DEFAULT } from '@/lib/day/scene-check';
import { countWriterFallback, writeEpisodeScenes } from '@/lib/day/episode-writer-run';
import {
  fetchWriterJob,
  keepWriterJobOnServer,
  markWriterNoticeSaid,
  startWriterJobOnServer,
  stopWriterJobOnServer,
  type WriterJobView,
} from '@/lib/day/writer-job-client';
import { normalizeWriterEdits, writerEditFor } from '@/lib/day/writer-edits';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';

/** Why the outline waits: no idea typed yet. */
const IDEA_FIRST = 'Type an idea first.';

const AREA =
  'w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 text-sm';

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/script-episode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? 'The LLM could not write that.');
  return data;
}

/**
 * Write an episode (Part 19 G3, episode-writer.ts): a premise and a length become an outline
 * you can change — each scene's heading and what happens, any taken out — then the screenplay,
 * written scene by scene by your LLM (Stop keeps what's written; Carry on goes on from there).
 * The finished script goes into the Script box, read like any other before you keep it.
 */
export default function EpisodeWriterSheet({
  open,
  lead,
  cast,
  places,
  llmBody,
  onClose,
  onDone,
  canAutopilot = false,
  autopilotHandOn,
  onHandedOn,
  seed,
  castId,
  writerJobId,
}: {
  open: boolean;
  /**
   * The Cast it writes for: the screenplay is then written by the server (writer-job-server.ts),
   * so the page can close, and this sheet finds it again. Without one, the page writes it.
   */
  castId?: string;
  /** Open this writer job (a notice's link), else the Cast's latest one not yet kept. */
  writerJobId?: string | null;
  /** A short from Day: its idea, tone and moments (a count of scenes, not minutes). */
  seed?: EpisodeWriteSeed | null;
  /** Offer "Make the whole episode for me" (the page can prepare and start a run). */
  canAutopilot?: boolean;
  /**
   * What the autopilot needs past the script (the Cast, the scripts in use, the mood), for one
   * chosen before the screenplay is written: the server's writer hands on to it when it's done.
   */
  autopilotHandOn?: (pilot: EpisodeAutopilot) => Record<string, unknown>;
  /** The writer handed on to the autopilot (its job id): the sheet closes, Script follows it. */
  onHandedOn?: (autopilotId: string) => void;
  lead: string;
  cast: readonly EpisodeCastMember[];
  /** The film's places (Locations' names): the outline uses them before inventing new ones. */
  places?: readonly string[];
  llmBody: Record<string, unknown>;
  onClose: () => void;
  /**
   * The screenplay, as Fountain — and the autopilot's settings when it is to make the episode;
   * with what it made true (its story notes) and the script it follows, kept with it.
   */
  onDone: (
    fountain: string,
    autopilot: EpisodeAutopilot | null,
    kept?: { summary?: string; follows?: string; bible?: ScriptBible },
    /** Where the LLM gave up writing it: said with the autopilot's own. */
    fallbacks?: LlmFallbackTally[]
  ) => void;
}) {
  const [premise, setPremise] = useState(seed?.premise ?? '');
  const [minutes, setMinutes] = useState(30);
  // A short is counted in scenes (Day's moments); an episode in minutes.
  const [scenes, setScenes] = useState<number | null>(seed?.scenes ?? null);
  const [tone, setTone] = useState(seed?.tone ?? '');
  const [outline, setOutline] = useState<EpisodeOutline | null>(null);
  // The outline came back longer than asked (its ending left out past 40): said, with Again.
  const [overrun, setOverrun] = useState<EpisodeOutlineOverrun | null>(null);
  // Written scenes, by outline index.
  const [written, setWritten] = useState<string[]>([]);
  // What each written scene made true (the story so far, episodeStoryNoteMessages), by index.
  const notesRef = useRef<string[]>([]);
  // The story bible (script-bible.ts, Script brief item 1): who they are and how they talk, what
  // has happened, what is unresolved — read before every scene, grown after each. Written the next
  // one: the episode before's, its scenes folded into one line.
  const [bible, setBible] = useState<ScriptBible>(
    () => seed?.bible ?? scriptBibleFromCast(lead, cast)
  );
  const bibleRef = useRef(bible);
  useEffect(() => {
    bibleRef.current = bible;
  }, [bible]);
  // What happened before this episode (a series): kept when its own scenes are written again.
  const seriesHappened = seed?.bible?.happened.length ?? 0;
  // Each scene checked by the script notes' rules, and rewritten once if they find something.
  const [checkScenes, setCheckScenes] = useState(true);
  // And read by the editor (an LLM's notes on the craft), revised for them: slower.
  const [editScenes, setEditScenes] = useState(SCENE_EDITOR_DEFAULT);
  // Each scene written twice, the better kept: twice as long.
  const [bestOfTwo, setBestOfTwo] = useState(false);
  // Your rewrites of its scenes (writer-edits.ts): it is shown one, to write the way you do.
  const [yourEdits, setYourEdits] = useState(() =>
    normalizeWriterEdits(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).writerEdits)
  );
  const forgetEdits = async () => {
    const question = forgetWriterEditsQuestion(yourEdits.length);
    if (question && !(await confirmLoss(question))) return;
    saveToolSettings('scene', { writerEdits: [] });
    setYourEdits([]);
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);
  const [autopilotOn, setAutopilotOn] = useState(false);
  // Adult writing: offered only where the server allows adult content; on for an Intimate short.
  const adultAllowed = useNsfwGeneratorEnabled();
  const [adultAsked, setAdultAsked] = useState<boolean>(() =>
    ['intimate', 'raunchy'].includes(String(seed?.mood ?? '').toLowerCase())
  );
  const adult = adultAllowed && adultAsked;
  const [pilot, setPilot] = useState<EpisodeAutopilot>(DEFAULT_EPISODE_AUTOPILOT);
  /** Where the LLM gave up so far (the bible's draft, the scenes' steps): said, and handed on. */
  const [fallbacks, setFallbacks] = useState<LlmFallbackTally[]>([]);

  // The Cast's people for a new script's bible, built once (Cast item 1): what its copy had to
  // shorten to fit the writer is said under the bible. A series starts from the episode before's.
  const [shortenedNote, setShortenedNote] = useState('');
  const base = {
    lead,
    // Their Character and relation are the bible's start, not sent with every step.
    cast: cast.map(({ relation: _relation, character: _character, ...member }) => member),
    tone: tone.trim() || undefined,
    ...llmBody,
    ...(adult ? { adult: true } : {}),
  };

  const writeOutline = async () => {
    setBusy('Writing the outline…');
    setError(null);
    setOverrun(null);
    try {
      const data = await post<{ outline: EpisodeOutline; overrun?: EpisodeOutlineOverrun }>({
        ...base,
        step: 'outline',
        premise,
        ...(seed?.series ? { series: seed.series } : {}),
        ...(places?.length ? { places } : {}),
        minutes,
        ...(scenes ? { scenes } : {}),
      });
      setOutline(data.outline);
      setOverrun(data.overrun ?? null);
      setWritten([]);
      notesRef.current = [];
      // A new outline: the writer job before it is put aside (not offered again).
      if (jobIdRef.current) {
        void keepWriterJobOnServer(jobIdRef.current).catch(() => undefined);
        jobIdRef.current = null;
      }
      // Its story bible, drafted from the outline: who they are, how they talk, what is open.
      setBusy('Drafting the story bible…');
      const castPeople = seed?.bible ? null : scriptPeopleFromCast(lead, cast);
      const start = seed?.bible ?? scriptBibleFromCast(lead, cast);
      setShortenedNote(castPeople ? scriptPeopleShortenedNote(castPeople.shortened) : '');
      let bibleFailed: unknown = null;
      const draft = await post<{ people?: string; open?: string }>({
        ...base,
        step: 'bible',
        outline: data.outline,
        ...(seed?.bible
          ? { before: scriptBibleForPrompt(seed.bible, BIBLE_PROMPT_MAX) }
          : { castPeople: start.people }),
      }).catch(error => {
        bibleFailed = error ?? new Error('failed');
        return null;
      });
      // The Cast's lines are kept; the draft adds people who are not Cast (owner, Cast Q3).
      const after = bibleAfterDraft({
        start,
        series: Boolean(seed?.bible),
        castNames: [lead, ...cast.map(member => member.name)],
        draft,
        failed: bibleFailed,
      });
      // The bible's draft: counted, so a fallback to the Cast's notes is said (no silent ones).
      setFallbacks(countWriterFallback([], 'bible', after.failed));
      setBible(after.bible);
      // Whoever was shortened or left out to fit is named (a series' next episode too).
      setShortenedNote(
        scriptPeopleShortenedNote(
          castPeople?.shortened ?? [],
          after.left,
          after.leftNames,
          after.leftUnnamed
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not write the outline.');
    } finally {
      setBusy(null);
    }
  };

  // The server's writer job for this sheet (castId given), and its poll.
  const jobIdRef = useRef<string | null>(null);
  const pollRef = useRef<number | null>(null);
  /** The job writing has the autopilot to hand on to: the page can close. */
  const [handsOn, setHandsOn] = useState(false);
  const handedRef = useRef<string | null>(null);
  const stopPolling = () => {
    if (pollRef.current !== null) window.clearTimeout(pollRef.current);
    pollRef.current = null;
  };
  useEffect(() => stopPolling, []);
  /** What the job has written so far, shown; and while it writes, asked again shortly. */
  const showJob = (job: WriterJobView) => {
    jobIdRef.current = job.id;
    setOutline(job.outline);
    setWritten(job.written);
    if (job.fallbacks) setFallbacks(job.fallbacks);
    notesRef.current = job.notes;
    bibleRef.current = job.bible;
    setBible(job.bible);
    setHandsOn(Boolean(job.autopilot));
    if (job.autopilotId) {
      stopPolling();
      setBusy(null);
      markWriterNoticeSaid(job.id, job.written.length);
      if (handedRef.current !== job.autopilotId) {
        handedRef.current = job.autopilotId;
        onHandedOn?.(job.autopilotId);
      }
      return;
    }
    if (job.status === 'running') {
      setBusy(job.stage || 'Writing…');
      stopPolling();
      pollRef.current = window.setTimeout(() => {
        void fetchWriterJob({ id: job.id })
          .then(next => (next ? showJob(next) : setBusy(null)))
          .catch(() => showJob(job));
      }, 1500);
      return;
    }
    stopPolling();
    setBusy(null);
    // Seen here: its notice isn't said again on this device.
    markWriterNoticeSaid(job.id, job.written.length);
    if (job.error && job.written.length < job.outline.scenes.length) setError(job.error);
  };
  // Opened: the writer job left writing (or written, not yet kept) for this Cast, as it was.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!open || !castId || restoredRef.current) return;
    restoredRef.current = true;
    // The job this sheet started, or the notice's; else the Cast's latest draft — unless it was
    // opened to start something new (a short's idea, the next episode).
    const askId = jobIdRef.current ?? writerJobId ?? null;
    if (seed && !askId) return;
    let cancelled = false;
    void fetchWriterJob(askId ? { id: askId } : { castId })
      .then(job => {
        if (cancelled || !job || job.kept) return;
        const sheet = job.sheet;
        if (typeof sheet.premise === 'string') setPremise(sheet.premise);
        if (typeof sheet.minutes === 'number') setMinutes(sheet.minutes);
        if (typeof sheet.scenes === 'number') setScenes(sheet.scenes);
        if (typeof sheet.tone === 'string') setTone(sheet.tone);
        if (typeof sheet.checkScenes === 'boolean') setCheckScenes(sheet.checkScenes);
        if (typeof sheet.editScenes === 'boolean') setEditScenes(sheet.editScenes);
        if (typeof sheet.bestOfTwo === 'boolean') setBestOfTwo(sheet.bestOfTwo);
        if (typeof sheet.adult === 'boolean') setAdultAsked(sheet.adult);
        showJob(job);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when first opened
  }, [open, castId, writerJobId]);

  const writeScenes = async () => {
    if (!outline) return;
    stopRef.current = false;
    setError(null);
    const input = {
      base,
      outline,
      written,
      notes: notesRef.current.slice(0, written.length),
      bible: bibleRef.current,
      seriesHappened,
      checkScenes,
      editScenes,
      bestOfTwo,
      yourEdit: writerEditFor(yourEdits, tone),
      fallbacks,
    };
    if (castId) {
      // On the server: the page can close; this sheet finds it again when opened.
      setBusy('Starting the writer…');
      try {
        const job = await startWriterJobOnServer({
          ...input,
          castId,
          sheet: {
            premise,
            minutes,
            ...(scenes ? { scenes } : {}),
            tone,
            checkScenes,
            editScenes,
            bestOfTwo,
            adult: adultAsked,
          },
          ...(autopilotOn && autopilotHandOn ? { autopilot: autopilotHandOn(pilot) } : {}),
        });
        showJob(job);
      } catch (err) {
        setBusy(null);
        setError(err instanceof Error ? err.message : 'The writer could not start.');
      }
      return;
    }
    // Here, with the same loop the server runs (episode-writer-run.ts).
    const state = await writeEpisodeScenes(input, {
      post,
      onStage: setBusy,
      onScene: next => {
        setWritten(next.written);
        notesRef.current = next.notes;
        bibleRef.current = next.bible;
        setBible(next.bible);
        if (next.fallbacks) setFallbacks(next.fallbacks);
      },
      stopped: () => stopRef.current,
    });
    if (state.error) setError(state.error);
    setBusy(null);
  };
  /** Stop after the scene it is on, keeping what is written. */
  const stopWriting = () => {
    stopRef.current = true;
    if (jobIdRef.current) void stopWriterJobOnServer(jobIdRef.current).catch(() => undefined);
  };

  const editScene = (index: number, patch: Partial<EpisodeOutline['scenes'][number]>) => {
    if (!outline) return;
    setOutline({
      ...outline,
      scenes: outline.scenes.map((scene, i) => (i === index ? { ...scene, ...patch } : scene)),
    });
    // A changed scene, and those after it, are written again — and what they added to the bible goes.
    setWritten(list => list.slice(0, index));
    notesRef.current = notesRef.current.slice(0, index);
    setBible(current => ({
      ...current,
      happened: current.happened.slice(0, seriesHappened + index),
    }));
  };

  const complete = Boolean(outline && written.length === outline.scenes.length);

  return (
    <SideSheet
      open={open}
      onClose={() => {
        // The page's own writing stops; the server's carries on, found again when opened.
        stopRef.current = true;
        stopPolling();
        restoredRef.current = false;
        if (jobIdRef.current) setBusy(null);
        onClose();
      }}
      title={seed ? 'Write a short' : 'Write an episode'}
      description={`For ${lead}: an outline from your premise, then the screenplay, scene by scene, by your LLM.`}
      size="lg"
      testId="episode-writer"
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="episode-premise">What it&apos;s about</FieldLabel>
          <textarea
            id="episode-premise"
            className={`${AREA} h-24`}
            maxLength={2000}
            placeholder="A letter from her estranged sister brings Mara back to the seaside town she left — and to the café they ran together."
            value={premise}
            disabled={busy !== null}
            data-testid="episode-premise"
            onChange={event => setPremise(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {scenes ? (
              <label className="flex items-center gap-1">
                <input
                  type="number"
                  min={EPISODE_SCENES_MIN}
                  max={EPISODE_SCENES_MAX}
                  aria-label="This many scenes"
                  className="w-16 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5"
                  value={scenes}
                  disabled={busy !== null}
                  data-testid="episode-scenes"
                  onChange={event => {
                    const value = Math.round(Number(event.target.value));
                    if (value > 0) setScenes(Math.min(EPISODE_SCENES_MAX, value));
                  }}
                />
                scenes · about {Math.max(1, Math.round((scenes * EPISODE_SECONDS_PER_SCENE) / 60))}{' '}
                min
              </label>
            ) : (
              <label className="flex items-center gap-1">
                About
                <input
                  type="number"
                  min={EPISODE_MINUTES_MIN}
                  max={EPISODE_MINUTES_MAX}
                  aria-label="About this many minutes"
                  className="w-16 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5"
                  value={minutes}
                  disabled={busy !== null}
                  data-testid="episode-minutes"
                  onChange={event => {
                    const value = Math.round(Number(event.target.value));
                    if (value > 0) setMinutes(Math.min(EPISODE_MINUTES_MAX, value));
                  }}
                />
                minutes · {episodeSceneCount(minutes)} scenes
              </label>
            )}
            <StepButton
              busy={busy !== null}

              size="sm"

              testId="episode-length-unit"
              onClick={() =>
                setScenes(
                  scenes
                    ? null
                    : Math.max(
                        EPISODE_SCENES_MIN,
                        Math.min(EPISODE_SCENES_MAX, episodeSceneCount(minutes))
                      )
                )
              }
            >
              {scenes ? 'In minutes' : 'In scenes'}
            </StepButton>
            <label
              className="flex items-center gap-1"
              title="Each scene checked for what a still can't hold (three on screen, a crowd, a camera direction…) and rewritten once by the LLM if it finds something"
            >
              <input
                type="checkbox"
                checked={checkScenes}
                disabled={busy !== null}
                data-testid="episode-check-scenes"
                onChange={event => setCheckScenes(event.target.checked)}
              />
              Check each scene
            </label>
            <label
              className="flex items-center gap-1"
              title="Each scene read once more by the LLM as an editor — does it turn, do people talk around what they feel, does anyone explain the plot — and rewritten for its notes. About 40% slower; most worth it with a larger writer model (Settings → LLM)"
            >
              <input
                type="checkbox"
                checked={editScenes}
                disabled={busy !== null}
                data-testid="episode-edit-scenes"
                onChange={event => setEditScenes(event.target.checked)}
              />
              Editor’s read
            </label>
            <label
              className="flex items-center gap-1"
              title="Each scene written twice and the one with fewer script notes kept. Writing takes about twice as long"
            >
              <input
                type="checkbox"
                checked={bestOfTwo}
                disabled={busy !== null}
                data-testid="episode-best-of-two"
                onChange={event => setBestOfTwo(event.target.checked)}
              />
              Best of two
            </label>
            {adultAllowed ? (
              <label
                className="flex items-center gap-1"
                title="Explicit scenes between consenting adults — every character over 21 (the server allows adult content)"
              >
                <input
                  type="checkbox"
                  checked={adultAsked}
                  disabled={busy !== null}
                  data-testid="episode-adult"
                  onChange={event => setAdultAsked(event.target.checked)}
                />
                Adult
              </label>
            ) : null}
            {yourEdits.length ? (
              <span
                className="flex items-center gap-1"
                data-testid="episode-your-edits"
                title="Scenes it wrote that you changed before keeping the script: it is shown your latest rewrite, to write the way you do"
              >
                Writes like your{' '}
                {yourEdits.length === 1 ? 'last edit' : `last ${yourEdits.length} edits`}
                <DangerAction
                  // forgetEdits asks first (it names the count).
                  confirm={null}
                  busy={busy !== null}

                  testId="episode-forget-edits"
                  onClick={() => void forgetEdits()}
                >
                  Forget them
                </DangerAction>
              </span>
            ) : null}
            <label className="flex min-w-48 flex-1 items-center gap-1">
              Tone
              <TextInput
                value={tone}
                maxLength={60}
                placeholder="warm comedy-drama"
                disabled={busy !== null}
                data-testid="episode-tone"
                onChange={event => setTone(event.target.value)}
              />
            </label>
          </div>
          <StepOrMain
            main={!outline}
            busy={busy !== null}
            disabledReason={premise.trim() ? null : IDEA_FIRST}
            size="sm"

            testId="episode-write-outline"
            onClick={async () => {
              const question = outline ? newOutlineQuestion(written.length) : null;
              if (question && !(await confirmLoss(question))) return;
              void writeOutline();
            }}
          >
            {outline ? 'Write a new outline' : 'Write the outline'}
          </StepOrMain>
        </div>
        {outline && overrun ? (
          <div
            className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
            role="status"
            data-testid="episode-outline-overrun"
          >
            <p className="type-caption flex-1">{episodeOutlineOverrunNote(overrun)}</p>
            <StepButton
              busy={busy !== null}
              disabledReason={premise.trim() ? null : IDEA_FIRST}
              size="sm"

              testId="episode-outline-again"
              onClick={() => void writeOutline()}
            >
              Write it again
            </StepButton>
          </div>
        ) : null}

        {outline ? (
          <ScriptBibleFields
            bible={bible}
            disabled={busy !== null}
            onChange={setBible}
            testId="episode-bible"
          />
        ) : null}
        {outline && shortenedNote ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            data-testid="episode-bible-shortened"
          >
            {shortenedNote}
          </p>
        ) : null}
        {outline ? (
          <section className="space-y-2" data-testid="episode-outline">
            <p className="type-body font-medium">{outline.title}</p>
            {outline.logline ? (
              <p className="type-caption text-[var(--text-secondary)]">{outline.logline}</p>
            ) : null}
            <ol className="space-y-2">
              {outline.scenes.map((scene, index) => (
                <li
                  key={index}
                  className="space-y-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
                  data-testid={`episode-scene-${index}`}
                  data-written={index < written.length}
                >
                  <div className="flex items-center gap-2">
                    <span className="type-caption w-6 tabular-nums text-[var(--text-muted)]">
                      {index + 1}
                    </span>
                    <TextInput
                      aria-label={`Scene ${index + 1} heading`}
                      value={scene.heading}
                      disabled={busy !== null}
                      onChange={event => editScene(index, { heading: event.target.value })}
                    />
                    <span className="type-caption shrink-0 text-[var(--text-muted)]">
                      {index < written.length ? 'written' : ''}
                    </span>
                    <CardAction
                      label={`Take out scene ${index + 1}`}
                      icon="✕"
                      busy={busy !== null}
                      disabledReason={
                        outline.scenes.length <= 2 ? 'An outline keeps at least 2 scenes.' : null
                      }

                      onClick={async () => {
                        const question = takeOutSceneQuestion(index, scene.heading, written.length);
                        if (!(await confirmLoss(question))) return;
                        setOutline(current =>
                          current
                            ? {
                                ...current,
                                scenes: current.scenes.filter((_, i) => i !== index),
                              }
                            : current
                        );
                        setWritten(list => list.slice(0, index));
                      }}
                    />
                  </div>
                  <textarea
                    aria-label={`Scene ${index + 1}: what happens`}
                    className={`${AREA} h-14`}
                    value={scene.summary}
                    maxLength={600}
                    disabled={busy !== null}
                    onChange={event => editScene(index, { summary: event.target.value })}
                  />
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              {busy && busy.startsWith('Writing scene') ? (
                <StepButton
                  size="sm"

                  testId="episode-stop"
                  onClick={stopWriting}
                >
                  Stop after this scene
                </StepButton>
              ) : complete ? null : (
                <MainButton
                  busy={busy !== null}
                  size="sm"

                  testId="episode-write-scenes"
                  title="Each scene is one call to your LLM — a half hour takes a while on a local model"
                  onClick={() => void writeScenes()}
                >
                  {written.length ? 'Carry on writing' : 'Write the screenplay'}
                </MainButton>
              )}
              <StepOrMain
                main={complete}
                busy={busy !== null}
                disabledReason={written.length ? null : 'Write a scene first.'}
                size="sm"

                testId="episode-use"
                title={
                  autopilotOn
                    ? 'Keep it, cast it, plan the shots, render every one and keep the best — then the cut'
                    : 'Into the Script box: see how it reads, then Keep this script'
                }
                onClick={() => {
                  // Taken: the server's draft isn't offered again.
                  if (jobIdRef.current) {
                    void keepWriterJobOnServer(jobIdRef.current).catch(() => undefined);
                  }
                  onDone(
                    episodeFountain(outline, written),
                    autopilotOn ? pilot : null,
                    {
                      summary: episodeStorySoFar(notesRef.current, 1600),
                      ...(seed?.follows ? { follows: seed.follows } : {}),
                      bible,
                    },
                    fallbacks
                  );
                }}
              >
                {autopilotOn
                  ? 'Make the episode'
                  : complete
                    ? 'Put it in the script box'
                    : `Use the ${written.length} written so far`}
              </StepOrMain>
            </div>
            {fallbackLines(fallbacks).length ? (
              <ul className="space-y-0.5" data-testid="episode-fallbacks">
                {fallbackLines(fallbacks).map(line => (
                  <li key={line} className="type-caption ui-status-warning">
                    {line}
                  </li>
                ))}
              </ul>
            ) : null}
            {handsOn && busy ? (
              <p className="type-caption font-medium" role="status" data-testid="episode-hands-on">
                You can close this page now; you’ll get a notice when it’s ready to render.
              </p>
            ) : null}
            {canAutopilot && !handsOn ? (
              <fieldset
                className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2 text-sm"
                data-testid="episode-autopilot"
              >
                <label className="flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={autopilotOn}
                    data-testid="episode-autopilot-on"
                    onChange={event => setAutopilotOn(event.target.checked)}
                  />
                  Make the whole episode for me
                </label>
                <p className="type-caption text-[var(--text-muted)]">
                  Keeps the script, confirms Who&apos;s who, plans every scene&apos;s shots, makes
                  them shots and renders each — keeping the best take by its checks — then cuts the
                  film. Hours for a half hour.{' '}
                  {written.length
                    ? 'Make the episode starts it: keep this page open until the run starts.'
                    : castId
                      ? 'Ticked before you write the screenplay, it starts by itself when the last scene is written, and you can close this page.'
                      : 'Make the episode starts it once the screenplay is written.'}
                </p>
                {autopilotOn ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={pilot.makeCast}
                        data-testid="episode-autopilot-cast"
                        onChange={event => setPilot({ ...pilot, makeCast: event.target.checked })}
                      />
                      Make the recurring parts Cast
                    </label>
                    <label className="flex items-center gap-1">
                      redo a failing take
                      <select
                        aria-label="Times to render a failing take again"
                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5"
                        value={pilot.redo}
                        data-testid="episode-autopilot-redo"
                        onChange={event => setPilot({ ...pilot, redo: Number(event.target.value) })}
                      >
                        {[0, 1, 2, 3].map(n => (
                          <option key={n} value={n}>
                            {n}×
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-1">
                      animate
                      <select
                        aria-label="Which kept takes to animate"
                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5"
                        value={pilot.animate}
                        data-testid="episode-autopilot-animate"
                        onChange={event =>
                          setPilot({
                            ...pilot,
                            animate: event.target.value as EpisodeAutopilot['animate'],
                          })
                        }
                      >
                        <option value="none">nothing (stills)</option>
                        <option value="lines">the shots with a line</option>
                        <option value="all">every shot</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={pilot.cutWhenDone}
                        data-testid="episode-autopilot-cut"
                        onChange={event =>
                          setPilot({ ...pilot, cutWhenDone: event.target.checked })
                        }
                      />
                      Cut the film when it&apos;s done
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={pilot.wideStills !== false}
                        data-testid="episode-autopilot-wide"
                        title="Shoot each still 16:9, the pose drawn wide too: the cut uses it as it is, two people across the frame"
                        onChange={event => setPilot({ ...pilot, wideStills: event.target.checked })}
                      />
                      16:9 stills
                    </label>
                  </div>
                ) : null}
              </fieldset>
            ) : null}
          </section>
        ) : null}
        {busy ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            role="status"
            data-testid="episode-busy"
          >
            {busy}
          </p>
        ) : null}
        {error ? <FieldError>{error}</FieldError> : null}
      </div>
    </SideSheet>
  );
}
