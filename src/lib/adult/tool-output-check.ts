/**
 * ComfyUI files made by tools that read another picture (Fix an area, Sketch, a Phantom shot, a
 * face-plate crop, the copies those tools stage in ComfyUI's input folder): owned by the account
 * whose job made them, so the owner rule alone would treat them as known. Each is linked to what it
 * was made from (tool-output-server.ts), so it is held while that is; one whose bytes came from the
 * page is also picture-checked itself, since the page's word can only add a hold.
 *
 * One made before those links were written (or whose link has since been dropped) has none: it
 * gets the picture check, as a file no one could be traced to does (untraced-file-check-server.ts),
 * and waits for it before it leaves. A Phantom shot is new footage of the Cast: it gets the check
 * whether or not it is linked.
 *
 * Told by the name the tool's graph saves under, or the name its staged input is given
 * (comfy-input-name.ts: `<prefix>-<16 hex>.<ext>`). No bulk rewrite: judged when the file is read.
 */

import { adultFileKey } from '@/lib/gallery/adult-check';
import {
  adultFileLinkedInAny,
  adultFileNeedsOwnCheck,
  galleryRowSpeaksForFile,
} from '@/lib/sqlite/adult-held';
import { comfyFileCheckOpen, comfyFileOwners } from '@/lib/sqlite/comfy-file-owners';
import {
  gateAnswersOnFile,
  gateKeyOf,
  gateVerdictCovers,
  gateWithheldFile,
  readGateVerdict,
  stillAnswered,
} from './server-verdict-server';
import { PAGE_MADE_INPUT_PREFIXES } from './page-made-names';
import { fullCheckBySources, stillNeedOf } from './untraced-file-check-server';

type FileRef = { filename?: string; subfolder?: string; type?: string };

/** A graph's SaveImage / SaveVideo name: `<prefix>_00001_.png` (any counter, any extension). */
const saved = (prefix: string) => new RegExp(`^${prefix}_\\d+_?\\.[A-Za-z0-9]{1,5}$`);
/** A content-named input: `<prefix>-<16 hex>.<ext>`. */
const staged = (prefix: string) => new RegExp(`^${prefix}-[0-9a-f]{16}\\.[A-Za-z0-9]{1,5}$`);
/**
 * A content-named input of a name family: `<prefix>[-anything]-<16 hex>.<ext>` (a stable stamp,
 * `-cast`, `-feet`, a partner's noun stay in the name).
 */
const stagedFamily = (prefix: string) =>
  new RegExp(`^${prefix}(?:-[A-Za-z0-9._-]+)?-[0-9a-f]{16}\\.[A-Za-z0-9]{1,5}$`);

/**
 * Always checked, linked or not: a Phantom shot (new footage of the Cast), and every file whose
 * bytes came from the page (Sketch's drawing and result, a picture staged to be matted, the Day
 * crops and plates the page cuts). A source the page names for them can only add a hold: their
 * own bytes are checked too. One prefix is shared by server-made and page-made crops, so those are
 * always checked as well.
 */
const ALWAYS_CHECKED: readonly { type: string; name: RegExp }[] = [
  { type: 'output', name: saved('Castcut-phantom') },
  { type: 'output', name: saved('Castcut-sketch') },
  { type: 'input', name: stagedFamily('castcut-sketch') },
  { type: 'input', name: stagedFamily('castcut-isolate') },
  ...PAGE_MADE_INPUT_PREFIXES.map(prefix => ({ type: 'input', name: stagedFamily(prefix) })),
];

/** Checked unless linked to what they were made from (bytes the server read itself). */
const CHECKED_UNLESS_LINKED: readonly { type: string; name: RegExp }[] = [
  { type: 'output', name: saved('Castcut-fix') },
  // What Fix an area stages: the still itself and the still with the area greyed out.
  { type: 'input', name: staged('fix-area-still') },
  { type: 'input', name: staged('fix-area-fill') },
  { type: 'input', name: staged('fix-area-face') },
];

function matches(rules: readonly { type: string; name: RegExp }[], file: FileRef): boolean {
  const type = file.type?.trim() || 'output';
  const name = file.filename?.trim() ?? '';
  if (!name) return false;
  return rules.some(rule => rule.type === type && rule.name.test(name));
}

/** Is this one of those tools' files at all (by its name)? */
export function isToolMadeFile(file: FileRef): boolean {
  return matches(ALWAYS_CHECKED, file) || matches(CHECKED_UNLESS_LINKED, file);
}

/**
 * Does this file, owned by these accounts ('' the shared owner), get the picture check before it
 * leaves? (A Phantom shot; another tool's file with no link to what it was made from; a job's
 * output whose graph loaded what the app can't follow — LoadImageFromUrl, an unknown loader —
 * marked when its outputs were recorded: sqlite/adult-held.ts adultFileNeedsOwnCheck.) Never
 * throws: a link that can't be read counts as none.
 */
export function toolOutputNeedsPictureCheck(
  file: FileRef,
  owners: readonly (string | null | undefined)[]
): boolean {
  try {
    if (matches(ALWAYS_CHECKED, file)) return true;
    if (adultFileNeedsOwnCheck(file)) return true;
    if (!matches(CHECKED_UNLESS_LINKED, file)) return false;
    return !adultFileLinkedInAny(owners, file);
  } catch {
    return true;
  }
}

/**
 * The account's own uploads (owner origin 'upload': /api/comfyui/upload, a mask copy, a staged
 * copy a server job sent, a restored file). Every own upload gets the picture check before it
 * leaves, as an untraced file does. Its owner keeps using it in the app meanwhile; the ownership
 * record is not changed. No bulk rewrite: judged when it is read.
 *
 * An input file whose owner was taken from saved data when the owner tables began ('before') was
 * put in ComfyUI's input folder by the app then: an upload too, checked the same way.
 */
export function ownUploadNeedsPictureCheck(
  rows: readonly { origin?: string | null }[],
  file?: FileRef
): boolean {
  const input = (file?.type?.trim() || 'output') === 'input';
  return rows.some(row => row.origin === 'upload' || (input && row.origin === 'before'));
}

/**
 * Does an owned file (these owner rows) get the picture check before it leaves? An own upload;
 * a tool's file by toolOutputNeedsPictureCheck. Never throws: an answer that can't be had is yes.
 */
export function ownedFileNeedsPictureCheck(
  file: FileRef,
  rows: readonly { owner: string | null | undefined; origin?: string | null }[]
): boolean {
  try {
    if (ownUploadNeedsPictureCheck(rows, file)) return true;
    return toolOutputNeedsPictureCheck(
      file,
      rows.map(row => row.owner)
    );
  } catch {
    return true;
  }
}

/**
 * Is this the address of an own upload (a ComfyUI file with an 'upload' owner row, or a Diffusers
 * upload)? For what a refusal says ("N uploaded pictures are waiting…") only: never decides
 * whether it may go. Never throws (false).
 */
export function isOwnUploadAddress(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.startsWith('data:')) return false;
  try {
    const url = new URL(trimmed, 'http://castcut.local');
    const filename = url.searchParams.get('filename')?.trim();
    if (!filename) return false;
    const type = url.searchParams.get('type')?.trim() || 'output';
    if (/^\/api\/diffusers\/view\/?$/.test(url.pathname)) return type === 'input';
    if (/^\/api\/(?!comfyui\/)[^/]+\/view\/?$/.test(url.pathname)) return false;
    if (!/\/view\/?$/.test(url.pathname)) return false;
    const file = { filename, subfolder: url.searchParams.get('subfolder') ?? '', type };
    return ownUploadNeedsPictureCheck(comfyFileOwners(file), file);
  } catch {
    return false;
  }
}

/**
 * An output of a job the app queued (owner origin 'output'): it gets the server's own picture check
 * before it first leaves the app, whatever mark the page gave it or didn't (P3 ruling 5, 2026-12-20:
 * a take the page never marked was let out unread). Cached by content (comfy_file_checks), so it
 * waits once; a clean read the page already asked for by reference (/api/adult-classify) or the
 * gate's own pass counts. Read in the app as before.
 *
 * So does an output whose owner was taken from saved data ('before'), unless a Gallery row from then
 * that the server itself confirmed lists it (galleryRowSpeaksForFile): a row with no mark, or with
 * only a page's "passed", speaks for nothing, nor does a row added since. The server confirmed the
 * row about certain bytes (`sha256`: those that would leave), so it speaks for no others: a file
 * changed since gets its own check. With no bytes to compare yet the answer is yes: it is read, and
 * asked again then. One such a row speaks for goes by it — unless its check was asked for already, which is then seen through (else it would
 * wait with nothing to clear it), or the full check said "no" under its name: then it is read, and
 * other bytes there now get a check of their own. One made from what needs the full check gets that
 * too. The background picture check asks here too. Never throws: an answer that can't be had is
 * yes.
 */
export function queuedOutputNeedsLeaveCheck(
  file: FileRef,
  rows: readonly { owner?: string | null; origin?: string | null }[],
  sha256?: string
): boolean {
  if (rows.some(row => row.origin === 'output')) return true;
  if (!rows.some(row => row.origin === 'before') || isInput(file)) return false;
  return sha256 === undefined || !rowSpeaksFor(file, rows, sha256);
}

const isInput = (file: FileRef) => (file.type?.trim() || 'output') === 'input';

/**
 * queuedOutputNeedsLeaveCheck's exception, for a file whose bytes can't be had (gone, out of reach,
 * or not worth a read): was it told by its name alone that a confirmed row speaks for it? Of what
 * leaves it says nothing. Never throws (no).
 */
export function goesByItsRow(
  file: FileRef,
  rows: readonly { owner?: string | null; origin?: string | null }[]
): boolean {
  return !isInput(file) && !rows.some(row => row.origin === 'output') && rowSpeaksFor(file, rows);
}

function rowSpeaksFor(
  file: FileRef,
  rows: readonly { owner?: string | null; origin?: string | null }[],
  sha256?: string
): boolean {
  const before = rows.filter(row => row.origin === 'before');
  if (before.length === 0) return false;
  try {
    const key = adultFileKey(file);
    if (!key || comfyFileCheckOpen(key) || gateWithheldFile(key)) return false;
    const owners = before.map(row => row.owner);
    if (fullCheckBySources(key).full) return false;
    // A still the row was confirmed for on its picture read alone has its own check.
    const need = stillNeedOf(key, { name: file.filename, ...(sha256 ? { now: sha256 } : {}) });
    const asks = { full: need.full, bare: need.skin };
    const answers = need.clean
      ? null
      : sha256 === undefined
        ? gateAnswersOnFile(key)
        : [readGateVerdict(gateKeyOf(key), sha256)];
    if (answers && !(answers.length > 0 && answers.every(each => stillAnswered(each, asks))))
      return false;
    if (galleryRowSpeaksForFile(owners, key, sha256)) return true;
    // The confirmation names the take's first picture only; the server keeps its answer about each.
    if (sha256 === undefined || !galleryRowSpeaksForFile(owners, key)) return false;
    const passed = readGateVerdict(gateKeyOf(key), sha256);
    return (
      gateVerdictCovers(passed, { clip: true, bare: false }) ||
      gateVerdictCovers(passed, { clip: false, bare: true })
    );
  } catch {
    return false;
  }
}
