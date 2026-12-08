/**
 * The Node-only half of instrumentation.ts. Imported only inside an
 * `if (process.env.NEXT_RUNTIME === 'nodejs')` block there: Next also compiles instrumentation for
 * the edge runtime, and an early `return` for edge didn't stop webpack following these imports to
 * Node builtins (node:crypto from the generated session secret, 2026-10-14).
 */
export async function registerNode(
  startServerScheduledBatchLoop: () => void,
  postInstrumentationRoute: (path: string, body?: unknown) => Promise<void>
) {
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

  // The server's adult check (adult-check-worker-server.ts): the only way a hold comes off.
  // Pictures waiting in its queue are checked one at a time while no run renders and the LLM is
  // free — the queue is in the database, so a restart picks it up where it was.
  if (process.env.PROMPT_DATA_DIR?.trim() && process.env.CASTCUT_ADULT_CHECK_WORKER !== 'off') {
    let checking = false;
    const adultCheckTimer = setInterval(() => {
      if (checking) return;
      checking = true;
      void (async () => {
        const { isServerStorageEnabled } = await import('@/lib/storage/server-storage');
        if (!isServerStorageEnabled()) return;
        const { realAdultCheckWorkerDeps, tickAdultCheckWorker } =
          await import('@/lib/adult/adult-check-worker-server');
        const deps = await realAdultCheckWorkerDeps();
        // A few in a row while there is work and the LLM stays free.
        for (let step = 0; step < 5; step += 1) {
          const outcome = await tickAdultCheckWorker(deps);
          if (outcome === 'idle' || outcome === 'busy') break;
        }
      })()
        .catch(error => console.warn('[adult-check] tick failed', error))
        .finally(() => {
          checking = false;
        });
    }, 15_000);
    adultCheckTimer.unref?.();
  }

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

  // Cut's render queue (cut-render-queue-server.ts): what was waiting, or rendering when the
  // server stopped, renders again without waiting for a Cut page to open.
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const rendersTimer = setTimeout(() => {
      // Through its route: the queue is Play's, and this file is shared.
      void postInstrumentationRoute('/api/cut/renders/resume').catch(error =>
        console.warn('[cut-renders] resume failed', error)
      );
    }, 30_000);
    rendersTimer.unref?.();
  }

  // The episode writer (writer-job-server.ts): a screenplay being written when the server stopped
  // carries on from its last scene, without waiting for its page to open.
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const writerTimer = setTimeout(() => {
      void postInstrumentationRoute('/api/script-episode/writer/resume').catch(error =>
        console.warn('[writer] resume failed', error)
      );
      // The episode autopilot's steps before the run (autopilot-job-server.ts): from the next one.
      void postInstrumentationRoute('/api/script-episode/autopilot/resume').catch(error =>
        console.warn('[autopilot] resume failed', error)
      );
      // Cut's lines being read (line-read-job-server.ts): carried on from the next line.
      void postInstrumentationRoute('/api/film/read-lines/job/resume').catch(error =>
        console.warn('[read-lines] resume failed', error)
      );
      // A run's lines read ahead of its cut (cut-ready-server.ts): planned again, or waited for.
      void postInstrumentationRoute('/api/film/ready-to-cut/resume').catch(error =>
        console.warn('[cut-ready] resume failed', error)
      );
    }, 30_000);
    writerTimer.unref?.();
  }

  // Scene runs the server was rendering when it stopped (FINISHING_PLAN Phase 3): picked up
  // again once the app is up — each waits for the take it had in flight, never queues a second.
  if (process.env.PROMPT_DATA_DIR?.trim() && process.env.CASTCUT_SERVER_RUNS !== 'off') {
    const resumeTimer = setTimeout(() => {
      // Through its route: the runner is Play's, and this file is shared.
      void postInstrumentationRoute('/api/scene-runs/server/resume').catch(error =>
        console.warn('[server-run] resume failed', error)
      );
    }, 30_000);
    resumeTimer.unref?.();
  }

  // The built-in LLM's hooks (llm-local.ts): LLM calls find it, start it on demand.
  await import('@/lib/llm/local-server');

  if (process.env.SERVER_USER_MAINTENANCE === 'true') {
    const maintenanceIntervalMin = Number(process.env.SERVER_USER_MAINTENANCE_INTERVAL_MIN ?? '15');
    const maintenanceMs = Math.max(5, maintenanceIntervalMin) * 60_000;

    const timer = setInterval(() => {
      void postInstrumentationRoute('/api/maintenance/run').catch(error => {
        console.error('[server-user-maintenance]', error);
      });
    }, maintenanceMs);
    timer.unref?.();
  }
}
