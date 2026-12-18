'use client';

import { ToolSection, CollapsibleSection } from '@/components/ui/ToolPageShell';
import { Button } from '@/components/ui/Button';
import type { SettingsComfyConnectionPanelProps } from '@/components/settings/panels/settings-comfy-connection-types';
import { useEffect, useState } from 'react';
import { loadAutoImproveLog, summarizeAutoImproveLog } from '@/lib/edit/auto-improve-log';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import type { ComfyUiSettings } from '@/lib/comfyui/settings';
import {
  AUTO_IMPROVE_MODES,
  SETTINGS_BROWSER_PRESETS,
  settingsPresetSharedPatch,
  type SettingsBrowserPreset,
} from '@/lib/settings/presets';

/** The rating automations that are on, in a few words each. */
export function activeAutoImproveActions(settings: ComfyUiSettings): string[] {
  return [
    settings.autoRequeueFinalOnHighRating !== false ? 'Final on 4–5★' : null,
    settings.autoRequeueMaxOnFiveStar !== false ? 'Max on 5★' : null,
    settings.autoImg2imgRefineOnFiveStar === true ? 'refine after 5★ upscale' : null,
    settings.autoMutateOnHighRating === true ? 'mutations on 4–5★' : null,
    settings.autoSeedExperimentOnHighRating === true ? 'seed experiments on 4–5★' : null,
    settings.autoSeedExperimentOnFavorite === true ? 'seed experiments on ♥' : null,
    settings.autoRefineOnLowRating !== false ? 'open Refine on 1–2★' : null,
  ].filter((entry): entry is string => Boolean(entry));
}

type Props = Pick<
  SettingsComfyConnectionPanelProps,
  'settings' | 'updateSettings' | 'setStatus' | 'sharedSettings' | 'updateSharedSettings'
>;

export function SettingsComfyConnectionAutoImproveSection({
  settings,
  updateSettings,
  sharedSettings,
  updateSharedSettings,
  setStatus,
}: Props) {
  const applyCalm = () => {
    updateSettings(AUTO_IMPROVE_MODES.calm);
    setStatus('Auto-improve preset: calm (Final on 4–5★, Max off).');
  };
  const applyAggressive = () => {
    updateSettings(AUTO_IMPROVE_MODES.aggressive);
    setStatus('Auto-improve preset: aggressive (Final + Max).');
  };
  const applyOff = () => {
    updateSettings(AUTO_IMPROVE_MODES.off);
    setStatus('Auto-improve disabled.');
  };
  // The old Browser presets section, folded in: quality on every tool + hold + VRAM guard,
  // and one of the modes below.
  const applyBundle = (preset: SettingsBrowserPreset) => {
    updateSharedSettings(settingsPresetSharedPatch(preset, sharedSettings));
    updateSettings(preset.comfyUi);
    setStatus(`Applied ${preset.label}.`);
  };

  const isOff =
    settings.autoRequeueFinalOnHighRating === false &&
    settings.autoRequeueMaxOnFiveStar === false &&
    settings.autoImg2imgRefineOnFiveStar !== true &&
    settings.autoMutateOnHighRating !== true &&
    settings.autoSeedExperimentOnHighRating !== true &&
    settings.autoRefineOnLowRating === false;

  const isCalm =
    !isOff &&
    settings.autoRequeueFinalOnHighRating !== false &&
    settings.autoRequeueMaxOnFiveStar === false &&
    settings.autoImg2imgRefineOnFiveStar !== true &&
    settings.autoMutateOnHighRating !== true &&
    settings.autoSeedExperimentOnHighRating !== true &&
    settings.autoRefineOnLowRating !== false;

  const isAggressive =
    !isOff &&
    settings.autoRequeueFinalOnHighRating !== false &&
    settings.autoRequeueMaxOnFiveStar !== false &&
    settings.autoImg2imgRefineOnFiveStar !== true &&
    settings.autoMutateOnHighRating !== true &&
    settings.autoSeedExperimentOnHighRating !== true &&
    settings.autoRefineOnLowRating !== false;

  // Read after mount — the log lives in browser storage.
  const [recent, setRecent] = useState<ReturnType<typeof summarizeAutoImproveLog> | null>(null);
  useEffect(() => {
    scheduleAfterCommit(() => setRecent(summarizeAutoImproveLog(loadAutoImproveLog())));
  }, []);
  const active = activeAutoImproveActions(settings);
  const preset = isOff ? 'Off' : isCalm ? 'Calm' : isAggressive ? 'Aggressive' : 'Custom';

  return (
    <ToolSection id="settings-comfyui-auto-improve" title="Auto-improve on gallery ratings">
      <p
        className="mb-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 py-2 text-xs text-[var(--text-secondary)]"
        data-testid="auto-improve-summary"
      >
        <span className="font-medium text-[var(--text-primary)]">{preset}</span>
        {active.length
          ? ` · ${active.length} on: ${active.join(', ')}`
          : ' · nothing runs on ratings'}
        {recent
          ? recent.total > 0
            ? ` · queued ${recent.total} job${recent.total === 1 ? '' : 's'} in the last 7 days (${recent.byKind
                .map(([kind, count]) => `${count} ${kind}`)
                .join(', ')})`
            : ' · nothing queued by these in the last 7 days'
          : ''}
      </p>
      <div className="mb-4 space-y-2" data-testid="settings-quick-setups">
        <p className="type-caption text-[var(--text-muted)]">Quick setup</p>
        <div className="flex flex-wrap gap-2">
          {SETTINGS_BROWSER_PRESETS.map(preset => (
            <Button
              key={preset.id}
              variant="secondary"
              size="sm"
              title={preset.description}
              onClick={() => applyBundle(preset)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <p className="type-caption text-[var(--text-muted)]">
          {SETTINGS_BROWSER_PRESETS.map(preset => `${preset.label}: ${preset.description}`).join(
            ' '
          )}
        </p>
      </div>
      <p className="mb-3 text-sm text-[var(--text-secondary)]">
        Rating-driven queue actions. Prefer Calm if you do not want surprise Max jobs.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button variant={isCalm ? 'primary' : 'secondary'} size="sm" onClick={applyCalm}>
          Calm{isCalm ? ' ✓' : ''}
        </Button>
        <Button
          variant={isAggressive ? 'primary' : 'secondary'}
          size="sm"
          onClick={applyAggressive}
        >
          Aggressive{isAggressive ? ' ✓' : ''}
        </Button>
        <Button variant={isOff ? 'primary' : 'ghost'} size="sm" onClick={applyOff}>
          Off{isOff ? ' ✓' : ''}
        </Button>
        {!isCalm && !isAggressive && !isOff ? (
          <span className="self-center text-xs text-[var(--text-muted)]">Custom mix</span>
        ) : null}
      </div>
      <CollapsibleSection
        title="Expert auto-improve toggles"
        summary="Final / Max / refine / low-star refine checkboxes"
        defaultOpen={false}
        persistKey="settings-expert-auto-improve"
      >
        <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.autoRequeueFinalOnHighRating !== false}
            onChange={event =>
              updateSettings({ autoRequeueFinalOnHighRating: event.target.checked })
            }
            className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-muted)] accent-[var(--accent)]"
          />
          Auto improve 4–5★ → Final (upscale / moiré / Lightning re-seed)
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.autoRequeueMaxOnFiveStar !== false}
            onChange={event => updateSettings({ autoRequeueMaxOnFiveStar: event.target.checked })}
            className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-muted)] accent-[var(--accent)]"
          />
          Auto improve 5★ → Max
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.autoImg2imgRefineOnFiveStar === true}
            onChange={event =>
              updateSettings({ autoImg2imgRefineOnFiveStar: event.target.checked })
            }
            className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-muted)] accent-[var(--accent)]"
          />
          After 5★ upscale, also queue low-denoise refine (experimental)
        </label>
        <label className="mt-2 flex flex-col gap-1 text-sm text-[var(--text-secondary)]">
          <span>Gallery skin refine model</span>
          <select
            className="rounded border border-[var(--border-default)] bg-[var(--bg-muted)] px-2 py-1 text-[var(--text-primary)]"
            value={settings.autoSkinRefineModel ?? 'flux-2-klein-9b'}
            onChange={event => updateSettings({ autoSkinRefineModel: event.target.value })}
            data-testid="settings-gallery-skin-refine-model"
          >
            <option value="flux-2-klein-9b">Klein 9B Base (recommended)</option>
            <option value="qwen-image-edit-2511">Qwen Image Edit 2511 (pose-locked)</option>
            <option value="qwen-image-edit">Qwen Image Edit</option>
            <option value="flux-ultrareal-v4">UltraReal (routes to Klein)</option>
          </select>
          <span className="type-caption text-[var(--text-muted)]">
            Used when you tap Skin refine on a Gallery card. Soft pass rematerializes oily plastic
            skin; UltraReal remaps to Klein on queue.
          </span>
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={settings.autoRefineOnLowRating !== false}
            onChange={event => updateSettings({ autoRefineOnLowRating: event.target.checked })}
            className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-muted)] accent-[var(--accent)]"
          />
          Auto-open Refine when rated 1–2★
        </label>
      </CollapsibleSection>
      <label className="mt-3 flex items-start gap-2 text-sm text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={settings.filmTakeRatingsTeach === true}
          onChange={event => updateSettings({ filmTakeRatingsTeach: event.target.checked })}
          className="mt-0.5 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-muted)] accent-[var(--accent)]"
          data-testid="settings-film-take-ratings-teach"
        />
        <span>
          Let ratings of film takes teach the prompt tools
          <span className="block text-xs text-[var(--text-muted)]">
            Off: rating a Shot&apos;s take in the Gallery sets its stars and starts none of the
            steps above, and its words aren&apos;t scored, remembered or added to avoided tokens. A
            Compare winner among takes is not rated 5★. The pose keeper stats still count a
            take&apos;s 4–5★.
          </span>
        </span>
      </label>
    </ToolSection>
  );
}
