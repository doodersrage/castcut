import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GalleryLightboxPlaylist } from "./comfyui-gallery";

function playlist(overrides: Partial<GalleryLightboxPlaylist> = {}): GalleryLightboxPlaylist {
  return {
    slideKeys: ["a#0", "b#0", "c#0"],
    images: ["img1", "img2", "img3"],
    thumbImages: ["thumb1", "thumb2", "thumb3"],
    originalImages: ["orig1", "orig2", "orig3"],
    downloadUrls: ["dl1", "dl2", "dl3"],
    downloadFilenames: ["a.png", "b.png", "c.png"],
    titles: ["Title A", "Title B", "Title C"],
    mediaKinds: ["image", "image", "image"],
    ...overrides,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe("buildLightboxStateFromPlaylist", async () => {
  const { buildLightboxStateFromPlaylist } = await import("./lightbox-state");

  it("returns null for an empty playlist", () => {
    assert.equal(buildLightboxStateFromPlaylist(playlist({ images: [] }), 0), null);
  });

  it("builds state at the requested index, carrying every parallel array through", () => {
    const state = buildLightboxStateFromPlaylist(playlist(), 1);
    assert.equal(state?.index, 1);
    assert.equal(state?.title, "Title B");
    assert.deepEqual(state?.images, ["img1", "img2", "img3"]);
    assert.deepEqual(state?.thumbImages, ["thumb1", "thumb2", "thumb3"]);
    assert.deepEqual(state?.originalImages, ["orig1", "orig2", "orig3"]);
    assert.deepEqual(state?.downloadUrls, ["dl1", "dl2", "dl3"]);
    assert.deepEqual(state?.downloadFilenames, ["a.png", "b.png", "c.png"]);
    assert.deepEqual(state?.mediaKinds, ["image", "image", "image"]);
  });

  it("clamps a negative index up to 0", () => {
    const state = buildLightboxStateFromPlaylist(playlist(), -5);
    assert.equal(state?.index, 0);
    assert.equal(state?.title, "Title A");
  });

  it("clamps an out-of-range index down to the last slide", () => {
    const state = buildLightboxStateFromPlaylist(playlist(), 99);
    assert.equal(state?.index, 2);
    assert.equal(state?.title, "Title C");
  });
});

describe("followLightboxPicture", async () => {
  const { buildLightboxStateFromPlaylist, followLightboxPicture } = await import("./lightbox-state");
  const list = (...slideKeys: string[]) =>
    playlist({
      slideKeys,
      images: slideKeys.map(key => `${key}.png`),
      titles: slideKeys.map(key => `Title ${key}`),
    });
  const openOn = (keys: string[], index: number) => buildLightboxStateFromPlaylist(list(...keys), index)!;
  const shown = (state: ReturnType<typeof followLightboxPicture>) => state && state.slideKeys?.[state.index];
  const untouched = { ownAction: null, inGallery: () => true };

  it("stays on its picture when a newer one lands ahead of it", () => {
    // By place, the viewer showed the new picture, and a rating went on it (2026-11-29).
    const next = followLightboxPicture(openOn(["a#0", "b#0"], 0), list("new#0", "a#0", "b#0"), untouched);
    assert.equal(shown(next), "a#0");
    assert.equal(next?.index, 1);
    assert.equal(next?.title, "Title a#0");
  });

  it("stays on the same one of an entry's pictures", () => {
    const next = followLightboxPicture(openOn(["a#0", "a#1"], 1), list("new#0", "a#0", "a#1"), untouched);
    assert.equal(shown(next), "a#1");
    // That one is gone, its entry isn't.
    assert.equal(shown(followLightboxPicture(openOn(["a#0", "a#1"], 1), list("b#0", "a#0"), untouched)), "a#0");
  });

  it("closes when its picture goes away by itself (a sync, a filter)", () => {
    const open = openOn(["a#0", "b#0"], 0);
    assert.equal(followLightboxPicture(open, list("b#0"), untouched), null);
    assert.equal(
      followLightboxPicture(open, list("b#0"), { ownAction: null, inGallery: () => false }),
      null
    );
    assert.equal(followLightboxPicture(open, list(), untouched), null);
    // Another picture was the one acted on.
    assert.equal(
      followLightboxPicture(open, list("b#0"), {
        ownAction: { entryId: "b", kind: "removed" },
        inGallery: () => true,
      }),
      null
    );
  });

  it("goes on to the next picture when the player removed it, else the one before", () => {
    const own = { ownAction: { entryId: "b", kind: "removed" } as const, inGallery: () => false };
    const keys = ["a#0", "b#0", "b#1", "c#0"];
    assert.equal(shown(followLightboxPicture(openOn(keys, 1), list("new#0", "a#0", "c#0"), own)), "c#0");
    assert.equal(shown(followLightboxPicture(openOn(["a#0", "b#0"], 1), list("new#0", "a#0"), own)), "a#0");
  });

  it("goes on when the player rated it out of the filter, but closes if it was then deleted elsewhere", () => {
    const open = openOn(["a#0", "b#0"], 0);
    const ownAction = { entryId: "a", kind: "changed" } as const;
    assert.equal(
      shown(followLightboxPicture(open, list("b#0"), { ownAction, inGallery: () => true })),
      "b#0"
    );
    assert.equal(
      followLightboxPicture(open, list("b#0"), { ownAction, inGallery: () => false }),
      null
    );
    // Show parent: a list with nothing of the old one.
    assert.equal(
      shown(followLightboxPicture(open, list("parent#0"), { ownAction, inGallery: () => true })),
      "parent#0"
    );
  });
});
