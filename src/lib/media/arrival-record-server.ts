import type { ArrivalReport } from './arrival-server';
import { isServerStorageEnabled } from '../storage/server-storage';

/**
 * What arriving did to a picture (arrival-server.ts), kept so the picture can say so later: a
 * stored plate colour corrected from its profile shows when that was first done, so a mismatch
 * inside a film between its earlier and later stills can be traced. Keyed by both the original's
 * bytes and the working copy's, so either finds it. Only the first record is kept (its date is
 * when it was first converted). In memory when the server keeps no data.
 */
export type ArrivalRecord = ArrivalReport & { at: number };

const KEY_PREFIX = 'picture-arrival:';
const SCOPE = 'global';
const memory = new Map<string, ArrivalRecord>();

async function kv() {
  return isServerStorageEnabled() ? import('../sqlite/kv') : null;
}

/** Nothing worth saying (a cloud engine's metadata removal is not a change to the picture). */
function worthKeeping(report: ArrivalReport): boolean {
  return Boolean(
    report.turnedUpright || report.colourFrom || report.unconvertedProfile || report.formatFrom
  );
}

export async function recordArrival(
  keys: readonly string[],
  report: ArrivalReport,
  at = Date.now()
): Promise<ArrivalRecord | null> {
  if (!worthKeeping(report)) return null;
  const { metadataRemoved: _metadata, ...picture } = report;
  const store = await kv();
  let first: ArrivalRecord | null = null;
  for (const key of keys) {
    const existing = store ? store.readKv<ArrivalRecord>(SCOPE, KEY_PREFIX + key) : memory.get(key);
    if (existing) first ??= existing;
  }
  const record = first ?? { ...picture, at };
  for (const key of keys) {
    if (store) {
      if (!store.readKv(SCOPE, KEY_PREFIX + key)) store.writeKv(SCOPE, KEY_PREFIX + key, record);
    } else if (!memory.has(key)) memory.set(key, record);
  }
  return record;
}

export async function readArrival(key: string): Promise<ArrivalRecord | null> {
  const store = await kv();
  return (store ? store.readKv<ArrivalRecord>(SCOPE, KEY_PREFIX + key) : memory.get(key)) ?? null;
}

/**
 * The words a picture shows for its record, or '' (arrival-note in the UI). Dates are the day it
 * was first done.
 */
export function arrivalNote(record: ArrivalRecord | null, locale = 'en-GB'): string {
  if (!record) return '';
  const day = new Date(record.at).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const parts: string[] = [];
  if (record.colourFrom) {
    parts.push(
      `Colour corrected from its ${record.colourFrom} profile on ${day}; new stills may look slightly more saturated than earlier takes.`
    );
  }
  if (record.unconvertedProfile) {
    parts.push(
      `Its colour profile (${record.unconvertedProfile}) couldn’t be converted, so it is used exactly as stored — its colours may look duller here than in other apps.`
    );
  }
  if (record.turnedUpright) parts.push(`Turned upright from its orientation tag on ${day}.`);
  if (record.formatFrom)
    parts.push(`Saved as JPEG from ${record.formatFrom} on ${day}, for the engines.`);
  return parts.join(' ');
}
