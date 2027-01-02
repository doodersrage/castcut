import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { resetBrowserStorageCache } from "../storage/browser-storage";

function installWindowStorage() {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage,
      dispatchEvent: () => true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  return () => {
    if (originalWindow) {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
    } else {
      // @ts-expect-error cleanup stub
      delete globalThis.window;
    }
  };
}

describe("held-max-queue", () => {
  let restore: (() => void) | undefined;

  beforeEach(() => {
    restore = installWindowStorage();
    resetBrowserStorageCache();
  });

  afterEach(() => {
    resetBrowserStorageCache();
    restore?.();
  });

  it("tracks idle when pending and running are zero", async () => {
    const { isComfyQueueIdle } = await import("./held-max-queue");
    assert.equal(isComfyQueueIdle({ queuePending: 0, queueRunning: 0 }), true);
    assert.equal(isComfyQueueIdle({ queuePending: 1, queueRunning: 0 }), false);
    assert.equal(isComfyQueueIdle({ queuePending: 0, queueRunning: 2 }), false);
  });

  it("holds gallery enhance kinds including refine and moire", async () => {
    const {
      holdMaxGalleryEnhance,
      holdMaxGenerateJob,
      listHeldMaxJobs,
      removeHeldMaxJob,
      clearHeldMaxJobs,
    } = await import("./held-max-queue");

    const upscale = holdMaxGalleryEnhance({
      entry: { id: "entry-1", model: "qwen-image-2512", tool: "generate" },
      kind: "upscale",
      qualityProfile: "max",
    });
    const moire = holdMaxGalleryEnhance({
      entry: { id: "entry-2", model: "qwen-rapid-aio-nsfw", tool: "generate" },
      kind: "moire",
      qualityProfile: "max",
    });
    const refine = holdMaxGalleryEnhance({
      entry: { id: "entry-3", model: "flux-2-klein-9b", tool: "generate" },
      kind: "refine",
      qualityProfile: "max",
    });
    const generate = holdMaxGenerateJob({
      prompt: "a test scene",
      model: "qwen-image-2512",
      tool: "generate",
      qualityProfile: "max",
    });
    assert.ok(upscale);
    assert.ok(moire);
    assert.ok(refine);
    assert.ok(generate);

    const listed = listHeldMaxJobs();
    assert.equal(listed.length, 4);
    assert.ok(listed.some((job) => job.id === upscale.id && job.kind === "upscale"));
    assert.ok(listed.some((job) => job.id === moire.id && job.kind === "moire"));
    assert.ok(listed.some((job) => job.id === refine.id && job.kind === "refine"));
    assert.ok(listed.some((job) => job.id === generate.id && job.kind === "generate"));

    removeHeldMaxJob(upscale.id);
    assert.equal(listHeldMaxJobs().length, 3);
    clearHeldMaxJobs();
    assert.equal(listHeldMaxJobs().length, 0);
  });

  it("maybeHoldMaxGenerateJobs only parks Max when hold setting is on and busy", async () => {
    const { maybeHoldMaxGenerateJobs, listHeldMaxJobs, clearHeldMaxJobs } =
      await import("./held-max-queue");
    const { saveSharedSettings, loadSettingsCache } = await import("../settings/cache");

    saveSharedSettings({
      ...loadSettingsCache().shared,
      holdMaxUntilIdle: false,
    });
    const skipped = await maybeHoldMaxGenerateJobs({
      profile: "max",
      jobs: [{ prompt: "scene", model: "qwen-image-2512", tool: "topics" }],
    });
    assert.equal(skipped.held, false);
    assert.equal(listHeldMaxJobs().length, 0);

    saveSharedSettings({
      ...loadSettingsCache().shared,
      holdMaxUntilIdle: true,
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ comfyui: { queuePending: 2, queueRunning: 0 } }),
        { status: 200 },
      )) as typeof fetch;
    try {
      const held = await maybeHoldMaxGenerateJobs({
        profile: "max",
        jobs: [
          { prompt: "scene a", model: "qwen-image-2512", tool: "topics" },
          { prompt: "scene b", model: "qwen-image-2512", tool: "topics" },
        ],
      });
      assert.equal(held.held, true);
      assert.equal(held.count, 2);
      assert.equal(listHeldMaxJobs().length, 2);
    } finally {
      globalThis.fetch = originalFetch;
      clearHeldMaxJobs();
      saveSharedSettings({
        ...loadSettingsCache().shared,
        holdMaxUntilIdle: false,
      });
    }
  });
  it("Clear held Undo merges the cleared jobs with the list as it is now (review 2026-12-18)", async () => {
    const {
      clearHeldMaxJobs,
      holdMaxGenerateJob,
      listHeldMaxJobs,
      mergeHeldMaxJobs,
      restoreClearedHeldMaxJobs,
    } = await import("./held-max-queue");
    const a = holdMaxGenerateJob({ prompt: "a", model: "m" });
    const b = holdMaxGenerateJob({ prompt: "b", model: "m" });
    assert.ok(a);
    assert.ok(b);
    const cleared = listHeldMaxJobs();
    clearHeldMaxJobs();
    assert.deepEqual(listHeldMaxJobs(), []);
    // A job held during the Undo window must survive the Undo.
    const c = holdMaxGenerateJob({ prompt: "c", model: "m" });
    assert.ok(c);
    assert.equal(restoreClearedHeldMaxJobs(cleared), "restored");
    assert.deepEqual(
      listHeldMaxJobs().map(job => job.id),
      [a.id, b.id, c.id]
    );
    // Undo twice: no duplicate ids.
    assert.equal(restoreClearedHeldMaxJobs(cleared), "restored");
    assert.deepEqual(
      listHeldMaxJobs().map(job => job.id),
      [a.id, b.id, c.id]
    );
    // Pure merge: empty current, overlap, and duplicates inside the snapshot.
    assert.deepEqual(mergeHeldMaxJobs([a, b], []).map(job => job.id), [a.id, b.id]);
    assert.deepEqual(mergeHeldMaxJobs([a, a, b], [b, c]).map(job => job.id), [a.id, b.id, c.id]);
    assert.deepEqual(mergeHeldMaxJobs([], [c]).map(job => job.id), [c.id]);
  });

  it("Clear held Undo refuses when the merged list would go over the limit, writing nothing", async () => {
    const {
      HELD_MAX_JOBS_LIMIT,
      clearHeldMaxJobs,
      holdMaxGenerateJob,
      listHeldMaxJobs,
      restoreClearedHeldMaxJobs,
    } = await import("./held-max-queue");
    holdMaxGenerateJob({ prompt: "old-1", model: "m" });
    holdMaxGenerateJob({ prompt: "old-2", model: "m" });
    const cleared = listHeldMaxJobs();
    clearHeldMaxJobs();
    for (let i = 0; i < HELD_MAX_JOBS_LIMIT - 1; i += 1) {
      holdMaxGenerateJob({ prompt: `new-${i}`, model: "m" });
    }
    const before = listHeldMaxJobs().map(job => job.id);
    assert.equal(before.length, HELD_MAX_JOBS_LIMIT - 1);
    assert.equal(restoreClearedHeldMaxJobs(cleared), "full");
    // Nothing dropped, nothing put back.
    assert.deepEqual(
      listHeldMaxJobs().map(job => job.id),
      before
    );
  });

  it("refuses a 41st job without dropping any of the 40 waiting jobs (#959)", async () => {
    const {
      HELD_MAX_JOBS_LIMIT,
      holdMaxGalleryEnhance,
      holdMaxGenerateJob,
      listHeldMaxJobs,
    } = await import("./held-max-queue");
    const { getSystemTrayMessages, clearSystemTrayMessages } = await import(
      "../app/system-tray-messages"
    );
    clearSystemTrayMessages();
    for (let i = 0; i < HELD_MAX_JOBS_LIMIT; i += 1) {
      assert.ok(holdMaxGenerateJob({ prompt: `job-${i}`, model: "m" }));
    }
    const before = listHeldMaxJobs().map(job => job.id);
    assert.equal(before.length, HELD_MAX_JOBS_LIMIT);

    // 41st generate job and gallery enhance job are both refused.
    assert.equal(holdMaxGenerateJob({ prompt: "job-41", model: "m" }), null);
    assert.equal(
      holdMaxGalleryEnhance({
        entry: { id: "entry-41", model: "m", tool: "generate" },
        kind: "upscale",
        qualityProfile: "max",
      }),
      null
    );
    assert.deepEqual(
      listHeldMaxJobs().map(job => job.id),
      before
    );
    const notices = getSystemTrayMessages();
    assert.ok(notices.some(n => /full/i.test(n.text) && /wasn’t added|wasn't added/i.test(n.text)));
  });

  it("replaceHeldMaxJobs keeps all jobs when a sync has more than the limit (#959)", async () => {
    const { HELD_MAX_JOBS_LIMIT, listHeldMaxJobs, replaceHeldMaxJobs } = await import(
      "./held-max-queue"
    );
    const synced = Array.from({ length: HELD_MAX_JOBS_LIMIT + 3 }, (_, i) => ({
      id: `sync-${i}`,
      createdAt: i,
      kind: "generate" as const,
      qualityProfile: "max" as const,
      label: `sync-${i}`,
      prompt: `prompt-${i}`,
      model: "m",
    }));
    replaceHeldMaxJobs(synced);
    assert.equal(listHeldMaxJobs().length, HELD_MAX_JOBS_LIMIT + 3);
    assert.equal(listHeldMaxJobs()[0]?.id, "sync-0");
  });

  it("reports dropped waiting jobs with a notice and flush status (#959)", async () => {
    const { heldMaxDroppedMessage, heldMaxFlushStatus, notifyHeldMaxDropped } = await import(
      "./held-max-queue"
    );
    const { getSystemTrayMessages, clearSystemTrayMessages } = await import(
      "../app/system-tray-messages"
    );
    clearSystemTrayMessages();
    assert.match(heldMaxDroppedMessage(1), /1 waiting job was removed because the Gallery entry/i);
    assert.match(heldMaxDroppedMessage(3), /3 waiting jobs were removed because the Gallery entry/i);
    assert.equal(heldMaxFlushStatus(0, 0), "No held Best jobs could be flushed yet.");
    assert.match(heldMaxFlushStatus(2, 1), /Flushed 2.*1 waiting job was removed/i);
    notifyHeldMaxDropped(2);
    const notices = getSystemTrayMessages();
    assert.ok(notices.some(n => /2 waiting jobs were removed/i.test(n.text)));
  });
});

describe("isRawHealthIdle (#1130)", () => {
  it("requires raw 0/0 counts and rejects missing counts or ok pool member without counts", async () => {
    const { isRawHealthIdle } = await import("./held-max-queue");
    assert.equal(isRawHealthIdle({ comfyui: { ok: true, queuePending: 0, queueRunning: 0 } }), true);
    assert.equal(isRawHealthIdle({ comfyui: { ok: true } }), false);
    assert.equal(isRawHealthIdle({ comfyui: { ok: true, queuePending: 0 } }), false);
    assert.equal(isRawHealthIdle({ comfyui: { ok: false, queuePending: 0, queueRunning: 0 } }), false);
    assert.equal(
      isRawHealthIdle({
        comfyui: { ok: true, queuePending: 0, queueRunning: 0 },
        comfyuiPool: { enabled: true, endpoints: [{ ok: true, queuePending: 0, queueRunning: 0 }, { ok: true }] },
      }),
      false
    );
    assert.equal(
      isRawHealthIdle({
        comfyui: { ok: true, queuePending: 0, queueRunning: 0 },
        comfyuiPool: { enabled: true, endpoints: [{ ok: true, queuePending: 0, queueRunning: 0 }] },
      }),
      true
    );
  });
});
