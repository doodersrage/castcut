/** Castcut can't set up a scheduled batch: Settings and its search don't offer one. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SETTINGS_TABS } from './nav';
import { buildSettingsSearchEntries, matchesSettingsQuery } from './search-index';

describe('Automation settings in Castcut', () => {
  it('the settings search finds no scheduled batch, and still finds the rest of the tab', () => {
    const find = (query: string) =>
      buildSettingsSearchEntries()
        .filter(entry => matchesSettingsQuery(entry, query))
        .map(entry => entry.id);
    assert.deepEqual(find('schedule batch'), []);
    assert.ok(find('webhook').includes('webhooks'));
    assert.ok(find('avoided').includes('avoided-tokens'));
  });

  it('the tab does not promise one', () => {
    const tab = SETTINGS_TABS.find(entry => entry.id === 'automation');
    assert.doesNotMatch(tab!.description, /batch/i);
  });
});
