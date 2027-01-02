'use client';

import { StepButton } from '@/components/ui/clickables';
import { useAuth } from '@/hooks/useAuth';
import { useEndImpersonation } from '@/hooks/useEndImpersonation';

/** Top of every page while an administrator views the app as another user (was the sidebar's). */
export default function ImpersonationNotice() {
  const auth = useAuth();
  const endImpersonation = useEndImpersonation();
  if (!auth?.impersonating) return null;
  return (
    <div
      className="ui-alert-warning mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
      data-testid="impersonation-notice"
    >
      <p>
        Viewing as <span className="font-medium">{auth.user?.username}</span>
        {auth.impersonatorUsername ? ` (admin: ${auth.impersonatorUsername})` : ''}.
      </p>
      <StepButton onClick={() => void endImpersonation()}>Exit impersonation</StepButton>
    </div>
  );
}
