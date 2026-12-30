/**
 * A pass from an earlier version (age-passes.ts) is no answer any more: the picture, clip or film is
 * asked about once more on its way out, and goes by that. What is no pass on age stays as it is.
 * The five ways out that ask about one picture, sign-in off and on; ComfyUI, the picture check and
 * the model are stand-ins, the pictures made up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { parseAdultGateReply } from './adult-appearance-gate';
import {
  COMFY,
  MODES,
  comfyFiles,
  forgetMemos,
  leavesByItself,
  setUpExits,
  userOf,
  view,
  type Who,
} from './copies-of-held-harness';

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  untraced: await import('./untraced-file-check-server'),
  release: await import('./adult-release-server'),
  verdicts: await import('./server-verdict-server'),
  check: await import('../gallery/adult-check'),
  classifier: await import('./nudity-classifier-server'),
  gallery: await import('../sqlite/gallery'),
  register: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  ready: await import('./picture-check-ready-server'),
  older: await import('./older-pictures-check-server'),
  model: await import('./adult-check-model-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let bytes: Buffer;
before(async () => {
  bytes = await sharp({ create: { width: 64, height: 32, channels: 3, background: '#aa3333' } })
    .jpeg()
    .toBuffer();
});

setUpExits();
/** As the model writes it, read by the app's own reader. */
const said = (youngest: string, bare = 'no') =>
  parseAdultGateReply(
    JSON.stringify({ answer: 'yes', confidence: 95, people: 1, bare, youngest_apparent_age: youngest })
  );
type Reply = ReturnType<typeof said> | null;
const [TEEN, THIRTY] = [said('teen'), said('30')];
/** What the model says of anything (null: no answer), and how often it was asked. */
let says: Reply = THIRTY;
let asks = 0;
let flagged = 0.99;
const realNow = Date.now;
const passes = (ms: number) => {
  const now = Date.now();
  Date.now = () => now + ms;
};
const CLIP_BYTES = Buffer.from('a whole clip');
const moves = (of: Uint8Array) => Buffer.from(of).includes('a whole clip');
beforeEach(async () => {
  m = await load();
  m.ready.setPictureCheckReadyForTests(true);
  m.release.resetAdultReleasesForTests();
  [says, asks, flagged] = [THIRTY, 0, 0.99];
  const answer = async () => {
    asks += 1;
    return (says ? { available: true, reply: says } : { available: false, reply: null }) as never;
  };
  m.verdicts.setServerGateAskForTests(answer);
  const dot = async () => ({ data: new Uint8Array([200, 30, 30]), width: 1, height: 1 });
  m.classifier.setNudityClassifierForTests({
    scorer: async () => async () => flagged,
    openSource: async of =>
      moves(of as Uint8Array)
        ? { kind: 'clip', durationSec: 2, samples: [{ at: 0, rgb: dot }], frameAt: dot }
        : { kind: 'still', rgb: dot },
  });
  m.untraced.setUntracedCheckDepsForTests({
    ask: answer,
    askClip: async (of, _at, ask) => (moves(of) ? ask('a frame') : null),
    log: () => undefined,
  });
});
afterEach(async () => {
  await m.untraced.untracedChecksIdle();
  await m.release.adultReleasesIdle();
  Date.now = realNow;
  m.classifier.setNudityClassifierForTests(null);
  m.verdicts.setServerGateAskForTests(null);
  m.ready.setPictureCheckReadyForTests(null);
});

const WAYS = ['page', 'film', 'zip', 'cloud', 'review'];
/** The ways it leaves, asked until every check it needs has answered. */
async function leaves(who: Who, url: string): Promise<string[]> {
  for (let i = 0; i < 2; i += 1) {
    await leavesByItself(who, url);
    await new Promise(resolve => setTimeout(resolve, 5));
    await m.untraced.untracedChecksIdle();
    await m.release.adultReleasesIdle();
  }
  return leavesByItself(who, url);
}

type Kind = 'still' | 'clip';
const NAMES: Record<Kind, string> = { still: 'the-still.png', clip: 'the-clip.mp4' };
const ref = (kind: Kind) => ({ filename: NAMES[kind], subfolder: '', type: 'output' });
const keyOf = (kind: Kind) => m.check.adultFileKey(ref(kind))!;
const bytesOf = (kind: Kind) => (kind === 'still' ? bytes : CLIP_BYTES);
const sha = (kind: Kind) => createHash('sha256').update(bytesOf(kind)).digest('hex');
/** A Gallery take of a scene of this rating. */
function take(who: Who, kind: Kind, rating = 'suggestive', extra: object = {}) {
  comfyFiles.set(NAMES[kind], bytesOf(kind));
  const promptId = `job-of-the-${kind}`;
  const text = rating === 'explicit' ? 'A nude woman, explicit.' : 'a room in the evening';
  m.graphs.recordSubmittedGraph({
    promptId,
    graph: { '1': { class_type: 'CLIPTextEncode', inputs: { text } } },
    scene: { rating } as never,
  });
  m.owners.recordComfyFileOwner(ref(kind), who.userId ?? '', 'output', { promptId });
  m.gallery.upsertGalleryEntries(who.userId ?? '', [
    {
      ...{ id: `the-${kind}`, promptId, prompt: text, status: 'completed', queuedAt: 1 },
      ...{ completedAt: 2, comfyUrl: COMFY, images: [ref(kind)], ...extra },
    } as never,
  ]);
}
/** A stored check, word for word as an earlier version wrote it. */
function wrote(key: string, kind: Kind, state: 'clear' | 'pending' | 'withheld', reason: string) {
  m.owners.writeComfyFileCheck(key, sha(kind), state, reason, Date.now() - 86_400_000);
  forgetMemos();
}
const ASKED = { still: 'asked=age,bare|clearly adult (95%)', clip: 'asked=age,frames|the adult check passed it' };
function passedBefore(kind: Kind) {
  wrote(m.verdicts.gateKeyOf(keyOf(kind)), kind, 'clear', ASKED[kind]);
  wrote(keyOf(kind), kind, 'clear', 'the adult check passed it');
}
const gate = (kind: Kind) => m.verdicts.readGateVerdict(m.verdicts.gateKeyOf(keyOf(kind)), sha(kind));
const reasons = () =>
  (m.db.getStudioDb().prepare('SELECT reason FROM comfy_file_checks').all() as { reason: string }[]).map(
    row => row.reason
  );

for (const mode of MODES)
  describe(`passes on age from before (${mode})`, () => {
    for (const kind of ['still', 'clip'] as const) {
      it(`a ${kind}, the model doesn’t pass it now: it stays`, async () => {
        const who = userOf(mode);
        take(who, kind);
        passedBefore(kind);
        says = TEEN;
        assert.deepEqual(await leaves(who, view(NAMES[kind])), []);
        assert.equal(gate(kind)?.state === 'clear', false);
      });

      it(`a ${kind}, passed again: it goes, and isn’t asked about again`, async () => {
        const who = userOf(mode);
        take(who, kind);
        passedBefore(kind);
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS);
        assert.equal(asks, 1, 'asked once more');
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS);
        assert.equal(asks, 1, 'and that is all');
      });

      it(`a ${kind}, no answer: it waits, asked again only after its time`, async () => {
        const who = userOf(mode);
        take(who, kind);
        passedBefore(kind);
        says = null;
        assert.deepEqual(await leaves(who, view(NAMES[kind])), []);
        assert.equal(asks, 1, 'asked once');
        assert.deepEqual(await leaves(who, view(NAMES[kind])), []);
        assert.equal(asks, 1, 'not at every try');
        says = THIRTY;
        passes(11 * 60_000);
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS);
        assert.equal(asks, 2);
      });

      it(`a ${kind} a film asks about, no answer: asked once, not at every try`, async () => {
        const who = userOf(mode);
        take(who, kind);
        passedBefore(kind);
        says = null;
        const need = { picture: false, bare: kind === 'still', mustStayClothed: false, bareWithholds: false };
        const judge = () => m.release.judgeFile(ref(kind), new Uint8Array(bytesOf(kind)), need);
        assert.equal((await judge()).state, 'pending');
        assert.equal((await judge()).state, 'pending');
        assert.equal(asks, 1);
      });

      it(`a ${kind} of a plain scene that read as adult, only its plain name passed: asked once more`, async () => {
        const who = userOf(mode);
        take(who, kind, 'clean');
        wrote(keyOf(kind), kind, 'clear', 'the adult check passed it');
        const said = () => [
          m.owners.readComfyFileCheck(keyOf(kind), sha(kind))?.state,
          m.owners.comfyFileCheckCleared(keyOf(kind)),
        ];
        assert.deepEqual(said(), [undefined, false], 'no pass any more');
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS);
        assert.equal(asks > 0, true, 'asked');
        assert.deepEqual(said(), ['clear', true], 'passed since');
      });

      it(`a ${kind} its Gallery row was confirmed for: the row speaks for it no more, until it passes again`, async () => {
        const who = userOf(mode);
        take(who, kind, 'suggestive', { adultCheck: { state: 'passed', at: 2 } });
        passedBefore(kind);
        const id = `the-${kind}`;
        const marker = m.verdicts.gateEntryMarkerKey(who.userId, id);
        wrote(marker, kind, 'clear', 'confirmed by the server');
        const confirmed = () => [
          m.verdicts.entryConfirmed(who.userId, id),
          m.verdicts.entryConfirmedWith(who.userId, id, sha(kind)),
        ];
        assert.deepEqual(confirmed(), [false, false]);
        says = null;
        await leaves(who, view(NAMES[kind]));
        assert.deepEqual(confirmed(), [false, false], 'asked in vain');
        // By name alone too: a marker about other bytes of an entry that lists this file.
        const other = createHash('sha256').update('other bytes').digest('hex');
        m.owners.writeComfyFileCheck(marker, other, 'clear', 'confirmed by the server');
        const { entryConfirmedWith } = m.verdicts;
        assert.equal(entryConfirmedWith(who.userId, id, other), true);
        assert.equal(entryConfirmedWith(who.userId, id, other, [keyOf(kind)]), false);
        m.db.getStudioDb().prepare('DELETE FROM comfy_file_checks WHERE sha256 = ?').run(other);
        forgetMemos();
        says = THIRTY;
        passes(11 * 60_000);
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS, 'it passed again');
        assert.deepEqual(confirmed(), [true, true]);
      });

      it(`a ${kind} read as clean, where that is enough: it goes unasked`, async () => {
        const who = userOf(mode);
        take(who, kind, 'clean');
        flagged = 0.01;
        if (kind === 'still') wrote(m.verdicts.gateKeyOf(keyOf(kind)), kind, 'clear', 'asked=bare|nobody in it');
        const read = kind === 'clip' ? ', by its frames' : '';
        wrote(keyOf(kind), kind, 'clear', `the picture read as clean (nudity score 0.01)${read}`);
        assert.deepEqual(await leaves(who, view(NAMES[kind])), WAYS);
        assert.equal(asks, 0);
      });
    }

    it('a row confirmed on a clean read, another check of it without an answer: it speaks for it as before', async () => {
      const who = userOf(mode);
      take(who, 'still', 'clean', { adultCheck: { state: 'passed', at: 2 } });
      wrote(m.verdicts.gateEntryMarkerKey(who.userId, 'the-still'), 'still', 'clear', 'confirmed by the server');
      wrote(keyOf('still'), 'still', 'clear', 'the picture read as clean (nudity score 0.01)');
      wrote(m.verdicts.gateKeyOf(keyOf('still')), 'still', 'pending', 'asked=age|the adult check could not run (no answer)');
      assert.equal(m.verdicts.entryConfirmed(who.userId, 'the-still', [keyOf('still')]), true);
    });

    it('an ordinary picture passed as that: it goes unasked', async () => {
      const who = userOf(mode);
      take(who, 'still', 'clean');
      flagged = 0.01;
      wrote(m.verdicts.gateKeyOf(keyOf('still')), 'still', 'clear', `asked=bare|${m.verdicts.ORDINARY_WHY}`);
      wrote(keyOf('still'), 'still', 'clear', 'the picture read as clean (nudity score 0.01)');
      assert.deepEqual(await leaves(who, view(NAMES.still)), WAYS);
      assert.equal(asks, 0);
    });

    it('a "no" and a wait from before stay, unasked', async () => {
      const who = userOf(mode);
      take(who, 'still');
      for (const [state, reason] of [
        ['withheld', 'asked=age,bare|it did not read as clearly adult'],
        ['pending', `asked=age,bare|${m.verdicts.GATE_AGE_UNSETTLED_WHY}`],
      ] as const) {
        wrote(m.verdicts.gateKeyOf(keyOf('still')), 'still', state, reason);
        assert.deepEqual(await leaves(who, view(NAMES.still)), []);
        assert.equal(gate('still')?.state, state);
      }
      assert.equal(asks, 0);
    });

    // A wait for bare skin says that age passed: enough where the scene may show nudity.
    const bareBefore = () => {
      const reason = `asked=age,bare|${m.verdicts.GATE_BARE_PENDING_WHY}`;
      wrote(m.verdicts.gateKeyOf(keyOf('still')), 'still', 'pending', reason);
    };
    it('bare skin from before, in a scene that may show it: not passed now, it stays', async () => {
      const who = userOf(mode);
      take(who, 'still', 'explicit');
      bareBefore();
      says = TEEN;
      assert.deepEqual(await leaves(who, view(NAMES.still)), []);
      assert.equal(m.verdicts.bareAnswerStands(gate('still')), true);
    });
    it('the same, passed again: it goes, isn’t asked about again, and still waits for bare skin elsewhere', async () => {
      const who = userOf(mode);
      take(who, 'still', 'explicit');
      bareBefore();
      assert.deepEqual(await leaves(who, view(NAMES.still)), WAYS);
      assert.deepEqual(await leaves(who, view(NAMES.still)), WAYS);
      assert.equal(asks, 1);
      assert.equal(m.verdicts.bareAnswerStands(gate('still')), true);
    });
    it('the same, no answer: a film asks once, not at every try, and the wait is kept', async () => {
      const who = userOf(mode);
      take(who, 'still', 'explicit');
      bareBefore();
      says = null;
      const need = { picture: false, bare: false, mustStayClothed: false, bareWithholds: false };
      for (let i = 0; i < 2; i += 1)
        assert.equal((await m.release.judgeFile(ref('still'), new Uint8Array(bytes), need)).state, 'pending');
      assert.equal(asks, 1);
      assert.equal(m.verdicts.bareAnswerStands(gate('still')), true);
    });
    for (const [name, reply] of [['not passed', TEEN], ['passed', THIRTY]] as const)
      it(`bare skin from before, in a scene that must stay clothed: it stays, whatever is said of age (${name})`, async () => {
        const who = userOf(mode);
        take(who, 'still');
        bareBefore();
        says = reply;
        assert.deepEqual(await leaves(who, view(NAMES.still)), []);
        assert.equal(asks, 0, 'nothing asked: the skin keeps it');
      });

    it('the check of older pictures doesn’t ask about them all at once', async () => {
      const who = userOf(mode);
      take(who, 'still');
      passedBefore('still');
      const deps = await m.older.olderPicturesDeps();
      const all = await deps.list();
      assert.equal(all.length, 1);
      assert.equal(deps.answered(all[0]!), true);
    });
  });

describe('how a pass on age is stored', () => {
  const store = (state: 'clear' | 'pending', asked: ('age' | 'bare' | 'frames')[], why: string) => {
    userOf('sign-in off');
    m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(keyOf('still')), sha('still'), state, asked, why);
    return reasons().find(reason => reason?.endsWith(`|${why}`))!;
  };
  /** As v4.86.0 reads the questions of an answer (gateVerdictOf there). */
  const readBy4860 = (reason: string) => {
    const [head, ...rest] = reason.split('|');
    const asked = (head!.startsWith('asked=') ? head!.slice(6).split(',') : []).filter(
      each => each === 'age' || each === 'bare' || each === 'frames'
    );
    return [asked.join(), rest.join('|')];
  };
  it('v4.86.0 reads one as it reads its own', () => {
    assert.deepEqual(readBy4860(store('clear', ['age', 'bare'], 'clearly adult (95%)')), [
      'age,bare',
      'clearly adult (95%)',
    ]);
    assert.deepEqual(readBy4860(store('clear', ['frames'], 'its frames')), ['age,bare,frames', 'its frames']);
  });
  it('an ordinary picture’s pass is stored as before', () => {
    const { ORDINARY_WHY } = m.verdicts;
    assert.equal(store('clear', ['bare'], ORDINARY_WHY), `asked=bare|${ORDINARY_WHY}`);
  });
});
