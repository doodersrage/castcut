import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MCP_TOKEN_PREFIX,
  isMcpApiPath,
  isMcpTokenString,
  matchMcpRoute,
  normalizeMcpScopes,
} from './mcp-scopes';

describe('auth/mcp-scopes', () => {
  it('recognizes only non-empty strings starting with mcp_', () => {
    assert.equal(MCP_TOKEN_PREFIX, 'mcp_');
    assert.equal(isMcpTokenString('mcp_abc123'), true);
    assert.equal(isMcpTokenString('mcp_'), false);
    assert.equal(isMcpTokenString('pt_abc123'), false);
    assert.equal(isMcpTokenString(''), false);
    assert.equal(isMcpTokenString(null), false);
    assert.equal(isMcpTokenString(undefined), false);
  });

  it('normalizes, deduplicates, and drops unknown scopes', () => {
    assert.deepEqual(
      normalizeMcpScopes(['read:status', 'write:admin', 'read:status', 'read:gallery', 42, null]),
      ['read:status', 'read:gallery']
    );
    assert.deepEqual(normalizeMcpScopes('read:status'), []);
    assert.deepEqual(normalizeMcpScopes([]), []);
  });

  it('matches only explicit allowlisted read routes', () => {
    assert.equal(matchMcpRoute('GET', '/api/mcp/status')?.scope, 'read:status');
    assert.equal(matchMcpRoute('get', '/api/mcp/queue')?.scope, 'read:status');
    assert.equal(matchMcpRoute('GET', '/api/mcp/queue')?.feature, 'comfyui-api');
    assert.equal(matchMcpRoute('GET', '/api/mcp/runs')?.scope, 'read:runs');
    assert.equal(matchMcpRoute('GET', '/api/mcp/runs/run-123')?.scope, 'read:runs');
    assert.equal(matchMcpRoute('GET', '/api/mcp/gallery?q=cat')?.scope, 'read:gallery');
    assert.equal(matchMcpRoute('GET', '/api/mcp/gallery')?.feature, 'gallery');
    assert.equal(matchMcpRoute('POST', '/api/mcp/queue/still')?.scope, 'write:queue');
    assert.equal(matchMcpRoute('POST', '/api/mcp/queue/still')?.feature, 'comfyui-api');
    assert.equal(matchMcpRoute('POST', '/api/mcp/runs/run-1/action')?.scope, 'write:runs');
    assert.equal(matchMcpRoute('POST', '/api/mcp/gallery/recheck')?.scope, 'write:recheck');
    assert.equal(matchMcpRoute('POST', '/api/mcp/gallery/recheck')?.feature, 'gallery');
    assert.equal(matchMcpRoute('GET', '/api/mcp/gallery/g-1/media')?.scope, 'read:media');
    assert.equal(matchMcpRoute('GET', '/api/mcp/gallery/g-1/media')?.feature, 'gallery');

    // Denied by default
    assert.equal(matchMcpRoute('GET', '/api/mcp/tokens'), null);
    assert.equal(matchMcpRoute('POST', '/api/mcp/tokens'), null);
    assert.equal(matchMcpRoute('DELETE', '/api/mcp/tokens'), null);
    assert.equal(matchMcpRoute('POST', '/api/mcp/status'), null);
    assert.equal(matchMcpRoute('DELETE', '/api/mcp/runs/run-123'), null);
    assert.equal(matchMcpRoute('GET', '/api/mcp/runs/run-123/extra'), null);
    assert.equal(matchMcpRoute('GET', '/api/health'), null);
    assert.equal(matchMcpRoute('GET', '/api/storage'), null);
    assert.equal(matchMcpRoute('GET', '/api/settings/email'), null);
    assert.equal(matchMcpRoute('GET', '/api/auth/api-keys'), null);
  });

  it('detects MCP API paths', () => {
    assert.equal(isMcpApiPath('/api/mcp'), true);
    assert.equal(isMcpApiPath('/api/mcp/tokens'), true);
    assert.equal(isMcpApiPath('/api/mcp/status?x=1'), true);
    assert.equal(isMcpApiPath('/api/mcp2'), false);
    assert.equal(isMcpApiPath('/api/health'), false);
  });
});
