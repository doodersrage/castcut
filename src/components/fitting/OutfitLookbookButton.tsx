'use client';

import { Button } from '@/components/ui/Button';
import { pushAppToast } from '@/lib/app/toast';
import { loadSavedFittingGarments } from '@/lib/fitting/saved-garments';
import { heldPrintPictures } from '@/lib/print/print-held';
import { storyboardHtml } from '@/lib/print/print-sheets';
import { openPrintSheetLater } from '@/lib/print/print-sheets-client';
import { loadSavedFootwear } from '@/lib/wardrobe/footwear-saved';

/**
 * Outfit → Lookbook (Part 18 R6): your saved clothing and shoes, each picture with its name and the
 * words stills use — a costume reference to print or save as PDF. On the desk and the phone. A
 * picture the adult check holds (print-held.ts) is left out, a held tile in its place.
 */
export default function OutfitLookbookButton({ className }: { className?: string }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className={className}
      data-testid="outfit-lookbook"
      title="Your saved clothing and shoes, with what stills are told about each — print or save as PDF"
      onClick={() => {
        // The tab opens from the click (a later one would be blocked); filled once the check is in.
        const sheet = openPrintSheetLater();
        void (async () => {
          const garments = loadSavedFittingGarments(Number.MAX_SAFE_INTEGER);
          const shoes = loadSavedFootwear();
          const held = await heldPrintPictures([
            ...garments.map(garment => garment.imageUrl),
            ...shoes.map(shoe => shoe.imageUrl),
          ]);
          const isHeld = (url: string | undefined) => Boolean(url && held.has(url.trim()));
          sheet.show(
            storyboardHtml({
              title: 'Lookbook',
              subtitle: `${garments.length} piece${garments.length === 1 ? '' : 's'} · ${shoes.length} pair${shoes.length === 1 ? '' : 's'} of shoes`,
              shape: 'square',
              origin: window.location.origin,
              frames: [
                ...garments.map((garment, index) => ({
                  number: String(index + 1),
                  image: garment.imageUrl,
                  held: isHeld(garment.imageUrl),
                  heading: garment.label,
                  notes: [['Stills are told', garment.description]] as Array<
                    [string, string | undefined]
                  >,
                })),
                ...shoes.map((shoe, index) => ({
                  number: `S${index + 1}`,
                  image: shoe.imageUrl,
                  held: isHeld(shoe.imageUrl),
                  heading: shoe.label,
                  notes: [['Stills are told', shoe.words]] as Array<[string, string | undefined]>,
                })),
              ],
            })
          );
        })().catch(err => {
          sheet.close();
          pushAppToast({
            tone: 'danger',
            text: err instanceof Error ? err.message : 'Could not open the lookbook.',
          });
        });
      }}
    >
      Lookbook
    </Button>
  );
}
