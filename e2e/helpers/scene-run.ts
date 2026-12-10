import { expect, type Page } from '@playwright/test';
import { waitForHydrated } from './navigation';

/**
 * Start (or Resume) the run on the page and wait until its state moves on from the one it had.
 *
 * One click, once the Start button is hydrated (a click before that is lost). It used to click
 * again every second while the state still read as before, inside the poll. Starting takes a
 * moment (the run's bundle is sent, then the server is asked to start), and the Start button goes
 * when the run starts. A click sent just as it went waited for a button that never came back, so
 * the poll never returned: the run was done on the page, and the test timed out reading the
 * state from before (issue #159). A second click also sent the run's bundle and asked the server
 * to start it again while the first start was still on its way.
 *
 * `timeout`: the sign-in specs give 150 s (handing a run to a cold CI server with sign-in on
 * took longer than 60 s, #70).
 */
export async function startRun(page: Page, timeout = 60_000): Promise<void> {
  const state = page.getByTestId('scene-run-state');
  await expect(state).toBeVisible({ timeout });
  const before = await state.getAttribute('data-state');
  const start = page.getByTestId('scene-run-start');
  await waitForHydrated(start, timeout);
  await start.click();
  await expect.poll(() => state.getAttribute('data-state'), { timeout }).not.toBe(before);
}
