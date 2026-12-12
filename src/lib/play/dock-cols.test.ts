import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dockGridColsClass } from './dock-cols';

describe('Film dock columns', () => {
  it('a phone counts its five tabs and More; from sm up the steps alone', () => {
    // Phone: Film, Short, Shot, Cut, Gallery + More. From sm up: Film, Short, Outfit, Story,
    // Script, Shot, Cut (More is in the header there).
    assert.equal(dockGridColsClass(5, 7, true), 'grid-cols-6 sm:grid-cols-7');
    // Before the first film (no Story from sm up; the phone's five do not change).
    assert.equal(dockGridColsClass(5, 6, true), 'grid-cols-6 sm:grid-cols-6');
    // No More (nothing left over): the tabs alone.
    assert.equal(dockGridColsClass(5, 7, false), 'grid-cols-5 sm:grid-cols-7');
  });

  it('a page the session cannot open leaves no empty column', () => {
    // Gallery not allowed: four on the phone + More.
    assert.equal(dockGridColsClass(4, 7, true), 'grid-cols-5 sm:grid-cols-7');
    assert.equal(dockGridColsClass(3, 4, true), 'grid-cols-4 sm:grid-cols-4');
  });

  it('caps at the largest class it ships, so a row never asks for a missing class', () => {
    assert.equal(dockGridColsClass(9, 9, true), 'grid-cols-8 sm:grid-cols-7');
    assert.equal(dockGridColsClass(0, 0, false), 'grid-cols-2 sm:grid-cols-2');
  });
});
