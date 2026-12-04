import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CharacterRecord } from './os';
import { castDressedThumbUrl } from './plate-thumb';

describe('a Cast card shows her dressed (UI audit 2026-11-12)', () => {
  const oriel = {
    id: 'oriel',
    name: 'Oriel',
    version: 1,
    updatedAt: 1,
    descriptor: 'a woman',
    ipAdapter: { imageFilename: 'oriel-plate.png', imageUrl: '/plate.png' },
  } as unknown as CharacterRecord;
  const entry = (key: string, filename: string, at: number, imageUrl?: string) => ({
    key,
    filename,
    at,
    ...(imageUrl ? { imageUrl } : {}),
  });

  it('the newest dressed plate made from her own plate', () => {
    const entries = [
      entry('dress|oriel-plate.png|kit:wrap|#', 'dress-a.png', 1, '/a.png'),
      entry('dress|oriel-plate.png|kit:sweater|#', 'dress-b.png', 5),
      entry('dress|someone-else.png|kit:wrap|#', 'dress-c.png', 9, '/c.png'),
    ];
    assert.equal(
      castDressedThumbUrl(oriel, entries),
      '/api/comfyui/view?filename=dress-b.png&subfolder=&type=input'
    );
  });

  it('nothing when she has none, or no plate', () => {
    assert.equal(castDressedThumbUrl(oriel, [entry('dress|other.png|kit:x|#', 'x.png', 1)]), '');
    assert.equal(castDressedThumbUrl(null, [entry('dress|oriel-plate.png|kit:x|#', 'x.png', 1)]), '');
  });
});
