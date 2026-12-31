'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isBrowserStorageReady,
  whenBrowserStorageReady,
  flushBrowserStorageNow,
} from '@/lib/storage/browser-storage';
import {
  DEFAULT_SHARED_SETTINGS,
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveSessionLoraSelectionNow,
  saveToolSettings,
  SETTINGS_CACHE_UPDATED_EVENT,
  type SharedToolSettings,
  type ToolSettingsCache,
} from '@/lib/settings/cache';
import { loadToolContext, saveToolContext } from '@/lib/app/tool-context-memory';
import { COMFY_MODEL_IDS, type ComfyImageModel } from '@/lib/comfy-models/client';
import { sanitizePreferEditToolModel, stillImageToolModel } from '@/lib/queue/tool-model';
import { joinLateSave, startsJoined } from '@/lib/storage/merge';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';

/** Skip cache→React reloads briefly after local edits so typing is not clobbered. */
const LOCAL_EDIT_REFRESH_GUARD_MS = 500;

/**
 * Text typed in the focused field and not saved yet. A `defaultValue` field saves when left; one
 * React controls always has `value` as its default, so its component says it (`data-unsaved-text`).
 * A form says it for its fields until its button saves them, wherever the focus is.
 */
function typedTextUnsaved(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('form[data-unsaved-text]')) return true;
  const active = document.activeElement;
  const field = (active ?? {}) as Partial<HTMLInputElement>;
  if (field.getAttribute?.('data-unsaved-text')) return true;
  const { type, value, defaultValue, validity } = field;
  // Text fields only: a checkbox's value is "on". A half-typed number's is "" (badInput).
  if (!/^(text|textarea|number|search|url|email|tel)$/.test(type ?? '')) return false;
  return value !== defaultValue || validity?.badInput === true;
}

/** Mood/mix chip flips must win disk races (HMR remount / soft-advance Day handoff). */
const DAY_MOOD_FLUSH_KEYS = new Set(['dayMood', 'intimateMix', 'intimatePlayful']);

function toolPersistNeedsSyncFlush(partial: Record<string, unknown>): boolean {
  return Object.keys(partial).some(key => DAY_MOOD_FLUSH_KEYS.has(key));
}

function applyToolContext(shared: SharedToolSettings, toolKey: string): SharedToolSettings {
  const withToolContext = applyRememberedToolContext(shared, toolKey);
  const model = stillImageToolModel(toolKey, withToolContext.model);
  return model === withToolContext.model ? withToolContext : { ...withToolContext, model };
}

function applyRememberedToolContext(
  shared: SharedToolSettings,
  toolKey: string
): SharedToolSettings {
  const memory = loadToolContext(toolKey);
  if (!memory?.model && !memory?.selectedWorkflowFileId) {
    return shared;
  }
  const remembered = memory.model ? sanitizePreferEditToolModel(toolKey, memory.model) : undefined;
  // Migrate stale Outfit/Day T2I memory (e.g. 2512) so it cannot keep winning over Edit 2511.
  if (memory.model && remembered && remembered !== memory.model) {
    saveToolContext(toolKey, {
      model: remembered,
      selectedWorkflowFileId: memory.selectedWorkflowFileId,
    });
  }
  return {
    ...shared,
    ...(remembered && COMFY_MODEL_IDS.has(remembered) ? { model: remembered } : {}),
    ...(memory.selectedWorkflowFileId
      ? { selectedWorkflowFileId: memory.selectedWorkflowFileId }
      : {}),
  };
}

function sharedPersistTouchesLoras(partial: Partial<SharedToolSettings>): boolean {
  return (
    partial.sessionActiveLoraIdsByModel !== undefined ||
    partial.sessionActiveLoraIds !== undefined ||
    partial.sessionLoraStrengthOverridesByModel !== undefined ||
    partial.sessionLoraStrengthOverrides !== undefined
  );
}

export function useCachedSettings<K extends keyof ToolSettingsCache>(
  toolKey: K,
  toolDefaults: NonNullable<ToolSettingsCache[K]>
) {
  const defaultsRef = useRef(toolDefaults);
  const hydratedRef = useRef(false);
  const pendingSharedRef = useRef<Partial<SharedToolSettings> | null>(null);
  const pendingToolRef = useRef<Partial<NonNullable<ToolSettingsCache[K]>> | null>(null);
  const pendingPersistSharedRef = useRef<Partial<SharedToolSettings> | null>(null);
  const pendingPersistToolRef = useRef<Partial<NonNullable<ToolSettingsCache[K]>> | null>(null);
  const sharedPersistScheduledRef = useRef(false);
  const toolPersistScheduledRef = useRef(false);
  const suppressExternalRefreshUntilRef = useRef(0);
  /** The tool as this page has it from the store, its own saves included, and as of which start. */
  const drawnRef = useRef({ start: 0, tool: toolDefaults });
  const [mounted, setMounted] = useState(false);
  const [shared, setShared] = useState<SharedToolSettings>(DEFAULT_SHARED_SETTINGS);
  const [toolSettings, setToolSettings] = useState<NonNullable<ToolSettingsCache[K]>>(
    () => (toolDefaults ?? {}) as NonNullable<ToolSettingsCache[K]>
  );

  useEffect(() => {
    defaultsRef.current = toolDefaults ?? defaultsRef.current;
  }, [toolDefaults]);

  const markLocalEdit = useCallback(() => {
    suppressExternalRefreshUntilRef.current = Date.now() + LOCAL_EDIT_REFRESH_GUARD_MS;
  }, []);

  const hasPendingLocalWrites = useCallback(() => {
    return Boolean(
      pendingPersistSharedRef.current ||
      pendingPersistToolRef.current ||
      pendingSharedRef.current ||
      pendingToolRef.current
    );
  }, []);

  const flushPendingSharedPersist = useCallback(() => {
    const batch = pendingPersistSharedRef.current;
    pendingPersistSharedRef.current = null;
    if (!batch || Object.keys(batch).length === 0) {
      return;
    }
    const next = { ...loadSettingsCache().shared, ...batch };
    // Same-tab listeners must not reload React state mid-typing.
    if (sharedPersistTouchesLoras(batch)) {
      void saveSessionLoraSelectionNow(next, { notify: false });
    } else {
      saveSharedSettings(next, { notify: false });
      void flushBrowserStorageNow();
    }
    if ('model' in batch || 'selectedWorkflowFileId' in batch) {
      const sanitizedModel = sanitizePreferEditToolModel(String(toolKey), next.model) ?? next.model;
      saveToolContext(String(toolKey), {
        model: sanitizedModel as ComfyImageModel,
        selectedWorkflowFileId: next.selectedWorkflowFileId,
      });
    }
  }, [toolKey]);

  const queueSharedPersist = useCallback(
    (partial: Partial<SharedToolSettings>) => {
      pendingPersistSharedRef.current = {
        ...(pendingPersistSharedRef.current ?? {}),
        ...partial,
      };
      if (sharedPersistTouchesLoras(partial)) {
        sharedPersistScheduledRef.current = false;
        flushPendingSharedPersist();
        return;
      }
      if (sharedPersistScheduledRef.current) {
        return;
      }
      sharedPersistScheduledRef.current = true;
      scheduleAfterCommit(() => {
        sharedPersistScheduledRef.current = false;
        flushPendingSharedPersist();
      });
    },
    [flushPendingSharedPersist]
  );

  const drawTool = useCallback((tool: NonNullable<ToolSettingsCache[K]>) => {
    drawnRef.current = { start: startsJoined(), tool };
    setToolSettings(tool);
  }, []);

  const flushPendingToolPersist = useCallback(() => {
    const batch = pendingPersistToolRef.current;
    pendingPersistToolRef.current = null;
    if (!batch || Object.keys(batch).length === 0) {
      return;
    }
    const defaults = defaultsRef.current ?? ({} as NonNullable<ToolSettingsCache[K]>);
    const next = {
      ...loadToolSettings(toolKey, defaults),
      ...batch,
    } as NonNullable<ToolSettingsCache[K]>;
    const { start, tool: before } = drawnRef.current;
    const page = { ...before, ...batch };
    drawnRef.current = { start, tool: page };
    // A start's answer came and isn't drawn yet (a line being typed holds that back): what this
    // page still shows must not go over it.
    if (start !== startsJoined()) {
      const { shared, tools } = loadSettingsCache();
      const side = (tool: object) => ({ shared, tools: { ...tools, [toolKey]: tool } });
      const server = { shared, tools };
      const sides = { before: side(before), page: side(page), server };
      const joined = joinLateSave(side(next), sides)?.[toolKey];
      saveToolSettings(toolKey, joined ?? next, { notify: false });
      if (!typedTextUnsaved()) drawTool(loadToolSettings(toolKey, defaults));
      return;
    }
    saveToolSettings(toolKey, next, { notify: false });
  }, [drawTool, toolKey]);

  const queueToolPersist = useCallback(
    (partial: Partial<NonNullable<ToolSettingsCache[K]>>) => {
      pendingPersistToolRef.current = {
        ...(pendingPersistToolRef.current ?? {}),
        ...partial,
      };
      // dayMood / intimateMix: flush now so HMR remount / Outfit→Day soft-advance
      // hydrate the chip the user just clicked — not a stale Vacation board on disk.
      if (toolPersistNeedsSyncFlush(partial as Record<string, unknown>)) {
        toolPersistScheduledRef.current = false;
        flushPendingToolPersist();
        suppressExternalRefreshUntilRef.current = Date.now() + LOCAL_EDIT_REFRESH_GUARD_MS * 4;
        return;
      }
      if (toolPersistScheduledRef.current) {
        return;
      }
      toolPersistScheduledRef.current = true;
      scheduleAfterCommit(() => {
        toolPersistScheduledRef.current = false;
        flushPendingToolPersist();
      });
    },
    [flushPendingToolPersist]
  );

  useEffect(() => {
    let cancelled = false;
    hydratedRef.current = false;
    void whenBrowserStorageReady().then(() => {
      if (cancelled) {
        return;
      }
      const cache = loadSettingsCache();
      let nextShared = applyToolContext(cache.shared, String(toolKey));
      if (
        nextShared.model !== cache.shared.model ||
        nextShared.selectedWorkflowFileId !== cache.shared.selectedWorkflowFileId
      ) {
        scheduleAfterCommit(() => saveSharedSettings(nextShared, { notify: false }));
      }

      const pendingShared = pendingSharedRef.current;
      pendingSharedRef.current = null;
      if (pendingShared && Object.keys(pendingShared).length > 0) {
        nextShared = { ...nextShared, ...pendingShared };
        scheduleAfterCommit(() => {
          saveSharedSettings(nextShared, { notify: false });
          if ('model' in pendingShared || 'selectedWorkflowFileId' in pendingShared) {
            const sanitizedModel =
              sanitizePreferEditToolModel(String(toolKey), nextShared.model) ?? nextShared.model;
            saveToolContext(String(toolKey), {
              model: sanitizedModel as ComfyImageModel,
              selectedWorkflowFileId: nextShared.selectedWorkflowFileId,
            });
          }
        });
      }

      const defaults = defaultsRef.current ?? ({} as NonNullable<ToolSettingsCache[K]>);
      let nextTool = loadToolSettings(toolKey, defaults);
      const pendingTool = pendingToolRef.current;
      pendingToolRef.current = null;
      if (pendingTool && Object.keys(pendingTool).length > 0) {
        nextTool = { ...nextTool, ...pendingTool } as NonNullable<ToolSettingsCache[K]>;
        scheduleAfterCommit(() => saveToolSettings(toolKey, nextTool, { notify: false }));
      }

      // Always replace React defaults with hydrated settings. Pre-hydrate edits
      // are held in pending* refs and merged above — never block hydrate.
      setShared(nextShared);
      drawTool(nextTool);
      hydratedRef.current = true;
      setMounted(true);
    });
    // toolDefaults are module-level constants; toolKey selects the cache slice
    return () => {
      cancelled = true;
    };
  }, [drawTool, toolKey]);

  useEffect(() => {
    let closed = false;
    let heldRefresh: ReturnType<typeof setTimeout> | null = null;
    const look = (held: boolean) => {
      if (!hydratedRef.current) {
        return;
      }
      scheduleAfterCommit(() => {
        if (closed || !hydratedRef.current) {
          return;
        }
        // Do not clobber controlled inputs while the user is typing / saving. The change may be
        // another tab's, told once: look again when the guard ends (one look, however many held).
        const guardLeft = suppressExternalRefreshUntilRef.current - Date.now();
        if (hasPendingLocalWrites() || guardLeft > 0 || (held && typedTextUnsaved())) {
          heldRefresh ??= setTimeout(
            () => {
              heldRefresh = null;
              look(true);
            },
            guardLeft > 0 ? guardLeft : LOCAL_EDIT_REFRESH_GUARD_MS
          );
          return;
        }
        // This look takes in a held one too.
        if (heldRefresh) clearTimeout(heldRefresh);
        heldRefresh = null;
        const cache = loadSettingsCache();
        setShared(applyToolContext(cache.shared, String(toolKey)));
        drawTool(loadToolSettings(toolKey, defaultsRef.current));
      });
    };
    const refresh = () => look(false);
    window.addEventListener(SETTINGS_CACHE_UPDATED_EVENT, refresh);
    return () => {
      closed = true;
      if (heldRefresh) clearTimeout(heldRefresh);
      window.removeEventListener(SETTINGS_CACHE_UPDATED_EVENT, refresh);
    };
  }, [drawTool, hasPendingLocalWrites, toolKey]);

  const updateShared = useCallback(
    (partial: Partial<SharedToolSettings>) => {
      markLocalEdit();
      // Before IndexedDB hydrate, only update React optimistically and queue the
      // patch. Persisting here would stamp DEFAULT_SHARED_SETTINGS over real data.
      if (!hydratedRef.current || !isBrowserStorageReady()) {
        pendingSharedRef.current = {
          ...(pendingSharedRef.current ?? {}),
          ...partial,
        };
        setShared(previous => ({ ...previous, ...partial }));
        return;
      }

      // Saving another Cast changes the Short's saved board: what was typed before goes onto its own.
      if ((toolKey as string) === 'day' && 'activeCharacterId' in partial)
        flushPendingToolPersist();
      setShared(previous => ({ ...previous, ...partial }));
      queueSharedPersist(partial);
    },
    [flushPendingToolPersist, markLocalEdit, queueSharedPersist, toolKey]
  );

  const updateToolSettings = useCallback(
    (partial: Partial<NonNullable<ToolSettingsCache[K]>>) => {
      markLocalEdit();
      if (!hydratedRef.current || !isBrowserStorageReady()) {
        pendingToolRef.current = {
          ...(pendingToolRef.current ?? {}),
          ...partial,
        };
        setToolSettings(previous => {
          const defaults = defaultsRef.current ?? ({} as NonNullable<ToolSettingsCache[K]>);
          return {
            ...(previous ?? defaults),
            ...partial,
          } as NonNullable<ToolSettingsCache[K]>;
        });
        return;
      }

      setToolSettings(previous => {
        const defaults = defaultsRef.current ?? ({} as NonNullable<ToolSettingsCache[K]>);
        return {
          ...(previous ?? defaults),
          ...partial,
        } as NonNullable<ToolSettingsCache[K]>;
      });
      queueToolPersist(partial);
    },
    [markLocalEdit, queueToolPersist]
  );

  /**
   * Shows the tool's settings as stored, saving nothing: a Cast change cleans the stored copy
   * (settings/cache.ts) without telling this page. A change of its own still on its way stays.
   */
  const rereadToolSettings = useCallback(() => {
    if (!hydratedRef.current) return;
    const stored = loadToolSettings(toolKey, defaultsRef.current);
    drawTool(stored);
    const waiting = pendingPersistToolRef.current;
    if (waiting) setToolSettings({ ...stored, ...waiting } as NonNullable<ToolSettingsCache[K]>);
  }, [drawTool, toolKey]);

  /**
   * A change worked out from the settings as stored now, edits still waiting to be saved included:
   * for an answer that comes late, maybe after this page was left (another open page is told).
   */
  const updateStoredToolSettings = useCallback(
    (
      change: (
        stored: NonNullable<ToolSettingsCache[K]>,
        shared: SharedToolSettings
      ) => Partial<NonNullable<ToolSettingsCache[K]>> | null
    ) => {
      // The edits first: saving a Cast change swaps the stored board, and they belong to
      // the board they were made on.
      flushPendingToolPersist();
      flushPendingSharedPersist();
      const defaults = defaultsRef.current ?? ({} as NonNullable<ToolSettingsCache[K]>);
      const partial = change(loadToolSettings(toolKey, defaults), loadSettingsCache().shared);
      if (!partial) return;
      markLocalEdit();
      setToolSettings(previous => ({ ...previous, ...partial }));
      drawnRef.current.tool = { ...drawnRef.current.tool, ...partial };
      saveToolSettings(toolKey, { ...loadToolSettings(toolKey, defaults), ...partial });
    },
    [flushPendingSharedPersist, flushPendingToolPersist, markLocalEdit, toolKey]
  );

  return {
    mounted,
    shared,
    toolSettings: toolSettings ?? toolDefaults ?? ({} as NonNullable<ToolSettingsCache[K]>),
    updateShared,
    updateToolSettings,
    rereadToolSettings,
    updateStoredToolSettings,
    /** Saves a change still on its way now, before a late plan is written (day/late-take-client.ts). */
    flushToolSettings: flushPendingToolPersist,
    setModel: (model: SharedToolSettings['model']) => updateShared({ model }),
    setDetail: (detail: SharedToolSettings['detail']) => updateShared({ detail }),
  };
}
