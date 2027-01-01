'use client';

import dynamic from 'next/dynamic';
import ClipRemoveHost from '@/components/play/ClipRemoveHost';
import ClipRestyleHost from '@/components/play/ClipRestyleHost';
import ClipBackgroundHost from '@/components/play/ClipBackgroundHost';
import MotionBrushHost from '@/components/play/MotionBrushHost';
import { registerAppSlot } from '@/components/AppSlot';
import { ToolPageSkeleton } from '@/components/ui/ViewState';
import PlayContinueChip from '@/components/PlayContinueChip';
import PlayHabitNudgeBanner from '@/components/PlayHabitNudgeBanner';
import PlayGalleryEmptyPanel from '@/components/play/PlayGalleryEmptyPanel';
import PlayChecksReadinessRows from '@/components/play/PlayChecksReadinessRows';
import PlayStudioFilmContext from '@/components/play/PlayStudioFilmContext';
import ReadyToCutBanner from '@/components/play/ReadyToCutBanner';
import PlayGuideMeSetting from '@/components/play/PlayGuideMeSetting';
import { ScriptNotOnServerNotice } from '@/components/day-planner/ScriptNotOnServerNotice';
import { usePlayChecksReadiness } from '@/hooks/usePlayChecksReadiness';

/** Play's cards in shared screens (AppSlot), registered once by PlayFeatures. */
const WorkspaceWelcome = dynamic(() => import('@/components/WorkspaceWelcome'), { ssr: false });
const PlayFilmMetricsCard = dynamic(() => import('@/components/PlayFilmMetricsCard'), {
  loading: () => <ToolPageSkeleton label="Loading play metrics" />,
});

function HomeContinue() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <PlayContinueChip hideWhenIdle={false} hideWhenHabit hideUnderKioskHeader />
    </div>
  );
}

registerAppSlot('home.top', 'play-habit-nudge', PlayHabitNudgeBanner, 0);
registerAppSlot('home.top', 'play-continue', HomeContinue, 1);
registerAppSlot('home.metrics', 'play-film-metrics', PlayFilmMetricsCard, 0);
registerAppSlot(
  'queue.top',
  'play-continue',
  function QueueContinue() {
    return <PlayContinueChip variant="secondary" hideUnderKioskHeader />;
  },
  0
);
registerAppSlot('gallery.empty', 'play-gallery-empty', PlayGalleryEmptyPanel, 0);

// Settings → Connection first run: are Play's checks (pose, face, two-person) ready?
function PlayFirstRunChecks({ refreshKey }: { refreshKey: string }) {
  const { readiness, checking, recheck } = usePlayChecksReadiness(refreshKey);
  return <PlayChecksReadinessRows readiness={readiness} checking={checking} onRecheck={recheck} />;
}
registerAppSlot('settings.firstRunChecks', 'play-checks', PlayFirstRunChecks, 0);

// First run: what do you want to make? (sample film, starter film).
registerAppSlot('shell.welcome', 'play-welcome', WorkspaceWelcome, 0);
// Gallery ⋯ → Clip → Remove from clip: paint what goes (opened by clip/remove-open.ts).
registerAppSlot('shell.overlays', 'play-clip-remove', ClipRemoveHost, 0);
// Restyle's look picker (opened by clip/restyle-open.ts from the Gallery, Day and Story).
registerAppSlot('shell.overlays', 'play-clip-restyle', ClipRestyleHost, 1);
// Change the background (opened by clip/background-open.ts from the Gallery).
registerAppSlot('shell.overlays', 'play-clip-background', ClipBackgroundHost, 1);
// Motion brush (opened by clip/motion-open.ts from a Gallery still's Make it move).
registerAppSlot('shell.overlays', 'play-motion-brush', MotionBrushHost, 2);

// Studio sidebar: the film in progress (Cast, progress, next step, back to Film).
registerAppSlot('nav.top', 'play-film-context', PlayStudioFilmContext, 0);

// Profile → Appearance: "Guide me through the steps" (habit nudge, countdowns, celebrate).
registerAppSlot('profile.preferences', 'play-guide-me', PlayGuideMeSetting, 0);

// Any page: an episode the server finished and read ahead is ready to cut (Cut it now).
registerAppSlot('shell.banners', 'play-ready-to-cut', ReadyToCutBanner, 0);

// Settings → Overview: scripts that are only in this browser, by name (#926).
registerAppSlot(
  'settings.healthNotices',
  'play-scripts-not-on-server',
  function ScriptsNotOnServer() {
    return <ScriptNotOnServerNotice className="mt-2" showNames />;
  },
  0
);
