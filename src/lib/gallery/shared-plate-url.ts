/** Is this an address all Casts' plates of a tool had until 2026-12-27? (shared-plate.ts; imports nothing) */
export function isSharedPlateUrl(url: string | null | undefined): boolean {
  const path = url?.trim().split(/[?#]/)[0] ?? '';
  return /\/api\/gallery\/media\/session-plate-(?:fitting|day|story)\/?$/.test(path);
}
