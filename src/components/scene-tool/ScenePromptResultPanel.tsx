'use client';

import EnhancedPromptResult from '@/components/LazyEnhancedPromptResult';
import MobileStickyQueueBar from '@/components/MobileStickyQueueBar';
import { continueEditResultProps } from '@/lib/edit/continue-edit-result-props';
import { promptResultPreviewProps } from '@/lib/prompt/result-preview-props';
import { readRawPrompt } from '@/lib/prompt/raw-prompt';
import { getReformatTargetLabel } from '@/lib/edit/reformat-target';
import type { AthleticSport } from '@/lib/scene/athletic-sport-profiles';
import type { usePromptResultActions } from '@/hooks/usePromptResultActions';
import type { SharedToolSettings } from '@/lib/settings/cache';
import type { EnrichedToolGenerateResult } from '@/lib/specialized/types';

type PromptResultActions = ReturnType<typeof usePromptResultActions>;

type ScenePromptResultLike = {
  provider?: EnrichedToolGenerateResult['provider'] | null;
  comfyNode?: string;
  limits?: EnrichedToolGenerateResult['limits'];
  diagnostics?: EnrichedToolGenerateResult['diagnostics'];
  metadata?: Record<string, unknown>;
} | null;

export type ScenePromptResultPanelProps = {
  output: string;
  onOutputChange: (value: string) => void;
  result: ScenePromptResultLike;
  copied: boolean;
  onCopy: () => void;
  actions: PromptResultActions;
  shared: Pick<SharedToolSettings, 'model' | 'detail' | 'lockedVariationSeed'>;
  selectedComfyNode: string;
  queueLabel: string;
  hints?: string;
  passHintsToFix?: boolean;
  variationSeed?: string | null;
  onLockSeed?: () => void;
  includeEditPrompt?: boolean;
  includeVariationSeed?: boolean;
  includeStickyBar?: boolean;
  /** When false, hide the Comfy Queue button (Outfit uses the action-row Queue instead). */
  showQueueButton?: boolean;
  extraMeta?: string;
  compactActions?: boolean;
  queueVariant?: 'primary' | 'secondary';
  preDiagnostics?: PromptResultActions['preDiagnostics'];
  onSendComfyUi?: () => void;
  onCopyPair?: () => void;
  onQueue?: () => void;
  previewSport?: AthleticSport | null;
  reformatTargetLabel?: string;
  resultExtras?: object;
};

/** Shared generate-result + mobile queue chrome for scene tools. */
export default function ScenePromptResultPanel({
  output,
  onOutputChange,
  result,
  copied,
  onCopy,
  actions,
  shared,
  selectedComfyNode,
  queueLabel,
  hints,
  passHintsToFix = true,
  variationSeed,
  onLockSeed,
  includeEditPrompt = true,
  includeVariationSeed = true,
  includeStickyBar = true,
  showQueueButton = true,
  extraMeta,
  compactActions,
  queueVariant,
  preDiagnostics,
  onSendComfyUi,
  onCopyPair,
  onQueue,
  previewSport,
  reformatTargetLabel,
  resultExtras,
}: ScenePromptResultPanelProps) {
  const queue = showQueueButton
    ? (onSendComfyUi ?? (() => void actions.sendComfyUi(output)))
    : undefined;

  return (
    <>
      <EnhancedPromptResult
        output={output}
        onOutputChange={onOutputChange}
        rawPrompt={readRawPrompt(result?.metadata)}
        provider={result?.provider ?? null}
        comfyNode={result?.comfyNode}
        limits={result?.limits}
        readinessModel={shared.model}
        readinessDetail={shared.detail}
        copied={copied}
        onCopy={onCopy}
        extraMeta={extraMeta}
        compactActions={compactActions}
        queueVariant={queueVariant}
        preDiagnostics={preDiagnostics}
        diagnostics={actions.diagnostics ?? result?.diagnostics ?? null}
        onSaveHistory={() =>
          actions.saveHistory({
            prompt: output,
            hints,
            metadata: result?.metadata,
          })
        }
        onSendComfyUi={queue}
        onEditPrompt={
          includeEditPrompt
            ? () => actions.editPromptOutput(output, actions.comfyUiPreviewUrl, undefined, hints)
            : undefined
        }
        {...promptResultPreviewProps(actions, output, previewSport)}
        {...continueEditResultProps(actions, output)}
        onFixPrompt={() =>
          void actions.fixPrompt(output, onOutputChange, passHintsToFix ? hints : undefined)
        }
        onCopyPair={onCopyPair ?? (() => void actions.copyPromptPair(output, previewSport))}
        onCompact={() => void actions.compactPrompt(output, onOutputChange)}
        onReformat={() => void actions.reformatForModel(output, onOutputChange)}
        reformatTargetLabel={reformatTargetLabel ?? getReformatTargetLabel(shared.model)}
        onRunPipeline={() =>
          void actions.runExportPipeline(output, onOutputChange, {
            maxChars: result?.limits?.maxChars,
            queueComfyUi: true,
          })
        }
        onExportSidecar={() =>
          void actions.exportSidecar(output, {
            comfyNode: result?.comfyNode ?? selectedComfyNode,
            ...(includeVariationSeed
              ? { variationSeed: variationSeed ?? shared.lockedVariationSeed }
              : {}),
            metadata: result?.metadata,
          })
        }
        onLockSeed={onLockSeed}
        variationSeed={includeVariationSeed ? variationSeed : undefined}
        seedLocked={
          includeVariationSeed
            ? Boolean(variationSeed && shared.lockedVariationSeed?.trim() === variationSeed.trim())
            : undefined
        }
        fixStatus={actions.fixStatus}
        compactStatus={actions.compactStatus}
        reformatStatus={actions.reformatStatus}
        pipelineStatus={actions.pipelineStatus}
        comfyUiStatus={actions.comfyUiStatus}
        comfyUiJob={actions.comfyUiJob}
        comfyUiPreviewUrl={actions.comfyUiPreviewUrl}
        historySaved={actions.historySaved}
        pairCopied={actions.pairCopied}
        {...(resultExtras ?? {})}
      />
      {includeStickyBar && queue ? (
        <MobileStickyQueueBar
          disabled={!output.trim() || Boolean(actions.comfyUiStatus?.startsWith('Queueing'))}
          label={queueLabel}
          status={actions.comfyUiStatus}
          primaryGenerate
          onQueue={onQueue ?? queue}
        />
      ) : null}
    </>
  );
}
