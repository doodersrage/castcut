'use client';

import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import type { InterruptChoice, InterruptQuestion } from '@/lib/comfyui/interrupt-confirm';

/**
 * Two or more ComfyUIs rendering (#369, the owner's answer 2026-12-15): each running job listed
 * with its machine, and you pick which to stop. None is picked first, so Stop this render can't
 * be pressed until you do; Keep running has the focus. Escape and the backdrop keep everything.
 */
function InterruptPick({
  question,
  choices,
  onDone,
}: {
  question: InterruptQuestion;
  choices: InterruptChoice[];
  onDone: (choice: InterruptChoice | null) => void;
}) {
  const [open, setOpen] = useState(true);
  const [picked, setPicked] = useState<number | null>(null);
  const answer = (choice: InterruptChoice | null) => {
    if (!open) return;
    setOpen(false);
    onDone(choice);
  };
  return (
    <ConfirmDialog
      open={open}
      title={question.title}
      tone="danger"
      testId="queue-interrupt-confirm"
      confirmLabel={question.confirmLabel}
      cancelLabel={question.cancelLabel}
      confirmDisabled={picked === null}
      onConfirm={() => answer(picked === null ? null : (choices[picked] ?? null))}
      onCancel={() => answer(null)}
      body={
        <div className="space-y-3">
          <fieldset className="space-y-2" data-testid="queue-interrupt-pick">
            <legend className="sr-only">{question.title}</legend>
            {choices.map((choice, index) => (
              <label
                key={`${choice.url}|${choice.promptId}`}
                className="flex cursor-pointer items-start gap-2 rounded-md border border-[var(--border-subtle)] px-3 py-2"
              >
                <input
                  type="radio"
                  name="queue-interrupt-pick"
                  className="mt-1"
                  checked={picked === index}
                  onChange={() => setPicked(index)}
                />
                <span>
                  <span className="block text-[var(--text-primary)]">{choice.text}</span>
                  {choice.note ? (
                    <span className="block text-xs text-[var(--text-muted)]">{choice.note}</span>
                  ) : null}
                </span>
              </label>
            ))}
          </fieldset>
          {question.body ? <p className="whitespace-pre-line">{question.body}</p> : null}
        </div>
      }
    />
  );
}

/** Asks which running job to stop; resolves the one picked, or null (Keep running, Escape). */
export function pickInterruptJob(
  question: InterruptQuestion,
  choices: InterruptChoice[]
): Promise<InterruptChoice | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    const host = document.createElement('div');
    host.setAttribute('data-confirm-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    root.render(
      <InterruptPick
        question={question}
        choices={choices}
        onDone={choice => {
          resolve(choice);
          window.setTimeout(() => {
            root.unmount();
            host.remove();
          }, 0);
        }}
      />
    );
  });
}
