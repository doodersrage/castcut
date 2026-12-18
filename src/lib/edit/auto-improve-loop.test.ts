import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { registerGalleryTakeSource } from "../gallery/take-marks";

describe("auto improve loop", () => {
  it("exports rating and favorite handlers", async () => {
    const mod = await import("./auto-improve-loop");
    assert.equal(typeof mod.runAutoImproveOnRating, "function");
    assert.equal(typeof mod.runAutoImproveOnFavorite, "function");
  });

  it("returns null for missing rating", async () => {
    const { runAutoImproveOnRating } = await import("./auto-improve-loop");
    assert.equal(await runAutoImproveOnRating({} as import("../gallery/comfyui-gallery.ts").ComfyGalleryEntry, undefined), null);
  });
});

describe("a film take's rating starts no auto-improve step (Gallery item 5, PR 2)", () => {
  afterEach(() => registerGalleryTakeSource(null));
  const take = {
    id: "entry-1",
    promptId: "take-1",
    prompt: "a cafe",
    model: "qwen-image-2512",
    images: [{ filename: "a.png", subfolder: "", type: "output" }],
    status: "completed",
  } as unknown as import("../gallery/comfyui-gallery.ts").ComfyGalleryEntry;

  it("1–5★ on a take: nothing (no Refine, no upscale, no re-seed, no mutations)", async () => {
    registerGalleryTakeSource({
      marks: () => new Map([["take-1", {}]]),
      rate: () => ({ written: 0 }),
    });
    const { runAutoImproveOnRating } = await import("./auto-improve-loop");
    for (const rating of [1, 2, 3, 4, 5] as const) {
      assert.equal(await runAutoImproveOnRating(take, rating), null, `${rating}★`);
    }
  });
});
