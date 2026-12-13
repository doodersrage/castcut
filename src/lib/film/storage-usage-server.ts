/**
 * Which files each film and each Cast member of one account names, for the Storage page's scan
 * (storage/usage-scan-server.ts). Read only, from the account's own saved rows — its scope's
 * settings (the Scenes and their takes), studio extras (the Cast), scripts and Gallery rows:
 *
 * - a film is a script (a short is a script; Cut's "Scripts and shots"): every take of each Shot
 *   made from it. Shots made on their own are one "Shots with no script" line;
 * - a Cast member: every take of each Shot of theirs, and what their Cast record names (plates,
 *   looks, films kept on the Cast).
 *
 * A take's files: the ComfyUI files and Gallery copies its addresses name, and its Gallery entry
 * (found by its prompt id) — that entry's outputs and its kept copy. What this misses (Story,
 * Day stills, finished films not on the Cast…) is the page's "not yet matched" line, never dropped.
 * The scan counts a named ComfyUI file only when the owner rule would serve it to this account.
 */
import { readKv, kvScopeForUser } from '@/lib/sqlite/kv';
import { readSceneScripts } from '@/lib/sqlite/scene-scripts';
import { getStudioDb, decodeJson } from '@/lib/sqlite/studio-db';
import { storedComfyRefs, type ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import { galleryMediaLinksInText } from '@/lib/gallery/media-cleanup-server';
import type { StorageGroupRefs } from '@/lib/storage/usage-scan-server';

const LOOSE_FILM_ID = 'no-script';

type Refs = { comfy: ComfyFileRef[]; copies: Set<string> };

function refsOf(value: unknown, into: Refs): void {
  const found = storedComfyRefs(value);
  into.comfy.push(...found.files);
  galleryMediaLinksInText(JSON.stringify(value) ?? '', into.copies);
}

type GalleryRow = { id: string; images: ComfyFileRef[] };

/** The account's Gallery rows by entry id and by prompt id. */
function galleryIndex(owner: string): Map<string, GalleryRow> {
  const out = new Map<string, GalleryRow>();
  const rows = getStudioDb()
    .prepare('SELECT id, prompt_id, json FROM gallery_entries WHERE owner = ?')
    .iterate(owner) as Iterable<{ id: string; prompt_id: string | null; json: string }>;
  for (const row of rows) {
    let images: ComfyFileRef[] = [];
    try {
      const entry = decodeJson<{ images?: unknown }>(row.json);
      images = storedComfyRefs(entry?.images ?? []).files;
    } catch {
      // a row that doesn't parse names no files
    }
    const value = { id: row.id, images };
    out.set(row.id, value);
    if (row.prompt_id) out.set(row.prompt_id, value);
  }
  return out;
}

type SceneLike = {
  castId?: unknown;
  fromScript?: { scriptId?: unknown } | null;
  takes?: unknown;
};

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Films and Cast members of one account ('' : sign-in off's local user), with the files each names. */
export function storageGroupsFor(ownerKey: string): {
  films: StorageGroupRefs[];
  casts: StorageGroupRefs[];
} {
  const scope = kvScopeForUser(ownerKey || null);
  const settings = readKv<{ tools?: { scene?: { scenes?: unknown } } }>(scope, 'settings-cache');
  const extras = readKv<{ characters?: unknown }>(scope, 'studio-extras');
  const scenes = Array.isArray(settings?.tools?.scene?.scenes)
    ? (settings!.tools!.scene!.scenes as SceneLike[])
    : [];
  const characters = Array.isArray(extras?.characters)
    ? (extras!.characters as Array<{ id?: unknown; name?: unknown }>)
    : [];
  let scripts: Array<{ id: string; name?: string; castId?: string }> = [];
  try {
    scripts = readSceneScripts(scope).scripts as typeof scripts;
  } catch {
    scripts = [];
  }
  const gallery = galleryIndex(ownerKey);

  const films = new Map<string, { name: string; refs: Refs }>();
  const casts = new Map<string, { name: string; refs: Refs }>();
  const castName = new Map<string, string>();
  for (const character of characters) {
    const id = asText(character?.id);
    if (!id) continue;
    castName.set(id, asText(character.name) || 'Unnamed');
  }
  const groupOf = (map: typeof films, id: string, name: string) => {
    let group = map.get(id);
    if (!group) {
      group = { name, refs: { comfy: [], copies: new Set() } };
      map.set(id, group);
    }
    return group;
  };
  for (const script of scripts) {
    const cast = script.castId ? castName.get(script.castId) : undefined;
    const name = asText(script.name) || 'Untitled script';
    groupOf(films, script.id, cast ? `${name} (${cast})` : name);
  }
  for (const scene of scenes) {
    if (!scene || typeof scene !== 'object') continue;
    const takes = Array.isArray(scene.takes) ? (scene.takes as Array<Record<string, unknown>>) : [];
    const refs: Refs = { comfy: [], copies: new Set() };
    for (const take of takes) {
      if (!take || typeof take !== 'object') continue;
      refsOf(take, refs);
      for (const field of ['promptId', 'id', 'clipPromptId']) {
        const hit = gallery.get(asText(take[field]));
        if (!hit) continue;
        refs.copies.add(hit.id);
        refs.comfy.push(...hit.images);
      }
    }
    const scriptId = asText(scene.fromScript?.scriptId);
    const film = scriptId
      ? groupOf(films, scriptId, 'A deleted script')
      : groupOf(films, LOOSE_FILM_ID, 'Shots with no script');
    film.refs.comfy.push(...refs.comfy);
    for (const id of refs.copies) film.refs.copies.add(id);
    const castId = asText(scene.castId);
    if (castId) {
      const cast = groupOf(casts, castId, castName.get(castId) ?? 'A deleted Cast member');
      cast.refs.comfy.push(...refs.comfy);
      for (const id of refs.copies) cast.refs.copies.add(id);
    }
  }
  for (const character of characters) {
    const id = asText(character?.id);
    if (!id) continue;
    const cast = groupOf(casts, id, castName.get(id) ?? 'Unnamed');
    refsOf(character, cast.refs);
  }
  const list = (map: typeof films): StorageGroupRefs[] =>
    [...map.entries()].map(([id, group]) => ({
      id,
      name: group.name,
      comfy: group.refs.comfy,
      copies: [...group.refs.copies],
    }));
  return { films: list(films), casts: list(casts) };
}
