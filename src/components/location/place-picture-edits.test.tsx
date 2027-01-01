/**
 * A place's picture takes a while to render or upload. What was edited, deleted or changed
 * meanwhile stays: only the picture goes onto the place as it is stored then. The real handlers of
 * Locations and of a Short's card, with the render and the upload held open by the test.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import * as React from 'react';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';
import {
  deleteLocation,
  loadLocations,
  saveLocation,
  type LocationRecord,
} from '@/lib/location/records';

// Just enough state for a component called as a function: kept between calls, so what a handler
// sets is in the next tree.
let states: unknown[] = [];
let at = 0;
// What a component does when it is closed (its effects' cleanups).
let closing: Array<() => void> = [];
mock.module('react', {
  namedExports: {
    ...Object.fromEntries(Object.entries(React).filter(([key]) => key !== 'default')),
    useRef: (current: unknown) => ({ current }),
    useEffect: (effect: () => void | (() => void)) => {
      const close = effect();
      if (close) closing.push(close);
    },
    useState: (initial: unknown) => {
      const index = at++;
      if (!(index in states)) states[index] = initial;
      const set = (next: unknown) => {
        states[index] =
          typeof next === 'function' ? (next as (was: unknown) => unknown)(states[index]) : next;
      };
      return [states[index], set];
    },
  },
});
mock.module('@/components/location/useLocations', {
  namedExports: {
    useLocations: () => loadLocations(),
    useSharedLocations: (locations: LocationRecord[]) => locations,
  },
});

let finish: (name: string) => void = () => {};
const held = () => new Promise<string>(resolve => (finish = resolve));
mock.module('@/lib/location/picture-client', { namedExports: { renderEmptyPlace: held } });
mock.module('@/lib/comfyui/image-upload', {
  namedExports: { uploadComfyInputImage: async () => ({ name: await held() }) },
});
mock.module('@/lib/location/empty-photo-client', {
  namedExports: {
    emptyPlacePhoto: async ({ photo }: { photo: string }) => ({ photo, emptied: true }),
  },
});
const notices: string[] = [];
mock.module('@/lib/app/system-tray-messages', {
  namedExports: {
    pushSystemTrayMessage: ({ text, always }: { text: string; always?: boolean }) =>
      void (always && notices.push(text)),
    loadToastPreferenceEnabled: () => false,
    rememberToastPreference: () => undefined,
  },
});

mock.module('@/components/ui/ConfirmDialog', {
  namedExports: { confirmAction: async () => (await held()) === 'yes' },
});

type Props = Record<string, unknown> & { children?: React.ReactNode };
const all = (node: React.ReactNode): Props[] => {
  if (Array.isArray(node)) return node.flatMap(all);
  if (!React.isValidElement<Props>(node)) return [];
  return [node.props, ...all(node.props.children)];
};
const byId = (tree: React.ReactNode, id: string) => {
  const found = all(tree).find(props => props['data-testid'] === id || props.testId === id);
  assert.ok(found, `${id} is on the page`);
  return found;
};
const alerts = (tree: React.ReactNode) =>
  all(tree)
    .filter(props => props.role === 'alert')
    .map(props => props.children);

let LocationsSection: typeof import('./LocationsSection').default;
let SettingPhotoField: typeof import('../day-planner/SettingPhotoField').default;
before(async () => {
  LocationsSection = (await import('./LocationsSection')).default;
  SettingPhotoField = (await import('../day-planner/SettingPhotoField')).default;
});
const locationsPage = () => {
  at = 0;
  return LocationsSection({ scenes: [] });
};
const updateSlot = mock.fn();
const shortCard = () => {
  at = 0;
  return SettingPhotoField({
    slot: { id: 'morning', location: '', locationId: cafe.id },
    updateSlot,
  });
};
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const pick = (tree: React.ReactNode, id: string) =>
  (byId(tree, id).onChange as (event: unknown) => void)({
    target: { files: [new File(['x'], 'mine.png', { type: 'image/png' })] },
  });
const press = (tree: React.ReactNode, id: string) => (byId(tree, id).onClick as () => void)();

const cafe = { id: 'loc-cafe', name: 'Corner café', look: 'green tiled counter' };
const stored = () => loadLocations()[0];

beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
  });
  resetBrowserStorageCache();
  states = [];
  closing = [];
  notices.length = 0;
  updateSlot.mock.resetCalls();
  saveLocation(cafe);
});

const ways: Array<{ way: string; page: () => React.ReactNode; start: () => void; gone: RegExp }> = [
  {
    way: 'Make its picture',
    page: locationsPage,
    start: () => press(locationsPage(), 'location-picture-make'),
    gone: /^The picture wasn't kept: Corner café was deleted meanwhile\.$/,
  },
  {
    way: 'a photo added in Locations',
    page: locationsPage,
    start: () => pick(locationsPage(), 'location-photo-input'),
    gone: /^The picture wasn't kept: Corner café was deleted meanwhile\.$/,
  },
  {
    way: "a photo added on a Short's card",
    page: shortCard,
    start: () => pick(shortCard(), 'day-slot-setting-photo-input'),
    gone: /^The photo wasn't kept: Corner café was deleted meanwhile\.$/,
  },
];

for (const { way, page, start, gone } of ways) {
  describe(way, () => {
    it('goes onto the place', async () => {
      start();
      await settle();
      finish('new.png');
      await settle();
      assert.equal(stored()?.photo, 'new.png');
      assert.equal(stored()?.name, 'Corner café');
      assert.deepEqual([...notices, ...alerts(page())], []);
    });

    it('keeps the name, look, setting and other names edited meanwhile', async () => {
      start();
      await settle();
      const edits = { name: 'Harbour café', look: 'all white', aliases: ['harbour'] };
      saveLocation({ ...stored()!, ...edits, setting: 'EXT' });
      finish('new.png');
      await settle();
      const { name, look, aliases, setting, photo } = stored()!;
      assert.deepEqual({ name, look, aliases }, edits);
      assert.equal(setting, 'EXT');
      assert.equal(photo, 'new.png');
    });

    it('leaves a place deleted meanwhile deleted, and says so', async () => {
      start();
      await settle();
      deleteLocation(cafe.id, []);
      finish('new.png');
      await settle();
      assert.deepEqual(loadLocations(), []);
      const said = [...notices, ...alerts(page())];
      assert.equal(said.length, 1);
      assert.match(String(said[0]), gone);
      assert.equal(updateSlot.mock.callCount(), 0);
    });
  });
}

describe("a photo added on a Short's card that is closed meanwhile", () => {
  const addAndClose = async () => {
    pick(shortCard(), 'day-slot-setting-photo-input');
    await settle();
    closing.forEach(close => close());
  };

  it('still goes onto the place', async () => {
    await addAndClose();
    finish('new.png');
    await settle();
    assert.equal(stored()?.photo, 'new.png');
    assert.deepEqual(notices, []);
  });

  it('says so in a notice when the place was deleted', async () => {
    await addAndClose();
    deleteLocation(cafe.id, []);
    finish('new.png');
    await settle();
    assert.deepEqual(notices, ["The photo wasn't kept: Corner café was deleted meanwhile."]);
  });
});

it("a Short's card doesn't say what was done to a photo it couldn't keep", async () => {
  pick(shortCard(), 'day-slot-setting-photo-input');
  await settle();
  deleteLocation(cafe.id, []);
  finish('new.png');
  await settle();
  assert.ok(!all(shortCard()).some(props => props['data-testid'] === 'day-slot-setting-photo-note'));
});

it('Remove picture, with notices off: a place deleted while it asks stays deleted', async () => {
  saveLocation({ ...stored()!, photo: 'old.png' });
  press(locationsPage(), 'location-photo-remove');
  await settle();
  deleteLocation(cafe.id, []);
  finish('yes');
  await settle();
  assert.deepEqual(loadLocations(), []);
});

it('Remove picture, with notices off: takes the picture it asked about, not one since', async () => {
  for (const [since, left] of [
    ['old.png', undefined],
    ['new.png', 'new.png'],
  ]) {
    saveLocation({ ...stored()!, photo: 'old.png' });
    press(locationsPage(), 'location-photo-remove');
    await settle();
    saveLocation({ ...stored()!, photo: since });
    finish('yes');
    await settle();
    assert.equal(stored()?.photo, left);
  }
});

describe('a picture changed by hand meanwhile', () => {
  const again = async () => {
    saveLocation({ ...stored()!, photo: 'old.png' });
    press(locationsPage(), 'location-picture-again');
    await settle();
  };

  it('Make another replaces the picture it started from', async () => {
    await again();
    finish('new.png');
    await settle();
    assert.equal(stored()?.photo, 'new.png');
  });

  it('a photo added while it renders stays, and a line says so', async () => {
    await again();
    saveLocation({ ...stored()!, photo: 'mine.png' });
    finish('new.png');
    await settle();
    assert.equal(stored()?.photo, 'mine.png');
    assert.deepEqual(alerts(locationsPage()), [
      "The new picture wasn't kept: this place got another one meanwhile.",
    ]);
  });

  it('the old picture removed while it renders: the new one still arrives', async () => {
    await again();
    saveLocation({ ...stored()!, photo: undefined });
    finish('new.png');
    await settle();
    assert.equal(stored()?.photo, 'new.png');
    assert.deepEqual(alerts(locationsPage()), []);
  });

  it('a photo you pick goes on, also over a render that arrived while it uploaded', async () => {
    pick(locationsPage(), 'location-photo-input');
    await settle();
    saveLocation({ ...stored()!, photo: 'rendered.png' });
    finish('mine.png');
    await settle();
    assert.equal(stored()?.photo, 'mine.png');
  });
});
