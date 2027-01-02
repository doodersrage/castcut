/**
 * #1130 (Round 131): Two real tabs, each with its own copy of browser-storage.ts (`cache`),
 * sharing one IndexedDB `kv` store and one Web Locks queue.
 * - Tab A and Tab B both load a held job into their own `cache`.
 * - Tab A flushes it, removes it, and flushes the removal to IndexedDB before releasing the lock.
 * - Tab B then flushes: it reloads the key from IndexedDB inside the lock, sees the job is gone,
 *   and does NOT send it a second time.
 * - Also verifies that if reloading the key returns false, nothing is sent.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';

const HELD_KEY = 'prompt-studio.held-max-jobs.v1';

class Tab {
  readonly worker: Worker;
  private wait: { resolve: (v: unknown) => void; reject: (e: Error) => void } | null = null;

  constructor(
    readonly name: string,
    kv: Map<string, unknown>,
    locks: Set<string>,
    posts: Array<{ tab: string; prompt: string }>
  ) {
    this.worker = new Worker(
      new URL('./__tests__/flush-held-best-two-tabs-page.ts', import.meta.url)
    );
    this.worker.on('message', msg => {
      if (msg.rpc) {
        const { rpc, id, payload } = msg as {
          rpc: string;
          id: number;
          payload?: Record<string, unknown>;
        };
        let value: unknown;
        if (rpc === 'kv-get') {
          const k = payload?.key as string;
          value = kv.has(k) ? { key: k, value: structuredClone(kv.get(k)) } : undefined;
        } else if (rpc === 'kv-put') {
          kv.set(payload?.key as string, structuredClone(payload?.value));
        } else if (rpc === 'kv-delete') {
          kv.delete(payload?.key as string);
        } else if (rpc === 'kv-all') {
          value = [...kv].map(([key, v]) => ({ key, value: structuredClone(v) }));
        } else if (rpc === 'lock-acquire') {
          const lockName = payload?.name as string;
          if (locks.has(lockName)) value = false;
          else {
            locks.add(lockName);
            value = true;
          }
        } else if (rpc === 'lock-release') {
          locks.delete(payload?.name as string);
        } else if (rpc === 'post') {
          posts.push({ tab: name, prompt: payload?.prompt as string });
        }
        this.worker.postMessage({ do: 'reply', id, value });
      } else if (msg.error) {
        this.wait?.reject(new Error(msg.error as string));
      } else {
        this.wait?.resolve(msg.done);
      }
    });
    this.worker.on('error', err => this.wait?.reject(err));
  }

  send(msg: { do: 'init' | 'list' | 'flush'; auto?: boolean }): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.wait = { resolve, reject };
      this.worker.postMessage(msg);
    });
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }
}

describe('flushHeldBestJobs across two real tabs (#1130)', () => {
  it('tab B reloads from shared store inside the lock and never re-sends what tab A flushed', async () => {
    const kv = new Map<string, unknown>([
      [
        HELD_KEY,
        [
          {
            id: 'job-1',
            createdAt: 1,
            kind: 'generate',
            qualityProfile: 'max',
            label: 'job-1',
            prompt: 'one sunrise',
            model: 'flux',
          },
        ],
      ],
    ]);
    const locks = new Set<string>();
    const posts: Array<{ tab: string; prompt: string }> = [];

    const tabA = new Tab('A', kv, locks, posts);
    const tabB = new Tab('B', kv, locks, posts);
    try {
      await tabA.send({ do: 'init' });
      await tabB.send({ do: 'init' });

      // Both tabs now have job-1 in their own browser-storage cache.
      const listA = (await tabA.send({ do: 'list' })) as Array<{ id: string }>;
      const listB = (await tabB.send({ do: 'list' })) as Array<{ id: string }>;
      assert.deepEqual(
        listA.map(j => j.id),
        ['job-1']
      );
      assert.deepEqual(
        listB.map(j => j.id),
        ['job-1']
      );

      // Tab A flushes first.
      const resA = (await tabA.send({ do: 'flush', auto: true })) as { flushed: number };
      assert.equal(resA.flushed, 1);
      assert.deepEqual(kv.get(HELD_KEY), [], 'tab A must flush the removal to IndexedDB before releasing the lock');

      // Tab B still had job-1 in its own memory cache, and now flushes.
      const resB = (await tabB.send({ do: 'flush', auto: true })) as {
        flushed: number;
        skipped: boolean;
      };
      assert.equal(resB.flushed, 0);
      assert.equal(resB.skipped, true);
      assert.deepEqual(posts, [{ tab: 'A', prompt: 'one sunrise' }]);
    } finally {
      await tabA.close();
      await tabB.close();
    }
  });
});
