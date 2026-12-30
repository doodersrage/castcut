/**
 * The ComfyUI a server run renders on: the one its bundle names, when this server is configured
 * with it (server/engine-addresses.ts), else the configured one. Applied when a bundle arrives
 * (api/scene-runs/bundle) and at every read of a stored one (readServerRunBundle), so a bundle
 * stored with an address the server no longer uses still runs. Nothing stored is rewritten.
 */
import { resolveIdentityLockApiUrl } from '@/lib/character/identity-lock-host';
import { getComfyUiBaseUrl, isServerDefaultComfyUrl } from '@/lib/comfyui/client';
import { ensureComfyUiPoolStatsForQueue, parseComfyUiPool } from '@/lib/comfyui/pool';
import { isConfiguredComfyUiAddress } from '@/lib/server/engine-addresses';
import { readRunBundle } from '@/lib/sqlite/scene-run-bundles';
import { readSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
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

/** The address a run comes with: its identity picture's pin, else its settings' own. */
function runNamedComfyUrl(bundle: RunBundle | null): string | undefined {
  const { queue } = bundle ?? {};
  return (
    (queue && resolveIdentityLockApiUrl(queue.shared)) || textOf(queue?.comfyUi.apiUrl) || undefined
  );
}

/**
 * The one ComfyUI a run uploads to, sends its jobs to and waits on (#558): the one its identity
 * picture is pinned to (its takes are sent there), else its settings' own, else the server's.
 * Resolved once per start: with a pool, asking again can name another member.
 */
export function runComfyUrl(bundle: RunBundle | null): string {
  return getComfyUiBaseUrl({ apiUrl: runNamedComfyUrl(bundle) }).replace(/\/+$/, '');
}

/**
 * {@link runComfyUrl} as a run starts. With no address of its own a pool member is picked for it:
 * how the members are doing is read first, as the queue does, so one that is down isn't (#633).
 * One ComfyUI, or a run that has its address: nothing is asked.
 */
export async function runComfyUrlAtStart(bundle: RunBundle | null): Promise<string> {
  const named = runNamedComfyUrl(bundle);
  if ((!named || isServerDefaultComfyUrl(named)) && parseComfyUiPool().length > 1) {
    await ensureComfyUiPoolStatsForQueue().catch(() => null);
  }
  return runComfyUrl(bundle);
}

/**
 * The ComfyUI a run's job was sent to, as it was recorded when it was sent: a run picked up again
 * after a restart may render on another pool member than the take it had in flight (#558). `runUrl`
 * when nothing was recorded, or the server isn't set up with that address now.
 */
export function runJobComfyUrl(promptId: string, runUrl: string): string {
  const sent = readSubmittedGraph(promptId)?.comfyUrl;
  return sent && isConfiguredComfyUiAddress(sent) ? sent : runUrl;
}

/**
 * The ComfyUI that has a take's picture: the one its own address names, when this server is set up
 * with it, else `runUrl`. A re-check, or a run picked up again, can be on another pool member than
 * the take, and that one may hold another picture under the same name.
 */
export function pictureComfyUrl(imageUrl: string, runUrl: string): string {
  const named = textOf(comfyUrlParam(imageUrl));
  return named && isConfiguredComfyUiAddress(named) ? named.replace(/\/+$/, '') : runUrl;
}

function comfyUrlParam(imageUrl: string): string | null {
  try {
    return new URL(imageUrl, 'http://castcut.invalid').searchParams.get('comfyUrl');
  } catch {
    return null;
  }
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
