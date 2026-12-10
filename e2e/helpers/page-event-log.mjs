/**
 * Page events for the e2e connection log (issue #75): when a test's browser context or page
 * closes, when a page's main frame starts and finishes a navigation, and each browser request that fails (e.g.
 * net::ERR_ABORTED). One JSON line each, in the connection log's file, so the browser's resets of
 * its own connections ('peer-reset' in connection-log-report.mjs) can be lined up with them.
 *
 * Loaded by connection-log.mjs in Playwright processes, and active only when E2E_PAGE_LOG=1 as
 * well as E2E_CONNECTION_LOG. It only listens: it adds a listener to Playwright's client
 * instrumentation (the hook @playwright/test uses for tracing) and changes nothing.
 */
import { createRequire } from 'node:module';

/** @param {(record: object) => void} write the connection log's writer */
export function logPageEvents(write) {
  let playwright;
  try {
    playwright = createRequire(import.meta.url)('playwright-core');
  } catch {
    return;
  }
  const instrumentation = playwright && playwright._instrumentation;
  if (!instrumentation || typeof instrumentation.addListener !== 'function') return;

  const pathOf = url => {
    try {
      const parsed = new URL(url);
      return parsed.pathname;
    } catch {
      return String(url).slice(0, 200);
    }
  };
  let nextId = 0;
  const contextIds = new WeakMap();
  const watchPage = (page, contextId) => {
    const pageId = `p${++nextId}`;
    write({ event: 'page-open', contextId, pageId });
    page.on('close', () =>
      write({ event: 'page-close', contextId, pageId, url: pathOf(page.url()) })
    );
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame())
        write({ event: 'page-navigated', contextId, pageId, url: pathOf(frame.url()) });
    });
    // A main-frame navigation starting (the old page's requests are dropped from here on).
    page.on('request', request => {
      try {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame())
          write({ event: 'page-navigating', contextId, pageId, url: pathOf(request.url()) });
      } catch {
        // A service worker's request has no frame.
      }
    });
    page.on('requestfailed', request =>
      write({
        event: 'page-request-failed',
        contextId,
        pageId,
        method: request.method(),
        url: pathOf(request.url()),
        failure: request.failure() ? request.failure().errorText : null,
      })
    );
  };

  instrumentation.addListener({
    runAfterCreateBrowserContext: async context => {
      const contextId = `c${++nextId}`;
      contextIds.set(context, contextId);
      write({ event: 'context-open', contextId });
      for (const page of context.pages()) watchPage(page, contextId);
      context.on('page', page => watchPage(page, contextId));
      context.on('close', () => write({ event: 'context-close', contextId }));
    },
    runBeforeCloseBrowserContext: async context => {
      write({ event: 'context-closing', contextId: contextIds.get(context) || null });
    },
  });
}
