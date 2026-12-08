#!/usr/bin/env node
/**
 * A local e2e run must never reach a real ComfyUI (2026-12-08: specs put
 * comfyUrl=http://127.0.0.1:8188 in links, and the test server fetched from the user's own
 * ComfyUI). playwright.config.ts runs this before it starts the test server, with the ComfyUI
 * addresses that server will use (COMFYUI_API_URL after .env.local, COMFYUI_POOL); global-setup
 * runs it again with the addresses a reused server reports. An address that is not a stand-in's
 * (loopback, on one of the stand-in ports below) and that accepts a TCP connection within a
 * second is a real ComfyUI: the run refuses to start. Nothing is sent to it but the connect.
 * CI is not checked (it has no ComfyUI).
 *
 * CLI: `node scripts/e2e-comfyui-guard.mjs` reads COMFYUI_API_URL / COMFY_PROMPT_API_URL /
 * COMFYUI_POOL from its environment; exit 1 with the reason on stderr when it refuses.
 */
import net from 'node:net';
import { fileURLToPath } from 'node:url';

/** The stand-ins' ports (playwright.config.ts): Luma, ComfyUI, the writer steps, narration. */
export const STAND_IN_PORTS = new Set([27941, 27942, 27943, 27944]);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** The ComfyUI addresses a test server started with `env` uses (as engine-addresses.ts reads them). */
export function testServerComfyAddresses(env) {
  const main =
    env.COMFYUI_API_URL?.trim() ||
    env.COMFY_PROMPT_API_URL?.trim()?.replace(/:\d+$/, ':8188') ||
    'http://127.0.0.1:8188';
  const pool = (env.COMFYUI_POOL ?? '')
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
  return [...new Set([main, ...pool])];
}

/** Host and port to connect to, or null when the address can't be read. */
export function addressTarget(raw) {
  try {
    const url = new URL(raw.includes('://') ? raw : `http://${raw}`);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return host && Number.isInteger(port) && port > 0 ? { host, port } : null;
  } catch {
    return null;
  }
}

/** A stand-in's address: loopback, on a stand-in port. */
export function isStandInAddress(raw, standInPorts = STAND_IN_PORTS) {
  const target = addressTarget(raw);
  return Boolean(target && LOOPBACK.has(target.host) && standInPorts.has(target.port));
}

/** Whether something accepts a TCP connection there within `timeoutMs` (nothing is sent). */
export function isReachable({ host, port }, timeoutMs = 1000) {
  return new Promise(resolve => {
    const socket = net.connect({ host: host === '::1' ? '::1' : host, port });
    const done = result => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * The addresses that would make the run reach a real ComfyUI: not a stand-in's, and reachable.
 * `reachable` is injectable for tests.
 */
export async function realComfyAddresses(addresses, options = {}) {
  const reachable = options.reachable ?? (target => isReachable(target, options.timeoutMs));
  const found = [];
  for (const address of addresses) {
    if (isStandInAddress(address, options.standInPorts)) continue;
    const target = addressTarget(address);
    if (!target) continue;
    if (await reachable(target)) found.push(address);
  }
  return found;
}

export function refusalMessage(found) {
  return (
    `Refusing to start the e2e run: its test server would use a real, reachable ComfyUI ` +
    `(${found.join(', ')}). Specs queue jobs and read files there. Leave COMFYUI_API_URL and ` +
    `COMFYUI_POOL unset for the run (the config then uses the stand-in, http://127.0.0.1:27942), ` +
    `or point them at a port where nothing listens. Shell variables win over .env.local.`
  );
}

async function main() {
  if (process.env.CI) return 0;
  const found = await realComfyAddresses(testServerComfyAddresses(process.env));
  if (found.length === 0) return 0;
  process.stderr.write(`${refusalMessage(found)}\n`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}
