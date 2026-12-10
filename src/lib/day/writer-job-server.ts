/**
 * Server: the episode writer as a job (stage 1, jobs): the scenes written by the server, so the
 * page can close (episode-writer-run.ts, the same loop the page ran). One at a time per owner.
 *
 * Recorded after every scene (sqlite/server-jobs.ts, kind 'writer'): the page that comes back
 * finds the outline and the scenes so far, and a server restart carries on from the last scene
 * written (resumeWriterJobs, called once after start). An LLM key the page sent is held in memory
 * only — never written — so a writer that needed it stops at a restart and asks for Carry on.
 */
import { randomUUID } from 'node:crypto';
import {
  journalServerJob,
  listInterruptedServerJobs,
  listServerJobs,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import {
  writeEpisodeScenes,
  type EpisodeScenesInput,
  type EpisodeScenesState,
} from './episode-writer-run';
import { serverWriterPost } from './writer-steps-server';
import { startAutopilotJob } from './autopilot-job-server';
import type { AutopilotHandOn } from './autopilot-input';
import { episodeFountain, episodeStorySoFar } from './episode-writer';

export type WriterJobStatus = 'running' | 'completed' | 'stopped' | 'error';

/** A writer job as the page sees it (its LLM settings left out). */
export type WriterJob = EpisodeScenesState & {
  id: string;
  status: WriterJobStatus;
  /** What it is doing now. */
  stage: string;
  outline: EpisodeScenesInput['outline'];
  /** The Cast it writes for. */
  castId: string;
  /** The sheet's own settings (premise, length, tone, the checks), to open it as it was. */
  sheet: Record<string, unknown>;
  /** Taken into the Script box: not offered again. */
  kept?: boolean;
  /** The autopilot was chosen at the start: it starts by itself when the last scene is written. */
  autopilot?: boolean;
  /** The autopilot job it handed on to (autopilot-job-server.ts). */
  autopilotId?: string;
  startedAt: number;
  updatedAt: number;
};

/** What starting a writer job takes, past the loop's own input. */
export type WriterJobStart = {
  input: EpisodeScenesInput;
  castId: string;
  sheet: Record<string, unknown>;
  owner: string | null;
  /** The autopilot chosen at the start: what it needs, and the script store's scope. */
  handOn?: WriterHandOn;
};

/** What the autopilot takes from a writer that hands on to it. */
export type WriterHandOn = AutopilotHandOn & { scope: string; follows?: string };

/** As recorded: the job and what it needs to carry on, without a key. */
type StoredWriterJob = WriterJob & {
  input: EpisodeScenesInput;
  owner?: string | null;
  /** It was sent an LLM key, which is never kept: it can't carry on by itself after a restart. */
  needsKey?: boolean;
  handOn?: WriterHandOn;
};

type Entry = StoredWriterJob & { stop: boolean; key?: string };

const jobs = ((globalThis as { __castcutWriterJobs?: Map<string, Entry> }).__castcutWriterJobs ??=
  new Map<string, Entry>());

/** The step bodies' LLM key, kept out of anything written. */
const KEY_FIELD = 'llmApiKey';

function withoutKey(base: Record<string, unknown>): Record<string, unknown> {
  const { [KEY_FIELD]: _key, ...rest } = base;
  return rest;
}

function publicJob(job: StoredWriterJob | Entry): WriterJob {
  const {
    input: _input,
    owner: _owner,
    needsKey: _needsKey,
    handOn: _handOn,
    stop: _stop,
    key: _key,
    ...clean
  } = job as Entry;
  return clean;
}

function record(job: Entry): void {
  // Only the live one: a run this process let go of (a restart, in tests) writes nothing.
  if (jobs.get(job.id) !== job) return;
  const { stop: _stop, key: _key, ...stored } = job;
  journalServerJob('writer', {
    ...stored,
    input: { ...stored.input, base: withoutKey(stored.input.base) },
  });
}

export { serverWriterPost };

let post: <T>(body: Record<string, unknown>) => Promise<T> = serverWriterPost;

/** Test hook: the steps answered by a stand-in. */
export function setWriterPostForTest(next: typeof post | null): void {
  post = next ?? serverWriterPost;
}

function run(job: Entry): void {
  const base = job.key ? { ...job.input.base, [KEY_FIELD]: job.key } : job.input.base;
  void writeEpisodeScenes(
    {
      ...job.input,
      base,
      written: job.written,
      notes: job.notes,
      bible: job.bible,
      ...(job.fallbacks ? { fallbacks: job.fallbacks } : {}),
    },
    {
      post,
      onStage: label => {
        job.stage = label;
        job.updatedAt = Date.now();
      },
      onScene: state => {
        Object.assign(job, state, { updatedAt: Date.now() });
        record(job);
      },
      stopped: () => job.stop,
    }
  )
    .then(state => {
      const complete = state.written.length === job.outline.scenes.length;
      Object.assign(job, state, {
        status: complete ? 'completed' : job.stop ? 'stopped' : 'error',
        stage: complete ? 'Written' : job.stop ? 'Stopped' : 'Stopped early',
        updatedAt: Date.now(),
      });
    })
    .catch(error => {
      Object.assign(job, {
        status: 'error',
        stage: 'Stopped early',
        error: error instanceof Error ? error.message : 'The writer stopped.',
        updatedAt: Date.now(),
      });
    })
    .finally(() => {
      if (jobs.get(job.id) !== job) return;
      if (job.status === 'completed' && job.handOn && !job.kept && handOn(job)) return;
      record(job);
      if (job.status === 'stopped') return;
      addServerNotice({
        key: `writer:${job.id}:${job.written.length}`,
        owner: job.owner,
        ...(job.status === 'completed'
          ? {
              title: `“${job.outline.title}” is written`,
              body: `${job.written.length} scenes — open Script to read it and keep it.`,
              tone: 'success' as const,
            }
          : {
              title: `The writer stopped at scene ${job.written.length + 1}`,
              ...(job.error ? { body: job.error } : {}),
              tone: 'danger' as const,
            }),
        href: `/script?character=${encodeURIComponent(job.castId)}&writer=${encodeURIComponent(job.id)}`,
      });
    });
}

/** The LLM settings of the steps' body: what the autopilot asks its LLM with. */
const llmFields = (base: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(base).filter(([key]) => key.startsWith('llm') || key === 'allowTemplateFallback')
  );

/**
 * Written, with the autopilot chosen at the start: the script handed to the autopilot job (which
 * keeps it and says when it's ready to render), so this job's own notice isn't sent. False when
 * the autopilot couldn't start: the writer's notice says it's written, as without it.
 */
function handOn(job: Entry): boolean {
  const from = job.handOn;
  if (!from) return false;
  const summary = episodeStorySoFar(job.notes, 1600);
  const llm = llmFields(job.key ? { ...job.input.base, [KEY_FIELD]: job.key } : job.input.base);
  try {
    const pilot = startAutopilotJob({
      castId: job.castId,
      source: episodeFountain(job.outline, job.written),
      pilot: from.pilot,
      kept: {
        ...(summary ? { summary } : {}),
        ...(from.follows ? { follows: from.follows } : {}),
        ...(job.bible ? { bible: job.bible } : {}),
      },
      ...(from.mood ? { mood: from.mood } : {}),
      cast: from.cast,
      inUse: from.inUse,
      adult: from.adult,
      ...(job.fallbacks?.length ? { fallbacks: job.fallbacks } : {}),
      llm,
      scope: from.scope,
      owner: job.owner ?? null,
    });
    Object.assign(job, {
      kept: true,
      autopilotId: pilot.id,
      stage: 'Written — the autopilot has it',
      updatedAt: Date.now(),
    });
    record(job);
    return true;
  } catch {
    return false;
  }
}

/** The job writing for this owner now, if any. */
export function runningWriterJob(owner: string | null): WriterJob | null {
  for (const job of jobs.values()) {
    if (job.status === 'running' && (job.owner ?? null) === owner) return publicJob(job);
  }
  return null;
}

/** Start writing the scenes not written yet; null while this owner's writer runs. */
export function startWriterJob({
  input,
  castId,
  sheet,
  owner,
  handOn: handOnTo,
}: WriterJobStart): WriterJob | null {
  resumeWriterJobs();
  if (runningWriterJob(owner)) return null;
  const now = Date.now();
  const key = typeof input.base[KEY_FIELD] === 'string' ? String(input.base[KEY_FIELD]) : undefined;
  const job: Entry = {
    id: randomUUID(),
    status: 'running',
    stage: 'Starting…',
    outline: input.outline,
    castId,
    sheet,
    written: [...input.written],
    notes: [...input.notes],
    bible: input.bible,
    startedAt: now,
    updatedAt: now,
    input: { ...input, base: withoutKey(input.base) },
    owner,
    ...(handOnTo ? { handOn: handOnTo, autopilot: true } : {}),
    ...(key ? { needsKey: true, key } : {}),
    stop: false,
  };
  jobs.set(job.id, job);
  record(job);
  run(job);
  return publicJob(job);
}

/** A writer job: from memory while this process holds it, else as recorded. */
export function getWriterJob(id: string): WriterJob | null {
  resumeWriterJobs();
  const held = jobs.get(id.trim());
  if (held) return publicJob(held);
  const stored = readJournaledServerJob<StoredWriterJob>('writer', id);
  return stored ? publicJob(stored as StoredWriterJob) : null;
}

/** This owner's latest writer job for a Cast not yet taken into the Script box, if any. */
export function latestWriterJob(owner: string | null, castId: string): WriterJob | null {
  resumeWriterJobs();
  const held = [...jobs.values()]
    .filter(job => (job.owner ?? null) === owner && job.castId === castId && !job.kept)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (held) return publicJob(held);
  const stored = listServerJobs<StoredWriterJob>('writer').find(
    job => (job.owner ?? null) === owner && job.castId === castId && !job.kept
  );
  return stored ? publicJob(stored) : null;
}

/** Whose it is: its owner's id, null when none was recorded; undefined: no such job. */
export function writerJobOwner(id: string): string | null | undefined {
  const held = jobs.get(id.trim());
  if (held) return held.owner ?? null;
  const stored = readJournaledServerJob<StoredWriterJob>('writer', id);
  return stored ? (stored.owner ?? null) : undefined;
}

/** Taken into the Script box (or put aside): not offered again. Stops it if still writing. */
export function keepWriterJob(id: string): WriterJob | null {
  const held = jobs.get(id.trim());
  if (held) {
    held.kept = true;
    held.stop = true;
    record(held);
    return publicJob(held);
  }
  const stored = readJournaledServerJob<StoredWriterJob>('writer', id);
  if (!stored) return null;
  const kept = { ...stored, kept: true };
  journalServerJob('writer', kept);
  return publicJob(kept);
}

/** Stop after the step it is on, keeping what is written. */
export function stopWriterJob(id: string): WriterJob | null {
  const job = jobs.get(id.trim());
  if (!job) return getWriterJob(id);
  job.stop = true;
  return publicJob(job);
}

/**
 * After a restart: each writer the server was running carries on from its last scene written.
 * One that needed the page's LLM key can't (it was never kept): it reads as stopped by the
 * restart, and the page's Carry on starts it again. Returns how many carried on.
 */
export function resumeWriterJobs(): number {
  let resumed = 0;
  for (const stored of listInterruptedServerJobs<StoredWriterJob>('writer')) {
    if (!stored?.id || jobs.has(stored.id) || !stored.input?.outline) continue;
    if (stored.needsKey || stored.kept) continue;
    if (runningWriterJob(stored.owner ?? null)) continue;
    const job: Entry = { ...stored, status: 'running', stage: 'Carrying on…', stop: false };
    jobs.set(job.id, job);
    record(job);
    run(job);
    resumed += 1;
  }
  return resumed;
}

/** Test hook: forget every job held in memory (as a restart does). */
export function resetWriterJobsForTest(): void {
  for (const job of jobs.values()) job.stop = true;
  jobs.clear();
}
