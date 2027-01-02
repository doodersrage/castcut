'use client';

import dynamic from 'next/dynamic';
import { CharacterToolPresetsSection } from '@/components/character/sections/CharacterToolPresetsSection';
import RegionalPromptBuilderPanel from '@/components/RegionalPromptBuilderPanel';
import { HistoryHintSeedPanel } from '@/components/scene-tool/HistoryHintSeedPanel';
import ScenePromptResultPanel from '@/components/scene-tool/ScenePromptResultPanel';
import { VariationSliderField } from '@/components/scene-tool/SceneToolSections';
import CharacterOsPicker from '@/components/shared-tool-controls/CharacterOsPicker';
import { SubjectShotScaleControl } from '@/components/ShotScaleControl';
import { StepButton } from '@/components/ui/clickables';
import { ChipButton, FieldDivider, FieldLabel } from '@/components/ui/Field';
import { CollapsibleSection } from '@/components/ui/ToolPageShell';
import {
  useCharacterToolOrchestration,
  type CHARACTER_SCENE_MODE_OPTIONS,
} from '@/hooks/useCharacterToolOrchestration';
import { ROLL_VARIATION_LABEL, rollVariationLabel } from '@/lib/app/tool-ui-labels';
import { accentFocusClass, accentRingClass } from '@/lib/app/tool-theme';
import { followCastOutfitInSessions } from '@/lib/cast/plate-switch';
import { loadCharacters } from '@/lib/character/os';
import type { RegionalPromptSegment } from '@/lib/prompt/regional-prompt-builder';
import { regionalPromptCustomTokens } from '@/lib/prompt/regional-prompt-builder';
import { getSportPreset } from '@/lib/scene/sport-presets';
import { readVariationSeedFromMetadata } from '@/lib/variation/seed-metadata';
import type { BatchPromptItemActions } from '@/components/EnhancedPromptResult';

const SharedToolControls = dynamic(() => import('@/components/SharedToolControls'), {
  ssr: false,
  loading: () => (
    <div className="h-32 animate-pulse rounded-2xl bg-[var(--surface-muted)]/50" aria-hidden />
  ),
});

type SceneMode = (typeof CHARACTER_SCENE_MODE_OPTIONS)[number]['value'];

const WHO_OPTIONS: ReadonlyArray<{ value: SceneMode; label: string }> = [
  { value: 'solo', label: 'One person' },
  { value: 'duo', label: 'Two people' },
  { value: 'compose', label: 'Person in a place' },
];

export type CastStillBodyProps = {
  /** Cast id when opened on a Cast's own page (no picker shown). */
  castId?: string;
  /** Cast name when opened on a Cast's own page (no picker shown). */
  castName?: string;
  /** Show a Cast picker (including None) on the Cast list (/characters). */
  castPicker?: boolean;
};

export default function CastStillBody({
  castId,
  castName,
  castPicker = false,
}: CastStillBodyProps) {
  const vm = useCharacterToolOrchestration();
  const {
    mounted,
    shared,
    updateShared,
    toolSettings,
    updateToolSettings,
    sceneMode,
    accent,
    historySeedTool,
    hintSource,
    historySeedScope,
    portraitStyle,
    generate,
    generateDisabledReason,
    rememberHints,
    soloBatchCount,
    output,
    setOutput,
    batchResults,
    setBatchResults,
    result,
    copied,
    actions,
    selectedModel,
    inferredSport,
    variationSeed,
    copyOutput,
    exportBatch,
    batchPrompts,
    lockedWardrobeLabel,
    loading,
    error,
  } = vm;

  const people = castPicker ? loadCharacters() : [];
  const activePerson = people.find(person => person.id === shared.activeCharacterId);
  const displayName = castName ?? activePerson?.name;
  // On a Cast's own page, refuse to write or queue if another Cast became active meanwhile (#148).
  const wrongCastActive = Boolean(mounted && castId && shared.activeCharacterId !== castId);
  const wrongCastMessage = wrongCastActive
    ? `Another Cast is active right now — reopen this page to make a still for ${castName ?? 'this Cast'}.`
    : undefined;
  const writeDisabledReason = wrongCastMessage
    ? wrongCastMessage
    : !mounted
      ? 'Loading settings…'
      : loading
        ? 'Wait for the prompt to finish writing.'
        : generateDisabledReason || undefined;

  const severalCount = sceneMode === 'duo' ? (toolSettings.batchCount ?? 3) : soloBatchCount;

  return (
    <div className="space-y-4" data-testid="cast-still-body">
      {castPicker ? (
        <CharacterOsPicker
          onCastChange={followCastOutfitInSessions}
          shared={shared}
          hints={toolSettings.hints}
          onApply={patch => updateShared(patch)}
        />
      ) : null}

      {wrongCastMessage ? (
        <p
          className="type-caption text-[var(--tint-warning-text)]"
          role="status"
          data-testid="cast-still-wrong-cast"
        >
          {wrongCastMessage}
        </p>
      ) : null}

      {/* 1. Who */}
      <div className="space-y-1.5">
        <FieldLabel>Who</FieldLabel>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Who">
          {WHO_OPTIONS.map(option => {
            const active = sceneMode === option.value;
            return (
              <ChipButton
                key={option.value}
                active={active}
                data-testid={`cast-still-mode-${option.value}`}
                onClick={() => updateToolSettings({ sceneMode: option.value })}
              >
                {option.label}
              </ChipButton>
            );
          })}
        </div>
        {sceneMode === 'duo' ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="cast-still-mode-note">
            {displayName
              ? `Goes to the Gallery, not to ${displayName}’s Media.`
              : 'Goes to the Gallery.'}
          </p>
        ) : null}
        {sceneMode === 'compose' ? (
          <p className="type-caption text-[var(--text-muted)]" data-testid="cast-still-mode-note">
            {displayName
              ? `Describe the person too: ${displayName}’s details aren’t added.`
              : 'Describe the person too: no Cast’s details are added.'}
          </p>
        ) : null}
      </div>

      {/* 2. The words (hidden when hintSource is random, matching old page) */}
      {hintSource !== 'random' ? (
        <div className="space-y-1">
          <FieldLabel htmlFor="cast-still-words">The words</FieldLabel>
          <textarea
            id="cast-still-words"
            data-testid="cast-still-words"
            rows={sceneMode === 'duo' ? 4 : 3}
            className="w-full rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-base)] p-2.5 text-sm"
            placeholder={
              sceneMode === 'duo'
                ? 'two female gravel cyclists in a fierce competition on a muddy doubletrack'
                : sceneMode === 'compose'
                  ? 'two female gravel cyclists in fierce competition'
                  : 'e.g. young woman in her twenties, long dark hair; on a Tokyo rooftop at night'
            }
            value={toolSettings.hints ?? ''}
            onChange={event => {
              const next = event.target.value;
              updateToolSettings({ hints: next });
              rememberHints(next);
            }}
          />
        </div>
      ) : null}

      {/* 3 & 4. Write the prompt / Write several (grey buttons — never solid on Cast) */}
      <div className="flex flex-wrap items-center gap-2">
        <StepButton
          testId="cast-still-write"
          loading={loading}
          disabledReason={writeDisabledReason}
          onClick={() => void generate(false)}
        >
          Write the prompt
        </StepButton>
        {sceneMode !== 'compose' ? (
          <StepButton
            testId="cast-still-write-several"
            disabledReason={writeDisabledReason}
            onClick={() => void generate(true)}
          >
            {severalCount > 1 ? `Write several (${severalCount})` : 'Write several'}
          </StepButton>
        ) : null}
      </div>
      {error ? (
        <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
          {error}
        </p>
      ) : null}

      {/* Result panel — same queue hook & tool names, grey Queue button */}
      <ScenePromptResultPanel
        output={output}
        onOutputChange={setOutput}
        result={result}
        copied={copied}
        onCopy={() => void copyOutput()}
        actions={actions}
        shared={shared}
        selectedComfyNode={result?.comfyNode ?? selectedModel.comfyNode}
        queueLabel="Queue character"
        queueVariant="secondary"
        hints={toolSettings.hints}
        includeStickyBar={false}
        extraMeta={
          sceneMode === 'duo' && toolSettings.sportPresetId
            ? getSportPreset(toolSettings.sportPresetId)?.label
            : undefined
        }
        preDiagnostics={actions.preDiagnostics}
        previewSport={inferredSport}
        variationSeed={variationSeed}
        onLockSeed={() => {
          if (variationSeed) {
            updateShared({ lockedVariationSeed: variationSeed });
          }
        }}
        onSendComfyUi={() => {
          if (wrongCastActive) return;
          void actions.sendComfyUi(output, inferredSport, undefined, {
            customTokens: regionalPromptCustomTokens(toolSettings.regionalSegments ?? []),
          });
        }}
        onCopyPair={() => void actions.copyPromptPair(output, inferredSport)}
        resultExtras={{
          onExportBatch: batchResults.length > 1 ? exportBatch : undefined,
          onQueueBatchComfyUi:
            batchResults.length > 1 && !wrongCastActive
              ? () => void actions.sendBatchComfyUi(batchPrompts, inferredSport)
              : undefined,
          batchItems:
            batchResults.length > 1
              ? batchResults.map(entry => ({
                  prompt: entry.prompt,
                  metadata: entry.metadata,
                }))
              : undefined,
          onBatchPromptChange:
            batchResults.length > 1
              ? (index: number, value: string) => {
                  setBatchResults(previous =>
                    previous.map((entry, entryIndex) =>
                      entryIndex === index ? { ...entry, prompt: value } : entry
                    )
                  );
                }
              : undefined,
          batchPromptActions: {
            onQueueComfyUi: prompt => {
              if (wrongCastActive) return;
              void actions.sendComfyUi(prompt, inferredSport, undefined, {
                customTokens: regionalPromptCustomTokens(toolSettings.regionalSegments ?? []),
              });
            },
            onSaveHistory: ({ prompt, metadata }) =>
              actions.saveHistory({
                prompt,
                hints: toolSettings.hints,
                metadata,
              }),
            onCopyPair: prompt => void actions.copyPromptPair(prompt, inferredSport),
            onExportSidecar: (prompt, _index, metadata) =>
              void actions.exportSidecar(prompt, {
                comfyNode: result?.comfyNode ?? selectedModel.comfyNode,
                metadata,
                variationSeed:
                  readVariationSeedFromMetadata(metadata) ?? shared.lockedVariationSeed,
              }),
          } satisfies BatchPromptItemActions,
        }}
      />

      {/* More options (closed by default; keeps everything from the old page) */}
      <CollapsibleSection
        title="More options"
        summary="Presets, history seed, regional layout, team kit, batch count, shot scale, merge style, variation, and model."
        defaultOpen={false}
        persistKey="cast-still-more-options"
      >
        <div className="space-y-4">
          <CharacterToolPresetsSection {...vm} />
          <HistoryHintSeedPanel
            tool={historySeedTool}
            hintSource={hintSource}
            historySeedScope={historySeedScope}
            hints={toolSettings.hints ?? ''}
            randomTheme={toolSettings.randomTheme ?? ''}
            lastHistorySeedEntryId={toolSettings.lastHistorySeedEntryId}
            onHintSourceChange={next => updateToolSettings({ hintSource: next })}
            onHistorySeedScopeChange={next => updateToolSettings({ historySeedScope: next })}
            onHintsChange={value => {
              updateToolSettings({ hints: value });
              rememberHints(value);
            }}
            onRandomThemeChange={next => updateToolSettings({ randomTheme: next })}
            onHistorySeedApplied={applied =>
              updateToolSettings({
                hints: applied.hints,
                lastHistorySeedEntryId: applied.entryId,
              })
            }
            accentFocusClassName={accentFocusClass(accent)}
          />
          {hintSource !== 'random' ? (
            <>
              <RegionalPromptBuilderPanel
                accentClassName={accentFocusClass(accent)}
                segments={toolSettings.regionalSegments}
                onSegmentsChange={(segments: RegionalPromptSegment[]) =>
                  updateToolSettings({ regionalSegments: segments })
                }
                onApply={prompt =>
                  updateToolSettings({
                    hints: toolSettings.hints?.trim()
                      ? `${toolSettings.hints.trim()}. ${prompt}`
                      : prompt,
                  })
                }
              />

              {sceneMode === 'duo' || sceneMode === 'compose' ? (
                <>
                  <FieldDivider />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label
                      className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--border-subtle)] p-3"
                      data-testid="cast-still-team-kit"
                    >
                      <input
                        type="checkbox"
                        checked={toolSettings.teamKit === true}
                        onChange={event => updateToolSettings({ teamKit: event.target.checked })}
                        className={`mt-1 h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] ${accentRingClass(accent)}`}
                      />
                      <span className="space-y-1">
                        <span className="text-sm font-medium text-[var(--text-primary)]">
                          Team kit
                        </span>
                        <span className="block text-xs text-[var(--text-muted)]">
                          Identical kits for both athletes. Off = rival accent colors.
                        </span>
                      </span>
                    </label>

                    {sceneMode === 'duo' ? (
                      <div className="space-y-2">
                        <FieldLabel htmlFor="cast-still-batch-count">Batch count</FieldLabel>
                        <input
                          id="cast-still-batch-count"
                          data-testid="cast-still-batch-count"
                          type="number"
                          min={1}
                          max={12}
                          value={toolSettings.batchCount ?? 3}
                          onChange={event =>
                            updateToolSettings({
                              batchCount: Math.min(
                                12,
                                Math.max(1, Number(event.target.value) || 3)
                              ),
                            })
                          }
                          className="ui-input w-full px-4 py-2 text-sm"
                        />
                      </div>
                    ) : null}
                  </div>
                </>
              ) : null}

              <SubjectShotScaleControl
                value={portraitStyle}
                onChange={value => updateToolSettings({ portraitStyle: value })}
              />

              {sceneMode === 'compose' ? (
                <>
                  <FieldDivider />
                  <FieldLabel>Merge style</FieldLabel>
                  <div className="flex flex-wrap gap-2" data-testid="cast-still-merge-style">
                    {(
                      [
                        { label: 'Layered sections', value: 'layered' },
                        { label: 'Inline prose', value: 'inline' },
                      ] as const
                    ).map(option => (
                      <ChipButton
                        key={option.value}
                        active={(toolSettings.composeStyle ?? 'layered') === option.value}
                        onClick={() => updateToolSettings({ composeStyle: option.value })}
                      >
                        {option.label}
                      </ChipButton>
                    ))}
                  </div>
                </>
              ) : null}
            </>
          ) : null}
          <VariationSliderField
            label={ROLL_VARIATION_LABEL}
            value={toolSettings.variationStrength ?? 50}
            onChange={value => updateToolSettings({ variationStrength: value })}
            valueLabel={`${rollVariationLabel(toolSettings.variationStrength ?? 50)} (${toolSettings.variationStrength ?? 50})`}
            accentRingClassName={accentRingClass(accent)}
          />
          <SharedToolControls
            toolId="character"
            shared={shared}
            onModelChange={model => updateShared({ model })}
            onDetailChange={detail => updateShared({ detail })}
            onWorkflowPresetChange={id => updateShared({ selectedWorkflowFileId: id })}
            onSharedSettingsChange={updateShared}
            detailHelp={
              sceneMode === 'duo'
                ? 'Action mode works best with Rich detail for sport scenes.'
                : 'Rich detail recommended for character sheets and portraits.'
            }
            showWardrobeOption
            alwaysIncludeClothing={shared.alwaysIncludeClothing === true}
            onAlwaysIncludeClothingChange={value => updateShared({ alwaysIncludeClothing: value })}
            seedLlmWithIngredients={shared.seedLlmWithIngredients === true}
            onSeedLlmWithIngredientsChange={value =>
              updateShared({ seedLlmWithIngredients: value })
            }
            lockedWardrobeId={shared.lockedWardrobeId}
            lockedWardrobeLabel={
              shared.lockedWardrobeId ? (lockedWardrobeLabel ?? shared.lockedWardrobeId) : undefined
            }
            onClearLockedWardrobe={() => updateShared({ lockedWardrobeId: undefined })}
            lockedLocation={shared.lockedLocation}
            onClearLockedLocation={() => updateShared({ lockedLocation: undefined })}
            lockedVariationSeed={shared.lockedVariationSeed}
            onClearLockedVariationSeed={() => updateShared({ lockedVariationSeed: undefined })}
            autoFixRules={shared.autoFixRules !== false}
            onAutoFixRulesChange={value => updateShared({ autoFixRules: value })}
            activeCharacterDescriptor={shared.activeCharacterDescriptor}
            onActiveCharacterDescriptorChange={value =>
              updateShared({ activeCharacterDescriptor: value || undefined })
            }
            recommendFromText={output || toolSettings.hints || ''}
          />
        </div>
      </CollapsibleSection>
    </div>
  );
}
