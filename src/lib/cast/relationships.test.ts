import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAST_RELATION_NOTE_MAX,
  castRelationNoteOf,
  castRelationOf,
  castRelationSentence,
  inverseRelation,
  normalizeCastRelationNote,
  normalizeCastRelationships,
  relationAllowsRomance,
  saveCastRelationship,
} from './relationships';
import {
  castRelationshipCount,
  castRelationshipRemovalNotice,
  castRemovalConfirmBody,
  createBlankCharacter,
  getCharacter,
  loadCharacters,
  removeCharacter,
  upsertCharacter,
  type CharacterRecord,
} from '../character/os';
import {
  castRemoveQuestionFor,
  forgetCastWithStorySession,
  restoreCastWithStorySession,
} from '../character/cast-remove';
import { lossQuestion } from '../app/loss-question';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { dayPartnerApplies, type DayPartner } from '../day/partner';

const sister: DayPartner = { name: 'Maya', noun: 'woman', relation: 'sibling' };
const boyfriend: DayPartner = { name: 'Mateo', noun: 'man', relation: 'partner' };

describe('cast relationships', () => {
  it('keeps one known relation per other Cast', () => {
    assert.deepEqual(
      normalizeCastRelationships([
        { castId: 'a', kind: 'sibling' },
        { castId: 'a', kind: 'friend' },
        { castId: 'b', kind: 'boss' },
      ]),
      [{ castId: 'a', kind: 'sibling' }]
    );
    assert.equal(castRelationOf({ relationships: [{ castId: 'a', kind: 'rival' }] }, 'a'), 'rival');
    assert.equal(castRelationOf({}, 'a'), null);
  });

  it('mirrors parent and child, the rest as they are', () => {
    assert.equal(inverseRelation('parent'), 'child');
    assert.equal(inverseRelation('child'), 'parent');
    assert.equal(inverseRelation('best-friend'), 'best-friend');
  });

  it('says how the pair relate without gendered words', () => {
    assert.equal(castRelationSentence('sibling'), 'They are siblings — warm and familiar, not romantic.');
    assert.equal(castRelationSentence('best-friend'), 'They are best friends — easy and friendly, not romantic.');
    assert.equal(castRelationSentence('spouse'), 'They are a married couple.');
    assert.equal(castRelationSentence(null), '');
  });

  it('never lets family play the partner in a romantic or adult mood', () => {
    assert.equal(relationAllowsRomance('cousin'), false);
    assert.equal(relationAllowsRomance('ex'), true);
    assert.equal(dayPartnerApplies({ partner: sister, headcount: 2, adultMood: false }), true);
    assert.equal(dayPartnerApplies({ partner: sister, headcount: 2, adultMood: false, romanticMood: true }), false);
    assert.equal(dayPartnerApplies({ partner: sister, headcount: 2, adultMood: true, sameSexLayouts: true }), false);
    assert.equal(dayPartnerApplies({ partner: boyfriend, headcount: 2, adultMood: true }), true);
    assert.equal(dayPartnerApplies({ partner: boyfriend, headcount: 2, adultMood: false, romanticMood: true }), true);
  });
});

function withMockLocalStorage(run: () => void): void {
  const storage = new Map<string, string>();
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      dispatchEvent: () => true,
    },
  });
  resetBrowserStorageCache();
  try {
    run();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    resetBrowserStorageCache();
  }
}

const traits = {
  sex: 'woman',
  ethnicity: 'mediterranean',
  ageBand: 'late-20s',
  height: 'average',
  bodyBuild: 'average',
} as const;

function threeCast(): [CharacterRecord, CharacterRecord, CharacterRecord] {
  const ana = createBlankCharacter('Ana', traits);
  const bea = createBlankCharacter('Bea', traits);
  const cleo = createBlankCharacter('Cleo', traits);
  upsertCharacter(ana);
  upsertCharacter(bea);
  upsertCharacter(cleo);
  return [ana, bea, cleo];
}

describe('cast relationship notes', () => {
  it('reads records saved before the note exactly as they were', () => {
    const old = [
      { castId: 'a', kind: 'sibling' },
      { castId: 'b', kind: 'parent' },
    ];
    assert.deepEqual(normalizeCastRelationships(old), old);
    assert.equal(castRelationNoteOf({ relationships: old as never }, 'a'), undefined);
  });

  it('keeps a note as one trimmed, capped line and drops what is not text', () => {
    const long = 'x'.repeat(CAST_RELATION_NOTE_MAX + 40);
    assert.deepEqual(
      normalizeCastRelationships([
        { castId: 'a', kind: 'sibling', note: '  grew up\nnext door \t ' },
        { castId: 'b', kind: 'friend', note: 42 },
        { castId: 'c', kind: 'rival', note: '   ' },
        { castId: 'd', kind: 'ex', note: long },
        { castId: 'e', kind: 'cousin', note: { text: 'hi' } },
        { castId: 'f', kind: 'boss', note: 'not a kind' },
      ]),
      [
        { castId: 'a', kind: 'sibling', note: 'grew up next door' },
        { castId: 'b', kind: 'friend' },
        { castId: 'c', kind: 'rival' },
        { castId: 'd', kind: 'ex', note: 'x'.repeat(CAST_RELATION_NOTE_MAX) },
        { castId: 'e', kind: 'cousin' },
      ]
    );
    assert.equal(normalizeCastRelationNote(null), undefined);
    assert.equal(normalizeCastRelationNote(['a']), undefined);
  });

  it('saves the note on both Casts, keeps it on a kind change, clears it with the kind', () => {
    withMockLocalStorage(() => {
      const [ana, bea] = threeCast();
      saveCastRelationship(ana.id, bea.id, 'parent', ' raised her alone ');
      assert.deepEqual(getCharacter(ana.id)?.relationships, [
        { castId: bea.id, kind: 'parent', note: 'raised her alone' },
      ]);
      assert.deepEqual(getCharacter(bea.id)?.relationships, [
        { castId: ana.id, kind: 'child', note: 'raised her alone' },
      ]);

      // Edited from the other page: both sides follow.
      saveCastRelationship(bea.id, ana.id, 'child', 'not speaking since the wedding');
      assert.equal(castRelationNoteOf(getCharacter(ana.id), bea.id), 'not speaking since the wedding');

      // A kind change without a note keeps it.
      saveCastRelationship(ana.id, bea.id, 'friend');
      assert.deepEqual(getCharacter(bea.id)?.relationships, [
        { castId: ana.id, kind: 'friend', note: 'not speaking since the wedding' },
      ]);

      // '' clears the note only.
      saveCastRelationship(ana.id, bea.id, 'friend', '');
      assert.deepEqual(getCharacter(ana.id)?.relationships, [{ castId: bea.id, kind: 'friend' }]);
      assert.deepEqual(getCharacter(bea.id)?.relationships, [{ castId: ana.id, kind: 'friend' }]);

      saveCastRelationship(ana.id, bea.id, 'friend', 'old flatmates');
      saveCastRelationship(ana.id, bea.id, null);
      assert.equal(getCharacter(ana.id)?.relationships, undefined);
      assert.equal(getCharacter(bea.id)?.relationships, undefined);
    });
  });
});

describe('removing a Cast member removes their relationships', () => {
  it('counts the links and says so before the delete', () => {
    withMockLocalStorage(() => {
      const [ana, bea, cleo] = threeCast();
      assert.equal(castRelationshipCount(ana.id, loadCharacters()), 0);
      assert.equal(castRemovalConfirmBody('Their looks go.', ana.id), 'Their looks go.');
      saveCastRelationship(ana.id, bea.id, 'sibling', 'twins');
      saveCastRelationship(ana.id, cleo.id, 'rival');
      assert.equal(castRelationshipCount(ana.id, loadCharacters()), 2);
      assert.equal(castRelationshipCount(bea.id, loadCharacters()), 1);
      assert.equal(
        castRemovalConfirmBody('Their looks go.', ana.id),
        'Their looks go. Also removes 2 relationships from the rest of the Cast.'
      );
      assert.equal(castRelationshipRemovalNotice(1), 'Also removes 1 relationship from the rest of the Cast.');
      assert.equal(castRelationshipRemovalNotice(0), '');
    });
  });

  it('takes their links off the rest of the Cast and leaves the others', () => {
    withMockLocalStorage(() => {
      const [ana, bea, cleo] = threeCast();
      saveCastRelationship(ana.id, bea.id, 'sibling', 'twins');
      saveCastRelationship(ana.id, cleo.id, 'rival');
      saveCastRelationship(bea.id, cleo.id, 'coworker');
      const before = getCharacter(bea.id)!.updatedAt;
      removeCharacter(ana.id);
      assert.equal(getCharacter(ana.id), undefined);
      assert.deepEqual(getCharacter(bea.id)?.relationships, [{ castId: cleo.id, kind: 'coworker' }]);
      assert.deepEqual(getCharacter(cleo.id)?.relationships, [{ castId: bea.id, kind: 'coworker' }]);
      // A fresh time, so the change wins a sync over the old record.
      assert.ok(getCharacter(bea.id)!.updatedAt >= before);

      removeCharacter(bea.id);
      assert.equal(getCharacter(cleo.id)?.relationships, undefined);
    });
  });

  it('the remove question counts them, and Undo puts every link back, notes and all', () => {
    withMockLocalStorage(() => {
      const [ana, bea, cleo] = threeCast();
      saveCastRelationship(ana.id, bea.id, 'sibling', 'twins');
      saveCastRelationship(ana.id, cleo.id, 'rival');
      saveCastRelationship(bea.id, cleo.id, 'coworker');
      const question = lossQuestion(castRemoveQuestionFor(getCharacter(ana.id)!));
      assert.match(question.title, /2 relationships with the rest of the Cast\?$/);
      assert.doesNotMatch(
        lossQuestion(castRemoveQuestionFor({ ...getCharacter(ana.id)!, id: 'nobody' })).title,
        /relationship/
      );

      const snapshot = forgetCastWithStorySession(ana.id)!;
      assert.deepEqual(getCharacter(bea.id)?.relationships, [{ castId: cleo.id, kind: 'coworker' }]);
      restoreCastWithStorySession(snapshot, Date.now() + 1000);
      assert.deepEqual(getCharacter(ana.id)?.relationships, [
        { castId: bea.id, kind: 'sibling', note: 'twins' },
        { castId: cleo.id, kind: 'rival' },
      ]);
      assert.deepEqual(getCharacter(bea.id)?.relationships, [
        { castId: cleo.id, kind: 'coworker' },
        { castId: ana.id, kind: 'sibling', note: 'twins' },
      ]);
      assert.deepEqual(getCharacter(cleo.id)?.relationships, [
        { castId: bea.id, kind: 'coworker' },
        { castId: ana.id, kind: 'rival' },
      ]);
    });
  });

  it('Undo leaves a link made again since as it is', () => {
    withMockLocalStorage(() => {
      const [ana, bea] = threeCast();
      saveCastRelationship(ana.id, bea.id, 'sibling', 'twins');
      const snapshot = forgetCastWithStorySession(ana.id)!;
      upsertCharacter({ ...getCharacter(bea.id)!, relationships: [{ castId: ana.id, kind: 'friend' }] });
      restoreCastWithStorySession(snapshot, Date.now() + 1000);
      assert.deepEqual(getCharacter(bea.id)?.relationships, [{ castId: ana.id, kind: 'friend' }]);
    });
  });
});
