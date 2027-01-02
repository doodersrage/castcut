'use client';

import { appFlag } from '@/lib/app/flags';
import { useEffect, useMemo, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { canAccessNavFeature, useAllowedFeatures, useAuth } from '@/hooks/useAuth';
import {
  dismissOnboarding,
  isOnboardingChromeStep,
  isOnboardingCoreStep,
  isOnboardingSetupStep,
  isOnboardingStepAccessible,
  loadOnboardingState,
  ONBOARDING_UPDATED_EVENT,
  type OnboardingStep,
} from '@/lib/app/onboarding-store';
import { Button, ButtonLink } from '@/components/ui/Button';
import { APP_HAS_PLAY } from '@/lib/app/profile';
import {
  HEAL_READY_DOES,
  HEAL_READY_HREF,
  HEAL_READY_LABEL,
  MODEL_DOWNLOADS_HREF,
} from '@/lib/app/setup-copy';
import {
  dismissFirstRunSetupSurfaces,
  FIRST_QUEUE_SETUP_RESET_EVENT,
  FIRST_RUN_SETUP_DISMISSED_EVENT,
  isFirstRunSetupDismissed,
} from '@/lib/app/first-run-dismiss';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { saveWorkspaceMode } from '@/lib/app/workspace-mode';
import {
  SETTINGS_SYNCED_WITH_SERVER_EVENT,
  isSettingsSyncedWithServer,
} from '@/lib/settings/push-flush';

/** Longest wait for the first server sync before showing a new browser's checklist. */
const CHECKLIST_SYNC_WAIT_MS = 8000;

function StepRow({ step }: { step: OnboardingStep }) {
  const body = (
    <>
      <span
        className={step.done ? 'text-[var(--tint-success-text)]' : 'text-[var(--text-muted)]'}
        aria-hidden
      >
        {step.done ? '✓' : '○'}
      </span>
      <span className={step.done ? 'text-[var(--text-muted)] line-through' : undefined}>
        {step.label}
      </span>
    </>
  );

  if (step.done || !step.href) {
    return <li className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">{body}</li>;
  }

  return (
    <li>
      <Link
        href={step.href}
        className="flex items-center gap-2 rounded-[var(--radius-md)] text-sm text-[var(--accent-text)] max-md:min-h-8 transition hover:bg-[var(--accent-soft)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
      >
        {body}
      </Link>
    </li>
  );
}

/**
 * A film that was cut is ticked whatever the stored ticks say — a new browser or device showed
 * "Start a film" unticked right above "First film cut: Done".
 */
function withFilmFacts(state: OnboardingStep[]): OnboardingStep[] {
  if (!appFlag('onboarding.firstFilmDone')) {
    return state;
  }
  return state.map(step =>
    step.id === 'first-play-campaign' || step.id === 'first-film-cut'
      ? { ...step, done: true }
      : step
  );
}

export default function OnboardingChecklist() {
  const auth = useAuth();
  const router = useRouter();
  const workspaceMode = useWorkspaceMode();
  const isSimple = workspaceMode === 'simple';
  const allowedFeatures = useAllowedFeatures();
  const [steps, setSteps] = useState<OnboardingStep[]>([]);
  const [hidden, setHidden] = useState(false);
  const [synced, setSynced] = useState(isSettingsSyncedWithServer);
  // Setup dismissed on any surface (here, the first-queue modal, a tool's banner): its steps go.
  const [setupDismissed, setSetupDismissed] = useState(false);

  const settingsAccessible = canAccessNavFeature(allowedFeatures, 'settings');
  const accessibleSteps = useMemo(() => {
    const shown = steps.filter(
      step => !isOnboardingSetupStep(step.id) || (!setupDismissed && settingsAccessible)
    );
    if (!auth || auth.loading || !auth.authEnabled) {
      return shown;
    }
    return shown.filter(step => isOnboardingStepAccessible(step, allowedFeatures));
  }, [allowedFeatures, auth, settingsAccessible, setupDismissed, steps]);

  useEffect(() => {
    scheduleAfterCommit(() => {
      const state = withFilmFacts(loadOnboardingState());
      setSteps(state);
      setHidden(state.every(step => step.done));
    });
    const refresh = () => {
      const state = withFilmFacts(loadOnboardingState());
      setSteps(state);
      setHidden(state.every(step => step.done));
      setSetupDismissed(isFirstRunSetupDismissed());
    };
    scheduleAfterCommit(() => setSetupDismissed(isFirstRunSetupDismissed()));
    // A new browser has no ticks until the server copy lands — it showed every step as undone.
    const onSynced = () => {
      setSynced(true);
      refresh();
    };
    const syncWait = setTimeout(() => setSynced(true), CHECKLIST_SYNC_WAIT_MS);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener(ONBOARDING_UPDATED_EVENT, refresh);
    window.addEventListener(SETTINGS_SYNCED_WITH_SERVER_EVENT, onSynced);
    window.addEventListener(FIRST_RUN_SETUP_DISMISSED_EVENT, refresh);
    window.addEventListener(FIRST_QUEUE_SETUP_RESET_EVENT, refresh);
    return () => {
      window.removeEventListener(FIRST_RUN_SETUP_DISMISSED_EVENT, refresh);
      window.removeEventListener(FIRST_QUEUE_SETUP_RESET_EVENT, refresh);
      clearTimeout(syncWait);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener(ONBOARDING_UPDATED_EVENT, refresh);
      window.removeEventListener(SETTINGS_SYNCED_WITH_SERVER_EVENT, onSynced);
    };
  }, []);

  if (!synced || hidden || accessibleSteps.every(step => step.done)) {
    return null;
  }

  const dismiss = () => {
    // One dismiss: the first-queue modal and tool banners stop asking too.
    dismissOnboarding();
    dismissFirstRunSetupSurfaces();
    setHidden(true);
  };

  // Castcut shows it on Film, and only the setup: the film's own steps are on that page already.
  if (APP_HAS_PLAY) {
    const setup = accessibleSteps.find(step => step.id === 'system-workflows');
    if (!setup || setup.done) {
      return null;
    }
    return (
      <section
        aria-labelledby="film-setup-title"
        className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-4 py-3"
        data-testid="film-setup"
      >
        <div className="min-w-0">
          <h2 id="film-setup-title" className="type-overline text-[var(--text-muted)]">
            Get set up
          </h2>
          <p className="type-caption text-[var(--text-secondary)]">
            {HEAL_READY_LABEL} {HEAL_READY_DOES}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink
            href={HEAL_READY_HREF}
            size="sm"
            variant="secondary"
            className="ui-focus ui-hit"
            data-testid="film-setup-heal"
          >
            {HEAL_READY_LABEL}
          </ButtonLink>
          <ButtonLink
            href={MODEL_DOWNLOADS_HREF}
            size="sm"
            variant="secondary"
            className="ui-focus ui-hit"
            data-testid="film-setup-models"
          >
            Download models
          </ButtonLink>
          <Button
            size="sm"
            variant="ghost"
            className="ui-focus ui-hit"
            data-testid="film-setup-dismiss"
            onClick={dismiss}
          >
            Dismiss
          </Button>
        </div>
      </section>
    );
  }

  const core = accessibleSteps.filter(step => isOnboardingCoreStep(step.id));
  const chrome = isSimple ? [] : accessibleSteps.filter(step => isOnboardingChromeStep(step.id));
  const simpleTips = isSimple
    ? accessibleSteps.filter(step => step.id === 'discover-palette' || step.id === 'pin-tool')
    : [];
  const nextOpen = core.find(step => !step.done);

  return (
    <div className="mb-6 rounded-[var(--radius-xl)] border border-[var(--accent-border)] bg-[var(--accent-muted)] p-4 shadow-[var(--shadow-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-[var(--accent-text)]">Getting started</p>
        <Button size="sm" variant="ghost" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
      {nextOpen?.href ? (
        <p className="mt-2 type-caption text-[var(--text-muted)]">
          Next:{' '}
          <Link
            href={nextOpen.href}
            className="text-[var(--accent-text)] transition hover:text-[var(--text-primary)]"
          >
            {nextOpen.label}
          </Link>
        </p>
      ) : null}

      {isSimple &&
      (nextOpen?.id === 'first-queue-success' ||
        nextOpen?.id === 'review-gallery' ||
        nextOpen?.id === 'first-play-campaign' ||
        nextOpen?.id === 'first-film-cut' ||
        nextOpen?.id === 'watch-first-film') ? (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="play-workspace-nudge">
          <p className="type-caption text-[var(--text-muted)]">
            After your first still, switch to the Film workspace for Look → Outfit → Short → Cut
            film.
          </p>
          <Button
            size="sm"
            variant="secondary"
            data-testid="play-workspace-nudge-cta"
            onClick={() => {
              saveWorkspaceMode('play');
              router.push('/play');
            }}
          >
            Open Film
          </Button>
        </div>
      ) : null}
      <ul className="mt-3 space-y-2">
        {core.map(step => (
          <StepRow key={step.id} step={step} />
        ))}
      </ul>
      {simpleTips.some(step => !step.done) ? (
        <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
          <p className="type-caption mb-2 text-[var(--text-muted)]">Quick tips</p>
          <ul className="space-y-2">
            {simpleTips.map(step => (
              <StepRow key={step.id} step={step} />
            ))}
          </ul>
        </div>
      ) : null}
      {chrome.some(step => !step.done) ? (
        <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
          <p className="type-caption mb-2 text-[var(--text-muted)]">UI tips</p>
          <ul className="space-y-2">
            {chrome.map(step => (
              <StepRow key={step.id} step={step} />
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-3 type-caption text-[var(--text-muted)]">
        Press <kbd className="rounded border border-[var(--border-default)] px-1">⌘/Ctrl+K</kbd>{' '}
        anytime to jump anywhere or find a setting.
      </p>
    </div>
  );
}
