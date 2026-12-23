'use client';

/** Versions of the cut: save the edit under a name, open another, delete one. */

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { CUT_VERSION_NAME_MAX, nextCutVersionName, type CutVersion } from '@/lib/film/cut-room';

export default function CutVersions({
  versions,
  disabled,
  onSave,
  onOpen,
  onDelete,
}: {
  versions: CutVersion[];
  disabled?: boolean;
  /** Returns the name it was saved under: a used one is numbered. */
  onSave: (name: string) => string;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="space-y-2" data-testid="cut-versions">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          maxLength={CUT_VERSION_NAME_MAX}
          placeholder={nextCutVersionName(versions)}
          aria-label="Name for this version"
          className="min-w-[10rem] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-sm text-[var(--text-primary)]"
          value={name}
          data-testid="cut-version-name"
          onChange={event => setName(event.target.value)}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          data-testid="cut-version-save"
          onClick={() => {
            const saved = onSave(name);
            setName('');
            setNote(`Saved “${saved}”.`);
          }}
        >
          Save this version
        </Button>
      </div>
      {note ? (
        <p className="type-caption text-[var(--text-muted)]" role="status">
          {note}
        </p>
      ) : null}
      {versions.length > 0 ? (
        // Any number of versions: past about eight the list scrolls (its buttons are tab stops, so
        // the keyboard brings each into view).
        <ul
          className="max-h-80 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[var(--radius-md)] border border-[var(--border-subtle)]"
          aria-label="Saved versions"
          data-testid="cut-versions-list"
        >
          {versions.map(version => (
            <li
              key={version.id}
              className="flex items-center gap-2 px-2 py-1.5 text-sm"
              data-testid={`cut-version-${version.name}`}
            >
              <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
                {version.name}
                <span className="ml-2 text-xs text-[var(--text-muted)]">
                  {new Date(version.savedAt).toLocaleString()}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                data-testid={`cut-version-open-${version.name}`}
                onClick={() => {
                  onOpen(version.id);
                  setNote(`Opened “${version.name}” — Undo goes back.`);
                }}
              >
                Open
              </Button>
              <DangerAction
                // Asks via confirmLoss(cutVersionDeleteQuestion) in useCutRoom.deleteVersion.
                confirm={null}
                aria-label={`Delete ${version.name}`}
                testId={`cut-version-delete-${version.name}`}
                onClick={() => onDelete(version.id)}
              >
                Delete
              </DangerAction>
            </li>
          ))}
        </ul>
      ) : (
        <p className="type-caption text-[var(--text-muted)]">
          Keep more than one cut of the same shots — a long one, a 30 s one for Reels.
        </p>
      )}
    </div>
  );
}
