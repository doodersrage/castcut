/**
 * /api/recipes/run refuses plainly until there is a server-side recipe path (issue #134): the
 * recipe steps are browser code and used to fail part-way on the server.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { POST } from './route';

describe('/api/recipes/run', () => {
  it('refuses with a clear message instead of failing at a step', async () => {
    const response = await POST();
    assert.equal(response.status, 501);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? '', /not available on the server yet/);
  });
});
