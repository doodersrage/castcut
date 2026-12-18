/**
 * A run's bundle at Start, sent once the page knows whether Adult is on (2026-12-12). Render the
 * short mounts its runner (ShortRun) and starts the run at once; that runner's Adult status
 * (useNsfwGeneratorStatus, read from /api/health when the public flag was not built in) had not
 * answered, so the bundle said Adult off and the server refused every take of an Adult Short.
 * An adult run waits for the status, up to `timeoutMs`; a bundle captured after that wait still
 * says "not known" (pageAdultBundleSetting), and the server uses its own setting.
 */
export const RUN_START_ADULT_WAIT_MS = 15_000;

/** Said on the run's controls while Start waits for it. */
export const RUN_START_ADULT_WAITING = 'Checking whether Adult is on for this install…';

export async function captureRunBundleWhenAdultKnown<B>(input: {
  capture: () => B;
  isAdult: (bundle: B) => boolean;
  /** The page's Adult status has answered (or given up after its retries). */
  ready: () => boolean;
  /** The page was left: nothing is sent. */
  left: () => boolean;
  timeoutMs?: number;
  stepMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Told when the wait starts and ends (the controls say RUN_START_ADULT_WAITING meanwhile). */
  onWaiting?: (waiting: boolean) => void;
}): Promise<B | null> {
  const first = input.capture();
  if (input.ready() || !input.isAdult(first)) return first;
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = now() + (input.timeoutMs ?? RUN_START_ADULT_WAIT_MS);
  input.onWaiting?.(true);
  try {
    while (!input.ready() && now() < deadline) {
      await sleep(input.stepMs ?? 250);
      if (input.left()) return null;
    }
  } finally {
    input.onWaiting?.(false);
  }
  return input.capture();
}
