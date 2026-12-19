'use client';

import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_WILDCARDS,
  parseWildcardListFile,
  restoreWildcardList,
  type WildcardMap,
} from '@/lib/prompt/wildcard-expand';
import { FieldLabel } from '@/components/ui/Field';

type WildcardListsEditorProps = {
  lists: WildcardMap | undefined;
  disabled?: boolean;
  onChange: (lists: WildcardMap) => void;
  focusClassName?: string;
};

function normalizeName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^__+|__+$/g, '')
    .replace(/\s+/g, '_');
}

export default function WildcardListsEditor({
  lists,
  disabled,
  onChange,
  focusClassName = '',
}: WildcardListsEditorProps) {
  const custom = useMemo(() => lists ?? {}, [lists]);
  // The lists as they are now, for Undo (a click-time copy would bring back lists removed since).
  const customRef = useRef(custom);
  useEffect(() => {
    customRef.current = custom;
  }, [custom]);
  const names = useMemo(() => Object.keys(custom).sort((a, b) => a.localeCompare(b)), [custom]);
  const [selected, setSelected] = useState(names[0] ?? '');
  const [draftName, setDraftName] = useState('');
  const active = selected && custom[selected] ? selected : (names[0] ?? '');
  const body = active ? (custom[active] ?? []).join('\n') : '';

  const saveBody = (text: string) => {
    if (!active) {
      return;
    }
    const nextEntries = parseWildcardListFile(text);
    const next: WildcardMap = { ...custom };
    if (nextEntries.length === 0) {
      delete next[active];
    } else {
      next[active] = nextEntries;
    }
    onChange(next);
  };

  const addList = () => {
    const name = normalizeName(draftName);
    if (!name || custom[name]) {
      return;
    }
    onChange({ ...custom, [name]: ['option one', 'option two'] });
    setSelected(name);
    setDraftName('');
  };

  const removeList = () => {
    if (!active) {
      return;
    }
    const name = active;
    const previousLines = structuredClone(custom[name] ?? []);
    const lineCount = previousLines.filter(
      line => line.trim() && !line.trim().startsWith('#')
    ).length;
    const desc = lineCount > 0 ? `__${name}__ (${countOf(lineCount, 'option')})` : `__${name}__`;
    void loseWithUndo({
      act: () => {
        const next = { ...customRef.current };
        delete next[name];
        customRef.current = next;
        onChange(next);
        setSelected(Object.keys(next).sort()[0] ?? '');
      },
      undo: () => {
        const { lists: next, restored } = restoreWildcardList(
          customRef.current,
          name,
          previousLines
        );
        if (!restored) {
          pushAppToast({
            text: `Couldn't put back wildcard list __${name}__: a list with that name was added since.`,
            tone: 'danger',
          });
          return;
        }
        customRef.current = next;
        onChange(next);
        setSelected(name);
      },
      text: `Removed wildcard list ${desc}`,
      ask: {
        what: 'Remove',
        lost: [`wildcard list ${desc}`],
        confirmLabel: 'Remove',
        testId: 'wildcard-list-remove-question',
      },
    });
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-[var(--text-muted)]">
        Custom{' '}
        <code className="rounded bg-[var(--bg-muted)] px-1 text-[var(--accent-text)]">
          __name__
        </code>{' '}
        lists layered on built-ins ({Object.keys(DEFAULT_WILDCARDS).join(', ')}
        ). One option per line; lines starting with # are ignored.
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[10rem] flex-1">
          <FieldLabel htmlFor="wildcard-list-select">Custom list</FieldLabel>
          <select
            id="wildcard-list-select"
            value={active}
            disabled={disabled || names.length === 0}
            onChange={event => setSelected(event.target.value)}
            className={`ui-input w-full px-(--input-padding-x) py-(--input-padding-y) type-body ${focusClassName}`}
          >
            {names.length === 0 ? (
              <option value="">No custom lists yet</option>
            ) : (
              names.map(name => (
                <option key={name} value={name}>
                  __{name}__
                </option>
              ))
            )}
          </select>
        </div>
        <DangerAction
          // Acts with Undo via loseWithUndo in removeList.
          confirm={null}
          disabledReason={!active ? 'No custom list selected' : null}
          busy={disabled && Boolean(active)}
          onClick={removeList}
        >
          Remove
        </DangerAction>
      </div>

      {active ? (
        <div>
          <FieldLabel htmlFor="wildcard-list-body">Options for __{active}__</FieldLabel>
          <textarea
            id="wildcard-list-body"
            rows={8}
            value={body}
            disabled={disabled}
            spellCheck={false}
            onChange={event => saveBody(event.target.value)}
            className={`ui-input w-full font-mono text-xs leading-relaxed ${focusClassName}`}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[10rem] flex-1">
          <FieldLabel htmlFor="wildcard-list-new">New list name</FieldLabel>
          <input
            id="wildcard-list-new"
            value={draftName}
            disabled={disabled}
            placeholder="e.g. outfit"
            onChange={event => setDraftName(event.target.value)}
            className={`ui-input w-full px-(--input-padding-x) py-(--input-padding-y) type-body ${focusClassName}`}
          />
        </div>
        <Button
          variant="outline"
          type="button"
          disabled={disabled || !normalizeName(draftName)}
          onClick={addList}
          className="rounded-lg px-3 py-2 text-sm transition hover:border-[var(--border-default)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] disabled:opacity-40"
        >
          Add list
        </Button>
      </div>
    </div>
  );
}
