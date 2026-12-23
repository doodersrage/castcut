/**
 * How big one save to the server may be (#771), in bytes of the whole request. Past
 * `proxyClientMaxBodySize` (next.config.base.cjs) Next cuts the body off and the save fails;
 * save-size.test.ts compares the two. An object so tests can lower it.
 */
export const saveLimits = {
  max: 80 * 1024 * 1024,
  /** From here the page says the record is getting close. */
  near: 64 * 1024 * 1024,
  /** From here a save that got no answer may be one a proxy refuses for its size. */
  big: 8 * 1024 * 1024,
};

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The body's bytes when they may reach the near mark, else 0: most saves aren't counted. */
export function bytesIfNear(body: string): number {
  return body.length * 3 >= saveLimits.near ? utf8Bytes(body) : 0;
}

/** Megabytes as in the limit (1,048,576 bytes). */
export function saveMegabytes(
  bytes: number,
  round: (value: number) => number = Math.round
): string {
  const mb = bytes / (1024 * 1024);
  return mb < 10 ? Math.max(0.1, mb).toFixed(1) : String(round(mb));
}
