import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dockGridColsClass } from './dock-cols';

describe('Film dock columns', () => {
  it('counts More on phones only — it is hidden from sm up', () => {
    // Film, Day, Outfit, Story + More.
    assert.equal(dockGridColsClass(4, true), 'grid-cols-5 sm:grid-cols-4');
    // Before the first film (no Story).
    assert.equal(dockGridColsClass(3, true), 'grid-cols-4 sm:grid-cols-3');
    assert.equal(dockGridColsClass(4, false), 'grid-cols-4 sm:grid-cols-4');
    // Before the first film: Film, Short, Outfit, Script, Shot, Cut + More.
    assert.equal(dockGridColsClass(6, true), 'grid-cols-7 sm:grid-cols-6');
  });

  it('keeps all seven tabs on one row once Story unlocks', () => {
    // Film, Short, Outfit, Story, Script, Shot, Cut + More: eight on a phone, seven from sm up.
    // Capped at 7 and 6 before, so More (phone) and Cut (sm to lg) wrapped onto a second row.
    assert.equal(dockGridColsClass(7, true), 'grid-cols-8 sm:grid-cols-7');
    assert.equal(dockGridColsClass(7, false), 'grid-cols-7 sm:grid-cols-7');
  });
});
