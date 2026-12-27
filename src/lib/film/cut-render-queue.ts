/**
 * Cut's render queue, kept on the server (cut-render-queue-server.ts): versions lined up in Cut —
 * a profile's, the ProRes master, an audio-described one — render one after another whether or
 * not the page is open, and wait in the data folder's `cut-renders/` to be downloaded. Pure: the
 * entries, what runs next, and what is cleaned up.
 *
 * Each entry is a snapshot: the cut as it was when it was added (its shots, options and the
 * profile's settings), so editing on doesn't change a version already lined up.
 */

import { isFilmLeftOutNote } from '../video/cut-overlay';
import { normalizeAdultFilmRefs, type AdultFilmRefs } from '../gallery/adult-check';

/** A finished (or failed) render is kept this long, then its files are removed. */
export const CUT_RENDER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** At most this many entries are kept; the oldest finished ones go first. */
export const CUT_RENDERS_MAX = 40;

export type CutRenderStatus = 'waiting' | 'running' | 'done' | 'error';

export type CutRender = {
  id: string;
  /** What it is, as the queue shows it ("Vertical social", "ProRes master"). */
  label: string;
  /** The download's name without its extension ("rae-film-2026-12-02"). */
  filename: string;
  status: CutRenderStatus;
  /** 0–1 while it runs. */
  ratio: number;
  /**
   * What the encode is doing ("Encoding shot 3 of 12…"), or why it waits. Once done, what the
   * sound-only raise did (sound-line-raise.ts soundLineRaiseNote) when it did anything, else
   * CUT_RENDER_READY (cutRenderDoneProgress, cutRenderSoundNote).
   */
  progress: string;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** The film's extension once made: mp4, or mov for a master. */
  extension?: 'mp4' | 'mov';
  byteLength?: number;
  /** A stems .zip was written beside it. */
  hasStems?: boolean;
  /** Whose it is (sign-in on); null without sign-in. */
  userId?: string | null;
  /** The app's address when it was added: the encode fetches the shots from it. */
  origin?: string;
  /**
   * Its shots and logo (server only, never sent to the page): its download is checked against
   * them again. Renders lined up by an earlier version have none.
   */
  adultRefs?: AdultFilmRefs;
};

/** Ids are file names in `cut-renders/`: letters and digits only. */
export function isCutRenderId(value: unknown): value is string {
  return typeof value === 'string' && /^r[a-z0-9]{6,40}$/.test(value);
}

export function newCutRenderId(now = Date.now(), random = Math.random()): string {
  return `r${now.toString(36)}${Math.floor(random * 36 ** 6)
    .toString(36)
    .padStart(6, '0')}`;
}

const STATUSES: readonly CutRenderStatus[] = ['waiting', 'running', 'done', 'error'];

/** A safe download name (no folders, no quotes); `film` when nothing is left. */
export function cutRenderFilename(value: unknown): string {
  const name =
    typeof value === 'string'
      ? value
          .replace(/\.[a-z0-9]{2,4}$/i, '')
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .replace(/^[-.]+|[-.]+$/g, '')
          .slice(0, 80)
      : '';
  return name || 'film';
}

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** The stored list, read back: entries that don't read are dropped. */
export function normalizeCutRenders(value: unknown): CutRender[] {
  if (!Array.isArray(value)) return [];
  const out: CutRender[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    if (!isCutRenderId(entry.id) || seen.has(entry.id)) continue;
    const status = STATUSES.includes(entry.status as CutRenderStatus)
      ? (entry.status as CutRenderStatus)
      : null;
    const createdAt = num(entry.createdAt);
    if (!status || createdAt === undefined) continue;
    seen.add(entry.id);
    out.push({
      id: entry.id,
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : 'Film',
      filename: cutRenderFilename(entry.filename),
      status,
      ratio: Math.min(1, Math.max(0, num(entry.ratio) ?? 0)),
      progress: typeof entry.progress === 'string' ? entry.progress : '',
      ...(typeof entry.error === 'string' ? { error: entry.error } : {}),
      createdAt,
      ...(num(entry.startedAt) !== undefined ? { startedAt: num(entry.startedAt) } : {}),
      ...(num(entry.finishedAt) !== undefined ? { finishedAt: num(entry.finishedAt) } : {}),
      ...(entry.extension === 'mp4' || entry.extension === 'mov'
        ? { extension: entry.extension }
        : {}),
      ...(num(entry.byteLength) !== undefined ? { byteLength: num(entry.byteLength) } : {}),
      ...(entry.hasStems === true ? { hasStems: true } : {}),
      ...(typeof entry.userId === 'string' ? { userId: entry.userId } : {}),
      ...(typeof entry.origin === 'string' ? { origin: entry.origin } : {}),
      ...(normalizeAdultFilmRefs(entry.adultRefs)
        ? { adultRefs: normalizeAdultFilmRefs(entry.adultRefs)! }
        : {}),
    });
  }
  return out;
}

/**
 * After the server restarts: a render that was running starts again from its snapshot (the
 * encode it was in went with the old process).
 */
export function cutRendersAfterRestart(list: readonly CutRender[]): CutRender[] {
  return list.map(entry =>
    entry.status === 'running'
      ? {
          ...entry,
          status: 'waiting',
          ratio: 0,
          progress: 'Waiting — the server restarted, so it starts again',
          startedAt: undefined,
        }
      : entry
  );
}

/** The next to render: the first waiting, oldest first; none while one runs. */
export function nextCutRender(list: readonly CutRender[]): CutRender | null {
  if (list.some(entry => entry.status === 'running')) return null;
  return (
    [...list]
      .filter(entry => entry.status === 'waiting')
      .sort((a, b) => a.createdAt - b.createdAt)[0] ?? null
  );
}

/**
 * The entries to remove now: finished ones kept past `keepMs`, then the oldest finished ones past
 * the cap. Waiting and running ones are never removed here.
 */
export function expiredCutRenders(
  list: readonly CutRender[],
  now = Date.now(),
  keepMs = CUT_RENDER_KEEP_MS,
  max = CUT_RENDERS_MAX
): string[] {
  const finished = (entry: CutRender) => entry.status === 'done' || entry.status === 'error';
  const gone = new Set(
    list
      .filter(entry => finished(entry) && now - (entry.finishedAt ?? entry.createdAt) > keepMs)
      .map(entry => entry.id)
  );
  const left = list.filter(entry => !gone.has(entry.id));
  const over = left.length - max;
  if (over > 0) {
    left
      .filter(finished)
      .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt))
      .slice(0, over)
      .forEach(entry => gone.add(entry.id));
  }
  return [...gone];
}

/** When a finished render's files are removed. */
export function cutRenderKeptUntil(entry: CutRender, keepMs = CUT_RENDER_KEEP_MS): number | null {
  if (entry.status !== 'done' && entry.status !== 'error') return null;
  return (entry.finishedAt ?? entry.createdAt) + keepMs;
}

/** The entries a person sees: their own with sign-in on, all of them without. */
export function visibleCutRenders(list: readonly CutRender[], userId: string | null): CutRender[] {
  return userId === null ? [...list] : list.filter(entry => entry.userId === userId);
}

/** What the page shows (no address or owner). */
export function publicCutRender(entry: CutRender): CutRender {
  const { origin: _origin, userId: _userId, adultRefs: _adultRefs, ...rest } = entry;
  return rest;
}

/** A finished render's progress when the encode had nothing to say. */
export const CUT_RENDER_READY = 'Ready to download';

/** The longest sound note kept (as assemble.ts keeps it for a film the page waits on). */
const SOUND_NOTE_MAX = 300;

/**
 * A finished render's progress: the encode's sound-only raise note (the one an in-page render
 * shows in Cut's status), so the queue can show it too, with what the film was made without on a
 * line of its own before it; CUT_RENDER_READY without either.
 */
export function cutRenderDoneProgress(soundLineNote: unknown, leftOutNote?: unknown): string {
  const notes = [leftOutNote, soundLineNote].flatMap(value => {
    const note = typeof value === 'string' ? value.trim() : '';
    return note ? [note.slice(0, SOUND_NOTE_MAX)] : [];
  });
  return notes.join('\n') || CUT_RENDER_READY;
}

/** A finished render's notes: what it was made without, and its sound's. */
function doneNotes(entry: Pick<CutRender, 'status' | 'progress'>): {
  leftOut: string | null;
  sound: string | null;
} {
  const text = entry.status === 'done' ? entry.progress.trim() : '';
  if (!text || text === CUT_RENDER_READY) return { leftOut: null, sound: null };
  const [first = '', ...rest] = text.split('\n');
  const leftOut = isFilmLeftOutNote(first) ? first.slice(0, SOUND_NOTE_MAX) : null;
  const sound = (leftOut ? rest.join('\n') : text).trim().slice(0, SOUND_NOTE_MAX);
  return { leftOut, sound: sound || null };
}

/** What a finished render was made without (an overlay, the logo), to show beside it; or null. */
export function cutRenderLeftOutNote(entry: Pick<CutRender, 'status' | 'progress'>): string | null {
  return doneNotes(entry).leftOut;
}

/** What a finished render's sound-only raise did, to show beside it; null when nothing. */
export function cutRenderSoundNote(entry: Pick<CutRender, 'status' | 'progress'>): string | null {
  return doneNotes(entry).sound;
}

/** Where a finished render's film or stems download from. */
export function cutRenderDownloadUrl(id: string, which: 'film' | 'stems' = 'film'): string {
  return `/api/cut/renders?id=${encodeURIComponent(id)}&download=${which}`;
}
