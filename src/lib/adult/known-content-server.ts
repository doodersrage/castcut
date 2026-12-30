/**
 * Server: is this content one the adult check knows already? By a hold on anyone's list, a stored
 * check answer, or a link that names its hash. Read only.
 */

import {
  adultRefKeys,
  normalizeAdultDerivedLinks,
  type AdultMediaRef,
} from '../gallery/adult-check';
import { ADULT_LINKS_KEY, adultHeldIndexAllOwners } from '../sqlite/adult-held';
import { otherVersionsOf } from '../sqlite/picture-versions';
import { decodeJson, getStudioDb } from '../sqlite/studio-db';
import { contentsThatStay } from './server-verdict-server';

type Links = ReturnType<typeof normalizeAdultDerivedLinks>['links'];

/** The links as they were last read, for as long as the stored rows are the same. */
let lastRead: { rows: string[]; links: Links[]; sources: Map<string, string[]> } | null = null;

/** Every list's links, and what each key is made from. Throws when they can't be read. */
function everyList(): { links: Links[]; sources: ReadonlyMap<string, readonly string[]> } {
  const rows = (
    getStudioDb()
      .prepare('SELECT json FROM kv WHERE key = ? ORDER BY scope')
      .all(ADULT_LINKS_KEY) as { json: string }[]
  ).map(({ json }) => json);
  const same =
    lastRead?.rows.length === rows.length && lastRead.rows.every((r, i) => r === rows[i]);
  if (lastRead && same) return lastRead;
  const links = rows.map(json => normalizeAdultDerivedLinks(decodeJson(json)).links);
  const sources = new Map<string, string[]>();
  for (const link of links.flatMap(each => Object.values(each))) {
    for (const key of link.k) sources.set(key, [...(sources.get(key) ?? []), ...link.src]);
  }
  lastRead = { rows, links, sources };
  return lastRead;
}

/**
 * Is any of these made from content a stored check stopped (contentsThatStay), by the links that
 * say what each is made from, or such content itself (`contents`, sha256)? What can't be read is yes.
 */
export function fromRefusedContent(
  refs: readonly AdultMediaRef[],
  contents: readonly string[] = []
): boolean {
  try {
    const refused = contentsThatStay();
    if (refused.size === 0) return false;
    const waiting = [...refs.flatMap(adultRefKeys), ...contents.map(sha256 => `h:${sha256}`)];
    if (waiting.length === 0) return false;
    const { sources } = everyList();
    const seen = new Set<string>();
    for (let key = waiting.pop(); key !== undefined; key = waiting.pop()) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (key.startsWith('h:')) {
        if (refused.has(key.slice(2))) return true;
        // What the picture's other versions are made from, too.
        waiting.push(...otherVersionsOf(key.slice(2)).map(sha256 => `h:${sha256}`));
      }
      waiting.push(...(sources.get(key) ?? []));
    }
    return false;
  } catch {
    return true;
  }
}

/** A list or answer that can't be read is yes: whoever asks then follows the content. */
export function contentIsKnown(sha256: string): boolean {
  const key = `h:${sha256}`;
  try {
    const index = adultHeldIndexAllOwners();
    if (index.unreadable || (index.marksOf?.(key) ?? []).length > 0) return true;
    const db = getStudioDb();
    if (db.prepare('SELECT 1 FROM comfy_file_checks WHERE sha256 = ? LIMIT 1').get(sha256)) {
      return true;
    }
    return everyList().links.some(links =>
      Object.values(links).some(link => link.k.includes(key) || link.src.includes(key))
    );
  } catch {
    return true;
  }
}
