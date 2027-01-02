/**
 * Prompt Studio is built from this code and keeps its sidebar and its words: nothing of Castcut's
 * one top bar shows there (docs/architecture-boundaries.md).
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

process.env.NEXT_PUBLIC_APP_PROFILE = 'classic';

it('Prompt Studio: the same levels, the same words, the worded Alerts button', async () => {
  const { WORKSPACE_MODE_OPTIONS, ROLEPLAY_FOCUS_ESCAPE_HREF } = await import('./workspace-mode');
  assert.deepEqual(
    WORKSPACE_MODE_OPTIONS.map(option => option.label),
    ['Simple', 'Studio', 'Full']
  );
  assert.equal(ROLEPLAY_FOCUS_ESCAPE_HREF, '/');
  const { ONBOARDING_STEPS } = await import('./onboarding-store');
  assert.match(ONBOARDING_STEPS.find(step => step.id === 'pin-tool')!.label, /in the sidebar/);
  const { default: WorkspaceModeControl } = await import('@/components/WorkspaceModeControl');
  const control = renderToStaticMarkup(<WorkspaceModeControl />);
  assert.match(control, /Workspace/);
  assert.doesNotMatch(control, /More menu|Fewer controls/);
  const { default: NotificationBell } = await import('@/components/NotificationBell');
  const bell = renderToStaticMarkup(<NotificationBell />);
  assert.match(bell, />Alerts</);
  assert.doesNotMatch(bell, /<svg/);
});

it('Prompt Studio keeps its Dashboard: the page, its link, a pin and where sign-in lands', async () => {
  const { appHasRoute } = await import('./profile');
  const { flattenAppNavLinks } = await import('./nav-catalog');
  const { resolveLandingRoute } = await import('./last-tool-route');
  const { isMovedDashboard, movedHref } = await import('./moved-routes');
  assert.equal(appHasRoute('/dashboard'), true);
  assert.equal(
    flattenAppNavLinks().some(link => link.href === '/dashboard'),
    true
  );
  assert.equal(resolveLandingRoute({}), '/dashboard');
  assert.equal(isMovedDashboard('/dashboard'), false);
  assert.equal(movedHref('/dashboard'), '/dashboard');
});
