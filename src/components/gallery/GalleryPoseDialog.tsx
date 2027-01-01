'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import PoseBodiesSvg from '@/components/pose/PoseBodiesSvg';
import { Button } from '@/components/ui/Button';
import { StepButton } from '@/components/ui/clickables';
import { SelectInput } from '@/components/ui/Field';
import Dialog from '@/components/ui/Dialog';
import { galleryEntryPrimaryViewUrl, getGalleryEntryById } from '@/lib/gallery/comfyui-gallery';
import type { PhotoPose } from '@/lib/pose/types';
import { poseTargetGroups, type PoseTargetOption } from '@/lib/pose/targets';
import { POSE_IMPORT_GROUPS } from '@/lib/pose/import-layouts';
import { poseLayoutLabel } from '@/lib/pose/layout-labels';
import { GALLERY_USE_POSE_EVENT } from '@/lib/gallery/pose-event';

type Read =
  { status: 'reading' } | { status: 'error'; message: string } | { status: 'ok'; pose: PhotoPose };

function GalleryPoseDialog({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  const titleId = useId();
  const [read, setRead] = useState<Read>({ status: 'reading' });
  const [layout, setLayout] = useState<string>('stand');
  // Where the pose can go (Play: Day slots, Story beats), each with its options read once.
  const [targets] = useState(() =>
    poseTargetGroups().map(group => ({ group, options: group.options() as PoseTargetOption[] }))
  );
  const [picked, setPicked] = useState<Record<string, string>>(() =>
    Object.fromEntries(targets.map(({ group, options }) => [group.id, options[0]?.key ?? '']))
  );
  const [done, setDone] = useState<{ text: string; href?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const entry = getGalleryEntryById(entryId);
    const url = entry ? galleryEntryPrimaryViewUrl(entry) : null;
    if (!url) {
      queueMicrotask(() => {
        if (!cancelled) setRead({ status: 'error', message: 'This entry has no still to read.' });
      });
      return;
    }
    void import('@/lib/pose/library-import')
      .then(({ readPoseFromImageUrl }) => readPoseFromImageUrl(url))
      .then(pose => {
        if (!cancelled) setRead({ status: 'ok', pose });
      })
      .catch(error => {
        if (!cancelled) {
          setRead({
            status: 'error',
            message: error instanceof Error ? error.message : 'Could not read the pose.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entryId]);

  const pose = read.status === 'ok' ? read.pose : null;

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      testId="gallery-pose-dialog"
      bodyClassName="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5"
    >
      <h2 id={titleId} className="type-heading">
        Use this pose
      </h2>
      {read.status === 'reading' ? (
        <p className="type-caption text-[var(--text-muted)]">Reading the pose (DWPose)…</p>
      ) : read.status === 'error' ? (
        <p
          className="type-caption text-[var(--tint-warning-text,var(--text-muted))]"
          data-testid="gallery-pose-error"
        >
          {read.message}
        </p>
      ) : (
        <div className="flex items-start gap-3">
          <PoseBodiesSvg
            layers={[{ bodies: read.pose.people }]}
            aspect={read.pose.aspect}
            height={120}
            label="Pose read from this still"
          />
          <p className="type-caption text-[var(--text-muted)]">
            {read.pose.people.length} {read.pose.people.length === 1 ? 'person' : 'people'} — the
            guide draws exactly this skeleton wherever you use it.
          </p>
        </div>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium text-[var(--text-primary)]">Save to the pose library</p>
        <div className="flex flex-wrap items-center gap-2">
          <SelectInput
            value={layout}
            aria-label="File the pose under"
            className="w-auto! min-w-[10rem] py-1 text-sm"
            onChange={event => setLayout(event.target.value)}
          >
            {POSE_IMPORT_GROUPS.map(group => (
              <optgroup key={group.label} label={group.label}>
                {group.ids.map(id => (
                  <option key={id} value={id}>
                    {poseLayoutLabel(id)}
                  </option>
                ))}
              </optgroup>
            ))}
          </SelectInput>
          <StepButton
            size="sm"
            disabledReason={!pose ? 'Wait for the pose to load.' : undefined}
            data-testid="gallery-pose-save"
            onClick={() => {
              if (!pose) return;
              void import('@/lib/pose/library-import')
                .then(({ savePhotoPoseToLibrary }) => {
                  const { key } = savePhotoPoseToLibrary(pose, layout);
                  setDone({
                    text: `Saved to the pose library as ${poseLayoutLabel(layout)} (${key}).`,
                  });
                })
                .catch(error =>
                  setDone({
                    text: error instanceof Error ? error.message : 'Could not save the pose.',
                  })
                );
            }}
          >
            Save
          </StepButton>
        </div>
      </div>

      {targets.map(({ group, options }) =>
        options.length > 0 ? (
          <div key={group.id} className="space-y-2">
            <p className="text-sm font-medium text-[var(--text-primary)]">{group.heading}</p>
            <div className="flex flex-wrap items-center gap-2">
              <SelectInput
                value={picked[group.id] ?? ''}
                aria-label={group.pickerLabel}
                className="w-auto! min-w-[10rem] py-1 text-sm"
                onChange={event =>
                  setPicked(current => ({ ...current, [group.id]: event.target.value }))
                }
              >
                {options.map(option => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </SelectInput>
              <StepButton
                size="sm"
                disabledReason={
                  !pose
                    ? 'Wait for the pose to load.'
                    : !picked[group.id]
                      ? 'Pick a target first.'
                      : undefined
                }
                data-testid={`gallery-pose-${group.id}`}
                onClick={() => {
                  if (!pose) return;
                  group.apply(picked[group.id] ?? '', pose);
                  setDone({ text: group.doneText, href: group.href });
                }}
              >
                Use
              </StepButton>
            </div>
          </div>
        ) : null
      )}

      {done ? (
        <p className="type-caption text-[var(--text-secondary)]" data-testid="gallery-pose-done">
          {done.text}{' '}
          {done.href ? (
            <Link href={done.href} className="ui-text-link">
              Open
            </Link>
          ) : null}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

/** Mounted once with the gallery's modals; opens the dialog when a card asks. */
export default function GalleryPoseDialogHost() {
  const [entryId, setEntryId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === 'string' && id) setEntryId(id);
    };
    window.addEventListener(GALLERY_USE_POSE_EVENT, open);
    return () => window.removeEventListener(GALLERY_USE_POSE_EVENT, open);
  }, []);
  return entryId ? (
    <GalleryPoseDialog key={entryId} entryId={entryId} onClose={() => setEntryId(null)} />
  ) : null;
}
