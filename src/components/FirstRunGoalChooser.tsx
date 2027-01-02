'use client';

import Link from 'next/link';
import { FIRST_RUN_GOAL_OPTIONS, saveFirstRunGoal } from '@/lib/app/first-run-goal';
import { hasChosenWorkspaceMode, saveWorkspaceMode } from '@/lib/app/workspace-mode';
import { APP_HAS_PLAY } from '@/lib/app/profile';
import { ToolSection } from '@/components/ui/ToolPageShell';

type FirstRunGoalChooserProps = {
  title?: string;
  description?: string;
  /** Persist goal + Play mode before navigation (default true). */
  persist?: boolean;
};

export default function FirstRunGoalChooser({
  title = 'What do you want to make?',
  description = 'Four paths into the studio. Film stays the flagship film loop.',
  persist = true,
}: FirstRunGoalChooserProps) {
  return (
    <ToolSection title={title} description={description} data-testid="first-run-goal-chooser">
      <div className="grid gap-2 sm:grid-cols-2">
        {FIRST_RUN_GOAL_OPTIONS.map(option => (
          <Link
            key={option.id}
            href={option.cta.href}
            data-testid={`first-run-goal-${option.id}`}
            className="ui-choice-card block text-left"
            onClick={() => {
              if (!persist) {
                return;
              }
              saveFirstRunGoal(option.id);
              // The first choice only: opening a page never changes how many controls show.
              if (
                (option.id === 'character' || option.id === 'film') &&
                !(APP_HAS_PLAY && hasChosenWorkspaceMode())
              ) {
                saveWorkspaceMode('play');
              }
            }}
          >
            <span className="block text-sm font-medium text-[var(--text-primary)]">
              {option.label}
            </span>
            <span className="type-caption mt-1 block text-[var(--text-muted)]">
              {option.description}
            </span>
          </Link>
        ))}
      </div>
    </ToolSection>
  );
}
