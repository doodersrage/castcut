'use client';

import { useCallback, type RefObject } from 'react';
import { pushAppToast } from '@/lib/app/toast';
import { sceneScriptPartners, upsertScene, type SceneToolCache } from '@/lib/day/scenes';
import { DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';

export type ScriptPartners = ReturnType<typeof sceneScriptPartners>;

/** The Shot a take was asked for: a take can be minutes away from the queue (its plate, its face). */
export type ShotTake = {
  name: string;
  /** Its Shot is still the open one: the take goes on the card, as always. */
  open: () => boolean;
  /**
   * What the take is made from, read (and filled in) while it is prepared: the page's as it is
   * now, and with another Shot open by then as it was when the take was asked for. (What the page
   * drops when its Shot is left, and has no more when it is opened again, is held too.)
   */
  held: <T>(ref: RefObject<T>) => RefObject<T>;
  /**
   * The script's partners (scriptPartners) as they are now, with what this take changed in the
   * ones it was given (`had`): another take may have added one meanwhile.
   */
  partners: (had: unknown, next: unknown) => ScriptPartners;
  /**
   * The queued jobs, with another Shot open by then: they render with their own Shot, as a take
   * does that is rendering when its Shot is left (SavedScene.renderingTakeIds), or go on none, and
   * a notice says which. False: its Shot is open, nothing was done.
   */
  keep: (jobs: ReadonlyArray<string | null | undefined>) => boolean;
};

export function useShotTake(
  cacheRef: RefObject<Pick<SceneToolCache, 'scenes' | 'activeSceneId' | 'scriptPartners' | 'run'>>,
  /** A change worked out from what is stored by then (useCachedSettings). */
  save: (
    change: (stored: Pick<SceneToolCache, 'scenes'>) => Partial<SceneToolCache> | null
  ) => void,
  /** False once the page was left. */
  onPage: RefObject<boolean>
): () => ShotTake {
  return useCallback(() => {
    const { activeSceneId: asked, scenes: before } = cacheRef.current;
    const name = before?.find(scene => scene.id === asked)?.name ?? 'the shot';
    // With the page left, the Shot open by now is the one stored.
    const now = () =>
      onPage.current ? cacheRef.current : loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const open = () => now().activeSceneId === asked;
    return {
      name,
      open,
      held: ref => {
        let then = ref.current;
        return {
          get current() {
            return open() ? (ref.current ?? then) : then;
          },
          set current(value) {
            then = value;
            if (open()) ref.current = value;
          },
        };
      },
      partners: (before, after) => {
        const [had, next] = [sceneScriptPartners(before), sceneScriptPartners(after)];
        const all = sceneScriptPartners(now().scriptPartners);
        for (const key of Object.keys({ ...had, ...next })) {
          if (had[key]?.filename === next[key]?.filename) continue;
          if (next[key]) all[key] = next[key];
          else if (all[key]?.filename === had[key]?.filename) delete all[key];
        }
        return all;
      },
      keep: jobs => {
        if (open()) return false;
        const ids = jobs.flatMap(id => id?.trim() || []);
        if (!ids.length) return true;
        const { scenes, activeSceneId } = now();
        const another = activeSceneId ? 'Another shot is open now' : '';
        let shot = scenes?.find(scene => scene.id === asked);
        // Only this Shot is written, in the list as stored by now: the page's can be older. (From
        // a page that was left, only the notice: the page open now has its own list.)
        if (onPage.current) {
          save(stored => {
            shot = stored.scenes?.find(scene => scene.id === asked);
            if (!shot) return null;
            const renderingTakeIds = [...new Set([...(shot.renderingTakeIds ?? []), ...ids])];
            const next = { scenes: upsertScene(stored.scenes, { ...shot, renderingTakeIds }) };
            cacheRef.current = { ...cacheRef.current, ...next };
            return next;
          });
        }
        pushAppToast({
          text: !shot
            ? `${name} was deleted meanwhile, so its new take isn’t on a shot.`
            : onPage.current
              ? `${another ? `${another}: the` : 'The'} new take goes to ${name} when it’s done.`
              : another
                ? `${another}, so the new take for ${name} isn’t on a shot.`
                : `The new take for ${name} isn’t on a shot.`,
          ttlMs: 12_000,
        });
        return true;
      },
    };
  }, [cacheRef, onPage, save]);
}
