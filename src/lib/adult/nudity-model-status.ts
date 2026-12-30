/**
 * How Heal & ready says the picture check's model state (GET /api/adult-classify/model, from
 * nudity-classifier-server nudityModelStatus). Pure — shared by client and server.
 */

export type NudityModelStatusView = {
  state: 'off' | 'bundled' | 'downloaded' | 'fetching' | 'missing' | 'mismatch';
  /** Which copy is read: the one that ships with the app (repaired only by reinstalling). */
  source?: 'bundled' | 'data';
  files?: string[];
  lastError?: string;
  replaced?: string[];
  downloadMb?: number;
  /** Takes held waiting for the adult check; null when it can't be counted. */
  pending?: number | null;
  /**
   * The background picture check since the update: entries checked of those waiting, and those
   * it tried and couldn't read.
   */
  checkedSinceUpdate?: { checked: number; total: number; unread?: number } | null;
};

/** "Pictures checked since the update: N of M. K couldn't be read: …" ('' when nothing waited). */
export function checkedSinceUpdateText(status: NudityModelStatusView | null): string {
  const pass = status?.checkedSinceUpdate;
  if (!pass || pass.total <= 0) return '';
  const { checked, total, unread = 0 } = pass;
  const said = `Pictures checked since the update: ${checked} of ${total}.`;
  if (unread <= 0) return said;
  const them = unread === 1 ? 'it is' : 'they are';
  return `${said} ${unread} couldn’t be read: ${them} tried again later, and checked before leaving the app.`;
}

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

function passText(status: NudityModelStatusView): string {
  const text = checkedSinceUpdateText(status);
  return text ? ` · ${text}` : '';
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
  // The copy that ships with the app, missing a file or failing the check: never downloaded or
  // re-fetched (that would write the data folder, which is not read), so no button — reinstall.
  if (status.source === 'bundled' && (status.state === 'missing' || status.state === 'mismatch')) {
    const what =
      status.state === 'mismatch'
        ? `${(status.files ?? []).join(', ') || 'a model file'} failed the model integrity check`
        : `${(status.files ?? []).join(', ') || 'a model file'} missing`;
    return {
      tone: 'error',
      detail: `ships with the app: ${what} — every take is held for the adult check — reinstall the app${pendingText(status.pending)}${passText(status)}`,
    };
  }
  switch (status.state) {
    case 'off':
      return {
        tone: 'off',
        detail: `off on this server (CASTCUT_NUDITY_CLASSIFIER=off) — every take goes to the adult check${pendingText(status.pending)}${passText(status)}`,
      };
    case 'bundled':
      return {
        tone: 'ok',
        detail: `ships with the app · model integrity check passed${pendingText(status.pending)}${passText(status)}`,
      };
    case 'downloaded':
      return {
        tone: 'ok',
        detail: `downloaded · model integrity check passed${pendingText(status.pending)}${passText(status)}`,
      };
    case 'fetching':
      return {
        tone: 'error',
        detail: `downloading${size}…${pendingText(status.pending)}${passText(status)}`,
      };
    case 'mismatch':
      return {
        tone: 'error',
        detail: `model doesn't match: ${(status.files ?? []).join(', ') || 'a model file'} failed the model integrity check — every take is held for the adult check${pendingText(status.pending)}${passText(status)}`,
        action: { label: 'Re-fetch the model', replaceMismatched: true },
      };
    case 'missing':
    default:
      return {
        tone: 'error',
        detail: `not downloaded${size}${status.lastError ? ` — last try failed: ${status.lastError}` : ''} — every take goes to the adult check until it is${pendingText(status.pending)}${passText(status)}`,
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
      return status.source === 'bundled'
        ? "picture check model doesn't match (reinstall the app)"
        : "picture check model doesn't match (re-fetch below)";
    default:
      return status.source === 'bundled'
        ? 'picture check model incomplete (reinstall the app)'
        : 'picture check model not downloaded (fetch below)';
  }
}
