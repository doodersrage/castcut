/**
 * A demo install for pictures and layout checks: the Cast "Nora" and three more, a four-slot
 * Short with its stills, a three-scene Story and a Shot with three takes, all from the bundled
 * samples in public/samples (no renders, no ComfyUI). Seeded into the browser with
 * seedSettingsCacheOnNextLoad. Used by scripts/screenshots.mts (the README pictures), the
 * layout specs (e2e/sticky-bars.spec.ts) and the contrast check (e2e/a11y-contrast.spec.ts).
 */

// ─── The demo install: Nora and three more Cast, a planned Day, a short Story ─────────────────

export const NORA = 'demo-nora';
const now = Date.now();
export const sample = (slot: string) => `/samples/day-${slot}.webp`;
const NORA_PICTURE = sample('morning');

const castRecord = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  version: 1,
  updatedAt: now,
  ...extra,
});

const CHARACTERS = {
  version: 1,
  characters: [
    castRecord('demo-mateo', 'Mateo', {
      traits: { sex: 'man', ageBand: '30s', height: 'tall', bodyBuild: 'athletic' },
    }),
    castRecord(NORA, 'Nora', {
      descriptor:
        'a White woman in her thirties, average height, slender and lean with long limbs and little soft tissue, with long wavy brown hair',
      traits: {
        sex: 'woman',
        ethnicity: 'white',
        ageBand: '30s',
        height: 'average',
        bodyBuild: 'slender',
        hairColor: 'brown',
        hairLength: 'long',
        hairStyle: 'wavy',
      },
      ipAdapter: { imageUrl: NORA_PICTURE, imageFilename: 'Nora-cutout.png', kind: 'ipadapter' },
      reference: {
        originalUrl: NORA_PICTURE,
        isolatedUrl: NORA_PICTURE,
        isolatedFilename: 'Nora-cutout.png',
        isolated: true,
      },
    }),
    castRecord('demo-sam', 'Sam'),
    castRecord('demo-nova', 'Nova'),
  ],
  removedIds: [],
};

// What the bundled sample stills (public/samples/day-*.webp, Nora rendered by Castcut) show.
const DAY_SLOTS = [
  {
    id: 'morning',
    label: 'morning',
    location: 'corner café by the window with a flat white and a notebook',
    sceneHints: 'writes in her notebook',
  },
  {
    id: 'afternoon',
    label: 'afternoon',
    location: 'tree-lined park path in autumn, leaves underfoot',
    sceneHints: 'walks with a coffee to go',
  },
  {
    id: 'evening',
    label: 'evening',
    location: 'old bookshop with floor-to-ceiling shelves and warm lamps',
    sceneHints: 'reads a page between the stacks',
  },
  {
    id: 'night',
    label: 'night',
    location: 'rooftop terrace over the city lights at dusk',
    sceneHints: 'leans on the railing and smiles',
  },
];

const DAY_TOOL = {
  stillsCharacterId: NORA,
  slots: DAY_SLOTS,
  stills: DAY_SLOTS.map((slot, index) => ({
    slotId: slot.id,
    status: 'completed',
    imageUrl: sample(slot.id),
    promptId: `demo-${slot.id}`,
    completedAt: now - (DAY_SLOTS.length - index) * 60_000,
  })),
};

const STORY_TOOL = {
  activeSessionId: `cast-${NORA}`,
  characterName: 'Nora',
  bio: {
    name: 'Nora',
    look: 'long wavy brown hair, white wrap dress',
    personality: 'warm, restless, quick to laugh',
  },
  story: [
    ['The notebook', 'Nora starts the day at the café, writing the list she never finishes.'],
    ['Autumn walk', 'Coffee in hand, she takes the long way through the park.'],
    ['The bookshop', 'A paperback falls open at a page someone has marked for her.'],
  ].map(([title, blurb], index) => ({
    id: `demo-beat-${index + 1}`,
    at: now - (3 - index) * 60_000,
    kind: 'plot',
    title,
    blurb,
    stillStatus: 'completed',
    imageUrl: sample(DAY_SLOTS[index]!.id),
  })),
};

// One saved scene, three takes on the rooftop, the first kept. The other two takes are the
// rooftop still mirrored and reframed (served by takeRoute below), so they read as retakes.
const SCENE_SLOT = DAY_SLOTS[3]!;
const SCENE_TAKES = [1, 2, 3].map(take => ({
  id: `demo-take-${take}`,
  promptId: `demo-take-${take}`,
  imageUrl: take === 1 ? sample('night') : `${sample('night')}?take=${take}`,
  at: now - (4 - take) * 60_000,
}));
const SCENE_TOOL = {
  isolateSubject: false,
  scenes: [
    {
      id: 'demo-scene-rooftop',
      castId: NORA,
      name: 'Rooftop at dusk',
      slot: SCENE_SLOT,
      dayMood: 'everyday',
      takes: SCENE_TAKES,
      keptTakeId: SCENE_TAKES[0]!.id,
      createdAt: now - 3_600_000,
      updatedAt: now,
    },
  ],
  activeSceneId: 'demo-scene-rooftop',
  slots: [SCENE_SLOT],
  stills: [
    {
      slotId: SCENE_SLOT.id,
      promptId: SCENE_TAKES[0]!.promptId,
      imageUrl: SCENE_TAKES[0]!.imageUrl,
      status: 'completed',
    },
  ],
  stillsCharacterId: NORA,
  dayMood: 'everyday',
};

export const SETTINGS = {
  shared: { activeCharacterId: NORA },
  characters: CHARACTERS,
  tools: {
    day: DAY_TOOL,
    roleplay: STORY_TOOL,
    scene: SCENE_TOOL,
    // Outfit's try-on plate: the pose editor draws the figure over it.
    fitting: { referenceImageUrl: sample('afternoon') },
  },
};
