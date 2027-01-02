/**
 * From a Short's card to its Shot right after typing (#907): what is set on the Shot stays, and so
 * do the words. And Open as Shot and Render the short with the Short's script gone from the server
 * (#1161): one new script, also when the page made it while they asked. The real Short and Shot
 * hooks, the app's own watcher and the settings they save to.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { act, createElement, useEffect, useState } from "react";
import { DEFAULT_SCENE_TOOL_CACHE } from "../play/settings";
import { loadToolSettings } from "../settings/cache";
import { writeBrowserValue } from "../storage/browser-storage";
import {
  ada,
  bea,
  board,
  goneQuiet,
  visit,
  wait,
  withTheApp,
  writtenShort,
} from "./__tests__/cast-pick-test-helper";
import type { DaySlot } from "./planner";
import {
  SCENE_SCRIPTS_CHANGED_EVENT,
  SCENE_SCRIPTS_KEY,
} from "./scene-script-store";
import { loadSceneScriptStore } from "./scene-script-store-client";

type Engine = ReturnType<
  typeof import("../../hooks/useDayPlannerToolOrchestration").useDayPlannerToolOrchestration
>;
let hooks: {
  engine: typeof import("../../hooks/useDayPlannerToolOrchestration").useDayPlannerToolOrchestration;
  short: typeof import("../../components/day-planner/DayShort").useDayShort;
  open: typeof import("../../hooks/day-planner/useDayOpenAsScene").useDayOpenAsScene;
  shot: typeof import("../../hooks/day-planner/useScenePage").useScenePage;
};
let short: {
  vm: Engine;
  go: (render: boolean) => Promise<void>;
  open: (id: string) => Promise<void>;
};
let shot: { vm: Engine; page: ReturnType<typeof hooks.shot> };
let said: string | null = null;
const say = (text: string | null) => void (said = text);

function ShortPage() {
  const vm = hooks.engine("day");
  const { character, toolSettings, slots, stills } = vm;
  const day = { character, toolSettings, slots, stills };
  const view = hooks.short({ ...day, updateDay: vm.updateToolSettings });
  const open = hooks.open({ ...day, setError: say });
  useEffect(() => {
    short = { vm, go: view.go, open: open as never };
    if (view.error) say(view.error);
  });
  return null;
}

function ShotPage() {
  const vm = hooks.engine("scene");
  const page = hooks.shot(vm);
  useEffect(() => {
    shot = { vm, page };
  });
  return null;
}

/** The app's pages in one root: the next one is drawn as the last one goes, as in the app. */
let goTo: (page: "short" | "shot") => Promise<void>;
function Pages() {
  const [page, setPage] = useState<"short" | "shot">("short");
  useEffect(() => {
    goTo = async (to) => {
      await act(async () => setPage(to));
      await wait();
    };
  }, []);
  return createElement(page === "short" ? ShortPage : ShotPage);
}

const scenes = () =>
  loadToolSettings("scene", DEFAULT_SCENE_TOOL_CACHE).scenes!;
const saved = () =>
  scenes().find(
    (scene) => scene.castId === bea && scene.fromDaySlot === "morning",
  )!;
const only = (slot: DaySlot | undefined, like: Partial<DaySlot>) =>
  Object.fromEntries(
    Object.keys(like).map((key) => [key, slot?.[key as keyof DaySlot]]),
  );
const card = () => short.vm.slots.find((slot) => slot.id === "morning")!;
const typeWords = (sceneHints: string) =>
  act(async () => short.vm.updateSlot("morning", { sceneHints }));

async function onShort() {
  await writtenShort(ada);
  await writtenShort(bea);
  await visit(createElement(Pages));
  await goneQuiet();
  said = null;
}

const WAYS = {
  "Open as Shot": async () => {
    await act(async () => short.open("morning"));
    await goTo("shot");
  },
  "the menu": () => goTo("shot"),
};
const SET_THERE: Record<string, Partial<DaySlot>> = {
  "a pose": { poseLayout: "selfie" },
  "a camera": { poseCamera: { shot: "head" } as DaySlot["poseCamera"] },
  "the clothes": { wardrobeId: "dress" },
  "the place": { location: "attic" },
};

describe("from a Short’s card to its Shot, and back", () => {
  withTheApp();
  before(async () => {
    hooks = {
      engine: (await import("../../hooks/useDayPlannerToolOrchestration"))
        .useDayPlannerToolOrchestration,
      short: (await import("../../components/day-planner/DayShort"))
        .useDayShort,
      open: (await import("../../hooks/day-planner/useDayOpenAsScene"))
        .useDayOpenAsScene,
      shot: (await import("../../hooks/day-planner/useScenePage")).useScenePage,
    };
  });

  for (const [way, go] of Object.entries(WAYS))
    for (const [what, there] of Object.entries(SET_THERE))
      // Short puts an edit into its Shot after 250 ms by itself: 500 ms is the control.
      for (const pause of what === "a pose" ? [100, 500] : [100])
        it(`words typed, its Shot opened by ${way} ${pause} ms later, ${what} set there: both stay`, async () => {
          await onShort();
          await typeWords("bea walks");
          await wait(pause);
          await go();
          if (shot.page.active?.id !== saved().id)
            await act(async () => shot.page.openScene(saved().id));
          await act(async () =>
            shot.vm.updateSlot(shot.vm.slots[0]!.id, there),
          );
          await wait(100);
          assert.deepEqual(only(saved().slot, there), there, "on the Shot");
          await wait(4000);
          const all = { sceneHints: "bea walks", ...there };
          assert.deepEqual(only(saved().slot, there), there, "4 s later");
          await goTo("short");
          await wait(3000);
          assert.deepEqual(
            only(saved().slot, all),
            all,
            "on the Shot, Short open again",
          );
          assert.deepEqual(only(card(), all), all, "on its card");
          assert.equal(saved().pendingEdit, undefined, "nothing to choose");
          const source = loadSceneScriptStore().scripts.find(
            (entry) => entry.id === board().shortLink!.scriptId,
          )!.source;
          assert.equal(source.includes("bea walks"), true, "in the script");
        });

  // Open as Shot has put the card into its Shot: whatever is changed there next is newer.
  const AFTER: Record<string, [Partial<DaySlot>, number]> = {
    "other words typed there": [{ sceneHints: "bea sleeps" }, 4000],
    "a pose set there, back on Short at once": [{ poseLayout: "selfie" }, 600],
  };
  for (const [what, [there, pause]] of Object.entries(AFTER))
    it(`words typed, Open as Shot, ${what}: it stays`, async () => {
      await onShort();
      await typeWords("bea walks");
      await wait(100);
      await WAYS["Open as Shot"]();
      await act(async () => shot.vm.updateSlot(shot.vm.slots[0]!.id, there));
      await wait(pause);
      await goTo("short");
      await wait(4000);
      const all = { sceneHints: "bea walks", ...there };
      assert.deepEqual(only(saved().slot, all), all, "on the Shot");
      assert.deepEqual(only(card(), all), all, "on its card");
    });

  // Short had put the first value into the Shot itself: that isn't a change made there.
  const PUT_BACK: Record<string, [Partial<DaySlot>, (was: DaySlot) => Partial<DaySlot>]> = {
    'a pose': [{ poseLayout: 'cook' }, was => ({ poseLayout: was.poseLayout })],
    'a place': [{ location: 'pier' }, was => ({ location: was.location })],
  };
  for (const [what, [first, back]] of Object.entries(PUT_BACK))
    it(`${what} changed, put back 500 ms later with new words, the menu 100 ms later: it stays put back`, async () => {
      await onShort();
      const was = back(card());
      await act(async () => short.vm.updateSlot('morning', first));
      await wait(500);
      assert.deepEqual(only(saved().slot, first), first, 'Short put it into the Shot');
      await act(async () => short.vm.updateSlot('morning', { ...was, sceneHints: 'bea walks' }));
      await wait(100);
      await goTo('shot');
      await wait(4000);
      const all = { ...was, sceneHints: 'bea walks' };
      assert.deepEqual(only(saved().slot, all), all, 'on the Shot');
      await goTo('short');
      await wait(3000);
      assert.deepEqual(only(saved().slot, all), all, 'on the Shot, Short open again');
      assert.deepEqual(only(card(), all), all, 'on its card');
    });

  const scriptsOfBea = () =>
    loadSceneScriptStore().scripts.filter((entry) => entry.castId === bea);
  const PRESS: Record<string, () => Promise<void>> = {
    "Open as Shot": () => short.open("morning"),
    "Render the short": () => short.go(true),
    "These moments as a script": () => short.go(false),
  };
  for (const [what, press] of Object.entries(PRESS))
    for (const meanwhile of [true, false])
      it(`${what}, the script gone from the server, ${meanwhile ? "the page makes a new one while it asks" : "nothing made meanwhile (control)"}: one new script`, async () => {
        await onShort();
        // Render the short puts its run in the address.
        Object.assign(window, { history: { state: null, replaceState() {} } });
        const { scriptId } = board().shortLink!;
        const store = loadSceneScriptStore();
        // Not in this browser, and not noted as deleted here.
        await act(async () => {
          writeBrowserValue(SCENE_SCRIPTS_KEY, {
            ...store,
            scripts: store.scripts.filter((entry) => entry.id !== scriptId),
          });
          window.dispatchEvent(new Event(SCENE_SCRIPTS_CHANGED_EVENT));
        });
        const real = globalThis.fetch;
        let answer = () => {};
        let asked = 0;
        globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
          const url = new URL(String(input), "http://localhost");
          // The press asks first; the page's own question is answered at once.
          if (
            url.pathname === "/api/scene-scripts" &&
            url.searchParams.get("id") &&
            !asked++
          )
            await new Promise<void>((done) => void (answer = done));
          return real(input, init);
        }) as typeof fetch;
        try {
          await typeWords("bea walks");
          let pressed = Promise.resolve();
          await act(async () => void (pressed = press()));
          assert.equal(asked, 1, "it asks the server");
          if (meanwhile) {
            await wait(4500);
            assert.equal(scriptsOfBea().length, 1, "the page made one");
          }
          await act(async () => {
            answer();
            await pressed;
          });
          await wait(4000);
        } finally {
          globalThis.fetch = real;
        }
        assert.equal(said, null);
        assert.equal(scriptsOfBea().length, 1, "one script");
        assert.equal(
          board().shortLink?.scriptId,
          scriptsOfBea()[0]!.id,
          "the Short is linked to it",
        );
        assert.equal(
          scriptsOfBea()[0]!.source.includes("bea walks"),
          true,
          "with the last words",
        );
      });
});
