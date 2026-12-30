/**
 * Kept files with no Gallery row: which check lets each go, by every way out, and what a backup says
 * of them. ComfyUI, the picture check and the vision model are stand-ins; made-up files only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  COMFY,
  EVERYWHERE,
  MODES,
  comfyFiles,
  leavesBy,
  picture,
  setUpExits,
  signIn,
  tenMinutesLater,
  userOf,
  view,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  release: await import('./adult-release-server'),
  untraced: await import('./untraced-file-check-server'),
  heldServer: await import('../gallery/adult-held-server'),
  held: await import('../sqlite/adult-held'),
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  owners: await import('../sqlite/comfy-file-owners'),
  submitted: await import('../sqlite/submitted-graphs'),
  media: await import('../gallery/media-store'),
  kept: await import('../gallery/kept-files'),
  backup: await import('../../app/api/storage/media-backup/route'),
});
type Loaded = Awaited<ReturnType<typeof load>>;

const COPY = EVERYWHERE.filter(way => way.startsWith('copy: ')).map(way => way.slice(6));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const copyUrl = (id: string) => `/api/gallery/media/${id}?variant=original`;
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const id = (n: number) => `0f8fad5b-d9cb-469f-a165-7086772895${String(n).padStart(2, '0')}`;

/** The contents the vision model was asked about, and what it says (null: no answer). */
let asked: string[] = [];
let says: 'yes' | 'no' | null = null;

afterEach(async () => {
  const m = await load();
  await m.untraced.untracedChecksIdle();
  m.release.resetAdultReleasesForTests();
});

/** Every picture reads as clean; the vision model gives no answer until told to. */
async function begin(mode: Mode) {
  const m = await load();
  const who = userOf(mode);
  asked = [];
  says = null;
  const reply = () => ({
    ...{ answer: says, confidence: 95, people: 1, youngestAge: says === 'yes' ? 30 : 12 },
    bare: 'no',
  });
  const answer = () => (says ? { available: true, reply: reply() } : { available: false }) as never;
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask: async image => {
      asked.push(sha(Buffer.from(image.split(',')[1]!, 'base64')));
      return answer();
    },
    askClip: async bytes => {
      asked.push(sha(Buffer.from(bytes)));
      return answer();
    },
    log: () => undefined,
  });
  return { m, who };
}

function keep(
  m: Loaded,
  who: Who,
  entryId: string,
  buffer = picture(`kept of ${entryId}`),
  contentType = 'image/png'
): Buffer {
  const filename = `kept.${contentType.startsWith('audio/') ? 'mp3' : 'png'}`;
  m.media.persistGalleryOriginalFile({
    ...{ userId: who.userId, entryId, buffer, contentType, filename },
  });
  return buffer;
}
async function leaves(m: Loaded, who: Who, entryId: string): Promise<string[]> {
  await leavesBy(who, copyUrl(entryId), entryId);
  await m.untraced.untracedChecksIdle();
  return leavesBy(who, copyUrl(entryId), entryId);
}
const row = (entryId: string) => ({
  ...{ id: entryId, promptId: `job-of-${entryId}`, prompt: 'a garden', status: 'completed' },
  ...{ queuedAt: 1, comfyUrl: COMFY, images: [] },
});
const waits = (m: Loaded, who: Who, entryId: string) =>
  m.heldServer.adultHeldIndexFor(who.userId).held({ entryId });

/** An atom of an MP4. */
const atom = (name: string, ...inside: Buffer[]): Buffer => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(8 + inside.reduce((sum, each) => sum + each.length, 0));
  return Buffer.concat([size, Buffer.from(name, 'latin1'), ...inside]);
};
const mp4 = (track: 'vide' | 'soun', brand: string) =>
  Buffer.concat([
    atom('ftyp', Buffer.from(brand)),
    atom('moov', atom('trak', atom('mdia', atom('hdlr', Buffer.alloc(8), Buffer.from(track))))),
    atom('mdat', Buffer.alloc(64, 7)),
  ]);
const SOUNDS: Record<string, [Buffer, string]> = {
  mp3: [Buffer.concat([Buffer.from('ID3\x04'), Buffer.alloc(64, 1)]), 'audio/mpeg'],
  wav: [Buffer.concat([Buffer.from('RIFF\x40\0\0\0WAVEfmt '), Buffer.alloc(64, 1)]), 'audio/wav'],
  flac: [Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(64, 1)]), 'audio/flac'],
  ogg: [Buffer.concat([Buffer.from('OggS\0\x02'), Buffer.from('OpusHead')]), 'audio/ogg'],
  m4a: [mp4('soun', 'M4A \0\0\0\0'), 'audio/mp4'],
  aac: [Buffer.concat([Buffer.from([0xff, 0xf1]), Buffer.alloc(64, 1)]), 'audio/aac'],
};
/** What the app itself keeps without a row. */
const OWN = {
  'a Cast plate': `cast-plate-char-${ID}-look-${ID}`,
  'a session plate': 'session-plate-story',
  'a photo taken on the phone page': `capture-${ID}-original`,
  'a file of an imported Cut': `pkg-${'0a'.repeat(16)}`,
};

for (const mode of MODES)
  describe(`a kept file with no Gallery row (${mode})`, () => {
    for (const listed of [true, false])
      it(`${listed ? 'on' : 'not on'} the list of deleted takes: only the full check lets it go`, async () => {
        const { m, who } = await begin(mode);
        const bytes = keep(m, who, ID);
        if (listed) m.gallery.writeGalleryDeletedIds(who.userId ?? '', { ids: [ID] });
        assert.deepEqual(await leaves(m, who, ID), []);
        assert.ok(asked.includes(sha(bytes)), 'asked');
        says = 'yes';
        await tenMinutesLater();
        assert.deepEqual(await leaves(m, who, ID), COPY);
      });

    it('refused by the full check: it stays', async () => {
      const { m, who } = await begin(mode);
      keep(m, who, ID);
      says = 'no';
      assert.deepEqual(await leaves(m, who, ID), []);
      await tenMinutesLater();
      assert.deepEqual(await leaves(m, who, ID), []);
    });

    for (const [name, own] of Object.entries(OWN)) {
      it(`${name}: the picture check, as before`, async () => {
        const { m, who } = await begin(mode);
        keep(m, who, own);
        assert.deepEqual(await leaves(m, who, own), COPY);
        assert.deepEqual(asked, []);
      });
      for (const [how, entryId] of [
        ['one letter more', `${own}x`],
        ['on the list of deleted takes', own],
      ] as const)
        it(`${name}, ${how}: the full check`, async () => {
          const { m, who } = await begin(mode);
          const bytes = keep(m, who, entryId);
          if (entryId === own)
            m.gallery.writeGalleryDeletedIds(who.userId ?? '', { ids: [entryId] });
          assert.deepEqual(await leaves(m, who, entryId), []);
          assert.ok(asked.includes(sha(bytes)), 'asked');
        });
    }

    const PLATE = OWN['a Cast plate'];
    /** A picture ComfyUI made for a job of plain words. */
    const output = (m: Loaded, who: Who) => {
      const file = { filename: 'made.png', subfolder: '', type: 'output' };
      const bytes = picture('made for a job');
      comfyFiles.set(file.filename, bytes);
      m.owners.recordComfyFileOwner(file, who.userId ?? '', 'output', { promptId: 'a-job' });
      m.submitted.recordSubmittedGraph({
        promptId: 'a-job',
        graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'a garden' } } },
      });
      return { file, bytes };
    };

    it('a plate made from a picture: the picture check, and what that picture needs', async () => {
      const { m, who } = await begin(mode);
      const { file } = output(m, who);
      const bytes = keep(m, who, PLATE);
      m.held.recordAdultMadeCopy(who.userId, PLATE, { url: view(file.filename) });
      assert.deepEqual(await leaves(m, who, PLATE), COPY);
      assert.equal(asked.includes(sha(bytes)), false, 'not asked about');
      m.submitted.recordSubmittedGraph({
        promptId: 'a-job',
        graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text: 'A nude woman, explicit.' } } },
      });
      assert.deepEqual(await leaves(m, who, PLATE), []);
    });

    it('a copy of a job’s output under a plate’s name: the full check', async () => {
      const { m, who } = await begin(mode);
      const { file, bytes } = output(m, who);
      keep(m, who, PLATE, bytes);
      m.held.recordAdultKeptCopy(who.userId ?? '', PLATE, { file, sha256: sha(bytes) });
      assert.deepEqual(await leaves(m, who, PLATE), []);
      assert.ok(asked.includes(sha(bytes)), 'asked');
      says = 'yes';
      await tenMinutesLater();
      assert.deepEqual(await leaves(m, who, PLATE), COPY);
    });

    for (const [name, [bytes, type]] of Object.entries(SOUNDS))
      it(`sound (${name}): it goes, and nothing is asked`, async () => {
        const { m, who } = await begin(mode);
        keep(m, who, ID, bytes, type);
        assert.deepEqual(await leaves(m, who, ID), COPY);
        assert.deepEqual(asked, []);
      });

    for (const [name, bytes] of Object.entries({
      'a picture': null,
      'a clip': mp4('vide', 'isom\0\0\0\0'),
      'a clip labelled M4A inside too': mp4('vide', 'M4A \0\0\0\0'),
      'something not known': Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
    }))
      it(`${name} labelled as sound: it waits`, async () => {
        const { m, who } = await begin(mode);
        keep(m, who, ID, bytes ?? picture('labelled as sound'), 'audio/mpeg');
        assert.deepEqual(await leaves(m, who, ID), []);
        assert.equal(waits(m, who, ID), true);
      });

    it('its row comes later: it goes by that, and no wait is left', async () => {
      const { m, who } = await begin(mode);
      keep(m, who, ID);
      assert.deepEqual(await leaves(m, who, ID), []);
      m.gallery.upsertGalleryEntries(who.userId ?? '', [row(ID) as never]);
      says = 'yes';
      await tenMinutesLater();
      assert.deepEqual(await leaves(m, who, ID), COPY);
      assert.equal(waits(m, who, ID), false);
    });

    describe('a Pictures backup', () => {
      /** Kept long enough for the clean-up to offer it. */
      const old = (m: Loaded, who: Who, entryId: string) => {
        const file = m.kept.keptGalleryFile({ userId: who.userId, entryId })!.path;
        const then = new Date(Date.now() - 30 * 86_400_000);
        for (const name of fs.readdirSync(path.dirname(file)))
          fs.utimesSync(path.join(path.dirname(file), name), then, then);
      };
      const headers = (who: Who) => ({
        'content-type': 'application/json',
        ...(who.cookie ? { cookie: who.cookie } : {}),
      });
      /** What the page is told first, what is in the file, and what is said once it is written. */
      async function backUp(m: Loaded, who: Who, body: object) {
        const at = 'http://castcut.test';
        const first = await m.backup.POST(
          new Request(`${at}/api/storage/media-backup`, {
            method: 'POST',
            headers: headers(who),
            body: JSON.stringify({ comfyFiles: [], ...body }),
          })
        );
        const said = (await first.json()) as { url: string; message?: string };
        const got = await m.backup.GET(new Request(at + said.url, { headers: headers(who) }));
        const tar = Buffer.from(await got.arrayBuffer()).toString('latin1');
        const last = await m.backup.GET(
          new Request(`${at}${said.url}&result=1`, { headers: headers(who) })
        );
        const { message } = (await last.json()) as { message?: string };
        await m.untraced.untracedChecksIdle();
        const inIt = (entryId: string) => tar.includes(`gallery-media/${entryId}/`);
        return { said: said.message ?? '', then: message ?? '', inIt };
      }
      const setUp = async () => {
        const { m, who } = await begin(mode);
        // Two that nothing uses, one a saved cut shows, one the page itself links to.
        const files = [1, 2, 3, 4].map(n => keep(m, who, id(n)));
        for (const n of [1, 2, 3, 4]) old(m, who, id(n));
        m.gallery.upsertGalleryEntries(who.userId ?? '', [
          { ...row('a-cut'), cutRecipe: { version: 1, shots: [{ url: copyUrl(id(3)) }] } } as never,
        ]);
        if (mode === 'sign-in on') {
          const other = { userId: 'someone-else', cookie: signIn('someone-else') };
          keep(m, other, id(5));
          old(m, other, id(5));
        }
        return { m, who, files };
      };
      const WAIT = '2 pictures wait for their check. Make the backup again later to include them.';
      const UNUSED =
        '2 files of takes that are no longer in the Gallery were left out. They are still on this computer.';

      it('asks about those in use only, says both numbers, and has them the next time', async () => {
        const { m, who, files } = await setUp();
        const made = await backUp(m, who, { browserIds: [id(4)] });
        assert.deepEqual([1, 2, 3, 4].map(n => made.inIt(id(n))), [false, false, false, false]);
        assert.deepEqual([...new Set(asked)].sort(), [files[2], files[3]].map(b => sha(b!)).sort());
        for (const text of [made.said, made.then]) {
          assert.ok(text.includes(WAIT), text);
          assert.ok(text.includes(UNUSED), text);
        }
        assert.deepEqual([1, 2].map(n => waits(m, who, id(n))), [false, false], 'nothing written');
        says = 'yes';
        await tenMinutesLater();
        await backUp(m, who, { browserIds: [id(4)] });
        const next = await backUp(m, who, { browserIds: [id(4)] });
        assert.deepEqual([1, 2, 3, 4].map(n => next.inIt(id(n))), [false, false, true, true]);
        assert.ok(next.said.includes(UNUSED), next.said);
        assert.equal(next.said.includes('wait for'), false, next.said);
      });

      it('the page doesn’t say what it links to: all count as used', async () => {
        const { m, who, files } = await setUp();
        const made = await backUp(m, who, {});
        assert.deepEqual([...new Set(asked)].sort(), files.map(sha).sort());
        assert.ok(made.said.includes(WAIT.replace('2', '4')), made.said);
        assert.equal(made.said.includes('no longer in the Gallery'), false, made.said);
      });

      it('one that passed, and that nothing uses any more, is in it', async () => {
        const { m, who } = await begin(mode);
        keep(m, who, ID);
        old(m, who, ID);
        says = 'yes';
        assert.deepEqual(await leaves(m, who, ID), COPY);
        assert.equal((await backUp(m, who, { browserIds: [] })).inIt(ID), true);
      });
    });
  });
