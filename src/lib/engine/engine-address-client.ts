/**
 * Settings → ComfyUI / Inference engine / LoRA train loop: tell the server an address is one it may use
 * (/api/engine-addresses, server/engine-addresses.ts). The server refuses any engine address it
 * is not configured with, so an address typed in Settings works only once saved there.
 */
export type EngineAddressKind = 'comfyui' | 'diffusers' | 'trainer';

export type EngineAddressSaveResult = { ok: true } | { ok: false; error: string };

async function send(
  method: 'POST' | 'DELETE',
  kind: EngineAddressKind,
  url: string
): Promise<EngineAddressSaveResult> {
  try {
    const response = await fetch('/api/engine-addresses', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, url }),
    });
    if (response.ok) {
      return { ok: true };
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: data.error ?? `The server refused it (HTTP ${response.status}).` };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not reach Castcut.',
    };
  }
}

export function saveEngineAddressOnServer(kind: EngineAddressKind, url: string) {
  return send('POST', kind, url);
}

export function forgetEngineAddressOnServer(kind: EngineAddressKind, url: string) {
  return send('DELETE', kind, url);
}
