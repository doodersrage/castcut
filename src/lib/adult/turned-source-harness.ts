/**
 * For the rows about what a tool makes from a picture stored lying on its side: the picture is
 * made, read by the tool, gone afterwards, and then answered about in each way. The answers are kept
 * by its content as stored; the tool read it turned upright. Made-up pictures only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { COMFY, forgetMemos, leavesBy, view, withText, type Who } from './copies-of-held-harness';

export const LOCK = '/api/gallery/media/identity';
export const shaOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const STORED = {
  upright: { orientation: 1, as: 'jpeg' },
  'on its side': { orientation: 6, as: 'jpeg' },
  'on its side, a PNG': { orientation: 6, as: 'png' },
  'upside down': { orientation: 3, as: 'jpeg' },
} as const;
export type Stored = keyof typeof STORED;

/** A picture that is 832 by 1216 as it is shown; `graph`: in it, as ComfyUI saves one (a PNG). */
export async function storedPicture(how: Stored, graph?: string): Promise<Buffer> {
  const { orientation, as } = STORED[how];
  const [width, height] = orientation > 4 ? [1216, 832] : [832, 1216];
  const flat = sharp({ create: { width, height, channels: 3, background: '#886655' } });
  if (orientation > 1) flat.withMetadata({ orientation });
  const bytes = await (as === 'png' || graph ? flat.png() : flat.jpeg()).toBuffer();
  return graph ? withText(bytes, 'prompt', graph) : bytes;
}
/** The content a tool reads. */
export async function shownContent(stored: Buffer): Promise<string> {
  const { uprightStill } = await import('../media/arrival-server');
  return shaOf(await uprightStill(stored));
}

const ID = 'the-turned-still';
const cookieOf = (who: Who): Record<string, string> => (who.cookie ? { cookie: who.cookie } : {});
const request = (who: Who, body: string | FormData) =>
  new Request('http://castcut.test/api/gallery/media/persist', {
    method: 'POST',
    body,
    headers: {
      ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
      ...cookieOf(who),
    },
  });

/** Where a tool reads it, and what happens to it afterwards (its file, row and copy go too). */
export const SOURCES = {
  'a still, deleted': 'its file',
  'a still read from its kept copy, deleted': 'its kept copy',
  'the face picture, removed': 'the face picture',
  'the face picture, replaced': 'the face picture',
} as const;
export type Source = keyof typeof SOURCES;

type Case = {
  who: Who;
  /** The still's file, in `files` (the stand-in ComfyUI's). */
  name: string;
  stored: Buffer;
  files: Map<string, Buffer>;
  source: Source;
};

/** The picture where the tool reads it: its address, and how it goes. */
export async function placed({ who, name, stored, files, source }: Case) {
  const { upsertGalleryEntries, writeGalleryDeletedIds } = await import('../sqlite/gallery');
  const { persistGalleryOriginalFile } = await import('../gallery/media-store');
  const { keptGalleryFile } = await import('../gallery/kept-files');
  const persist = await import('../../app/api/gallery/media/persist/route');
  const ref = { filename: name, subfolder: '', type: 'output' };
  files.set(name, stored);
  upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: ID, promptId: `job-of-${ID}`, prompt: 'a portrait', status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: [ref] },
    } as never,
  ]);
  persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: ID, buffer: stored, filename: name },
    contentType: 'image/png',
  });
  const where = SOURCES[source];
  if (where === 'the face picture') {
    const body = JSON.stringify({ kind: 'identity', comfyUrl: COMFY, ...ref, galleryEntryId: ID });
    assert.equal((await persist.POST(request(who, body))).status, 200, 'saved');
    // The app's own address, asked for it as its account.
    const { setPinnedTransportForTests } = await import('../server/url-safety-server');
    const { GET } = await import('../../app/api/gallery/media/identity/route');
    setPinnedTransportForTests(async url => {
      assert.equal(url.pathname, LOCK);
      return GET(new Request(url, { headers: cookieOf(who) }));
    });
  }
  const url = {
    'its file': view(name),
    'its kept copy': `/api/gallery/media/${ID}?variant=original`,
    'the face picture': LOCK,
  }[where];
  const goes = async () => {
    if (source === 'the face picture, removed')
      rmSync(join(process.env.PROMPT_DATA_DIR!, 'identity', who.userId ?? '_global', 'lock'));
    if (source === 'the face picture, replaced') {
      const other = sharp({
        create: { width: 64, height: 96, channels: 3, background: '#3355aa' },
      });
      const form = new FormData();
      form.set('kind', 'identity');
      const bytes = new Uint8Array(await other.png().toBuffer());
      form.set('file', new File([bytes], 'me.png', { type: 'image/png' }));
      assert.equal((await persist.POST(request(who, form))).status, 200, 'replaced');
    }
    writeGalleryDeletedIds(who.userId ?? '', [ID]);
    files.delete(name);
    rmSync(keptGalleryFile({ userId: who.userId, entryId: ID })!.path);
  };
  return { url, goes };
}

/** What happens to what was made from it, by what is known of the picture that is gone. */
export const FOLLOWS = {
  passed: 'goes',
  'held only': 'stays',
  'bare skin': 'stays',
  'not clearly adult': 'stays',
  refused: 'stays',
};

/** Each answer about the picture in turn, and whether `made` leaves then: every way, or none. */
export async function afterEachAnswer(
  { who, name, stored }: Pick<Case, 'who' | 'name' | 'stored'>,
  made: string,
  settle: () => Promise<void>
): Promise<Record<string, string>> {
  const verdicts = await import('./server-verdict-server');
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { recordAdultHeldFile } = await import('../sqlite/adult-held');
  const file = { filename: name, subfolder: '', type: 'output' };
  const hold = (state: 'withheld' | null) => recordAdultHeldFile(who.userId, ID, { file }, state);
  const key = verdicts.gateFileKey(file)!;
  const sha256 = shaOf(stored);
  const answer = (state: 'clear' | 'pending' | 'withheld', why: string) => {
    // (A later answer doesn't always take the place of an earlier one.)
    getStudioDb()
      .prepare('DELETE FROM comfy_file_checks WHERE file_key = ? AND sha256 = ?')
      .run(key, sha256);
    verdicts.writeGateVerdict(key, sha256, state, ['age', 'bare', 'frames'], why);
    assert.equal(verdicts.readGateVerdict(key, sha256)?.why, why);
  };
  const said: Record<string, string> = {};
  const ask = async (of: string) => {
    forgetMemos();
    await leavesBy(who, made);
    await settle();
    const ways = await leavesBy(who, made);
    said[of] = ways.length === 0 ? 'stays' : ways.length >= 5 ? 'goes' : ways.join(', ');
  };
  answer('clear', 'passed');
  await ask('passed');
  hold('withheld');
  await ask('held only');
  hold(null);
  answer('pending', verdicts.GATE_BARE_PENDING_WHY);
  await ask('bare skin');
  answer('pending', verdicts.NOT_ORDINARY_WHY);
  await ask('not clearly adult');
  answer('withheld', 'not adult');
  await ask('refused');
  return said;
}
