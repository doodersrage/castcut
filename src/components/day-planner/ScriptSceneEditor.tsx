'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DangerAction, MainButton, StepButton } from '@/components/ui/clickables';
import { chooseAction } from '@/components/ui/ConfirmDialog';
import { FieldError, FieldLabel, TextInput } from '@/components/ui/Field';
import { confirmLoss } from '@/components/ui/confirm-loss';
import {
  REWRITE_INSTRUCTION_MAX,
  type OpenedScene,
  type SceneEditRefused,
} from '@/lib/day/script-edit';

const AREA =
  'w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-xs';

/**
 * Edit one scene in place (Script brief item 3): its text — a line, an action, its heading — and
 * Save. With the LLM on, "Rewrite this scene" asks the writer for a new version to an instruction
 * (given the story bible and the scenes either side): the old and the new are shown side by side,
 * the new one editable, and nothing changes until Save. Saved, it goes in as Import a new version
 * does — the scene's shots, Shots and takes stay with it — and Undo puts the script back. A scene
 * changed in the script while it is open here isn't written over: Save says so, the text stays, and
 * replacing the new words is asked first. If the editor goes with typed text in it, `onUnsaved`
 * gets the text.
 */
export default function ScriptSceneEditor({
  sceneId,
  text: current,
  opened,
  onSave,
  onUnsaved,
  onRewrite,
}: {
  sceneId: string;
  /** The scene's lines as written. */
  text: string;
  /** The scene as it is now, to open the editor on. */
  opened: OpenedScene;
  /** Saved over the scene as it was opened; or why not. */
  onSave: (next: string, opened: OpenedScene) => SceneEditRefused | null;
  /** The editor went without Save or Cancel, with this typed in it for the scene it was opened on. */
  onUnsaved: (text: string, opened: OpenedScene) => void;
  /** The writer's version to an instruction (LLM on); throws with what went wrong. */
  onRewrite?: (instruction: string) => Promise<string>;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);
  const [instruction, setInstruction] = useState('');
  const [rewritten, setRewritten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [base, setBase] = useState(opened);
  const [refused, setRefused] = useState<SceneEditRefused | null>(null);
  const changed = draft.replace(/\s+$/, '') !== base.text;
  // What would be lost if the editor went now, and whom to give it to.
  const unsaved = useRef<(() => void) | null>(null);
  const askingRef = useRef(false);
  const dirty = editing && changed && Boolean(draft.trim());
  useEffect(() => {
    unsaved.current = dirty ? () => onUnsaved(draft, base) : null;
  });
  useEffect(() => () => unsaved.current?.(), []);

  // Warn before reload / tab close and ask before same-origin link navigation when dirty (#950).
  const latestRef = useRef({ draft, base, onSave });
  useEffect(() => {
    latestRef.current = { draft, base, onSave };
  });
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const onClick = (event: MouseEvent) => {
      if (askingRef.current || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      let dest: URL;
      try {
        dest = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (dest.origin !== window.location.origin) return;
      if (dest.pathname === window.location.pathname && dest.search === window.location.search) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const { draft: nextDraft, base: nextBase, onSave: saveFn } = latestRef.current;
      askingRef.current = true;
      void chooseAction({
        title: `Leave “${nextBase.heading}” without saving?`,
        body: 'You have unsaved edits in this scene.',
        confirmLabel: 'Save and go',
        alternateLabel: 'Leave without saving',
        cancelLabel: 'Stay',
      })
        .then(answer => {
          if (answer === 'confirm') {
            const kept = unsaved.current;
            unsaved.current = null;
            const why = saveFn(nextDraft, nextBase);
            if (why) {
              unsaved.current = kept;
              setRefused(why);
              return;
            }
            setRefused(null);
            setEditing(false);
            window.location.assign(`${dest.pathname}${dest.search}${dest.hash}`);
          } else if (answer === 'alternate') {
            unsaved.current = null;
            setEditing(false);
            window.location.assign(`${dest.pathname}${dest.search}${dest.hash}`);
          }
        })
        .finally(() => {
          askingRef.current = false;
        });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  if (!editing) {
    return (
      <Button
        size="sm"
        variant="ghost"
        data-testid={`script-scene-edit-${sceneId}`}
        onClick={() => {
          setDraft(current);
          setRewritten(false);
          setError('');
          setBase(opened);
          setRefused(null);
          setEditing(true);
        }}
      >
        Edit this scene
      </Button>
    );
  }

  const rewrite = async () => {
    if (!onRewrite || !instruction.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      setDraft(await onRewrite(instruction.trim()));
      setRewritten(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The writer did not rewrite it.');
    } finally {
      setBusy(false);
    }
  };

  const save = (over: OpenedScene) => {
    // Saving can take the editor away itself (a new heading): that text is saved.
    const kept = unsaved.current;
    unsaved.current = null;
    const why = onSave(draft, over);
    if (why) unsaved.current = kept;
    setRefused(why);
    if (!why) setEditing(false);
  };
  const replace = async (now: OpenedScene) => {
    const yes = await confirmLoss({
      what: 'Replace',
      lost: [`what “${now.heading}” says in the script now`],
      kept: 'Undo on this page brings it back, until you change the script again or reload the page.',
      confirmLabel: 'Replace it with mine',
      testId: 'script-scene-replace-question',
    });
    if (yes) save(now);
  };
  return (
    <div
      className="mt-2 space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
      data-testid={`script-scene-editor-${sceneId}`}
    >
      {onRewrite ? (
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-instruction`}>
            Rewrite this scene — what should change?
          </FieldLabel>
          <div className="flex flex-wrap gap-2">
            <TextInput
              id={`${id}-instruction`}
              className="min-w-[12rem] flex-1"
              maxLength={REWRITE_INSTRUCTION_MAX}
              placeholder="e.g. Jonah lies about where he has been; end on Mara not believing him"
              value={instruction}
              disabled={busy}
              data-testid="script-scene-instruction"
              onChange={event => setInstruction(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') void rewrite();
              }}
            />
            <StepButton
              size="sm"
              loading={busy}
              loadingLabel="Rewriting…"
              disabledReason={
                busy
                  ? 'Wait for the rewrite to finish.'
                  : !instruction.trim()
                    ? 'Write what to change first.'
                    : null
              }
              testId="script-scene-rewrite"
              onClick={() => void rewrite()}
            >
              Rewrite this scene
            </StepButton>
          </div>
        </div>
      ) : null}
      {error ? <FieldError>{error}</FieldError> : null}
      <div className={rewritten ? 'grid gap-2 md:grid-cols-2' : ''}>
        {rewritten ? (
          <div className="space-y-1">
            <p className="type-caption font-medium">As it was</p>
            <pre
              className={`${AREA} h-64 overflow-auto whitespace-pre-wrap`}
              data-testid="script-scene-old"
            >
              {current}
            </pre>
          </div>
        ) : null}
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-text`}>
            {rewritten ? 'Rewritten — change what you like' : 'The scene'}
          </FieldLabel>
          <textarea
            id={`${id}-text`}
            className={`${AREA} h-64`}
            value={draft}
            disabled={busy}
            data-testid="script-scene-text"
            onChange={event => setDraft(event.target.value)}
          />
        </div>
      </div>
      {refused ? (
        <div className="min-w-0 space-y-1 break-words" data-testid="script-scene-refused">
          <FieldError>{refused.reason}</FieldError>
          {refused.now ? (
            <>
              <p className="type-caption font-medium">In the script now</p>
              <pre className={`${AREA} max-h-40 overflow-auto whitespace-pre-wrap break-words`}>
                {refused.now.text}
              </pre>
              <DangerAction
                // Asks via confirmLoss in replace().
                confirm={null}
                testId="script-scene-replace"
                onClick={() => void replace(refused.now!)}
              >
                Replace it with mine
              </DangerAction>
            </>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <MainButton
          size="sm"
          disabledReason={
            busy
              ? 'Wait for the rewrite to finish.'
              : !draft.trim()
                ? 'Write the scene first.'
                : !changed
                  ? 'Edit the scene first.'
                  : null
          }
          testId="script-scene-save"
          onClick={() => save(base)}
        >
          Save the scene
        </MainButton>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </Button>
        <span className="type-caption text-[var(--text-muted)]">
          Its shots and their takes stay with it; a shot whose line changed is flagged.
        </span>
      </div>
    </div>
  );
}
