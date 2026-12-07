'use client';

import { useEffect } from 'react';
import {
  runEndNotice,
  runRecheckPending,
  normalizeSceneRun,
  type SceneRun,
} from '@/lib/day/scene-run';
import {
  appliedServerSeq,
  applyServerRunTakes,
  fetchServerRunPatches,
} from '@/lib/day/run-patches-client';
import { announceRunEnd } from '@/lib/day/run-notice-client';
import { loadSettingsCache } from '@/lib/settings/cache';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { noteSceneRunEnded, tagHeldBackAfterRun } from '@/lib/gallery/auto-vision-tags';

/** How often a going run is asked after, on a page with no runner (seconds). */
const WATCH_EVERY_MS = 20_000;

/**
 * The run's end said on any page (Script brief item 6, addition 5): a run the server renders goes
 * on with no page open, so on Cut, Cast or the Gallery nothing heard it end. This asks the server
 * how a going run stands — reading its newest patches, applying nothing (the runner does that when
 * Script, Shot or Short opens) — and when it is done or stopped, says so with a link to Script.
 * Said once (announceRunEnd): the runner, if mounted, says the same end and only one shows.
 */
export default function RunEndWatcher() {
  useEffect(() => {
    let stopped = false;
    // Newest patch seen per run, and the state it was in: a run seen going that is then over —
    // and whether its missed checks were still to run again (run-recheck-server.ts).
    const seen = new Map<string, { seq: number; state: SceneRun['state']; recheck?: boolean }>();
    const check = async () => {
      const raw = (loadSettingsCache().tools as { scene?: { run?: unknown } } | undefined)?.scene
        ?.run;
      const stored = normalizeSceneRun(raw);
      // No run going (or it ended): the takes it landed are tagged now (auto-vision-tags.ts).
      const catchUp = () => tagHeldBackAfterRun(loadComfyGallery());
      if (!stored || (!stored.onServer && stored.state !== 'running')) return void catchUp();
      if (!stored.onServer) return;
      const before = seen.get(stored.id) ?? {
        seq: appliedServerSeq(stored.id),
        state: stored.state,
        recheck: runRecheckPending(stored),
      };
      if (before.state !== 'running' && !before.recheck) {
        seen.set(stored.id, { ...before, state: stored.state });
        catchUp();
        return;
      }
      const answer = await fetchServerRunPatches(stored.id, before.seq);
      if (stopped || !answer) return;
      let latest: SceneRun | null = null;
      let seq = before.seq;
      for (const row of answer.patches) {
        seq = Math.max(seq, row.seq);
        const patch = row.patch as { run?: unknown; takes?: unknown };
        const run = normalizeSceneRun(patch.run);
        if (run) latest = run;
        // The re-check's results (the run over): its takes' checks on the Gallery here too —
        // merged, so the runner applying them again changes nothing.
        if (run?.recheck && run.state !== 'running' && Array.isArray(patch.takes)) {
          await applyServerRunTakes(
            patch.takes as Parameters<typeof applyServerRunTakes>[0],
            undefined,
            { characterId: run.castId }
          ).catch(() => undefined);
        }
      }
      const now = latest ?? stored;
      seen.set(stored.id, { seq, state: now.state, recheck: runRecheckPending(now) });
      // Its end said once, when it was seen going (not again while its checks run again).
      if (before.state !== 'running') return;
      const notice = runEndNotice('running', now);
      if (notice) announceRunEnd(now, notice, now.castId);
      if (now.state !== 'running') {
        noteSceneRunEnded(now.id);
        catchUp();
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), WATCH_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
