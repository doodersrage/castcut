/**
 * The Gallery pictures a Cast member holds besides its plates (#697): the mood board, "Picture
 * this bible" and its swap, each look's side / back / expression views and earlier plates, and the
 * film cut on the Cast page. Each is a link to a Gallery entry, not a copy. One list for the
 * clean-ups (gallery/protected-ids.ts) and for "where it's used" (gallery/usage-server.ts). Pure.
 *
 * Plates in use now, kept stills and standing pictures are those files' own.
 */
import type { CharacterLookPlateRecord, CharacterRecord } from './os';
import { looksOf } from './os';

export type CastPictureUse = {
  /** "Wren · mood board" */
  label: string;
  refs: string[];
  /**
   * The film cut: it holds every clip of the Cast unless you leave one out, so at the Gallery's
   * size limit it gives way before new renders do.
   */
  givesWay?: boolean;
};

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const list = <T>(value: readonly T[] | undefined): readonly T[] =>
  Array.isArray(value) ? value.filter(Boolean) : [];

function earlierPlateRefs(plate: CharacterLookPlateRecord): unknown[] {
  return [
    plate.reference?.originalUrl,
    plate.reference?.isolatedUrl,
    plate.reference?.originalFilename,
    plate.reference?.isolatedFilename,
    plate.ipAdapter?.imageUrl,
    plate.ipAdapter?.imageFilename,
    ...list(plate.ipAdapter?.imageFilenames),
  ];
}

export function castPictureUses(character: CharacterRecord): CastPictureUse[] {
  const name = text(character.name) || 'A Cast member';
  const out: CastPictureUse[] = [];
  const add = (label: string, refs: readonly unknown[], givesWay?: boolean) => {
    const named = refs.map(text).filter(Boolean);
    if (named.length)
      out.push({ label: `${name} · ${label}`, refs: named, ...(givesWay ? { givesWay } : {}) });
  };
  add(
    'mood board',
    list(character.moodBoard).map(pin => pin.url)
  );
  const bible = character.biblePicture;
  add('bible picture', [
    bible?.imageUrl,
    bible?.promptId,
    bible?.swapped?.imageUrl,
    bible?.swapped?.promptId,
  ]);
  for (const look of looksOf(character)) {
    const lookName = text(look.name) || 'a look';
    add(
      `${lookName} · side, back and expression views`,
      list(look.referenceSheet).flatMap(view => [view.url, view.promptId])
    );
    add(`${lookName} · earlier plate`, list(look.plateHistory).flatMap(earlierPlateRefs));
  }
  const cut = (character as { filmCut?: { items?: { entryId?: string; included?: boolean }[] } })
    .filmCut;
  add(
    'film cut',
    list(cut?.items).flatMap(item => (item.included === false ? [] : [item.entryId])),
    true
  );
  return out;
}
