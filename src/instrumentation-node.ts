/**
 * The Node-only half of instrumentation.ts. Imported only inside an
 * `if (process.env.NEXT_RUNTIME === 'nodejs')` block there: Next also compiles instrumentation for
 * the edge runtime, and an early `return` for edge didn't stop webpack following these imports to
 * Node builtins (node:crypto from the generated session secret, 2026-10-14).
 */
/**
 * How long after start the work the server was doing is picked up again: 30 s, so the app is up
 * and answering first. CASTCUT_STARTUP_RESUME_DELAY_MS changes it (0–600000; the restart e2e).
 */
function startupResumeDelayMs(): number {
  const raw = process.env.CASTCUT_STARTUP_RESUME_DELAY_MS?.trim();
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? Math.min(600_000, Math.max(0, Math.floor(value))) : 30_000;
}

export async function registerNode(
  startServerScheduledBatchLoop: (
    isDue: () => Promise<boolean>,
    onError?: (error: unknown) => void
  ) => void,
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

  // A batch is due (scheduled, its time come): only then does the tick call its route. A schedule
  // that can't be read fails the tick. The first failed tick this start is said to the
  // administrator (a notice naming why).
  const scheduledBatchDue = async () =>
    (await import('@/lib/batch/server-scheduled-batch')).serverScheduledBatchDue();
  startServerScheduledBatchLoop(scheduledBatchDue, error => {
    void (async () => {
      const { noticeOwnRouteFailed } = await import('@/lib/server/own-call-notice-server');
      const { runningServerScheduledBatch } = await import('@/lib/batch/server-scheduled-batch');
      // The call gave up on a batch that is still running (#668): said only if that batch fails.
      const running = runningServerScheduledBatch();
      if (!running) return noticeOwnRouteFailed('scheduled-batch', error);
      await running.catch(failed => noticeOwnRouteFailed('scheduled-batch', failed));
    })().catch(() => undefined);
  });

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

  // Pictures MCP clients asked for whose picture check a restart cut short: started again, and
  // any whose answer came already settled (a withheld one holds its Gallery entry). Once, soon.
  const pictureIntentTimer = setTimeout(() => {
    void (async () => {
      const { isServerStorageEnabled } = await import('@/lib/storage/server-storage');
      if (!isServerStorageEnabled()) return;
      const { resumePictureCheckIntents } = await import('@/lib/adult/untraced-egress-server');
      await resumePictureCheckIntents(true);
    })().catch(error => console.warn('[file-owner] picture check intents not resumed', error));
  }, 30_000);
  pictureIntentTimer.unref?.();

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

  // Work the server was doing when it stopped (#171): Scene runs, Cut's renders, the episode
  // writer and the rest, resumed in this process by the functions registered with the registry
  // (Play's: instrumentation-play.ts, loaded before this). No call over HTTP, so sign-in has
  // nothing to refuse. One that fails, or none registered, is logged and said in a danger notice.
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const resumeTimer = setTimeout(() => {
      void (async () => {
        const { runStartupResumes } = await import('@/lib/server/startup-resume-registry');
        const { noticeOwnCallFailed } = await import('@/lib/server/own-call-notice-server');
        await runStartupResumes({ notice: noticeOwnCallFailed });
      })().catch(error => console.warn('[startup] resume failed', error));
    }, startupResumeDelayMs());
    resumeTimer.unref?.();
  }

  // The background picture check over what waits for its first server verdict since P3 (adult/
  // background-picture-check-server.ts): low priority, after the runs are picked up; it waits
  // while a run renders or the LLM is busy. In this process, as the runs are (#171); one that fails
  // is said to the administrator.
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const picturePassTimer = setTimeout(() => {
      void (async () => {
        const { startPictureCheckPassAtStartup } =
          await import('@/lib/adult/background-picture-check-server');
        const { noticeOwnCallFailed } = await import('@/lib/server/own-call-notice-server');
        await startPictureCheckPassAtStartup(noticeOwnCallFailed);
      })().catch(error => console.warn('[picture-check-pass] start failed', error));
    }, 120_000);
    picturePassTimer.unref?.();
  }

  // The adult check asked beforehand about the older pictures, while ComfyUI is idle (adult/
  // older-pictures-check-server.ts).
  if (process.env.PROMPT_DATA_DIR?.trim()) {
    const olderTimer = setTimeout(() => {
      void (async () => {
        const { startOlderPicturesAtStartup } =
          await import('@/lib/adult/older-pictures-check-server');
        const { noticeOwnCallFailed } = await import('@/lib/server/own-call-notice-server');
        await startOlderPicturesAtStartup(noticeOwnCallFailed);
      })().catch(error => console.warn('[older-pictures] start failed', error));
    }, 180_000);
    olderTimer.unref?.();
  }

  // The built-in LLM's hooks (llm-local.ts): LLM calls find it, start it on demand.
  await import('@/lib/llm/local-server');

  if (process.env.SERVER_USER_MAINTENANCE === 'true') {
    const maintenanceIntervalMin = Number(process.env.SERVER_USER_MAINTENANCE_INTERVAL_MIN ?? '15');
    const maintenanceMs = Math.max(5, maintenanceIntervalMin) * 60_000;

    const timer = setInterval(() => {
      void postInstrumentationRoute('/api/maintenance/run').catch(error => {
        console.error('[server-user-maintenance]', error);
        void import('@/lib/server/own-call-notice-server')
          .then(({ noticeOwnRouteFailed }) => noticeOwnRouteFailed('maintenance', error))
          .catch(() => undefined);
      });
    }, maintenanceMs);
    timer.unref?.();
  }
}
