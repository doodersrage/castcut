import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { NSFW_GENERATOR_ENV_CLIENT, NSFW_GENERATOR_ENV_SERVER } from './nsfw-generator-env';
import { fetchNsfwGeneratorStatus } from './nsfw-generator-nav';

const healthWith = (value: string) => ({
  serverEnv: { groups: [{ fields: [{ key: NSFW_GENERATOR_ENV_SERVER, value }] }] },
});
const answer = (body: unknown, status = 200) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchNsfwGeneratorStatus: Adult as the server says it, or not known', () => {
  const originalServer = process.env[NSFW_GENERATOR_ENV_SERVER];
  const originalClient = process.env[NSFW_GENERATOR_ENV_CLIENT];
  beforeEach(() => {
    // The page's view: neither flag in its own env.
    delete process.env[NSFW_GENERATOR_ENV_SERVER];
    delete process.env[NSFW_GENERATOR_ENV_CLIENT];
  });
  afterEach(() => {
    if (originalServer === undefined) delete process.env[NSFW_GENERATOR_ENV_SERVER];
    else process.env[NSFW_GENERATOR_ENV_SERVER] = originalServer;
    if (originalClient === undefined) delete process.env[NSFW_GENERATOR_ENV_CLIENT];
    else process.env[NSFW_GENERATOR_ENV_CLIENT] = originalClient;
  });

  it('on and off, read from the health answer', async () => {
    assert.deepEqual(await fetchNsfwGeneratorStatus(answer(healthWith('true'))), {
      enabled: true,
      checked: true,
    });
    assert.deepEqual(await fetchNsfwGeneratorStatus(answer(healthWith('false'))), {
      enabled: false,
      checked: true,
    });
  });

  it('a failed, non-OK or signed-out answer is not known, not off', async () => {
    const unknown = { enabled: false, checked: false };
    assert.deepEqual(
      await fetchNsfwGeneratorStatus(async () => {
        throw new TypeError('Failed to fetch');
      }),
      unknown
    );
    assert.deepEqual(await fetchNsfwGeneratorStatus(answer({ error: 'Bad gateway' }, 502)), unknown);
    // Health signed out (login on): no env summary.
    assert.deepEqual(
      await fetchNsfwGeneratorStatus(answer({ comfyui: { ok: true }, auth: { enabled: true } })),
      unknown
    );
  });
});
