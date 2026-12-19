'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import {
  activeLook,
  getCharactersSnapshot,
  getServerCharactersSnapshot,
  subscribeCharacters,
  type CharacterRecord,
} from '@/lib/character/os';
import { parseCharacterHints } from '@/lib/character/hints';
import type { DayAutoKitOption } from '@/lib/day/auto-kit';
import type { DayDressPlateEntry } from '@/lib/day/dress-plate-cache';
import { loadDressPlates, subscribeDressPlates } from '@/lib/day/dress-plate-store';
import { resolveDayPlate } from '@/lib/day/plate';
import type { SavedScene } from '@/lib/day/scenes';
import type { SavedScript } from '@/lib/day/scene-scripts';
import {
  WARDROBE_PLAN_TAG_LABELS,
  wardrobePlanOf,
  type WardrobePlanBlock,
  type WardrobePlanView,
} from '@/lib/day/wardrobe-plan';
import { twoPeoplePerson } from '@/lib/fitting/two-people';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { heldPrintPictures } from '@/lib/print/print-held';
import { wardrobePlanSheetHtml, type WardrobeSheetOutfit } from '@/lib/print/print-sheets';
import { openPrintSheetLater } from '@/lib/print/print-sheets-client';
import type { ParsedScript } from '@/lib/script/parse';
import { loadToolSettings } from '@/lib/settings/cache';
import {
  fetchClothingLabels,
  fetchClothingSelectOptions,
  humanizeClothingId,
} from '@/lib/wardrobe/clothing-catalog-client';
import { subjectGenderToClothingGender } from '@/lib/wardrobe/clothing-gender';
import {
  loadWardrobeGarmentThumbManifest,
  resolveWardrobeGarmentThumbQueueUrl,
  resolveWardrobeGarmentThumbUrl,
} from '@/lib/wardrobe/garment-thumbs';

const NO_OPTIONS: DayAutoKitOption[] = [];

/** One outfit as a cell shows it. */
type CellOutfit = { name: string; image?: string; tag: string; scenes?: string };

const BLOCK_LABELS: Record<Exclude<WardrobePlanBlock, null>, string> = {
  day: 'Day',
  evening: 'Evening',
};

/**
 * The open script's Wardrobe (Outfit brief item 2, slice 1): what each person wears on each story
 * day, worked out from the script's headings and its Shots by today's rule (wardrobe-plan.ts) —
 * read only; nothing is stored. Folded until opened; the catalogue and pictures load then. Print
 * opens the same plan as a sheet, held pictures left out (print-held.ts). The phone gets a card
 * per story day instead of the grid.
 */
export default function ScriptWardrobePanel({
  script,
  parsed,
  shots,
  onOpenScene,
}: {
  script: SavedScript;
  parsed: ParsedScript;
  /** The Cast's Shots (only this script's are read). */
  shots: readonly SavedScene[];
  onOpenScene: (sceneId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const characters = useSyncExternalStore(
    subscribeCharacters,
    getCharactersSnapshot,
    getServerCharactersSnapshot
  );
  const platesJson = useSyncExternalStore(
    subscribeDressPlates,
    () => JSON.stringify(loadDressPlates()),
    () => '[]'
  );
  const plates = useMemo(() => JSON.parse(platesJson) as DayDressPlateEntry[], [platesJson]);
  const byId = useMemo(() => new Map(characters.map(member => [member.id, member])), [characters]);
  const lead = byId.get(script.castId);
  // The people: the lead, then everyone Who's who matched to a Cast member.
  const partners = useMemo(() => {
    const ids = new Set(
      Object.values(script.castMap ?? {}).filter(
        (id): id is string => Boolean(id) && id !== script.castId
      )
    );
    return [...ids]
      .map(id => byId.get(id))
      .filter((member): member is CharacterRecord => Boolean(member));
  }, [byId, script.castId, script.castMap]);
  const gender = subjectGenderToClothingGender(
    parseCharacterHints(lead?.hints || lead?.descriptor).gender
  );
  const [catalog, setCatalog] = useState<{ gender: string; options: DayAutoKitOption[] }>({
    gender: '',
    options: [],
  });
  const [manifestReady, setManifestReady] = useState(false);
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    void loadWardrobeGarmentThumbManifest()
      .then(() => !stopped && setManifestReady(true))
      .catch(() => undefined);
    void fetchClothingSelectOptions('wardrobeCatalog', gender)
      .then(options => !stopped && setCatalog({ gender, options }))
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [gender, open]);
  const mood =
    script.mood ??
    (() => {
      const pageMood = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).dayMood;
      return typeof pageMood === 'string' ? pageMood : undefined;
    })();
  const leadOwn = useMemo(() => {
    if (!lead || !open) return {};
    let look: ReturnType<typeof activeLook> | undefined;
    try {
      look = activeLook(lead);
    } catch {
      look = undefined;
    }
    const kept = look?.keptOutfit;
    return {
      lockedWardrobeId: look?.lockedWardrobeId?.trim() || lead.lockedWardrobeId?.trim(),
      plateSource: resolveDayPlate({ character: lead, gallery: loadComfyGallery() })?.source,
      customGarment: Boolean(
        !kept?.wardrobeId?.trim() &&
        (kept?.customGarmentImageUrl?.trim() || kept?.customGarmentImageFilename?.trim())
      ),
    };
  }, [lead, open]);
  const oneDay = useMemo(
    () => loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink?.scriptId === script.id,
    [script.id]
  );
  const options = useMemo(
    () => (catalog.gender === gender ? catalog.options : NO_OPTIONS),
    [catalog, gender]
  );
  const view: WardrobePlanView = useMemo(
    () =>
      wardrobePlanOf({
        scriptId: script.id,
        scenes: parsed.scenes,
        outline: parsed.format === 'outline',
        oneDay,
        shots,
        mood,
        lead: { castId: script.castId, ...leadOwn },
        catalog: options,
        hasPackshot: id => manifestReady && Boolean(resolveWardrobeGarmentThumbQueueUrl(id)),
      }),
    [leadOwn, manifestReady, mood, oneDay, options, parsed, script.castId, script.id, shots]
  );
  // Kit names, as the catalogue has them (the id read as words until they load).
  const [labels, setLabels] = useState<ReadonlyMap<string, string | null>>(new Map());
  const kitIds = [
    ...new Set(
      view.scenes.flatMap(scene => scene.lead.map(entry => entry.kitId ?? '')).filter(Boolean)
    ),
  ].join(',');
  useEffect(() => {
    if (!open || !kitIds) return;
    let stopped = false;
    void fetchClothingLabels(kitIds.split(',')).then(found => {
      if (!stopped) setLabels(found);
    });
    return () => {
      stopped = true;
    };
  }, [kitIds, open]);
  const kitLabel = (id: string) => labels.get(id) || humanizeClothingId(id);
  const partnerOutfits = useMemo(
    () =>
      partners.map(member => {
        const person = twoPeoplePerson({ character: member, entries: plates, kitLabel });
        const outfit: CellOutfit = {
          name: person.words || 'No kept outfit',
          ...(person.plate?.url ? { image: person.plate.url } : {}),
          tag: WARDROBE_PLAN_TAG_LABELS.cast,
        };
        return outfit;
      }),
    // kitLabel reads `labels`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [labels, partners, plates]
  );
  const sceneName = (index: number) => {
    const scene = view.scenes[index];
    return scene ? `${scene.label} · ${scene.heading}` : '';
  };
  const leadCell = (row: WardrobePlanView['days'][number]['rows'][number]): CellOutfit[] =>
    row.lead.map(entry => ({
      name: entry.kitId
        ? kitLabel(entry.kitId)
        : entry.tag === 'first-take'
          ? 'Picked at the first take'
          : entry.tag === 'mood'
            ? 'The mood’s own clothes'
            : 'All through (the Cast’s outfit)',
      ...(entry.kitId && resolveWardrobeGarmentThumbUrl(entry.kitId)
        ? { image: resolveWardrobeGarmentThumbUrl(entry.kitId)! }
        : {}),
      tag: WARDROBE_PLAN_TAG_LABELS[entry.tag],
      ...(row.lead.length > 1
        ? {
            scenes: `Scene${entry.scenes.length === 1 ? '' : 's'} ${entry.scenes
              .map(index => view.scenes[index]?.label)
              .join(', ')}`,
          }
        : {}),
    }));
  const rowLabel = (row: WardrobePlanView['days'][number]['rows'][number]) =>
    row.block ? BLOCK_LABELS[row.block] : `Scene ${view.scenes[row.scenes[0]!]?.label ?? ''}`;
  const people = [lead?.name?.trim() || 'Lead', ...partners.map(member => member.name)];
  const cellsOf = (row: WardrobePlanView['days'][number]['rows'][number]) => [
    leadCell(row),
    ...partnerOutfits.map(outfit => [outfit]),
  ];
  // Pictures on this page and in the print: only those the adult check doesn't hold.
  const pictures = useMemo(() => {
    const urls = new Set<string>();
    for (const day of view.days)
      for (const row of day.rows)
        for (const cell of cellsOf(row))
          for (const item of cell) if (item.image) urls.add(item.image);
    return [...urls].sort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, partnerOutfits, manifestReady]);
  const picturesKey = pictures.join('\n');
  const [cleared, setCleared] = useState<{ key: string; held: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!open || !picturesKey) return;
    let stopped = false;
    void heldPrintPictures(picturesKey.split('\n')).then(held => {
      if (!stopped) setCleared({ key: picturesKey, held });
    });
    return () => {
      stopped = true;
    };
  }, [open, picturesKey]);
  // Until the check answers, every picture is held (fail closed).
  const shown = (url: string | undefined) =>
    Boolean(url && cleared?.key === picturesKey && !cleared.held.has(url));
  const storyDays = view.days.length;
  const summary = [
    `${people.length} ${people.length === 1 ? 'person' : 'people'}`,
    `${storyDays} story day${storyDays === 1 ? '' : 's'}`,
    view.ownOutfit.length
      ? `${view.ownOutfit.length} Shot${view.ownOutfit.length === 1 ? '' : 's'} keep${view.ownOutfit.length === 1 ? 's' : ''} ${view.ownOutfit.length === 1 ? 'its' : 'their'} own outfit`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const ownLine = (entry: WardrobePlanView['ownOutfit'][number]) =>
    entry.sceneIndex !== undefined
      ? `${entry.name} (scene ${view.scenes[entry.sceneIndex]?.label})`
      : entry.name;
  const disagreeLine = (entry: WardrobePlanView['dayDisagrees'][number]) =>
    `${entry.name}: story day ${entry.typed} here; the plan has this scene on Day ${entry.planned}`;
  const NOTE = 'What the Shots will wear, worked out from the script’s headings and its Shots.';

  const print = () => {
    const sheet = openPrintSheetLater();
    void (async () => {
      const held = await heldPrintPictures(pictures);
      const item = (outfit: CellOutfit): WardrobeSheetOutfit => ({
        name: outfit.name,
        ...(outfit.image ? { image: outfit.image } : {}),
        ...(outfit.image && held.has(outfit.image) ? { held: true } : {}),
        tag: outfit.tag,
        ...(outfit.scenes ? { scenes: outfit.scenes } : {}),
      });
      sheet.show(
        wardrobePlanSheetHtml({
          title: script.name,
          subtitle: summary,
          note: NOTE,
          people,
          origin: window.location.origin,
          days: view.days.map(day => ({
            day: day.day,
            rows: day.rows.map(row => ({
              label: rowLabel(row),
              cells: cellsOf(row).map(cell => cell.map(item)),
            })),
            scenes: day.rows
              .flatMap(row => row.scenes)
              .sort((a, b) => a - b)
              .map(sceneName),
          })),
          ownOutfit: view.ownOutfit.map(ownLine),
          dayDisagrees: view.dayDisagrees.map(disagreeLine),
        })
      );
    })().catch(() => sheet.close());
  };

  const picture = (url?: string) =>
    url && shown(url) ? (
      // eslint-disable-next-line @next/next/no-img-element -- packshot / ComfyUI proxy URL
      <img
        src={url}
        alt=""
        className="size-10 flex-none rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white object-cover object-top"
        data-testid="script-wardrobe-picture"
      />
    ) : (
      <span
        className="size-10 flex-none rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)]"
        data-testid={url ? 'script-wardrobe-picture-held' : undefined}
      />
    );
  const outfits = (items: readonly CellOutfit[]) => (
    <div className="space-y-1.5">
      {items.map(item => (
        <div
          key={`${item.name}-${item.scenes ?? ''}`}
          className="flex min-w-0 items-start gap-2"
          data-testid="script-wardrobe-outfit"
        >
          {picture(item.image)}
          <span className="min-w-0">
            <span className="block break-words">{item.name}</span>
            <span className="block text-[var(--text-muted)]">
              {item.tag}
              {item.scenes ? ` · ${item.scenes}` : ''}
            </span>
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <details
      className="space-y-2"
      data-testid="script-wardrobe"
      onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary
        className="type-caption cursor-pointer font-medium"
        data-testid="script-wardrobe-summary"
      >
        Wardrobe — {summary}
      </summary>
      {open ? (
        <div className="type-caption space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-[var(--text-muted)]">{NOTE}</p>
            <Button size="sm" variant="ghost" data-testid="script-wardrobe-print" onClick={print}>
              Print
            </Button>
          </div>
          {/* Desk: the grid — a row per block, a column per person. */}
          <div className="hidden sm:block" data-testid="script-wardrobe-grid">
            {view.days.map(day => (
              <section
                key={day.day}
                className="mb-2"
                data-testid={`script-wardrobe-day-${day.day}`}
              >
                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-left">
                      <th className="w-24 py-1 font-medium">Day {day.day}</th>
                      {people.map(name => (
                        <th key={name} className="py-1 font-medium">
                          {name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {day.rows.map(row => (
                      <tr
                        key={`${row.block ?? 'scene'}-${row.scenes[0]}`}
                        className="border-b border-[var(--border-subtle)] align-top"
                        data-testid="script-wardrobe-row"
                      >
                        <td className="py-1.5 pr-2">
                          <span className="block font-medium">{rowLabel(row)}</span>
                          <span className="block text-[var(--text-muted)]">
                            {row.scenes.map(index => view.scenes[index]?.label).join(', ')}
                          </span>
                        </td>
                        {cellsOf(row).map((cell, at) => (
                          <td key={people[at]} className="py-1.5 pr-2">
                            {outfits(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          {/* Phone: a card per story day, a person at a time inside it (no sideways scroll). */}
          <div className="space-y-2 sm:hidden" data-testid="script-wardrobe-cards">
            {view.days.map(day => (
              <section
                key={day.day}
                className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] p-2"
                data-testid={`script-wardrobe-card-${day.day}`}
              >
                <p className="font-medium">Day {day.day}</p>
                {day.rows.map(row => (
                  <div key={`${row.block ?? 'scene'}-${row.scenes[0]}`} className="space-y-1">
                    <p className="text-[var(--text-muted)]">
                      {rowLabel(row)} · scene{' '}
                      {row.scenes.map(index => view.scenes[index]?.label).join(', ')}
                    </p>
                    {cellsOf(row).map((cell, at) => (
                      <div key={people[at]} className="space-y-0.5">
                        <p className="font-medium">{people[at]}</p>
                        {outfits(cell)}
                      </div>
                    ))}
                  </div>
                ))}
              </section>
            ))}
          </div>
          {view.ownOutfit.length ? (
            <div data-testid="script-wardrobe-own">
              <p className="font-medium">Shots that keep their own outfit</p>
              <ul className="space-y-0.5">
                {view.ownOutfit.map(entry => (
                  <li key={entry.shotId}>
                    <button
                      type="button"
                      className="ui-text-link text-left"
                      onClick={() => onOpenScene(entry.shotId)}
                    >
                      {ownLine(entry)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {view.dayDisagrees.length ? (
            <div data-testid="script-wardrobe-days">
              <p className="font-medium">Story days that disagree</p>
              <ul className="space-y-0.5">
                {view.dayDisagrees.map(entry => (
                  <li key={entry.shotId}>
                    <button
                      type="button"
                      className="ui-text-link text-left"
                      onClick={() => onOpenScene(entry.shotId)}
                    >
                      {disagreeLine(entry)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
