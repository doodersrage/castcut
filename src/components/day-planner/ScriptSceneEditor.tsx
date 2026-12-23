'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { FieldError, FieldLabel, TextInput } from '@/components/ui/Field';
import { REWRITE_INSTRUCTION_MAX } from '@/lib/day/script-edit';

const AREA =
  'w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-xs';

/**
 * Edit one scene in place (Script brief item 3): its text — a line, an action, its heading — and
 * Save. With the LLM on, "Rewrite this scene" asks the writer for a new version to an instruction
 * (given the story bible and the scenes either side): the old and the new are shown side by side,
 * the new one editable, and nothing changes until Save. Saved, it goes in as Import a new version
 * does — the scene's shots, Shots and takes stay with it — and Undo puts the script back.
 */
export default function ScriptSceneEditor({
  sceneId,
  text: current,
  onSave,
  onRewrite,
}: {
  sceneId: string;
  /** The scene's lines as written. */
  text: string;
  onSave: (next: string) => void;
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

  const changed = draft.replace(/\s+$/, '') !== current.replace(/\s+$/, '');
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
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !instruction.trim()}
              data-testid="script-scene-rewrite"
              onClick={() => void rewrite()}
            >
              {busy ? 'Rewriting…' : 'Rewrite this scene'}
            </Button>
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
            data-unsaved-text={draft !== current || undefined}
            onChange={event => setDraft(event.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !changed || !draft.trim()}
          data-testid="script-scene-save"
          onClick={() => {
            onSave(draft);
            setEditing(false);
          }}
        >
          Save the scene
        </Button>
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
