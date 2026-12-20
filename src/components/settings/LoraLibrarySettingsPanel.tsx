'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { countOf } from '@/lib/app/loss-question';
import { EmptyState } from '@/components/ui/ViewState';
import {
  createEmptyLoraLibraryEntry,
  createLoraLibraryEntryFromFilename,
  DEFAULT_LORA_STRENGTH_BUDGET,
  describeLoraStack,
  resolveActiveLoraStack,
  type LoraLibraryEntry,
} from '@/lib/lora/stack';
import { fetchLoraTriggerPhrase } from '@/lib/comfyui/object-info-cache';
import { useLoraLibraryInventory } from '@/hooks/useLoraLibraryInventory';
import LoraSearchDownloadPanel from '@/components/settings/LoraSearchDownloadPanel';
import LoraLibraryManager from '@/components/settings/LoraLibraryManager';
import { CollapsibleSection } from '@/components/ui/ToolPageShell';
import { Button } from '@/components/ui/Button';
import { fetchLoraScanRows } from '@/lib/lora/scan-client';
import {
  applyLoraScanResults,
  auditLoraStacksByModel,
  duplicateLoraEntries,
  loraEntriesNeedingScan,
  loraUsageStats,
  LORA_STACK_WARN_SIZE,
  missingLoraEntries,
  pruneIncompatibleLoraPicks,
  removeLoraEntries,
} from '@/lib/lora/library-tools';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { loraModelFilterLabel } from '@/lib/lora/model-compat';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';

type LoraLibrarySettingsPanelProps = {
  library: LoraLibraryEntry[] | undefined;
  comfyUrl?: string;
  /** Combined strength cap for the active stack (ComfyUiSettings.loraStrengthBudget). */
  strengthBudget?: number;
  onStrengthBudgetChange?: (budget: number | undefined) => void;
  onChange: (next: LoraLibraryEntry[]) => void;
  onStatus?: (message: string) => void;
};

const STRENGTH_BUDGET_OPTIONS = [2, 2.5, 3, 4];

export default function LoraLibrarySettingsPanel({
  library,
  comfyUrl,
  strengthBudget,
  onStrengthBudgetChange,
  onChange,
  onStatus,
}: LoraLibrarySettingsPanelProps) {
  const entries = useMemo(() => library ?? [], [library]);
  const entriesRef = useRef(entries);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  const libraryFilenames = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries) {
      const name = entry.tokenValue?.trim();
      if (name) {
        set.add(name.toLowerCase());
      }
    }
    return set;
  }, [entries]);

  const activeSummary = useMemo(
    () => describeLoraStack(resolveActiveLoraStack(entries)),
    [entries]
  );

  const updateEntry = useCallback(
    (index: number, patch: Partial<LoraLibraryEntry>) => {
      onChange(
        entries.map((entry, entryIndex) => (entryIndex === index ? { ...entry, ...patch } : entry))
      );
    },
    [entries, onChange]
  );

  const patchEntryById = useCallback(
    (id: string, patch: Partial<LoraLibraryEntry>) => {
      const next = entriesRef.current.map(entry =>
        entry.id === id ? { ...entry, ...patch } : entry
      );
      entriesRef.current = next;
      onChange(next);
    },
    [onChange]
  );

  const usage = useMemo(() => loraUsageStats(entries, loadComfyGallery()), [entries]);

  // Housekeeping: entries whose file is gone, and several entries for one file.
  const missing = useMemo(() => missingLoraEntries(entries), [entries]);
  const duplicates = useMemo(() => duplicateLoraEntries(entries), [entries]);
  const removeFromLibrary = useCallback(
    (ids: string[], replaceWith?: Record<string, string>) => {
      const shared = loadSettingsCache().shared;
      const next = removeLoraEntries(
        entriesRef.current,
        shared.sessionActiveLoraIdsByModel,
        ids,
        replaceWith
      );
      entriesRef.current = next.library;
      onChange(next.library);
      const current = next.byModel[shared.model];
      saveSharedSettings(
        {
          ...shared,
          sessionActiveLoraIdsByModel: next.byModel as typeof shared.sessionActiveLoraIdsByModel,
          ...(current ? { sessionActiveLoraIds: current } : {}),
        },
        { notify: true }
      );
    },
    [onChange]
  );
  const removeMissing = useCallback(() => {
    const ids = missing.map(entry => entry.id);
    if (ids.length === 0) return;
    const prevLibrary = structuredClone(entriesRef.current);
    const prevShared = loadSettingsCache().shared;
    const prevByModel = structuredClone(prevShared.sessionActiveLoraIdsByModel);
    const prevActive = structuredClone(prevShared.sessionActiveLoraIds);
    const label = countOf(ids.length, 'missing LoRA entry', 'missing LoRA entries');
    void loseWithUndo({
      act: () => {
        removeFromLibrary(ids);
        onStatus?.(
          `Removed ${ids.length} LoRA entr${ids.length === 1 ? 'y' : 'ies'} whose file is gone.`
        );
      },
      undo: () => {
        entriesRef.current = prevLibrary;
        onChange(prevLibrary);
        const currentShared = loadSettingsCache().shared;
        saveSharedSettings(
          {
            ...currentShared,
            sessionActiveLoraIdsByModel: prevByModel,
            sessionActiveLoraIds: prevActive,
          },
          { notify: true }
        );
        onStatus?.(`Restored ${label}.`);
      },
      text: `Removed ${label}`,
      ask: {
        what: 'Remove',
        lost: [label],
        kept: 'Their files are already missing; they will be dropped from per-model stacks.',
        confirmLabel: 'Remove',
        testId: 'lora-remove-missing-question',
      },
    });
  }, [missing, onChange, onStatus, removeFromLibrary]);
  const mergeDuplicates = useCallback(() => {
    const replaceWith: Record<string, string> = {};
    for (const [keep, ...extras] of duplicates) {
      for (const extra of extras) replaceWith[extra.id] = keep!.id;
    }
    const ids = Object.keys(replaceWith);
    if (ids.length === 0) return;
    const prevLibrary = structuredClone(entriesRef.current);
    const prevShared = loadSettingsCache().shared;
    const prevByModel = structuredClone(prevShared.sessionActiveLoraIdsByModel);
    const prevActive = structuredClone(prevShared.sessionActiveLoraIds);
    const label = countOf(ids.length, 'duplicate LoRA entry', 'duplicate LoRA entries');
    void loseWithUndo({
      act: () => {
        removeFromLibrary(ids, replaceWith);
        onStatus?.(`Merged ${ids.length} duplicate LoRA entr${ids.length === 1 ? 'y' : 'ies'}.`);
      },
      undo: () => {
        entriesRef.current = prevLibrary;
        onChange(prevLibrary);
        const currentShared = loadSettingsCache().shared;
        saveSharedSettings(
          {
            ...currentShared,
            sessionActiveLoraIdsByModel: prevByModel,
            sessionActiveLoraIds: prevActive,
          },
          { notify: true }
        );
        onStatus?.(`Restored ${label}.`);
      },
      text: `Merged ${label}`,
      ask: {
        what: 'Merge',
        lost: [label],
        kept: 'Existing stack picks will point to the kept entry.',
        confirmLabel: 'Merge duplicates',
        testId: 'lora-merge-duplicates-question',
      },
    });
  }, [duplicates, onChange, onStatus, removeFromLibrary]);

  const addBlank = useCallback(() => {
    onChange([...entries, createEmptyLoraLibraryEntry()]);
  }, [entries, onChange]);

  const addFromInventory = useCallback(
    (filename: string) => {
      const entry = createLoraLibraryEntryFromFilename(filename, entries);
      const next = [...entries, entry];
      entriesRef.current = next;
      onChange(next);
      void fetchLoraTriggerPhrase(filename, comfyUrl?.trim() || undefined).then(trigger => {
        if (!trigger) {
          return;
        }
        onChange(
          entriesRef.current.map(item =>
            item.tokenValue === filename && !item.triggerPhrase.trim()
              ? { ...item, triggerPhrase: trigger }
              : item
          )
        );
      });
    },
    [comfyUrl, entries, onChange]
  );

  const removeEntry = useCallback(
    (index: number) => {
      const target = entries[index];
      if (!target) return;
      const snapshot = structuredClone(target);
      const label = target.label?.trim() || target.tokenValue?.trim() || 'LoRA entry';
      void loseWithUndo({
        act: () => {
          const next = entriesRef.current.filter(item => item.id !== snapshot.id);
          entriesRef.current = next;
          onChange(next);
        },
        undo: () => {
          const current = entriesRef.current;
          if (current.some(item => item.id === snapshot.id)) return;
          const at = Math.max(0, Math.min(index, current.length));
          const next = [...current.slice(0, at), snapshot, ...current.slice(at)];
          entriesRef.current = next;
          onChange(next);
        },
        text: `Removed “${label}” from LoRA library`,
        ask: {
          what: 'Remove',
          lost: [`“${label}” from your LoRA library`],
          kept: 'The file stays on disk.',
          confirmLabel: 'Remove',
          testId: 'lora-entry-remove-question',
        },
      });
    },
    [entries, onChange]
  );

  const moveEntry = useCallback(
    (index: number, direction: -1 | 1) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= entries.length) {
        return;
      }
      const next = [...entries];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      onChange(
        next.map((entry, order) => ({
          ...entry,
          order,
        }))
      );
    },
    [entries, onChange]
  );

  const { inventoryLoras, inventoryNames, inventoryLoading, inventoryError, refreshInventory } =
    useLoraLibraryInventory(comfyUrl);

  // Identify every LoRA from its file (family + trigger) — automatically for new entries, or
  // all again on request.
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const scan = useCallback(
    async (force: boolean) => {
      const targets = force
        ? entriesRef.current.filter(entry => entry.tokenValue?.trim())
        : loraEntriesNeedingScan(entriesRef.current);
      if (targets.length === 0) {
        if (force) setScanNote('Nothing to scan.');
        return;
      }
      setScanning(true);
      try {
        const rows = await fetchLoraScanRows(
          targets.map(entry => entry.tokenValue.trim()),
          comfyUrl
        );
        const merged = applyLoraScanResults(entriesRef.current, rows);
        if (merged.changed > 0) onChange(merged.library);
        const unreadable = rows.filter(row => row.source === 'unreadable').length;
        const missing = rows.filter(row => row.source === 'missing').length;
        setScanNote(
          `Scanned ${rows.length} LoRA file${rows.length === 1 ? '' : 's'}${
            missing ? ` — ${missing} no longer in ComfyUI (marked File missing)` : ''
          }${unreadable ? ` — ${unreadable} couldn't be read` : ''}.`
        );
      } catch (error) {
        setScanNote(error instanceof Error ? error.message : 'LoRA scan failed.');
      } finally {
        setScanning(false);
      }
    },
    [comfyUrl, onChange]
  );
  // Scan new entries as they arrive; each file is tried once per visit (unreadable ones stay put).
  const scanAttempted = useRef(new Set<string>());
  useEffect(() => {
    const fresh = loraEntriesNeedingScan(entries)
      .map(entry => entry.tokenValue.trim())
      .filter(name => !scanAttempted.current.has(name));
    if (fresh.length === 0 || scanning) return;
    fresh.forEach(name => scanAttempted.current.add(name));
    void scan(false);
  }, [entries, scan, scanning]);

  const addFiles = useCallback(
    (filenames: string[]) => {
      const next = [...entriesRef.current];
      for (const filename of filenames) {
        if (next.some(entry => entry.tokenValue === filename)) continue;
        next.push(createLoraLibraryEntryFromFilename(filename, next));
      }
      entriesRef.current = next;
      onChange(next);
      onStatus?.(
        `Added ${filenames.length} LoRA${filenames.length === 1 ? '' : 's'} to the library — identifying ${filenames.length === 1 ? 'it' : 'them'}…`
      );
    },
    [onChange, onStatus]
  );

  // Per-model stacks with picks that can't apply (wrong family) or that are oversized.
  const [auditTick, setAuditTick] = useState(0);
  const audit = useMemo(() => {
    void auditTick;
    return auditLoraStacksByModel(entries, loadSettingsCache().shared.sessionActiveLoraIdsByModel);
  }, [auditTick, entries]);
  const cleanUpStacks = useCallback(() => {
    const shared = loadSettingsCache().shared;
    const pruned = pruneIncompatibleLoraPicks(entries, shared.sessionActiveLoraIdsByModel);
    const current = pruned.byModel[shared.model];
    saveSharedSettings(
      {
        ...shared,
        sessionActiveLoraIdsByModel: pruned.byModel as typeof shared.sessionActiveLoraIdsByModel,
        ...(current ? { sessionActiveLoraIds: current } : {}),
      },
      { notify: true }
    );
    onStatus?.(
      `Removed ${pruned.removed} LoRA pick${pruned.removed === 1 ? '' : 's'} that couldn't apply.`
    );
    setAuditTick(value => value + 1);
  }, [entries, onStatus]);

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--text-muted)]">
        Every LoRA ComfyUI has, identified from its file.{' '}
        <span className="text-[var(--text-secondary)]">On</span> makes one part of the default
        stack; the tool sidebar&rsquo;s{' '}
        <span className="text-[var(--text-secondary)]">LoRA stack</span> picks per model. Click a
        row to edit it or check it on your Cast.
      </p>

      {audit.length > 0 ? (
        <div className="ui-surface-inset space-y-2" data-testid="lora-stack-audit">
          <p className="text-sm text-[var(--text-primary)]">Stacks that need a look</p>
          <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
            {audit.map(row => (
              <li key={row.model}>
                <span className="text-[var(--text-primary)]">
                  {loraModelFilterLabel(row.model)}
                </span>
                {' — '}
                {row.incompatible.length > 0
                  ? `${row.incompatible.length} of ${row.ids.length} picked LoRAs can't apply (wrong model family)`
                  : null}
                {row.incompatible.length > 0 && row.oversized ? '; ' : null}
                {row.oversized
                  ? `${row.ids.length - row.incompatible.length} active — stacks over ${LORA_STACK_WARN_SIZE} tend to fight each other`
                  : null}
              </li>
            ))}
          </ul>
          {audit.some(row => row.incompatible.length > 0) ? (
            <Button type="button" size="sm" variant="secondary" onClick={cleanUpStacks}>
              Remove picks that can&rsquo;t apply
            </Button>
          ) : null}
        </div>
      ) : null}

      {missing.length > 0 || duplicates.length > 0 ? (
        <div className="ui-surface-inset space-y-2" data-testid="lora-library-tidy">
          <p className="text-sm text-[var(--text-primary)]">Tidy the library</p>
          <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
            {missing.length > 0 ? (
              <li>
                {missing.length} entr{missing.length === 1 ? 'y points' : 'ies point'} at files no
                longer in ComfyUI.
              </li>
            ) : null}
            {duplicates.map(group => (
              <li key={group[0]!.id}>
                {group.length} entries for <span className="font-mono">{group[0]!.tokenValue}</span>{' '}
                ({group.map(entry => entry.label || entry.id).join(', ')})
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {missing.length > 0 ? (
              <Button type="button" size="sm" variant="secondary" onClick={removeMissing}>
                Remove missing files
              </Button>
            ) : null}
            {duplicates.length > 0 ? (
              <Button type="button" size="sm" variant="secondary" onClick={mergeDuplicates}>
                Merge duplicates
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {onStrengthBudgetChange ? (
        <label className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          <span>
            Combined strength cap
            <span className="block text-2xs">
              When the active LoRAs add up to more than this, all are scaled down together
              (Lightning excluded). Big stacks at full strength leak content, swap outfits and move
              faces.
            </span>
          </span>
          <select
            value={String(strengthBudget ?? DEFAULT_LORA_STRENGTH_BUDGET)}
            onChange={event => onStrengthBudgetChange(Number(event.target.value))}
            data-testid="lora-strength-budget"
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-base)] px-2 py-1 text-xs text-[var(--text-primary)]"
          >
            <option value="0">Off</option>
            {STRENGTH_BUDGET_OPTIONS.map(value => (
              <option key={value} value={String(value)}>
                {value.toFixed(1)}
                {value === DEFAULT_LORA_STRENGTH_BUDGET ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-[var(--text-muted)]">
            Library · {entries.length} entr{entries.length === 1 ? 'y' : 'ies'}
          </p>
          <button
            type="button"
            onClick={() => void scan(true)}
            disabled={scanning}
            data-testid="lora-library-scan"
            className="type-caption ui-text-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] disabled:opacity-50"
          >
            {scanning ? 'Scanning files…' : 'Rescan files'}
          </button>
          <button
            type="button"
            onClick={addBlank}
            className="type-caption ui-text-link focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
          >
            Add blank
          </button>
        </div>
        {entries.length > 0 ? (
          <p className="ui-surface-inset text-xs text-[var(--text-secondary)]">{activeSummary}</p>
        ) : null}
        {scanNote ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="lora-library-scan-note">
            {scanNote}
          </p>
        ) : null}
        {inventoryError ? <p className="text-xs ui-status-danger">{inventoryError}</p> : null}
        {entries.length === 0 && inventoryLoras.length === 0 && !inventoryLoading ? (
          <EmptyState
            compact
            icon="catalog"
            title="No LoRAs yet"
            description="ComfyUI reports no LoRA files. Download some below, or add a blank entry and pick a file."
            action={{
              label: 'Add blank',
              onClick: addBlank,
            }}
          />
        ) : (
          <LoraLibraryManager
            entries={entries}
            inventoryLoras={inventoryLoras}
            inventoryNames={inventoryNames}
            inventoryLoading={inventoryLoading}
            comfyUrl={comfyUrl}
            usage={usage}
            onChange={next => {
              entriesRef.current = next;
              onChange(next);
            }}
            onUpdate={updateEntry}
            onPatchById={patchEntryById}
            onMove={moveEntry}
            onRemove={removeEntry}
            onAddFiles={addFiles}
            onRefreshInventory={refreshInventory}
          />
        )}
      </div>

      <CollapsibleSection
        title="Find and download LoRAs"
        summary="Search Civitai / Hugging Face and install into ComfyUI"
        defaultOpen={false}
        persistKey="settings-lora-find-download"
      >
        <LoraSearchDownloadPanel
          comfyUrl={comfyUrl}
          libraryFilenames={libraryFilenames}
          onAddToLibrary={addFromInventory}
          onRefreshInventory={refreshInventory}
          onStatus={onStatus}
        />
      </CollapsibleSection>
    </div>
  );
}
