/**
 * Is ComfyUI reachable from other machines? Its own port serves any output file (/view) to anyone
 * who can reach it — no sign-in, no adult check: the app can't guard that port, only say so
 * (Settings → Overview → Heal & ready, docs/install.md). Nothing here changes ComfyUI.
 *
 *  - The configured ComfyUI URL is not a loopback address (another machine, a LAN address,
 *    host.docker.internal): the app itself reaches it over the network, so others can too.
 *  - It is loopback: try this machine's own network addresses on the same port — if ComfyUI
 *    answers there it listens on all interfaces (--listen 0.0.0.0) and the LAN can reach it
 *    (unless a firewall stops them; the warning says "can be fetched", not "is").
 *  - A one-word host (a Docker Compose service such as `comfyui`): reachable on the containers'
 *    network only unless its port is published — not warned about.
 */

import net from 'node:net';
import os from 'node:os';

export const COMFYUI_EXPOSED_WARNING =
  'ComfyUI is reachable from other machines: its files can be fetched without sign-in or checks. Start it with --listen 127.0.0.1 (or bind it to this machine) to close that.';

export type ComfyUiExposure =
  | { exposed: false; reason: 'loopback' | 'service' | 'unknown' }
  | { exposed: true; reason: 'remote-url' | 'lan-listen'; address: string };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** How the configured URL alone places ComfyUI ('probe': loopback — ask the LAN addresses). */
export function comfyUiExposureFromUrl(
  rawUrl: string
): ComfyUiExposure | { probe: true; port: number } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { exposed: false, reason: 'unknown' };
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  if (LOOPBACK.has(host) || host.startsWith('127.') || host.endsWith('.localhost')) {
    return { probe: true, port };
  }
  // A Docker Compose service name: its own network only, unless its port is published.
  if (!host.includes('.') && !host.includes(':')) return { exposed: false, reason: 'service' };
  return { exposed: true, reason: 'remote-url', address: `${host}:${port}` };
}

/** This machine's own non-loopback addresses (IPv4), where a LAN client would reach it. */
export function lanAddresses(
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()
): string[] {
  const found: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const item of list ?? []) {
      if (item.internal || item.family !== 'IPv4') continue;
      if (!found.includes(item.address)) found.push(item.address);
    }
  }
  return found;
}

/** Does something accept a connection at host:port (within `timeoutMs`)? */
export function canConnect(host: string, port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export type ComfyUiExposureDeps = {
  addresses?: () => string[];
  connect?: (host: string, port: number) => Promise<boolean>;
};

/** Is ComfyUI at `comfyUrl` reachable from other machines? Never throws. */
export async function detectComfyUiExposure(
  comfyUrl: string,
  deps: ComfyUiExposureDeps = {}
): Promise<ComfyUiExposure> {
  const fromUrl = comfyUiExposureFromUrl(comfyUrl);
  if (!('probe' in fromUrl)) return fromUrl;
  const connect = deps.connect ?? canConnect;
  let addresses: string[] = [];
  try {
    addresses = (deps.addresses ?? lanAddresses)();
  } catch {
    addresses = [];
  }
  for (const address of addresses.slice(0, 6)) {
    try {
      if (await connect(address, fromUrl.port)) {
        return { exposed: true, reason: 'lan-listen', address: `${address}:${fromUrl.port}` };
      }
    } catch {
      // next address
    }
  }
  return { exposed: false, reason: 'loopback' };
}

/** Kept a few minutes: the health check asks often. */
let cached: { url: string; at: number; value: ComfyUiExposure } | null = null;
const CACHE_MS = 5 * 60_000;

export async function comfyUiExposureCached(comfyUrl: string): Promise<ComfyUiExposure> {
  const now = Date.now();
  if (cached && cached.url === comfyUrl && now - cached.at < CACHE_MS) return cached.value;
  const value = await detectComfyUiExposure(comfyUrl);
  cached = { url: comfyUrl, at: now, value };
  return value;
}
