import { CAST_SETTINGS_FIELDS } from '../settings/cast-fields';

/**
 * The Cast a link opened on this page, with what opening it wrote into the shared settings. A link
 * is a choice, however early it came: before the start has read the server's settings nothing tells
 * it from what was open here before (storage/merge.ts). Never stored: the next page has its own link.
 */
type Shared = Record<string, unknown>;
let linked: Shared | null = null;

export const noteCastFromLink = (patch: object): void => void (linked = { ...patch });
export const castFromLink = (): Shared | null => linked;
export const forgetCastFromLink = (): void => void (linked = null);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * The shared fields that stay as they are on this page, when the linked Cast is still open here and
 * the server has another: all that belongs to a Cast (what this one has none of is `undefined`, so
 * it isn't filled in from the other), and the model and LoRAs this Cast brings. `edited`: what was
 * changed here during the wait, whose LoRAs for other models stay.
 */
export function keptForLinkedCast(
  link: Shared | null,
  page: Shared,
  server: Shared,
  edited: Shared = {}
): Shared {
  const id = text(link?.activeCharacterId);
  const there = text(server.activeCharacterId);
  if (!link || !id || text(page.activeCharacterId) !== id || !there || there === id) return {};
  const kept: Shared = { activeCharacterId: id };
  for (const key of CAST_SETTINGS_FIELDS) kept[key] = page[key];
  if (link.model) kept.model = page.model;
  if (link.detail) kept.detail = page.detail;
  if (Array.isArray(link.sessionActiveLoraIds)) {
    kept.sessionActiveLoraIds = page.sessionActiveLoraIds;
    const model = text(kept.model) || text(server.model) || text(page.model);
    if (model) {
      kept.sessionActiveLoraIdsByModel = {
        ...(server.sessionActiveLoraIdsByModel as object | undefined),
        ...(edited.sessionActiveLoraIdsByModel as object | undefined),
        [model]: page.sessionActiveLoraIds,
      };
    }
  }
  return kept;
}
