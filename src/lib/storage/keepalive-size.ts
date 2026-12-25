/**
 * Browsers refuse a `keepalive` request (one that outlives its page) whose body is over 64 KiB,
 * counted in bytes: "é" is 2, "雨" is 3. A little under it, as other such requests share the limit.
 */
const KEEPALIVE_BODY_LIMIT = 60_000;

/** Whether a body this size may go with `keepalive`; a bigger one needs a normal request. */
export function fitsKeepalive(body: string): boolean {
  // Never fewer bytes than characters: a big body (the Gallery) isn't encoded to find out.
  if (body.length >= KEEPALIVE_BODY_LIMIT) return false;
  return new TextEncoder().encode(body).length < KEEPALIVE_BODY_LIMIT;
}
