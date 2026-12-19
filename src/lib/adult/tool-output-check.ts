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

import { adultFileLinkedInAny } from '@/lib/sqlite/adult-held';
import { PAGE_MADE_INPUT_PREFIXES } from './page-made-names';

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
 * leaves? (A Phantom shot; another tool's file with no link to what it was made from.) Never
 * throws: a link that can't be read counts as none.
 */
export function toolOutputNeedsPictureCheck(
  file: FileRef,
  owners: readonly (string | null | undefined)[]
): boolean {
  try {
    if (matches(ALWAYS_CHECKED, file)) return true;
    if (!matches(CHECKED_UNLESS_LINKED, file)) return false;
    return !adultFileLinkedInAny(owners, file);
  } catch {
    return true;
  }
}
