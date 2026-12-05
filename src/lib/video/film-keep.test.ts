import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutRecipeFrom } from './cut-recipe';
import { filmKeptGalleryEntry, normalizeFilmKeepRequest } from './film-keep';
import { parseFilmAssembleRequest } from './assemble-request';

const id = '6b1f2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d';

describe('a film to keep on its Cast, sent with its encode', () => {
  it('reads a whole request', () => {
    const cutRecipe = cutRecipeFrom({ shots: [{ url: '/a.mp4', title: 'A', kind: 'clip' }] });
    assert.deepEqual(
      normalizeFilmKeepRequest({
        entryId: id,
        filename: 'Mara-film.mp4',
        prompt: 'Assembled film · Mara',
        tool: 'cut',
        characterId: 'cast-1',
        userTags: ['film', '  ', 7],
        cutRecipe,
        comfyUrl: 'http://127.0.0.1:8188',
      }),
      {
        entryId: id,
        filename: 'Mara-film.mp4',
        prompt: 'Assembled film · Mara',
        tool: 'cut',
        characterId: 'cast-1',
        comfyUrl: 'http://127.0.0.1:8188',
        userTags: ['film'],
        cutRecipe,
      }
    );
  });

  it('refuses one without a UUID or a file name, and keeps a name a name', () => {
    assert.equal(normalizeFilmKeepRequest(null), null);
    assert.equal(normalizeFilmKeepRequest({ entryId: '../x', filename: 'a.mp4' }), null);
    assert.equal(normalizeFilmKeepRequest({ entryId: id }), null);
    assert.equal(normalizeFilmKeepRequest({ entryId: id, filename: '.hidden' }), null);
    assert.equal(normalizeFilmKeepRequest({ entryId: id, filename: '../../etc/x.mp4' }), null);
    assert.equal(normalizeFilmKeepRequest({ entryId: id, filename: 'a/b\\c.mp4' })?.filename, 'a-b-c.mp4');
  });

  it('drops a recipe that isn’t one, and fills the defaults', () => {
    const keep = normalizeFilmKeepRequest({ entryId: id, filename: 'a.mp4', cutRecipe: { nope: 1 } });
    assert.deepEqual(keep, { entryId: id, filename: 'a.mp4', prompt: 'Assembled film', tool: 'roleplay' });
  });

  it('builds the Gallery entry the page builds', () => {
    const keep = normalizeFilmKeepRequest({ entryId: id, filename: 'a.mp4', characterId: 'cast-1' })!;
    const entry = filmKeptGalleryEntry(keep, {
      originalPath: `gallery-media/_/${id}/original.bin`,
      mimeType: 'video/mp4',
      completedAt: 5,
      userId: 'u1',
    });
    assert.equal(entry.id, id);
    assert.equal(entry.promptId, `film-${id}`);
    assert.equal(entry.derivedKind, 'film');
    assert.equal(entry.characterId, 'cast-1');
    assert.equal(entry.status, 'completed');
    assert.equal(entry.sourceImageUrl, `/api/gallery/media/${id}?variant=original`);
    assert.equal(entry.userId, 'u1');
    assert.deepEqual(entry.images, [{ filename: 'a.mp4', subfolder: '', type: 'output', format: 'video/mp4' }]);
  });

  it('travels in the encode request, and a broken one is dropped', () => {
    const shots = [{ url: '/a.png', title: 'A', kind: 'still' }];
    assert.equal(parseFilmAssembleRequest({ shots, keepAs: { entryId: id, filename: 'a.mp4' } }, {})?.keepAs?.entryId, id);
    assert.equal(parseFilmAssembleRequest({ shots, keepAs: { entryId: 'x' } }, {})?.keepAs, null);
    assert.equal(parseFilmAssembleRequest({ shots }, {})?.keepAs, null);
  });
});
