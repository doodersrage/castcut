/**
 * The engine addresses this server is configured with (2026-12-08). The server talks to no other
 * ComfyUI or Diffusers engine: an address a request names (a `comfyUrl` or `engineUrl` in a link,
 * a page's runtime `apiUrl`, a Settings pool extra or engine URL, a per-user override the page
 * sends) is used only when it is one of these. Compared as canonicalServiceAddress forms (scheme,
 * host, port, path prefix; localhost = 127.0.0.1 = [::1]).
 *
 * Configured means set where a page cannot reach on its own:
 * - ComfyUI: `COMFYUI_API_URL` (or the address derived from `COMFY_PROMPT_API_URL`, or the
 *   built-in `http://127.0.0.1:8188` when neither is set: the server's own default) and every
 *   `COMFYUI_POOL` member;
 * - Diffusers: `DIFFUSERS_API_URL` (or `NEXT_PUBLIC_DIFFUSERS_API_URL`, or the built-in
 *   `http://127.0.0.1:8190`);
 * - LoRA trainer webhook: `TRAINER_URL` (no built-in default);
 * - an address saved through Settings by an authorized user: the admin with sign-in on, the local
 *   user with it off (`/api/engine-addresses`, same-origin only). Kept in the server store
 *   (`global` kv `engine-addresses`) when `PROMPT_DATA_DIR` is set, else until restart. A store
 *   written before a kind existed reads as an empty list for it.
 */
import {
  AddressNotConfiguredError,
  assertSafeHttpUrl,
  canonicalServiceAddress,
  isAddressInList,
} from './url-safety';
import { isServerStorageEnabled } from '../storage/server-storage';
import { kvKeyExists, readKv, writeKv } from '../sqlite/kv';
import { DEFAULT_DIFFUSERS_API_URL } from '../engine/diffusers-default';

export type EngineAddressKind = 'comfyui' | 'diffusers' | 'trainer';

export const ENGINE_ADDRESS_KINDS: readonly EngineAddressKind[] = [
  'comfyui',
  'diffusers',
  'trainer',
];

const SERVICE_NAMES = {
  comfyui: 'ComfyUI',
  diffusers: 'Diffusers',
  trainer: 'LoRA trainer',
} as const satisfies Record<EngineAddressKind, string>;

const STORE_KEY = 'engine-addresses';
const MAX_SAVED_PER_KIND = 32;

const HINTS: Record<EngineAddressKind, string> = {
  comfyui:
    'Set it as COMFYUI_API_URL or in COMFYUI_POOL, or save it in Settings → ComfyUI (an admin, with sign-in on): click into the ComfyUI API URL field, then out of it.',
  diffusers:
    'Set it as DIFFUSERS_API_URL, or save it in Settings → Inference engine (an admin, with sign-in on): click into the Diffusers API URL field, then out of it.',
  trainer:
    'Set it as TRAINER_URL, or save it in Settings → ComfyUI → LoRA train loop (an admin, with sign-in on): click into the Trainer URL field, then out of it.',
};

/** The ComfyUI the server uses when a request names none (env, else the built-in default). */
export function envComfyUiBaseUrl(): string {
  return (
    process.env.COMFYUI_API_URL?.trim() ||
    process.env.COMFY_PROMPT_API_URL?.trim()?.replace(/:\d+$/, ':8188') ||
    'http://127.0.0.1:8188'
  );
}

/** The Diffusers engine the server uses when a request names none. */
export function envDiffusersBaseUrl(): string {
  return (
    process.env.DIFFUSERS_API_URL?.trim() ||
    process.env.NEXT_PUBLIC_DIFFUSERS_API_URL?.trim() ||
    DEFAULT_DIFFUSERS_API_URL
  );
}

/** The LoRA trainer webhook set in env, or null (there is no built-in trainer). */
export function envTrainerUrl(): string | null {
  return process.env.TRAINER_URL?.trim() || null;
}

function envAddresses(kind: EngineAddressKind): string[] {
  if (kind === 'trainer') {
    const trainer = envTrainerUrl();
    return trainer ? [trainer] : [];
  }
  if (kind === 'diffusers') {
    return [envDiffusersBaseUrl()];
  }
  const pool = (process.env.COMFYUI_POOL ?? '')
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
  return [envComfyUiBaseUrl(), ...pool];
}

type SavedAddresses = Record<EngineAddressKind, string[]>;

const emptySaved = (): SavedAddresses => ({ comfyui: [], diffusers: [], trainer: [] });
let memorySaved: SavedAddresses = emptySaved();

/** The saved list is there but can't be read: a save would replace addresses no one has seen. */
export class SavedAddressesUnreadableError extends Error {
  constructor() {
    super(
      'The saved engine addresses can’t be read, so nothing was changed: saving now would replace them. Restore a backup of Castcut’s data, or set the address where Castcut is started (COMFYUI_API_URL, DIFFUSERS_API_URL or TRAINER_URL).'
    );
    this.name = 'SavedAddressesUnreadableError';
  }
}

/** False when the saved list is there but isn't one this version can read (it reads as empty). */
export function savedEngineAddressesReadable(): boolean {
  if (!isServerStorageEnabled() || !kvKeyExists('global', STORE_KEY)) return true;
  const stored = readKv<unknown>('global', STORE_KEY);
  return (
    typeof stored === 'object' &&
    stored !== null &&
    !Array.isArray(stored) &&
    // A kind not in the store yet reads as an empty list.
    ENGINE_ADDRESS_KINDS.every(kind => {
      const list = (stored as Partial<Record<EngineAddressKind, unknown>>)[kind];
      return list === undefined || Array.isArray(list);
    })
  );
}

/** Before a change: throws when the saved list can't be read. */
function assertSavedReadable(): void {
  if (!savedEngineAddressesReadable()) throw new SavedAddressesUnreadableError();
}

function readSaved(): SavedAddresses {
  if (!isServerStorageEnabled()) {
    return memorySaved;
  }
  const stored = readKv<Partial<Record<EngineAddressKind, unknown>>>('global', STORE_KEY);
  const next = emptySaved();
  for (const kind of ENGINE_ADDRESS_KINDS) {
    const list = stored?.[kind];
    next[kind] = Array.isArray(list)
      ? list.filter((entry): entry is string => typeof entry === 'string')
      : [];
  }
  return next;
}

function writeSaved(next: SavedAddresses): boolean {
  if (!isServerStorageEnabled()) {
    memorySaved = next;
    return false;
  }
  writeKv('global', STORE_KEY, next);
  return true;
}

/** Addresses saved through Settings for one engine. */
export function savedEngineAddresses(kind: EngineAddressKind): string[] {
  return [...readSaved()[kind]];
}

/** The address as it is kept: trimmed, without a trailing slash; null when not plain http(s). */
export function cleanEngineAddress(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  return canonicalServiceAddress(trimmed) ? trimmed : null;
}

/**
 * Save an address as configured. Throws on one that is not a plain http(s) address, and when the
 * saved list can't be read.
 */
export function saveEngineAddress(
  kind: EngineAddressKind,
  raw: string
): { address: string; persisted: boolean } {
  const address = cleanEngineAddress(raw);
  if (!address) {
    throw new Error('Enter a plain http(s) address, such as http://192.168.1.20:8188.');
  }
  // Private and loopback hosts are what engines live on; cloud metadata hosts are never saved.
  assertSafeHttpUrl(address, { allowPrivate: true });
  assertSavedReadable();
  const saved = readSaved();
  const wanted = canonicalServiceAddress(address);
  const kept = saved[kind].filter(entry => canonicalServiceAddress(entry) !== wanted);
  const persisted = writeSaved({
    ...saved,
    [kind]: [...kept, address].slice(-MAX_SAVED_PER_KIND),
  });
  return { address, persisted };
}

/**
 * Forget an address saved through Settings (env and pool addresses stay configured). Throws when
 * the saved list can't be read.
 */
export function forgetEngineAddress(kind: EngineAddressKind, raw: string): boolean {
  const wanted = canonicalServiceAddress(raw);
  assertSavedReadable();
  const saved = readSaved();
  const kept = saved[kind].filter(entry => canonicalServiceAddress(entry) !== wanted);
  if (kept.length === saved[kind].length) {
    return false;
  }
  writeSaved({ ...saved, [kind]: kept });
  return true;
}

/** Every configured address for one engine: env (or the default), the pool, Settings. */
export function configuredEngineAddresses(kind: EngineAddressKind): string[] {
  return [...envAddresses(kind), ...readSaved()[kind]];
}

export function isConfiguredEngineAddress(
  kind: EngineAddressKind,
  raw: string | null | undefined
): boolean {
  const trimmed = raw?.trim();
  return Boolean(trimmed) && isAddressInList(trimmed!, configuredEngineAddresses(kind));
}

/** Throws AddressNotConfiguredError (400) unless `raw` is a configured address of that engine. */
export function assertConfiguredEngineAddress(kind: EngineAddressKind, raw: string): void {
  if (!isConfiguredEngineAddress(kind, raw)) {
    throw new AddressNotConfiguredError(SERVICE_NAMES[kind], raw, HINTS[kind]);
  }
}

export const isConfiguredComfyUiAddress = (raw: string | null | undefined) =>
  isConfiguredEngineAddress('comfyui', raw);

export const assertConfiguredComfyUiAddress = (raw: string) =>
  assertConfiguredEngineAddress('comfyui', raw);

/** The configured members of a request's pool extras; the others are left out, never contacted. */
export function configuredComfyUiPoolExtras(
  extras: readonly string[] | null | undefined
): string[] | undefined {
  if (!Array.isArray(extras)) {
    return undefined;
  }
  return extras.filter(entry => typeof entry === 'string' && isConfiguredComfyUiAddress(entry));
}

/** Tests only: forget the saved lists kept in memory. */
export function resetEngineAddressesForTests(): void {
  memorySaved = emptySaved();
}

/**
 * A per-user ComfyUI override (Profile, Users, Invite) is a choice among the configured
 * addresses, not a way to add one: the page sends it with every request, where an unconfigured
 * one is refused. Refuse it when saved instead. Null when it may be saved (empty clears it).
 */
export function perUserComfyUiUrlRefusal(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim() || isConfiguredComfyUiAddress(raw)) {
    return null;
  }
  return new AddressNotConfiguredError('ComfyUI', raw, HINTS.comfyui).message;
}
