/**
 * #922: opening scene (useRoleplayBioFlow) and picked-card scene (useRoleplaySceneFlow)
 * are noted in writtenHere while their still prompt is being written, so coming back to
 * Story doesn't call them interrupted; and every exit (done, failed, another Cast opened)
 * ends the note so nothing stays locked.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoleplayBio, RoleplayScene, RoleplayStoryBeat } from '../../lib/story/roleplay';
import { useRoleplayBioFlow } from '../useRoleplayBioFlow';
import { useRoleplaySceneFlow } from '../useRoleplaySceneFlow';
import { forgetStillsWrittenHereForTest, releaseInterruptedStoryWrites } from './story-beat-edit';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  forgetStillsWrittenHereForTest();
});

const BIO: RoleplayBio = {
  name: 'Mina',
  look: 'Short dark hair, green coat',
  personality: 'Calm and observant',
};

const SCENE: RoleplayScene = {
  id: 'scene-pick-1',
  title: 'At the pier',
  blurb: 'She walks out to the edge of the pier.',
  kind: 'plot',
} as RoleplayScene;

function mountSceneFlow(overrides?: {
  story?: RoleplayStoryBeat[];
  sessionId?: string;
  onUpdate?: (patch: Record<string, unknown>) => void;
  onError?: (err: string | null) => void;
}) {
  const storyRef = { current: overrides?.story ?? ([] as RoleplayStoryBeat[]) };
  const sessionRef = { current: overrides?.sessionId ?? 'session-a' };
  const errors: Array<string | null> = [];
  const updates: Array<Record<string, unknown>> = [];
  let flow!: ReturnType<typeof useRoleplaySceneFlow>;
  function Probe() {
    flow = useRoleplaySceneFlow({
      storyRef,
      toolSettings: { story: storyRef.current } as never,
      updateToolSettings: patch => {
        updates.push(patch as Record<string, unknown>);
        if (Array.isArray(patch.story)) storyRef.current = patch.story;
        overrides?.onUpdate?.(patch as Record<string, unknown>);
      },
      bio: BIO,
      rejectedScenesMemory: [],
      requestBody: action => ({ action }) as never,
      commitStill: async (data, beat, _bio, writingStory) => {
        const next = writingStory.map(b =>
          b.id === beat.id && b.at === beat.at
            ? { ...b, prompt: data.prompt, stillStatus: 'queued' as const }
            : b
        );
        storyRef.current = next;
        return next;
      },
      skipStillForClip: false,
      autoQueue: false,
      playAsResolved: 'text',
      hasReferenceImage: true,
      setError: err => {
        errors.push(err);
        overrides?.onError?.(err);
      },
      sessionRef,
    });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return { flow, storyRef, sessionRef, errors, updates };
}

function mountBioFlow(overrides?: {
  story?: RoleplayStoryBeat[];
  sessionId?: string;
  onUpdate?: (patch: Record<string, unknown>) => void;
  onError?: (err: string | null) => void;
}) {
  const storyRef = { current: overrides?.story ?? ([] as RoleplayStoryBeat[]) };
  const sessionRef = { current: overrides?.sessionId ?? 'session-a' };
  const errors: Array<string | null> = [];
  const updates: Array<Record<string, unknown>> = [];
  let flow!: ReturnType<typeof useRoleplayBioFlow>;
  function Probe() {
    flow = useRoleplayBioFlow({
      storyRef,
      updateToolSettings: patch => {
        updates.push(patch as Record<string, unknown>);
        if (Array.isArray(patch.story)) storyRef.current = patch.story;
        overrides?.onUpdate?.(patch as Record<string, unknown>);
      },
      requestBody: action => ({ action }) as never,
      commitStill: async (data, beat, _bio, writingStory) => {
        const next = writingStory.map(b =>
          b.id === beat.id && b.at === beat.at
            ? { ...b, prompt: data.prompt, stillStatus: 'queued' as const }
            : b
        );
        storyRef.current = next;
        return next;
      },
      skipStillForClip: false,
      autoQueue: false,
      playAsResolved: 'text',
      hasReferenceImage: true,
      setError: err => {
        errors.push(err);
        overrides?.onError?.(err);
      },
      setScenes: () => undefined,
      showHand: () => undefined,
      setOwnBibleOpen: () => undefined,
      sessionRef,
    });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return { flow, storyRef, sessionRef, errors, updates };
}

describe('useRoleplaySceneFlow still-written tracking (#922)', () => {
  it('1) start, leave, come back while still writing: not called interrupted', async () => {
    const promptReq = deferred<Response>();
    const scenesReq = deferred<Response>();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (body.action === 'prompt') return promptReq.promise;
      if (body.action === 'facts') return Response.json({ facts: '' });
      return scenesReq.promise;
    }) as typeof fetch;

    const { flow, storyRef } = mountSceneFlow();
    const run = flow.playScene(SCENE);
    const writingBeat = storyRef.current[0];
    assert.ok(writingBeat, 'beat appended immediately');
    assert.equal(writingBeat.stillStatus, 'writing');

    // Coming back to Story while the prompt is still in flight must NOT interrupt it.
    assert.equal(releaseInterruptedStoryWrites(storyRef.current, writingBeat.at + 1000), null);

    promptReq.resolve(Response.json({ prompt: 'A woman stands on the pier.' }));
    scenesReq.resolve(Response.json({ scenes: [] }));
    await run;
    // After finishing, the note is cleared so a stale writing copy isn't held locked.
    const released = releaseInterruptedStoryWrites([writingBeat], writingBeat.at + 1000);
    assert.equal(released?.[0]?.stillWriteInterrupted, true);
  });

  it('2) prompt request fails: Retry is available (beat removed / error set, note cleared)', async () => {
    globalThis.fetch = (async () =>
      Response.json({ error: 'LLM unavailable' }, { status: 500 })) as typeof fetch;

    const { flow, storyRef, errors } = mountSceneFlow();
    let capturedBeat: RoleplayStoryBeat | undefined;
    const origUpdate = storyRef;
    void origUpdate;
    await flow.playScene(SCENE);
    assert.equal(storyRef.current.length, 0, 'unwritten beat removed on failure');
    assert.ok(
      errors.some(e => typeof e === 'string' && e.length > 0),
      'error message shown'
    );
    // Re-checking with a beat that had the same scene id+at would be caught only if still locked;
    // check via the real updates array from a second mounted run that captures the beat.
    const second = mountSceneFlow();
    globalThis.fetch = (async () => {
      capturedBeat = second.storyRef.current[0];
      return Response.json({ error: 'LLM unavailable' }, { status: 500 });
    }) as typeof fetch;
    await second.flow.playScene(SCENE);
    assert.ok(capturedBeat);
    const released = releaseInterruptedStoryWrites([capturedBeat!], capturedBeat!.at + 1000);
    assert.equal(released?.[0]?.stillWriteInterrupted, true, 'note cleared after failure');
  });

  it('3) another Cast opened meanwhile: nothing stays locked once request settles', async () => {
    const promptReq = deferred<Response>();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (body.action === 'prompt') return promptReq.promise;
      return Response.json({ scenes: [], facts: '' });
    }) as typeof fetch;

    const { flow, storyRef, sessionRef } = mountSceneFlow({ sessionId: 'cast-a' });
    const run = flow.playScene(SCENE);
    const castABeat = storyRef.current[0];
    assert.ok(castABeat);

    // Switch to another Cast while Cast A's prompt is still in flight.
    sessionRef.current = 'cast-b';
    storyRef.current = [];

    promptReq.resolve(Response.json({ prompt: 'A woman stands on the pier.' }));
    await run;

    const released = releaseInterruptedStoryWrites([castABeat], castABeat.at + 1000);
    assert.equal(released?.[0]?.stillWriteInterrupted, true, 'nothing stays locked after switch');
  });
});

describe('useRoleplayBioFlow still-written tracking (#922)', () => {
  it('1) start, leave, come back while still writing: opening scene not called interrupted', async () => {
    const promptReq = deferred<Response>();
    const scenesReq = deferred<Response>();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (body.action === 'prompt') return promptReq.promise;
      return scenesReq.promise;
    }) as typeof fetch;

    const { flow, storyRef } = mountBioFlow();
    const run = flow.applyOwnBible(BIO);
    const introBeat = storyRef.current[0];
    assert.ok(introBeat, 'opening beat appended immediately');
    assert.equal(introBeat.stillStatus, 'writing');

    assert.equal(releaseInterruptedStoryWrites(storyRef.current, introBeat.at + 1000), null);

    promptReq.resolve(Response.json({ prompt: 'Mina steps onto the harbor.' }));
    scenesReq.resolve(Response.json({ scenes: [] }));
    await run;
    const released = releaseInterruptedStoryWrites([introBeat], introBeat.at + 1000);
    assert.equal(released?.[0]?.stillWriteInterrupted, true);
  });

  it('2) opening prompt fails: marked error (Retry available) and note cleared', async () => {
    globalThis.fetch = (async () =>
      Response.json({ error: 'LLM unavailable' }, { status: 500 })) as typeof fetch;

    const { flow, storyRef, errors } = mountBioFlow();
    await flow.applyOwnBible(BIO);
    const failedBeat = storyRef.current[0];
    assert.ok(failedBeat);
    assert.equal(failedBeat.stillStatus, 'error', 'opening beat marked error so Retry shows');
    assert.ok(errors.some(e => typeof e === 'string' && e.length > 0));

    const released = releaseInterruptedStoryWrites(
      [{ ...failedBeat, stillStatus: 'writing' }],
      failedBeat.at + 1000
    );
    assert.equal(released?.[0]?.stillWriteInterrupted, true, 'note cleared after failure');
  });

  it('3) another Cast opened meanwhile: nothing stays locked once request settles', async () => {
    const promptReq = deferred<Response>();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string };
      if (body.action === 'prompt') return promptReq.promise;
      return Response.json({ scenes: [] });
    }) as typeof fetch;

    const { flow, storyRef, sessionRef } = mountBioFlow({ sessionId: 'cast-a' });
    const run = flow.applyOwnBible(BIO);
    const introBeat = storyRef.current[0];
    assert.ok(introBeat);

    sessionRef.current = 'cast-b';
    storyRef.current = [];

    promptReq.resolve(Response.json({ prompt: 'Mina steps onto the harbor.' }));
    await run;

    const released = releaseInterruptedStoryWrites([introBeat], introBeat.at + 1000);
    assert.equal(released?.[0]?.stillWriteInterrupted, true, 'nothing stays locked after switch');
  });
});
