/**
 * A cut saved under v4.4.0, in the three shapes a real install showed on upgrading (2026-12-03),
 * anonymised:
 *
 * 1. Two Casts share Cut's settings: the cut was made for Ada's script ("scenesScriptId"), and
 *    Bea's cut, opened under the same settings, played every kept shot of hers.
 * 2. Kept shots whose script was deleted (Bea's "script-gone" is in no store).
 * 3. Kept shots no longer on their script's shot list (Bea's shot "b-old" was rewritten away).
 *
 * Plus pinned shots, a shot left out, a loose shot, a Scene with no kept take and an unmade
 * planned shot (Ada's fourth). `cut-upgrade-v440.json` is what v4.4.0 showed for it.
 */
export const CAST_A = 'upgrade-ada';
export const CAST_B = 'upgrade-bea';

const picture = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

const scene = (
  id: string,
  castId: string,
  createdAt: number,
  extra: Record<string, unknown> = {},
  kept = true
) => ({
  id,
  castId,
  name: id,
  slot: { id: 'morning', label: 'Morning', sceneHints: id },
  takes: [
    { id: `${id}-take`, promptId: `${id}-take`, imageUrl: `${picture}?${id}`, at: createdAt },
  ],
  ...(kept ? { keptTakeId: `${id}-take` } : {}),
  createdAt,
  updatedAt: createdAt,
  ...extra,
});

const planned = (id: string, sceneId: string, madeSceneId?: string) => ({
  id,
  sceneId,
  purpose: 'action',
  framing: 'full',
  who: [],
  seconds: 3,
  ...(madeSceneId ? { madeSceneId } : {}),
});

const scriptA = {
  id: 'script-ada',
  castId: CAST_A,
  name: 'Ada’s short',
  source: 'INT. KITCHEN - DAY\n\nAda pours coffee.\n\nINT. HALL - DAY\n\nAda leaves.\n',
  shots: [
    planned('a~1', 'int-kitchen-day', 'a-1'),
    planned('a~2', 'int-kitchen-day', 'a-2'),
    planned('a~3', 'int-hall-day', 'a-3'),
    // Not made yet: an animatic card (cuts from before leave it out).
    planned('a~4', 'int-hall-day'),
  ],
  createdAt: 10,
  updatedAt: 10,
};

const scriptB = {
  id: 'script-bea',
  castId: CAST_B,
  name: 'Bea’s short',
  source: 'INT. STUDIO - NIGHT\n\nBea paints.\n',
  shots: [planned('b~1', 'int-studio-night', 'b-1'), planned('b~2', 'int-studio-night', 'b-2')],
  createdAt: 20,
  updatedAt: 20,
};

const from = (scriptId: string, sceneId: string, shotId: string) => ({
  fromScript: { scriptId, sceneId, shotId },
});

export const upgradeScenes = [
  scene('a-1', CAST_A, 101, from('script-ada', 'int-kitchen-day', 'a~1')),
  scene('a-2', CAST_A, 102, from('script-ada', 'int-kitchen-day', 'a~2')),
  scene('a-3', CAST_A, 103, from('script-ada', 'int-hall-day', 'a~3')),
  scene('b-1', CAST_B, 201, from('script-bea', 'int-studio-night', 'b~1')),
  scene('b-2', CAST_B, 202, from('script-bea', 'int-studio-night', 'b~2')),
  // Shape 3: on the script once, no longer on its shot list.
  scene('b-old', CAST_B, 203, from('script-bea', 'int-studio-night', 'b~9')),
  // Shape 2: its script was deleted.
  scene('b-gone-1', CAST_B, 204, from('script-gone', 'int-attic-night', 'g~1')),
  scene('b-gone-2', CAST_B, 205, from('script-gone', 'int-attic-night', 'g~2')),
  // Made on Shot, no script.
  scene('b-loose', CAST_B, 206),
  // No kept take: never in a cut.
  scene('b-draft', CAST_B, 207, {}, false),
];

const pin = (key: string, at: number) => ({
  pin: {
    url: `${picture}?${key}`,
    kind: 'still',
    entryId: `${key}-take`,
    title: key,
    at,
  },
});

/** Cut's settings as v4.4.0 kept them: shared by every Cast. */
export const upgradeCut = {
  sources: ['scenes'],
  // Shape 1: the cut was last made for Ada's script.
  scenesScriptId: 'script-ada',
  editedAt: 300,
  options: {
    shotEdits: {
      shots: {
        'scenes:a-1': pin('a-1', 301),
        'scenes:a-2': pin('a-2', 302),
        'scenes:a-3': pin('a-3', 303),
        'scenes:b-1': pin('b-1', 304),
        'scenes:b-gone-1': pin('b-gone-1', 305),
        'scenes:b-gone-2': { include: false },
      },
    },
  },
};

export const upgradeCharacters = {
  version: 1,
  characters: [
    { id: CAST_A, name: 'Ada', version: 1, updatedAt: 1 },
    { id: CAST_B, name: 'Bea', version: 1, updatedAt: 1 },
  ],
  removedIds: [],
};

export const upgradeScripts = [scriptA, scriptB];

/** What a cut shows: each shot (in order) with its pin state, and whether it is in the film. */
export type CutSnapshot = { film: string; shots: string[] };
