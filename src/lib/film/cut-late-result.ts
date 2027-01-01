/**
 * Applies a late-finishing Cut render (longer copy, new take, or bridge) to the **stored** cut
 * edit instead of a stale page copy (#828). Only that extra and its own shots change; edits made
 * meanwhile (credits, other shots, sound effects) stay intact. Removed extras stay removed.
 */
import { DEFAULT_FILM_CUT_OPTIONS } from '@/components/FilmCutOptionsControls';
import { cutBridgeJoinEdits } from '../video/cut-bridge';
import type { CutExtra, CutToolCache } from './cut-room';

export type CutEditSnapshot = Pick<CutToolCache, 'extras' | 'options'>;

export type LateCutPatch = {
  status: 'rendering' | 'ready' | 'failed';
  url?: string;
};

/**
 * Returns:
 * - `null` when extra `key` was removed from `stored.extras` (caller warns in the tray if ready).
 * - `stored` (same reference) when already `ready` (another page/tab already settled it).
 * - A new snapshot with only that extra and its target shots updated otherwise.
 */
export function withCutLateRender<E extends CutEditSnapshot>(
  stored: E,
  key: string,
  patch: LateCutPatch,
  options?: {
    /** Optional playability converter for `extended` extras (useCutRoom's `playableCutCopy`). */
    playableCopy?: (
      extra: Extract<CutExtra, { kind: 'extended' }>,
      extras: CutExtra[]
    ) => CutExtra | null;
  }
): { edit: E; unplayable?: boolean; targetGone?: boolean } | null {
  const list = stored.extras ?? [];
  const found = list.find(extra => extra.key === key);
  if (!found || (found.kind !== 'extended' && found.kind !== 'bridge')) return null;
  // Already settled (e.g. by the page that stayed open): don't overwrite anything.
  if (found.status === 'ready') return { edit: stored };

  const settled = { ...found, ...patch } as CutExtra;
  const ready = patch.status === 'ready';

  let nextExtra: CutExtra = settled;
  let unplayable = false;
  if (found.kind === 'extended' && ready && options?.playableCopy) {
    const playable = options.playableCopy(settled as Extract<CutExtra, { kind: 'extended' }>, list);
    if (playable) {
      nextExtra = playable;
    } else {
      unplayable = true;
    }
  }

  const nextExtras = list.map(extra => (extra.key === key ? nextExtra : extra));
  const currentOptions = { ...DEFAULT_FILM_CUT_OPTIONS, ...stored.options };
  const edits = currentOptions.shotEdits;

  if (!ready || unplayable) {
    return { edit: { ...stored, extras: nextExtras }, unplayable };
  }

  const target = found.kind === 'bridge' ? found.to : found.of;
  const targetGone = target.startsWith('x:') && !nextExtras.some(extra => extra.key === target);
  if (!target || targetGone) {
    return { edit: { ...stored, extras: nextExtras }, targetGone };
  }

  const nextShots =
    found.kind === 'bridge'
      ? cutBridgeJoinEdits(edits?.shots, target, { ready: true })
      : {
          ...edits?.shots,
          [key]: {
            ...edits?.shots?.[found.of],
            include: true,
            ...(found.take ? {} : { trimEndSec: undefined }),
          },
          [found.of]: {
            ...edits?.shots?.[found.of],
            include: false,
          },
        };

  return {
    edit: {
      ...stored,
      extras: nextExtras,
      options: {
        ...currentOptions,
        shotEdits: {
          ...edits,
          shots: nextShots,
        },
      },
    },
  };
}

/** Human-readable clip location for a tray warning when a late result can't be placed (#828). */
export function lateCutClipFileLabel(url?: string): string {
  if (!url) return 'in ComfyUI';
  try {
    const parsed = new URL(url, 'http://localhost');
    const name = parsed.searchParams.get('filename');
    if (name) return `${name} in ComfyUI`;
  } catch {
    // fall through
  }
  return `${url} in ComfyUI`;
}
