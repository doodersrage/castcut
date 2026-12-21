/**
 * The background picture check waits while a server run renders. The run service tells it how
 * to know (onPictureCheckPassRendering), and Next.js can load the picture check's module more
 * than once (route bundles, instrumentation): every copy must see the one hook.
 */

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

type PassModule = typeof import('./background-picture-check-server');

/** A fresh copy of the module (its own module-level state), as a second bundle would load it. */
const loadCopy = (tag: string): Promise<PassModule> =>
  import(`./background-picture-check-server.ts?copy=${tag}`) as Promise<PassModule>;

describe('the background picture check rendering hook', () => {
  it('a hook set through one module copy is seen by another', async () => {
    const first = await loadCopy('first');
    const second = await loadCopy('second');
    assert.notEqual(first, second, 'two separate module copies');

    let rendering = true;
    first.onPictureCheckPassRendering(() => rendering);

    const deps = await second.serverPictureCheckPassDeps([]);
    assert.equal(deps.isRendering(), true);
    rendering = false;
    assert.equal(deps.isRendering(), false);

    first.onPictureCheckPassRendering(() => false);
  });
});
