/**
 * The words a Cast's traits put into prompts, held word for word: the description every still
 * reads (with and without a picture), its hints and stored traits, the first plate's sentences,
 * the plate edit for a changed trait and the nude-still words. Also the description as the Cast
 * store keeps it, after its own clean-up. Made-up trait sets. A change here
 * changes the pictures of Casts people already have.
 *
 * The sets and their words are in appearance-words-snapshot.json, written from the code before
 * the Appearance form became a sentence. After an intended change: APPEARANCE_WORDS_UPDATE=1 and
 * run this file, then review the diff.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  adultBodyPhrase,
  CHARACTER_TRAIT_KEYS,
  physicalDescriptionFromTraits,
  plateTraitDetails,
  plateTraitEdit,
  sanitizeCharacterAppearanceDescriptor,
  type CharacterTraits,
} from './appearance';

const SNAPSHOT_PATH = fileURLToPath(new URL('./appearance-words-snapshot.json', import.meta.url));
const UPDATE = process.env.APPEARANCE_WORDS_UPDATE === '1';

type Entry = { traits: CharacterTraits; words: Record<string, string> };

/** The same rolls every run: without a picture the unpicked traits are random. */
function withRolls<T>(seed: number, run: () => T): T {
  const original = Math.random;
  let state = seed + 1;
  Math.random = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

type Description = ReturnType<typeof physicalDescriptionFromTraits>;

/** One line each, to keep the file readable: description | hints | stored traits. */
const line = ({ descriptor, hints, traits }: Description): string =>
  [descriptor ?? '', hints ?? '', JSON.stringify(traits ?? null)].join(' | ');

/** What the store's clean-up makes of the description, only where that changes it. */
function stored(key: string, { descriptor = '' }: Description): Record<string, string> {
  const kept = sanitizeCharacterAppearanceDescriptor(descriptor);
  return kept === descriptor ? {} : { [key]: kept };
}

function wordsFor(traits: CharacterTraits, index: number): Record<string, string> {
  // Every trait changed at once, from a Cast with none set.
  const { changes, ...flags } = plateTraitEdit(undefined, traits);
  const picture = physicalDescriptionFromTraits(traits, { hasPicture: true });
  // Rolled for the most part when a single trait is set: the fuller sets cover it.
  const noPicture =
    Object.keys(traits).length > 2
      ? withRolls(index, () => physicalDescriptionFromTraits(traits, { hasPicture: false }))
      : null;
  return {
    picture: line(picture),
    ...stored('pictureStored', picture),
    ...(noPicture ? { noPicture: line(noPicture), ...stored('noPictureStored', noPicture) } : {}),
    plate: plateTraitDetails(traits),
    edit: `${changes.join(' ')} ${JSON.stringify(flags)}`,
    nude: adultBodyPhrase(traits),
  };
}

describe('the words of a set of traits', () => {
  const entries = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as Entry[];

  if (UPDATE) {
    const next = entries.map((entry, index) => ({ ...entry, words: wordsFor(entry.traits, index) }));
    writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(next, null, 2)}\n`);
  }

  it('covers every trait', () => {
    const covered = new Set(entries.flatMap(entry => Object.keys(entry.traits)));
    for (const key of CHARACTER_TRAIT_KEYS) assert.ok(covered.has(key), `${key} is in no set`);
    assert.ok(entries.length > 150);
  });

  it('are what they were', { skip: UPDATE }, () => {
    entries.forEach((entry, index) => {
      assert.deepEqual(
        wordsFor(entry.traits, index),
        entry.words,
        `set ${index}: ${JSON.stringify(entry.traits)}`
      );
    });
  });
});
