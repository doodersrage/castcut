import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { episodeCastAbout } from './episode-cast';

describe('a Cast member for the writer', () => {
  it('says how they look, what they are to the lead and what they carry — not their accent', () => {
    const rob = {
      id: 'rob',
      descriptor: 'a White man in his forties,  bald',
      speech: { accent: 'Scottish', catchphrases: ['Aye, right.'] },
      props: [{ id: 'p', name: 'silver lighter', looks: 'scratched' }],
    };
    const lena = { id: 'lena', relationships: [{ castId: 'rob', kind: 'best-friend' as const }] };
    assert.equal(
      episodeCastAbout(rob, lena),
      'a White man in his forties, bald; her best friend; has a silver lighter'
    );
    assert.equal(episodeCastAbout({ id: 'x' }, lena), '');
    assert.equal(episodeCastAbout(null), '');
  });

  it("names the relationship with the lead's own pronoun, not always 'her'", () => {
    const sam = { id: 'sam', descriptor: 'a woman in her thirties' };
    const tag = (lead: Parameters<typeof episodeCastAbout>[1]) => episodeCastAbout(sam, lead);
    const rel = [{ castId: 'sam', kind: 'best-friend' as const }];
    // The Cast's picked sex wins, then the description; with neither, "her" as before (the app's
    // default lead).
    assert.equal(tag({ id: 'ben', relationships: rel, traits: { sex: 'man' } }), 'a woman in her thirties; his best friend');
    assert.equal(tag({ id: 'ben', relationships: rel, descriptor: 'a tall man, forties' }), 'a woman in her thirties; his best friend');
    assert.equal(tag({ id: 'ana', relationships: rel, traits: { sex: 'woman' } }), 'a woman in her thirties; her best friend');
    assert.equal(tag({ id: 'kit', relationships: rel }), 'a woman in her thirties; her best friend');
  });

  it('a picked sex wins over the description, and non-binary is "their" (as agePhrase)', () => {
    const sam = { id: 'sam', descriptor: 'a woman in her thirties' };
    const tag = (lead: Parameters<typeof episodeCastAbout>[1]) => episodeCastAbout(sam, lead);
    const rel = [{ castId: 'sam', kind: 'best-friend' as const }];
    assert.equal(
      tag({ id: 'rae', relationships: rel, traits: { sex: 'nonbinary' }, descriptor: "short hair, his father's coat" }),
      'a woman in her thirties; their best friend'
    );
    assert.equal(
      tag({ id: 'rae', relationships: rel, traits: { sex: 'nonbinary' }, descriptor: "in a man's coat" }),
      'a woman in her thirties; their best friend'
    );
    assert.equal(
      tag({ id: 'ana', relationships: rel, traits: { sex: 'woman' }, descriptor: 'beside a tall man with a beard' }),
      'a woman in her thirties; her best friend'
    );
  });
});
