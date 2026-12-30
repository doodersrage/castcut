/**
 * An older take the server confirmed speaks for the bytes it was confirmed with, and for no others.
 * ComfyUI and the checks are stand-ins; made-up pictures only.
 */
import { cleanStillsPass, stillPassed } from './clean-stills-harness';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  tenMinutesLater,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  untraced: await import('./untraced-file-check-server'),
  background: await import('./background-picture-check-server'),
  heldServer: await import('../gallery/adult-held-server'),
  gallery: await import('../sqlite/gallery'),
  owners: await import('../sqlite/comfy-file-owners'),
  media: await import('../gallery/media-store'),
  persist: await import('../../app/api/gallery/media/persist/route'),
});
type Loaded = Awaited<ReturnType<typeof load>>;

const COPY = EVERYWHERE.filter(way => way.startsWith('copy: ')).map(way => way.slice(6));
const FILE = EVERYWHERE.filter(way => way.startsWith('file: ')).map(way => way.slice(6));
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const copyUrl = (index = 0) => `/api/gallery/media/old?variant=original&index=${index}`;

/** The contents the picture check read. */
let read: string[] = [];
let reads: 'clean' | 'nothing yet' = 'clean';

afterEach(async () => {
  const m = await load();
  await m.untraced.untracedChecksIdle();
  m.release.resetAdultReleasesForTests();
});

async function begin(mode: Mode) {
  const m = await load();
  const who = userOf(mode);
  [read, reads] = [[], 'nothing yet'];
  m.untraced.setUntracedCheckDepsForTests(cleanStillsPass({
    classify: async bytes => {
      read.push(sha(bytes));
      if (reads !== 'clean') throw new Error('not now');
      return { flag: 'clean', score: 0.01 } as never;
    },
    ask: async () => ({ available: false, reply: null }) as never,
    askClip: async () => null,
    log: () => undefined,
  }));
  return { m, who };
}
const keep = (m: Loaded, who: Who, index: number, buffer: Buffer) =>
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId: 'old', index, buffer },
    ...{ contentType: 'image/png', filename: `old-${index}.png` },
  });
/** A take of these pictures from saved data, confirmed then; `kept`: with its copies. */
function older(m: Loaded, who: Who, names: string[], kept = false): Buffer[] {
  const owner = who.userId ?? '';
  const all = names.map(name => picture(`of ${name}`));
  m.owners.recordComfyJobOwner('old-job', who.userId, { origin: 'before' });
  // (Its row first: a file a row lists later isn't that row's.)
  m.gallery.upsertGalleryEntries(owner, [
    {
      ...{ id: 'old', promptId: 'old-job', prompt: 'a garden', status: 'completed' },
      ...{ queuedAt: 1, completedAt: 2, comfyUrl: COMFY, images: names.map(file) },
    } as never,
  ]);
  for (const [index, name] of names.entries()) {
    comfyFiles.set(name, all[index]!);
    m.owners.recordComfyFileOwner(file(name), owner, 'before', { promptId: 'old-job' });
    if (kept) keep(m, who, index, all[index]!);
  }
  m.verdicts.markEntryConfirmed(who.userId, 'old', sha(all[0]!));
  // Its check with the model passed it then.
  stillPassed(m.owners, m.verdicts.gateFileKey(file(names[0]!))!.slice(5), sha(all[0]!));
  return all;
}
async function leaves(m: Loaded, who: Who, url: string, kept?: string): Promise<string[]> {
  await leavesBy(who, url, kept);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, url, kept);
}
/** It waits for a check of its own, and goes once that passed. */
async function goesOnItsOwnCheck(
  m: Loaded,
  who: Who,
  { url, kept, bytes, ways }: { url: string; kept?: string; bytes: Buffer; ways: string[] }
) {
  assert.deepEqual(await leaves(m, who, url, kept), []);
  assert.ok(read.includes(sha(bytes)), 'checked');
  assert.equal(
    m.heldServer.adultHeldIndexFor(who.userId).state(kept ? { entryId: kept } : { url }),
    'pending',
    'waits, not withheld'
  );
  reads = 'clean';
  await tenMinutesLater();
  assert.deepEqual(await leaves(m, who, url, kept), ways);
}

for (const mode of MODES)
  describe(`an older take the server confirmed (${mode})`, () => {
    it('its own bytes: it goes at once, nothing is checked and nothing waits', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png'], true);
      assert.deepEqual(await leavesBy(who, view('old.png')), FILE);
      assert.deepEqual(await leavesBy(who, copyUrl(), 'old'), COPY);
      await m.untraced.untracedChecksIdle();
      assert.deepEqual(read, []);
      assert.equal(m.heldServer.adultHeldIndexFor(who.userId).held({ entryId: 'old' }), false);
    });

    it('another file under its name in ComfyUI: that gets its own check', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png']);
      const bytes = picture('another one');
      comfyFiles.set('old.png', bytes);
      await goesOnItsOwnCheck(m, who, { url: view('old.png'), bytes, ways: FILE });
    });

    it('its kept copy has new content: that gets its own check', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png'], true);
      const bytes = picture('another one');
      keep(m, who, 0, bytes);
      await goesOnItsOwnCheck(m, who, { url: copyUrl(), kept: 'old', bytes, ways: COPY });
    });

    it('its copy saved again by its file’s name, which ComfyUI used for another: the same', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png']);
      const bytes = picture('another one');
      comfyFiles.set('old.png', bytes);
      const saved = await m.persist.POST(
        new Request('http://castcut.test/api/gallery/media/persist', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({ galleryEntryId: 'old', ...file('old.png') }),
        })
      );
      assert.equal(saved.status, 200);
      assert.deepEqual(
        m.media.readGalleryOriginalFile({ userId: who.userId, entryId: 'old' })?.buffer,
        bytes
      );
      await goesOnItsOwnCheck(m, who, { url: copyUrl(), kept: 'old', bytes, ways: COPY });
    });

    it('only its second picture has new content: that one is checked', async () => {
      const { m, who } = await begin(mode);
      const [, second] = older(m, who, ['one.png', 'two.png'], true);
      // The server's check of the take kept its answer about the second one too.
      const key = m.verdicts.gateFileKey(file('two.png'))!;
      m.verdicts.writeGateVerdict(key, sha(second!), 'clear', ['age', 'bare'], 'passed');
      assert.deepEqual(await leavesBy(who, copyUrl(1), 'old'), COPY);
      const bytes = picture('another second one');
      keep(m, who, 1, bytes);
      await goesOnItsOwnCheck(m, who, { url: copyUrl(1), kept: 'old', bytes, ways: COPY });
      assert.equal(read.includes(sha(second!)), false);
    });

    it('its file is gone from ComfyUI: what was made from it goes as before', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png']);
      reads = 'clean';
      const { recordAdultHeldDerived } = await import('../sqlite/adult-held');
      comfyFiles.set('made.png', picture('made of it'));
      m.owners.recordComfyFileOwner(file('made.png'), who.userId ?? '', 'output', {
        promptId: 'later',
      });
      recordAdultHeldDerived(who.userId, [{ url: view('old.png') }], [file('made.png')]);
      comfyFiles.delete('old.png');
      assert.deepEqual(await leaves(m, who, view('made.png')), FILE);
    });

    it('the background check doesn’t read it again', async () => {
      const { m, who } = await begin(mode);
      older(m, who, ['old.png']);
      assert.deepEqual(await m.background.listPictureCheckWaiting(), []);
    });
  });
