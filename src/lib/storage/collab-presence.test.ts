import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCollabShareUrl,
  collabDraftSignature,
  collabStatusRetryDelay,
  createCollabStatusLoader,
  mergeCollabDraftFields,
  readCollabProjectIdFromSearch,
  resolveCollabFieldValue,
  watchCollabStatus,
  type CollabDraftPayload,
  type CollabStatus,
} from './collab-presence';

describe('resolveCollabFieldValue', () => {
  it('prefers structured fields over legacy draft text', () => {
    const payload: CollabDraftPayload = {
      projectId: 'p1',
      peerId: 'peer-a',
      draft: 'legacy whole draft',
      fields: { hints: 'structured hints' },
      updatedAt: Date.now(),
    };
    assert.equal(resolveCollabFieldValue(payload, 'hints'), 'structured hints');
  });

  it('falls back to legacy draft for hint-like fields', () => {
    const payload: CollabDraftPayload = {
      projectId: 'p1',
      peerId: 'peer-a',
      draft: 'legacy hints',
      updatedAt: Date.now(),
    };
    assert.equal(resolveCollabFieldValue(payload, 'hints'), 'legacy hints');
  });
});

describe('mergeCollabDraftFields', () => {
  it('layers patches without dropping untouched keys', () => {
    assert.deepEqual(
      mergeCollabDraftFields({ hints: 'a', model: 'flux' }, { hints: 'b' }),
      { hints: 'b', model: 'flux' }
    );
  });
});

describe('collab share URL', () => {
  it('reads project from search and falls back to the active id', () => {
    assert.equal(readCollabProjectIdFromSearch('?project=alpha', 'beta'), 'alpha');
    assert.equal(readCollabProjectIdFromSearch('', 'beta'), 'beta');
    assert.equal(readCollabProjectIdFromSearch(''), 'default');
  });

  it('sets or clears the project query on the current tool URL', () => {
    assert.equal(
      buildCollabShareUrl('/generate?foo=1', 'proj-1', 'https://studio.example'),
      'https://studio.example/generate?foo=1&project=proj-1'
    );
    assert.equal(
      buildCollabShareUrl('/generate?project=old&foo=1', 'default', 'https://studio.example'),
      'https://studio.example/generate?foo=1'
    );
  });
});

describe('collabDraftSignature (#350)', () => {
  it('is the same for a new fields object with the same text (a re-render is no edit)', () => {
    const first = { instruction: 'keep the face' };
    const again = { instruction: 'keep the face' };
    assert.equal(
      collabDraftSignature('keep the face', first),
      collabDraftSignature('keep the face', again)
    );
  });

  it('changes when the text changes', () => {
    assert.notEqual(
      collabDraftSignature('keep the face', { instruction: 'keep the face' }),
      collabDraftSignature('keep the face.', { instruction: 'keep the face.' })
    );
    assert.notEqual(collabDraftSignature(undefined, undefined), collabDraftSignature('', undefined));
  });
});

describe('collab status: a dropped request is asked again, an answer is kept', () => {
  const answer = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const settle = () => new Promise(resolve => setImmediate(resolve));

  /** Timers the test fires by hand. */
  function fakeTimers() {
    const pending = new Map<number, { run: () => void; ms: number }>();
    let next = 1;
    return {
      pending,
      waits: [] as number[],
      setTimeout(run: () => void, ms: number) {
        this.waits.push(ms);
        pending.set(next, { run, ms });
        return next++;
      },
      clearTimeout(handle: unknown) {
        pending.delete(handle as number);
      },
      fire() {
        const [[handle, timer]] = [...pending];
        pending.delete(handle);
        timer.run();
      },
    };
  }

  it('keeps a valid { enabled: false } answer: asked once', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return answer({ enabled: false });
    });
    assert.deepEqual(await load(), { enabled: false });
    assert.deepEqual(await load(), { enabled: false });
    assert.equal(asked, 1);
  });

  it('keeps a refusal sent with an error status (a JSON answer, not a dropped request)', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return answer({ enabled: true, ok: false, error: 'Sign in first.' }, 401);
    });
    assert.deepEqual(await load(), { enabled: true, ok: false, error: 'Sign in first.' });
    await load();
    assert.equal(asked, 1);
  });

  it('treats a JSON answer that is not an object as collab off, and keeps it', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return answer(null);
    });
    assert.deepEqual(await load(), { enabled: false });
    await load();
    assert.equal(asked, 1);
  });

  it('asks again after a network failure instead of keeping "collab off"', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return asked === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : answer({ enabled: true, ok: true });
    });
    await assert.rejects(load());
    assert.deepEqual(await load(), { enabled: true, ok: true });
    assert.equal(asked, 2);
  });

  it('asks again after a body that is not JSON (a proxy error page)', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return asked === 1
        ? Promise.resolve(new Response('<html>Bad Gateway</html>', { status: 502 }))
        : answer({ enabled: false });
    });
    await assert.rejects(load());
    assert.deepEqual(await load(), { enabled: false });
    assert.equal(asked, 2);
  });

  it('waits 1 s, doubling, at most 30 s', () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 10].map(collabStatusRetryDelay),
      [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]
    );
  });

  it('retries with backoff until an answer comes, then hands it over once', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return asked <= 7 ? Promise.reject(new TypeError('network changed')) : answer({ enabled: false });
    });
    const timers = fakeTimers();
    const seen: CollabStatus[] = [];
    watchCollabStatus(load, status => seen.push(status), timers);
    for (let round = 0; round < 7; round += 1) {
      await settle();
      assert.equal(timers.pending.size, 1, `retry ${round + 1} set`);
      timers.fire();
    }
    await settle();
    assert.deepEqual(timers.waits, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    assert.deepEqual(seen, [{ enabled: false }]);
    assert.equal(timers.pending.size, 0);
    assert.equal(asked, 8);
  });

  it('stopping while a retry waits clears the timer: nothing more is asked', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    const timers = fakeTimers();
    const stop = watchCollabStatus(load, () => assert.fail('no answer expected'), timers);
    await settle();
    assert.equal(timers.pending.size, 1);
    stop();
    assert.equal(timers.pending.size, 0);
    assert.equal(asked, 1);
  });

  it('stopping before the failure lands sets no timer and reports nothing', async () => {
    let fail: (error: Error) => void = () => {};
    const load = createCollabStatusLoader(
      () => new Promise<Response>((_resolve, reject) => (fail = reject))
    );
    const timers = fakeTimers();
    const stop = watchCollabStatus(load, () => assert.fail('no answer expected'), timers);
    stop();
    fail(new TypeError('Failed to fetch'));
    await settle();
    assert.equal(timers.waits.length, 0);
  });

  it('two bars on one page share each request: one new request per round, not two', async () => {
    let asked = 0;
    const load = createCollabStatusLoader(() => {
      asked += 1;
      return asked === 1 ? Promise.reject(new TypeError('Failed to fetch')) : answer({ enabled: false });
    });
    const timers = fakeTimers();
    const seen: CollabStatus[] = [];
    watchCollabStatus(load, status => seen.push(status), timers);
    watchCollabStatus(load, status => seen.push(status), timers);
    await settle();
    assert.equal(asked, 1);
    assert.equal(timers.pending.size, 2);
    timers.fire();
    timers.fire();
    await settle();
    assert.equal(asked, 2);
    assert.deepEqual(seen, [{ enabled: false }, { enabled: false }]);
  });
});
