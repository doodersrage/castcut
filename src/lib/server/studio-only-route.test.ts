/** The addresses only Prompt Studio's pages use: off in Castcut, unread; Prompt Studio keeps them. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { STUDIO_ONLY_API_ROUTES } from '../app/profile';
import { buildApiCatalog } from '../api/catalog';

const ROUTES: Record<string, () => Promise<{ POST: (request: Request) => Promise<Response> }>> = {
  '/api/background': () => import('../../app/api/background/route'),
  '/api/controlnet': () => import('../../app/api/controlnet/route'),
  '/api/fantasy': () => import('../../app/api/fantasy/route'),
  '/api/image-prompt': () => import('../../app/api/image-prompt/route'),
  '/api/logo': () => import('../../app/api/logo/route'),
  '/api/pet': () => import('../../app/api/pet/route'),
};

describe('addresses only Prompt Studio uses', () => {
  it('each one is checked here', () => {
    assert.deepEqual(Object.keys(ROUTES), [...STUDIO_ONLY_API_ROUTES]);
  });

  for (const [path, load] of Object.entries(ROUTES)) {
    it(`${path} answers 404 in Castcut, without reading the request`, async () => {
      const { POST } = await load();
      const request = new Request(`http://castcut.test${path}`, { method: 'POST', body: '{}' });
      const response = await POST(request);
      assert.equal(response.status, 404);
      assert.match((await response.json()).error, /not in Castcut/);
      assert.equal(request.bodyUsed, false);
    });
  }

  it("Castcut's API list leaves them out", () => {
    const paths = buildApiCatalog('http://castcut.test').tools.map(tool => tool.path);
    assert.deepEqual(
      paths.filter(path => STUDIO_ONLY_API_ROUTES.includes(path)),
      []
    );
    assert.ok(paths.includes('/api/character'));
  });

  it('built as Prompt Studio, the handler is untouched', () => {
    const code = `import('./src/lib/server/studio-only-route.ts').then(m => {
      const { studioOnlyRoute } = m.default ?? m;
      const handler = async () => new Response('ok');
      process.stdout.write(String(studioOnlyRoute(handler) === handler));
    });`;
    const env = { ...process.env, NEXT_PUBLIC_APP_PROFILE: 'classic', NODE_OPTIONS: '' };
    delete (env as Record<string, string | undefined>).NODE_TEST_CONTEXT;
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { env });
    assert.equal(out.toString(), 'true');
  });
});
