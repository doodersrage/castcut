'use client';

import dynamic from 'next/dynamic';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { TryOnReviewLine } from '@/components/fitting/TryOnReviewLine';
import { StageFrame } from '@/components/fitting/FittingStagePending';
import { Button } from '@/components/ui/Button';
import { CardAction, StepButton } from '@/components/ui/clickables';
import FittingCompareCard from '@/components/fitting/FittingCompareCard';
import BeforeAfterSlider from '@/components/ui/BeforeAfterSlider';
import type { ImageLightboxState, ImageLightboxSlideChrome } from '@/components/ui/ImageLightbox';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { buildFittingCompareLightboxState, type FittingCompareTryOn } from '@/lib/fitting/room';
import { suggestTryOnToKeep, type TryOnReview } from '@/lib/fitting/tryon-review';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { findGalleryEntryForStill, recordFixAreaInGallery } from '@/lib/edit/fix-area-gallery';
import { comfyViewUrlForStill, isComfyViewUrl } from '@/lib/comfyui/still-comfy-url';

export { TryOnReviewLine } from '@/components/fitting/TryOnReviewLine';

const OutfitTurnButton = dynamic(() => import('@/components/fitting/OutfitTurnButton'), {
  ssr: false,
  loading: () => null,
});
const ImageLightbox = dynamic(() => import('@/components/ui/ImageLightbox'), {
  ssr: false,
  loading: () => null,
});

export type FittingCompareSectionProps = {
  /** The Cast being dressed (Turn around keeps its clip on her Wardrobe outfit). */
  characterId?: string | null;
  compareTryOns: FittingCompareTryOn[];
  busy: boolean;
  onKeepTryOn: (tryOn: FittingCompareTryOn) => string | null;
  onSoftAdvance?: (href: string) => void;
  /** Remove this try-on from compare without advancing the kit deck. */
  onDismissTryOn: (tryOn: FittingCompareTryOn) => void;
  /** Fix an area (fix-area.ts) used on a try-on: the fixed picture replaces its card. */
  onUseFixedTryOn?: (
    tryOn: FittingCompareTryOn,
    fixed: { promptId: string; imageUrl: string; galleryEntryId?: string }
  ) => void;
  /** Requeue this kit / BYO from the card or lightbox. */
  onRequeueTryOn: (tryOn: FittingCompareTryOn) => void;
  /** Auto-review results by promptId (face match + outfit read). */
  reviews?: Record<string, TryOnReview>;
  /** Try-on being reviewed right now. */
  reviewingId?: string | null;
  /** Phone: no section chrome, a caption instead. */
  compact?: boolean;
  /**
   * Desk fitting room: the picked try-on large with Keep / Again / Fix / Pass and the others as
   * a strip under it; with no try-on yet it shows `pending` or `empty` instead of nothing.
   */
  layout?: 'cards' | 'stage';
  /** The try-on rendering now (stage only). */
  pending?: {
    label: string;
    status?: string | null;
    promptId?: string | null;
    /** A back view of this try-on is rendering (it fills that try-on's back frame). */
    backOfPromptId?: string | null;
    /** The shoe pass re-rendering this try-on's front. */
    replacesPromptId?: string | null;
  } | null;
  /** Front and back is on: the back frame is kept from the start (no layout jump). */
  frontBack?: boolean;
  /** The plate the try-ons start from: a finished try-on can be compared with it (Before / after). */
  plateUrl?: string;
  /** What the stage shows before the first try-on (the plate). */
  empty?: ReactNode;
};

/**
 * The try-ons to choose between, on desk and phone: a row of cards (picture → full size, Keep,
 * a ⋯ menu for Pass / Requeue) and the lightbox with Keep / Pass / Requeue chrome.
 */
export default function FittingCompareSection({
  characterId,
  compareTryOns,
  busy,
  onKeepTryOn,
  onSoftAdvance,
  onDismissTryOn,
  onRequeueTryOn,
  onUseFixedTryOn,
  reviews = {},
  reviewingId = null,
  compact = false,
  layout = 'cards',
  pending = null,
  empty = null,
  frontBack = false,
  plateUrl,
}: FittingCompareSectionProps) {
  // The stage's Before / after: the plate and the try-on under one handle.
  const [beforeAfter, setBeforeAfter] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** The render in flight when the strip pick was made — a newer render takes the stage back. */
  const [pickedFor, setPickedFor] = useState<string | null>(null);
  const suggestedId = suggestTryOnToKeep(
    compareTryOns.flatMap(tryOn =>
      reviews[tryOn.promptId]
        ? [{ promptId: tryOn.promptId, review: reviews[tryOn.promptId]! }]
        : []
    )
  );
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
  // Fix (stage button): the lightbox opens straight into Fix an area.
  const [fixOnly, setFixOnly] = useState(false);

  const openLightbox = useCallback(
    (tryOn: FittingCompareTryOn, options?: { back?: boolean }) => {
      const next = buildFittingCompareLightboxState(compareTryOns, tryOn.promptId, options);
      if (!next) {
        return;
      }
      // A plain open shows the picture; Fix sets fixOnly after this.
      setFixOnly(false);
      setLightbox({
        images: next.images,
        titles: next.titles,
        originalImages: next.images,
        index: next.index,
        title: next.title,
      });
    },
    [compareTryOns]
  );

  const keep = useCallback(
    (tryOn: FittingCompareTryOn) => {
      const href = onKeepTryOn(tryOn);
      if (href) {
        onSoftAdvance?.(href);
      }
    },
    [onKeepTryOn, onSoftAdvance]
  );

  const activeTryOn = useMemo(() => {
    if (!lightbox || compareTryOns.length === 0) {
      return null;
    }
    const title = lightbox.titles?.[lightbox.index] ?? lightbox.title;
    const url = lightbox.images[lightbox.index];
    return (
      compareTryOns.find(tryOn => tryOn.imageUrl === url) ||
      // A back view's slide: Keep / Pass / ↻ act on its try-on (Keep uses the front).
      compareTryOns.find(tryOn => tryOn.backImageUrl === url) ||
      compareTryOns.find(tryOn => (tryOn.wardrobeLabel || tryOn.wardrobeId) === title) ||
      compareTryOns[lightbox.index] ||
      null
    );
  }, [compareTryOns, lightbox]);

  const slideChrome = useMemo((): ImageLightboxSlideChrome | null => {
    if (!activeTryOn) {
      return null;
    }
    const shownUrl = lightbox?.images[lightbox.index];
    // Fix an area on the front picture (a back view's slide is its own render, not fixed here).
    const front = shownUrl && shownUrl === activeTryOn.imageUrl ? shownUrl : null;
    const gallery = front && onUseFixedTryOn ? loadComfyGallery() : [];
    const comfyUrl = front
      ? isComfyViewUrl(front)
        ? front
        : comfyViewUrlForStill({ promptId: activeTryOn.promptId }, gallery)
      : null;
    const parent = comfyUrl
      ? findGalleryEntryForStill(gallery, { promptId: activeTryOn.promptId, comfyUrl })
      : null;
    return {
      fixArea:
        front && onUseFixedTryOn
          ? {
              displayUrl: front,
              comfyUrl,
              workflowJson: parent?.workflowJson ?? null,
              galleryEntryId: parent?.id ?? null,
              title: activeTryOn.wardrobeLabel || activeTryOn.wardrobeId,
              adult: parent?.adultCheck ? { clothed: false } : null,
              onUse: async result => {
                const entry = await recordFixAreaInGallery(parent, result);
                onUseFixedTryOn(activeTryOn, {
                  promptId: result.promptId,
                  imageUrl: result.imageUrl,
                  ...(entry ? { galleryEntryId: entry.id } : {}),
                });
                setLightbox(null);
              },
            }
          : null,
      showKeep: true,
      showPass: true,
      showRequeue: true,
      showSeedVariation: false,
      showImprove: false,
      showCompose: false,
      showInpaint: false,
      showUseStack: false,
      showUsePromptStack: false,
      showUseFace: false,
      onKeep: () => {
        setLightbox(null);
        keep(activeTryOn);
      },
      onPass: () => {
        onDismissTryOn(activeTryOn);
        setLightbox(null);
      },
      onRequeue: () => {
        void onRequeueTryOn(activeTryOn);
        setLightbox(null);
      },
    };
  }, [activeTryOn, keep, lightbox, onDismissTryOn, onRequeueTryOn, onUseFixedTryOn]);

  const lightboxElement = (
    <ImageLightbox
      state={lightbox}
      onClose={() => {
        setLightbox(null);
        setFixOnly(false);
      }}
      fixAreaOnly={fixOnly}
      slideChrome={slideChrome}
      onIndexChange={index =>
        setLightbox(previous =>
          previous
            ? {
                ...previous,
                index,
                title: previous.titles?.[index] ?? previous.title,
              }
            : previous
        )
      }
    />
  );

  if (layout === 'stage') {
    // A new render takes the stage; a pick from the strip holds until the next one starts.
    const newRender =
      pending && !pending.backOfPromptId?.trim() && !pending.replacesPromptId?.trim()
        ? pending
        : null;
    const pickHolds = pickedId && (!pending?.promptId || pickedFor === pending.promptId);
    const picked = pickHolds
      ? (compareTryOns.find(tryOn => tryOn.promptId === pickedId) ?? compareTryOns[0] ?? null)
      : newRender
        ? null
        : (compareTryOns[0] ?? null);
    const name = picked
      ? picked.wardrobeLabel || picked.wardrobeId || 'Try-on'
      : newRender
        ? newRender.label
        : '';
    // Live frames: the new try-on (front), its back view, or the shoe pass over the front.
    const frontJob =
      newRender && !picked
        ? newRender.promptId
        : picked && pending?.replacesPromptId === picked.promptId
          ? pending.promptId
          : null;
    const backJob = picked && pending?.backOfPromptId === picked.promptId ? pending.promptId : null;
    // Two frames from the start when Front and back is on, so the back does not push the layout.
    const twoUp = Boolean(picked?.backImageUrl || backJob || (frontBack && (newRender || !picked)));
    const done = Boolean(picked?.imageUrl);
    return (
      <>
        <section className="ui-card space-y-3 p-3" aria-label="Try-on" data-testid="fitting-stage">
          {picked || newRender ? (
            <figure
              data-testid={picked ? 'fitting-compare-card' : 'fitting-stage-pending'}
              data-review={picked ? (reviews[picked.promptId]?.status ?? 'none') : undefined}
              aria-busy={frontJob || backJob ? true : undefined}
              className="space-y-2"
            >
              {beforeAfter && done && plateUrl && picked?.imageUrl ? (
                <BeforeAfterSlider
                  before={plateUrl}
                  after={picked.imageUrl}
                  beforeLabel="Plate"
                  afterLabel="Try-on"
                  className="mx-auto max-w-[30rem]"
                  testId="fitting-before-after"
                />
              ) : (
                <div className={twoUp ? 'grid grid-cols-2 gap-2' : 'mx-auto max-w-[30rem]'}>
                  <StageFrame
                    job={frontJob}
                    imageUrl={frontJob ? null : (picked?.imageUrl ?? null)}
                    alt={name}
                    label={`View ${name} larger`}
                    testId="fitting-compare-front"
                    onOpen={picked && !frontJob ? () => openLightbox(picked) : undefined}
                  />
                  {twoUp ? (
                    <StageFrame
                      job={backJob}
                      imageUrl={backJob ? null : (picked?.backImageUrl ?? null)}
                      alt={`${name} — back`}
                      label={`View the back of ${name} larger`}
                      testId="fitting-compare-back"
                      waitingLabel="Back view next"
                      onOpen={
                        picked?.backImageUrl && !backJob
                          ? () => openLightbox(picked, { back: true })
                          : undefined
                      }
                    />
                  ) : null}
                </div>
              )}
              <figcaption className="type-heading truncate">
                {!picked && newRender ? `Trying on ${name}…` : name}
              </figcaption>
              {picked ? (
                <TryOnReviewLine
                  review={reviews[picked.promptId]}
                  reviewing={reviewingId === picked.promptId}
                  suggested={suggestedId === picked.promptId}
                />
              ) : (
                <p className="type-caption text-[var(--text-muted)]" role="status">
                  {pending?.status || 'Rendering — the try-on lands here.'}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <StepButton
                  size="sm"
                  // Secondary: Outfit's one solid button is Try it on (outfit-main-action.ts).
                  disabledReason={
                    busy
                      ? 'Wait for the current step to finish.'
                      : !done
                        ? 'There is no try-on picture yet.'
                        : null
                  }
                  testId="fitting-keep"
                  onClick={() => picked && keep(picked)}
                >
                  Keep
                </StepButton>
                <StepButton
                  size="sm"
                  disabledReason={
                    busy
                      ? 'Wait for the current step to finish.'
                      : !done
                        ? 'There is no try-on picture yet.'
                        : null
                  }
                  title="The same clothes again, new seed"
                  testId="fitting-requeue-try-on"
                  onClick={() => picked && void onRequeueTryOn(picked)}
                >
                  Again
                </StepButton>
                {onUseFixedTryOn ? (
                  <StepButton
                    size="sm"
                    disabledReason={
                      busy
                        ? 'Wait for the current step to finish.'
                        : !done
                          ? 'There is no try-on picture yet.'
                          : null
                    }
                    title="Open full size and fix an area (a hand, the shoes…)"
                    testId="fitting-fix-try-on"
                    onClick={() => {
                      if (!picked) return;
                      openLightbox(picked);
                      setFixOnly(true);
                    }}
                  >
                    Fix
                  </StepButton>
                ) : null}
                {characterId && picked?.imageUrl ? (
                  <OutfitTurnButton
                    characterId={characterId}
                    promptId={picked.promptId}
                    imageUrl={picked.imageUrl}
                    label={picked.wardrobeLabel || picked.wardrobeId || 'Try-on'}
                    disabled={busy || !done}
                  />
                ) : null}
                {plateUrl ? (
                  <CardAction
                    label="Before / after"
                    disabledReason={!done ? 'There is no try-on picture yet.' : null}
                    aria-pressed={beforeAfter}
                    title="The plate and the try-on under one handle — drag to see what changed"
                    testId="fitting-before-after-toggle"
                    onClick={() => setBeforeAfter(value => !value)}
                  />
                ) : null}
                <CardAction
                  label="Pass"
                  disabledReason={
                    busy
                      ? 'Wait for the current step to finish.'
                      : !done
                        ? 'There is no try-on picture yet.'
                        : null
                  }
                  title="Dismiss this try-on"
                  testId="fitting-pass-try-on"
                  onClick={() => picked && onDismissTryOn(picked)}
                />
              </div>
            </figure>
          ) : (
            <div data-testid="fitting-stage-empty">{empty}</div>
          )}
          {compareTryOns.length > 1 || (compareTryOns.length > 0 && newRender) ? (
            <div>
              <p className="type-overline mb-1 text-[var(--text-muted)]">
                Try-ons · {compareTryOns.length}
              </p>
              <div className="flex gap-2 overflow-x-auto pb-1" data-testid="fitting-stage-strip">
                {compareTryOns.map(tryOn => {
                  const label = tryOn.wardrobeLabel || tryOn.wardrobeId || 'Try-on';
                  const on = tryOn.promptId === picked?.promptId;
                  return (
                    <Button
                      variant="plain"
                      key={tryOn.promptId}
                      type="button"
                      aria-pressed={on}
                      aria-label={`Show ${label}`}
                      title={label}
                      data-testid="fitting-stage-thumb"
                      className={`shrink-0 rounded-[var(--radius-md)] border-2 p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${
                        on
                          ? 'border-[var(--accent)]'
                          : suggestedId === tryOn.promptId
                            ? 'border-[var(--accent-border)]'
                            : 'border-transparent'
                      }`}
                      onClick={() => {
                        setPickedId(tryOn.promptId);
                        setPickedFor(pending?.promptId ?? null);
                      }}
                    >
                      {tryOn.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={tryOn.imageUrl}
                          alt=""
                          className="h-20 w-14 rounded object-cover"
                        />
                      ) : (
                        <span className="block h-20 w-14 rounded bg-[var(--bg-muted)]" />
                      )}
                    </Button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>
        {lightboxElement}
      </>
    );
  }

  if (compareTryOns.length === 0) {
    return null;
  }

  const cards = (
    <div className="flex gap-3 overflow-x-auto pb-1">
      {compareTryOns.map(tryOn => (
        <FittingCompareCard
          key={tryOn.promptId}
          tryOn={tryOn}
          busy={busy}
          review={reviews[tryOn.promptId]}
          reviewing={reviewingId === tryOn.promptId}
          suggested={suggestedId === tryOn.promptId}
          onOpen={options => openLightbox(tryOn, options)}
          onKeep={() => keep(tryOn)}
          onPass={() => onDismissTryOn(tryOn)}
          onRequeue={() => void onRequeueTryOn(tryOn)}
        />
      ))}
    </div>
  );

  if (compact) {
    return (
      <>
        <div className="space-y-2" data-testid="mobile-fitting-compare">
          <p className="type-caption text-[var(--text-muted)]">
            Compare try-ons · tap for full size · Keep, or Pass / Requeue from ⋯
          </p>
          {cards}
        </div>
        {lightboxElement}
      </>
    );
  }

  return (
    <>
      <ToolSection
        title="Compare try-ons"
        description="Tap a picture for full size. Keep a winner — Short continues after Keep; Pass and Requeue are in each card's ⋯ menu, and Skip kit (below) advances the wardrobe deck."
        data-testid="fitting-compare"
      >
        {cards}
      </ToolSection>
      {lightboxElement}
    </>
  );
}
