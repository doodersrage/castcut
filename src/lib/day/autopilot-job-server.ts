/**
 * Server: the episode autopilot's steps before the run (stage 1, autopilot), so the page can close
 * while they go: keep the script (the server's script store, sqlite/scene-scripts.ts), confirm
 * Who's who, read it through (the notes pass), and draft every scene's shots. Then it waits for a
 * page: making the Cast and starting the run need this browser's queue and stores, so the page
 * does them with its own code — by itself when it is open, else after one click from the notice
 * ("One click needed: …"). That stop is the review point: the script, its notes and running time
 * are there to read and edit; a scene changed there is drafted again by the page.
 *
 * Recorded after every step (sqlite/server-jobs.ts, kind 'autopilot'); a restart carries on from
 * the next scene. An LLM key the page sent is held in memory only, never written: such a job
 * stops at a restart and the page carries it on. Over the Cast's script limit it stops and asks:
 * it never archives or drops a script itself.
 */
import {
  countFallback,
  fallbackLines,
  llmFailureReason,
  newFallbackTally,
  type LlmFallbackReason,
  type LlmFallbackTally,
} from '../llm/fallback-tally';
import { randomUUID } from 'node:crypto';
import { parseScript, type ScriptScene } from '@/lib/script/parse';
import {
  journalServerJob,
  listInterruptedServerJobs,
  listServerJobs,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { readSceneScript, readSceneScripts, writeSceneScript } from '../sqlite/scene-scripts';
import { parseLlmRequestOptions, resolveRequestLlmEnabled } from '../llm/request-options';
import { partsToConfirm, sceneTextOf, type EpisodeAutopilot } from './episode-autopilot';
import {
  createScript,
  normalizeSavedScript,
  normalizeSavedScripts,
  scriptDroppedByAdding,
  setScriptCastPatch,
  setScriptReadNotesPatch,
  setScriptShotsPatch,
  SCRIPTS_PER_CAST,
  type SavedScript,
} from './scene-scripts';
import { resolveSpeakers, type ScriptCastMember } from './script-cast';
import { partDisplayName, recurringScriptParts } from './script-new-cast';
import { parseScriptRead, scriptReadDigest, scriptReadAnswered } from './script-read';
import { scriptBibleForPrompt, type ScriptBible } from './script-bible';
import {
  draftShots,
  shotsForScene,
  shotsMark,
  withSceneShots,
  type PlannedShot,
} from './script-shots';
import { sceneForShotDraft, writeShotDraft } from './script-shots-server';
import { serverWriterPost } from './writer-steps-server';

/** The steps the autopilot counts its fallbacks under (as said). */
export const SHOT_PLANS = 'Shot plans';
export const READ_THROUGH = 'The read-through';

export type AutopilotJobStatus =
  /** Keeping the script, Who's who, the notes pass, drafting. */
  | 'running'
  /** Drafted: waiting for a page to make the Cast and start the run (the review point). */
  | 'ready'
  /** Stopped to ask (`waiting` says why): nothing more happens until a page answers. */
  | 'waiting'
  /** The page started the run. */
  | 'started'
  | 'stopped'
  | 'error';

/** A job as the page sees it. */
export type AutopilotJob = {
  id: string;
  status: AutopilotJobStatus;
  /** What it is doing now. */
  stage: string;
  castId: string;
  title: string;
  pilot: EpisodeAutopilot;
  /** The script it kept, once kept. */
  scriptId?: string;
  scenes: number;
  /** Scenes drafted so far. */
  drafted: number;
  /** Each drafted scene's text as drafted: a scene changed since is drafted again. */
  draftedText: Record<string, string>;
  /** Marks of the plans made here (shotsMark): shots that match none were changed by you, and stay. */
  plans?: string[];
  /** Shots planned in all. */
  shots: number;
  /** The recurring parts the page is to make Cast members (as they will be named). */
  toCast: string[];
  /** Why it waits: the Cast's script list is full. */
  waiting?: 'room';
  /**
   * The page gave these Cast members a voice and waits, before the run, for them to be heard or
   * changed (the run makes talking clips): the notice says a voice needs choosing.
   */
  voices?: AutopilotVoice[];
  /**
   * Where the LLM gave up and something else stood in (no silent fallbacks): the shots the rules
   * planned, a read-through that didn't happen — how many and why.
   */
  fallbacks?: LlmFallbackTally[];
  /** The scenes the rules planned, and why the LLM didn't (the page's re-plans replace them). */
  ruledScenes?: Record<string, LlmFallbackReason>;
  error?: string;
  startedAt: number;
  updatedAt: number;
};

/** A Cast member the page gave a voice before the run. */
export type AutopilotVoice = { id: string; name: string };

/** The page's list of voices it waits on, as sent: at most 12, each id and name kept short. */
export function normalizeAutopilotVoices(raw: unknown): AutopilotVoice[] {
  if (!Array.isArray(raw)) return [];
  const out: AutopilotVoice[] = [];
  for (const entry of raw.slice(0, 12)) {
    const value = entry as { id?: unknown; name?: unknown } | null;
    const id = typeof value?.id === 'string' ? value.id.trim().slice(0, 200) : '';
    const name = typeof value?.name === 'string' ? value.name.trim().slice(0, 80) : '';
    if (id && name && !out.some(voice => voice.id === id)) out.push({ id, name });
  }
  return out;
}

const listOf = (names: readonly string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** What starting one takes. */
export type AutopilotJobStart = {
  castId: string;
  source: string;
  pilot: EpisodeAutopilot;
  /** The writer's summary, series link and bible, kept with the script. */
  kept?: { summary?: string; follows?: string; bible?: ScriptBible };
  mood?: string;
  /** The Cast as the page had it at the start: Who's who matches names against it. */
  cast: ScriptCastMember[];
  /** Scripts the page's Scenes use: they don't count against the script limit. */
  inUse: string[];
  /** The LLM settings (parseLlmRequestOptions); an `llmApiKey` here is kept in memory only. */
  llm: Record<string, unknown>;
  /** Draft adult shots (the script's mood is adult and the page allows it). */
  adult: boolean;
  /** Whose scripts (kvScopeForUser), and whose notice. */
  scope: string;
  owner: string | null;
  /** A page is watching (it was started from one): no notice unless it goes. */
  watched?: boolean;
  /** Where the LLM gave up writing it (the writer's fallbacks): said with its own. */
  fallbacks?: LlmFallbackTally[];
};

type StoredAutopilotJob = AutopilotJob & {
  input: Omit<AutopilotJobStart, 'llm'> & { llm: Record<string, unknown> };
  /** It was sent an LLM key, which is never kept: after a restart it waits for a page. */
  needsKey?: boolean;
};

type Entry = StoredAutopilotJob & { stop: boolean; key?: string; askedAt: number };

const KEY_FIELD = 'llmApiKey';
/** A page that asked within this long is watching it. */
let watchedMs = 15_000;

/** Test hook: how long a page's ask counts as watching (null: as shipped). */
export function setAutopilotWatchedMsForTest(ms: number | null): void {
  watchedMs = ms ?? 15_000;
}

const jobs = ((
  globalThis as { __castcutAutopilotJobs?: Map<string, Entry> }
).__castcutAutopilotJobs ??= new Map<string, Entry>());

function withoutKey(llm: Record<string, unknown>): Record<string, unknown> {
  const { [KEY_FIELD]: _key, ...rest } = llm;
  return rest;
}

function publicJob(job: StoredAutopilotJob | Entry): AutopilotJob {
  const {
    input: _input,
    needsKey: _needsKey,
    stop: _stop,
    key: _key,
    askedAt: _askedAt,
    ...clean
  } = job as Entry;
  return clean;
}

function record(job: Entry): void {
  if (jobs.get(job.id) !== job) return;
  const { stop: _stop, key: _key, askedAt: _askedAt, ...stored } = job;
  journalServerJob('autopilot', {
    ...stored,
    input: { ...stored.input, llm: withoutKey(stored.input.llm) },
  });
}

// The steps' LLM calls, replaceable in tests.
type Steps = {
  draft: (
    scene: ScriptScene,
    llm: Record<string, unknown>,
    adult: boolean
  ) => Promise<PlannedShot[]>;
  read: (body: Record<string, unknown>) => Promise<string | undefined>;
};

const serverSteps: Steps = {
  // As the route takes it: a scene with no action or lines isn't asked (the rules draft it).
  draft: async (scene, llm, adult) => {
    const asked = sceneForShotDraft(scene);
    if (!asked?.elements.length) throw new Error('This scene has no action or lines to draft.');
    // CASTCUT_WRITER_STEPS_URL (tests only: e2e/helpers/fake-writer.ts): a stand-in answers.
    const standIn = process.env.CASTCUT_WRITER_STEPS_URL?.trim().replace(/\/+$/, '');
    if (standIn) {
      const response = await fetch(`${standIn}/api/script-shots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene: asked, ...llm, ...(adult ? { adult: true } : {}) }),
      });
      const data = (await response.json().catch(() => ({}))) as { shots?: PlannedShot[] };
      if (!response.ok || !Array.isArray(data.shots)) throw new Error('The LLM draft failed.');
      return data.shots;
    }
    return writeShotDraft(asked, parseLlmRequestOptions(llm), { adult });
  },
  read: async body => (await serverWriterPost<{ text?: string }>(body)).text,
};

let steps: Steps = serverSteps;

/** Test hook: the LLM steps answered by a stand-in. */
export function setAutopilotStepsForTest(next: Steps | null): void {
  steps = next ?? serverSteps;
}

/**
 * The script as the server holds it now (a page's edits pushed meanwhile included). Deleted
 * meanwhile, it stops the job: writing it again would bring it back.
 */
function scriptNow(job: Entry, fallback: SavedScript): SavedScript {
  const stored = job.scriptId ? readSceneScript(job.input.scope, job.scriptId) : null;
  if (job.scriptId && !stored) throw new Error('Its script is gone (deleted?).');
  return (stored && normalizeSavedScript(stored)) || fallback;
}

/** Save a change to the script: applied to the server's copy as it is now, then written. */
function saveScript(
  job: Entry,
  script: SavedScript,
  change: (cache: { scripts: SavedScript[] }) => { scripts?: SavedScript[] } | null
): SavedScript {
  const current = scriptNow(job, script);
  const next = change({ scripts: [current] })?.scripts?.[0] ?? current;
  writeSceneScript(job.input.scope, next);
  return next;
}

function llmOf(job: Entry): Record<string, unknown> {
  return job.key ? { ...job.input.llm, [KEY_FIELD]: job.key } : job.input.llm;
}

function llmOn(llm: Record<string, unknown>): boolean {
  return resolveRequestLlmEnabled(parseLlmRequestOptions(llm));
}

function notice(job: Entry): void {
  if (Date.now() - job.askedAt < watchedMs) return;
  const href = `/script?character=${encodeURIComponent(job.castId)}&autopilot=${encodeURIComponent(job.id)}`;
  if (job.status === 'ready' && job.voices?.length) {
    const names = job.voices.map(voice => voice.name);
    addServerNotice({
      key: `autopilot:${job.id}:voices`,
      owner: job.input.owner,
      title: `One click needed: choose voices for ${listOf(names)} before “${job.title}” renders`,
      body: `${listOf(names)} ${names.length === 1 ? 'was' : 'were'} given a voice for “${job.title}”, and its run makes talking clips: hear ${names.length === 1 ? 'it' : 'them'} (or choose another) on Script, then start the run. Rendering hasn’t begun.`,
      href,
      tone: 'success',
    });
  } else if (job.status === 'ready') {
    const names = job.toCast;
    addServerNotice({
      key: `autopilot:${job.id}:ready`,
      owner: job.input.owner,
      title: names.length
        ? `One click needed: make ${listOf(names)} ${names.length === 1 ? 'a Cast member' : 'Cast members'}`
        : `One click needed: start rendering “${job.title}”`,
      body: `“${job.title}” is written and its ${job.shots} shots are planned. ${
        names.length ? 'Make the Cast and start the run' : 'Start the run'
      } from Script — read it first if you like. Rendering hasn’t begun.${fallbackLines(
        job.fallbacks
      )
        .map(line => ` ${line}`)
        .join('')}`,
      href,
      tone: 'success',
    });
  } else if (job.status === 'waiting' && job.waiting === 'room') {
    addServerNotice({
      key: `autopilot:${job.id}:room`,
      owner: job.input.owner,
      title: `The autopilot is waiting: this Cast has ${SCRIPTS_PER_CAST} scripts`,
      body: `Keeping “${job.title}” would go over the limit, and nothing was archived. Open Script to choose one to archive, then carry on. Rendering hasn’t begun.`,
      href,
      tone: 'danger',
    });
  } else if (job.status === 'error') {
    addServerNotice({
      key: `autopilot:${job.id}:error`,
      owner: job.input.owner,
      title: `The autopilot stopped before the run`,
      ...(job.error ? { body: `${job.error} Rendering hasn’t begun.` } : {}),
      href,
      tone: 'danger',
    });
  }
}

async function runSteps(job: Entry): Promise<void> {
  const { input } = job;
  const live = () => jobs.get(job.id) === job && !job.stop;
  const at = (stage: string) => {
    job.stage = stage;
    job.updatedAt = Date.now();
  };
  // 1. Keep the script — unless the Cast's list is full: then ask, never archive.
  let script: SavedScript | null = null;
  if (!job.scriptId) {
    const kept = normalizeSavedScripts(
      readSceneScripts(input.scope).scripts.filter(entry => !entry.archivedAt)
    );
    if (scriptDroppedByAdding(kept, input.castId, new Set(input.inUse))) {
      Object.assign(job, { status: 'waiting', waiting: 'room', stage: 'The script list is full' });
      return;
    }
    script = createScript({
      castId: input.castId,
      source: input.source,
      ...(input.mood ? { mood: input.mood } : {}),
      ...(input.kept ?? {}),
    });
    if (!script) throw new Error('The episode could not be kept as a script (too long?).');
    writeSceneScript(input.scope, script);
    job.scriptId = script.id;
    job.title = script.name;
    record(job);
  } else {
    const stored = readSceneScript(input.scope, job.scriptId);
    script = stored ? normalizeSavedScript(stored) : null;
    if (!script) throw new Error('Its script is gone (deleted?).');
  }
  const parsed = parseScript(script.source);
  job.scenes = parsed.scenes.length;
  // 2. Who's who: the names that match one Cast member; the recurring parts to make Cast.
  if (!live()) return;
  at('Who’s who…');
  const speakers = () =>
    resolveSpeakers(
      parsed.scenes.flatMap(scene => scene.speakers),
      input.cast,
      script!.castMap
    );
  for (const part of partsToConfirm(speakers())) {
    script = saveScript(job, script, cache =>
      setScriptCastPatch(cache, script!.id, part.speaker, part.castId)
    );
  }
  job.toCast = input.pilot.makeCast
    ? recurringScriptParts(parsed, speakers()).map(part => partDisplayName(part.speaker))
    : [];
  record(job);
  const llm = llmOf(job);
  const tally = (step: string, reason: LlmFallbackReason | null) => {
    const list = job.fallbacks ?? [];
    const at = list.findIndex(entry => entry.step === step);
    const base =
      at >= 0
        ? list[at]!
        : step === SHOT_PLANS
          ? newFallbackTally(SHOT_PLANS, 'planned by the rules', 'scene')
          : newFallbackTally(READ_THROUGH, 'skipped (no notes to review)', 'pass');
    const next = countFallback(base, reason);
    job.fallbacks = at >= 0 ? list.map((entry, i) => (i === at ? next : entry)) : [...list, next];
  };
  // 3. The notes pass (once), for the review point.
  if (live() && !script.readNotes?.length && job.drafted === 0) {
    if (!llmOn(llm)) tally(READ_THROUGH, 'off');
    else {
      at('Reading it through…');
      let failed: unknown = null;
      const text = await steps
        .read({
          ...llm,
          step: 'read',
          title: script.name,
          digest: scriptReadDigest(parsed.scenes),
          ...(script.bible ? { bible: scriptBibleForPrompt(script.bible) } : {}),
        })
        .catch(error => {
          failed = error ?? new Error('failed');
          return undefined;
        });
      const notes = text ? parseScriptRead(text, parsed.scenes) : [];
      // "NO NOTES" is an answer; anything else that reads as no notes wasn't understood.
      const answered = scriptReadAnswered(text, notes);
      tally(
        READ_THROUGH,
        failed ? llmFailureReason(failed) : !text?.trim() ? 'empty' : answered ? null : 'unreadable'
      );
      if (answered) {
        script = saveScript(job, script, cache =>
          setScriptReadNotesPatch(cache, script!.id, notes)
        );
      }
    }
    record(job);
  }
  // 4. Every scene's shots: the LLM's, else the rules' — as the page drafted them.
  for (const [index, scene] of parsed.scenes.entries()) {
    if (!live()) return;
    if (job.draftedText[scene.id] !== undefined) continue;
    at(`Planning the shots: scene ${index + 1} of ${parsed.scenes.length}…`);
    let shots: PlannedShot[] = [];
    // Shots there already are yours: they stay, and the scene isn't planned.
    const yours = shotsForScene(scriptNow(job, script).shots, scene.id).length > 0;
    let reason: LlmFallbackReason | null = yours || llmOn(llm) ? null : 'off';
    if (!yours && !reason) {
      shots = await steps.draft(scene, llm, input.adult).catch(error => {
        reason = llmFailureReason(error);
        return [];
      });
      if (!shots.length) reason ??= 'empty';
    }
    if (!shots.length) shots = draftShots(scene);
    // Shots you made, or a change to its text, while it was planned: this plan isn't put in (the
    // page plans a changed text again).
    let used = false;
    script = saveScript(job, script, cache => {
      const { source, shots: had } = cache.scripts[0]!;
      const still = parseScript(source).scenes.find(entry => entry.id === scene.id);
      used =
        Boolean(still && sceneTextOf(still) === sceneTextOf(scene)) &&
        !shotsForScene(had, scene.id).length;
      return used
        ? setScriptShotsPatch(cache, script!.id, withSceneShots(had, scene.id, shots))
        : null;
    });
    const held = shotsForScene(script.shots, scene.id);
    // Left without shots, and not marked as planned: the page plans it, whatever its text is then.
    if (!used && !held.length) continue;
    if (used) job.plans?.push(shotsMark(held));
    else reason = null;
    tally(SHOT_PLANS, reason);
    if (reason) job.ruledScenes = { ...job.ruledScenes, [scene.id]: reason };
    job.draftedText[scene.id] = sceneTextOf(scene);
    job.drafted += 1;
    job.shots = parsed.scenes.reduce(
      (sum, entry) => sum + shotsForScene(script!.shots, entry.id).length,
      0
    );
    job.updatedAt = Date.now();
    record(job);
  }
  if (!live()) return;
  Object.assign(job, { status: 'ready', stage: 'Ready to render' });
}

function run(job: Entry): void {
  void runSteps(job)
    .catch(error => {
      Object.assign(job, {
        status: 'error',
        stage: 'Stopped',
        error: error instanceof Error ? error.message : 'The autopilot stopped.',
      });
    })
    .finally(() => {
      if (jobs.get(job.id) !== job) return;
      if (job.stop && job.status === 'running')
        Object.assign(job, { status: 'stopped', stage: 'Stopped' });
      job.updatedAt = Date.now();
      record(job);
      notice(job);
    });
}

/** Start the steps before the run for a written episode. */
export function startAutopilotJob(input: AutopilotJobStart): AutopilotJob {
  resumeAutopilotJobs();
  const now = Date.now();
  const key = typeof input.llm[KEY_FIELD] === 'string' ? String(input.llm[KEY_FIELD]) : undefined;
  const job: Entry = {
    id: randomUUID(),
    status: 'running',
    stage: 'Keeping the script…',
    castId: input.castId,
    title: parseScript(input.source).title.title?.trim() || 'the episode',
    pilot: input.pilot,
    scenes: 0,
    drafted: 0,
    draftedText: {},
    plans: [],
    shots: 0,
    toCast: [],
    ...(input.fallbacks?.length ? { fallbacks: input.fallbacks } : {}),
    startedAt: now,
    updatedAt: now,
    input: { ...input, llm: withoutKey(input.llm) },
    ...(key ? { needsKey: true, key } : {}),
    stop: false,
    askedAt: input.watched ? now : 0,
  };
  jobs.set(job.id, job);
  record(job);
  run(job);
  return publicJob(job);
}

/** A job: from memory while this process holds it, else as recorded. Asking marks it watched. */
export function getAutopilotJob(id: string): AutopilotJob | null {
  resumeAutopilotJobs();
  const held = jobs.get(id.trim());
  if (held) {
    held.askedAt = Date.now();
    return publicJob(held);
  }
  const stored = readJournaledServerJob<StoredAutopilotJob>('autopilot', id);
  return stored ? publicJob(stored as StoredAutopilotJob) : null;
}

/** Whose it is: its owner's id, null when none was recorded; undefined: no such job. */
export function autopilotJobOwner(id: string): string | null | undefined {
  const held = jobs.get(id.trim());
  if (held) return held.input.owner ?? null;
  const stored = readJournaledServerJob<StoredAutopilotJob>('autopilot', id);
  return stored ? (stored.input?.owner ?? null) : undefined;
}

/** This owner's latest job for a Cast that is still to start its run (ready or waiting). */
export function pendingAutopilotJob(owner: string | null, castId: string): AutopilotJob | null {
  resumeAutopilotJobs();
  const open = (job: StoredAutopilotJob) =>
    (job.input?.owner ?? null) === owner &&
    job.castId === castId &&
    (job.status === 'running' || job.status === 'ready' || job.status === 'waiting');
  const held = [...jobs.values()].filter(open).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (held) return publicJob(held);
  const stored = listServerJobs<StoredAutopilotJob>('autopilot').find(open);
  return stored ? publicJob(stored) : null;
}

function heldOrStored(id: string): Entry | null {
  const held = jobs.get(id.trim());
  if (held) return held;
  const stored = readJournaledServerJob<StoredAutopilotJob>('autopilot', id);
  if (!stored) return null;
  const entry: Entry = { ...(stored as StoredAutopilotJob), stop: false, askedAt: Date.now() };
  jobs.set(entry.id, entry);
  return entry;
}

/** The page started the run (or the person went on by hand): done. */
export function markAutopilotStarted(id: string): AutopilotJob | null {
  const job = heldOrStored(id);
  if (!job) return null;
  Object.assign(job, { status: 'started', stage: 'The run has started', updatedAt: Date.now() });
  job.stop = true;
  record(job);
  return publicJob(job);
}

/**
 * The page gave voices before the run and waits for them to be heard (the run makes talking
 * clips): kept on the job, so the review point lists them again and — once no page has asked for
 * a while — the notice says a voice needs choosing. An empty list: no longer waiting on voices.
 */
export function markAutopilotVoices(id: string, raw: unknown): AutopilotJob | null {
  const job = heldOrStored(id);
  if (!job) return null;
  const voices = normalizeAutopilotVoices(raw);
  if (job.status !== 'ready') return publicJob(job);
  if (voices.length) job.voices = voices;
  else delete job.voices;
  job.askedAt = Date.now();
  job.updatedAt = Date.now();
  record(job);
  if (voices.length) watchVoices(job);
  return publicJob(job);
}

/** Once no page has asked for that long (watchedMs) while it waits on voices: the notice, once. */
function watchVoices(job: Entry): void {
  const timer = setTimeout(
    () => {
      if (jobs.get(job.id) !== job || job.status !== 'ready' || !job.voices?.length) return;
      if (Date.now() - job.askedAt < watchedMs) {
        watchVoices(job);
        return;
      }
      notice(job);
    },
    watchedMs + Math.min(1000, watchedMs)
  );
  (timer as { unref?: () => void }).unref?.();
}

/**
 * Carry on after it stopped to ask (room made), after a restart that needed the page's key, or
 * after an error: from the step it got to. `llm` is the page's LLM settings now (a key included).
 */
export function carryOnAutopilotJob(
  id: string,
  llm?: Record<string, unknown>
): AutopilotJob | null {
  const job = heldOrStored(id);
  if (!job) return null;
  if (job.status === 'running' || job.status === 'ready' || job.status === 'started') {
    return publicJob(job);
  }
  if (llm) {
    const key = typeof llm[KEY_FIELD] === 'string' ? String(llm[KEY_FIELD]) : undefined;
    job.input = { ...job.input, llm: withoutKey(llm) };
    job.key = key;
    job.needsKey = key ? true : undefined;
  }
  const { waiting: _waiting, error: _error, ...rest } = job;
  const next: Entry = {
    ...rest,
    status: 'running',
    stage: 'Carrying on…',
    stop: false,
    askedAt: Date.now(),
  };
  jobs.set(next.id, next);
  record(next);
  run(next);
  return publicJob(next);
}

/** Stop after the step it is on (the script and shots so far are kept). */
export function stopAutopilotJob(id: string): AutopilotJob | null {
  const job = jobs.get(id.trim());
  if (!job) return getAutopilotJob(id);
  job.stop = true;
  if (job.status === 'ready' || job.status === 'waiting') {
    Object.assign(job, { status: 'stopped', stage: 'Stopped', updatedAt: Date.now() });
    record(job);
  }
  return publicJob(job);
}

/** After a restart: each job that was running carries on (one that needed the page's key waits). */
export function resumeAutopilotJobs(): number {
  let resumed = 0;
  for (const stored of listInterruptedServerJobs<StoredAutopilotJob>('autopilot')) {
    if (!stored?.id || jobs.has(stored.id) || !stored.input?.source) continue;
    if (stored.needsKey) {
      const entry: Entry = {
        ...stored,
        status: 'error',
        stage: 'Stopped by a restart',
        error: 'The server restarted. Open Script to carry on.',
        stop: true,
        askedAt: 0,
      };
      jobs.set(entry.id, entry);
      record(entry);
      notice(entry);
      continue;
    }
    const job: Entry = {
      ...stored,
      status: 'running',
      stage: 'Carrying on…',
      stop: false,
      askedAt: 0,
    };
    jobs.set(job.id, job);
    record(job);
    run(job);
    resumed += 1;
  }
  return resumed;
}

/** Test hook: forget every job held in memory (as a restart does). */
export function resetAutopilotJobsForTest(): void {
  for (const job of jobs.values()) job.stop = true;
  jobs.clear();
}
