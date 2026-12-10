'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { readComfyInventory } from '@/lib/comfyui/object-info-cache';
import type { ComfyUiModelLists } from '@/lib/comfyui/object-info';
import {
  createInventoryWatch,
  type InventoryWatch,
  type InventoryWatchState,
} from '@/lib/comfyui/inventory-watch';

/**
 * ComfyUI's inventory for one decision (`needs`), asked again while it is unreadable or lacks
 * what is needed: on a backoff, when the window regains focus, and on `retry`
 * (lib/comfyui/inventory-watch.ts). Off while `active` is false. `needs` is read when an answer
 * comes, so it may change between renders.
 */
export function useComfyInventoryWatch(
  active: boolean,
  needs: (models: ComfyUiModelLists) => boolean
): { state: InventoryWatchState; retry: () => void } {
  const [state, setState] = useState<InventoryWatchState>({ kind: 'checking' });
  const needsRef = useRef(needs);
  useEffect(() => {
    needsRef.current = needs;
  }, [needs]);
  const watchRef = useRef<InventoryWatch | null>(null);

  useEffect(() => {
    if (!active) return;
    const watch = createInventoryWatch({
      read: readComfyInventory,
      needs: models => needsRef.current(models),
      onState: setState,
      isHidden: () => document.visibilityState === 'hidden',
    });
    watchRef.current = watch;
    watch.start();
    const onFocus = () => watch.recheck('focus');
    const onVisible = () => {
      if (document.visibilityState === 'visible') watch.recheck('focus');
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      watch.stop();
      if (watchRef.current === watch) watchRef.current = null;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active]);

  const retry = useCallback(() => watchRef.current?.recheck('retry'), []);
  return { state, retry };
}
