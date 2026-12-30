import { postOwnRoute } from './lib/server/own-call';

/** The scheduled batch's tick and user maintenance: POSTs to the server's own routes (own-call.ts). */
async function postInstrumentationRoute(path: string, body?: unknown): Promise<void> {
  await postOwnRoute(path, body);
}

/**
 * Tick cadence for the scheduler wake-up. Actual run spacing is gated by
 * `shouldRunServerScheduledBatch` / lastRunAt: here before the call (`isDue`, from registerNode),
 * so nothing is asked, or refused, when nothing is scheduled (#632), and again inside
 * `/api/scheduled-batch/run`.
 *
 * Important: keep this file free of direct imports of nodemailer / server-storage
 * graphs — Next's instrumentation compile can otherwise try to resolve Node builtins
 * (`stream`, `fs`, …) in a browser-like context.
 */
const SERVER_SCHEDULED_BATCH_TICK_MS = 60_000;

function startServerScheduledBatchLoop(
  isDue: () => Promise<boolean>,
  onError?: (error: unknown) => void
): void {
  let running = false;

  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    void (async () => {
      if (await isDue()) {
        await postInstrumentationRoute('/api/scheduled-batch/run', { gated: true });
      }
    })()
      .catch(error => {
        console.error('[server-scheduled-batch]', error);
        onError?.(error);
      })
      .finally(() => {
        running = false;
      });
  }, SERVER_SCHEDULED_BATCH_TICK_MS);
  timer.unref?.();
}

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Play's resume functions, registered before registerNode starts the timer that runs them.
    // A wiring that fails to load leaves the registry empty, which start-up says (a notice).
    try {
      await import('./instrumentation-play');
    } catch (error) {
      console.error('[startup] Play start-up wiring failed to load:', error);
    }
    const { registerNode } = await import('./instrumentation-node');
    await registerNode(startServerScheduledBatchLoop, postInstrumentationRoute);
  }
}
