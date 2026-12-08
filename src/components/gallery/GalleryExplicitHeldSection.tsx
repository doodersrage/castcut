'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { useAuth } from '@/hooks/useAuth';
import { EXPLICIT_DEFINITION } from '@/lib/adult/explicit-check';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import type { ExplicitHeldListItem } from '@/lib/gallery/explicit-held-client';

const REFRESH_MS = 60_000;

/**
 * The administrator's pictures held as explicit (adult content off — adult/explicit-check.ts):
 * each with a preview, who made it and when, and Release / Delete. Only the administrator (an
 * admin account, or the local user with sign-in off) sees this; the server refuses the list and
 * the previews to anyone else. Nothing here when nothing is held (after the last decision, only
 * its line).
 */
export default function GalleryExplicitHeldSection() {
  const auth = useAuth();
  const isAdmin = Boolean(auth && !auth.loading && (!auth.authEnabled || auth.isAdmin));
  const [items, setItems] = useState<ExplicitHeldListItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = await import('@/lib/gallery/explicit-held-client');
    const listed = await client.fetchExplicitHeld();
    if (listed.ok) {
      setItems(listed.items);
      return;
    }
    if ('storage' in listed) {
      // No server store: this browser's own holds (sign-in off — the local user decides).
      const gallery = await import('@/lib/gallery/comfyui-gallery');
      setItems(
        client.localExplicitHeldItems(gallery.loadComfyGallery(), entry =>
          gallery.galleryEntryPrimaryThumbUrl(entry)
        )
      );
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    const first = window.setTimeout(() => void load(), 0);
    const onUpdate = () => void load();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onUpdate);
      window.clearInterval(timer);
      window.clearTimeout(first);
    };
  }, [isAdmin, load]);

  // The last decision's line stays readable when it emptied the list.
  if (!isAdmin || (items.length === 0 && !status)) return null;

  const decide = async (item: ExplicitHeldListItem, action: 'release' | 'delete') => {
    if (action === 'delete') {
      const yes = await confirmAction({
        title: 'Delete this held picture?',
        body: `It is taken out of ${item.owner ? `${item.owner}'s` : 'the'} Gallery, its ComfyUI file and the app's copies are removed, and it stays blocked everywhere. This can't be undone.`,
        confirmLabel: 'Delete',
        tone: 'danger',
      });
      if (!yes) return;
    }
    setBusy(item.id);
    setStatus(null);
    try {
      const client = await import('@/lib/gallery/explicit-held-client');
      if (item.local) {
        const done = await client.decideLocalExplicitHold(action, item.id);
        if (!done) setStatus('That picture is no longer held.');
        else if (action === 'delete') {
          setStatus(
            "Deleted from the Gallery; the ComfyUI file couldn't be removed: server storage is off, so the app keeps no record to check the file against."
          );
        }
      } else {
        const result = await client.postExplicitDecision(action, item.id);
        if (!result.ok) setStatus(`Could not ${action} it: ${result.error}`);
        else {
          // Every file that couldn't be removed is named, with why.
          if (action === 'delete') {
            const { explicitDeleteMessage } = await import('@/lib/gallery/explicit-decisions');
            setStatus(explicitDeleteMessage(result.files));
          }
          // Your own Gallery follows at once (another user's on their next visit).
          await client.applyOwnExplicitDecisions();
        }
      }
      setStatus(previous => previous ?? (action === 'release' ? 'Released.' : 'Deleted.'));
    } finally {
      setBusy(null);
      await load();
    }
  };

  return (
    <section
      data-testid="gallery-explicit-held"
      aria-labelledby="gallery-explicit-held-title"
      className="mb-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-3"
    >
      <h2
        id="gallery-explicit-held-title"
        className="text-sm font-semibold text-[var(--text-primary)]"
      >
        Held for you to review ({items.length})
      </h2>
      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
        Explicit pictures on this install, where adult content is off — and any the check could not
        look at (marked Not checked). Only you see them; nothing else shows them or lets them leave
        the app until you release them.
      </p>
      <details data-testid="gallery-explicit-definition" className="mt-1 text-xs">
        <summary className="cursor-pointer text-[var(--text-secondary)]">What was asked</summary>
        <p className="mt-1 text-[var(--text-secondary)]">
          The vision model was asked whether each picture is explicit, with this definition:
        </p>
        <p className="mt-1 whitespace-pre-line text-[var(--text-primary)]">{EXPLICIT_DEFINITION}</p>
      </details>
      {status ? (
        <p role="status" className="mt-1 text-xs text-[var(--text-secondary)]">
          {status}
        </p>
      ) : null}
      <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(item => {
          const ageFailed = item.age === 'failed';
          return (
            <li
              key={item.id}
              data-testid="gallery-explicit-item"
              className="flex gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-2"
            >
              <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded bg-[var(--bg-subtle)]">
                {item.preview ? (
                  item.kind === 'clip' ? (
                    <video
                      src={item.preview}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label="Held clip"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.preview}
                      alt="Held picture"
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  )
                ) : (
                  <span className="flex h-full items-center justify-center text-3xs text-[var(--text-secondary)]">
                    No preview
                  </span>
                )}
                <span
                  data-testid="gallery-explicit-badge"
                  className="absolute left-1 top-1 rounded bg-[var(--tint-danger-bg)] px-1 text-3xs font-semibold border border-[var(--tint-danger-border)] text-[var(--tint-danger-text)]"
                >
                  {item.unchecked ? 'Not checked' : 'Explicit'}
                </span>
              </div>
              <div className="min-w-0 flex-1 text-xs">
                <p className="truncate text-[var(--text-primary)]">
                  {item.owner ? `By ${item.owner}` : 'Yours'} ·{' '}
                  {new Date(item.at).toLocaleDateString()}
                </p>
                {item.reason ? (
                  <p className="line-clamp-2 text-[var(--text-secondary)]">{item.reason}</p>
                ) : null}
                {ageFailed ? (
                  <p className="text-[var(--text-secondary)]">
                    The age check withheld it too: it can&apos;t be released.
                  </p>
                ) : null}
                <div className="mt-1 flex flex-wrap gap-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="gallery-explicit-release"
                    disabled={busy !== null || ageFailed}
                    onClick={() => void decide(item, 'release')}
                  >
                    Release
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid="gallery-explicit-delete"
                    disabled={busy !== null}
                    onClick={() => void decide(item, 'delete')}
                  >
                    Delete
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
