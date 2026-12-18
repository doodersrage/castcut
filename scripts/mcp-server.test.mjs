import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MCP_PROTOCOL_VERSION,
  MCP_TOOLS,
  createMcpServer,
  validateCastcutUrl,
} from './mcp-server-core.mjs';

describe('scripts/mcp-server-core', () => {
  it('allows loopback http and remote https, refuses remote plaintext http by default', () => {
    assert.equal(validateCastcutUrl('http://127.0.0.1:47832/'), 'http://127.0.0.1:47832');
    assert.equal(validateCastcutUrl('http://localhost:47832'), 'http://localhost:47832');
    assert.equal(validateCastcutUrl('http://[::1]:47832'), 'http://[::1]:47832');
    assert.equal(validateCastcutUrl('https://castcut.example.com'), 'https://castcut.example.com');
    assert.throws(() => validateCastcutUrl('http://192.168.1.50:47832'));
    assert.equal(
      validateCastcutUrl('http://192.168.1.50:47832', true),
      'http://192.168.1.50:47832'
    );
    assert.throws(() => validateCastcutUrl('http://user:pass@127.0.0.1:47832'));
  });

  it('requires a scoped mcp_ token', () => {
    assert.throws(() => createMcpServer({ baseUrl: 'http://127.0.0.1:47832', token: '' }));
    assert.throws(() => createMcpServer({ baseUrl: 'http://127.0.0.1:47832', token: 'pt_abc' }));
  });

  it('handles initialize, ping, notifications, tools/list, and tools/call without leaking token', async () => {
    const secretToken = 'mcp_super_secret_test_token_999';
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url, auth: init.headers.Authorization });
      if (url.endsWith('/api/mcp/status')) {
        return new Response(JSON.stringify({ ok: true, jobs: [] }), { status: 200 });
      }
      if (url.includes('/api/mcp/runs/r-1')) {
        return new Response(
          JSON.stringify({
            run: { id: 'r-1', label: 'Demo' },
            whatItDid: { total: 1, truncated: false, entries: [{ at: 1, event: 'done' }] },
          }),
          { status: 200 }
        );
      }
      throw new Error(`boom with ${secretToken}`);
    };

    const server = createMcpServer({
      baseUrl: 'http://127.0.0.1:47832',
      token: secretToken,
      fetchImpl,
    });

    const initReply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert.equal(initReply.result.protocolVersion, MCP_PROTOCOL_VERSION);

    const notifReply = await server.handleMessage({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    assert.equal(notifReply, null);

    const pingReply = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(pingReply.result, {});

    const listReply = await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.equal(listReply.result.tools.length, MCP_TOOLS.length);
    const readCount = listReply.result.tools.filter(t => t.annotations.readOnlyHint).length;
    const writeCount = listReply.result.tools.filter(t => !t.annotations.readOnlyHint).length;
    assert.equal(readCount, 7);
    assert.equal(writeCount, 3);

    const statusReply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'castcut_status', arguments: {} },
    });
    assert.equal(statusReply.result.isError, undefined);
    assert.equal(seen[0].auth, `Bearer ${secretToken}`);

    const logReply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'castcut_what_it_did', arguments: { id: 'r-1', limit: 10 } },
    });
    const parsedLog = JSON.parse(logReply.result.content[0].text);
    assert.equal(parsedLog.runId, 'r-1');
    assert.equal(parsedLog.whatItDid.total, 1);

    const errReply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'castcut_queue', arguments: {} },
    });
    assert.equal(errReply.result.isError, true);
    assert.equal(errReply.result.content[0].text.includes(secretToken), false);
    assert.equal(errReply.result.content[0].text.includes('[redacted-token]'), true);
  });
  it('castcut_gallery_image says a picture is waiting for its check, in the route\'s words', async () => {
    const waiting =
      'This picture is waiting for the picture check. Try again in a few minutes. The picture check can’t run yet: Heal & ready shows what it needs.';
    const server = createMcpServer({
      baseUrl: 'http://127.0.0.1:47832',
      token: 'mcp_test_token_waiting',
      fetchImpl: async url => {
        assert.ok(url.includes('/api/mcp/gallery/g-old/media'));
        return new Response(JSON.stringify({ error: waiting, pictureCheckWaiting: true }), {
          status: 409,
          headers: { 'content-type': 'application/json', 'retry-after': '600' },
        });
      },
    });
    const reply = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'castcut_gallery_image', arguments: { id: 'g-old' } },
    });
    assert.equal(reply.result.isError, true);
    assert.equal(reply.result.content[0].text, waiting);
    assert.equal(/\.(png|jpe?g|webp)|filename|subfolder/i.test(reply.result.content[0].text), false);
  });
});
