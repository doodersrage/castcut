import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createLookId } from '../character/os';
import { packageMediaEntryId } from '../film/cut-package';
import { isOwnFileWithoutRow, plateNameByContent } from './files-without-a-row';
import { castPlateMediaId, sessionPlateMediaId } from './media-client';

const SRC = path.join(import.meta.dirname, '../..');
/** Every file that keeps a picture, a clip or a sound, how often, and how its entry gets a name. */
const SAVES: Record<string, [number, string]> = {
  'app/api/gallery/media/persist/route.ts': [2, 'the entry the page names'],
  'components/mobile/MobileCaptureTool.tsx': [2, 'capture-…'],
  'hooks/day-planner/useDayPlateIsolate.ts': [3, 'session-plate-day'],
  'hooks/fitting-room/useFittingRoomToolOrchestrationCore.ts': [3, 'session-plate-fitting'],
  'hooks/mobile-play/useMobilePlayToolOrchestrationCore.ts': [1, 'session-plate-story'],
  'hooks/useRoleplayReferenceImage.ts': [3, 'session-plate-story'],
  'lib/clip/gallery-keep.ts': [2, 'a take: its row follows'],
  'lib/film/audio-bed.ts': [1, 'no row, a random id: sound, told by its content'],
  'lib/film/cut-package-client.ts': [1, 'pkg-…'],
  'lib/film/poster.ts': [1, 'a take: its row follows'],
  'lib/gallery/local-import.ts': [1, 'a take: its row follows'],
  'lib/gallery/media-client.ts': [3, 'persistOwnedPlateImage, for the plates above'],
  'lib/gallery/media-store.ts': [1, 'where they are written'],
  'lib/look/outfit-plate.ts': [1, 'cast-plate-…'],
  'lib/video/assemble-jobs.ts': [2, 'a take: its row follows'],
  'lib/video/assemble.ts': [1, 'a take: its row follows'],
};

describe('files the app keeps with no Gallery row', () => {
  it('every place that keeps a file is known, and says how its entry gets a name', () => {
    const found: Record<string, number> = {};
    for (const name of fs.readdirSync(SRC, { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$|harness/.test(name)) continue;
      const text = fs.readFileSync(path.join(SRC, name), 'utf8');
      const calls = text.match(/\bpersist(?:GalleryOriginal|GalleryOriginalFile|OwnedPlateImage)\(/g);
      if (calls) found[name.split(path.sep).join('/')] = calls.length;
    }
    const known = Object.fromEntries(Object.entries(SAVES).map(([name, [count]]) => [name, count]));
    assert.deepEqual(
      Object.entries(found).sort(),
      Object.entries(known).sort(),
      'A new save without a Gallery row needs its shape in files-without-a-row.ts'
    );
  });

  const cast = createLookId().replace('look-', 'char-');
  const look = createLookId();
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const names = [
    castPlateMediaId(cast)!,
    castPlateMediaId(cast, look)!,
    castPlateMediaId('char-mc1x2y3z-4k5l6m', 'look-mc1x2y3z-4k5l6m')!,
    castPlateMediaId(`char-rp-roleplay-${id}`, look)!,
    castPlateMediaId(`char-rp-cast-${cast}`)!,
    ...(['fitting', 'day', 'story'] as const).flatMap(slot => [
      sessionPlateMediaId(slot),
      plateNameByContent(sessionPlateMediaId(slot), 'ab'.repeat(32))!,
    ]),
    ...['original', 'isolated'].flatMap(end => [
      `capture-${id}-${end}`,
      `capture-plate-1766600000000-4k5l6m-${end}`,
    ]),
    packageMediaEntryId('AB'.repeat(32)),
  ];
  for (const name of names)
    it(`${name.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '…')}: only that exact name`, () => {
      assert.equal(isOwnFileWithoutRow(name), true);
      for (const other of [`${name}a`, `a${name}`, `${name}-original-x`, `${name}\n`])
        assert.equal(isOwnFileWithoutRow(other), false, JSON.stringify(other));
    });

  it('no other name', () => {
    for (const name of ['', id, 'cast-plate-', 'cast-plate-1', 'session-plate-other', 'session-plate-day-1', 'pkg-1'])
      assert.equal(isOwnFileWithoutRow(name), false, name);
  });
});
