/**
 * #829 (Round 78 A): when a field is waiting for a suggestion or place photo and the person
 * changes the field or closes/switches the moment before the answer arrives, the stale answer is
 * NOT saved and an honest message is shown.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import * as React from 'react';

type Props = Record<string, unknown>;
type El = { type: unknown; key: string | null; props: Props };

let state: unknown[] = [];
let refs: Array<{ current: unknown }> = [];
let effects: Array<() => void | (() => void)> = [];
let si = 0;
let ri = 0;

mock.module('react', {
  namedExports: {
    ...React,
    useState(initial: unknown) {
      const idx = si++;
      const own = state;
      if (!(idx in own)) own[idx] = typeof initial === 'function' ? initial() : initial;
      return [
        own[idx],
        (next: unknown) => {
          own[idx] = typeof next === 'function' ? next(own[idx]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const idx = ri++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect(fn: () => void | (() => void)) {
      effects.push(fn);
    },
    useMemo: (make: () => unknown) => make(),
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
    useId: () => 'id',
  },
});

mock.module('@/lib/comfyui/image-upload', {
  namedExports: {
    uploadComfyInputImage: async () => ({ name: 'room.png' }),
  },
});

let releasePhoto!: () => void;
let photoGate: Promise<void> = Promise.resolve();
mock.module('@/lib/location/empty-photo-client', {
  namedExports: {
    emptyPlacePhoto: async () => {
      await photoGate;
      return { photo: 'room-empty.png', emptied: false, note: null };
    },
  },
});

mock.module('@/lib/location/records', {
  namedExports: {
    keepLocationPhoto: () => 'saved',
    locationFromSetting: (name: string, photo: string) => ({ id: 'loc-new', name, photo }),
    saveLocation: (loc: { id: string; name: string; photo: string }) => loc,
    sharedLocations: (locs: unknown[]) => locs,
    loadLocations: () => [],
    subscribeLocations: () => () => undefined,
  },
});

let releasePose!: () => void;
let poseGate: Promise<void> = Promise.resolve();
mock.module('@/lib/pose/library-import', {
  namedExports: {
    readPoseFromPhoto: async () => {
      await poseGate;
      return { width: 100, height: 100, people: [] };
    },
    savePhotoPoseToLibrary: () => ({ key: 'k' }),
  },
});

mock.module('@/lib/pose/photo-pose-fit', {
  namedExports: {
    fitPhotoPoseToHeadcount: (pose: unknown) => ({ pose, note: 'Pose read from photo.' }),
  },
});

mock.module('@/hooks/usePoseLibrary', {
  namedExports: {
    usePoseLibrary: () => [],
  },
});

mock.module('@/hooks/usePoseReferences', {
  namedExports: {
    usePoseReferences: () => [],
  },
});

function createInstance<P extends Props>(Component: (props: P) => unknown) {
  const myState: unknown[] = [];
  const myRefs: Array<{ current: unknown }> = [];
  const myCleanups: Array<() => void> = [];
  let mounted = true;
  let lastTree: unknown = null;
  function render(props: P) {
    state = myState;
    refs = myRefs;
    effects = [];
    si = 0;
    ri = 0;
    lastTree = Component(props);
    for (const fn of effects) {
      const cleanup = fn();
      if (typeof cleanup === 'function') myCleanups.push(cleanup);
    }
    return lastTree;
  }
  function unmount() {
    mounted = false;
    while (myCleanups.length) myCleanups.pop()!();
  }
  return { render, unmount, isMounted: () => mounted, tree: () => lastTree };
}

function find(node: unknown, test: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, test);
      if (hit) return hit;
    }
    return undefined;
  }
  const el = node as El | null;
  if (!el?.props) return undefined;
  return test(el) ? el : find(el.props.children, test);
}

function allText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(allText).join(' ');
  const el = node as El;
  return el.props ? allText(el.props.children) : '';
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

let SpokenLineField: (props: Props) => unknown;
let NarrationField: (props: Props) => unknown;
let SettingPhotoField: (props: Props) => unknown;
let PosePreview: (props: Props) => unknown;

before(async () => {
  SpokenLineField = (await import('../SpokenLineField')).default as never;
  NarrationField = (await import('../NarrationField')).default as never;
  SettingPhotoField = (await import('./SettingPhotoField')).default as never;
  PosePreview = (await import('../pose/PosePreview')).default as never;
});

describe('#829 stale suggestion and place-photo guards', () => {
  it('SpokenLineField: line changed while suggesting keeps user line and shows message', async () => {
    const d = deferred<string>();
    const saved: string[] = [];
    const inst = createInstance(SpokenLineField);
    const props = (line: string) => ({
      line,
      onSave: (v: string) => saved.push(v),
      onSuggest: () => d.promise,
      testId: 'spoken-line',
    });
    const tree1 = inst.render(props('Original.'));
    const btn = find(tree1, el => el.props.testId === 'spoken-line-suggest');
    assert.ok(btn);
    (btn.props.onClick as () => void)();
    // User edits line while suggestion is in flight.
    inst.render(props('My edited line.'));
    d.resolve('Stale suggestion.');
    await new Promise(r => setTimeout(r, 10));
    const treeAfter = inst.render(props('My edited line.'));
    assert.deepEqual(saved, [], 'stale suggestion must not call onSave');
    assert.match(allText(treeAfter), /Line changed while writing — suggestion not used\./);
  });

  it('SpokenLineField: unmounting while suggesting never calls onSave', async () => {
    const d = deferred<string>();
    const saved: string[] = [];
    const inst = createInstance(SpokenLineField);
    const tree = inst.render({
      line: 'Original.',
      onSave: (v: string) => saved.push(v),
      onSuggest: () => d.promise,
      testId: 'spoken-line',
    });
    const btn = find(tree, el => el.props.testId === 'spoken-line-suggest');
    assert.ok(btn);
    (btn.props.onClick as () => void)();
    inst.unmount();
    d.resolve('Stale suggestion.');
    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(saved, []);
  });

  it('SpokenLineField: reply changed while suggesting keeps user reply and shows message', async () => {
    const d = deferred<string>();
    const saved: string[] = [];
    const inst = createInstance(SpokenLineField);
    const props = (reply: string) => ({
      line: 'Hello.',
      reply,
      onSave: () => undefined,
      onReplySave: (v: string) => saved.push(v),
      onSuggestReply: () => d.promise,
      testId: 'spoken-line',
    });
    const tree1 = inst.render(props('Old reply.'));
    const btn = find(tree1, el => el.props.testId === 'spoken-line-suggest-reply');
    assert.ok(btn);
    (btn.props.onClick as () => void)();
    inst.render(props('My edited reply.'));
    d.resolve('Stale reply.');
    await new Promise(r => setTimeout(r, 10));
    const treeAfter = inst.render(props('My edited reply.'));
    assert.deepEqual(saved, [], 'stale reply must not call onReplySave');
    assert.match(allText(treeAfter), /Reply changed while writing — suggestion not used\./);
  });

  it('NarrationField: narration changed while suggesting keeps user words and shows message', async () => {
    const d = deferred<string>();
    const saved: string[] = [];
    const inst = createInstance(NarrationField);
    const props = (value: string) => ({
      value,
      onSave: (v: string) => saved.push(v),
      onSuggest: () => d.promise,
      testId: 'day-slot-narration',
    });
    const tree1 = inst.render(props('Old narration.'));
    const btn = find(tree1, el => el.props.testId === 'day-slot-narration-suggest');
    assert.ok(btn);
    (btn.props.onClick as () => void)();
    inst.render(props('My edited narration.'));
    d.resolve('Stale narration.');
    await new Promise(r => setTimeout(r, 10));
    const treeAfter = inst.render(props('My edited narration.'));
    assert.deepEqual(saved, [], 'stale narration must not call onSave');
    assert.match(allText(treeAfter), /Narration changed while writing — suggestion not used\./);
  });

  it('SettingPhotoField: moment changed while adding place photo does not overwrite', async () => {
    photoGate = new Promise<void>(resolve => {
      releasePhoto = resolve;
    });
    const updated: Array<Record<string, unknown>> = [];
    const inst = createInstance(SettingPhotoField);
    const makeProps = (id: string) => ({
      slot: { id, location: 'Cafe' },
      updateSlot: (slotId: string, patch: Record<string, unknown>) =>
        updated.push({ slotId, ...patch }),
    });
    const tree1 = inst.render(makeProps('morning'));
    const input = find(tree1, el => el.props['data-testid'] === 'day-slot-setting-photo-input');
    assert.ok(input);
    (input.props.onChange as (e: { target: { files: File[] } }) => void)({
      target: { files: [new File(['png'], 'cafe.png', { type: 'image/png' })] },
    });
    // Switch to another moment while the place photo is being emptied.
    inst.render(makeProps('night'));
    releasePhoto();
    await new Promise(r => setTimeout(r, 20));
    const treeAfter = inst.render(makeProps('night'));
    assert.deepEqual(updated, [], 'stale place photo must not call updateSlot');
    assert.match(allText(treeAfter), /The moment changed while adding the photo — not applied\./);
  });

  it('SettingPhotoField: a setting typed while its photo is added stays', async () => {
    photoGate = new Promise<void>(resolve => {
      releasePhoto = resolve;
    });
    const updated: Array<Record<string, unknown>> = [];
    const inst = createInstance(SettingPhotoField);
    const makeProps = (location: string) => ({
      slot: { id: 'morning', location },
      updateSlot: (slotId: string, patch: Record<string, unknown>) =>
        updated.push({ slotId, ...patch }),
    });
    const tree1 = inst.render(makeProps(''));
    const input = find(tree1, el => el.props['data-testid'] === 'day-slot-setting-photo-input');
    assert.ok(input);
    (input.props.onChange as (e: { target: { files: File[] } }) => void)({
      target: { files: [new File(['png'], 'cafe.png', { type: 'image/png' })] },
    });
    // The setting is typed while the place photo is being emptied.
    inst.render(makeProps('a beach at dusk'));
    releasePhoto();
    await new Promise(r => setTimeout(r, 20));
    const treeAfter = inst.render(makeProps('a beach at dusk'));
    assert.deepEqual(updated, [], "the photo's name must not replace the typed setting");
    assert.match(allText(treeAfter), /The moment changed while adding the photo — not applied\./);
  });

  it('PosePreview: pose changed while reading photo keeps user pose and shows message', async () => {
    poseGate = new Promise<void>(resolve => {
      releasePose = resolve;
    });
    const changes: Array<Record<string, unknown>> = [];
    const inst = createInstance(PosePreview);
    const makeProps = (poseLayout: string) => ({
      sceneText: 'She stands by the window.',
      options: [],
      picks: { poseLayout },
      onChange: (patch: Record<string, unknown>) => changes.push(patch),
    });
    const tree1 = inst.render(makeProps('standing'));
    const input = find(tree1, el => el.props.type === 'file');
    assert.ok(input);
    (input.props.onChange as (e: { target: { files: File[]; value: string } }) => void)({
      target: { files: [new File(['png'], 'pose.png', { type: 'image/png' })], value: 'pose.png' },
    });
    // Wait for dynamic import to start awaiting readPoseFromPhoto
    await new Promise(r => setTimeout(r, 15));
    // User changes the pose while reading the photo.
    inst.render(makeProps('sitting'));
    releasePose();
    await new Promise(r => setTimeout(r, 20));
    const treeAfter = inst.render(makeProps('sitting'));
    assert.deepEqual(changes, [], 'stale pose photo must not call onChange');
    assert.match(allText(treeAfter), /The pose changed while reading the photo — not applied\./);
  });

  it('PosePreview: unmounting while reading photo never calls onChange', async () => {
    poseGate = new Promise<void>(resolve => {
      releasePose = resolve;
    });
    const changes: Array<Record<string, unknown>> = [];
    const inst = createInstance(PosePreview);
    const tree1 = inst.render({
      sceneText: 'She stands by the window.',
      options: [],
      picks: { poseLayout: 'standing' },
      onChange: (patch: Record<string, unknown>) => changes.push(patch),
    });
    const input = find(tree1, el => el.props.type === 'file');
    assert.ok(input);
    (input.props.onChange as (e: { target: { files: File[]; value: string } }) => void)({
      target: { files: [new File(['png'], 'pose.png', { type: 'image/png' })], value: 'pose.png' },
    });
    await new Promise(r => setTimeout(r, 15));
    inst.unmount();
    releasePose();
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(changes, [], 'unmounted PosePreview must not call onChange');
  });
});
