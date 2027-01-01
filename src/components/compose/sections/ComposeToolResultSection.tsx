'use client';

import { promptResultPreviewProps } from '@/lib/prompt/result-preview-props';
import EnhancedPromptResult from '@/components/LazyEnhancedPromptResult';
import MobileStickyQueueBar from '@/components/MobileStickyQueueBar';
import EditToolRecipeStrip from '@/components/EditToolRecipeStrip';
import { ComposeNamesNote } from '@/components/compose/sections/ComposeNamesNote';
import { continueEditResultProps } from '@/lib/edit/continue-edit-result-props';
import { getReformatTargetLabel } from '@/lib/edit/reformat-target';
import type { useComposeToolOrchestration } from '@/hooks/useComposeToolOrchestration';

type ComposeToolViewModel = ReturnType<typeof useComposeToolOrchestration>;

type ComposeToolResultSectionProps = ComposeToolViewModel;

/** As many as the shared button's label says (continueEditResultProps). */
const SEED_VARIANTS = 3;

export function ComposeToolResultSection({
  shared,
  updateShared,
  output,
  setOutput,
  copied,
  instruction,
  actions,
  selectedModel,
  queueNamed,
  namesNote,
  copyOutput,
}: ComposeToolResultSectionProps) {
  const queue = () =>
    void queueNamed(
      (prompt, options) => void actions.sendComfyUi(prompt, undefined, undefined, options)
    );
  const status = namesNote?.state === 'reading' ? 'Reading your pictures…' : actions.comfyUiStatus;
  return (
    <>
      <ComposeNamesNote note={namesNote} />
      <EnhancedPromptResult
        output={output}
        onOutputChange={setOutput}
        provider={output ? 'llm' : null}
        comfyNode={selectedModel.comfyNode}
        readinessModel={shared.model}
        readinessDetail={shared.detail}
        copied={copied}
        onCopy={() => void copyOutput()}
        diagnostics={actions.diagnostics}
        onSaveHistory={() =>
          actions.saveHistory({
            prompt: output,
            hints: instruction,
          })
        }
        onSendComfyUi={queue}
        {...promptResultPreviewProps(actions, output)}
        {...continueEditResultProps(actions, output)}
        onQueueSeedBatch={() =>
          void queueNamed(
            (prompt, options) =>
              void actions.sendSeedVariationBatch(prompt, SEED_VARIANTS, undefined, options)
          )
        }
        onFixPrompt={() => void actions.fixPrompt(output, setOutput, instruction)}
        onCopyPair={() => void actions.copyPromptPair(output)}
        onCompact={() => void actions.compactPrompt(output, setOutput)}
        onReformat={() => void actions.reformatForModel(output, setOutput)}
        reformatTargetLabel={getReformatTargetLabel(shared.model)}
        onRunPipeline={() =>
          void queueNamed(
            (prompt, options) =>
              void actions.runExportPipeline(prompt, setOutput, { queueComfyUi: true, ...options })
          )
        }
        onExportSidecar={() =>
          void actions.exportSidecar(output, { comfyNode: selectedModel.comfyNode })
        }
        fixStatus={actions.fixStatus}
        compactStatus={actions.compactStatus}
        reformatStatus={actions.reformatStatus}
        pipelineStatus={actions.pipelineStatus}
        comfyUiStatus={status}
        comfyUiJob={actions.comfyUiJob}
        comfyUiPreviewUrl={actions.comfyUiPreviewUrl}
        historySaved={actions.historySaved}
        pairCopied={actions.pairCopied}
      />
      <MobileStickyQueueBar
        disabled={!output.trim()}
        label="Queue Compose"
        status={status}
        primaryGenerate
        onQueue={queue}
      >
        <div className="mb-2">
          <EditToolRecipeStrip
            toolId="compose"
            shared={shared}
            onApplied={next => updateShared(next)}
            compact
          />
        </div>
      </MobileStickyQueueBar>
    </>
  );
}
