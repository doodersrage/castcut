import { pushAppToast, shortErrorText } from '@/lib/app/toast';

/**
 * Outfit → Keep: the kept picture stored as the dressed plate Short and Story start from. Refused
 * because of the picture itself (its check): said, as they won't start from it.
 */
export async function storeKeptPlate(
  plate: { key: string; model: string },
  imageUrl: string
): Promise<void> {
  const { registerDressPlateFromImage } = await import('@/lib/day/dress-plate-client');
  try {
    await registerDressPlateFromImage(plate, imageUrl);
  } catch (error) {
    pushAppToast({
      text: `Short and Story don't start from the kept picture: ${shortErrorText(error)}`,
      tone: 'warning',
      ttlMs: 15_000,
    });
  }
}
