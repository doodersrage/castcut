'use client';

/**
 * Remove from the Gallery, with where each file is used (Gallery brief item 3, 2026-12-10). A
 * file used somewhere — a Shot's take, a kept take, a master, a Cut version, a film, a Cast or
 * outfit plate, a room, a reference — gets a warning that names every place, then Remove anyway
 * or Cancel. When the check can't be made, the warning says so and still offers both: it never
 * blocks, and never reads "couldn't check" as "not used".
 */
import { confirmAction } from '@/components/ui/ConfirmDialog';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { loadToastPreferenceEnabled } from '@/lib/app/toast';
import { galleryTrashCapNote } from '@/lib/gallery/gallery-loss';
import { loadTrash } from '@/lib/gallery/trash';
import { galleryCardCaption } from '@/lib/gallery/card-caption';
import {
  GALLERY_USAGE_UNTRACED_NOTE,
  galleryRemovePlanFrom,
  refreshGalleryUsage,
  type GalleryRemovePlan,
} from '@/lib/gallery/usage-client';
import { galleryUseLine, type GalleryUse } from '@/lib/gallery/usage';

/** What removing `entries` would touch, asked of the server now. */
export async function planGalleryRemove(
  entries: readonly ComfyGalleryEntry[]
): Promise<GalleryRemovePlan<ComfyGalleryEntry>> {
  try {
    return galleryRemovePlanFrom(entries, await refreshGalleryUsage());
  } catch {
    // Never read a check that broke as "not used".
    return { kind: 'unknown', reason: 'The check broke.', absent: false };
  }
}

function entryName(entry: ComfyGalleryEntry): string {
  return galleryCardCaption(entry.prompt) || entry.tool || 'A file';
}

function UsedList({ used }: { used: { entry: ComfyGalleryEntry; uses: GalleryUse[] }[] }) {
  const several = used.length > 1;
  return (
    <div className="max-h-64 space-y-2 overflow-y-auto" data-testid="gallery-remove-used-list">
      {used.map(({ entry, uses }) => (
        <div key={entry.id}>
          {several ? <p className="text-xs font-medium">{entryName(entry)}</p> : null}
          <ul className="list-disc pl-5 text-xs">
            {uses.map(use => (
              <li
                key={`${use.kind}|${use.label}|${use.href ?? ''}`}
                data-testid="gallery-remove-use"
              >
                {galleryUseLine(use)}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * Ask before removing `entries`. `plain`: the confirmation the caller showed before (null: it
 * removed without asking, as a card's menu does — an unused file still goes without a question,
 * unless it pushes an older one out of Trash and notices are off, so nothing else would say so).
 * True: go ahead.
 */
export async function confirmGalleryRemove(
  entries: readonly ComfyGalleryEntry[],
  plain: { title: string; body?: string; confirmLabel?: string } | null
): Promise<boolean> {
  const plan = await planGalleryRemove(entries);
  const count = entries.length;
  const them = count === 1 ? 'it' : 'them';
  const trashNote = `Removed files wait in Recently deleted for 14 days; you can restore ${them} there.`;
  const capNote = galleryTrashCapNote(loadTrash().length, count);
  if (plan.kind === 'clear' || (plan.kind === 'unknown' && plan.absent)) {
    if (!plain) {
      if (!capNote || loadToastPreferenceEnabled()) return true;
      return confirmAction({
        title: count === 1 ? 'Remove this from the Gallery?' : `Remove ${count} files?`,
        body: capNote,
        confirmLabel: 'Remove',
        tone: 'danger',
      });
    }
    const showUntraced = count > 1 && !(plan.kind === 'unknown' && plan.absent);
    return confirmAction({
      ...plain,
      // Bulk: what "not used" can't promise yet, plus the Trash-cap note when trash + N > 200.
      ...(showUntraced || capNote
        ? {
            body: (
              <div className="space-y-2">
                {plain.body ? <p>{plain.body}</p> : null}
                {showUntraced ? <p className="text-xs">{GALLERY_USAGE_UNTRACED_NOTE}</p> : null}
                {capNote ? (
                  <p className="text-xs font-medium text-[var(--tint-danger-text)]">{capNote}</p>
                ) : null}
              </div>
            ),
          }
        : {}),
      tone: 'danger',
    });
  }
  if (plan.kind === 'used') {
    const usedCount = plan.used.length;
    return confirmAction({
      title:
        count === 1
          ? 'This file is used — remove it anyway?'
          : `${usedCount} of ${count} files are used — remove them anyway?`,
      body: (
        <div className="space-y-2">
          {plain?.body ? <p>{plain.body}</p> : null}
          <p>{count === 1 ? 'It is used in:' : 'Where each one is used:'}</p>
          <UsedList used={plan.used} />
          {plan.caveat ? <p className="text-xs">{plan.caveat}</p> : null}
          <p className="text-xs">{trashNote}</p>
          {capNote ? (
            <p className="text-xs font-medium text-[var(--tint-danger-text)]">{capNote}</p>
          ) : null}
        </div>
      ),
      confirmLabel: 'Remove anyway',
      tone: 'danger',
      testId: 'gallery-remove-used',
    });
  }
  return confirmAction({
    title:
      plain?.title ?? (count === 1 ? 'Remove this from the Gallery?' : `Remove ${count} files?`),
    body: (
      <div className="space-y-2" data-testid="gallery-remove-unchecked">
        <p>
          {plan.kind === 'unknown'
            ? `Couldn’t check where ${count === 1 ? 'this file is' : 'these files are'} used: ${plan.reason}`
            : `No use was found. ${plan.caveat}`}
        </p>
        <p className="text-xs">{GALLERY_USAGE_UNTRACED_NOTE}</p>
        <p className="text-xs">{trashNote}</p>
        {capNote ? (
          <p className="text-xs font-medium text-[var(--tint-danger-text)]">{capNote}</p>
        ) : null}
      </div>
    ),
    confirmLabel: plan.kind === 'unknown' ? 'Remove anyway' : (plain?.confirmLabel ?? 'Remove'),
    tone: 'danger',
    testId: 'gallery-remove-used',
  });
}
