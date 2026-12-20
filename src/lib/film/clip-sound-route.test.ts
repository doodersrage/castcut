/**
 * POST /api/film/clip-sound's input rules (#477 security review): signed in when sign-in is on,
 * at most 60 clips, only Castcut's own media addresses, and a bad entry id dropped while the
 * clip's address is still read. The read itself is a stand-in.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
let signIn = false;
let user: { id: string; enabled: boolean } | null = null;
mock.module('../auth/store', { namedExports: { isAuthEnabled: () => signIn } });
mock.module('../auth/access', { namedExports: { resolveRequestUser: () => user } });
const asked: Array<Array<{ key: string; url: string; entryId?: string }>> = [];
const askedAs: Array<string | null | undefined> = [];
mock.module('./clip-sound-server', {
  namedExports: {
    readClipSoundTracks: async (
      clips: Array<{ key: string; url: string; entryId?: string }>,
      context: { userId?: string | null }
    ) => {
      asked.push(clips);
      askedAs.push(context.userId);
      return Object.fromEntries(clips.map(clip => [clip.key, true]));
    },
  },
});

const post = async (body: unknown) => {
  const { POST } = await import('../../app/api/film/clip-sound/route');
  return POST(
    new Request('http://127.0.0.1/api/film/clip-sound', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
};
const view = (name: string) => `/api/comfyui/view?filename=${name}.mp4&type=output`;

describe('POST /api/film/clip-sound', () => {
  it('sign-in on and no user: 401, nothing read', async () => {
    signIn = true;
    user = null;
    asked.length = 0;
    const response = await post({ clips: [{ key: 'a', url: view('a') }] });
    assert.equal(response.status, 401);
    assert.equal(asked.length, 0);
    user = { id: 'u1', enabled: true };
    const ok = await post({ clips: [{ key: 'a', url: view('a') }] });
    assert.equal(ok.status, 200);
    assert.equal(askedAs.at(-1), 'u1', 'read as the signed-in user');
    signIn = false;
    user = null;
  });

  it('at most 60 clips; other addresses left out; a bad entry id dropped, its address read', async () => {
    asked.length = 0;
    const clips = Array.from({ length: 70 }, (_, i) => ({ key: `k${i}`, url: view(`c${i}`) }));
    clips[1] = { key: 'k1', url: 'https://example.com/a.mp4' };
    clips[2] = { key: 'k2', url: view('c2'), entryId: '../other-user/x' } as (typeof clips)[number];
    clips[3] = { key: 'k3', url: view('c3'), entryId: 'gallery-123' } as (typeof clips)[number];
    const response = await post({ clips });
    assert.equal(response.status, 200);
    const read = asked[0]!;
    assert.equal(read.length, 59, 'the first 60, less the remote one');
    assert.ok(!read.some(clip => clip.key === 'k1'));
    assert.ok(!read.some(clip => Number(clip.key.slice(1)) >= 60));
    assert.deepEqual(
      read.find(clip => clip.key === 'k2'),
      { key: 'k2', url: view('c2') },
      'the bad entry id dropped; the address still read'
    );
    assert.equal(read.find(clip => clip.key === 'k3')?.entryId, 'gallery-123');
    const json = (await response.json()) as { sound: Record<string, boolean | null> };
    assert.equal(json.sound.k1, undefined, 'a refused address is not answered (unknown)');
  });

  it('nothing readable: an empty answer, nothing read', async () => {
    asked.length = 0;
    const response = await post({ clips: [{ key: 'a', url: 'data:video/mp4;base64,AAAA' }] });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { sound: {} });
    assert.equal(asked.length, 0);
  });
});
