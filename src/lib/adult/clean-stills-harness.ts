/**
 * For tests about something else: what a still that reads as clean gets from the check with a model,
 * and what is on record once it has. (A still is asked about age and bare skin even so.)
 */

import type { setUntracedCheckDepsForTests } from './untraced-file-check-server';

type Deps = NonNullable<Parameters<typeof setUntracedCheckDepsForTests>[0]>;

const PASSES = {
  available: true,
  reply: { answer: 'yes', confidence: 95, people: 1, youngestAge: 30, bare: 'no' },
};

/** The stand-ins, with a model that passes a still they read as clean. Everything else: theirs. */
export function cleanStillsPass<T extends Deps>(deps: T): T {
  let clean = false;
  return {
    ...deps,
    classify: async (...input: Parameters<NonNullable<Deps['classify']>>) => {
      const read = await deps.classify!(...input);
      clean = read.flag === 'clean';
      return read;
    },
    ask: async (...input: Parameters<NonNullable<Deps['ask']>>) =>
      clean && input[1] ? (PASSES as never) : deps.ask!(...input),
  };
}

/** On record: these bytes were read as clean, and passed both questions. */
export function stillPassed(
  owners: Pick<typeof import('../sqlite/comfy-file-owners'), 'writeComfyFileCheck'>,
  key: string,
  sha256: string,
  why = 'the picture read as clean'
) {
  owners.writeComfyFileCheck(key, sha256, 'clear', why);
  owners.writeComfyFileCheck(`gate:${key}`, sha256, 'clear', 'asked=age,ages,bare|it passed');
}

/** On record: these bytes were read as clean, and nobody is in them (see nobodyInThem). */
export function stillHasNobody(
  owners: Pick<typeof import('../sqlite/comfy-file-owners'), 'writeComfyFileCheck'>,
  key: string,
  sha256: string
) {
  owners.writeComfyFileCheck(key, sha256, 'clear', 'read as clean');
  owners.writeComfyFileCheck(`gate:${key}`, sha256, 'clear', 'asked=bare|nobody in it');
}

/**
 * On record from here on: nobody is in the stills asked about so far. Enough for a still that needs
 * no full check, and for no other: a row about what needs the full check starts from it.
 */
export async function nobodyInThem(): Promise<void> {
  const { getStudioDb } = await import('../sqlite/studio-db');
  const { NOBODY_WHY } = await import('./server-verdict-server');
  getStudioDb()
    .prepare(
      "UPDATE comfy_file_checks SET reason = ? WHERE state = 'clear' AND file_key LIKE 'gate:%'"
    )
    .run(`asked=bare|${NOBODY_WHY}`);
}
