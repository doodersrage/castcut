/**
 * Does a kit's fabric make sense for its garment (Outfit brief item 1, 2026-12-03)? The catalogue
 * was written by crossing colour × fabric × garment at random, before the generator learnt any
 * rule — a Gore-Tex silk slip, a shearling swimsuit, selvedge denim underwear. The table
 * (fabric-fit.json) says which fabrics fit which garments; a kit that fails it is hidden from the
 * pickers and never picked at random. Hidden is not gone: its id still resolves, and a kit you
 * starred, saved or wore stays offered (kitShown). Pure.
 */
import table from './fabric-fit.json';

type Rule = { allow?: string[]; ban?: string[] };
type CategoryRule = Rule & { when?: Array<Rule & { garment: string }> };

const CATEGORIES = table.categories as Record<string, CategoryRule>;
/** Longest first, so "selvedge denim" is read before "denim", "rib knit" before "knit". */
const MATERIALS = [...table.materials].sort((a, b) => b.length - a.length);
const MATERIAL_RES = MATERIALS.map(
  material =>
    [material, new RegExp(`(^|[\\s-])${material.replace(/[-]/g, '\\-')}(?=[\\s-]|$)`, 'i')] as const
);
const GARMENT_RES = new Map<string, RegExp>();
const garmentRe = (source: string) => {
  let re = GARMENT_RES.get(source);
  if (!re) {
    re = new RegExp(source, 'i');
    GARMENT_RES.set(source, re);
  }
  return re;
};

/** The fabric a kit's name says ("navy gore-tex bias-cut silk slip" → "gore-tex"), the first given. */
export function kitFabric(label: string): { fabric: string; garment: string } | null {
  let best: { fabric: string; at: number } | null = null;
  for (const [material, re] of MATERIAL_RES) {
    const match = re.exec(label);
    if (!match) continue;
    const at = match.index + match[1]!.length;
    // The first fabric named is the kit's (its garment may name another: a "silk slip" of gore-tex).
    if (!best || at < best.at) best = { fabric: material, at };
  }
  if (!best) return null;
  return {
    fabric: best.fabric,
    garment: label
      .slice(best.at + best.fabric.length)
      .trim()
      .toLowerCase(),
  };
}

/** Whether a kit's fabric fits its garment by the table; a kit with no fabric word always fits. */
export function kitFabricFits(entry: { category: string; label: string }): boolean {
  const rule = CATEGORIES[entry.category];
  if (!rule) return true;
  const read = kitFabric(entry.label);
  if (!read) return true;
  let allow = rule.allow ? new Set(rule.allow) : null;
  let ban = new Set(rule.ban ?? []);
  for (const when of rule.when ?? []) {
    if (!garmentRe(when.garment).test(read.garment)) continue;
    // A garment's own list of fabrics replaces the category's rule (a cape may be lace, though
    // outerwear bans it); its bans add to it.
    if (when.allow) {
      allow = new Set(when.allow);
      ban = new Set();
    }
    for (const fabric of when.ban ?? []) ban.add(fabric);
  }
  if (allow && !allow.has(read.fabric)) return false;
  return !ban.has(read.fabric);
}

/**
 * Whether a kit is offered: it fits, or it is one of yours — starred, saved, worn, on a Shot, the
 * one on now — whatever the table says.
 */
export function kitShown(
  entry: { id: string; category: string; label: string },
  yours: ReadonlySet<string>
): boolean {
  return yours.has(entry.id) || kitFabricFits(entry);
}
