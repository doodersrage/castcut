/**
 * A Gallery entry whose id is a name the server keeps for its own records (an edited backup, a
 * bundle): it isn't saved as a new row, which is said once with the count, and the rest of the save
 * is. What holds its picture holds it all the same; so does an entry saved with such an id before.
 * Made-up answers and pictures.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  COMFY,
  comfyFiles,
  EVERYWHERE,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  waysOut,
  tenMinutesLater,
} from '../adult/copies-of-held-harness';
import type { GalleryAdultCheck } from './adult-check';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

setUpExits();

type Mode = (typeof MODES)[number];
type Who = ReturnType<typeof userOf>;
const load = async () => ({
  check: await import('./adult-check'),
  held: await import('../sqlite/adult-held'),
  rows: await import('../sqlite/gallery'),
  db: await import('../sqlite/studio-db'),
  notices: await import('../sqlite/server-notices'),
  release: await import('../adult/adult-release-server'),
  verdicts: await import('../adult/server-verdict-server'),
  exits: await import('./adult-held-server'),
  untraced: await import('../adult/untraced-egress-server'),
  route: await import('../../app/api/storage/route'),
  persist: await import('../../app/api/gallery/media/persist/route'),
});
let m: Awaited<ReturnType<typeof load>>;
let asked = 0;
let answer: 'yes' | 'no' | null = 'yes';
beforeEach(async () => {
  m ??= await load();
  asked = 0;
  answer = 'yes';
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(async () => {
    asked += 1;
    const said = { answer: 'yes', confidence: 90, people: 1, youngestAge: 30, bare: 'no' } as const;
    const no = { ...said, answer: 'no', youngestAge: 15 } as const;
    return { available: true, reply: answer === null ? null : answer === 'yes' ? said : no };
  });
});
afterEach(async () => {
  await m.release.adultReleasesIdle();
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests(null);
});

const NAMES = ['link', 'shared-link', 'derived', 'clip', 'picture-check', 'untraced', 'unconfirmed']
  .concat(['film', 'file', 'keep', 'picture', 'gone', 'waited', 'deleted'])
  .map(name => `${name}:x`);
const APP_ID = '9b2f6c1e-0000-4000-8000-000000000001';
const fileOf = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const takeOf = (
  id: string,
  check?: Partial<GalleryAdultCheck>,
  more: Partial<ComfyGalleryEntry> = {}
) =>
  ({
    id,
    promptId: 'job-of-the-take',
    prompt: 'a portrait',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    comfyUrl: COMFY,
    images: [fileOf(TAKE)],
    ...(check ? { adultCheck: { state: 'passed', at: 1, ...check } } : {}),
    ...more,
  }) as ComfyGalleryEntry;
const plain = (id: string) => takeOf(id, undefined, { promptId: `job-${id}`, images: [] });
async function settled(): Promise<void> {
  await m.release.adultReleasesIdle();
  m.held.resetAdultHeldRegisterCache();
}
/** A page's save, through the real route. */
async function save(who: Who, ...entries: ComfyGalleryEntry[]): Promise<void> {
  const response = await m.route.POST(
    new Request('http://castcut.test/api/storage', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify({
        namespace: 'comfy-gallery',
        data: m.check.galleryEntriesForSync(entries),
      }),
    })
  );
  assert.equal(response.status, 200);
  await settled();
}
const ownerOf = (who: Who) => who.userId ?? '';
const saved = (who: Who): string[] =>
  (
    m.db
      .getStudioDb()
      .prepare('SELECT id FROM gallery_entries WHERE owner = ? ORDER BY id')
      .all(ownerOf(who)) as { id: string }[]
  ).map(row => row.id);
/** A row as an earlier version stored it. */
function savedBefore(owner: string, entry: ComfyGalleryEntry): void {
  m.db
    .getStudioDb()
    .prepare(
      `INSERT OR REPLACE INTO gallery_entries (owner, id, prompt_id, queued_at, json, updated_at)
       VALUES (?, ?, ?, 1, ?, 1)`
    )
    .run(
      owner,
      entry.id,
      entry.promptId ?? null,
      m.db.encodeJson(m.check.galleryEntriesForSync([entry])[0])
    );
}
const refusals = (who: Who) =>
  m.notices
    .readServerNotices({ owner: who.userId ?? null })
    .notices.filter(notice => notice.key.startsWith('gallery-entry-names:'))
    .map(notice => notice.title);
const out = (who: Who) =>
  waysOut(who, { url: view(TAKE), image: fileOf(TAKE), promptId: 'job-of-the-take' } as never);
/** May a film of the picture go? Its shot names the address alone, or the entry too. */
const filmGoes = async (who: Who, entryId?: string, file = TAKE) => {
  const shots = [{ url: view(file), title: 'Shot 1', ...(entryId ? { entryId } : {}) }];
  const refused =
    (await m.exits.refuseHeldShotsFor(who.userId, shots)) ??
    (await m.untraced.refuseUntracedWaitingShots(shots, { userId: who.userId } as never));
  return refused === null;
};
async function begin(mode: Mode): Promise<Who> {
  const who = userOf(mode);
  await pictureCheckAnswers();
  return who;
}
async function staysIn(who: Who, id: string): Promise<void> {
  assert.equal(await filmGoes(who), false);
  assert.equal(await filmGoes(who, id), false);
  assert.deepEqual(await out(who), []);
}

for (const mode of MODES) {
  describe(`an entry with a name of the server's own, ${mode}`, () => {
    for (const id of NAMES) {
      for (const state of ['pending', 'withheld'] as const) {
        it(`${id}, ${state}: no new row, and its picture is held`, async () => {
          const who = await begin(mode);
          answer = null;
          await save(who, takeOf(id, { state, cause: 'age' }), plain('mine'));
          assert.deepEqual(saved(who), ['mine']);
          await staysIn(who, id);
        });
      }
    }

    it('passed by the page: held until the server has checked it, then it goes', async () => {
      const who = await begin(mode);
      answer = null;
      await save(who, takeOf('link:x', {}));
      assert.equal(await filmGoes(who), false);
      answer = 'yes';
      await tenMinutesLater();
      await save(who, takeOf('link:x', {}));
      assert.deepEqual(await out(who), EVERYWHERE);
      const before = asked;
      await save(who, takeOf('link:x', {}));
      assert.equal(asked, before);
      assert.deepEqual(await out(who), EVERYWHERE);
    });

    it('passed by the page, the server says no: it stays, whatever is sent after', async () => {
      const who = await begin(mode);
      answer = 'no';
      await save(who, takeOf('link:x', {}));
      answer = 'yes';
      await save(who, takeOf('link:x', {}));
      await staysIn(who, 'link:x');
    });

    it('waiting, then checked: it goes', async () => {
      const who = await begin(mode);
      await save(who, takeOf('link:x', { state: 'pending', sweep: true }));
      assert.equal(await filmGoes(who), false);
      await save(who, takeOf('link:x', {}));
      assert.deepEqual(await out(who), EVERYWHERE);
    });

    it('said once, with the count; the rest of the save is kept', async () => {
      const who = await begin(mode);
      const others = Array.from({ length: 10 }, (_, index) => plain(`other-${index}`));
      const named = NAMES.slice(0, 2).map(plain);
      await save(who, ...named, ...others);
      await save(who, ...others, ...named);
      assert.equal(saved(who).length, 10);
      assert.deepEqual(refusals(who), ['2 Gallery pictures not saved on the server']);
    });

    it('an ordinary save says nothing', async () => {
      const who = await begin(mode);
      await save(who, plain(APP_ID));
      assert.deepEqual(saved(who), [APP_ID]);
      assert.deepEqual(refusals(who), []);
    });

    it('a take made from a withheld one is held with it', async () => {
      const who = await begin(mode);
      comfyFiles.set('made.png', picture('made from it'));
      const made = takeOf(
        'made-from-it',
        { inherited: true },
        {
          promptId: 'job-of-the-other',
          images: [fileOf('made.png')],
          parentGalleryEntryId: 'link:x',
        }
      );
      await save(who, takeOf('link:x', { state: 'withheld', cause: 'age' }), made);
      assert.equal(await filmGoes(who, undefined, 'made.png'), false);
    });

    it('the server’s own records stay as they are', async () => {
      const who = await begin(mode);
      const register = () => m.held.readAdultHeldRegister(ownerOf(who)).entries;
      const key = m.check.adultFileKey(fileOf(TAKE))!;
      const ids = [`clip:${key}`, `picture-check:mine`, `derived:${key}`];
      for (const id of ids) m.held.raiseAdultHold(ownerOf(who), id, { k: [key] } as never);
      const before = ids.map(id => register()[id]?.s);
      await save(who, ...ids.map(id => takeOf(id, {})));
      assert.deepEqual(
        ids.map(id => register()[id]?.s),
        before
      );
      assert.equal(await filmGoes(who), false);
    });

    it('an upload under such an id is turned away; one under the app’s own is kept', async () => {
      const who = await begin(mode);
      const upload = async (id: string) => {
        const form = new FormData();
        form.append('kind', 'original');
        form.append('galleryEntryId', id);
        form.append('adultHold', 'pending');
        form.append(
          'file',
          new File([new Uint8Array(picture('an upload'))], 'holiday.png', { type: 'image/png' })
        );
        const response = await m.persist.POST(
          new Request('http://castcut.test/api/gallery/media/persist', {
            method: 'POST',
            headers: who.cookie ? { cookie: who.cookie } : {},
            body: form,
          })
        );
        return response.status;
      };
      assert.equal(await upload('link:x'), 400);
      assert.equal(await upload(APP_ID), 200);
      assert.deepEqual(saved(who), [APP_ID]);
    });
  });

  describe(`saved with such an id before, ${mode}`, () => {
    for (const id of ['link:x', 'picture-check:x']) {
      it(`${id}: withheld stays so, whatever the page sends`, async () => {
        const who = await begin(mode);
        savedBefore(ownerOf(who), takeOf(id, { state: 'withheld', cause: 'age' }));
        await staysIn(who, id);
        await save(who, takeOf(id, {}));
        assert.equal(asked, 0);
        await staysIn(who, id);
      });

      it(`${id}: waiting stays in, and goes once the server has checked it`, async () => {
        const who = await begin(mode);
        savedBefore(ownerOf(who), takeOf(id, { state: 'pending', sweep: true }));
        await staysIn(who, id);
        answer = null;
        await save(who, takeOf(id, {}));
        assert.equal(await filmGoes(who), false);
        // A way out asks again after ten minutes: they have passed.
        m.release.resetAdultReleasesForTests();
        answer = 'yes';
        await out(who);
        await settled();
        assert.deepEqual(await out(who), EVERYWHERE);
        assert.equal(saved(who).includes(id), true);
      });
    }

    it('after a restart: the same answer', async () => {
      const who = await begin(mode);
      const state = () => m.held.adultHeldIndexForUser(who.userId).state({ url: view(TAKE) });
      assert.equal(state(), null);
      savedBefore(ownerOf(who), takeOf('link:x', { state: 'withheld', cause: 'age' }));
      assert.equal(state(), 'withheld');
      m.held.resetAdultHeldRegisterCache();
      assert.equal(state(), 'withheld');
    });
  });
}

describe('two accounts', () => {
  it('one account’s entry holds nothing of the other’s', async () => {
    const who = await begin('sign-in on');
    savedBefore(ownerOf(who), takeOf('link:x', { state: 'withheld', cause: 'age' }));
    const ref = { url: view(TAKE), entryId: 'link:x' };
    assert.equal(m.held.adultHeldIndexForUser(who.userId).state(ref), 'withheld');
    assert.equal(m.held.adultHeldIndexForUser('someone-else').state(ref), null);
  });
});

describe('what an import says', () => {
  it('counts only entries with a name of the server’s own', () => {
    const note = m.check.serverNamedEntriesNote;
    assert.equal(note([{ id: APP_ID }, { id: 'linked' }]), '');
    assert.match(note([{ id: 'link:x' }, { id: APP_ID }]), /^ 1 Gallery picture has an id/);
    assert.match(note([{ id: 'link:x' }, { id: ' clip:x' }]), /^ 2 Gallery pictures have ids/);
  });
});
