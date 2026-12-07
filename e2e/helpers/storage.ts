import type { Page } from '@playwright/test';

/**
 * Cut this test off from the server's synced storage (`/api/storage`: PUT pulls, POST pushes).
 * Every test shares one server, and a fresh browser pulls the server's Cast list and settings
 * over what the test seeded — so a spec's result depended on which test ran before it.
 */
export async function isolateServerStorage(page: Page): Promise<void> {
  await page.route(/\/api\/storage(?:\?.*)?$/, route =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { ok: true } })
      : route.fulfill({ json: { data: null } })
  );
  // Ready to cut (the server's marks, film/cut-ready-server.ts): a run another test left done on
  // the shared server must not put its banner over this one's page. A spec that wants one routes
  // its own answer after this.
  await page.route(/\/api\/film\/ready-to-cut(?:\?.*)?$/, route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && !url.searchParams.get('runId')) {
      return route.fulfill({ json: { marks: [] } });
    }
    return route.fallback();
  });
  // Scripts sync one at a time (M6 V6): an empty server that keeps what it is sent — the list it
  // pulls stays empty (as before), but an archived script (Script brief item 7) is listed
  // (?archived=1) and read whole (?id=), as the real server does.
  const sent = new Map<string, Record<string, unknown>>();
  await page.route(/\/api\/scene-scripts(?:\?.*)?$/, route => {
    const method = route.request().method();
    const params = new URL(route.request().url()).searchParams;
    if (method === 'GET' && params.get('archived') === '1') {
      const archived = [...sent.values()]
        .filter(script => typeof script.archivedAt === 'number')
        .map(script => ({
          id: script.id,
          castId: script.castId,
          name: script.name ?? 'Untitled',
          archivedAt: script.archivedAt,
          updatedAt: script.updatedAt,
          scenes: (String(script.source ?? '').match(/^(?:INT|EXT)[. ]/gim) ?? []).length,
          shots: Array.isArray(script.shots) ? script.shots.length : 0,
        }));
      return route.fulfill({ json: { archived } });
    }
    if (method === 'GET' && params.get('id')) {
      const script = sent.get(params.get('id')!);
      return script
        ? route.fulfill({ json: { script } })
        : route.fulfill({ status: 404, json: { error: 'No such script.' } });
    }
    if (method === 'GET') return route.fulfill({ json: { scripts: [], removedAt: {} } });
    if (method === 'DELETE') return route.fulfill({ json: { removed: true } });
    const body = route.request().postDataJSON() as { script?: Record<string, unknown> } | null;
    const script = body?.script;
    if (script && typeof script.id === 'string') {
      const had = sent.get(script.id);
      // The newer copy wins, as on the server.
      if (had && Number(had.updatedAt) > Number(script.updatedAt))
        return route.fulfill({ json: { script: had } });
      sent.set(script.id, script);
    }
    return route.fulfill({ json: { script: script ?? null } });
  });
}
