'use client';

/**
 * A Gallery picture's queue notes (#336): what the queue changed in its job's graph, such as a
 * reference left out or another engine used (ComfyGalleryEntry.queueNotes, #319). Each note is
 * rendered by NoteText, so the setting paths it names are links, as on the take card, the status
 * line and the run log. Nothing shows for a picture without notes.
 */
import NoteText from '@/components/ui/NoteText';

export default function GalleryQueueNotes({
  notes,
  compact = false,
}: {
  notes?: readonly string[];
  /** On the dark lightbox chrome. */
  compact?: boolean;
}) {
  const shown = (notes ?? []).map(note => note.trim()).filter(Boolean);
  if (shown.length === 0) return null;
  return (
    <div className="space-y-1" data-testid="gallery-queue-notes">
      <p className={`type-overline ${compact ? 'text-white/45' : 'text-[var(--text-tertiary)]'}`}>
        Notes
      </p>
      <ul
        className={`space-y-0.5 text-[12px] leading-relaxed [overflow-wrap:anywhere] ${
          compact ? 'text-white/85' : 'text-[var(--text-secondary)]'
        }`}
      >
        {shown.map((note, index) => (
          <li key={`${index}-${note}`} data-testid="gallery-queue-note">
            <NoteText text={note} />
          </li>
        ))}
      </ul>
    </div>
  );
}
