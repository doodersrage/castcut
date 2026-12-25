'use client';

import { useEffect, useRef, useState } from 'react';
import { DangerAction, StepButton } from '@/components/ui/clickables';
import { pushAppToast } from '@/lib/app/toast';

/** What was typed in a scene's editor that closed without Save or Cancel. */
export type UnsavedSceneText = { id: number; script: string; heading: string; text: string };

/**
 * Text typed in "Edit this scene" whose editor is gone: its scene has another heading now, isn't
 * in the script any more, or was folded away. It stays here to be copied; the app never puts it
 * into a scene itself, since with two equal headings that could be the wrong one.
 */
export default function UnsavedSceneTexts({
  texts,
  onDiscard,
}: {
  texts: readonly UnsavedSceneText[];
  onDiscard: (id: number) => void;
}) {
  const [copied, setCopied] = useState<{ id: number; ok: boolean } | null>(null);
  // The box can be far above the scene that was just folded: a notice says where the text is.
  const told = useRef(-1);
  useEffect(() => {
    for (const { id, heading } of texts) {
      if (id <= told.current) continue;
      told.current = id;
      pushAppToast({ text: `What you typed for “${heading}” is kept at the top of Script.` });
    }
  }, [texts]);
  return texts.map(({ id, script, heading, text }) => (
    <div
      key={id}
      role="status"
      className="mt-3 min-w-0 space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
      data-testid="script-unsaved-text"
    >
      <p className="break-words text-sm">
        Not saved: what you typed for “{heading}” in “{script}”. Its editor closed because the
        script changed or the scene was put away. Copy it into the scene it belongs to.
      </p>
      <textarea
        readOnly
        aria-label={`What you typed for ${heading}`}
        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-xs"
        rows={Math.min(12, text.split('\n').length + 1)}
        value={text}
      />
      <div className="flex flex-wrap items-center gap-2">
        <StepButton
          size="sm"
          testId="script-unsaved-copy"
          onClick={() =>
            void (async () => navigator.clipboard.writeText(text))().then(
              () => setCopied({ id, ok: true }),
              () => setCopied({ id, ok: false })
            )
          }
        >
          Copy
        </StepButton>
        <DangerAction
          testId="script-unsaved-discard"
          confirm={{
            what: 'Discard',
            lost: [`what you typed for “${heading}” in “${script}”`],
            kept: 'The script stays as it is.',
            confirmLabel: 'Discard text',
            testId: 'script-unsaved-discard-question',
          }}
          onClick={() => onDiscard(id)}
        >
          Discard
        </DangerAction>
        <span className="type-caption" role="status">
          {copied?.id === id
            ? copied.ok
              ? 'Copied.'
              : 'The browser didn’t allow copying. Select the text and copy it.'
            : ''}
        </span>
      </div>
    </div>
  ));
}
