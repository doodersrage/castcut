'use client';

import { useSyncExternalStore } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { useRecordVisitedTool } from '@/hooks/useRecordVisitedTool';
import type { AppNavLink } from '@/lib/app/nav-catalog';
import { hasChosenWorkspaceMode, WORKSPACE_MODE_CHANGED_EVENT } from '@/lib/app/workspace-mode';

const NO_PAGES: AppNavLink[] = [];

function onChosen(listener: () => void): () => void {
  window.addEventListener(WORKSPACE_MODE_CHANGED_EVENT, listener);
  return () => window.removeEventListener(WORKSPACE_MODE_CHANGED_EVENT, listener);
}

/**
 * Remembers the open page, as the sidebar did. Its own component: it reads the address's search
 * part, which needs a Suspense boundary, and the top bar must not wait behind one.
 *
 * Nothing is kept before the first-run welcome is answered: a remembered page counts as having
 * used the app before (applyWorkspaceMode), and a reload then skipped the welcome.
 */
export default function VisitedPageRecorder({ pages }: { pages: AppNavLink[] }) {
  const pathname = usePathname() ?? '';
  // More controls is never the start: as with the sidebar, every page is kept there.
  const moreControls = useWorkspaceMode() === 'studio';
  const chosen = useSyncExternalStore(onChosen, hasChosenWorkspaceMode, () => false);
  useRecordVisitedTool(
    chosen || moreControls ? pages : NO_PAGES,
    pathname,
    useSearchParams().toString()
  );
  return null;
}
