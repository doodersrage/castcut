'use client';

import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { entryPlayChecks, galleryNeedsLookReasons } from '@/lib/gallery/needs-look';
import {
  galleryClipReplaced,
  normalizeTakeUnchecked,
  TAKE_CHECK_LABEL,
  takeUncheckedPhrases,
} from '@/lib/gallery/play-checks';

/**
 * "pose 82% · face 64%" from Day / Story checks, and what a clip or marks check found — warning
 * tint when anything needs a look (gallery-needs-look.ts) or a check couldn't run ("unchecked:
 * room, marks", why in its title). A clip filed later whose take holds a newer clip says
 * "replaced" (clip-backfill.ts).
 */
export default function GalleryPlayChecksBadge({ entry }: { entry: ComfyGalleryEntry }) {
  const checks = entryPlayChecks(entry) ?? { at: 0 };
  const replaced = galleryClipReplaced(entry);
  const reasons = galleryNeedsLookReasons(entry);
  const unchecked = normalizeTakeUnchecked(checks.unchecked) ?? [];
  const parts = [
    replaced ? 'replaced' : null,
    checks.pose != null ? `pose ${Math.round(checks.pose * 100)}%` : null,
    checks.face != null ? `face ${Math.round(checks.face * 100)}%` : null,
    checks.partnerFace != null ? `partner ${Math.round(checks.partnerFace * 100)}%` : null,
    typeof checks.clipCutAt === 'number' ? 'cut' : null,
    checks.clipSilent ? 'silent' : null,
    checks.clipSpeechMiss ? 'speech' : null,
    checks.marksMissing ? 'marks' : null,
    checks.outfitMiss ? 'outfit' : null,
    checks.placeMiss ? 'place' : null,
    checks.roomMiss ? 'room' : null,
    checks.keyframeMiss ? 'keyframe' : null,
    checks.referenceMiss ? 'Cast pictures' : null,
    checks.realismMiss ? 'looks fake' : null,
    unchecked.length
      ? `unchecked: ${unchecked.map(entry => TAKE_CHECK_LABEL[entry.check].short).join(', ')}`
      : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  const notChecked = takeUncheckedPhrases(checks);
  const title =
    [
      reasons.length ? `Needs a look: ${reasons.join('; ')}.` : '',
      notChecked.length ? `To check: ${notChecked.join('; ')}.` : '',
      replaced
        ? 'Replaced: its take holds a newer clip — kept here to look at; it is no take’s clip, and Cut never picks it for a film.'
        : '',
    ]
      .filter(Boolean)
      .join(' ') || 'Checks from Short, Story or the clip check';
  const warn = reasons.length > 0 || unchecked.length > 0;
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-3xs ${
        warn
          ? 'border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] text-[var(--tint-warning-text)]'
          : 'border-[var(--border-subtle)] bg-[var(--bg-muted)] text-[var(--text-secondary)]'
      }`}
      title={title}
      data-testid="gallery-card-play-checks"
    >
      {parts.join(' · ')}
    </span>
  );
}
