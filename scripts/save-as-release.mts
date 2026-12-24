/**
 * Saves made-up lists with one release's own code and prints what it stored (#736). Run in that
 * release's source tree by scripts/saved-by-older-releases.mjs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const tree = process.argv[2];
const START = Date.UTC(2026, 0, 5, 12);
let now = START;
Date.now = () => (now += 1000);
let seed = 7;
Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
let uuid = 0;
globalThis.crypto.randomUUID = () =>
  `00000000-0000-4000-8000-${String((uuid += 1)).padStart(12, '0')}` as never;
globalThis.fetch = async () => {
  throw new Error('offline');
};
console.log = console.warn = console.error = console.info = () => {};

type Mod = Record<string, (...args: unknown[]) => Entry>;
type Entry = Record<string, unknown>;
const files = (readdirSync(join(tree, 'src/lib'), { recursive: true }) as string[]).filter(
  file => /\.tsx?$/.test(file) && !/\.test\./.test(file)
);
const sources = new Map<string, string>();
const sourceOf = (file: string) => {
  if (!sources.has(file)) sources.set(file, readFileSync(join(tree, 'src/lib', file), 'utf8'));
  return sources.get(file)!;
};
/** The module that defines these functions. */
const find = (...names: string[]) =>
  files.find(file =>
    names.every(name => new RegExp(`export (async )?function ${name}\\b`).test(sourceOf(file)))
  );
const load = async (file: string) =>
  (await import(pathToFileURL(join(tree, 'src/lib', file)).href)) as Mod;

/** Only the fields this release's file names: a field it never had isn't one it saved. */
const known = (file: string, value: Entry, always: string[]) =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([field]) => always.includes(field) || new RegExp(`\\b${field}\\b`).test(sourceOf(file))
    )
  );
const each = (save: string, entries: Entry[], always: string[]) => (mod: Mod, file: string) => {
  for (const entry of [...entries].reverse()) mod[save](known(file, entry, always));
};
const list = (save: string, entries: Entry[], always: string[]) => (mod: Mod, file: string) =>
  mod[save](entries.map(entry => known(file, entry, always)));

const body = (x: number) =>
  Array.from({ length: 18 }, (_, i) => ({ x: x + (i % 3) / 20, y: (i + 2) / 25 }));
const photo = (people: number) => ({
  aspect: 0.75,
  people: Array.from({ length: people }, (_, i) => body(0.2 + i / 4)),
  source: 'photo',
  words: 'standing with one arm raised',
});
const bio = {
  name: 'Robin Vale',
  look: 'a grey coat',
  personality: 'Dry and kind.',
  catchphrase: 'Notes first.',
};
const at = START - 86_400_000;
const base = ['id', 'name', 'label', 'createdAt'];
const picture = (name: string) => `/view?filename=${name}`;

const saveDirections = async (mod: Mod) => {
  const figure = (await load(find('standingFigure')!)).standingFigure('female');
  const beat = (id: string, seconds: number) => ({
    id,
    kind: 'pose',
    name: 'Stand',
    figure,
    seconds,
    hold: 1,
  });
  for (const name of ['Turn', 'Turn and wave']) {
    mod.saveDirection('cast-a', name, {
      version: 1,
      body: 'female',
      beats: [beat('b1', 0), beat('b2', 2)],
      camera: { shot: 'full', direction: 'front', height: 'eye', lens: 'normal' },
      place: 'a stool',
    });
  }
};

/** One kind: its key, the functions that find its module, and made-up things to save. */
type Kind = {
  key: string;
  by: string[];
  save: (mod: Mod, file: string) => unknown;
  /** A key only older releases wrote: later ones still name it, to read it. */
  retired?: true;
};
const kinds: Kind[] = [
  {
    key: 'comfy-prompt-tool-history-v1',
    by: ['savePromptHistoryStore'],
    save: list(
      'savePromptHistoryStore',
      [
        {
          id: 'h1',
          tool: 'generate',
          prompt: 'a harbour at dawn',
          hints: 'fog',
          model: 'flux',
          timestamp: at,
          favorite: true,
          rating: 4,
          tags: ['sea'],
        },
        { id: 'h2', tool: 'generate', prompt: 'a red door', model: 'qwen', timestamp: at },
      ],
      ['id', 'tool', 'prompt', 'model', 'timestamp']
    ),
  },
  {
    key: 'comfy-prompt-characters-v1',
    by: ['upsertCharacter'],
    save: each(
      'upsertCharacter',
      [
        {
          id: 'cast-a',
          name: 'Robin Vale',
          version: 1,
          updatedAt: at,
          descriptor: 'a tall woman with grey hair',
          hints: 'scarf',
          notes: 'late',
          bio,
          characterName: 'Robin',
          setting: 'an archive',
          reference: { originalFilename: 'robin.png', originalUrl: picture('robin.png') },
          ipAdapter: { imageFilename: 'robin-face.png', strength: 0.8 },
          marks: [{ id: 'm1', what: 'thin scar', where: 'hand' }],
        },
        { id: 'cast-b', name: 'Noor', version: 1, updatedAt: at },
      ],
      ['id', 'name', 'version', 'updatedAt']
    ),
  },
  {
    key: 'comfy-prompt-roleplay-library-v1',
    by: ['upsertRoleplayLibrarySession'],
    save: each(
      'upsertRoleplayLibrarySession',
      [
        {
          id: 'roleplay-a',
          createdAt: at,
          updatedAt: at,
          title: 'Robin Vale',
          beatCount: 1,
          snapshot: {
            personaId: 'custom',
            customPersona: 'an archivist',
            characterName: 'Robin Vale',
            tone: 'playful',
            content: 'pg13',
            playAs: 'observer',
            bio,
            autoQueue: false,
            isolateSubject: true,
            story: [
              {
                id: 'beat-1',
                title: 'The archive',
                blurb: 'Robin finds a letter.',
                scene: 'Robin finds a letter.',
                prompt: 'a reading room',
                imageUrl: picture('one.png'),
                at,
              },
            ],
          },
        },
        {
          id: 'roleplay-b',
          createdAt: at,
          updatedAt: at,
          title: 'Noor',
          beatCount: 0,
          snapshot: {
            personaId: 'custom',
            characterName: 'Noor',
            bio: { ...bio, name: 'Noor' },
            story: [],
          },
        },
      ],
      ['id', 'createdAt', 'updatedAt', 'title', 'beatCount', 'snapshot']
    ),
  },
  {
    key: 'castcut-locations-v1',
    by: ['saveLocation', 'loadLocations'],
    save: each(
      'saveLocation',
      [
        {
          id: 'loc-a',
          name: 'The archive',
          setting: 'INT',
          look: 'tall shelves',
          aliases: ['reading room'],
        },
        { id: 'loc-b', name: 'Harbour' },
      ],
      ['id', 'name']
    ),
  },
  {
    key: 'castcut-trash-v1',
    by: ['addToTrash'],
    save: mod =>
      mod.addToTrash([
        {
          id: 'trash-a',
          kind: 'gallery-entry',
          at: START,
          label: 'A harbour',
          thumbUrl: picture('h.png'),
          entry: { id: 'g1', prompt: 'a harbour', queuedAt: at, status: 'done', tool: 'generate' },
          links: ['/api/media/h.png'],
        },
        {
          id: 'trash-b',
          kind: 'scene-take',
          at: START,
          label: 'Shot 1',
          take: { id: 't1', imageUrl: picture('t.png') },
          sceneId: 'scene-1',
          index: 0,
          wasKept: true,
          castId: 'cast-a',
          links: [],
        },
      ]),
  },
  {
    key: 'comfy-continuity-decisions-v1',
    by: ['decideFinding'],
    save: mod => {
      mod.decideFinding('finding-a', 'dismissed', 'meant to be');
      mod.decideFinding('finding-b', 'accepted');
    },
  },
  {
    key: 'comfy-my-poses-v1',
    by: ['saveMyPose'],
    save: mod => {
      mod.saveMyPose(photo(1), 'Arm raised');
      mod.saveMyPose(photo(2), 'Two people');
    },
  },
  {
    key: 'comfy-my-pose-packs-v1',
    by: ['saveMyPosePack'],
    save: mod => {
      mod.saveMyPosePack([{ id: 'morning', label: 'Morning', posePhoto: photo(1) }], 'Gym day');
      mod.saveMyPosePack([{ id: 'noon', label: 'Noon', poseLayout: 'standing' }], 'Office');
    },
  },
  {
    key: 'footwear-saved',
    by: ['saveFootwear'],
    save: mod => {
      mod.saveFootwear({ imageFilename: 'plain.png' });
      mod.saveFootwear({
        imageFilename: 'boots.png',
        imageUrl: picture('boots.png'),
        words: 'black ankle boots',
      });
    },
  },
  {
    key: 'fitting-saved-garments',
    by: ['saveFittingGarment'],
    save: mod => {
      mod.saveFittingGarment({ imageFilename: 'plain.png' });
      mod.saveFittingGarment({
        imageFilename: 'coat.png',
        imageUrl: picture('coat.png'),
        description: 'a long grey coat',
        label: 'Coat',
      });
    },
  },
  {
    key: 'dress-plates',
    by: ['saveDressPlate'],
    save: mod => {
      mod.saveDressPlate({ key: 'cast-b|plain.png', filename: 'dressed-b.png', at });
      mod.saveDressPlate({
        key: 'cast-a|coat.png',
        filename: 'dressed-a.png',
        imageUrl: picture('dressed-a.png'),
        at,
        engine: 'qwen',
        shoesChecked: 1,
      });
    },
  },
  { key: 'castcut-directions-v1', by: ['saveDirection'], save: saveDirections, retired: true },
  { key: 'castcut-directions-v2', by: ['saveDirection'], save: saveDirections },
  {
    key: 'day-templates',
    by: ['saveDayTemplate', 'templateFromDay'],
    save: mod => {
      const morning = { id: 'morning', label: 'Morning' };
      const plans: [string, string, Entry[]][] = [
        ['tpl-b', 'Rainy day', [morning]],
        [
          'tpl-a',
          'A day out',
          [
            {
              ...morning,
              location: 'Harbour',
              sceneHints: 'fog',
              line: 'You came.',
              replyLine: 'Of course.',
            },
            { id: 'evening', label: 'Evening' },
          ],
        ],
      ];
      for (const [id, name, slots] of plans) {
        mod.saveDayTemplate(mod.templateFromDay({ id, name, slots, dayMood: 'calm', now: at }));
      }
    },
  },
  {
    key: 'castcut-scene-scripts-v1',
    by: ['applySceneScriptsPatch'],
    save: async mod => {
      const { createScript } = await load(find('createScript', 'normalizeSavedScript')!);
      const source =
        'INT. ARCHIVE - DAY\n\nRobin opens a drawer.\n\nROBIN\nIt was here all along.\n';
      const full = createScript({
        id: 'script-a',
        castId: 'cast-a',
        name: 'The letter',
        source,
        now: at,
        mood: 'calm',
        summary: 'Robin finds it.',
      });
      mod.applySceneScriptsPatch({
        scripts: [
          { ...full, castMap: { ROBIN: 'cast-a' }, placeMap: { ARCHIVE: 'work' } },
          createScript({ id: 'script-b', castId: 'cast-b', source, now: at }),
        ],
        removedScriptAt: { 'script-old': at },
      });
    },
  },
  {
    key: 'play-series-v1',
    by: ['recordDayFilmEpisode'],
    save: mod => {
      mod.recordDayFilmEpisode({
        characterId: 'cast-a',
        characterName: 'Robin',
        filename: 'day-1.mp4',
        galleryEntryId: 'g1',
        theme: 'Sport',
        places: ['Harbour'],
        beats: ['She arrives'],
        posterUrl: picture('p.png'),
      });
      mod.recordDayFilmEpisode({
        characterId: 'cast-a',
        characterName: 'Robin',
        filename: 'day-2.mp4',
      });
      mod.recordDayFilmEpisode({
        characterId: 'cast-b',
        characterName: 'Noor',
        filename: 'day-3.mp4',
      });
    },
  },
  {
    key: 'comfyui-workflow-files-v1',
    by: ['upsertComfyWorkflowFile'],
    save: each(
      'upsertComfyWorkflowFile',
      [
        {
          id: 'wf-a',
          name: 'Portrait',
          filename: 'portrait.json',
          workflowJson: '{"1":{"class_type":"KSampler","inputs":{}}}',
          customTokens: [{ token: '%steps%', value: '8' }],
        },
        { id: 'wf-b', name: 'Plain', workflowJson: '{}' },
      ],
      [...base, 'filename', 'workflowJson', 'customTokens']
    ),
  },
  {
    key: 'comfyui-workflow-presets-v1',
    by: ['upsertComfyWorkflowPreset'],
    save: each(
      'upsertComfyWorkflowPreset',
      [
        {
          id: 'wp-a',
          name: 'Portrait',
          workflowJson: '{}',
          apiUrl: 'http://127.0.0.1:8188',
          customTokens: [{ token: '%steps%', value: '8' }],
        },
        { id: 'wp-b', name: 'Plain', workflowJson: '{}' },
      ],
      [...base, 'workflowJson', 'customTokens']
    ),
  },
  {
    key: 'comfyui-workflow-preset-packs-v1',
    by: ['upsertWorkflowPresetPack'],
    save: each(
      'upsertWorkflowPresetPack',
      [
        {
          id: 'pack-a',
          name: 'Portraits',
          description: 'mine',
          tags: ['face'],
          createdAt: at,
          presets: [{ id: 'wp-a', name: 'Portrait', createdAt: at, workflowJson: '{}' }],
        },
        { id: 'pack-b', name: 'Empty', tags: [], createdAt: at, presets: [] },
      ],
      [...base, 'tags', 'presets', 'description']
    ),
  },
  {
    key: 'comfy-prompt-scene-presets-v1',
    by: ['upsertScenePreset'],
    save: each(
      'upsertScenePreset',
      [
        {
          id: 'sp-a',
          name: 'Harbour',
          createdAt: at,
          hints: 'fog',
          tool: 'generate',
          sharedLocks: { lockedLocation: 'Harbour' },
        },
        { id: 'sp-b', name: 'Plain', createdAt: at },
      ],
      base
    ),
  },
  {
    key: 'comfy-prompt-user-templates-v1',
    by: ['upsertUserTemplate'],
    save: each(
      'upsertUserTemplate',
      [
        {
          id: 'user-a',
          label: 'Harbour',
          template: '{subject} at the harbour',
          createdAt: at,
          defaultPortraitStyle: 'natural',
        },
        { id: 'user-b', label: 'Plain', template: '{subject}', createdAt: at },
      ],
      [...base, 'template']
    ),
  },
  {
    key: 'comfy-prompt-projects-v1',
    by: ['upsertPromptProject'],
    save: each(
      'upsertPromptProject',
      [
        { id: 'proj-a', name: 'The letter', notes: 'winter' },
        { id: 'proj-b', name: 'Plain' },
      ],
      base
    ),
  },
  {
    key: 'comfy-prompt-session-recipes-v1',
    by: ['saveSessionRecipes'],
    save: list(
      'saveSessionRecipes',
      [
        {
          id: 'rec-a',
          label: 'Portrait',
          savedAt: at,
          toolId: 'generate',
          shared: {
            model: 'qwen-image-2512',
            sessionQueueMode: 'keeper',
            sessionActiveLoraIds: ['lora-1'],
          },
        },
        { id: 'rec-b', label: 'Plain', savedAt: at - 1, shared: { model: 'qwen-image-2512' } },
      ],
      [...base, 'savedAt', 'shared']
    ),
  },
  {
    key: 'comfy-prompt-recipes-v1',
    by: ['upsertPromptRecipe'],
    save: each(
      'upsertPromptRecipe',
      [
        {
          id: 'pr-a',
          name: 'Lint and queue',
          steps: [{ type: 'lint' }, { type: 'queue' }],
          createdAt: at,
        },
        { id: 'pr-b', name: 'Lint', steps: [{ type: 'lint' }], createdAt: at },
      ],
      [...base, 'steps']
    ),
  },
  {
    key: 'prompt-campaign-templates-v1',
    by: ['upsertCampaignTemplate'],
    save: each(
      'upsertCampaignTemplate',
      [
        {
          id: 'ct-a',
          name: 'Harbours',
          description: 'ten',
          target: 'topics',
          count: 10,
          topics: ['fog', 'dawn'],
          queueToComfyUi: true,
        },
        { id: 'ct-b', name: 'Random', target: 'random-scene', count: 3, queueToComfyUi: false },
      ],
      base
    ),
  },
  {
    key: 'comfy-prompt-user-nsfw-presets-v1',
    by: ['upsertUserNsfwGeneratorPreset'],
    save: each(
      'upsertUserNsfwGeneratorPreset',
      [
        {
          id: 'up-a',
          label: 'Harbour',
          hints: 'fog',
          category: 'mood',
          mood: 'calm',
          duo: true,
          createdAt: at,
          user: true,
        },
        { id: 'up-b', label: 'Plain', hints: 'a door', createdAt: at, user: true },
      ],
      base
    ),
  },
  {
    key: 'comfy-prompt-user-scene-starter-presets-v1',
    by: ['upsertUserSceneStarterPreset'],
    save: each(
      'upsertUserSceneStarterPreset',
      [
        {
          id: 'ss-a',
          label: 'Harbour',
          hints: 'fog',
          tags: ['sea'],
          category: 'outdoor',
          createdAt: at,
          favorite: true,
          source: 'user',
        },
        { id: 'ss-b', label: 'Plain', hints: 'a door', tags: [], createdAt: at },
      ],
      [...base, 'hints', 'tags', 'category']
    ),
  },
  {
    key: 'comfy-gallery-saved-views-v1',
    by: ['upsertGallerySavedView'],
    save: each(
      'upsertGallerySavedView',
      [
        {
          id: 'gv-a',
          name: 'Favourites',
          filter: 'favorites',
          sort: 'newest',
          projectFilterId: 'proj-a',
          layout: 'grid',
          pageSize: 24,
          density: 'compact',
        },
        { id: 'gv-b', name: 'All', filter: 'all' },
      ],
      base
    ),
  },
  {
    key: 'comfy-history-saved-views-v1',
    by: ['upsertHistorySavedView'],
    save: each(
      'upsertHistorySavedView',
      [
        { id: 'hv-a', name: 'Favourites', filter: 'favorites' },
        { id: 'hv-b', name: 'All', filter: 'all' },
      ],
      [...base, 'filter']
    ),
  },
];

const out: Record<string, { value?: unknown; error?: string }> = {};
/** Lists this release doesn't name: from before they existed, or their key has changed. */
const unnamed: string[] = [];
for (const kind of kinds) {
  if (!files.some(name => new RegExp(`['"]${kind.key}['"]`).test(sourceOf(name)))) {
    unnamed.push(kind.key);
    continue;
  }
  const file = find(...kind.by);
  if (!file) {
    out[kind.key] = { error: `not found: ${kind.by.join(', ')}` };
    continue;
  }
  // Each kind starts at the same time and with the same ids, so releases can be compared.
  now = START;
  seed = 7;
  uuid = 0;
  // Imported without a window: no IndexedDB, so the store writes to localStorage.
  delete (globalThis as { window?: unknown }).window;
  const stored = new Map<string, string>();
  try {
    const mod = await load(file);
    const storage = await load(find('writeBrowserValue', 'readBrowserValue')!);
    const localStorage = {
      get length() {
        return stored.size;
      },
      key: (i: number) => [...stored.keys()][i] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, String(value)),
      removeItem: (key: string) => void stored.delete(key),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage,
        sessionStorage: localStorage,
        dispatchEvent: () => true,
        addEventListener: () => {},
        removeEventListener: () => {},
        location: { pathname: '/', search: '', href: 'http://test/' },
      },
    });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    storage.resetBrowserStorageCache?.();
    await kind.save(mod, file);
    const value = storage.readBrowserValue(kind.key);
    // As it is stored: through JSON, as localStorage keeps it.
    if (value) out[kind.key] = { value: JSON.parse(JSON.stringify(value)) };
    else if (!kind.retired) out[kind.key] = { error: 'nothing was stored' };
  } catch (error) {
    out[kind.key] = { error: String((error as Error)?.message ?? error).slice(0, 300) };
  }
}
process.stdout.write(JSON.stringify({ savedAt: START, keys: out, unnamed }), () => process.exit(0));
