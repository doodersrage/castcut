/**
 * The Node-only half of instrumentation.ts. Imported only inside an
 * `if (process.env.NEXT_RUNTIME === 'nodejs')` block there: Next also compiles instrumentation for
 * the edge runtime, and an early `return` for edge didn't stop webpack following these imports to
 * Node builtins (node:crypto from the generated session secret, 2026-10-14).
 */
/**
 * Tick cadence for the scheduler wake-up. Actual run spacing is gated inside
 * tickServerScheduledBatch (server-scheduled-batch.ts) via its lastRunAt.
 */
const SERVER_SCHEDULED_BATCH_TICK_MS = 60_000;

/**
 * How long after start the work the server was doing is picked up again: 30 s, so the app is up
 * and answering first. CASTCUT_STARTUP_RESUME_DELAY_MS changes it (0–600000; the restart e2e).
 */
function startupResumeDelayMs(): number {
  const raw = process.env.CASTCUT_STARTUP_RESUME_DELAY_MS?.trim();
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? Math.min(600_000, Math.max(0, Math.floor(value))) : 30_000;
}

/**
 * The scheduled batch's tick, in-process (it is shared code, as this file is): before #171 it
 * went through /api/scheduled-batch/run, which sign-in refused when no PROMPT_API_TOKEN was set.
 * A failure is logged each time and said to the administrator once per start.
 */
function startServerScheduledBatchLoop(): void {
  let running = false;
  let said = false;
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    running = true;
    void (async () => {
      const { tickServerScheduledBatch } = await import('@/lib/batch/server-scheduled-batch');
      await tickServerScheduledBatch();
    })()
      .catch(async error => {
        console.error('[server-scheduled-batch]', error);
        if (said) return;
        said = true;
        const { noticeOwnCallFailed } = await import('@/lib/server/startup-calls-server');
        await noticeOwnCallFailed({
          key: 'scheduled-batch',
          title: "The scheduled batch didn't run",
          reason: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
      });
  }, SERVER_SCHEDULED_BATCH_TICK_MS);
  timer.unref?.();
}

export async function registerNode() {
  const {
    assertSecureExposureOrThrow,
    isInsecureAuthExplicitlyAllowed,
    isNetworkExposedDeployment,
  } = await import('@/lib/checks/bind-exposure-check');
  const { isAuthExplicitlyEnabled } = await import('@/lib/auth/config');
  if (isInsecureAuthExplicitlyAllowed()) {
    // Still surface what would have failed so operators notice the escape hatch.
    const { isUsingInsecureSessionSecret, INSECURE_SESSION_SECRET_WARNING } =
      await import('@/lib/user/session-secret-check');
    const { isUsingDefaultAdminCredentials, getDefaultAdminCredentialsWarning } =
      await import('@/lib/user/default-admin-check');
    const { AUTH_OFF_EXPOSED_ERROR } = await import('@/lib/checks/bind-exposure-check');
    if (isUsingInsecureSessionSecret()) {
      console.warn(`[security] PROMPT_ALLOW_INSECURE_AUTH=1 — ${INSECURE_SESSION_SECRET_WARNING}`);
    }
    if (isUsingDefaultAdminCredentials()) {
      console.warn(
        `[security] PROMPT_ALLOW_INSECURE_AUTH=1 — ${getDefaultAdminCredentialsWarning()}`
      );
    }
    if (!isAuthExplicitlyEnabled() && isNetworkExposedDeployment()) {
      console.warn(`[security] PROMPT_ALLOW_INSECURE_AUTH=1 — ${AUTH_OFF_EXPOSED_ERROR}`);
    }
  } else {
    assertSecureExposureOrThrow();
  }

  // This process's key for its own calls to its own routes (auth/internal-call-server.ts): made
  // before any of them, kept in memory only.
  const { beginInternalCalls } = await import('@/lib/auth/internal-call-server');
  beginInternalCalls();
  const { startupCall } = await import('@/lib/server/startup-calls-server');

  startServerScheduledBatchLoop();

  // Keep the app's own copies of the ComfyUI pictures saved data names (Cast plates, clothing),
  // so a switch to another ComfyUI install does not lose them. Once, a minute after start.
  const inputStoreTimer = setTimeout(() => {
    void (async () => {
      const { backfillComfyInputStore } = await import('@/lib/comfyui/input-store-backfill-server');
      const { getComfyUiBaseUrl } = await import('@/lib/comfyui/client');
      const outcome = await backfillComfyInputStore({ baseUrl: getComfyUiBaseUrl() });
      if (outcome.kept > 0) {
        console.info(`[comfy-inputs] kept ${outcome.kept} of ${outcome.named} saved pictures`);
      }
    })().catch(error => console.warn('[comfy-inputs] backfill failed', error));
  }, 60_000);
  inputStoreTimer.unref?.();

  // Adult marks tied to each picture's content (adult-seal.ts): marks from before have no hash —
  // once per data folder, in the background, resumable; a notice and a log line say the counts.
  const adultHashTimer = setTimeout(() => {
    void (async () => {
      const { isServerStorageEnabled } = await import('@/lib/storage/server-storage');
      if (!isServerStorageEnabled()) return;
      const { runAdultHashRollout } = await import('@/lib/gallery/adult-seal-server');
      const { getComfyUiBaseUrl } = await import('@/lib/comfyui/client');
      const trust = process.env.CASTCUT_ADULT_ROLLOUT_TRUST_MTIMES?.trim().toLowerCase();
      await runAdultHashRollout({
        baseUrl: getComfyUiBaseUrl(),
        trustTimes: trust === '1' || trust === 'true' || trust === 'yes',
        log: line => console.info(line),
      });
    })().catch(error => console.warn('[adult-hash] rollout failed', error));
  }, 90_000);
  adultHashTimer.unref?.();

  // The server's watch over Queue-all runs (FINISHING_PLAN Phase 3): their finished takes kept,
  // lost ones queued again — the page can be closed. Once a minute, with server storage.
  if (process.env.PROMPT_DATA_DIR?.trim() && process.env.CASTCUT_RUN_WATCH !== 'off') {
    let watching = false;
    const runWatchTimer = setInterval(() => {
      if (watching) return;
      watching = true;
      void (async () => {
        const { tickRunWatcher } = await import('@/lib/server/run-watcher-server');
        await tickRunWatcher();
      })()
        .catch(error => console.warn('[run-watch] tick failed', error))
        .finally(() => {
          watching = false;
        });
    }, 60_000);
    runWatchTimer.unref?.();
  }

  // Work the server was doing when it stopped, picked up again once the app is up. Through Play's
  // routes (this file is shared and may not import Play), as the server itself: startupCall sends
  // the operator's token or this process's internal key, and says a call that fails (#171).
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const resumeTimer = setTimeout(() => {
      // Cut's render queue (cut-render-queue-server.ts): what was waiting, or rendering when the
      // server stopped, renders again without waiting for a Cut page to open.
      void startupCall('/api/cut/renders/resume', "Cut's renders");
      // The episode writer (writer-job-server.ts): a screenplay being written when the server
      // stopped carries on from its last scene, without waiting for its page to open.
      void startupCall('/api/script-episode/writer/resume', 'The episode writer');
      // The episode autopilot's steps before the run (autopilot-job-server.ts): from the next one.
      void startupCall('/api/script-episode/autopilot/resume', 'The episode autopilot');
      // Cut's lines being read (line-read-job-server.ts): carried on from the next line.
      void startupCall('/api/film/read-lines/job/resume', "Cut's line reads");
      // A run's lines read ahead of its cut (cut-ready-server.ts): planned again, or waited for.
      void startupCall('/api/film/ready-to-cut/resume', 'Reading lines ahead of the cut');
      // Scene runs the server was rendering when it stopped (FINISHING_PLAN Phase 3): each waits
      // for the take it had in flight, never queues a second.
      if (process.env.CASTCUT_SERVER_RUNS !== 'off') {
        void startupCall('/api/scene-runs/server/resume', 'Scene runs');
      }
    }, startupResumeDelayMs());
    resumeTimer.unref?.();
  }

  // The built-in LLM's hooks (llm-local.ts): LLM calls find it, start it on demand.
  await import('@/lib/llm/local-server');

  if (process.env.SERVER_USER_MAINTENANCE === 'true') {
    const maintenanceIntervalMin = Number(process.env.SERVER_USER_MAINTENANCE_INTERVAL_MIN ?? '15');
    const maintenanceMs = Math.max(5, maintenanceIntervalMin) * 60_000;

    let said = false;
    const timer = setInterval(() => {
      // In-process (shared code, as this file is): its route was refused by sign-in without a
      // PROMPT_API_TOKEN (#171).
      void (async () => {
        const { runServerUserMaintenance } = await import('@/lib/server/server-user-maintenance');
        await runServerUserMaintenance();
      })().catch(async error => {
        console.error('[server-user-maintenance]', error);
        if (said) return;
        said = true;
        const { noticeOwnCallFailed } = await import('@/lib/server/startup-calls-server');
        await noticeOwnCallFailed({
          key: 'user-maintenance',
          title: "The server's user maintenance didn't run",
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    }, maintenanceMs);
    timer.unref?.();
  }
}
