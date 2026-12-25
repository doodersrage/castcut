/**
 * What Short writes to Scene's settings (settings-parity B2; the reviewer's decision 2026-12-22):
 * only a change you make. The real Short hooks, rendered once on the server: their setters are
 * called as the controls call them, and the stored settings are read back.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  SHORT_SCENE_SWITCH_KEYS,
  type ShortSceneSwitch,
} from '../../lib/day/short-scene-switches';
import { dayQualityChecksPatch, DAY_QUALITY_PRESETS } from '../../lib/day/quality-preset';
import { DEFAULT_SCENE_TOOL_CACHE } from '../../lib/play/settings';
import { loadToolSettings, saveToolSettings } from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';

mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/day',
    useSearchParams: () => new URLSearchParams(),
  },
});

type ShortHook = typeof import('../useDayPlannerToolOrchestration').useDayPlannerToolOrchestration;
type Short = ReturnType<ShortHook>;
let useShort: ShortHook;
let usePreset: typeof import('./useDayQualityPreset').useDayQualityPreset;

before(async () => {
  useShort = (await import('../useDayPlannerToolOrchestration')).useDayPlannerToolOrchestration;
  usePreset = (await import('./useDayQualityPreset')).useDayQualityPreset;
});

function installWindow() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      sessionStorage: { ...storage, getItem: () => null, setItem: () => undefined },
      location: { pathname: '/day', search: '', href: 'http://localhost/day' },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
  resetBrowserStorageCache();
}

/** Short's view model, and its Quality preset wired as the pages wire it. */
function openShort(): { vm: Short; setPreset: (next: 'fast' | 'balanced' | 'best') => void } {
  let out: ReturnType<typeof openShort> | null = null;
  function Probe() {
    const vm = useShort('day');
    const quality = usePreset({
      shared: vm.shared,
      updateShared: vm.updateShared,
      toolSettings: vm.toolSettings,
      updateToolSettings: vm.updateSwitchesByHand,
    });
    out = { vm, setPreset: quality.setPreset };
    return null;
  }
  renderToString(createElement(Probe));
  return out!;
}

const scene = () =>
  loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE) as unknown as Record<string, unknown>;

describe('Short writes Scene’s settings only for a change you make', () => {
  beforeEach(() => installWindow());

  const setters: Record<Exclude<ShortSceneSwitch, 'notes'>, (vm: Short, next: boolean) => void> = {
    identityBoost: (vm, next) => vm.setIdentityBoost(next),
    faceFinish: (vm, next) => vm.setFaceFinish(next),
    autoReviewStills: (vm, next) => vm.setAutoReviewStills(next),
    redoPoseMisses: (vm, next) => vm.setRedoPoseMisses(next),
    bestOfTwoHardPoses: (vm, next) => vm.setBestOfTwoHardPoses(next),
    bestEnginePerPose: (vm, next) => vm.setBestEnginePerPose(next),
    checkMarks: (vm, next) => vm.setCheckMarks(next),
    twoTakesIntimate: (vm, next) => vm.setTwoTakesIntimate(next),
    posePriority: (vm, next) => vm.setPosePriority(next),
    isolateSubject: (vm, next) => vm.setIsolateSubject(next),
    wideStills: (vm, next) => vm.setWideStills(next),
  };

  for (const [key, set] of Object.entries(setters)) {
    it(`${key}: its setter writes Scene’s settings and marks it chosen, on and off`, () => {
      for (const next of [false, true]) {
        installWindow();
        set(openShort().vm, next);
        assert.equal(scene()[key], next);
        assert.deepEqual(scene().shortSwitchesChosen, [key]);
      }
    });
  }

  it('notes: the notes field’s route writes them and marks them chosen', () => {
    openShort().vm.updateSwitchesByHand({ notes: 'typed on Short' });
    assert.equal(scene().notes, 'typed on Short');
    assert.deepEqual(scene().shortSwitchesChosen, ['notes']);
  });

  it('a Quality preset writes its six switches and marks them chosen', () => {
    openShort().setPreset('best');
    const six = dayQualityChecksPatch(DAY_QUALITY_PRESETS.best);
    for (const [key, value] of Object.entries(six)) assert.equal(scene()[key], value, key);
    assert.deepEqual(
      scene().shortSwitchesChosen,
      SHORT_SCENE_SWITCH_KEYS.filter(key => key in six)
    );
  });

  it('a plain save, whatever it holds, leaves Scene’s settings alone', () => {
    saveToolSettings('scene', { isolateSubject: false, notes: 'Scene’s own' } as never);
    const before = JSON.stringify(scene());
    const everySwitch = Object.fromEntries(
      SHORT_SCENE_SWITCH_KEYS.map(key => [key, key === 'notes' ? 'by itself' : true])
    );
    openShort().vm.updateToolSettings({ ...everySwitch, stills: [] });
    assert.equal(JSON.stringify(scene()), before);
  });
});
