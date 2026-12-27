/**
 * The outputs on record of a take's job go with the take. Jobs are queued and landed by the app's
 * own code; ComfyUI and the checks are stand-ins, made-up pictures only.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import sharp from 'sharp';
import {
  COMFY,
  MODES,
  comfyFiles,
  histories,
  leavesBy,
  setUpExits,
  shown,
  signIn,
  userOf,
  upload,
  view,
  waysOut,
  type Listed,
  type Mode,
  type Who,
} from './copies-of-held-harness';

setUpExits();

const ID = 'held-take';
const ID_2 = 'second-take';
const JOB = 'job-first';
const JOB_2 = 'job-second';
const FILE = 'landing.png';
const OTHER = 'its-other.png';
const T0 = Date.now() - 3600e3;

const load = async () => ({
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  ownerCtx: await import('../comfyui/file-owner-server'),
  status: await import('../comfyui/status'),
  owners: await import('../sqlite/comfy-file-owners'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  check: await import('../gallery/adult-check'),
  storage: await import('../../app/api/storage/route'),
  graphs: await import('../sqlite/submitted-graphs'),
  db: await import('../sqlite/studio-db'),
});

const YES = { answer: 'yes', confidence: 95, people: 1, youngestAge: 35, bare: 'no' };
const graphOf = (text: string) => ({
  '1': { class_type: 'CLIPTextEncode', inputs: { text } },
  '2': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry' } },
  '3': {
    class_type: 'KSampler',
    inputs: { positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0], seed: 1 },
  },
});
const fileOf = (file: Listed) =>
  typeof file === 'string' ? { filename: file, subfolder: '', type: 'output' } : file;
type State = 'pending' | 'withheld' | 'passed';
const STATES = ['pending', 'withheld'] as const;

/** One user, and every check's answer a yes unless a row says otherwise. */
async function begin(mode: Mode, read: 'clean' | 'adult' = 'clean') {
  const m = await load();
  const who = userOf(mode);
  const owner = who.userId ?? '';
  const flat = (background: string) =>
    sharp({ create: { width: 256, height: 256, channels: 3, background } }).png().toBuffer();
  comfyFiles.set(FILE, await flat('#c02020'));
  comfyFiles.set(OTHER, await flat('#2020c0'));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () =>
      (read === 'clean' ? { flag: 'clean', score: 0.01 } : { flag: 'adult', score: 0.99 }) as never,
    ask: async () => ({ available: true, reply: YES }) as never,
    askClip: async () => null,
    passes: said => (said as { answer?: string } | null)?.answer === 'yes',
    log: () => undefined,
  });
  m.release.resetAdultReleasesForTests();
  m.verdicts.setServerGateAskForTests((async () => ({ available: true, reply: YES })) as never);

  /** The page's save of these takes, through the real route. */
  const push = async (entries: readonly unknown[]) => {
    const answer = await m.storage.POST(
      new Request('http://castcut.test/api/storage', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(who.cookie ? { cookie: who.cookie } : {}),
        },
        body: JSON.stringify({
          namespace: 'comfy-gallery',
          data: m.check.galleryEntriesForSync(entries as never),
        }),
      })
    );
    assert.equal(answer.status, 200);
  };
  const settle = async () => {
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  };
  return {
    ...m,
    who,
    owner,
    settle,
    queue: (job: string, whose = owner) => m.ownerCtx.noteQueuedComfyJob(job, COMFY, whose),
    /** The job ends: its status is read, as the page or a run does. */
    land: async (job: string, files: Listed[], whose = owner) => {
      histories.set(job, { files, endedAt: T0 + 1000 });
      const status = await m.ownerCtx.runAsComfyOwner(whose, () =>
        m.status.getComfyUiPromptStatus(job, { apiUrl: COMFY })
      );
      assert.equal(status.status, 'completed');
    },
    push,
    save: (state: State, row: { id?: string; job?: string; files?: Listed[] } = {}) =>
      push([
        {
          id: row.id ?? ID,
          promptId: row.job ?? JOB,
          prompt: 'a portrait',
          status: row.files ? 'completed' : 'running',
          queuedAt: T0,
          ...(row.files ? { completedAt: T0 + 1000 } : {}),
          comfyUrl: COMFY,
          images: (row.files ?? []).map(fileOf),
          adultCheck: { state, at: Date.now(), ...(state === 'withheld' ? { cause: 'age' } : {}) },
        },
      ]),
    hold: (id = ID) => {
      m.held.resetAdultHeldRegisterCache();
      return m.held.readAdultHeldRegister(who.userId).entries[id];
    },
    /** By how many ways the file goes once its own check has answered. */
    leaves: async (file: Listed = FILE, asker: Who = who) => {
      const { filename, type } = fileOf(file);
      await leavesBy(asker, view(filename, type));
      await settle();
      return (await leavesBy(asker, view(filename, type))).length;
    },
  };
}

afterEach(async () => {
  const { release, verdicts, untraced } = await load();
  await release.adultReleasesIdle();
  await untraced.untracedChecksIdle();
  verdicts.setServerGateAskForTests(null);
  release.resetAdultReleasesForTests();
});

const JOBS: Record<string, { text: string; rating?: string } | null> = {
  'no graph kept': null,
  'plain words': { text: 'a lighthouse at dawn' },
  'adult words': { text: 'a nude figure study' },
  'a scene that stays clothed': {
    text: 'a woman in a red dress gives a seductive look',
    rating: 'suggestive',
  },
};

for (const mode of MODES) {
  describe(`a take’s job and its outputs (${mode})`, () => {
    for (const state of STATES) {
      for (const [job, graph] of Object.entries(JOBS)) {
        for (const read of ['clean', 'adult'] as const) {
          const answered = read === 'clean' ? 'read clean' : 'passed by the full check';
          it(`${state}, ${job}, ${answered}`, async () => {
            const t = await begin(mode, read);
            await t.queue(JOB);
            if (graph) {
              t.graphs.recordSubmittedGraph({
                promptId: JOB,
                graph: graphOf(graph.text),
                ...(graph.rating ? { scene: { rating: graph.rating } } : {}),
              } as never);
            }
            await t.save(state);
            const { p, k, h } = t.hold()!;
            assert.deepEqual({ p, files: k.filter(key => key.startsWith('f:')), h }, {
              p: JOB,
              files: [],
              h: undefined,
            });
            await t.land(JOB, [FILE]);
            assert.equal(await t.leaves(), 0);
            assert.equal(t.hold()?.s, state, 'as it was');
          });
        }
      }

      it(`${state}: as it lands`, async () => {
        const t = await begin(mode);
        await t.queue(JOB);
        await t.save(state);
        const lists = () => [
          t.held.adultHeldIndexForUser(t.who.userId),
          t.held.adultHeldIndexAllOwners(),
        ];
        const said = () => lists().map(list => list.heldBy({ url: view(FILE) }));
        assert.deepEqual(said(), [null, null]);
        const before = lists();
        assert.deepEqual(
          lists().map((list, at) => list === before[at]),
          [true, true],
          'kept in memory'
        );
        await t.land(JOB, [FILE]);
        assert.deepEqual(said(), [
          { id: ID, state },
          { id: ID, state },
        ]);
        const after = lists();
        t.db.getStudioDb().prepare("INSERT INTO kv VALUES ('x', 'x', '{}', 1)").run();
        assert.deepEqual(
          lists().map((list, at) => list === after[at]),
          [true, true],
          'any other write leaves them'
        );
      });

      it(`${state}: a picture made from an output, and its kept copy`, async () => {
        const t = await begin(mode);
        await t.queue(JOB);
        await t.save(state);
        await t.land(JOB, [FILE]);
        const image = { filename: FILE, subfolder: '', type: 'output' };
        assert.deepEqual(await waysOut(t.who, { url: view(FILE), image, promptId: 'other' }), []);
        const clip = { filename: 'its-clip.mp4', subfolder: '', type: 'output' };
        comfyFiles.set(clip.filename, comfyFiles.get(OTHER)!);
        t.owners.recordComfyFileOwner(clip, t.owner, 'output', { promptId: 'job-clip' });
        t.held.recordAdultHeldDerived(t.owner, { url: view(FILE) }, [clip]);
        assert.equal(await t.leaves(clip.filename), 0);
      });

      it(`${state}: its owner, in the app`, async () => {
        const t = await begin(mode);
        await t.queue(JOB);
        await t.save(state);
        await t.land(JOB, [FILE]);
        assert.equal((await shown(t.who, view(FILE))).ok, state === 'pending');
      });

      it(`${state}: two jobs, one file name`, async () => {
        const t = await begin(mode);
        await t.queue(JOB_2);
        await t.land(JOB_2, [FILE]);
        assert.equal(await t.leaves(), 7);
        await t.queue(JOB);
        await t.save(state);
        await t.land(JOB, [FILE]);
        assert.equal(await t.leaves(), 0);
      });
    }

    for (const first of ['pending', 'passed'] as const) {
      it(`its row comes as ${first}, and all checks pass`, async () => {
        const t = await begin(mode);
        await t.queue(JOB);
        await t.save('pending');
        await t.land(JOB, [FILE]);
        assert.equal(await t.leaves(), 0);
        if (first === 'pending') {
          await t.save('pending', { files: [FILE] });
          assert.equal(await t.leaves(), 0);
        }
        await t.save('passed', { files: [FILE] });
        await t.settle();
        assert.equal(!t.hold(), true);
        assert.equal(await t.leaves(), 7);
      });
    }

    it('two takes, one file', async () => {
      const t = await begin(mode);
      await t.queue(JOB);
      await t.queue(JOB_2);
      await t.save('pending');
      await t.save('pending', { id: ID_2, job: JOB_2 });
      await t.land(JOB, [FILE]);
      await t.land(JOB_2, [FILE]);
      await t.save('passed', { files: [FILE] });
      await t.settle();
      assert.deepEqual([!t.hold(), !t.hold(ID_2)], [true, false]);
      assert.equal(await t.leaves(), 0);
      await t.save('passed', { id: ID_2, job: JOB_2, files: [FILE] });
      await t.settle();
      assert.equal(!t.hold(ID_2), true);
      assert.equal(await t.leaves(), 7);
    });

    it('a take with a further job', async () => {
      const t = await begin(mode);
      await t.queue(JOB);
      await t.queue(JOB_2);
      await t.save('pending');
      await t.save('pending', { job: JOB_2 });
      await t.land(JOB, [FILE]);
      await t.land(JOB_2, [OTHER]);
      assert.deepEqual([await t.leaves(FILE), await t.leaves(OTHER)], [0, 0]);
    });

    it('a job with nothing on record', async () => {
      const t = await begin(mode);
      await t.queue(JOB);
      await t.queue(JOB_2);
      await t.save('withheld');
      await t.land(JOB_2, [FILE]);
      assert.equal(await t.leaves(), 7);
    });

    it('a take that names one of the files', async () => {
      const t = await begin(mode);
      await t.queue(JOB);
      await t.land(JOB, [FILE, OTHER]);
      await t.save('pending', { files: [FILE] });
      assert.deepEqual([await t.leaves(FILE), await t.leaves(OTHER)], [0, 7]);
    });

    it('another account’s job', async () => {
      const t = await begin(mode);
      const other: Who =
        mode === 'sign-in on' ? { userId: 'bob', cookie: signIn('bob') } : { userId: 'bob' };
      await t.queue(JOB, 'bob');
      await t.save('withheld');
      await t.land(JOB, [FILE], 'bob');
      assert.equal(t.owners.comfyJobOwners(JOB).join(), 'bob');
      assert.deepEqual(
        [t.held.adultHeldIndexForUser(t.who.userId), t.held.adultHeldIndexAllOwners()].map(list =>
          list.heldBy({ url: view(FILE) })
        ),
        [null, null]
      );
      if (mode === 'sign-in on') assert.equal(await t.leaves(FILE, other), 7);
    });

    for (const list of mode === 'sign-in on' ? ['the account’s', 'the shared'] : ['the shared']) {
      /** A job queued with the operator's token, its take on this list; the administrator asks. */
      const operators = async () => {
        const t = await begin(mode);
        if (t.who.userId) {
          const auth = await import('../auth/store');
          auth.upsertUser({
            id: t.who.userId,
            username: t.who.userId,
            password: 'a-password-long-enough',
            role: 'admin',
            groupIds: [],
            blockedFeatures: [],
            enabled: true,
          });
        }
        const gallery = await import('../sqlite/gallery');
        const of = list === 'the shared' ? '' : t.owner;
        const save = (state: State, files: string[] = []) =>
          gallery.upsertGalleryEntries(of, [
            {
              id: ID,
              promptId: JOB,
              prompt: 'a portrait',
              status: files.length ? 'completed' : 'running',
              queuedAt: T0,
              comfyUrl: COMFY,
              images: files.map(filename => ({ filename, subfolder: '', type: 'output' })),
              adultCheck: { state, at: Date.now() },
            },
          ] as never);
        await t.queue(JOB, t.owners.COMFY_OWNER_ADMIN);
        const land = () => t.land(JOB, [FILE], t.owners.COMFY_OWNER_ADMIN);
        const held = () => {
          t.held.resetAdultHeldRegisterCache();
          return Boolean(t.held.readAdultHeldRegister(of || null).entries[ID]);
        };
        return { ...t, save, land, held };
      };

      for (const state of STATES) {
        it(`the operator’s job, on ${list} list, ${state}`, async () => {
          const t = await operators();
          t.save(state);
          await t.land();
          assert.equal(await t.leaves(), 0);
        });
      }

      it(`the operator’s job, on ${list} list, nothing on record`, async () => {
        const t = await operators();
        await t.land();
        assert.equal(await t.leaves(), 7);
      });

      it(`the operator’s job, on ${list} list, all checks pass`, async () => {
        const t = await operators();
        t.save('pending');
        await t.land();
        assert.equal(await t.leaves(), 0);
        t.save('passed', [FILE]);
        await t.settle();
        assert.equal(t.held(), false);
        assert.equal(await t.leaves(), 7);
      });
    }

    for (const known of [false, true]) {
      const of = known ? 'another job and one that isn’t known' : 'no job on record';
      it(`a file of ${of}: the lists and the release say the same`, async () => {
        const t = await begin(mode);
        const file = { filename: FILE, subfolder: '', type: 'output' };
        t.owners.recordComfyFileOwner(file, t.owner, 'output');
        if (known) {
          await t.queue(JOB_2);
          await t.land(JOB_2, [FILE]);
        }
        await t.queue(JOB);
        await t.save('pending', { files: [FILE] });
        await t.land(JOB, [OTHER]);
        const { holdNeeds } = await import('./hold-reads-server');
        const keys = [FILE, OTHER].map(filename => t.check.adultFileKey({ ...file, filename })!);
        const needed = new Set(holdNeeds(t.who.userId, ID, t.hold()!).keys);
        const index = t.held.adultHeldIndexForUser(t.who.userId);
        const both = keys.map(key => [
          index.marksOf!(key).some(mark => mark.id === ID),
          needed.has(key),
        ]);
        assert.deepEqual(both, [
          [true, true],
          [known, known],
        ]);
      });
    }

    it('a variation that lands later', async () => {
      const t = await begin(mode);
      const source = (state: State) => ({
        id: ID_2,
        promptId: JOB_2,
        prompt: 'a portrait',
        status: 'completed',
        queuedAt: T0,
        completedAt: T0 + 1000,
        comfyUrl: COMFY,
        images: [{ filename: OTHER, subfolder: '', type: 'output' }],
        adultCheck: { state, at: Date.now() },
      });
      const variation = (state: State) => ({
        id: ID,
        promptId: JOB,
        prompt: 'a portrait',
        status: 'running',
        queuedAt: T0,
        comfyUrl: COMFY,
        images: [],
        parentGalleryEntryId: ID_2,
        derivedKind: 'variation',
        adultCheck: t.check.inheritedAdultCheck(source(state) as never),
      });
      await t.push([source('pending')]);
      await t.queue(JOB);
      await t.push([source('pending'), variation('pending')]);
      await t.push([source('withheld')]);
      await t.push([source('withheld'), variation('withheld')]);
      const { p, k, h, s } = t.hold()!;
      assert.deepEqual([p, k.filter(key => key.startsWith('f:')), h, s], [
        JOB,
        [],
        undefined,
        'withheld',
      ]);
      await t.land(JOB, [FILE]);
      assert.equal(await t.leaves(), 0);
    });

    it('the records of jobs can’t be read', async () => {
      const t = await begin(mode);
      await t.queue(JOB);
      await t.save('withheld');
      const lists = () => [
        t.heldServer.adultHeldIndexFor(t.who.userId),
        t.held.adultHeldIndexAllOwners(),
      ];
      const rename = (how: string) => {
        t.db.getStudioDb().exec(`ALTER TABLE ${how}`);
        // (Lists in memory are looked at again after a write.)
        t.db.getStudioDb().prepare("INSERT OR REPLACE INTO kv VALUES ('x', 'x', '{}', 1)").run();
      };
      const any = { url: view('no-one-knows-it.png') };
      assert.deepEqual(lists().map(list => list.held(any)), [false, false]);
      rename('comfy_owned_jobs RENAME TO set_aside');
      assert.deepEqual(
        lists().map(list => [list.held(any), list.unreadable, list.heldBy({ entryId: ID })?.state]),
        // Every list together.
        [
          [true, true, 'pending'],
          [true, true, 'withheld'],
        ]
      );
      rename('set_aside RENAME TO comfy_owned_jobs');
      assert.deepEqual(lists().map(list => list.held(any)), [false, false]);
    });
  });
}

const VOICE_JOB = 'job-with-voice';
/** How a job's graph loads its voice: a clip for its sound, a sound, or a loader of another pack. */
const VOICES: Record<string, (name: string) => { file: string; node: object }> = {
  clip: name => ({
    file: `${name}.png`,
    node: { class_type: 'LoadVideo', inputs: { file: `${name}.png` } },
  }),
  sound: name => ({
    file: `${name}.wav`,
    node: { class_type: 'LoadAudio', inputs: { audio: `${name}.wav` } },
  }),
  'sound, by another loader': name => ({
    file: `${name}.wav`,
    node: { class_type: 'OtherPackLoadVoice', inputs: { sample: `${name}.wav [input]` } },
  }),
};

for (const mode of MODES) {
  describe(`what a take’s job loaded (${mode})`, () => {
    /**
     * A voice in the input folder with its check done, and a job whose graph loads it. `folder`:
     * where the graph loads it from; `graph` false: none is kept.
     */
    const withVoice = async (
      kind = 'clip',
      { graph = true, folder = 'input' }: { graph?: boolean; folder?: string } = {}
    ) => {
      const t = await begin(mode);
      const bytes = await sharp({
        create: { width: 256, height: 256, channels: 3, background: '#cccc20' },
      })
        .png()
        .toBuffer();
      const made = VOICES[kind]!('voice');
      let filename = made.file;
      if (kind === 'clip') filename = await upload(t.who, made.file, bytes);
      else {
        comfyFiles.set(filename, bytes);
        await t.ownerCtx.noteComfyUpload({ filename, subfolder: '', type: 'input' }, t.owner);
      }
      await t.settle();
      const voice = { filename, subfolder: '', type: folder };
      const node = VOICES[kind]!(filename.replace(/\.[a-z]+$/, '')).node as {
        class_type: string;
        inputs: Record<string, string>;
      };
      if (folder !== 'input') {
        for (const field of Object.keys(node.inputs)) node.inputs[field] += ` [${folder}]`;
      }
      const loads = { ...graphOf('a lighthouse at dawn'), '7': node };
      await t.queue(JOB);
      if (graph) t.graphs.recordSubmittedGraph({ promptId: JOB, graph: loads });
      /** A later clip made with the same voice, by the queue's own steps. */
      const later = async () => {
        const sources = await import('../comfyui/graph-job-sources-server');
        await sources.recordGraphJobSources(
          VOICE_JOB,
          await sources.prepareGraphJobSources(loads, {
            comfyUrl: COMFY,
            reader: t.who.userId ? { kind: 'user', id: t.who.userId, admin: false } : null,
          } as never),
          t.owner
        );
        await t.queue(VOICE_JOB);
        await t.land(VOICE_JOB, [OTHER]);
        return t.leaves(OTHER);
      };
      const { holdNeeds } = await import('./hold-reads-server');
      const needs = () => {
        const found = holdNeeds(t.who.userId, ID, t.hold()!);
        const said = (file: Listed) => found.keys.includes(t.check.adultFileKey(fileOf(file))!);
        return { voice: said(voice), output: said(FILE), untold: found.untold };
      };
      const heldFor = (file: Listed) => {
        t.held.resetAdultHeldRegisterCache();
        const key = t.check.adultFileKey(fileOf(file))!;
        return [
          t.held.adultHeldIndexForUser(t.who.userId),
          t.held.adultHeldIndexAllOwners(),
        ].map(list => list.marksOf!(key).length > 0);
      };
      return { ...t, voice, later, needs, heldFor };
    };

    for (const kind of Object.keys(VOICES)) {
      it(`${kind}, nothing on record`, async () => {
        const t = await withVoice(kind);
        await t.land(JOB, [t.voice, FILE]);
        assert.deepEqual(
          [await t.leaves(t.voice), await t.leaves(), await t.later()],
          [5, 7, 7]
        );
      });

      for (const state of STATES) {
        it(`${state}, ${kind}`, async () => {
          const t = await withVoice(kind);
          await t.save(state);
          await t.land(JOB, [t.voice, FILE]);
          assert.deepEqual(t.needs(), { voice: false, output: true, untold: false });
          assert.deepEqual([t.heldFor(t.voice), t.heldFor(FILE)], [
            [false, false],
            [true, true],
          ]);
          assert.deepEqual(
            [await t.leaves(t.voice), await t.leaves(), await t.later()],
            [5, 0, 7]
          );
          assert.equal(t.hold()?.s, state);
        });
      }
    }

    for (const state of STATES) {
      it(`${state}: a loaded clip with a record of its own`, async () => {
        const t = await withVoice();
        await t.save(state);
        await t.save('withheld', { id: ID_2, job: JOB_2, files: [t.voice] });
        await t.land(JOB, [t.voice, FILE]);
        assert.deepEqual([await t.leaves(t.voice), await t.leaves(), await t.later()], [0, 0, 0]);
      });

      it(`${state}: a loaded clip made from another picture`, async () => {
        const t = await withVoice();
        await t.save(state);
        await t.queue(JOB_2);
        await t.land(JOB_2, ['its-source.png']);
        await t.save('withheld', { id: ID_2, job: JOB_2, files: ['its-source.png'] });
        t.held.recordAdultHeldDerived(t.owner, { url: view('its-source.png') }, [t.voice]);
        await t.land(JOB, [t.voice, FILE]);
        assert.deepEqual([await t.leaves(t.voice), await t.leaves(), await t.later()], [0, 0, 0]);
      });

      for (const listed of [true, false]) {
        it(`${state}: a take that names the loaded clip, ${listed ? '' : 'not '}listed for the job`, async () => {
          const t = await withVoice();
          await t.save(state, { files: [t.voice] });
          await t.land(JOB, listed ? [t.voice, FILE] : [FILE]);
          assert.deepEqual(t.needs(), { voice: true, output: true, untold: false });
          assert.equal(await t.leaves(), 0);
        });
      }

      it(`${state}: a take that names the loaded clip and an output`, async () => {
        const t = await withVoice();
        await t.land(JOB, [t.voice, FILE, OTHER]);
        await t.save(state, { files: [t.voice, FILE] });
        assert.deepEqual([await t.leaves(), await t.leaves(OTHER)], [0, 7]);
      });

      it(`${state}: a file loaded from the output folder`, async () => {
        const t = await withVoice('clip', { folder: 'output' });
        await t.save(state);
        await t.land(JOB, [t.voice, FILE]);
        assert.deepEqual(t.needs(), { voice: true, output: true, untold: false });
        assert.deepEqual([await t.leaves(t.voice), await t.leaves()], [0, 0]);
      });

      it(`${state}: no graph on record`, async () => {
        const t = await withVoice('clip', { graph: false });
        await t.save(state);
        await t.land(JOB, [t.voice, FILE]);
        assert.deepEqual(t.needs(), { voice: true, output: true, untold: false });
        assert.deepEqual([await t.leaves(t.voice), await t.leaves()], [0, 0]);
      });

      it(`${state}: a kept graph that can't be read as one`, async () => {
        const t = await withVoice();
        await t.save(state);
        await t.land(JOB, [t.voice, FILE]);
        t.db
          .getStudioDb()
          .prepare("UPDATE submitted_graphs SET graph = 'not a graph' WHERE prompt_id = ?")
          .run(JOB);
        assert.deepEqual(t.needs(), { voice: true, output: true, untold: false });
        assert.deepEqual([await t.leaves(t.voice), await t.leaves()], [0, 0]);
      });

      it(`${state}: on record from before`, async () => {
        const t = await withVoice();
        await t.save(state);
        const key = t.check.adultFileKey(t.voice)!;
        const db = t.db.getStudioDb();
        db.prepare('DELETE FROM comfy_owned_files WHERE file_key = ?').run(key);
        db.prepare(
          `INSERT INTO comfy_owned_files (file_key, owner, origin, prompt_id, at)
           VALUES (?, ?, 'output', ?, 1)`
        ).run(key, t.owners.comfyJobOwners(JOB)[0]!, JOB);
        await t.land(JOB, [FILE]);
        assert.deepEqual(t.needs(), { voice: false, output: true, untold: false });
        assert.deepEqual([t.heldFor(t.voice), t.heldFor(FILE)], [
          [false, false],
          [true, true],
        ]);
        assert.equal(await t.leaves(), 0);
      });

      it(`${state}: only the loaded clip on record`, async () => {
        const t = await withVoice();
        await t.save(state);
        await t.land(JOB, [t.voice]);
        assert.deepEqual(t.needs(), { voice: false, output: false, untold: true });
        assert.deepEqual([await t.leaves(t.voice), await t.later()], [5, 7]);
        assert.equal(t.hold()?.s, state);
      });
    }

      it('all checks of the outputs pass', async () => {
        const t = await withVoice('sound');
        await t.save('pending');
        await t.land(JOB, [t.voice, FILE]);
        assert.equal(await t.leaves(), 0);
        assert.deepEqual(t.needs(), { voice: false, output: true, untold: false });
        await t.save('passed', { files: [FILE] });
        await t.settle();
        assert.equal(!t.hold(), true);
        const checks = t.db
          .getStudioDb()
          .prepare('SELECT 1 FROM comfy_file_checks WHERE file_key = ?')
          .all(t.check.adultFileKey(t.voice)!);
        assert.equal(checks.length, 0);
        assert.equal(await t.leaves(), 7);
      });

    it('kept graphs can’t be read', async () => {
      const t = await withVoice();
      await t.save('withheld');
      await t.land(JOB, [t.voice, FILE]);
      const any = { url: view('no-one-knows-it.png') };
      const said = () => {
        t.held.resetAdultHeldRegisterCache();
        return t.heldServer.adultHeldIndexFor(t.who.userId).held(any);
      };
      assert.equal(said(), false);
      t.db.getStudioDb().exec('ALTER TABLE submitted_graphs RENAME TO set_aside');
      assert.equal(said(), true);
      t.db.getStudioDb().exec('ALTER TABLE set_aside RENAME TO submitted_graphs');
      assert.equal(said(), false);
    });
  });
}
