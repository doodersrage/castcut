/**
 * Server: Cut's render queue (cut-render-queue.ts) — kept in the data folder's `cut-renders/`, run
 * one after another in the server process, whether or not a Cut page is open.
 *
 * - `queue.json`: the entries.
 * - `<id>.json`: an entry's snapshot (the encode request, as `/api/film/assemble` takes it), kept
 *   until it has rendered.
 * - `<id>.mp4` / `<id>.mov`, `<id>-stems.zip`: what it made, kept for CUT_RENDER_KEEP_MS (a week)
 *   after it finished, or until removed in Cut.
 *
 * A render waits while another film encode runs (a Cut film, a reel), so two never fight over the
 * CPU. A restart starts a render that was running again from its snapshot.
 *
 * Each render runs for the account that lined it up. With sign-in on, one whose
 * account is gone, disabled or not known isn't rendered.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { resolvePromptDataDir } from '../prompt/data-paths';
import { jobOwnerRefusalWithRetry } from '../auth/run-owner-server';
import { runAsComfyOwner } from '../comfyui/file-owner-server';
import { addServerNotice } from '../sqlite/server-notices';
import { titledShots } from '../adult/film-sounds';
import { filmAsAsked, filmContents } from '../adult/inline-sounds-server';
import { adultFilmRefsOf, type AdultFilmRefs } from '../gallery/adult-check';
import {
  filmAssembleBusy,
  forgetFilmAssembleJob,
  getFilmAssembleJob,
  readFilmAssembleStems,
  startFilmAssembleJob,
  type FilmAssembleJob,
  type StartFilmAssembleInput,
  filmAssembleJobAdultRefs,
} from '../video/assemble-jobs';
import {
  CUT_RENDER_KEEP_MS,
  cutRenderDoneProgress,
  cutRendersAfterRestart,
  expiredCutRenders,
  isCutRenderId,
  newCutRenderId,
  nextCutRender,
  normalizeCutRenders,
  type CutRender,
} from './cut-render-queue';

export type CutRenderQueueDeps = {
  /** The folder the queue lives in. */
  dir: () => string;
  start: (input: StartFilmAssembleInput) => Promise<{ id: string }>;
  job: (id: string) => FilmAssembleJob | null;
  stems: (id: string) => Buffer | null;
  /** What the finished film is made of (without what its encode left out). */
  refs: (id: string) => AdultFilmRefs | null;
  busy: () => boolean;
  forget: (id: string) => void;
  /** The data folder a job's outputRelativePath is under. */
  dataDir: () => string;
  pollMs: number;
  now: () => number;
  /** Why a render may not run for the account that lined it up; null: it may (jobOwnerRefusal). */
  refusal: (userId: string | null | undefined) => string | null | Promise<string | null>;
  /** Say that a render ended (sqlite/server-notices.ts). */
  notify: (notice: Parameters<typeof addServerNotice>[0]) => void;
};

/**
 * Start a render lined up earlier: its shots are asked about again, as when it was lined up
 * (api/cut/renders). One that waits for its picture check by now stops the render, and it says so.
 * Held ones are asked about by the encode itself (assemble-jobs.ts).
 */
async function startQueuedRender(input: StartFilmAssembleInput): Promise<{ id: string }> {
  const { refuseUntracedWaitingShots } = await import('../adult/untraced-egress-server');
  const waiting = await refuseUntracedWaitingShots(
    [...input.shots, { pipUrl: input.logo?.url }],
    { userId: input.userId ?? null, requestOrigin: input.requestOrigin },
    // (A shot that can't be read just now doesn't fail the render: the finished film's download asks.)
    'film'
  );
  if (waiting) {
    const { error } = (await waiting.json()) as { error?: string };
    throw new Error(error || 'A shot of this film waits for its picture check.');
  }
  return startFilmAssembleJob(input);
}

const defaultDeps: CutRenderQueueDeps = {
  dir: () => path.join(/* turbopackIgnore: true */ resolvePromptDataDir(), 'cut-renders'),
  start: startQueuedRender,
  job: getFilmAssembleJob,
  stems: readFilmAssembleStems,
  refs: filmAssembleJobAdultRefs,
  busy: filmAssembleBusy,
  forget: forgetFilmAssembleJob,
  dataDir: () => resolvePromptDataDir(),
  pollMs: 1000,
  now: () => Date.now(),
  refusal: userId => jobOwnerRefusalWithRetry(userId, 'lined it up'),
  notify: addServerNotice,
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type CutRenderQueue = ReturnType<typeof createCutRenderQueue>;

/** The files a render may have in the queue's folder. */
function renderFileNames(entry: CutRender): string[] {
  return [`${entry.id}.json`, `${entry.id}.mp4`, `${entry.id}.mov`, `${entry.id}-stems.zip`];
}

export function createCutRenderQueue(deps: CutRenderQueueDeps = defaultDeps) {
  /** Changed from what it is at that moment, never from a copy read before an await (#969). */
  let list: CutRender[] | null = null;
  let loading: Promise<void> | null = null;
  let pumping: Promise<void> | null = null;
  let closed = false;
  /** The film encodes this queue started and still holds (the jobs status counts them once). */
  const encodes = new Set<string>();
  let saving: Promise<void> = Promise.resolve();
  /** Since when the list can't be written; null while saves work. */
  let unsavedSince: number | null = null;

  const file = (name: string) => path.join(/* turbopackIgnore: true */ deps.dir(), name);
  const indexFile = () => file('queue.json');
  const requestFile = (id: string) => file(`${id}.json`);

  async function load(): Promise<CutRender[]> {
    if (list) return list;
    // Read once per process, by the first looks together: anything left running went with the last.
    loading ??= fs
      .readFile(indexFile(), 'utf8')
      .then(text => JSON.parse(text) as unknown)
      .catch(() => [])
      .then(raw => {
        list = cutRendersAfterRestart(normalizeCutRenders(raw));
      });
    await loading;
    return list ?? [];
  }

  /**
   * Written one at a time, through a temporary file (never half a list). One that fails is said,
   * and the next is tried all the same.
   */
  function save(): Promise<void> {
    const snapshot = JSON.stringify(list ?? [], null, 1);
    saving = saving.then(async () => {
      try {
        await fs.mkdir(deps.dir(), { recursive: true });
        const tmp = `${indexFile()}.tmp`;
        await fs.writeFile(tmp, snapshot);
        await fs.rename(tmp, indexFile());
        unsavedSince = null;
      } catch (error) {
        sayUnsaved(error);
      }
    });
    return saving;
  }

  /** No one owns it: with sign-in on, the administrator is told. One key until a save works. */
  function sayUnsaved(error: unknown): void {
    console.warn('Could not save the Cut render queue:', error);
    unsavedSince ??= deps.now();
    const code = (error as NodeJS.ErrnoException | null)?.code;
    deps.notify({
      key: `render-queue-unsaved:${unsavedSince}`,
      title: 'Cut’s render queue couldn’t be saved',
      body: `It goes on for now, but after a restart it would be as it was last saved. Check that the data folder has free space and can be written to${code ? ` (${code})` : ''}.`,
      href: '/cut',
      tone: 'danger',
    });
  }

  function patch(id: string, change: Partial<CutRender>): CutRender | null {
    const at = list?.findIndex(entry => entry.id === id) ?? -1;
    if (!list || at < 0) return null;
    const next: CutRender = { ...list[at]!, ...change };
    list = [...list.slice(0, at), next, ...list.slice(at + 1)];
    return next;
  }

  async function removeFiles(entry: CutRender): Promise<void> {
    await Promise.all(
      renderFileNames(entry).map(name => fs.rm(file(name), { force: true }).catch(() => undefined))
    );
  }

  /** Finished renders past their week, the cap aside (the Storage page's clear-up). */
  function pastWeekIds(current: readonly CutRender[]): Set<string> {
    return new Set(expiredCutRenders(current, deps.now(), CUT_RENDER_KEEP_MS, Infinity));
  }

  async function measureFiles(
    current: readonly CutRender[],
    ids: ReadonlySet<string>
  ): Promise<{ bytes: number; files: number }> {
    let bytes = 0;
    let files = 0;
    for (const entry of current) {
      if (!ids.has(entry.id)) continue;
      for (const name of renderFileNames(entry)) {
        const stat = await fs.lstat(file(name)).catch(() => null);
        if (!stat?.isFile()) continue;
        bytes += stat.size;
        files += 1;
      }
    }
    return { bytes, files };
  }

  /** Finished renders past their week (or past the cap) go, files and all. */
  async function sweep(): Promise<void> {
    const current = await load();
    const gone = new Set(expiredCutRenders(current, deps.now()));
    if (gone.size === 0) return;
    list = (list ?? current).filter(entry => !gone.has(entry.id));
    await save();
    for (const entry of current) if (gone.has(entry.id)) await removeFiles(entry);
  }

  /** Move a finished job's film into the queue's folder (copy when it is on another disk). */
  async function keepOutput(entry: CutRender, job: FilmAssembleJob): Promise<void> {
    const extension = job.extension === 'mov' ? 'mov' : 'mp4';
    const target = file(`${entry.id}.${extension}`);
    if (!job.outputRelativePath) throw new Error('The encode finished without a film.');
    const source = path.join(/* turbopackIgnore: true */ deps.dataDir(), job.outputRelativePath);
    await fs.mkdir(deps.dir(), { recursive: true });
    await fs.rename(source, target).catch(async () => {
      await fs.copyFile(source, target);
      await fs.rm(source, { force: true }).catch(() => undefined);
    });
    const stems = deps.stems(job.id);
    if (stems) await fs.writeFile(file(`${entry.id}-stems.zip`), stems);
    const { size } = await fs.stat(target);
    const adultRefs = deps.refs(job.id);
    patch(entry.id, {
      status: 'done',
      ratio: 1,
      // What the sound-only raise did and what was left out, as an in-page render says them (kept
      // in progress: no new field).
      progress: cutRenderDoneProgress(job.soundLineNote, job.leftOutNote),
      ...(adultRefs ? { adultRefs } : {}),
      finishedAt: deps.now(),
      extension,
      byteLength: size,
      ...(stems ? { hasStems: true } : {}),
    });
  }

  /** Its account may not have it rendered: said on the render, and to the administrator. */
  async function refuse(entry: CutRender, why: string): Promise<void> {
    const reason = `Not rendered: ${why}. The cut itself is unchanged.`;
    patch(entry.id, {
      status: 'error',
      ratio: 0,
      progress: 'Failed',
      error: reason,
      finishedAt: deps.now(),
    });
    deps.notify({
      key: `render:${entry.id}`,
      // No one's: with sign-in on the administrators read it (server-notices.ts).
      owner: null,
      title: `${entry.label} didn’t render`,
      body: reason,
      href: '/cut',
      tone: 'danger',
    });
    await fs.rm(requestFile(entry.id), { force: true }).catch(() => undefined);
    await save();
  }

  async function runOne(entry: CutRender): Promise<void> {
    patch(entry.id, { status: 'running', ratio: 0, progress: 'Starting…', startedAt: deps.now() });
    await save();
    let jobId: string | null = null;
    try {
      const input = JSON.parse(
        await fs.readFile(requestFile(entry.id), 'utf8')
      ) as StartFilmAssembleInput;
      const started = await deps.start({
        ...input,
        requestOrigin: entry.origin ?? input.requestOrigin,
        userId: entry.userId ?? null,
      });
      jobId = started.id;
      encodes.add(jobId);
      for (;;) {
        await wait(deps.pollMs);
        const job = deps.job(jobId);
        if (!job) throw new Error('The encode was lost on the server.');
        if (job.status === 'error') throw new Error(job.error || 'The film encode failed.');
        if (job.status === 'completed') {
          await keepOutput(entry, job);
          deps.notify({
            key: `render:${entry.id}`,
            owner: entry.userId,
            title: `${entry.label} is rendered`,
            body: `Download it from the render queue in Cut.${job.leftOutNote ? ` The film ${job.leftOutNote}.` : ''}`,
            href: '/cut',
            tone: 'success',
          });
          break;
        }
        patch(entry.id, { ratio: job.ratio, progress: job.label });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'The film encode failed.';
      patch(entry.id, {
        status: 'error',
        ratio: 0,
        progress: 'Failed',
        error: reason,
        finishedAt: deps.now(),
      });
      deps.notify({
        key: `render:${entry.id}`,
        owner: entry.userId,
        title: `${entry.label} didn’t render`,
        body: reason,
        href: '/cut',
        tone: 'danger',
      });
    } finally {
      if (jobId) {
        deps.forget(jobId);
        encodes.delete(jobId);
      }
      // The snapshot has served: the film (or the reason it failed) is what's kept.
      await fs.rm(requestFile(entry.id), { force: true }).catch(() => undefined);
      await save();
    }
  }

  /** Run what waits, one at a time, until nothing does. */
  function pump(): Promise<void> {
    pumping ??= (async () => {
      try {
        for (;;) {
          if (closed) return;
          await load();
          const next = nextCutRender(list ?? []);
          if (!next) return;
          // Another film encode first (a Cut film the page is waiting on).
          if (deps.busy()) {
            if (next.progress !== 'Waiting for the film being cut to finish') {
              patch(next.id, { progress: 'Waiting for the film being cut to finish' });
            }
            await wait(deps.pollMs * 2);
            continue;
          }
          const checked = deps.refusal(next.userId);
          const waited = typeof checked === 'object' && checked !== null;
          const why = waited ? await checked : checked;
          if (waited) {
            if (closed) return;
            if (nextCutRender(list ?? [])?.id !== next.id) continue;
            if (!why && deps.busy()) continue;
          }
          if (why) {
            await refuse(next, why);
            continue;
          }
          // For its own account.
          await runAsComfyOwner(next.userId, () => runOne(next));
        }
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  }

  async function get(id: string): Promise<CutRender | null> {
    if (!isCutRenderId(id)) return null;
    return (await load()).find(entry => entry.id === id) ?? null;
  }

  return {
    /** Line a render up: its snapshot is written first, then it waits its turn. */
    async add(input: {
      label: string;
      filename: string;
      request: StartFilmAssembleInput;
      userId: string | null;
      origin?: string;
    }): Promise<CutRender> {
      await load();
      const asked = await filmAsAsked(input.request, input.userId);
      const contents = await filmContents(input.request, asked);
      const id = newCutRenderId(deps.now());
      await fs.mkdir(deps.dir(), { recursive: true });
      try {
        await fs.writeFile(requestFile(id), JSON.stringify(input.request));
      } catch (error) {
        await fs.rm(requestFile(id), { force: true }).catch(() => undefined);
        throw error;
      }
      const entry: CutRender = {
        id,
        label: input.label.trim().slice(0, 80) || 'Film',
        filename: input.filename,
        status: 'waiting',
        ratio: 0,
        progress: 'Waiting',
        createdAt: deps.now(),
        userId: input.userId,
        ...(input.origin ? { origin: input.origin } : {}),
        adultRefs: adultFilmRefsOf(
          titledShots(asked.shots),
          input.request.logo?.url,
          asked.sounds,
          contents
        ),
      };
      list = [...(list ?? []), entry];
      await save();
      void pump();
      return entry;
    },

    /** The queue as it stands (and the next render started, if one waits). */
    async list(): Promise<CutRender[]> {
      await sweep();
      const current = await load();
      if (nextCutRender(current)) void pump();
      return current;
    },

    get,

    /** The queue as it stands, read only: nothing swept, nothing started (the jobs status). */
    async peek(): Promise<CutRender[]> {
      return [...(await load())];
    },

    /** The film encode jobs this queue's renders are running now. */
    encodeIds: (): string[] => [...encodes],

    /** A waiting or finished render, with its files; a running one can't be taken out. */
    async remove(id: string): Promise<'removed' | 'running' | 'missing'> {
      await load();
      const entry = list?.find(item => item.id === id);
      if (!entry) return 'missing';
      if (entry.status === 'running') return 'running';
      list = (list ?? []).filter(item => item.id !== id);
      await save();
      await removeFiles(entry);
      return 'removed';
    },

    /** Where a finished render's film (or stems) is, to stream it. */
    async filePath(id: string, which: 'film' | 'stems'): Promise<string | null> {
      const entry = await get(id);
      if (!entry || entry.status !== 'done') return null;
      if (which === 'stems') return entry.hasStems ? file(`${id}-stems.zip`) : null;
      return file(`${id}.${entry.extension ?? 'mp4'}`);
    },

    /**
     * The finished renders past their week (the Storage page's clear-up): how many, and the bytes
     * their files hold. Only the week counts here, not the cap — what the next look at the queue
     * would sweep anyway. A waiting or running render is never among them.
     */
    async pastWeek(): Promise<{ renders: number; bytes: number; files: number }> {
      const current = await load();
      const ids = pastWeekIds(current);
      return { renders: ids.size, ...(await measureFiles(current, ids)) };
    },

    /** Take the renders past their week out of the queue, files and all (decided now, again). */
    async clearPastWeek(): Promise<{ renders: number; bytes: number; files: number }> {
      const current = await load();
      const ids = pastWeekIds(current);
      if (ids.size === 0) return { renders: 0, bytes: 0, files: 0 };
      const { bytes, files } = await measureFiles(current, ids);
      // Out of the list first: a download asked for meanwhile finds no render, never half a file.
      list = (list ?? current).filter(entry => !ids.has(entry.id));
      await save();
      for (const entry of current) if (ids.has(entry.id)) await removeFiles(entry);
      return { renders: ids.size, bytes, files };
    },

    /** For tests: let the running render finish. */
    idle: () => pumping ?? Promise.resolve(),

    /** For tests: start nothing more (as a process that has gone would). */
    close: () => {
      closed = true;
    },
  };
}

/** The server's one queue (on globalThis: a dev reload still finds it). */
export function cutRenderQueue(): CutRenderQueue {
  const holder = globalThis as { __castcutCutRenders?: CutRenderQueue };
  return (holder.__castcutCutRenders ??= createCutRenderQueue());
}
