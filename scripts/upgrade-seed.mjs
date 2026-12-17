#!/usr/bin/env node
/**
 * Upgrade seed (#108): a small made-up project written into a fresh Castcut through its own
 * storage API, so `scripts/upgrade-check.mjs` has something to count before and after an
 * upgrade. Two Casts with looks, Scenes with takes and kept takes, a script with shots, Cut
 * versions with an added shot and a shot edit, Day slots and a still, Gallery rows (one a film),
 * Gallery deletion records and history. Every name and file in it is invented; the picture
 * addresses point at a dead port, so nothing is ever fetched.
 *
 *   node scripts/upgrade-seed.mjs --url http://127.0.0.1:47990 --username admin --password …
 *
 * It writes, so it never runs against this machine's 127.0.0.1:47832 (the owner's own app). After
 * writing it reads the counts back (upgrade-check's own report) and exits 1 when any is below
 * what it wrote, so an upgrade test can't pass on an empty or half-seeded server.
 *
 * Used by scripts/image-upgrade-check.sh (the release workflow's image-to-image upgrade test).
 */

import { appAddressOrExit } from './lib/app-address.mjs';
import { report, signIn } from './upgrade-check.mjs';

const DEAD_COMFY = 'http://127.0.0.1:2';
const CAST_A = 'upgrade-seed-cast-a';
const CAST_B = 'upgrade-seed-cast-b';

/**
 * The made-up project, as the namespaces store it. `at` is the base time (ms) the records are
 * stamped from, so a seed is reproducible in tests.
 * @param {number} at
 */
export function seedProject(at) {
  const t = offset => at - 60_000 + offset;
  const slot = (id, location) => ({ id, label: id, location, sceneHints: 'reads a letter' });
  const take = (id, offset) => ({
    id,
    promptId: id,
    imageUrl: `${DEAD_COMFY}/view?filename=${id}.png&type=output`,
    at: t(offset),
  });
  const characters = [
    {
      id: CAST_A,
      name: 'Seed Person One',
      version: 1,
      updatedAt: t(1),
      descriptor: 'a made-up test character in a grey coat',
      traits: { sex: 'woman' },
      looks: [
        { id: 'seed-look-a1', name: 'Grey coat', prompt: 'grey wool coat, black boots' },
        { id: 'seed-look-a2', name: 'Weekend', prompt: 'blue jumper, jeans' },
      ],
    },
    {
      id: CAST_B,
      name: 'Seed Person Two',
      version: 1,
      updatedAt: t(2),
      descriptor: 'a made-up test character with short hair',
      traits: { sex: 'man' },
      looks: [{ id: 'seed-look-b1', name: 'Work', prompt: 'white shirt, dark trousers' }],
    },
  ];
  const scenes = [
    {
      id: 'seed-scene-kitchen',
      castId: CAST_A,
      name: 'Kitchen',
      slot: slot('morning', 'kitchen'),
      takes: [take('seed-take-k1', 10), take('seed-take-k2', 11)],
      keptTakeId: 'seed-take-k2',
      createdAt: t(10),
      updatedAt: t(11),
    },
    {
      id: 'seed-scene-station',
      castId: CAST_B,
      name: 'Station',
      slot: slot('evening', 'train station'),
      takes: [take('seed-take-s1', 12), take('seed-take-s2', 13)],
      keptTakeId: 'seed-take-s1',
      createdAt: t(12),
      updatedAt: t(13),
    },
    {
      id: 'seed-scene-roof',
      castId: CAST_A,
      name: 'Rooftop',
      slot: slot('night', 'rooftop'),
      takes: [take('seed-take-r1', 14)],
      createdAt: t(14),
      updatedAt: t(14),
    },
  ];
  const scripts = [
    {
      id: 'seed-script-1',
      castId: CAST_A,
      name: 'Seed script',
      source: [
        'INT. KITCHEN - MORNING',
        '',
        'She reads a letter at the table.',
        '',
        'EXT. TRAIN STATION - EVENING',
        '',
        'He waits for a train.',
        '',
        'EXT. ROOFTOP - NIGHT',
        '',
        'She looks at the city.',
      ].join('\n'),
      createdAt: t(20),
      updatedAt: t(20),
      shots: [
        { id: 'seed-shot-1', location: 'kitchen', action: 'reads a letter' },
        { id: 'seed-shot-2', location: 'train station', action: 'waits for a train' },
        { id: 'seed-shot-3', location: 'rooftop', action: 'looks at the city' },
      ],
    },
  ];
  const settings = {
    shared: { activeCharacterId: CAST_A },
    tools: {
      scene: { scenes, scripts, activeSceneId: 'seed-scene-kitchen' },
      cut: {
        sources: ['scenes'],
        extras: [{ key: 'x:seed-card', kind: 'text', text: 'Later that night' }],
        options: {
          crossfadeSec: 0.5,
          titles: true,
          shotEdits: {
            order: ['scenes:seed-scene-kitchen', 'x:seed-card', 'scenes:seed-scene-station'],
            shots: { 'scenes:seed-scene-kitchen': { caption: 'Morning', holdSec: 4 } },
          },
        },
        versions: [
          { id: 'seed-cut-v1', name: 'First cut', savedAt: t(30), sources: ['scenes'] },
          { id: 'seed-cut-v2', name: 'Short cut', savedAt: t(31), sources: ['scenes'] },
        ],
      },
      day: {
        slots: [slot('morning', 'kitchen'), slot('evening', 'train station')],
        stills: [
          {
            slotId: 'morning',
            promptId: 'seed-take-k2',
            imageUrl: `${DEAD_COMFY}/view?filename=seed-take-k2.png&type=output`,
            status: 'completed',
          },
        ],
        stillsCharacterId: CAST_A,
      },
    },
  };
  const entry = (id, offset, extra = {}) => ({
    id,
    promptId: id,
    prompt: `Seed prompt ${id}`,
    tool: 'scene',
    characterId: CAST_A,
    comfyUrl: DEAD_COMFY,
    status: 'completed',
    queuedAt: t(offset),
    completedAt: t(offset + 1),
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...extra,
  });
  const gallery = [
    entry('seed-take-k1', 40),
    entry('seed-take-k2', 42),
    entry('seed-take-s1', 44, { characterId: CAST_B }),
    entry('seed-take-s2', 46, { characterId: CAST_B }),
    entry('seed-take-r1', 48, { status: 'failed', error: 'made-up failure', images: [] }),
    entry('seed-film-1', 50, {
      tool: 'cut',
      derivedKind: 'film',
      images: [{ filename: 'seed-film-1.mp4', subfolder: '', type: 'output' }],
    }),
  ];
  const deletedIds = ['seed-deleted-1', 'seed-deleted-2'];
  const history = [1, 2, 3, 4, 5].map(n => ({
    id: `seed-history-${n}`,
    prompt: `Seed history prompt ${n}`,
    timestamp: t(60 + n),
  }));
  return { extras: { characters }, settings, gallery, deletedIds, history };
}

/** The counts upgrade-check must read back after seeding (at least these). */
export const SEEDED_COUNTS = {
  casts: 2,
  looks: 3,
  scenes: 3,
  takes: 5,
  keptTakes: 2,
  scripts: 1,
  plannedShots: 3,
  cutVersions: 2,
  cutAddedShots: 1,
  cutShotEdits: 1,
  daySlots: 2,
  dayStills: 1,
  galleryEntries: 6,
  galleryCompleted: 5,
  galleryFilms: 1,
  galleryDeletedIds: 2,
  historyEntries: 5,
};

/** The counts that came back lower than seeded: `[{ key, seeded, read }]`. */
export function missingSeedCounts(counts) {
  return Object.entries(SEEDED_COUNTS)
    .filter(([key, seeded]) => (counts[key] ?? 0) < seeded)
    .map(([key, seeded]) => ({ key, seeded, read: counts[key] ?? 0 }));
}

async function write(url, headers, namespace, data) {
  const response = await fetch(`${url}/api/storage`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ namespace, data }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`${namespace}: HTTP ${response.status} ${text.slice(0, 200)}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flag = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const url = appAddressOrExit(
    { value: flag('--url'), writes: true, source: '--url' },
    'upgrade-seed'
  );
  const token = flag('--token') ?? process.env.PROMPT_API_TOKEN;
  const username = flag('--username') ?? process.env.CASTCUT_USERNAME;
  const password = flag('--password') ?? process.env.CASTCUT_PASSWORD;
  const cookie = username && password ? await signIn(url, username, password, token) : undefined;
  const headers = {
    ...(token ? { 'x-prompt-api-token': token } : {}),
    ...(cookie ? { cookie } : {}),
  };
  const project = seedProject(Date.now());
  // The Cast first: Scenes and the script name it.
  await write(url, headers, 'studio-extras', project.extras);
  await write(url, headers, 'settings-cache', project.settings);
  await write(url, headers, 'comfy-gallery', project.gallery);
  await write(url, headers, 'gallery-deleted-ids', project.deletedIds);
  await write(url, headers, 'prompt-history', project.history);
  const result = await report(url, token, cookie);
  const missing = missingSeedCounts(result.counts);
  for (const [key, value] of Object.entries(result.counts)) {
    console.log(`  ${key.padEnd(20)} ${value}`);
  }
  if (missing.length) {
    for (const { key, seeded, read } of missing) {
      console.error(`  ${key}: seeded ${seeded}, read back ${read}`);
    }
    console.error(`upgrade-seed: ${missing.length} count(s) did not read back after seeding.`);
    process.exit(1);
  }
  console.log(`Seeded ${url} (Castcut ${result.version ?? 'version unknown'}).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
}
