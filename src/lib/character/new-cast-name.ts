/**
 * A new or imported Cast's name when another Cast has it already: "Wren" → "Wren-2" (#627). The
 * hyphen is on purpose: Cut reads a line as `Wren-2 says: “…”` (film/still-lines.ts), and reads
 * nothing from "Wren 2" or "Wren (imported)". Casts that exist keep their names.
 */
export function numberedCastName(name: string, taken: (name: string) => boolean): string {
  const base = name.trim() || 'Untitled character';
  if (!taken(base)) return base;
  // A bound, so that a check that says yes to everything can't hang the page.
  for (let n = 2; n < 10_000; n += 1) {
    if (!taken(`${base}-${n}`)) return `${base}-${n}`;
  }
  return `${base}-${Date.now()}`;
}
