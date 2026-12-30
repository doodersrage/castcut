/**
 * The film's places a Gallery file can be used in (Gallery brief item 3, 2026-12-10), read from
 * one account's saved data: a Shot's takes, its kept take, a script scene's master, the Cut (its
 * edit now and its saved versions), outfit plates, rooms and every other reference the film
 * holds (Short stills, Story beats, a Shot's other pictures). Registered on the server by
 * gallery-usage-server.ts; the Gallery's lookup (gallery/usage-server.ts) never imports this.
 *
 * Pure. A record's refs are the ids and URLs the place stores; matching them to entries is the
 * Gallery's (gallery/usage.ts).
 *
 * Not traceable yet (the report in PR "Gallery item 3"): a room, a Location's picture and a dressed
 * plate made by a Short or Story job are uploaded to ComfyUI again under a new name, and which
 * Gallery entry they came from is not saved. Their records are listed anyway, by that file
 * name, so a later change that saves the source id needs no change here.
 */
import type { CharacterRecord } from '../character/os';
import type { GalleryUseRecord } from '../gallery/usage';
import { referenceValuesIn } from './gallery-references';
import { sceneMasters } from '../day/scene-master';
import { keptTakeOf, normalizeSavedScenes, type SavedScene, type SceneTake } from '../day/scenes';

type Tools = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function sceneHref(scene: SavedScene): string {
  const cast = scene.castId ? `character=${encodeURIComponent(scene.castId)}&` : '';
  return `/scene?${cast}scene=${encodeURIComponent(scene.id)}`;
}

function shotName(scene: SavedScene): string {
  return `Shot “${text(scene.name) || 'Untitled'}”`;
}

/** The files a take is: its still (as rendered, finished, framed) and its clip. */
function takeRefs(take: SceneTake): string[] {
  // A take's chain and cut point at another take's clip or the master: not this take's files.
  const own: Record<string, unknown> = { ...take };
  delete own.chainFrom;
  delete own.cutFrom;
  delete own.madeFrom;
  return referenceValuesIn(own);
}

/** Shots: each take, the kept take (a master's kept take as the master), and other pictures. */
export function shotUseRecords(scenes: readonly SavedScene[]): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  const masters = new Set([...sceneMasters(scenes).values()].map(scene => scene.id));
  for (const scene of scenes) {
    const href = sceneHref(scene);
    const label = shotName(scene);
    for (const take of scene.takes) {
      const kept = scene.keptTakeId === take.id;
      out.push({
        kind: kept ? (masters.has(scene.id) ? 'master' : 'kept-take') : 'take',
        label,
        href,
        refs: takeRefs(take),
      });
    }
    // Everything else the Shot holds: its outfit's pictures, the clip it continues from, a
    // chained take's clip, takes still at the check.
    const rest: Record<string, unknown> = { ...scene };
    // Its takes are listed above; its kept take's id names that take, not another file.
    delete rest.takes;
    delete rest.keptTakeId;
    const chains = scene.takes.map(take => take.chainFrom).filter(Boolean);
    const refs = [...referenceValuesIn(rest), ...referenceValuesIn(chains)].filter(
      ref => ref !== scene.id && ref !== scene.castId
    );
    if (refs.length) out.push({ kind: 'reference', label, href, refs });
  }
  return out;
}

/**
 * The Cut: its edit now and each saved version — added shots, pinned shots, sound bed, logo, and
 * the kept take of every Shot of the scripts it stores (`scripts`, cut-scripts.ts). An edit that
 * stores no script list (made before 2026-12-03) or its loose shots is worked out per Cast when
 * Cut opens: those shots are listed as their Shot's kept take only.
 */
export function cutUseRecords(
  cut: unknown,
  scenes: readonly SavedScene[] = []
): GalleryUseRecord[] {
  const tool = obj(cut);
  if (!tool) return [];
  const out: GalleryUseRecord[] = [];
  const keptOfScript = (ids: unknown): string[] => {
    if (!Array.isArray(ids)) return [];
    const scripts = new Set(ids.filter((id): id is string => typeof id === 'string'));
    const refs: string[] = [];
    for (const scene of scenes) {
      const script = scene.fromScript?.scriptId;
      if (!script || !scripts.has(script)) continue;
      const kept = keptTakeOf(scene);
      if (kept) refs.push(...takeRefs(kept));
    }
    return refs;
  };
  const refsOf = (version: Record<string, unknown>) => [
    ...referenceValuesIn({ extras: version.extras, options: version.options }),
    ...keptOfScript(version.scripts),
  ];
  const now = refsOf(tool);
  if (now.length) out.push({ kind: 'cut-version', label: 'The edit now', href: '/cut', refs: now });
  for (const raw of Array.isArray(tool.versions) ? tool.versions : []) {
    const version = obj(raw);
    if (!version) continue;
    const refs = refsOf(version);
    if (!refs.length) continue;
    out.push({
      kind: 'cut-version',
      label: `Version “${text(version.name) || 'Untitled'}”`,
      href: '/cut',
      refs,
    });
  }
  return out;
}

/**
 * Outfit plates: the try-on kept on a look (Outfit → Keep: its Gallery entry and the dressed
 * plate made from it), an outfit's own picture, and the dressed plates by file name.
 */
export function outfitUseRecords(
  characters: readonly CharacterRecord[],
  dressPlates: unknown
): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  for (const character of characters) {
    if (!character?.id) continue;
    const name = text(character.name) || 'a Cast member';
    const href = `/fitting?character=${encodeURIComponent(character.id)}`;
    for (const look of Array.isArray(character.looks) ? character.looks : []) {
      const kept = look?.keptOutfit;
      const id = text(kept?.entryId);
      if (id) {
        const lookName = text(look.name);
        out.push({
          kind: 'outfit-plate',
          label: lookName ? `${name} · ${lookName}` : name,
          href,
          refs: [id],
        });
      }
    }
    for (const worn of Array.isArray(character.wardrobe) ? character.wardrobe : []) {
      const refs = [text(worn?.pictureUrl), text(worn?.runwayUrl)].filter(Boolean);
      if (refs.length) {
        out.push({
          kind: 'outfit-plate',
          label: `${name} · ${text(worn.label) || 'outfit'}`,
          href,
          refs,
        });
      }
    }
  }
  for (const raw of Array.isArray(dressPlates) ? dressPlates : []) {
    const plate = obj(raw);
    const refs = [text(plate?.filename), text(plate?.imageUrl)].filter(Boolean);
    if (refs.length)
      out.push({ kind: 'outfit-plate', label: 'A dressed plate', href: '/fitting', refs });
  }
  return out;
}

/** Rooms: a script scene's room and each saved Location's picture (by file name). */
export function roomUseRecords(sceneTool: unknown, locations: unknown): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  const rooms = obj(obj(sceneTool)?.scriptRooms);
  for (const [key, file] of Object.entries(rooms ?? {})) {
    const name = text(file);
    if (!name) continue;
    const scene = key.split('|')[1] ?? key;
    out.push({ kind: 'room', label: `Room of scene “${scene}”`, href: '/script', refs: [name] });
  }
  for (const raw of Array.isArray(locations) ? locations : []) {
    const location = obj(raw);
    const photo = text(location?.photo);
    if (!photo) continue;
    out.push({
      kind: 'room',
      label: `Location “${text(location?.name) || 'Untitled'}”`,
      href: '/script',
      refs: [photo],
    });
  }
  return out;
}

/** Short stills and Story beats: the film's other references. */
export function shortAndStoryUseRecords(tools: Tools, library: unknown): GalleryUseRecord[] {
  const out: GalleryUseRecord[] = [];
  const day = obj(tools.day);
  const short = referenceValuesIn([day?.stills, day?.parkedDays]);
  if (short.length) out.push({ kind: 'reference', label: 'Short', href: '/day', refs: short });
  const aside = obj(day?.setAsideDay);
  const kept = referenceValuesIn(aside);
  if (kept.length) {
    const cast = text(aside?.castId);
    out.push({
      kind: 'reference',
      // Short's own words for it (DaySetAsideBanner), and the page that brings it back.
      label: 'The short kept aside',
      href: cast ? `/day?character=${encodeURIComponent(cast)}` : '/day',
      refs: kept,
    });
  }
  const shotPage = obj(tools.scene);
  const pageStills = referenceValuesIn(shotPage?.stills);
  if (pageStills.length) {
    out.push({ kind: 'reference', label: 'Shot page', href: '/scene', refs: pageStills });
  }
  const story = referenceValuesIn(obj(tools.roleplay)?.story);
  if (story.length)
    out.push({ kind: 'reference', label: 'Story (open)', href: '/story', refs: story });
  for (const raw of Array.isArray(library) ? library : []) {
    const session = obj(raw);
    const snapshot = obj(session?.snapshot);
    const refs = [
      ...referenceValuesIn(snapshot?.story),
      ...(text(session?.coverImageUrl) ? [text(session?.coverImageUrl)] : []),
    ];
    if (refs.length) {
      out.push({
        kind: 'reference',
        label: `Story “${text(session?.title) || 'Untitled'}”`,
        href: '/story',
        refs,
      });
    }
  }
  return out;
}

/** Every film place in one account's saved data. */
export function playGalleryUseRecords(data: {
  settings: { tools?: Tools } | null;
  extras: Record<string, unknown> | null;
}): GalleryUseRecord[] {
  const tools = data.settings?.tools ?? {};
  const extras = data.extras ?? {};
  const scenes = normalizeSavedScenes(obj(tools.scene)?.scenes);
  const characters = Array.isArray(extras.characters)
    ? (extras.characters as CharacterRecord[])
    : [];
  return [
    ...shotUseRecords(scenes),
    ...cutUseRecords(tools.cut, scenes),
    ...outfitUseRecords(characters, extras.dressPlates),
    ...roomUseRecords(tools.scene, extras.locations),
    ...shortAndStoryUseRecords(tools, extras.roleplayLibrary),
  ];
}
