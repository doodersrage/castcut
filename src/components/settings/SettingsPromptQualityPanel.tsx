'use client';

import Link from 'next/link';
import RenderRealismHints from '@/components/RenderRealismHints';
import AnatomyGuardHints from '@/components/AnatomyGuardHints';
import { useState, useSyncExternalStore } from 'react';
import { ChipButton } from '@/components/ui/Field';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import {
  clearPoseLibrary,
  poseLibraryCount,
  poseLibrarySnapshot,
  replacePoseLibrary,
  subscribePoseLibrary,
  type PoseLibraryEntry,
} from '@/lib/pose/library';
import { POSE_IMPORT_GROUPS, POSE_IMPORT_LAYOUTS } from '@/lib/pose/import-layouts';
import { poseLayoutLabel } from '@/lib/pose/layout-labels';
import VramAutoThresholdNote from '@/components/settings/VramAutoThresholdNote';
import StrongerPoseControlSetting from '@/components/settings/StrongerPoseControlSetting';
import GpuMatchCard from '@/components/settings/GpuMatchCard';
import KleinEnhancerStatus, {
  kleinEnhancerInstalled,
  useKleinEnhancerNodes,
} from '@/components/settings/KleinEnhancerStatus';
import { ToolSection, accentFocusClass } from '@/components/ui/ToolPageShell';
import type { SharedToolSettings } from '@/lib/settings/cache';
import {
  MODEL_SAMPLER_PRESET_OPTIONS,
  normalizeModelSamplerPresetTier,
} from '@/lib/model/sampler-defaults';
import {
  RESOLUTION_ORIENTATION_CORE,
  RESOLUTION_ORIENTATION_OPTIONS,
  normalizeResolutionOrientation,
} from '@/lib/model/resolution-defaults';
import {
  normalizeQueueQualityProfile,
  type QueueQualityProfile,
} from '@/lib/queue/quality-profile';
import { qualityForEveryToolPatch, summarizeToolQualities } from '@/lib/app/tool-quality-profiles';
import {
  normalizeStoredPoseGuideStyle,
  type PoseGuideStylePreference,
} from '@/lib/pose/guide-prompt';

const POSE_GUIDE_STYLE_OPTIONS: Array<{
  id: PoseGuideStylePreference;
  label: string;
  description: string;
}> = [
  {
    id: 'openpose',
    label: 'OpenPose',
    description:
      'Short and Story send Image 3 as a standard OpenPose keypoint map — the pose format Qwen Image Edit understands natively, with head direction and position-based lead mapping.',
  },
  {
    id: 'openpose-hands',
    label: 'OpenPose + hands',
    description:
      'OpenPose body map plus 21-point hand keypoints, for self-touch, grips and hands on a partner. Experimental — compare against plain OpenPose in the Film loop pose-match stat.',
  },
];

/** Good / Best / Custom — the Engine's quality choices (Fast always queued as Good). */
const EVERY_TOOL_QUALITY: Array<{ id: QueueQualityProfile; label: string }> = [
  { id: 'final', label: 'Good' },
  { id: 'max', label: 'Best' },
  { id: 'followSettings', label: 'Custom' },
];

/** The one quality every tool queues with, or null when tools differ. */
function everyToolQuality(shared: SharedToolSettings): QueueQualityProfile | null {
  const values = [
    shared.queueQualityProfile,
    ...Object.values(shared.toolQueueQualityProfiles ?? {}),
  ]
    .map(profile => normalizeQueueQualityProfile(profile))
    .map(profile => (profile === 'draft' ? 'final' : profile));
  return values.every(profile => profile === values[0]) ? (values[0] ?? null) : null;
}

/** What the sampler preset does under the chosen queue quality (see resolveEffectiveSamplerPreset). */
function samplerPresetEffect(profile: QueueQualityProfile | null): string {
  if (profile === null) {
    return 'Tools use different qualities — Good treats this as a minimum, Best ignores it, Custom uses it as chosen.';
  }
  if (profile === 'followSettings') {
    return 'Used as chosen — quality is Custom.';
  }
  if (profile === 'final') {
    return 'Good uses at least Optimized — pick Max compatible or Max quality to go higher.';
  }
  return 'Not used while quality is Best (always Max quality). Pick Custom to use it.';
}

/**
 * Harvested-pose library (Day Auto-review + DWPose). Count and a reset — the entries are
 * browser-local, so this is the only way to see or clear them.
 */
function PoseLibraryControl() {
  const count = useSyncExternalStore(subscribePoseLibrary, poseLibraryCount, () => null);
  const [layout, setLayout] = useState<string>(POSE_IMPORT_LAYOUTS[0] ?? 'stand');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (count === null) {
    return null;
  }
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setStatus('Reading the pose…');
    try {
      // Loaded on demand: the import pulls in ComfyUI upload + pose detection.
      const { importPoseFromPhoto } = await import('@/lib/pose/library-import');
      const result = await importPoseFromPhoto({ file, layout });
      setStatus(
        `Saved as ${result.key} (${result.people} ${result.people === 1 ? 'person' : 'people'}).`
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1.5 type-caption text-[var(--text-muted)]">
      <div className="flex flex-wrap items-center gap-2">
        <span data-testid="pose-library-count">
          Pose library: {count} {count === 1 ? 'pose' : 'poses'} — harvested from well-matched
          stills or imported from photos (needs DWPose in ComfyUI).
        </span>
        {count > 0 ? (
          <DangerAction
            // Acts with Undo via loseWithUndo.
            confirm={null}
            onClick={() => {
              const raw = poseLibrarySnapshot();
              const label = countOf(count, 'pose');
              void loseWithUndo({
                act: () => clearPoseLibrary(),
                undo: () => {
                  let saved: PoseLibraryEntry[] | null = null;
                  try {
                    const parsed = JSON.parse(raw) as unknown;
                    if (Array.isArray(parsed)) saved = parsed as PoseLibraryEntry[];
                  } catch {
                    saved = null;
                  }
                  if (saved && replacePoseLibrary(saved)) {
                    setStatus(`Put back ${label}.`);
                    return;
                  }
                  // No silent fallback: say the library stays cleared.
                  const message = `Couldn't put the pose library back (${label}): the saved copy couldn't be read or written. The library stays cleared.`;
                  setStatus(message);
                  pushAppToast({ text: message, tone: 'danger' });
                },
                text: `Cleared pose library (${label})`,
                ask: {
                  what: 'Clear',
                  lost: [`the pose library (${label})`],
                  confirmLabel: 'Clear library',
                  testId: 'pose-library-clear-question',
                },
              });
            }}
          >
            Clear
          </DangerAction>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5">
          Import pose as
          <select
            className="rounded border border-[var(--border-default)] bg-[var(--bg-base)] px-1.5 py-0.5 text-[var(--text-primary)]"
            value={layout}
            disabled={busy}
            onChange={event => setLayout(event.target.value)}
          >
            {POSE_IMPORT_GROUPS.map(group => (
              <optgroup key={group.label} label={group.label}>
                {group.ids.map(id => (
                  <option key={id} value={id}>
                    {poseLayoutLabel(id)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="cursor-pointer underline">
          {busy ? 'Importing…' : 'from photo…'}
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            disabled={busy}
            onChange={event => {
              void onFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
      </div>
      {status ? <p data-testid="pose-library-import-status">{status}</p> : null}
    </div>
  );
}

type SettingsPromptQualityPanelProps = {
  sharedSettings: SharedToolSettings;
  sharedMounted: boolean;
  updateSharedSettings: (patch: Partial<SharedToolSettings>) => void;
  freeVramGb?: number | null;
  totalVramGb?: number | null;
};

export default function SettingsPromptQualityPanel({
  sharedSettings,
  sharedMounted,
  updateSharedSettings,
  freeVramGb,
  totalVramGb,
}: SettingsPromptQualityPanelProps) {
  const poseGuideStyle = normalizeStoredPoseGuideStyle(sharedSettings.poseGuideStyle);
  const vramEnabled = sharedSettings.vramGuardEnabled !== false;
  const minFreeGb = sharedSettings.vramGuardMinFreeGb ?? 6;
  const freeVramAfterMax = sharedSettings.freeVramAfterMax === true;
  const samplerPreset = normalizeModelSamplerPresetTier(sharedSettings.modelSamplerPreset);
  const toolsQuality = everyToolQuality(sharedSettings);
  const kleinNodes = useKleinEnhancerNodes();
  // Sub-options only matter when the pack is there (or ComfyUI hasn't said yet).
  const kleinPackMissing = kleinEnhancerInstalled(kleinNodes) === false;
  const orientation = normalizeResolutionOrientation(sharedSettings.modelResolutionOrientation);
  const coreOrientations = RESOLUTION_ORIENTATION_OPTIONS.filter(option =>
    RESOLUTION_ORIENTATION_CORE.includes(option.id)
  );

  return (
    <>
      <ToolSection id="settings-comfyui-prompt-quality" title="Prompt quality">
        <p className="text-sm text-[var(--text-muted)]">
          Defaults applied when generating and when queueing to ComfyUI. Tool sidebars can still
          override for a single session. Prompt length (concise / balanced / rich) is under{' '}
          <Link
            href="/settings?tab=llm"
            className="text-[var(--accent-text)] underline-offset-2 hover:underline"
          >
            LLM → Prompt quality
          </Link>
          .
        </p>

        <div className="space-y-2" data-testid="settings-every-tool-quality">
          <p className="type-caption text-[var(--text-muted)]">Quality on every tool</p>
          <div className="flex flex-wrap gap-1.5">
            {EVERY_TOOL_QUALITY.filter(
              option =>
                option.id !== 'followSettings' ||
                sharedSettings.useSystemWorkflows !== true ||
                toolsQuality === 'followSettings'
            ).map(option => (
              <ChipButton
                key={option.id}
                active={toolsQuality === option.id}
                disabled={!sharedMounted}
                onClick={() =>
                  updateSharedSettings(
                    qualityForEveryToolPatch(sharedSettings.toolQueueQualityProfiles, option.id)
                  )
                }
              >
                {option.label}
              </ChipButton>
            ))}
          </div>
          <p className="type-caption text-[var(--text-muted)]">
            {toolsQuality === null
              ? 'Tools use different qualities (set per tool in its Engine) — pick one to use it everywhere.'
              : 'Each tool’s Engine can still pick its own.'}
          </p>
          {toolsQuality === null ? (
            <ul
              className="type-caption space-y-0.5 text-[var(--text-secondary)]"
              data-testid="settings-tool-qualities"
            >
              {summarizeToolQualities(
                sharedSettings.toolQueueQualityProfiles,
                sharedSettings.queueQualityProfile
              ).map(group => (
                <li key={group.chip}>
                  <span className="font-medium text-[var(--text-primary)]">{group.chip}:</span>{' '}
                  {group.tools.join(', ')}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="type-caption text-[var(--text-muted)]">Default sampler preset</p>
          <div className="flex flex-wrap gap-1.5">
            {MODEL_SAMPLER_PRESET_OPTIONS.map(option => (
              <ChipButton
                key={option.id}
                active={samplerPreset === option.id}
                disabled={!sharedMounted}
                title={option.description}
                onClick={() => updateSharedSettings({ modelSamplerPreset: option.id })}
              >
                {option.label}
              </ChipButton>
            ))}
          </div>
          <p className="type-caption text-[var(--text-muted)]" data-testid="sampler-preset-effect">
            {samplerPresetEffect(toolsQuality)}
          </p>
          <p className="type-caption text-[var(--text-muted)]" data-testid="sampler-preset-scope">
            Short and Story pick their own canvas size and steps for each engine — the sampler
            preset and size defaults here apply to the Prompt tool, Outfit and batch queues.
          </p>
        </div>

        <div className="space-y-2">
          <p className="type-caption text-[var(--text-muted)]">Default orientation</p>
          <div className="flex flex-wrap gap-1.5">
            {coreOrientations.map(option => (
              <ChipButton
                key={option.id}
                active={orientation === option.id}
                disabled={!sharedMounted}
                title={option.description}
                onClick={() => updateSharedSettings({ modelResolutionOrientation: option.id })}
              >
                {option.label}
              </ChipButton>
            ))}
          </div>
          <p className="type-caption text-[var(--text-muted)]">
            Extra Qwen ratios remain available in tool sidebars.
          </p>
        </div>

        <RenderRealismHints
          mode={sharedSettings.renderRealismMode ?? 'off'}
          onModeChange={mode => updateSharedSettings({ renderRealismMode: mode })}
        />
        <div className="scroll-mt-28 space-y-2" id="settings-pose-guide">
          <p className="text-sm font-medium text-[var(--text-primary)]">Pose guide style</p>
          <div className="flex flex-wrap gap-1.5">
            {POSE_GUIDE_STYLE_OPTIONS.map(option => (
              <ChipButton
                key={option.id}
                active={poseGuideStyle === option.id}
                disabled={!sharedMounted}
                title={option.description}
                onClick={() => updateSharedSettings({ poseGuideStyle: option.id })}
              >
                {option.label}
              </ChipButton>
            ))}
          </div>
          <p className="type-caption text-[var(--text-muted)]">
            {POSE_GUIDE_STYLE_OPTIONS.find(option => option.id === poseGuideStyle)?.description}
          </p>
          <PoseLibraryControl />
          <StrongerPoseControlSetting
            checked={sharedSettings.qwenImage21PoseControl === true}
            disabled={!sharedMounted}
            onChange={next => updateSharedSettings({ qwenImage21PoseControl: next })}
          />
        </div>
        <AnatomyGuardHints
          mode={sharedSettings.anatomyGuardMode ?? 'standard'}
          onModeChange={mode => updateSharedSettings({ anatomyGuardMode: mode })}
          model={sharedSettings.model}
        />
        <label className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)]/40 px-3 py-2.5 text-sm text-[var(--text-secondary)] transition hover:bg-[var(--bg-muted)]/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--accent-ring)]">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
            checked={sharedSettings.kleinEnhancerEnabled !== false}
            disabled={!sharedMounted}
            data-testid="settings-klein-enhancer"
            onChange={event => updateSharedSettings({ kleinEnhancerEnabled: event.target.checked })}
          />
          <span>
            <span className="block font-medium text-[var(--text-primary)]">
              Flux2 Klein Enhancer pack
            </span>
            <span className="type-caption mt-0.5 block text-[var(--text-muted)]">
              Wire{' '}
              <a
                href="https://github.com/capitan01R/ComfyUI-Flux2Klein-Enhancer"
                className="ui-text-link"
                target="_blank"
                rel="noreferrer"
              >
                ComfyUI-Flux2Klein-Enhancer
              </a>{' '}
              nodes at queue time when installed: Multi ReferenceLatent on compose (plus Identity
              Feature Transfer Final when Identity lock is on); Text Enhancer on Klein T2I; optional
              Color Anchor with few-step ramp tuning. Identity lock strength maps to HARD/MID/SOFT
              (4B caps at MID).
            </span>
            {sharedMounted && sharedSettings.kleinEnhancerEnabled !== false ? (
              <KleinEnhancerStatus nodes={kleinNodes} />
            ) : null}
          </span>
        </label>
        {sharedSettings.kleinEnhancerEnabled !== false && !kleinPackMissing ? (
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-base)]/30 px-3 py-3">
            <label className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
                checked={sharedSettings.kleinEnhancerTextEnabled !== false}
                disabled={!sharedMounted}
                onChange={event =>
                  updateSharedSettings({ kleinEnhancerTextEnabled: event.target.checked })
                }
              />
              <span>
                <span className="block font-medium text-[var(--text-primary)]">Text Enhancer</span>
                <span className="type-caption mt-0.5 block text-[var(--text-muted)]">
                  Subtle positive-conditioning emphasis on Klein T2I and compose prompts.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
                checked={sharedSettings.kleinEnhancerColorAnchorEnabled !== false}
                disabled={!sharedMounted}
                onChange={event =>
                  updateSharedSettings({ kleinEnhancerColorAnchorEnabled: event.target.checked })
                }
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-[var(--text-primary)]">
                  Color Anchor (compose)
                </span>
                <span className="type-caption mt-0.5 block text-[var(--text-muted)]">
                  Anchors output channel means toward Figure 1 during sampling.
                </span>
                {sharedSettings.kleinEnhancerColorAnchorEnabled !== false ? (
                  <label className="mt-2 block space-y-1">
                    <span className="type-caption text-[var(--text-muted)]">
                      Strength —{' '}
                      {(sharedSettings.kleinEnhancerColorAnchorStrength ?? 0.45).toFixed(2)}
                    </span>
                    <input
                      type="range"
                      min={0.15}
                      max={0.85}
                      step={0.05}
                      disabled={!sharedMounted}
                      value={sharedSettings.kleinEnhancerColorAnchorStrength ?? 0.45}
                      onChange={event =>
                        updateSharedSettings({
                          kleinEnhancerColorAnchorStrength: Number(event.target.value),
                        })
                      }
                      className="w-full accent-[var(--accent)]"
                    />
                  </label>
                ) : null}
              </span>
            </label>
          </div>
        ) : null}
        <GpuMatchCard
          totalVramGb={totalVramGb}
          sharedSettings={sharedSettings}
          updateSharedSettings={updateSharedSettings}
        />

        <p className="type-caption text-[var(--text-muted)]">
          Theme and density live in{' '}
          <Link
            href="/profile"
            className="text-[var(--accent-text)] underline-offset-2 hover:underline"
          >
            Profile → Appearance
          </Link>
          .
        </p>
      </ToolSection>

      <ToolSection id="settings-comfyui-vram-guard" title="Best jobs">
        <p className="text-sm text-[var(--text-muted)]">
          Best runs the heaviest pipeline. Hold it while ComfyUI is busy, drop to Good when VRAM is
          low (skips neural upscale / peak refiner load), and free VRAM after.
        </p>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={sharedSettings.holdMaxUntilIdle === true}
            disabled={!sharedMounted}
            data-testid="settings-hold-best"
            onChange={event => updateSharedSettings({ holdMaxUntilIdle: event.target.checked })}
            className={`mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] ${accentFocusClass()}`}
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium text-[var(--text-primary)]">
              Hold Best until idle
            </span>
            <span className="block text-xs text-[var(--text-muted)]">
              Best Generate / re-queue / Upscale / Moiré / Refine wait for an empty ComfyUI queue,
              then flush from Queue → Orchestration.
            </span>
          </span>
        </label>
        {typeof freeVramGb === 'number' ? (
          <p className="type-caption text-[var(--text-muted)]">
            ComfyUI now: {freeVramGb.toFixed(1)}
            {typeof totalVramGb === 'number' ? ` / ${totalVramGb.toFixed(1)}` : ''} GB free
          </p>
        ) : null}
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={vramEnabled}
            disabled={!sharedMounted}
            onChange={event => updateSharedSettings({ vramGuardEnabled: event.target.checked })}
            className={`mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] ${accentFocusClass()}`}
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium text-[var(--text-primary)]">
              Downgrade Best → Good when VRAM is tight
            </span>
            <span className="block text-xs text-[var(--text-muted)]">
              Recommended on for 16–24GB cards while other jobs are running.
            </span>
          </span>
        </label>
        <label className="block space-y-2 text-sm">
          <span className="type-caption text-[var(--text-muted)]">
            Min free VRAM before Best (GB)
          </span>
          <input
            type="number"
            min={1}
            max={48}
            step={0.5}
            disabled={!sharedMounted || !vramEnabled}
            value={minFreeGb}
            onChange={event =>
              updateSharedSettings({
                vramGuardMinFreeGb: Number(event.target.value),
                // A typed number is a choice — stop sizing it from the GPU.
                vramGuardAutoThreshold: false,
              })
            }
            className="ui-input w-full max-w-[10rem]"
          />
        </label>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={sharedSettings.vramGuardAutoThreshold !== false}
            disabled={!sharedMounted || !vramEnabled}
            data-testid="settings-vram-auto"
            onChange={event =>
              updateSharedSettings({ vramGuardAutoThreshold: event.target.checked })
            }
            className={`mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] ${accentFocusClass()}`}
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium text-[var(--text-primary)]">
              Size it from the GPU
            </span>
            {sharedMounted && sharedSettings.vramGuardAutoThreshold !== false ? (
              <VramAutoThresholdNote totalVramGb={totalVramGb} fallbackGb={minFreeGb} />
            ) : (
              <span className="block text-xs text-[var(--text-muted)]">
                About 30% of the card&apos;s VRAM (4–12 GB) instead of the number above.
              </span>
            )}
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={freeVramAfterMax}
            disabled={!sharedMounted}
            onChange={event => updateSharedSettings({ freeVramAfterMax: event.target.checked })}
            className={`mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] ${accentFocusClass()}`}
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium text-[var(--text-primary)]">
              Free VRAM after Best jobs
            </span>
            <span className="block text-xs text-[var(--text-muted)]">
              Asks ComfyUI to unload its models once a Best-quality gallery job finishes and nothing
              else is running or waiting there. With sign-in on, this works for administrators only.
            </span>
          </span>
        </label>
      </ToolSection>
    </>
  );
}
