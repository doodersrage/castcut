/**
 * POST /api/film/sound-line-raises (Cut's monitor, sound-line-raise.ts): sign-in on and nobody
 * signed in is 401; more shots than SOUND_LINE_LEVELS_MAX_SHOTS, or none, is 400 — before any
 * clip is fetched. The signed-in user and sign-in itself are stand-ins.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

type User = { id: string; username: string; role: 'admin' | 'user'; enabled: boolean };
let asking: User | null = null;
let POST: typeof import('../../app/api/film/sound-line-raises/route').POST;
let SOUND_LINE_LEVELS_MAX_SHOTS: number;

before(async () => {
  const access = await import('../auth/access');
  const store = await import('../auth/store');
  mock.module('../auth/access', {
    namedExports: { ...access, resolveRequestUser: () => asking },
  });
  mock.module('../auth/store', {
    namedExports: { ...store, isAuthEnabled: () => true },
  });
  ({ POST } = await import('../../app/api/film/sound-line-raises/route'));
  ({ SOUND_LINE_LEVELS_MAX_SHOTS } = await import('./sound-line-raise'));
});
after(() => mock.reset());

const ask = (body: unknown) =>
  POST(
    new Request('http://app/api/film/sound-line-raises', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );

describe('POST /api/film/sound-line-raises', () => {
  const shot = { url: '/api/comfyui/view?filename=a.mp4', kind: 'clip', spoken: 'Mmm...' };

  it('is 401 with sign-in on and nobody signed in', async () => {
    asking = null;
    assert.equal((await ask({ shots: [shot] })).status, 401);
    asking = { id: 'off', username: 'gone', role: 'user', enabled: false };
    assert.equal((await ask({ shots: [shot] })).status, 401);
  });

  it(`is 400 over ${600} shots, or with none`, async () => {
    asking = { id: 'u1', username: 'ada', role: 'user', enabled: true };
    assert.equal(SOUND_LINE_LEVELS_MAX_SHOTS, 600);
    const many = Array.from({ length: SOUND_LINE_LEVELS_MAX_SHOTS + 1 }, () => shot);
    assert.equal((await ask({ shots: many })).status, 400);
    assert.equal((await ask({ shots: [] })).status, 400);
    assert.equal((await ask({})).status, 400);
  });
});
