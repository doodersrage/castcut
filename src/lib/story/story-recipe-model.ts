import { isQwenImage21Model } from '@/lib/engine/qwen-image-21-renderer';

/**
 * Target model passed to Story's recipe builders: when the Cast/shared model is Qwen-Image 2.1,
 * keep it even if a queued still override names another model.
 */
export function storyRecipeModel(
  sharedModel: string | null | undefined,
  queueModel: string
): string {
  return isQwenImage21Model(sharedModel) ? String(sharedModel) : queueModel;
}

/**
 * Never send a two-person recipe when the drawn pose guide only has one skeleton — except on
 * Qwen-Image 2.1 when the beat names a partner (it drops overlapping pose maps anyway).
 */
export function storyOnePersonGuideStopsDuo(input: {
  guidePeople: number | undefined;
  recipeModel: string;
  beatHasPartner: boolean;
}): boolean {
  return (
    input.guidePeople === 1 && !(isQwenImage21Model(input.recipeModel) && input.beatHasPartner)
  );
}
