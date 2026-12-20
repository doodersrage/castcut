import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { postOwnRoute } from './own-call';
import { serverLoopbackOrigin } from './own-origin';

const SAVED = {
  PROMPT_API_URL: process.env.PROMPT_API_URL,
  PROMPT_API_TOKEN: process.env.PROMPT_API_TOKEN,
  PORT: process.env.PORT,
};

afterEach(() => {
  for (const [key, value] of Object.entries(SAVED)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

type Call = { url: string; init: RequestInit };

function recorder(status = 200) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('{}', { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("the server's calls to its own routes", () => {
  it('send the token to a loopback address, never a public PROMPT_API_URL, and follow no redirect', async () => {
    process.env.PROMPT_API_URL = 'https://castcut.example.com';
    process.env.PROMPT_API_TOKEN = 'operator-token-123';
    process.env.PORT = '47999';
    const { calls, fetchImpl } = recorder();
    await postOwnRoute('/api/scheduled-batch/run', { gated: true }, fetchImpl);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'http://127.0.0.1:47999/api/scheduled-batch/run');
    assert.equal(calls[0]!.init.redirect, 'error');
    assert.equal(
      (calls[0]!.init.headers as Record<string, string>).Authorization,
      'Bearer operator-token-123'
    );
  });

  it('keep a loopback PROMPT_API_URL as it is', () => {
    process.env.PROMPT_API_URL = 'http://localhost:4000/app';
    assert.equal(serverLoopbackOrigin(), 'http://localhost:4000');
    process.env.PROMPT_API_URL = 'http://[::1]:4001';
    assert.equal(serverLoopbackOrigin(), 'http://[::1]:4001');
    process.env.PROMPT_API_URL = 'http://192.168.1.5:4002';
    delete process.env.PORT;
    assert.equal(serverLoopbackOrigin(), 'http://127.0.0.1:47832');
  });

  it('refuse a path that is not this server’s', async () => {
    const { calls, fetchImpl } = recorder();
    await assert.rejects(postOwnRoute('//evil.example/x', undefined, fetchImpl));
    await assert.rejects(postOwnRoute('https://evil.example/x', undefined, fetchImpl));
    assert.equal(calls.length, 0);
  });

  it('fail on a refusal, naming the status', async () => {
    delete process.env.PROMPT_API_TOKEN;
    const { fetchImpl } = recorder(401);
    await assert.rejects(postOwnRoute('/api/maintenance/run', undefined, fetchImpl), /\(401\)/);
  });
});
