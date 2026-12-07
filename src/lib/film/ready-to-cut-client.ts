'use client';
/**
 * Episodes ready to cut, asked of the server (/api/film/ready-to-cut, cut-ready-server.ts). Each is
 * best-effort: a server that can't answer (an older one, no server storage, offline) has none.
 */
import { normalizeCutReadyMark, type CutReadyMark } from './cut-ready';

/** This owner's episodes ready to cut, newest first ([] when the server can't say). */
export async function fetchCutReadyMarks(fetchImpl: typeof fetch = fetch): Promise<CutReadyMark[]> {
  try {
    const response = await fetchImpl('/api/film/ready-to-cut', { credentials: 'same-origin' });
    if (!response.ok) return [];
    const body = (await response.json().catch(() => ({}))) as { marks?: unknown };
    return (Array.isArray(body.marks) ? body.marks : [])
      .map(normalizeCutReadyMark)
      .filter((mark): mark is CutReadyMark => mark?.status === 'ready');
  } catch {
    return [];
  }
}

/** One run's mark (its read-ahead, for What it did), or null. */
export async function fetchCutReadyMark(
  runId: string,
  fetchImpl: typeof fetch = fetch
): Promise<CutReadyMark | null> {
  try {
    const response = await fetchImpl(`/api/film/ready-to-cut?runId=${encodeURIComponent(runId)}`, {
      credentials: 'same-origin',
    });
    if (!response.ok) return null;
    const body = (await response.json().catch(() => ({}))) as { mark?: unknown };
    return normalizeCutReadyMark(body.mark);
  } catch {
    return null;
  }
}

/** Cut kept the film of this Cast's script: its marks go (nothing happens when it can't). */
export async function clearCutReadyMarks(
  which: { castId: string; scriptId?: string },
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  try {
    await fetchImpl('/api/film/ready-to-cut', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(which),
    });
  } catch {
    // Asked again the next time Cut keeps it.
  }
}
