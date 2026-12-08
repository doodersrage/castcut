/**
 * Ask the Diffusers engine whether it runs a workflow natively. Called from the browser (Settings'
 * workflow hint), which reaches the engine itself: no server imports here, so the server's
 * configured-address store (server/engine-addresses.ts) stays out of the client bundle.
 */
import { DEFAULT_DIFFUSERS_API_URL } from './diffusers-default';

export type DiffusersClassifyResult = {
  supported: boolean;
  family: string;
  reason: string;
  unsupportedNodes: string[];
  assets: Record<string, unknown>;
  engineUrl: string;
};

export async function classifyDiffusersWorkflow(
  prompt: Record<string, unknown>,
  engineUrlHint?: string
): Promise<DiffusersClassifyResult | null> {
  const engineUrl = (
    engineUrlHint?.trim() ||
    process.env.NEXT_PUBLIC_DIFFUSERS_API_URL?.trim() ||
    DEFAULT_DIFFUSERS_API_URL
  ).replace(/\/+$/, '');

  try {
    const response = await fetch(`${engineUrl}/v1/workflow/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return null;
    }
    return {
      supported: Boolean(raw.supported),
      family: typeof raw.family === 'string' ? raw.family : 'unsupported',
      reason: typeof raw.reason === 'string' ? raw.reason : '',
      unsupportedNodes: Array.isArray(raw.unsupported_nodes)
        ? raw.unsupported_nodes.filter((entry): entry is string => typeof entry === 'string')
        : [],
      assets:
        raw.assets && typeof raw.assets === 'object' ? (raw.assets as Record<string, unknown>) : {},
      engineUrl,
    };
  } catch {
    return null;
  }
}
