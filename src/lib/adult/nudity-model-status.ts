/**
 * How Heal & ready says the picture check's model state (GET /api/adult-classify/model, from
 * nudity-classifier-server nudityModelStatus). Pure — shared by client and server.
 */

export type NudityModelStatusView = {
  state: 'off' | 'bundled' | 'downloaded' | 'fetching' | 'missing' | 'mismatch';
  files?: string[];
  lastError?: string;
  replaced?: string[];
  downloadMb?: number;
  /** Takes held waiting for the adult check; null when it can't be counted. */
  pending?: number | null;
};

export type NudityModelRow = {
  /** ok: green; off: grey (switched off on purpose); error: red. */
  tone: 'ok' | 'off' | 'error';
  detail: string;
  /** The one-click fix: fetch the missing files, or re-fetch the ones that don't match. */
  action?: { label: string; replaceMismatched: boolean };
};

function pendingText(pending: number | null | undefined): string {
  if (pending === null || pending === undefined) return '';
  return ` · ${pending} ${pending === 1 ? 'take' : 'takes'} waiting for the adult check`;
}

/** The Heal & ready row for the picture check's model. */
export function nudityModelRow(status: NudityModelStatusView | null): NudityModelRow {
  if (!status) {
    return {
      tone: 'error',
      detail: "status could not be read — takes go to the adult check until it's known",
    };
  }
  const size = status.downloadMb ? ` (~${status.downloadMb} MB)` : '';
  switch (status.state) {
    case 'off':
      return {
        tone: 'off',
        detail: `off on this server (CASTCUT_NUDITY_CLASSIFIER=off) — every take goes to the adult check${pendingText(status.pending)}`,
      };
    case 'bundled':
      return {
        tone: 'ok',
        detail: `ships with the app · model integrity check passed${pendingText(status.pending)}`,
      };
    case 'downloaded':
      return {
        tone: 'ok',
        detail: `downloaded · model integrity check passed${pendingText(status.pending)}`,
      };
    case 'fetching':
      return { tone: 'error', detail: `downloading${size}…${pendingText(status.pending)}` };
    case 'mismatch':
      return {
        tone: 'error',
        detail: `model doesn't match: ${(status.files ?? []).join(', ') || 'a model file'} failed the model integrity check — every take is held for the adult check${pendingText(status.pending)}`,
        action: { label: 'Re-fetch the model', replaceMismatched: true },
      };
    case 'missing':
    default:
      return {
        tone: 'error',
        detail: `not downloaded${size}${status.lastError ? ` — last try failed: ${status.lastError}` : ''} — every take goes to the adult check until it is${pendingText(status.pending)}`,
        action: { label: 'Fetch the model', replaceMismatched: false },
      };
  }
}

/** One part of Heal & ready's summary line. */
export function nudityModelSummary(status: NudityModelStatusView | null): string {
  if (!status) return 'picture check: status unknown';
  switch (status.state) {
    case 'off':
      return 'picture check off';
    case 'bundled':
    case 'downloaded':
      return 'picture check ok';
    case 'fetching':
      return 'picture check model downloading';
    case 'mismatch':
      return "picture check model doesn't match (re-fetch below)";
    default:
      return 'picture check model not downloaded (fetch below)';
  }
}
