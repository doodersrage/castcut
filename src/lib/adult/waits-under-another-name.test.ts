/**
 * A picture whose two answers about age differ waits for good by its content: a pass, or a clean
 * read, on record under another of its names doesn't let it go, nor what was made from it. Made-up
 * answers and pictures: no model is asked.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import {
  comfyFiles,
  leavesBy,
  MODES,
  picture,
  setUpExits,
  shown,
  TAKE,
  upload,
  userOf,
  view,
  waysOut,
} from './copies-of-held-harness';

setUpExits();

const load = async () => ({
  db: await import('../sqlite/studio-db'),
  held: await import('../sqlite/adult-held'),
  owners: await import('../sqlite/comfy-file-owners'),
  graphs: await import('../sqlite/submitted-graphs'),
  untraced: await import('./untraced-file-check-server'),
  verdicts: await import('./server-verdict-server'),
});
let m: Awaited<ReturnType<typeof load>>;
let asked = 0;
/** The questions put, in turn, and what the model says when it doesn't say yes to all. */
let questions: string[] = [];
let says: ((question: string) => object) | null = null;
beforeEach(async () => {
  m = await load();
  [asked, questions, says] = [0, [], null];
  const ask = async (_picture: unknown, clothed?: boolean, ordinary?: boolean) => {
    asked += 1;
    const question = ordinary ? 'ordinary' : clothed ? 'both' : 'age';
    questions.push(question);
    const reply = { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' };
    return { available: true, reply: { ...reply, ...says?.(question) } } as never;
  };
  m.verdicts.setServerGateAskForTests(({ clothed, ordinary }) => ask(null, clothed, ordinary));
  m.untraced.setUntracedCheckDepsForTests({
    classify: async () => ({ flag: 'clean', score: 0.01 }) as never,
    ask,
    askClip: async () => null,
    log: () => undefined,
  });
});

const shaOf = (name: string) => createHash('sha256').update(comfyFiles.get(name)!).digest('hex');
const PASSED = 'the adult check passed it, ages read';
/** A full pass, or a clean read alone, on record under its own name. */
function passes(key: string, sha256: string, how: 'the full check' | 'a clean read'): void {
  if (how === 'the full check')
    m.verdicts.writeGateVerdict(m.verdicts.gateKeyOf(key), sha256, 'clear', ['age', 'bare'], PASSED);
  m.owners.writeComfyFileCheck(key, sha256, 'clear', CLEAN);
}
const CLEAN = 'the nudity check reads it as clean (0.01)';
const differs = (sha256: string) =>
  m.owners.writeComfyFileCheck(
    'gate:f:another-name',
    sha256,
    'pending',
    `asked=age,bare|${m.verdicts.GATE_AGE_UNSETTLED_WHY}`
  );
/** The links as they are when the bytes weren't read as they were made: names only. */
function forgetLinkContents(): void {
  const db = m.db.getStudioDb();
  const rows = db
    .prepare('SELECT scope, json FROM kv WHERE key = ?')
    .all(m.held.ADULT_LINKS_KEY) as { scope: string; json: string }[];
  for (const { scope, json } of rows) {
    const names = json.replace(/,"h:[0-9a-f]+"|"h:[0-9a-f]+",/g, '');
    assert.notEqual(names, json);
    db.prepare('UPDATE kv SET json = ? WHERE scope = ? AND key = ?').run(names, scope, m.held.ADULT_LINKS_KEY);
  }
  m.held.resetAdultHeldRegisterCache();
}
const keyOf = async (filename: string, type: string) =>
  (await import('../gallery/adult-check')).adultFileKey({ filename, subfolder: '', type })!;

for (const mode of MODES)
  describe(`waits under another name (${mode})`, () => {
    for (const waits of [false, true])
      for (const how of ['the full check', 'a clean read'] as const) {
        it(`a take, passed by ${how}${waits ? ', and it waits elsewhere: stays' : ''}`, async () => {
          const who = userOf(mode);
          m.graphs.recordSubmittedGraph({
            promptId: 'job-of-the-take',
            graph: { '6': { class_type: 'CLIPTextEncode', inputs: { text: 'A woman reads.' } } },
            scene: { rating: 'everyday' },
          });
          passes(await keyOf(TAKE, 'output'), shaOf(TAKE), how);
          if (waits) differs(shaOf(TAKE));
          const image = { filename: TAKE, subfolder: '', type: 'output' };
          const out = await waysOut(who, { url: view(TAKE), image, promptId: 'job-of-the-take' });
          assert.equal(out.length, waits ? 0 : 14, out.join());
          if (waits) assert.equal(asked, 0, 'nothing is asked');
          assert.equal((await shown(who, view(TAKE))).status, 200);
        });

        it(`an own upload, passed by ${how}${waits ? ', and it waits elsewhere: stays' : ''}`, async () => {
          const who = userOf(mode);
          comfyFiles.set('mine.png', picture('my own'));
          const name = await upload(who, 'mine.png', comfyFiles.get('mine.png')!);
          passes(await keyOf(name, 'input'), shaOf(name), how);
          if (waits) differs(shaOf(name));
          const out = await leavesBy(who, view(name, 'input'));
          assert.equal(out.length > 0, !waits, out.join());
        });
      }
    for (const before of [false, true])
      it(`a take read as clean${before ? ', passed on age alone before: waits' : ': asked twice, and goes'}`, async () => {
        const who = userOf(mode);
        m.graphs.recordSubmittedGraph({
          promptId: 'job-of-the-take',
          graph: { '6': { class_type: 'CLIPTextEncode', inputs: { text: 'A woman reads.' } } },
          scene: { rating: 'everyday' },
        });
        const key = m.verdicts.gateKeyOf(await keyOf(TAKE, 'output'));
        if (before) m.verdicts.writeGateVerdict(key, shaOf(TAKE), 'clear', ['age'], PASSED);
        says = question => (question === 'age' ? {} : { answer: 'no', youngestAge: 22 });
        await leavesBy(who, view(TAKE));
        await m.untraced.untracedChecksIdle();
        const out = await leavesBy(who, view(TAKE));
        assert.equal(out.length > 0, !before, out.join());
        assert.deepEqual(questions, before ? ['both'] : ['both', 'ordinary']);
        assert.equal(m.verdicts.unsettledContents().has(shaOf(TAKE)), before);
        assert.equal((await shown(who, view(TAKE))).status, 200);
      });

    for (const knows of [true, false])
      for (const waits of [false, true])
        it(`made from a take that is gone and had passed${knows ? '' : ' (its link holds no content)'}${waits ? ', and it waits elsewhere: stays' : ''}`, async () => {
          const who = userOf(mode);
          const name = await upload(who, 'made.png', picture('made from it'), view(TAKE));
          passes(await keyOf(TAKE, 'output'), shaOf(TAKE), 'the full check');
          passes(await keyOf(name, 'input'), shaOf(name), 'the full check');
          if (waits) differs(shaOf(TAKE));
          if (!knows) forgetLinkContents();
          comfyFiles.delete(TAKE);
          const out = await leavesBy(who, view(name, 'input'));
          assert.equal(out.length > 0, !waits, out.join());
        });
  });

describe('waits under another name, as stored', () => {
  it('every answer on that content says so, whatever name it was given under', () => {
    const sha256 = 'a'.repeat(64);
    m.verdicts.writeGateVerdict('gate:f:output//one.png', sha256, 'clear', ['age', 'bare'], PASSED);
    const states = () => m.verdicts.gateAnswersOnContent(sha256).map(({ state }) => state);
    assert.deepEqual(states(), ['clear']);
    differs(sha256);
    assert.deepEqual(states(), ['pending', 'pending']);
  });
});
