/**
 * Compose's transfer recipes (client-safe). What each moves, and the words for it:
 * compose-picture-words.ts.
 */

export const COMPOSE_TRANSFER_RECIPE_IDS = [
  'pose-from-1-people-from-rest',
  'people-from-1-pose-from-2',
  'people-from-1-pose-scene-from-2',
  'outfit-from-2',
  'background-from-2',
  'style-from-2',
  'hair-from-2',
  'expression-from-2',
] as const;

export type ComposeTransferRecipe = (typeof COMPOSE_TRANSFER_RECIPE_IDS)[number];

export type ComposeTransferRecipeOption = {
  id: ComposeTransferRecipe;
  label: string;
  title: string;
};

/** The chips on the page. */
export const COMPOSE_TRANSFER_RECIPE_OPTIONS: ComposeTransferRecipeOption[] = [
  {
    id: 'pose-from-1-people-from-rest',
    label: 'Pose ← 1 · People ← 2+',
    title: 'Pose and framing from Image 1; persons / identity from Images 2–4',
  },
  {
    id: 'people-from-1-pose-from-2',
    label: 'People ← 1 · Pose ← 2',
    title: 'Persons from Image 1; pose and body energy from Image 2',
  },
  {
    id: 'people-from-1-pose-scene-from-2',
    label: 'People ← 1 · Pose+Scene ← 2',
    title: 'Keep only the person from Image 1; completely replace pose and scene with Image 2',
  },
  {
    id: 'outfit-from-2',
    label: 'Outfit ← 2',
    title: 'Keep person and pose from Image 1; transfer outfit / clothes from Image 2',
  },
  {
    id: 'background-from-2',
    label: 'Background ← 2',
    title: 'Keep the person from Image 1; replace the scene with Image 2',
  },
  {
    id: 'style-from-2',
    label: 'Style / light ← 2',
    title: 'Keep content from Image 1; transfer lighting, grade, and look from Image 2',
  },
  {
    id: 'hair-from-2',
    label: 'Hair ← 2',
    title: 'Keep face and pose from Image 1; apply hair from Image 2',
  },
  {
    id: 'expression-from-2',
    label: 'Expression ← 2',
    title: 'Keep identity and pose from Image 1; transfer facial expression from Image 2',
  },
];

const RECIPE_SET = new Set<string>(COMPOSE_TRANSFER_RECIPE_IDS);

export function normalizeComposeTransferRecipe(value: unknown): ComposeTransferRecipe {
  if (typeof value === 'string' && RECIPE_SET.has(value)) {
    return value as ComposeTransferRecipe;
  }
  return 'pose-from-1-people-from-rest';
}
