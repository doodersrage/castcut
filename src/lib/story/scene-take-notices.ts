import { dismissSystemTrayMessage, pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { MAX_ROLEPLAY_CLIP_TAKES, MAX_ROLEPLAY_STILL_TAKES } from '@/lib/story/roleplay';
import type { SceneTakeKind } from '@/lib/story/scene-takes';

const LIMIT = { still: MAX_ROLEPLAY_STILL_TAKES, clip: MAX_ROLEPLAY_CLIP_TAKES };

/** The Gallery's own list has it: only then is a person sent there. */
export function isInGallery(promptId: string | undefined): boolean {
  const id = promptId?.trim();
  return Boolean(id) && loadComfyGallery().some(entry => entry.promptId === id);
}

/** Story says something about a scene's still or clip. Shown with notices off too. */
export function saySceneTake(text: string): void {
  pushSystemTrayMessage({ text, ttlMs: 20_000, always: true });
}

/**
 * A sent still or clip whose scene another tab filled meanwhile (the patch of its job number was
 * empty). It isn't finished yet, so it isn't said to be in the Gallery.
 */
export function saySentNotAdded(title: string, kind: SceneTakeKind): void {
  saySceneTake(
    `“${title}” already has ${LIMIT[kind]} ${kind}s, so the new one was not added to the scene. It will be in the Gallery when it's finished.`
  );
}

/**
 * What a finished still or clip says when its scene got full meanwhile. If the Gallery doesn't
 * have it either, a notice stays with a button that saves it there: it is nowhere else.
 */
export function sceneTakeNotAdded(input: {
  title: string;
  kind: SceneTakeKind;
  /** "the upscaled one", "the longer one". */
  what: string;
  promptId?: string;
  /** Save it to the Gallery again; its number there. */
  saveAgain?: () => Promise<string | undefined>;
}): string {
  const { title, kind, what, saveAgain } = input;
  const text = `“${title}” already has ${LIMIT[kind]} ${kind}s, so ${what} was not added to the scene`;
  if (isInGallery(input.promptId)) return `${text}. It's in the Gallery.`;
  const lost = `${text}, and it couldn't be saved to the Gallery either.`;
  if (saveAgain) offerSave(lost, saveAgain);
  return lost;
}

/** Notice with a "Save to the Gallery" button when a finished clip or still couldn't be saved (#956, #966). */
export function sceneTakeNotSaved(input: {
  title: string;
  kind: SceneTakeKind;
  what: string;
  saveAgain: () => Promise<string | undefined>;
}): string {
  const lost = `“${input.title}”: ${input.what} couldn't be saved to the Gallery.`;
  offerSave(lost, input.saveAgain);
  return lost;
}

function offerSave(text: string, saveAgain: () => Promise<string | undefined>): void {
  let saving = false;
  const save = async () => {
    if (saving) return;
    saving = true;
    const promptId = await saveAgain().catch(() => undefined);
    saving = false;
    if (!isInGallery(promptId)) {
      saySceneTake("It still couldn't be saved to the Gallery.");
      return;
    }
    if (id) dismissSystemTrayMessage(id);
    saySceneTake("Saved. It's in the Gallery.");
  };
  const id = pushSystemTrayMessage({
    text,
    tone: 'warning',
    ttlMs: 0,
    always: true,
    buttons: [{ label: 'Save to the Gallery', onClick: () => void save() }],
  });
}
