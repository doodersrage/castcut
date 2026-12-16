/**
 * Film, Short, Shot, Outfit and Story render on ComfyUI only, whatever Settings → Engine says:
 * that setting picks the engine for the tools under More (Generate, Video, Compose), as Settings
 * itself promises (SettingsInferenceEnginePanel). One rule for the page's queue and the server's
 * (settings-parity audit B12): a page take went to Diffusers or a cloud engine before, while a run
 * of the same shot rendered on ComfyUI. Pure; no fallback — ComfyUI offline fails as it does.
 */
import { APP_HAS_PLAY } from '../app/profile';
import { UI_LABELS } from '../app/ui-labels';
import { normalizeEngineId } from './capabilities';
import type { EngineId } from './types';

/**
 * The page tools (their queue config's `tool`) that render on ComfyUI only: Short and Shot
 * (`day`; Shot's own settings are `scene`), Film's cut room (`day`), Outfit (`fitting`) and Story
 * (`roleplay`).
 */
export const COMFY_ONLY_TOOLS: readonly string[] = ['day', 'scene', 'fitting', 'roleplay'];

/** Does this tool render on ComfyUI only? Only in Castcut (the classic tools follow the setting). */
export function rendersOnComfyUiOnly(tool: string | null | undefined): boolean {
  return APP_HAS_PLAY && typeof tool === 'string' && COMFY_ONLY_TOOLS.includes(tool);
}

/** The engine a tool renders on: ComfyUI for those tools, else the engine setting. */
export function engineIdForTool(tool: string | null | undefined, engine: unknown): EngineId {
  return rendersOnComfyUiOnly(tool) ? 'comfyui' : normalizeEngineId(engine);
}

/** Where the engine setting is: "Settings → ComfyUI → Engine for Generate & Video". */
export function engineSettingPath(): string {
  return [UI_LABELS.settings, UI_LABELS.settingsComfyUiTab, UI_LABELS.engineSection].join(' → ');
}

/** The pages that render on ComfyUI only: "Short, Shot, Film, Outfit and Story". */
export function comfyOnlyPages(): string {
  const { shortPage, shotPage, filmPage, outfitPage, storyPage } = UI_LABELS;
  return `${[shortPage, shotPage, filmPage, outfitPage].join(', ')} and ${storyPage}`;
}

/** Is this a ComfyUI-only tool's take with the engine setting on something else? */
function settingDiffers(tool: string | null | undefined, engine: unknown): boolean {
  return rendersOnComfyUiOnly(tool) && normalizeEngineId(engine) !== 'comfyui';
}

/**
 * The take's note (its Gallery entry) when the engine setting isn't ComfyUI: where it was made,
 * and what the setting is for.
 */
export function comfyOnlyTakeNote(tool: string | null | undefined, engine: unknown): string | null {
  if (!settingDiffers(tool, engine)) return null;
  return `Made on ComfyUI. ${comfyOnlyPages()} always are; ${engineSettingPath()} changes only Generate, Video and Compose.`;
}

/** The status line's part, after "Submitted to ComfyUI ·", in the same case. */
export function comfyOnlyStatusNote(
  tool: string | null | undefined,
  engine: unknown
): string | null {
  if (!settingDiffers(tool, engine)) return null;
  return `${comfyOnlyPages()} always use ComfyUI`;
}
