/**
 * A picture that starts to wait for its check, or is withheld, reaches the server as a bare stub
 * (galleryEntriesForSync). The details the server already had stay in its row, and nothing reads
 * them, lists the picture or lets it leave while it is hidden. Made-up pictures only.
 */
import assert from 'node:assert/strict';
import { afterEach, before, describe, it } from 'node:test';
import {
  COMFY,
  comfyFiles,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  type Who,
} from '../adult/copies-of-held-harness';

// (Before the stand-ins go: a hold starts the server's own check.)
afterEach(async () => {
  await pictureCheckAnswers();
  await m.release.adultReleasesIdle();
  m.release.resetAdultReleasesForTests();
});
setUpExits();

async function load() {
  return {
    check: await import('./adult-check'),
    release: await import('../adult/adult-release-server'),
    heldServer: await import('./adult-held-server'),
    media: await import('./media-store'),
    gallery: await import('../sqlite/gallery'),
    held: await import('../sqlite/adult-held'),
    sources: await import('../adult/full-check-sources-server'),
    db: await import('../sqlite/studio-db'),
    tokens: await import('../auth/mcp-tokens-server'),
    search: await import('../../app/api/mcp/gallery/route'),
    mcpPicture: await import('../../app/api/mcp/gallery/[id]/media/route'),
    exported: await import('../../app/api/storage/export/route'),
    stored: await import('../mcp/stored-entries-server'),
  };
}
let m: Awaited<ReturnType<typeof load>>;
before(async () => {
  m = await load();
});

const ID = 'the-take';
const FILE = { filename: TAKE, subfolder: '', type: 'output' as const };
const DETAILS = {
  prompt: 'a portrait in a garden',
  negativePrompt: 'blurry',
  model: 'a-model',
  tool: 'video',
  comfyUrl: COMFY,
  images: [FILE],
  parentGalleryEntryId: 'its-still',
  characterId: 'a-cast',
  userTags: ['kept'],
  favorite: true,
};
type Entry = Parameters<typeof m.check.galleryEntriesForSync>[0][number];
const full = (adultCheck?: Entry['adultCheck'], more: Partial<Entry> = {}): Entry =>
  ({
    id: ID,
    promptId: 'job-of-the-take',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    ...DETAILS,
    ...(adultCheck ? { adultCheck } : {}),
    ...more,
  }) as Entry;

/** What a browser sends. */
const push = (who: Who, ...entries: Entry[]) =>
  m.gallery.upsertGalleryEntries(who.userId ?? '', m.check.galleryEntriesForSync(entries));
function row(who: Who): Entry | null {
  const found = m.db
    .getStudioDb()
    .prepare('SELECT json FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(who.userId ?? '', ID) as { json: string } | undefined;
  return found ? m.db.decodeJson<Entry>(found.json) : null;
}
const detailsOf = (entry: Entry | null) =>
  Object.fromEntries(
    Object.keys(DETAILS).map(key => [key, (entry as Record<string, unknown> | null)?.[key]])
  );
const listed = (who: Who) => m.gallery.readGalleryEntries(who.userId ?? '').map(({ id }) => id);

const STATES = ['pending', 'withheld'] as const;

for (const mode of MODES) {
  describe(`details the server already has, ${mode}`, () => {
    for (const state of STATES) {
      it(`${state}: they stay when the stub arrives, and again with the next one`, () => {
        const who = userOf(mode);
        push(who, full());
        push(who, full({ state, at: 5 }, { completedAt: 7 }));
        assert.deepEqual(detailsOf(row(who)), DETAILS);
        assert.equal(row(who)?.adultCheck?.state, state);
        assert.equal(row(who)?.completedAt, 7);
        assert.deepEqual(listed(who), []);
        push(who, full({ state, at: 6 }, { images: [{ ...FILE, filename: 'another.png' }] }));
        assert.deepEqual(detailsOf(row(who)), DETAILS);
        assert.equal(row(who)?.adultCheck?.at, 6);
        // The files both name: its own, and the one only the stub told of.
        assert.deepEqual(
          [...m.check.adultMediaKeys(row(who)!)].sort(),
          [TAKE, 'another.png']
            .map(filename => m.check.adultFileKey({ ...FILE, filename })!)
            .sort()
        );
      });

      it(`${state}: nothing reads them, by the list, by its id, by its job or for a check`, () => {
        const who = userOf(mode);
        const owner = who.userId ?? '';
        push(who, full());
        push(who, full({ state, at: 5 }));
        assert.deepEqual(listed(who), []);
        assert.equal(m.gallery.readGalleryEntryById(owner, ID), null);
        assert.equal(m.gallery.readGalleryEntryForCheck(owner, ID), 'unreadable');
        assert.deepEqual(m.gallery.readGalleryPromptByPromptId(owner, 'job-of-the-take'), {
          why: 'held',
        });
        assert.equal(m.gallery.isGalleryEntryIdHidden(owner, ID), true);
        // As a source of another picture, and for a file, it says what a stub says.
        const source = m.stored.readStoredEntry(owner, ID) as Entry;
        assert.equal(source.prompt, '');
        assert.deepEqual(source.images, []);
        assert.deepEqual(m.held.galleryRowsListing(m.check.adultFileKey(FILE)!), []);
      });
    }

    it('a withheld picture leaves by no way out, by its file or its kept copy', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      push(who, full());
      m.media.persistGalleryOriginalFile({
        userId: who.userId,
        entryId: ID,
        index: 0,
        buffer: comfyFiles.get(TAKE) ?? picture('the take'),
        contentType: 'image/png',
        filename: TAKE,
      });
      letGo(who);
      const copy = `/api/gallery/media/${ID}?variant=original`;
      // (Let go: it does leave, so what follows is the mark's doing.)
      await leavesBy(who, view(TAKE));
      await pictureCheckAnswers();
      assert.ok((await leavesBy(who, view(TAKE))).length > 0);
      push(who, full({ state: 'withheld', at: 9 }));
      assert.deepEqual(detailsOf(row(who)), DETAILS);
      assert.deepEqual(await leavesBy(who, view(TAKE)), []);
      assert.deepEqual(await leavesBy(who, copy, ID), []);
    });

    for (const state of STATES) {
      it(`${state}: not in an export`, async () => {
        const who = userOf(mode);
        push(who, full());
        push(who, full({ state, at: 5 }));
        // Asked with the row as it is stored, details and all.
        const exported = await m.heldServer.adultExportGallery([row(who)!], who.userId ?? '');
        assert.deepEqual(exported?.gallery, []);
        if (!who.cookie) return;
        const answer = await m.exported.POST(
          new Request('http://castcut.test/api/storage/export', {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: who.cookie },
            body: '{}',
          })
        );
        assert.equal(answer.status, 200);
        assert.doesNotMatch(await answer.text(), /a portrait in a garden|a-take/);
      });
    }

    for (const [what, more, parent] of [
      ['made from an adult picture', {}, 'two lovers having sex'],
      ['whose own words are adult', { prompt: 'two lovers having sex' }, 'a garden'],
    ] as const) {
      it(`one that only waits for its picture read, ${what}, still asks for the full check`, () => {
        const who = userOf(mode);
        push(who, full(undefined, { id: 'its-still', promptId: 'job-still', prompt: parent, images: [], parentGalleryEntryId: undefined }));
        push(who, full(undefined, more));
        const nothingElse = { file: () => false, job: () => false };
        const asked = () => m.sources.needsOfTakes([ID], nothingElse).get(ID)?.full;
        const before = asked();
        push(who, full({ state: 'pending', classify: true, at: 5 }, more));
        m.held.resetAdultHeldRegisterCache();
        assert.equal(row(who)?.adultCheck?.classify, true);
        assert.equal(before, true);
        assert.equal(asked(), true);
        // What is stored isn't changed by it, and it speaks for no file.
        assert.equal(row(who)?.adultTarget, undefined);
        assert.deepEqual(m.held.galleryRowsListing(m.check.adultFileKey(FILE)!), []);
      });
    }

    it('the job the stub names is the one the row keeps', () => {
      const who = userOf(mode);
      push(who, full());
      push(who, full({ state: 'pending', at: 5 }, { promptId: 'job-2' }));
      assert.equal(row(who)?.promptId, 'job-2');
      assert.deepEqual(detailsOf(row(who)), DETAILS);
    });

    it('a pass shows it whole again, and a delete takes the details with it', () => {
      const who = userOf(mode);
      const owner = who.userId ?? '';
      push(who, full());
      push(who, full({ state: 'pending', at: 5 }));
      push(who, full({ state: 'passed', at: 6 }));
      assert.deepEqual(listed(who), [ID]);
      assert.deepEqual(detailsOf(m.gallery.readGalleryEntries(owner)[0]!), DETAILS);
      push(who, full({ state: 'pending', at: 7 }));
      m.gallery.writeGalleryDeletedIds(owner, [ID]);
      assert.equal(row(who), null);
      push(who, full({ state: 'pending', at: 8 }));
      assert.equal(row(who), null);
    });

    it('a picture the server had nothing of stays a bare stub', () => {
      const who = userOf(mode);
      push(who, full({ state: 'pending', at: 5 }));
      assert.equal(row(who)?.prompt, '');
      assert.deepEqual(row(who)?.images, []);
      push(who, full({ state: 'withheld', at: 6 }));
      assert.equal(row(who)?.prompt, '');
      assert.deepEqual(row(who)?.images, []);
    });
  });
}

describe('a connected assistant', () => {
  for (const state of STATES) {
    it(`${state}: finds no such picture and gets none`, async () => {
      const who = userOf('sign-in off');
      push(who, full());
      const token = m.tokens.createMcpToken({
        userId: '',
        label: 'Reader',
        scopes: ['read:gallery', 'read:media'] as never,
      });
      assert.ok('plaintext' in token);
      const headers = { authorization: `Bearer ${token.plaintext}` };
      const found = async () => {
        const answer = await m.search.GET(
          new Request('http://castcut.test/api/mcp/gallery?q=portrait', { headers })
        );
        assert.equal(answer.status, 200);
        return ((await answer.json()) as { items: { id: string }[] }).items.map(({ id }) => id);
      };
      push(who, full({ state, at: 5 }));
      assert.deepEqual(await found(), []);
      const answer = await m.mcpPicture.GET(
        new Request(`http://castcut.test/api/mcp/gallery/${ID}/media`, { headers }),
        { params: Promise.resolve({ id: ID }) } as never
      );
      assert.notEqual(answer.status, 200);
      assert.doesNotMatch(await answer.text(), /a portrait in a garden|a-take/);
    });
  }
});
