'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import ScriptBibleFields from '@/components/day-planner/ScriptBibleFields';
import { normalizeScriptBible, type ScriptBible } from '@/lib/day/script-bible';

const EMPTY: ScriptBible = { people: '', happened: [], open: '' };

/**
 * The open script's story bible on Script (Script brief item 1): read it, edit it, Save. The
 * writer reads it for every scene it writes for this script, and "Write the next one" starts from
 * it. Changes wait for Save (each keystroke a saved script would sync the whole script).
 */
export default function ScriptBiblePanel({
  scriptId,
  bible,
  onSave,
}: {
  scriptId: string;
  bible: ScriptBible | undefined;
  onSave: (next: ScriptBible) => void;
}) {
  const saved = bible ?? EMPTY;
  const [draft, setDraft] = useState<{ id: string; bible: ScriptBible } | null>(null);
  const editing = draft?.id === scriptId ? draft.bible : saved;
  const changed =
    JSON.stringify(normalizeScriptBible(editing) ?? null) !==
    JSON.stringify(normalizeScriptBible(saved) ?? null);
  return (
    <div className="space-y-2" data-testid="script-bible-panel">
      <ScriptBibleFields
        bible={editing}
        testId="script-bible"
        onChange={next => setDraft({ id: scriptId, bible: next })}
      />
      {changed ? (
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            data-testid="script-bible-save"
            onClick={() => {
              onSave(editing);
              setDraft(null);
            }}
          >
            Save the bible
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-testid="script-bible-undo"
            onClick={() => setDraft(null)}
          >
            Undo changes
          </Button>
        </div>
      ) : null}
    </div>
  );
}
