/**
 * Two browsers, one Cast's Short: which copy is newer, or that both were changed. Told by what a
 * browser last agreed on with the server, never by a clock. Works on fingerprints only
 * (short-fingerprint.ts), one part at a time: the board, or one moment's Scene. '' is a part with
 * nothing there.
 *
 * Every limit here drops a fingerprint, never work, and a dropped one leads to a question.
 */

/** What a browser remembers of one part. */
export type PartMemory = {
  /** The content this was written for ({@link boundMemory}). */
  here: string;
  /** Last agreed with the server. */
  base?: string;
  /** What this browser showed after that and moved on from, oldest first. */
  sent: string[];
  /** The part is empty because the person emptied it. */
  emptied?: true;
};

/** A part made on this page. Only for a browser that has a memory: without one it isn't known. */
export const NEW_PART: PartMemory = { here: '', sent: [] };

/** What the server remembers of one part. */
export type HeldPart = {
  /** What it stored last. Another content found in the store was put there by something else. */
  live: string;
  /** What it has held, oldest first, each once at its latest place. */
  held: HeldPrint[];
  /** Some of it was forgotten since. */
  forgot: boolean;
};
/** `stored`: the server had it as content. Otherwise a browser only named it in its `sent`. */
export type HeldPrint = { print: string; stored: boolean };

export type Verdict = 'same' | 'server' | 'ours' | 'ask';

export type AgreedLimits = {
  sentPerPart: number;
  sentInAll: number;
  /** Of each kind, so typing never pushes out a content another browser may have agreed on. */
  heldPerKind: number;
};
export const AGREED_LIMITS: AgreedLimits = { sentPerPart: 200, sentInAll: 1000, heldPerKind: 1000 };

/**
 * Whose copy is newer. `held` is the server's list once {@link heldNow} has looked at what is
 * stored.
 */
export function decideShort(
  ours: { here: string; memory?: PartMemory },
  server: { live: string; held: readonly HeldPrint[] }
): Verdict {
  const { here, memory } = ours;
  const { live } = server;
  if (here === live) return 'same';
  // Nothing here isn't a change, unless the person emptied it.
  if (!here && !memory?.emptied) return 'server';
  // The server has what this copy was made from.
  if (memory && (live === memory.base || memory.sent.includes(live))) return 'ours';
  // The server has had this copy, also as what both last agreed on, and went on from it. Agreed on
  // but not in the list, the server was put back to before it: not older.
  if (server.held.some(entry => entry.print === here)) return 'server';
  // Emptied here and changed there, or changed here and gone there: the one with content.
  if (!here) return 'server';
  return live ? 'ask' : 'ours';
}

// ---- the browser's memory

/**
 * The stored memory of a part, if it was written for the content beside it. An older version of
 * the app, or another tab, writes the content without it: what it says is then about another copy.
 */
export function boundMemory(memory: PartMemory | undefined, here: string): PartMemory | undefined {
  return memory?.here === here ? memory : undefined;
}

/** After a change on this page from `memory.here` to `here`. `emptied`: the person emptied it. */
export function memoryAfterEdit(
  memory: PartMemory | undefined,
  here: string,
  { emptied = false, limits = AGREED_LIMITS }: { emptied?: boolean; limits?: AgreedLimits } = {}
): PartMemory | undefined {
  if (!memory || memory.here === here) return memory;
  const { here: replaced, base } = memory;
  const sent =
    !replaced || replaced === base
      ? memory.sent
      : [...memory.sent.filter(entry => entry !== replaced), replaced].slice(-limits.sentPerPart);
  return {
    here,
    ...(base !== undefined ? { base } : {}),
    sent,
    ...(emptied && !here ? { emptied } : {}),
  };
}

/** After an answer to `sent`: both agree only if the server then held just that. */
export function memoryAfterAnswer(
  memory: PartMemory | undefined,
  answer: { here: string; sent: string; live: string }
): PartMemory | undefined {
  const { here, sent, live } = answer;
  if (sent !== live) return memory;
  return {
    here,
    base: live,
    sent: sentAfter(memory, here, live),
    ...(memory?.emptied && here !== live ? { emptied: true } : {}),
  };
}

/** What was sent after `live`, which both now have. */
function sentAfter(memory: PartMemory | undefined, here: string, live: string): string[] {
  if (!memory) return [];
  const at = memory.sent.indexOf(live);
  if (at >= 0) return memory.sent.slice(at + 1);
  // Still on the page, so not in `sent`: all in there is older. Unless it was agreed on before: then
  // it may be a return to it, with a later send on its way.
  return here === live && live !== memory.base ? [] : memory.sent;
}

/** After the page took the server's part. */
export const memoryAfterTaking = (live: string): PartMemory => ({
  here: live,
  base: live,
  sent: [],
});

/**
 * `parts` with one part's memory put in, and no more than `sentInAll` in `sent` over all of them:
 * the part changed longest ago loses its oldest first (the parts stand in the order they changed).
 */
export function withPartMemory(
  parts: Readonly<Record<string, PartMemory>>,
  id: string,
  memory: PartMemory,
  limits: AgreedLimits = AGREED_LIMITS
): Record<string, PartMemory> {
  const { [id]: _before, ...others } = parts;
  const next = { ...others, [id]: memory };
  let over = -limits.sentInAll;
  for (const part of Object.values(next)) over += part.sent.length;
  for (const [key, part] of Object.entries(next)) {
    if (over <= 0) break;
    next[key] = { ...part, sent: part.sent.slice(over) };
    over -= part.sent.length;
  }
  return next;
}

// ---- which answers a page listens to

/** What an open page knows of its own sends. They are numbered from 1. */
export type SendLog = {
  made: number;
  lastRead: number;
  /** The last send made before the page took over a record another tab stored. */
  recordTaken: number;
  /** The same for each part it took from the server. */
  partTaken: Record<string, number>;
};
export const NO_SENDS: SendLog = { made: 0, lastRead: 0, recordTaken: 0, partTaken: {} };

export const sendMade = (log: SendLog): SendLog => ({ ...log, made: log.made + 1 });
export const recordTaken = (log: SendLog): SendLog => ({ ...log, recordTaken: log.made });
export const partTaken = (log: SendLog, part: string): SendLog => ({
  ...log,
  partTaken: { ...log.partTaken, [part]: log.made },
});
export const answerRead = (log: SendLog, send: number): SendLog => ({
  ...log,
  lastRead: Math.max(log.lastRead, send),
});

/**
 * Whether the answer to `send` still says something about this part of the page: not once a later
 * send's answer was read, nor when what the page shows came from elsewhere since.
 */
export function answerCounts(log: SendLog, send: number, part: string): boolean {
  return send >= log.lastRead && send > log.recordTaken && send > (log.partTaken[part] ?? 0);
}

// ---- the server's list

/** `added` put last, in their order; each kind keeps its newest. */
function hold(part: HeldPart, added: readonly HeldPrint[], limits: AgreedLimits): HeldPart {
  const all = new Map(part.held.map(entry => [entry.print, entry]));
  for (const { print, stored } of added) {
    if (!print) continue;
    const before = all.get(print);
    all.delete(print);
    all.set(print, { print, stored: stored || Boolean(before?.stored) });
  }
  const left = { stored: limits.heldPerKind, named: limits.heldPerKind };
  const held = [...all.values()]
    .reverse()
    .filter(entry => (left[entry.stored ? 'stored' : 'named'] -= 1) >= 0)
    .reverse();
  return { ...part, held, forgot: part.forgot || held.length < all.size };
}

/**
 * The server's part before anything is decided, `found` being what is stored now. Usually what it
 * stored last. Otherwise an older version of the app wrote it, or an older copy was put back:
 * then what came after it is forgotten, so a browser that still has it is asked about it.
 */
export function heldNow(
  part: HeldPart | undefined,
  found: string,
  limits: AgreedLimits = AGREED_LIMITS
): HeldPart {
  const before = part ?? { live: '', held: [], forgot: false };
  if (part && before.live === found) return before;
  if (!found) return { live: '', held: [], forgot: before.forgot || before.held.length > 0 };
  const at = before.held.findIndex(entry => entry.print === found);
  if (at >= 0) {
    const held = before.held.slice(0, at + 1);
    return { live: found, held, forgot: before.forgot || held.length < before.held.length };
  }
  // Not in a list that has forgotten something: it may be one of those, put back.
  const known = before.forgot ? { ...before, held: [] } : before;
  return hold({ ...known, live: found }, [{ print: found, stored: true }], limits);
}

/** After a send was stored: `here` came in, `live` is what the server then held (also joined). */
export function heldAfterSend(
  part: HeldPart,
  send: { here: string; sent?: readonly string[]; live: string },
  limits: AgreedLimits = AGREED_LIMITS
): HeldPart {
  const named = (send.sent ?? []).filter(print => print !== send.here && print !== send.live);
  return hold(
    { ...part, live: send.live },
    [
      ...named.map(print => ({ print, stored: false })),
      { print: send.here, stored: true },
      { print: send.live, stored: true },
    ],
    limits
  );
}

/**
 * After the person chose `live`. The copies not chosen count as held only now: while the question
 * is open, another browser with one of them isn't behind.
 */
export function heldAfterChoice(
  part: HeldPart,
  choice: { live: string; others: readonly string[] },
  limits: AgreedLimits = AGREED_LIMITS
): HeldPart {
  return hold(
    { ...part, live: choice.live },
    [...choice.others, choice.live].map(print => ({ print, stored: true })),
    limits
  );
}
