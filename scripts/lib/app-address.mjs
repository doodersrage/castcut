/**
 * Which running app a dev script talks to. Port 47832 on this machine is the owner's own app, with
 * their real data: a script that defaults to it, or is pointed at it by an .env.local, can write
 * demo data or test calls into it. So:
 *   - the address must be given (a flag, or the variable the script names) — there is no default;
 *   - a script that writes (POSTs) refuses this machine's 47832 always;
 *   - a read-only script refuses it unless `--allow-live-app` is passed.
 *
 * Plain JavaScript so .mjs and .mts scripts can both import it.
 */

export const LIVE_APP_PORT = '47832';
export const ALLOW_LIVE_APP_FLAG = '--allow-live-app';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0', '']);

/**
 * Is `url` this machine's app on its usual port (the owner's live app)?
 * @param {string} url
 */
export function isLiveAppAddress(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  return port === LIVE_APP_PORT && (LOOPBACK.has(host) || host.startsWith('127.'));
}

/**
 * The app address a script may use: `{ ok: true, url }` (no trailing slash), or `{ ok: false,
 * reason }`. `value`: the address as given (undefined when none was). `writes`: the script POSTs
 * (never the live app). `allowLive`: `--allow-live-app` was passed (read-only scripts only).
 */
/**
 * @param {{ value?: string | undefined, writes: boolean, allowLive?: boolean, source: string }} options
 * @returns {{ ok: true, url: string } | { ok: false, reason: string }}
 */
export function resolveAppAddress({ value, writes, allowLive, source }) {
  const given = typeof value === 'string' ? value.trim() : '';
  if (!given) {
    return {
      ok: false,
      reason: `no app address: give ${source} (there is no default — 127.0.0.1:${LIVE_APP_PORT} is the owner's own app)`,
    };
  }
  let parsed;
  try {
    parsed = new URL(given);
  } catch {
    return { ok: false, reason: `${source} is not a URL: ${given}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `${source} must be http(s): ${given}` };
  }
  if (isLiveAppAddress(given)) {
    if (writes) {
      return {
        ok: false,
        reason: `${given} is the owner's own app (port ${LIVE_APP_PORT}): this script sends requests that change things, so it never runs against it — start a server of your own on another port`,
      };
    }
    if (!allowLive) {
      return {
        ok: false,
        reason: `${given} is the owner's own app (port ${LIVE_APP_PORT}): pass ${ALLOW_LIVE_APP_FLAG} to read it on purpose`,
      };
    }
  }
  return { ok: true, url: given.replace(/\/+$/, '') };
}

/**
 * resolveAppAddress, or print why not and exit 3.
 * @param {{ value?: string | undefined, writes: boolean, allowLive?: boolean, source: string }} options
 * @param {string} name
 * @returns {string}
 */
export function appAddressOrExit(options, name) {
  const resolved = resolveAppAddress(options);
  if (!resolved.ok) {
    console.error(`${name}: refused — ${resolved.reason}`);
    process.exit(3);
  }
  return resolved.url;
}
