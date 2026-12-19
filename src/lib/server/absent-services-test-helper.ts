/**
 * Tests only: a machine where ComfyUI and the LLM aren't running. Requests to their default
 * addresses fail as they do when nothing listens there, without a connection being tried: on a
 * developer's machine the real ones often are running (scripts/unit-test-network-guard.mjs).
 *
 * Call it once at the top of the test file. It stays for the whole file, so work a test left going
 * gets the same answer; a test's own fetch fake goes on top, and "restoring" fetch comes back here.
 *
 * Pure — no imports.
 */

/** Where the code looks when nothing is configured: ComfyUI, and the LLM (llm/client.ts). */
const DEFAULT_ORIGINS = ['http://127.0.0.1:8188', 'http://localhost:11434'];

export function servicesAbsent(origins: readonly string[] = DEFAULT_ORIGINS): void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input);
    const origin = URL.canParse(address) ? new URL(address).origin : '';
    if (!origins.includes(origin)) return real(input, init);
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(`connect ECONNREFUSED ${new URL(address).host}`), {
        code: 'ECONNREFUSED',
        syscall: 'connect',
      }),
    });
  }) as typeof fetch;
}
