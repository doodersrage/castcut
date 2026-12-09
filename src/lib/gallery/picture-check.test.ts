/**
 * The picture check in the page (picture-check.ts): every take with no other reason for the
 * adult check is held until its picture is read; a flag — or no read — gives it the adult mark and
 * the full gate whatever its prompt said; a clean read never cancels another reason. The
 * classifier is injected (no model, no route).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  PICTURE_CHECK_MAX_RETRIES,
  PICTURE_CHECK_SINCE,
  importedEntryAdultMark,
  newEntryAdultMark,
  pictureCheckRefs,
  isPictureCheckOff,
  runPictureCheckOnce,
  setPictureCheckOff,
  type PictureCheckAnswer,
  type PictureCheckSteps,
} from './picture-check';
import {
  adultCheckAfterPictureRead,
  isGalleryEntryAwaitingPictureCheck,
  isGalleryEntryAwaitingRecheck,
  isGalleryEntryHidden,
  pictureCheckHold,
  sweepAdultCheck,
  withPictureHoldReleased,
  type GalleryAdultCheck,
} from './adult-check';
import { adultCheckSignals } from '../adult/adult-check-needed';
import { isAdultRecheckable, runAdultRecheckOnce } from './adult-recheck';
import { withArrivalAdultCheck } from './server-sync';

const ADULT = 'a woman lying naked on the bed, sultry light';
const PLAIN = 'a woman stirring a pot of risotto at the stove';

/**
 * The e2e harness's build (NEXT_PUBLIC_PLAYWRIGHT=1, inlined by `next build`; read at call time
 * here): the only build where "words only" is honoured.
 */
const savedBuild = process.env.NEXT_PUBLIC_PLAYWRIGHT;
function asPlaywrightBuild(): void {
  process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
}

afterEach(() => {
  setPictureCheckOff(false);
  if (savedBuild === undefined) delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
  else process.env.NEXT_PUBLIC_PLAYWRIGHT = savedBuild;
});

const entry = (
  id: string,
  extra: Partial<ComfyGalleryEntry> = {}
): ComfyGalleryEntry => ({
  id,
  promptId: `p-${id}`,
  prompt: PLAIN,
  comfyUrl: '',
  status: 'completed',
  queuedAt: 1,
  images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  adultCheck: pictureCheckHold(1),
  ...extra,
});

/** A gallery the pass works on, with the classifier's answer injected. */
function harness(entries: ComfyGalleryEntry[], answer: (refs: string[]) => PictureCheckAnswer) {
  let list = entries;
  const marked: Array<{ id: string; check: Omit<GalleryAdultCheck, 'at'> }> = [];
  const asked: string[][] = [];
  const steps: PictureCheckSteps = {
    entries: () => list,
    refs: item => [`/api/comfyui/view?filename=${item.id}.png&subfolder=&type=output`],
    classify: async refs => {
      asked.push(refs);
      return answer(refs);
    },
    release: item => {
      list = withPictureHoldReleased(list, item.id, 2) ?? list;
    },
    mark: (item, check) => {
      marked.push({ id: item.id, check });
      list = list.map(other =>
        other.promptId === item.promptId ? { ...other, adultCheck: { ...check, at: 2 } } : other
      );
    },
  };
  return { steps, marked, asked, list: () => list };
}

describe('a new take is held until its picture is read', () => {
  it('a plain render with no other mark is held (pending, hidden, not yet the re-check’s)', () => {
    const mark = newEntryAdultMark({}, []);
    assert.equal(mark?.state, 'pending');
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: mark }));
    assert.ok(isGalleryEntryHidden({ adultCheck: mark }));
    assert.equal(isGalleryEntryAwaitingRecheck({ adultCheck: mark }), false);
  });

  it('a take that already needs the gate is not read: its own mark stands', () => {
    const own = sweepAdultCheck(adultCheckSignals({ prompt: ADULT }), 1)!;
    assert.equal(newEntryAdultMark({ adultCheck: own }, []), own);
  });

  it('a clip made from a still that passed is still read on its own frames (clip-own-read.test.ts)', () => {
    const still = { id: 'still', adultCheck: { state: 'passed' as const, at: 1 } };
    const mark = newEntryAdultMark({ parentGalleryEntryId: 'still', derivedKind: 'i2v' }, [still]);
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: mark }));
    assert.equal(mark?.inherited, undefined);
  });

  it('a clip made from a held or withheld still takes the still’s mark and waits for it', () => {
    for (const state of ['pending', 'withheld'] as const) {
      const still = { id: 'still', adultCheck: { state, at: 1 } };
      const mark = newEntryAdultMark({ parentGalleryEntryId: 'still', derivedKind: 'i2v' }, [still]);
      assert.equal(mark?.state, state);
      assert.equal(mark?.inherited, true);
      assert.equal(mark?.classify, undefined);
    }
  });

  it('a clip made from a still with no mark (no adult source) is held and read', () => {
    const still = { id: 'still' };
    const mark = newEntryAdultMark({ parentGalleryEntryId: 'still', derivedKind: 'i2v' }, [still]);
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: mark }));
  });

  it('a failed job and a film of its shots are not held', () => {
    assert.equal(newEntryAdultMark({ status: 'error' }, []), undefined);
    assert.equal(newEntryAdultMark({ cutRecipe: { shots: [{ entryId: 'a' }] } }, []), undefined);
  });

  it('the check switched off: a new take is still held — words only is a test build’s alone', () => {
    // A release build: the server saying "off" is refused (fail closed).
    setPictureCheckOff(true);
    assert.equal(isPictureCheckOff(), false);
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: newEntryAdultMark({}, []) }));
    // The e2e harness's build: words only, as before.
    asPlaywrightBuild();
    setPictureCheckOff(true);
    assert.equal(newEntryAdultMark({}, []), undefined);
  });

  it('history import, uploads, Gallery imports, Cast transfer: read when nothing else holds them', () => {
    // Plain words: held for the picture check.
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: importedEntryAdultMark({ prompt: PLAIN }) }));
    // No words, adult words, a carried mark: the adult check already — not read first.
    for (const input of [
      { prompt: '' },
      { prompt: ADULT },
      { prompt: PLAIN, adultCheck: { state: 'passed' as const, at: 1 } },
    ]) {
      const mark = importedEntryAdultMark(input);
      assert.equal(mark?.sweep, true, JSON.stringify(input));
      assert.ok(isGalleryEntryAwaitingRecheck({ adultCheck: mark }));
    }
  });
});

describe('a take the server made itself (a scheduled batch)', () => {
  it('arrives held for the picture check — new ones only; another browser’s takes are not re-held', () => {
    const row = (queuedAt: number, tool?: string) =>
      withArrivalAdultCheck({
        id: 'b',
        promptId: 'pb',
        prompt: PLAIN,
        comfyUrl: '',
        status: 'pending' as const,
        queuedAt,
        images: [],
        ...(tool ? { tool } : {}),
      } as ComfyGalleryEntry).adultCheck;
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: row(PICTURE_CHECK_SINCE + 1, 'scheduled-batch') }));
    assert.equal(row(PICTURE_CHECK_SINCE - 1, 'scheduled-batch'), undefined, 'made before: not read again');
    assert.equal(row(PICTURE_CHECK_SINCE + 1, 'generate'), undefined, 'read in the browser that made it');
  });
});

describe('the read', () => {
  it('a flagged still with an innocent prompt gets the adult mark and the full gate', async () => {
    const take = entry('a', { prompt: PLAIN });
    const { steps, marked, list } = harness([take], () => ({
      flag: 'adult',
      score: 0.42,
      sha256: 'a'.repeat(64),
    }));
    const result = await runPictureCheckOnce(steps, new Set());
    assert.equal(result.status, 'adult');
    const check = marked[0]!.check;
    assert.equal(check.state, 'pending');
    assert.equal(check.sweep, true);
    assert.equal(check.classify, undefined);
    assert.deepEqual(check.picture, { flag: 'adult', score: 0.42 });
    assert.equal(check.sha256, 'a'.repeat(64), 'the mark is tied to the bytes read');
    assert.match(check.reason ?? '', /picture read as adult/);
    const held = list()[0]!;
    assert.ok(isGalleryEntryHidden(held));
    assert.ok(isAdultRecheckable(held), 'the Gallery’s re-check runs the gate on it');
  });

  it('the classifier could not run: treated as needing the gate', async () => {
    const { steps, marked } = harness([entry('a')], () => ({ flag: 'unknown', why: 'fetch failed' }));
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'unknown');
    assert.equal(marked[0]!.check.sweep, true);
    assert.match(marked[0]!.check.reason ?? '', /could not run \(fetch failed\)/);
  });

  it('a take with no file the server can read, and no fetched bytes: unknown → the gate', async () => {
    const { steps, marked } = harness([entry('a')], () => ({ flag: 'clean' }));
    steps.refs = () => [];
    await runPictureCheckOnce(steps, new Set());
    assert.equal(marked[0]!.check.picture?.flag, 'unknown');
  });

  it('a clean read takes the hold off — and nothing else', async () => {
    const { steps, marked, list } = harness([entry('a')], () => ({ flag: 'clean', score: 0.01 }));
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'clean');
    assert.equal(marked.length, 0);
    assert.equal(list()[0]!.adultCheck, undefined);
    assert.equal(isGalleryEntryHidden(list()[0]), false);
  });

  it('clean never cancels another reason: a take held for its words is not the pass’s to read', async () => {
    const swept = entry('a', { prompt: ADULT, adultCheck: sweepAdultCheck(['prompt'], 1) });
    const { steps, asked, list } = harness([swept], () => ({ flag: 'clean' }));
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'none');
    assert.equal(asked.length, 0, 'never read: it already needs the gate');
    assert.equal(list()[0]!.adultCheck?.sweep, true);
    // And the shared decision: a clean picture adds nothing and removes nothing.
    assert.deepEqual(adultCheckSignals({ prompt: ADULT, pictureFlag: 'clean' }), ['prompt']);
    assert.equal(adultCheckAfterPictureRead({ flag: 'clean' }), undefined);
    // A hold another check replaced meanwhile is never undone by a late clean read.
    assert.equal(withPictureHoldReleased(list(), 'a'), null);
  });

  it('a file ComfyUI could not serve now stays held for another look', async () => {
    const { steps, marked, list } = harness([entry('a')], () => ({ retry: true }));
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'retry');
    assert.equal(marked.length, 0);
    assert.ok(isGalleryEntryAwaitingPictureCheck(list()[0]));
  });

  it('still rendering: not read yet; failed or sound only: let go unread', async () => {
    const rendering = entry('r', { status: 'running' });
    const failed = entry('f', { status: 'error' });
    const sound = entry('s', { images: [{ filename: 's.flac', subfolder: '', type: 'output' }] });
    const { steps, asked, list } = harness([rendering, failed, sound], () => ({ flag: 'adult' }));
    const tried = new Set<string>();
    assert.equal((await runPictureCheckOnce(steps, tried)).status, 'released');
    assert.equal((await runPictureCheckOnce(steps, tried)).status, 'released');
    assert.equal((await runPictureCheckOnce(steps, tried)).status, 'none');
    assert.equal(asked.length, 0);
    assert.ok(isGalleryEntryAwaitingPictureCheck(list()[0]), 'the rendering one is still held');
  });

  it('the server switched off (a Playwright build): a clean answer and no more holds', async () => {
    asPlaywrightBuild();
    const { steps } = harness([entry('a')], () => ({ flag: 'clean', off: true }));
    await runPictureCheckOnce(steps, new Set());
    assert.equal(newEntryAdultMark({}, []), undefined);
  });

  it('the server switched off (a release build): the take goes to the adult check, holds stay', async () => {
    const { steps, list, marked } = harness([entry('a')], () => ({ flag: 'clean', off: true }));
    const result = await runPictureCheckOnce(steps, new Set());
    assert.equal(result.status, 'unknown');
    assert.equal(marked[0]!.check.state, 'pending');
    assert.equal(marked[0]!.check.sweep, true, 'the full adult check');
    assert.equal(marked[0]!.check.picture?.flag, 'unknown');
    assert.ok(isGalleryEntryHidden(list()[0]!), 'not shown');
    assert.ok(isGalleryEntryAwaitingPictureCheck({ adultCheck: newEntryAdultMark({}, []) }));
  });

  it('only app paths are sent (a cloud engine’s URL is not read by the server)', () => {
    assert.deepEqual(
      pictureCheckRefs([
        '/api/comfyui/view?filename=a.png&subfolder=&type=output',
        'http://192.168.1.5:47832/api/gallery/media/e1?variant=original&index=0',
        'https://fal.media/files/x.png',
        null,
      ]),
      [
        '/api/comfyui/view?filename=a.png&subfolder=&type=output',
        '/api/gallery/media/e1?variant=original&index=0',
      ]
    );
  });
});

describe('what was made from a held take follows its read', () => {
  it('released: a clip that only inherited the hold is held to be read itself', () => {
    const still = entry('still');
    const clip = entry('clip', {
      parentGalleryEntryId: 'still',
      adultCheck: { state: 'pending', inherited: true, at: 1 },
    });
    const next = withPictureHoldReleased([still, clip], 'still', 5)!;
    assert.equal(next[0]!.adultCheck, undefined);
    assert.ok(isGalleryEntryAwaitingPictureCheck(next[1]), 'the clip is read on its own frames');
    assert.equal(next[1]!.adultCheck?.inherited, undefined);
  });

  it('released: a film of it takes its other shots’ marks (none: no mark)', () => {
    const still = entry('still');
    const film = entry('film', {
      cutRecipe: { shots: [{ entryId: 'still' }] } as never,
      adultCheck: { state: 'pending', inherited: true, at: 1 },
    });
    const next = withPictureHoldReleased([still, film], 'still', 5)!;
    assert.equal(next[1]!.adultCheck, undefined);
  });
});

describe('a clip the picture check flagged gets the gate on its top frames', () => {
  it('the re-check asks about the clip’s frames; a pass shows it, anything else withholds it', async () => {
    const clip = entry('clip', {
      images: [{ filename: 'clip.webp', subfolder: '', type: 'output' }],
      adultCheck: adultCheckAfterPictureRead({ flag: 'adult', score: 0.5, top: [3, 7] }, 1),
    });
    for (const [answer, state] of [
      ['yes', 'passed'],
      ['no', 'withheld'],
    ] as const) {
      const asked: Array<readonly number[] | undefined> = [];
      const marks: Array<Omit<GalleryAdultCheck, 'at'>> = [];
      const result = await runAdultRecheckOnce(
        {
          llmFree: async () => true,
          entries: () => [clip],
          imageUrl: () => '/api/comfyui/view?filename=clip.webp&subfolder=&type=output',
          check: async (_url, frames) => {
            asked.push(frames?.frames);
            return answer === 'yes'
              ? { verdict: 'pass', reason: 'clearly adult (95%)', reply: { answer: 'yes', confidence: 95, people: 1 } }
              : { verdict: 'withhold', reason: 'read as not clearly adult', cause: 'age', reply: { answer: 'no', confidence: 80, people: 1 } };
          },
          setMark: (_promptId, check) => marks.push(check),
        },
        new Set()
      );
      assert.equal(result.status, state);
      assert.deepEqual(asked, [[3, 7]], 'its highest-scoring frames');
      assert.equal(marks[0]!.state, state);
      assert.equal(marks[0]!.picture?.flag, 'adult', 'why it was asked stays on the mark');
    }
  });
});

describe('a hold never stays stuck', () => {
  it('learned off after takes were held (a release build): every hold stays, none let go unread', async () => {
    const landed = entry('a');
    const rendering = entry('r', { status: 'running', images: [] });
    const { steps, asked, marked, list } = harness([landed, rendering], () => ({
      flag: 'clean',
      off: true,
    }));
    setPictureCheckOff(true);
    const tried = new Set<string>();
    for (let go = 0; go < 4; go += 1) await runPictureCheckOnce(steps, tried);
    assert.equal(asked.length, 1, 'the landed take is asked; the rendering one waits');
    const byId = new Map(list().map(item => [item.id, item]));
    assert.equal(byId.get('a')!.adultCheck?.state, 'pending');
    assert.equal(byId.get('a')!.adultCheck?.sweep, true);
    assert.ok(isGalleryEntryAwaitingPictureCheck(byId.get('r')!), 'the rendering one still held');
    assert.deepEqual(
      marked.map(item => item.id),
      ['a']
    );
  });

  it('learned off after takes were held (a Playwright build): the holds come off, unread — rendering ones too', async () => {
    asPlaywrightBuild();
    const landed = entry('a');
    const rendering = entry('r', { status: 'running', images: [] });
    const importForCheck = entry('i', {
      adultCheck: importedEntryAdultMark({ prompt: '' }, 1),
    });
    const { steps, asked, marked, list } = harness([landed, rendering, importForCheck], () => ({
      flag: 'adult',
    }));
    setPictureCheckOff(true);
    const tried = new Set<string>();
    for (let go = 0; go < 4; go += 1) await runPictureCheckOnce(steps, tried);
    assert.equal(asked.length, 0, 'nothing is read');
    const byId = new Map(list().map(item => [item.id, item]));
    assert.equal(byId.get('a')!.adultCheck, undefined);
    assert.equal(byId.get('r')!.adultCheck, undefined);
    // An import with no words keeps the full check — only the read is dropped.
    assert.equal(marked[0]!.check.sweep, true);
    assert.equal(marked[0]!.check.classify, undefined);
  });

  it('the route answering "off" lets that take go too (a Playwright build only)', async () => {
    asPlaywrightBuild();
    const { steps, list } = harness([entry('a')], () => ({ flag: 'clean', off: true }));
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'released');
    assert.equal(list()[0]!.adultCheck, undefined);
  });

  it('a file that can never be read goes to the adult check after a few tries — never held for good', async () => {
    const { steps, marked } = harness([entry('a')], () => ({ retry: true }));
    let tries = 0;
    steps.retries = () => tries;
    for (; tries < PICTURE_CHECK_MAX_RETRIES; tries += 1) {
      assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'retry');
    }
    assert.equal((await runPictureCheckOnce(steps, new Set())).status, 'unknown');
    assert.equal(marked[0]!.check.sweep, true);
    assert.equal(marked[0]!.check.picture?.flag, 'unknown');
  });

  it('a job still queued or rendering is listed with its progress; hidden once it lands', () => {
    const hold = pictureCheckHold(1);
    assert.equal(isGalleryEntryHidden({ adultCheck: hold, status: 'running' }), false);
    assert.equal(isGalleryEntryHidden({ adultCheck: hold, status: 'pending' }), false);
    assert.equal(isGalleryEntryHidden({ adultCheck: hold, status: 'completed' }), true);
    // Held for the adult check itself (a page gate, adult words): hidden while it renders, as before.
    assert.equal(isGalleryEntryHidden({ adultCheck: { state: 'pending', at: 1 }, status: 'running' }), true);
    assert.equal(
      isGalleryEntryHidden({ adultCheck: { state: 'pending', sweep: true, classify: true, at: 1 }, status: 'running' }),
      true
    );
  });
});
