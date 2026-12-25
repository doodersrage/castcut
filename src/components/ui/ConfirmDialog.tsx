'use client';

import { useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import Dialog from '@/components/ui/Dialog';
import type { ZLayer } from '@/components/ui/z-index';

export type ConfirmTone = 'default' | 'danger';

export type ConfirmDialogProps = {
  open: boolean;
  title: ReactNode;
  /** The detail under the title. A string keeps its line breaks. */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` paints the confirm button red and focuses Cancel first. */
  tone?: ConfirmTone;
  /** Nothing to confirm: only the Cancel button (its label, e.g. "Close"), focused. */
  hideConfirm?: boolean;
  /** The confirm button can't be pressed yet (a choice in the body is still to make). */
  confirmDisabled?: boolean;
  /**
   * A third answer between Cancel and confirm (`confirm-dialog-alternate`). Shown only with
   * `onAlternate`. Escape and the backdrop still answer Cancel, never this.
   */
  alternateLabel?: string;
  onAlternate?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** Test id of the dialog; the buttons are always `confirm-dialog-confirm` / `-cancel`. */
  testId?: string;
  layer?: ZLayer;
};

/**
 * A yes / no question in the page, in place of the browser's confirm. Escape, the backdrop
 * and Cancel all answer no.
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = 'OK',
  cancelLabel = 'Cancel',
  tone = 'default',
  hideConfirm = false,
  confirmDisabled = false,
  alternateLabel,
  onAlternate,
  onConfirm,
  onCancel,
  testId = 'confirm-dialog',
  layer = 'confirm',
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      showClose={false}
      role="alertdialog"
      size="md"
      layer={layer}
      testId={testId}
      initialFocusRef={tone === 'danger' || hideConfirm ? cancelRef : confirmRef}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="ui-btn-ghost"
            data-testid="confirm-dialog-cancel"
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          {onAlternate && alternateLabel ? (
            <button
              type="button"
              className="ui-btn-secondary"
              data-testid="confirm-dialog-alternate"
              onClick={onAlternate}
            >
              {alternateLabel}
            </button>
          ) : null}
          {hideConfirm ? null : (
            <button
              ref={confirmRef}
              type="button"
              className={tone === 'danger' ? 'ui-btn-danger' : 'ui-btn-primary'}
              data-testid="confirm-dialog-confirm"
              disabled={confirmDisabled}
              onClick={onConfirm}
            >
              {confirmLabel}
            </button>
          )}
        </>
      }
    >
      {body != null ? (
        typeof body === 'string' ? (
          <p className="whitespace-pre-line text-sm text-[var(--text-secondary)]">{body}</p>
        ) : (
          <div className="text-sm text-[var(--text-secondary)]">{body}</div>
        )
      ) : null}
    </Dialog>
  );
}

export type ConfirmActionOptions = {
  title: ReactNode;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  /** Only the Cancel button (nothing to confirm): resolves false when closed. */
  hideConfirm?: boolean;
  testId?: string;
  /** Closes the question as Cancel does: what it asks about is no longer there. */
  signal?: AbortSignal;
};

function HostedConfirm<T>({
  options,
  answers,
  onDone,
}: {
  options: ConfirmActionOptions & { alternateLabel?: string };
  answers: { confirm: T; cancel: T; alternate?: T };
  onDone: (answer: T) => void;
}) {
  const [open, setOpen] = useState(true);
  const answer = (value: T) => {
    if (!open) return;
    setOpen(false);
    onDone(value);
  };
  const { alternate } = answers;
  return (
    <ConfirmDialog
      open={open}
      {...options}
      onConfirm={() => answer(answers.confirm)}
      onCancel={() => answer(answers.cancel)}
      onAlternate={alternate === undefined ? undefined : () => answer(alternate)}
    />
  );
}

function askInPage<T>(
  { signal, ...options }: ConfirmActionOptions & { alternateLabel?: string },
  answers: { confirm: T; cancel: T; alternate?: T }
): Promise<T> {
  // Already gone: the signal wouldn't tell again.
  if (signal?.aborted) return Promise.resolve(answers.cancel);
  return new Promise<T>(resolve => {
    const host = document.createElement('div');
    host.setAttribute('data-confirm-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    let done = false;
    const close = (answer: T) => {
      if (done) return;
      done = true;
      resolve(answer);
      // Unmount after this click finishes: focus goes back to the opener on the way out.
      window.setTimeout(() => {
        root.unmount();
        host.remove();
      }, 0);
    };
    signal?.addEventListener('abort', () => close(answers.cancel), { once: true });
    root.render(<HostedConfirm options={options} answers={answers} onDone={close} />);
  });
}

/**
 * Asks in the page and resolves true for the confirm button, false for Cancel / Escape / the
 * backdrop — an async stand-in for `window.confirm`. Outside a browser it resolves true, as
 * the old `typeof window === 'undefined'` guards did.
 */
export function confirmAction(options: ConfirmActionOptions): Promise<boolean> {
  if (typeof document === 'undefined') {
    return Promise.resolve(true);
  }
  return askInPage(options, { confirm: true, cancel: false });
}

export type ChooseActionOptions = ConfirmActionOptions & { alternateLabel: string };
export type ChooseActionAnswer = 'confirm' | 'alternate' | null;

/**
 * Like `confirmAction` with a third button: resolves `'confirm'`, `'alternate'`, or null for
 * Cancel / Escape / the backdrop. Closing the question is never one of the two choices.
 * Outside a browser it resolves null.
 */
export function chooseAction(options: ChooseActionOptions): Promise<ChooseActionAnswer> {
  if (typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return askInPage<ChooseActionAnswer>(options, {
    confirm: 'confirm',
    alternate: 'alternate',
    cancel: null,
  });
}

export default ConfirmDialog;
