/**
 * Server: which contents are the same picture. As a picture arrives it may be turned upright, get
 * its colours converted, or be saved in another format (media/arrival-server.ts): the original and
 * the copy made of it have two hashes. The server records that pair from bytes it hashed itself;
 * nobody else can name one. Only that they are one picture is recorded, never an answer about it:
 * each answer is looked up under every version when it is asked for.
 *
 * One kv row per pair (scope `global`), only ever added. An earlier version doesn't read them.
 */
import { isServerStorageEnabled } from '../storage/server-storage';
import { encodeJson, getStudioDb, studioDbInTransaction, studioDbStamp } from './studio-db';

/** How a row's key starts; the two hashes follow. */
export const PICTURE_VERSIONS_KEY = 'picture-version:';
const SCOPE = 'global';
const END = `${PICTURE_VERSIONS_KEY}~`;
const SHA256 = /^[0-9a-f]{64}$/;
const PAIR = /^picture-version:([0-9a-f]{64}):([0-9a-f]{64})$/;

/** Every recorded pair, as groups. The same object for as long as no pair was added. */
export type PictureVersions = {
  /** All the contents that are this one picture, itself first. Through any number of pairs. */
  of: (sha256: string) => readonly string[];
};

const NONE: PictureVersions = { of: sha256 => [sha256] };

/**
 * These two contents are one picture. Throws when it can't be written: then nothing made of the one
 * is sent. (Without a data folder nothing is stored, no answer either.)
 */
export function recordPictureVersions(a: string, b: string): void {
  if (a === b || !isServerStorageEnabled()) return;
  if (!SHA256.test(a) || !SHA256.test(b)) throw new Error('not the hashes of two pictures');
  const key = `${PICTURE_VERSIONS_KEY}${[a, b].sort().join(':')}`;
  const now = Date.now();
  getStudioDb()
    .prepare('INSERT OR IGNORE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, ?)')
    .run(SCOPE, key, encodeJson({ v: 1 }), now);
}

let known: { stamp: string; database: string; count: number; versions: PictureVersions } | null =
  null;

/**
 * The pairs on record now. Kept in memory: read again only when there are more. Throws when they
 * can't be read: whoever asks lets nothing go then.
 */
export function pictureVersions(): PictureVersions {
  if (!isServerStorageEnabled()) return NONE;
  // Taken before reading: a write meanwhile makes the next ask look again.
  const stamp = studioDbStamp();
  if (known?.stamp === stamp) return known.versions;
  const db = getStudioDb();
  const within = 'FROM kv WHERE scope = ? AND key >= ? AND key < ?';
  // (Rows are only added, so as many as before are the same ones.)
  const { count } = db
    .prepare(`SELECT COUNT(*) AS count ${within}`)
    .get(SCOPE, PICTURE_VERSIONS_KEY, END) as { count: number };
  const database = stamp.split(':')[0]!;
  if (known?.database === database && known.count === count) {
    if (!studioDbInTransaction()) known.stamp = stamp;
    return known.versions;
  }
  const rows = db.prepare(`SELECT key ${within}`).all(SCOPE, PICTURE_VERSIONS_KEY, END) as {
    key: string;
  }[];
  const versions = rows.length === 0 ? NONE : groupsOf(rows.map(row => row.key));
  // What a transaction reads may still be undone.
  if (!studioDbInTransaction()) known = { stamp, database, count, versions };
  return versions;
}

function groupsOf(keys: readonly string[]): PictureVersions {
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const [, a, b] = PAIR.exec(key) ?? [];
    if (!a || !b) throw new Error('a record of two versions of a picture could not be read');
    const [one, other] = [groups.get(a) ?? [a], groups.get(b) ?? [b]];
    if (one === other) continue;
    const both = [...one, ...other];
    for (const sha256 of both) groups.set(sha256, both);
  }
  const ordered = new Map<string, readonly string[]>();
  return {
    of: sha256 => {
      const group = groups.get(sha256);
      if (!group) return [sha256];
      let first = ordered.get(sha256);
      if (!first) {
        first = [sha256, ...group.filter(each => each !== sha256)];
        ordered.set(sha256, first);
      }
      return first;
    },
  };
}

/** All the contents that are this one picture, itself first. Throws as pictureVersions. */
export const versionsOf = (sha256: string): readonly string[] => pictureVersions().of(sha256);

/** The other ones. */
export const otherVersionsOf = (sha256: string): readonly string[] => versionsOf(sha256).slice(1);
