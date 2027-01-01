/**
 * Part of #849: when a new still clears a moment's line (clearDaySlotLine), its kept original
 * lines and dub language are cleared too, so a new line typed afterwards isn't treated as dubbed
 * and replaced by a translation of the old one.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearDaySlotLine, type DaySlot } from './planner';

describe('clearDaySlotLine clears dub metadata (Part of #849)', () => {
  it('clears lineOriginal, replyOriginal, and lineLanguage alongside the line', () => {
    const slot: DaySlot = {
      id: 'morning',
      label: 'Morning',
      location: 'kitchen',
      sceneHints: 'Tea.',
      line: 'Bonjour.',
      lineTone: 'tender',
      replyLine: 'Salut.',
      lineOriginal: 'Hello.',
      replyOriginal: 'Hi.',
      lineLanguage: 'French',
    };
    const cleared = clearDaySlotLine(slot);
    assert.equal(cleared.line, undefined);
    assert.equal(cleared.lineTone, undefined);
    assert.equal(cleared.replyLine, undefined);
    assert.equal(cleared.lineOriginal, undefined);
    assert.equal(cleared.replyOriginal, undefined);
    assert.equal(cleared.lineLanguage, undefined);
  });

  it('returns the same object when there is no line or dub metadata to clear', () => {
    const slot: DaySlot = {
      id: 'morning',
      label: 'Morning',
      location: 'kitchen',
      sceneHints: 'Tea.',
    };
    assert.equal(clearDaySlotLine(slot), slot);
  });
});
