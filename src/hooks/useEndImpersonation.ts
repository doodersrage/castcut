'use client';

import { useAuth } from '@/hooks/useAuth';

/** Stops viewing the app as another user and goes back to the administrator's user list. */
export function useEndImpersonation(): () => Promise<void> {
  const auth = useAuth();
  return async () => {
    await fetch('/api/auth/impersonate', { method: 'DELETE' });
    await auth?.refresh();
    // Full reload on purpose: the session switched users, so nothing client-side may survive.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = '/settings?tab=users';
  };
}
