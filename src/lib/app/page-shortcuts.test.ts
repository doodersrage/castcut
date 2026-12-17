import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageShortcuts } from './page-shortcuts';

test('each page with its own keys is found by its path', () => {
  assert.equal(pageShortcuts('/cut')?.page, 'Cut');
  assert.equal(pageShortcuts('/day')?.page, 'Short');
  assert.equal(pageShortcuts('/fitting')?.page, 'Outfit');
  assert.equal(pageShortcuts('/story')?.page, 'Story');
  assert.equal(pageShortcuts('/gallery')?.page, 'Gallery');
  assert.equal(pageShortcuts('/scene')?.page, 'Shot');
});

test('no keys elsewhere, and no prefix false-match', () => {
  assert.equal(pageShortcuts('/play'), null);
  assert.equal(pageShortcuts('/cutter'), null);
  assert.equal(pageShortcuts(null), null);
});

test("Story's keys name its choices scenes (docs/glossary.md; was beats)", () => {
  const does = pageShortcuts('/story')?.keys.map(key => key.does);
  assert.ok(does?.includes('Pick a scene'), JSON.stringify(does));
  assert.ok(does?.includes('Roll new scenes'), JSON.stringify(does));
  assert.ok(!does?.some(text => /\bbeats?\b/i.test(text)), JSON.stringify(does));
});

test("Short's keys name its cards moments (docs/glossary.md; was slots)", () => {
  const does = pageShortcuts('/day')?.keys.map(key => key.does);
  assert.ok(does?.includes('The moment before / after'), JSON.stringify(does));
  assert.ok(does?.includes('Edit the moment'), JSON.stringify(does));
  assert.ok(!does?.some(text => /\bslots?\b/i.test(text)), JSON.stringify(does));
});
