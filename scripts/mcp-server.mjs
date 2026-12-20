#!/usr/bin/env node
/**
 * Local stdio MCP server for Castcut (zero runtime dependencies, Node >= 24).
 *
 * Environment variables:
 *   CASTCUT_MCP_TOKEN             Required scoped `mcp_` token created in Castcut.
 *   CASTCUT_URL                   Optional base URL (default: http://127.0.0.1:47832).
 *   CASTCUT_MCP_ALLOW_REMOTE_HTTP Set to "1" to allow non-loopback plain http:// (not recommended).
 */

import readline from 'node:readline';
import { DEFAULT_CASTCUT_URL, createMcpServer, redactToken } from './mcp-server-core.mjs';

const token = process.env.CASTCUT_MCP_TOKEN?.trim() ?? '';
const baseUrl = process.env.CASTCUT_URL?.trim() || DEFAULT_CASTCUT_URL;
const allowRemoteHttp = process.env.CASTCUT_MCP_ALLOW_REMOTE_HTTP === '1';

let server;
try {
  server = createMcpServer({ baseUrl, token, allowRemoteHttp });
} catch (error) {
  const message = error instanceof Error ? error.message : 'Failed to start Castcut MCP server.';
  process.stderr.write(`[castcut-mcp] ${redactToken(message, token)}\n`);
  process.exit(1);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

function writeFrame(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } });
    return;
  }
  void server
    .handleMessage(parsed)
    .then(reply => {
      if (reply !== null) {
        writeFrame(reply);
      }
    })
    .catch(error => {
      const message = error instanceof Error ? error.message : 'Internal error.';
      process.stderr.write(`[castcut-mcp] ${redactToken(message, token)}\n`);
      if (parsed?.id !== undefined && parsed?.id !== null) {
        writeFrame({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32603, message: 'Internal error.' },
        });
      }
    });
});
