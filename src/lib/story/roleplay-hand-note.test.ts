import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { roleplayHandIds, roleplayHandNote, roleplayHandNoteFor } from './roleplay-hand-note';

const hand = [
  { id: 'a', title: 'Rooftop at dusk', blurb: '' },
  { id: 'b', title: 'Library after hours', blurb: '' },
] as never[];

describe('Story hand note (no silent fallbacks)', () => {
  it('says how many cards are built in, and why', () => {
    assert.deepEqual(roleplayHandNote(hand, { cards: 1, of: 2, reason: 'it wrote fewer than four cards' }), {
      ids: 'a|b',
      text: 'Built-in cards: 1 of 2, not the LLM’s — it wrote fewer than four cards.',
    });
    assert.equal(
      roleplayHandNote(hand, { cards: 2, of: 2, reason: 'the LLM is off' })?.text,
      'Built-in cards: all 2, not the LLM’s — the LLM is off.'
    );
  });

  it('says nothing when every card is the writer’s, or there is no hand', () => {
    assert.equal(roleplayHandNote(hand, undefined), null);
    assert.equal(roleplayHandNote(hand, { cards: 0, of: 2, reason: 'x' }), null);
    assert.equal(roleplayHandNote([], { cards: 2, of: 2, reason: 'x' }), null);
  });

  it('shows the note only with the hand it was dealt with', () => {
    const note = roleplayHandNote(hand, { cards: 1, of: 2, reason: 'r' });
    assert.equal(roleplayHandNoteFor(hand, note), note?.text);
    assert.equal(roleplayHandNoteFor([hand[0]!], note), null);
    assert.equal(roleplayHandNoteFor(hand, null), null);
    assert.equal(roleplayHandIds(hand), 'a|b');
  });

  // 2026-12-10: the hand after a played card and the first hand after the bible were set straight
  // from the reply's cards, so built-in cards there were never said (only a re-roll said them).
  it('every hand dealt from a scenes reply goes with its note', () => {
    const root = process.cwd();
    for (const file of ['src/hooks/useRoleplaySceneFlow.ts', 'src/hooks/useRoleplayBioFlow.ts']) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      assert.doesNotMatch(
        source,
        /setScenes\([^;]*\b(?:data|nextPayload|scenesData)\.scenes/,
        `${file} sets a reply's cards without what they are`
      );
      assert.match(source, /\.fallback\b/, `${file} reads the reply's fallback`);
    }
  });
});
