/**
 * The ComfyUI a server run renders on: the one its bundle names, when this server is configured
 * with it (server/engine-addresses.ts), else the configured one. Applied when a bundle arrives
 * (api/scene-runs/bundle) and at every read of a stored one (readServerRunBundle), so a bundle
 * stored with an address the server no longer uses still runs. Nothing stored is rewritten.
 */
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { isConfiguredComfyUiAddress } from '@/lib/server/engine-addresses';
import { readRunBundle } from '@/lib/sqlite/scene-run-bundles';
import { normalizeRunBundle, type RunBundle } from './run-bundle';

/** Said once in What it did when the run's jobs go to another ComfyUI than its settings name. */
export const RUN_COMFY_NOTE =
  "Rendered on a ComfyUI this server is set up with: an address in this run's settings isn't one of them.";

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Whether the queue would take this address some other way (a container's loopback default). */
function queueTakesIt(address: string): boolean {
  try {
    getComfyUiBaseUrl({ apiUrl: address });
    return true;
  } catch {
    return false;
  }
}

/**
 * The bundle with only configured ComfyUI addresses: an unconfigured one (Settings' own, or the
 * one its identity picture is pinned to) is left blank, which every reader takes as the server's
 * ComfyUI. When that moves the run's jobs, its run carries RUN_COMFY_NOTE. Returns `bundle` when
 * nothing changes.
 */
export function withConfiguredRunComfy(bundle: RunBundle): RunBundle {
  const { queue } = bundle;
  if (!queue) return bundle;
  const own = textOf(queue.comfyUi.apiUrl);
  const pinned = textOf(queue.shared.ipAdapterComfyUrl);
  const dropOwn = Boolean(queue.comfyUi.apiUrl) && !isConfiguredComfyUiAddress(own);
  const dropPinned = Boolean(queue.shared.ipAdapterComfyUrl) && !isConfiguredComfyUiAddress(pinned);
  if (!dropOwn && !dropPinned) return bundle;
  // "Server defaults" never queues to Settings' address; a pin counts only with its picture.
  const moved =
    (dropOwn && own && !queue.comfyUi.useServerDefaults && !queueTakesIt(own)) ||
    (dropPinned && pinned && textOf(queue.shared.ipAdapterImageFilename) && !queueTakesIt(pinned));
  const next: RunBundle = {
    ...bundle,
    queue: {
      ...queue,
      ...(dropOwn ? { comfyUi: { ...queue.comfyUi, apiUrl: '' } } : {}),
      ...(dropPinned ? { shared: { ...queue.shared, ipAdapterComfyUrl: undefined } } : {}),
    },
  };
  return moved ? withComfyNote(next) : next;
}

type NotedRun = { planNotes?: unknown };

function pageRunOf(bundle: RunBundle): NotedRun | null {
  const run = bundle.page?.sceneTool.run;
  return run && typeof run === 'object' ? (run as NotedRun) : null;
}

const notesOf = (run: NotedRun | null): unknown[] =>
  Array.isArray(run?.planNotes) ? run.planNotes : [];

/** On the bundle's own run, so it is still known once the address it came with is gone. */
function withComfyNote(bundle: RunBundle): RunBundle {
  const run = pageRunOf(bundle);
  if (!bundle.page || !run || notesOf(run).includes(RUN_COMFY_NOTE)) return bundle;
  return {
    ...bundle,
    page: {
      ...bundle.page,
      sceneTool: {
        ...bundle.page.sceneTool,
        run: { ...run, planNotes: [RUN_COMFY_NOTE, ...notesOf(run)] },
      },
    },
  };
}

/** What it did's line for a run whose jobs moved to the server's ComfyUI; '' otherwise. */
export function runComfyNote(bundle: RunBundle): string {
  return notesOf(pageRunOf(bundle)).includes(RUN_COMFY_NOTE) ? RUN_COMFY_NOTE : '';
}

/** A stored bundle as the server uses it, or null. Every server read goes through this. */
export function readServerRunBundle(scope: string, runId: string): RunBundle | null {
  const bundle = normalizeRunBundle(readRunBundle(scope, runId));
  return bundle && withConfiguredRunComfy(bundle);
}
