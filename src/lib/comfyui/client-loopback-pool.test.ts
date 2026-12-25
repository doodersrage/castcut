/**
 * #633: a loopback address is read as "the server's ComfyUI" when COMFYUI_API_URL is another
 * machine's. A loopback member of COMFYUI_POOL is a ComfyUI of its own: asked for by its address,
 * it is used, whoever's turn it is.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { getComfyUiBaseUrl } from './client';
import { resetComfyUiPoolStatsCacheForTests, setComfyUiPoolStatsCache } from './pool';

const LAN = 'http://192.168.1.50:8188';
const LOCAL = 'http://127.0.0.1:8189';
const KEYS = ['COMFYUI_API_URL', 'COMFYUI_ALLOW_CLIENT_URL', 'COMFYUI_POOL'] as const;
const saved = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));

/** What asking for `apiUrl` gives, several times over: each member's turn comes. */
const asked = (apiUrl: string) => [
  ...new Set(Array.from({ length: 6 }, () => getComfyUiBaseUrl({ apiUrl }))),
];

describe('a loopback address beside a server on another one', () => {
  beforeEach(() => {
    process.env.COMFYUI_API_URL = LAN;
    process.env.COMFYUI_ALLOW_CLIENT_URL = 'true';
    // Known, so no pick asks the members how they are; none scores, so they take turns.
    setComfyUiPoolStatsCache([
      { url: LAN, ok: false },
      { url: LOCAL, ok: false },
    ]);
  });
  afterEach(() => {
    resetComfyUiPoolStatsCacheForTests();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('a pool member: that member every time, by either name', () => {
    process.env.COMFYUI_POOL = `${LAN},${LOCAL}`;
    assert.deepEqual(asked(LOCAL), [LOCAL]);
    assert.deepEqual(asked('http://localhost:8189'), ['http://localhost:8189']);
    assert.deepEqual(asked(LAN), [LAN]);
  });

  it('not a member: still the server’s own', () => {
    assert.deepEqual(asked('http://127.0.0.1:8188'), [LAN]);
    process.env.COMFYUI_POOL = LAN;
    assert.deepEqual(asked('http://127.0.0.1:8188'), [LAN]);
  });
});
