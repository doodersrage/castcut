'use client';

import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { castPartName, castPartText, CAST_MERGE_RULES } from '@/lib/character/cast-merge-fields';
import {
  answerCastClash,
  castSyncState,
  serverCastSyncState,
  subscribeCastSyncState,
} from '@/lib/character/cast-sync-bases';
import { getCharacter, type CharacterRecord } from '@/lib/character/os';
import { syncRoleplayLibraryBioFromCharacter } from '@/lib/story/roleplay-library';
import { getPart, isEmptyPart, putPart, type MergeRecord } from '@/lib/storage/record-three-way';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The top of the Cast page when another browser changed this Cast too (#644): a question for each
 * part both changed, until it is answered, and a line when there is newer text to reload for.
 */
export default function CastTwoBrowsersNotice({ character }: { character: CharacterRecord }) {
  const { clashes: all, newer } = useSyncExternalStore(
    subscribeCastSyncState,
    castSyncState,
    serverCastSyncState
  );
  const [answered, setAnswered] = useState<string | null>(null);
  const clashes = all[character.id] ?? [];
  const mine = character as unknown as MergeRecord;

  return (
    <>
      {clashes.length > 0 ? (
        <section
          aria-labelledby="cast-two-browsers-title"
          className="space-y-3 rounded-[var(--radius-md)] border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-3 py-3"
          data-testid="cast-two-browsers"
        >
          <h2
            id="cast-two-browsers-title"
            className="text-sm font-medium text-[var(--tint-warning-text)]"
          >
            Changed in two browsers
          </h2>
          {clashes.map(clash => {
            const theirs = putPart(mine, clash.path, clash.value, CAST_MERGE_RULES);
            const name = castPartName(clash.path, [mine, theirs], id => getCharacter(id)?.name);
            const own = getPart(mine, clash.path, CAST_MERGE_RULES);
            const quote = (value: unknown, record: MergeRecord) => {
              if (isEmptyPart(value)) return '(empty)';
              const text = castPartText(clash.path, value, record);
              return text === null ? capital(name) : text ? `"${text}"` : '(empty)';
            };
            const [here, there] = [quote(own, mine), quote(clash.value, theirs)];
            const answer = (keep: 'mine' | 'other') => {
              answerCastClash(character.id, clash, keep);
              // Story keeps a copy of the bible: the older one there would come back on this Cast.
              const now = getCharacter(character.id);
              if (keep === 'other' && now) syncRoleplayLibraryBioFromCharacter(now);
              setAnswered(
                keep === 'mine'
                  ? `Kept this browser's ${name}.`
                  : `Now using the other browser's ${name}.`
              );
            };
            return (
              <div
                key={clash.path.join('/')}
                className="space-y-2 text-sm text-[var(--text-secondary)]"
                data-testid="cast-two-browsers-field"
              >
                <p className="break-words text-[var(--text-primary)]">
                  {capital(name)} was changed here and in another browser. Which one do you want to
                  keep?
                </p>
                {/* Things that aren't text have the same name on both sides: said once, above. */}
                {here !== there ? (
                  <>
                    <p className="whitespace-pre-wrap break-words">This browser: {here}</p>
                    <p className="whitespace-pre-wrap break-words">The other browser: {there}</p>
                  </>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={() => answer('mine')}>
                    Keep this browser&apos;s
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => answer('other')}>
                    Use the other one
                  </Button>
                </div>
              </div>
            );
          })}
          <p className="type-caption text-[var(--text-muted)]">
            Until you choose, the server keeps the other browser&apos;s.
          </p>
        </section>
      ) : null}
      <p
        className={answered ? 'type-caption break-words text-[var(--text-secondary)]' : 'sr-only'}
        data-testid="cast-two-browsers-answered"
        role="status"
      >
        {answered}
      </p>
      {newer.has(character.id) ? (
        <div
          className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-secondary)]"
          data-testid="cast-newer-elsewhere"
          role="status"
        >
          <span>This Cast has newer changes from another browser.</span>
          <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
            Reload to see them
          </Button>
        </div>
      ) : null}
    </>
  );
}
