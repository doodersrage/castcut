/**
 * Work the server was doing when it stopped, picked up again at start (#171): Scene runs, Cut's
 * renders, the episode writer and the rest. Each owner registers its resume function here
 * (Play's in src/instrumentation-play.ts, which instrumentation.ts loads before registerNode),
 * and instrumentation-node.ts runs them all once, in this process: no call over HTTP, so sign-in
 * has nothing to refuse and no token goes anywhere.
 *
 * Each runs on its own: one that throws is logged and said (`notice`), and the others still run.
 * Nothing registered at all is said too. Each is said once per start. Node-only, shared code:
 * the functions come in by registration, so this file imports no Play code.
 */

export type StartupResume = {
  /** The work, as a notice names it: "Cut's renders". */
  label: string;
  run: () => unknown;
};

export type StartupResumeNotice = (input: {
  /** Said once per start for each key. */
  key: string;
  title: string;
  reason: string;
}) => unknown;

/** The resume functions and what was said this start (on globalThis: one per process). */
type Holder = {
  resumes: Map<string, StartupResume>;
  said: Set<string>;
  /** This app has no Play (the classic core): nothing to resume, nothing to say. */
  none?: boolean;
};

const HOLDER_KEY = Symbol.for('castcut.startupResumes');

function holder(): Holder {
  const scope = globalThis as { [HOLDER_KEY]?: Holder };
  return (scope[HOLDER_KEY] ??= { resumes: new Map(), said: new Set() });
}

/** Register `name`'s resume; registering a name again replaces it. */
export function registerStartupResume(name: string, resume: StartupResume): void {
  const key = name.trim();
  if (!key) throw new Error('A start-up resume needs a name.');
  holder().resumes.set(key, resume);
}

/**
 * An app with nothing to resume (the classic core, which has no Play): start-up then says nothing
 * about an empty registry.
 */
export function declareNoStartupResumes(): void {
  holder().none = true;
}

/** The names registered, in the order they were first registered. */
export function startupResumeNames(): string[] {
  return [...holder().resumes.keys()];
}

/** Test hook: nothing registered, nothing said (as a new process). */
export function resetStartupResumesForTest(): void {
  holder().resumes.clear();
  holder().said.clear();
  holder().none = false;
}

/**
 * The one resume an e2e run makes fail (CASTCUT_E2E_RESUME_FAULT), to see it said. Only in a
 * Playwright build: NEXT_PUBLIC_PLAYWRIGHT is inlined at build time (next.config.base.cjs), so a
 * release build never reads the variable.
 */
function faultFor(): string | null {
  if (process.env.NEXT_PUBLIC_PLAYWRIGHT !== '1') return null;
  return process.env.CASTCUT_E2E_RESUME_FAULT?.trim() || null;
}

const RESTART_AGAIN = 'Once that is fixed, restarting the app picks the work up again.';

async function say(
  notice: StartupResumeNotice | undefined,
  input: { key: string; title: string; reason: string }
): Promise<void> {
  const { said } = holder();
  if (said.has(input.key)) return;
  said.add(input.key);
  try {
    await notice?.(input);
  } catch (error) {
    console.warn('[startup] could not say what did not resume:', error);
  }
}

/**
 * Run every registered resume, each in its own try/catch, side by side. Resolves when all have
 * settled, with the names that ran and those that failed; never throws.
 */
export async function runStartupResumes(
  options: { notice?: StartupResumeNotice } = {}
): Promise<{ resumed: string[]; failed: string[] }> {
  const entries = [...holder().resumes.entries()];
  if (entries.length === 0) {
    if (holder().none) return { resumed: [], failed: [] };
    console.warn("[startup] Nothing is registered to resume the server's work after a restart.");
    await say(options.notice, {
      key: 'startup-resume:none',
      title: "Work stopped by the restart didn't resume",
      reason: `Nothing was registered to pick up Scene runs, Cut's renders or the episode writer at start (instrumentation-play.ts). ${RESTART_AGAIN}`,
    });
    return { resumed: [], failed: [] };
  }
  const fault = faultFor();
  const resumed: string[] = [];
  const failed: string[] = [];
  await Promise.all(
    entries.map(async ([name, resume]) => {
      try {
        if (fault === name) throw new Error('Made to fail for an e2e run.');
        await resume.run();
        resumed.push(name);
      } catch (error) {
        failed.push(name);
        const detail = error instanceof Error ? error.message : String(error);
        console.warn(`[startup] ${resume.label} didn't resume: ${detail}`);
        await say(options.notice, {
          key: `startup-resume:${name}`,
          title: `${resume.label} didn't resume after the restart`,
          reason: `${detail} ${RESTART_AGAIN}`,
        });
      }
    })
  );
  return { resumed, failed };
}
