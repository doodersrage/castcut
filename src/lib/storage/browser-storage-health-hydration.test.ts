import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, it } from 'node:test';
import StorageHealthChip from '@/components/StorageHealthChip';
import { useBrowserStorageHealth } from '@/hooks/useBrowserStorageHealth';
import {
  BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT,
  getBrowserStorageHealth,
  resetBrowserStorageCache,
} from './browser-storage';

function HealthProbe() {
  return createElement('span', null, JSON.stringify(useBrowserStorageHealth()));
}

/**
 * The first render must be the server's, whatever the browser's storage state is by then: a
 * hydration render that differs makes React drop the server HTML and render the tree again,
 * losing a click made on it (#166: Settings Overview's Heal & ready did nothing under load).
 * renderToString runs only a component's first render, as hydration does.
 */
describe('browser storage health: first render', () => {
  it('is the server snapshot even when storage is already ready', () => {
    // No IndexedDB here: a reset storage is ready at once, as a browser's is once hydrated.
    resetBrowserStorageCache();
    assert.equal(getBrowserStorageHealth().ready, true);

    const probe = renderToString(createElement(HealthProbe));
    assert.equal(
      probe,
      `<span>${JSON.stringify(BROWSER_STORAGE_HEALTH_SERVER_SNAPSHOT).replace(/"/g, '&quot;')}</span>`
    );
  });

  it('keeps the chip text the server rendered', () => {
    resetBrowserStorageCache();
    const html = renderToString(createElement(StorageHealthChip));
    assert.match(html, /Loading browser storage…/);
    assert.doesNotMatch(html, /Saved |Saving /);
  });
});
