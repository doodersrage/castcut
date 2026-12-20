import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost } from './helpers/read-retry';

/*
 * Collab (2026-12-10): a server setting, off by default — the test server turns it on
 * (playwright.config.ts, COLLAB_ENABLED). The off-by-default refusals are unit tests
 * (src/lib/storage/collab-access.test.ts): one test server can't be both.
 */

// Compose's instruction, in Modify or Transfer mode (Transfer is the default).
const INSTRUCTION = /keep: subject face and pose|Take the jacket from Image 2/;

async function expectCollabPresenceBar(page: Page): Promise<void> {
  // Alone in the account's own room the bar is a "Collaborate…" link until opened.
  const open = page.getByTestId('collab-open');
  const room = page.getByRole('combobox', { name: 'Collab room' });
  await expect(open.or(room)).toBeVisible({ timeout: 15_000 });
  // Another test joining the room expands the bar on its own — the link can vanish mid-click.
  if (await open.isVisible()) {
    await open.click({ timeout: 3_000 }).catch(() => undefined);
  }
  await expect(page.getByRole('combobox', { name: 'Collab room' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
}

/** Types into Compose's instruction until it sticks (early keystrokes are lost to hydration). */
async function typeInstruction(page: Page, text: string): Promise<void> {
  const field = page.getByPlaceholder(INSTRUCTION);
  await expect(async () => {
    await field.fill(text, { timeout: 3_000 });
    await expect(field).toHaveValue(text, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * Re-renders the page every 50 ms without changing its text: a settings-cache refresh (what
 * another part of the page saving a setting sends).
 */
async function keepRerendering(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.setInterval(() => window.dispatchEvent(new Event('settings-cache-updated')), 50);
  });
}

/** The other browser is offered the draft, and applying it fills its instruction. */
async function expectDraftArrives(page: Page, draft: string): Promise<void> {
  const apply = page.getByRole('button', { name: 'Apply draft' });
  await expect(apply).toBeVisible({ timeout: 20_000 });
  await apply.click();
  await expect(page.getByPlaceholder(INSTRUCTION)).toHaveValue(draft, { timeout: 10_000 });
}

test.describe('Shared-project collab', () => {
  test('collab presence bar renders on Compose', async ({ page }) => {
    await ensureAuthenticated(page);
    await gotoStable(page, '/compose');
    await expectCollabPresenceBar(page);
  });

  test('sign-in off: a draft typed in one browser reaches another', async ({ page, browser }) => {
    test.skip(
      process.env.PROMPT_AUTH_ENABLED === 'true',
      'sign-in on: the two-account test below covers it'
    );
    await ensureAuthenticated(page);
    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const second = await other.newPage();
      await ensureAuthenticated(second);
      await gotoStable(second, '/compose');
      await gotoStable(page, '/compose');
      await expect(page.getByTestId('collab-open').or(page.getByTestId('collab-bar'))).toBeVisible(
        { timeout: 15_000 }
      );
      const draft = `local draft ${Date.now().toString(36)}`;
      await typeInstruction(page, draft);
      await expectDraftArrives(second, draft);
    } finally {
      await other.close();
    }
  });

  // #350: a page re-rendering with its own text unchanged hasn't edited anything; a draft that
  // arrives meanwhile is still offered (it was dropped as "within 250 ms of a local edit").
  test('sign-in off: a draft reaches a page that keeps re-rendering', async ({ page, browser }) => {
    test.skip(
      process.env.PROMPT_AUTH_ENABLED === 'true',
      'sign-in on: the two-account test below covers it'
    );
    await ensureAuthenticated(page);
    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const second = await other.newPage();
      await ensureAuthenticated(second);
      await gotoStable(second, '/compose');
      await expect(second.getByPlaceholder(INSTRUCTION)).toBeVisible({ timeout: 15_000 });
      await keepRerendering(second);
      await gotoStable(page, '/compose');
      await expect(page.getByTestId('collab-open').or(page.getByTestId('collab-bar'))).toBeVisible(
        { timeout: 15_000 }
      );
      const draft = `busy draft ${Date.now().toString(36)}`;
      await typeInstruction(page, draft);
      await expectDraftArrives(second, draft);
    } finally {
      await other.close();
    }
  });

  // #358, the sending side of #350: a regression guard, it passes on main. It guards the timing
  // of the 400 ms draft send against the settings hook's 500 ms refresh guard after a local edit
  // (useCachedSettings, LOCAL_EDIT_REFRESH_GUARD_MS): the send fires inside the guard, so a page
  // re-rendering every 50 ms still sends its draft.
  test('sign-in off: a page that keeps re-rendering still sends its draft (#358 regression guard)', async ({
    page,
    browser,
  }) => {
    test.skip(
      process.env.PROMPT_AUTH_ENABLED === 'true',
      'sign-in on: the two-account test below covers it'
    );
    await ensureAuthenticated(page);
    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const second = await other.newPage();
      await ensureAuthenticated(second);
      await gotoStable(second, '/compose');
      await expect(second.getByPlaceholder(INSTRUCTION)).toBeVisible({ timeout: 15_000 });
      await gotoStable(page, '/compose');
      await expect(page.getByTestId('collab-open').or(page.getByTestId('collab-bar'))).toBeVisible(
        { timeout: 15_000 }
      );
      await keepRerendering(page);
      const draft = `busy sender ${Date.now().toString(36)}`;
      await typeInstruction(page, draft);
      await expectDraftArrives(second, draft);
    } finally {
      await other.close();
    }
  });
});

test.describe('Collab with sign-in on: rooms follow accounts and project sharing', () => {
  test.skip(process.env.PROMPT_AUTH_ENABLED !== 'true', 'needs sign-in on (PROMPT_AUTH_ENABLED=true)');

  const origin = () => test.info().project.use.baseURL!;

  async function signedInContext(
    browser: Browser,
    username: string,
    password: string
  ): Promise<{ context: BrowserContext; page: Page }> {
    // No service worker: the page's own requests (the heartbeat below) stay visible to the test.
    const context = await browser.newContext({ baseURL: origin(), serviceWorkers: 'block' });
    // The proxy's account list is re-read every few seconds: try until the new account signs in.
    await expect
      .poll(
        async () =>
          (
            await apiPost(context.request, '/api/auth/login', {
              data: { username, password },
              headers: { origin: origin() },
            })
          ).status(),
        { timeout: 30_000 }
      )
      .toBe(200);
    const page = await context.newPage();
    await gotoStable(page, '/compose');
    await dismissBlockingOverlays(page);
    return { context, page };
  }

  test('two browsers of one account sync; another account and a non-member are refused', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await ensureAuthenticated(page);
    const stamp = Date.now().toString(36);
    const password = `collab-e2e-${stamp}-password`;
    const group = await apiPost(page.request, '/api/auth/groups', {
      data: { name: `collab-team-${stamp}` },
    });
    expect(group.ok(), await group.text()).toBe(true);
    const groupId = ((await group.json()) as { group: { id: string } }).group.id;
    const made = { member: '', outsider: '' };
    for (const [role, groupIds] of [
      ['member', [groupId]],
      ['outsider', []],
    ] as const) {
      const created = await apiPost(page.request, '/api/auth/users', {
        data: { username: `collab${role}${stamp}`, password, role: 'user', enabled: true, groupIds },
      });
      expect(created.ok(), await created.text()).toBe(true);
      made[role] = ((await created.json()) as { user: { username: string } }).user.username;
    }
    const projectMade = await apiPost(page.request, '/api/shared-projects', {
      data: { name: `collab-film-${stamp}`, groupIds: [groupId] },
    });
    expect(projectMade.ok(), await projectMade.text()).toBe(true);
    const projectId = ((await projectMade.json()) as { project: { id: string } }).project.id;

    const laptop = await signedInContext(browser, made.member, password);
    const phone = await signedInContext(browser, made.member, password);
    const outsider = await signedInContext(browser, made.outsider, password);
    try {
      // The laptop's heartbeat carries the presence id the server issued it (every 5 s).
      const heartbeat = await laptop.page.waitForRequest(
        request =>
          request.url().endsWith('/api/collab') &&
          request.method() === 'POST' &&
          (request.postData() ?? '').includes('"presence"'),
        { timeout: 30_000 }
      );
      const laptopPeerId = (
        JSON.parse(heartbeat.postData() ?? '{}') as { peer?: { peerId?: string } }
      ).peer?.peerId;
      expect(laptopPeerId).toBeTruthy();

      // Same account, two browsers: the phone sees the laptop, by the account's own name.
      await expect(
        phone.page.getByTestId('collab-peer').filter({ hasText: made.member })
      ).toBeVisible({ timeout: 30_000 });
      await typeInstruction(laptop.page, `member draft ${stamp}`);
      await expectDraftArrives(phone.page, `member draft ${stamp}`);

      // Another account: alone in its own room — no peer, no draft from the member.
      await expect(outsider.page.getByTestId('collab-open')).toBeVisible({ timeout: 15_000 });
      await outsider.page.waitForTimeout(6_000);
      await expect(outsider.page.getByTestId('collab-peer')).toHaveCount(0);
      await expect(outsider.page.getByRole('button', { name: 'Apply draft' })).toHaveCount(0);

      // …it can't write as the member's connection, nor read or write the project's room.
      const spoof = await apiPost(outsider.context.request, '/api/collab', {
        data: { type: 'draft', projectId: 'default', peerId: laptopPeerId, draft: 'spoofed' },
        headers: { origin: origin() },
      });
      expect(spoof.status()).toBe(403);
      const projectRead = await outsider.context.request.get(
        `/api/collab?projectId=${encodeURIComponent(projectId)}`,
        { headers: { origin: origin() } }
      );
      expect(projectRead.status()).toBe(403);
      const projectWrite = await apiPost(outsider.context.request, '/api/collab', {
        data: { type: 'draft', projectId, peerId: laptopPeerId, draft: 'spoofed' },
        headers: { origin: origin() },
      });
      expect(projectWrite.status()).toBe(403);
      await gotoStable(outsider.page, `/compose?project=${encodeURIComponent(projectId)}`);
      await expect(
        outsider.page.getByText('This project’s room isn’t open to your account.')
      ).toBeVisible({ timeout: 15_000 });

      // The member is offered the project's room; the outsider isn't.
      const offered = async (context: BrowserContext) =>
        (
          (await (
            await context.request.get('/api/collab/status', { headers: { origin: origin() } })
          ).json()) as { projects?: Array<{ id: string }> }
        ).projects?.map(project => project.id) ?? [];
      expect(await offered(laptop.context)).toContain(projectId);
      expect(await offered(outsider.context)).not.toContain(projectId);
    } finally {
      await laptop.context.close();
      await phone.context.close();
      await outsider.context.close();
    }
  });
});
