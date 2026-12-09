/**
 * Refuse a local e2e run whose test server would reach a real ComfyUI
 * (scripts/e2e-comfyui-guard.mjs: an address that is not a stand-in's and accepts a connection).
 * Synchronous (a child process) so playwright.config.ts can run it before the test server starts.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const GUARD = resolve(__dirname, '../../scripts/e2e-comfyui-guard.mjs');

export function refuseRealComfyUi(addresses: { COMFYUI_API_URL?: string; COMFYUI_POOL?: string }) {
  if (process.env.CI) {
    return;
  }
  const result = spawnSync(process.execPath, [GUARD], {
    env: {
      PATH: process.env.PATH ?? '',
      COMFYUI_API_URL: addresses.COMFYUI_API_URL ?? '',
      COMFYUI_POOL: addresses.COMFYUI_POOL ?? '',
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(
      result.stderr?.trim() ||
        `The e2e ComfyUI guard could not run (${result.error?.message ?? `exit ${result.status}`}).`
    );
  }
}
