/**
 * Printable production sheets — a storyboard, a call sheet, a script — as one self-contained HTML
 * page each, laid out for paper (A4 / Letter) and the screen. Opened in a new tab, the browser's
 * Print saves them as PDF: no PDF library, nothing uploaded. Pure (the opener is in
 * print-sheets-client.ts).
 */

/** Text made safe for HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A picture's address made absolute (the sheet opens from a blob, where "/api/…" would not load). */
export function absoluteUrl(url: string | undefined, origin: string): string {
  const value = url?.trim() ?? '';
  if (!value) return '';
  if (/^(data:|blob:|https?:)/i.test(value)) return value;
  return `${origin.replace(/\/$/, '')}${value.startsWith('/') ? '' : '/'}${value}`;
}

const BASE_CSS = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 11pt/1.4 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111; background: #fff; }
  main { max-width: 1100px; margin: 0 auto; padding: 24px; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 16px; }
  h1 { font-size: 18pt; margin: 0; }
  .meta { color: #555; font-size: 9.5pt; text-align: right; }
  .toolbar { position: sticky; top: 0; background: #f4f4f5; padding: 8px 24px; display: flex; gap: 8px; align-items: center; font-size: 10pt; border-bottom: 1px solid #ddd; }
  .toolbar button { font: inherit; padding: 4px 12px; border: 1px solid #888; border-radius: 6px; background: #fff; cursor: pointer; }
  @media print {
    .toolbar { display: none; }
    main { padding: 0; max-width: none; }
    @page { margin: 12mm; }
  }
`;

function page(title: string, css: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${BASE_CSS}${css}</style></head>
<body><div class="toolbar"><button type="button" onclick="window.print()">Print / save as PDF</button><span>Made with Castcut</span></div>
<main>${body}</main></body></html>`;
}

/** What a print shows in a picture's place when the adult check holds it (print-held.ts). */
export const HELD_PICTURE_TILE = 'Held: the adult check hasn’t passed it';

export type StoryboardFrame = {
  /** "1", "2A"… */
  number: string;
  image?: string;
  /** The adult check holds its picture: a held tile in its place, the picture left out. */
  held?: boolean;
  heading: string;
  /** Label / text pairs under the picture (Beat, Line, Camera…); empty texts are left out. */
  notes: Array<[string, string | undefined]>;
};

/** A storyboard: numbered frames in a grid, each with its picture and notes. */
export function storyboardHtml(input: {
  title: string;
  subtitle?: string;
  frames: readonly StoryboardFrame[];
  origin: string;
  /** Frame shape (the film's): wide 16:9, vertical 9:16, square. */
  shape?: 'wide' | 'vertical' | 'square';
  /** Plain text after the frames (a Cast's Character); left out when every text is empty. */
  textSection?: { heading: string; notes: Array<[string, string | undefined]> };
}): string {
  const ratio =
    input.shape === 'vertical' ? '9 / 16' : input.shape === 'square' ? '1 / 1' : '16 / 9';
  const css = `
    .grid { display: grid; grid-template-columns: repeat(${input.shape === 'vertical' ? 4 : 3}, 1fr); gap: 14px; }
    .frame { break-inside: avoid; border: 1px solid #ccc; border-radius: 6px; overflow: hidden; }
    .pic { aspect-ratio: ${ratio}; background: #eee; display: flex; align-items: center; justify-content: center; color: #888; font-size: 9pt; }
    .pic img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .pic.held { background: #f4f4f5; border-bottom: 1px dashed #999; color: #555; text-align: center; padding: 8px; }
    .body { padding: 6px 8px 8px; }
    .num { font-weight: 700; margin-right: 6px; }
    .heading { font-weight: 600; }
    dl { margin: 4px 0 0; font-size: 9pt; }
    dt { color: #666; font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; margin-top: 3px; }
    dd { margin: 0; }
    .text { margin-top: 18px; break-inside: avoid; }
    .text h2 { font-size: 13pt; margin: 0 0 4px; }
    .text dd { white-space: pre-wrap; font-size: 10pt; }
  `;
  const textNotes = (input.textSection?.notes ?? [])
    .filter(([, text]) => text?.trim())
    .map(([label, text]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text!.trim())}</dd>`)
    .join('');
  const textSection =
    input.textSection && textNotes
      ? `<section class="text"><h2>${escapeHtml(input.textSection.heading)}</h2><dl>${textNotes}</dl></section>`
      : '';
  const frames = input.frames
    .map(frame => {
      const src = frame.held ? '' : absoluteUrl(frame.image, input.origin);
      const notes = frame.notes
        .filter(([, text]) => text?.trim())
        .map(([label, text]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text!.trim())}</dd>`)
        .join('');
      return `<article class="frame"><div class="pic${frame.held ? ' held' : ''}"${
        frame.held ? ' data-held="1"' : ''
      }>${
        frame.held
          ? escapeHtml(HELD_PICTURE_TILE)
          : src
            ? `<img src="${escapeHtml(src)}" alt="">`
            : 'No still yet'
      }</div><div class="body"><span class="num">${escapeHtml(frame.number)}</span><span class="heading">${escapeHtml(frame.heading)}</span>${
        notes ? `<dl>${notes}</dl>` : ''
      }</div></article>`;
    })
    .join('');
  return page(
    `${input.title} — storyboard`,
    css,
    `<header><h1>${escapeHtml(input.title)} — storyboard</h1><div class="meta">${escapeHtml(
      input.subtitle ?? ''
    )}<br>${input.frames.length} frame${input.frames.length === 1 ? '' : 's'}</div></header><section class="grid">${frames}</section>${textSection}`
  );
}

export type CallSheetRow = {
  number: string;
  /** When in the story (Morning, 9:00…). */
  when?: string;
  place?: string;
  /** Who is in it. */
  cast?: string;
  beat?: string;
  line?: string;
  outfit?: string;
  camera?: string;
  /** Done, waiting, failed… */
  status?: string;
  thumb?: string;
};

/** A call sheet: the day's shots as a table, one row each, with a thumbnail. */
export function callSheetHtml(input: {
  title: string;
  subtitle?: string;
  /** Header facts: Cast, mood, engine… */
  facts: Array<[string, string | undefined]>;
  rows: readonly CallSheetRow[];
  origin: string;
}): string {
  const css = `
    .facts { display: flex; flex-wrap: wrap; gap: 6px 24px; margin-bottom: 14px; font-size: 10pt; }
    .facts b { color: #555; font-weight: 600; margin-right: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
    th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; color: #555; border-bottom: 1.5px solid #111; padding: 4px 6px; }
    td { border-bottom: 1px solid #ddd; padding: 6px; vertical-align: top; }
    tr { break-inside: avoid; }
    td.n { font-weight: 700; width: 2.5em; }
    td.t img { width: 72px; height: 48px; object-fit: cover; border-radius: 3px; display: block; background: #eee; }
    .line { font-style: italic; }
  `;
  const cell = (value?: string, cls = '') =>
    `<td${cls ? ` class="${cls}"` : ''}>${escapeHtml(value?.trim() ?? '')}</td>`;
  const rows = input.rows
    .map(row => {
      const src = absoluteUrl(row.thumb, input.origin);
      return `<tr>${cell(row.number, 'n')}<td class="t">${src ? `<img src="${escapeHtml(src)}" alt="">` : ''}</td>${cell(row.when)}${cell(row.place)}${cell(row.cast)}<td>${escapeHtml(row.beat?.trim() ?? '')}${
        row.line?.trim() ? `<div class="line">“${escapeHtml(row.line.trim())}”</div>` : ''
      }</td>${cell(row.outfit)}${cell(row.camera)}${cell(row.status)}</tr>`;
    })
    .join('');
  const facts = input.facts
    .filter(([, value]) => value?.trim())
    .map(([label, value]) => `<span><b>${escapeHtml(label)}</b>${escapeHtml(value!.trim())}</span>`)
    .join('');
  return page(
    `${input.title} — call sheet`,
    css,
    `<header><h1>${escapeHtml(input.title)} — call sheet</h1><div class="meta">${escapeHtml(
      input.subtitle ?? ''
    )}</div></header>${facts ? `<div class="facts">${facts}</div>` : ''}<table><thead><tr><th>#</th><th></th><th>When</th><th>Where</th><th>Who</th><th>What happens</th><th>Wearing</th><th>Camera</th><th>State</th></tr></thead><tbody>${rows}</tbody></table>`
  );
}

/** A screenplay block: a scene heading, action, a character's line (with an optional parenthetical). */
export type ScriptBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'action'; text: string }
  | { kind: 'dialogue'; character: string; text: string; parenthetical?: string }
  | { kind: 'transition'; text: string };

/** A script in screenplay layout (Courier, the usual indents), for print / PDF. */
export function scriptHtml(input: {
  title: string;
  author?: string;
  blocks: readonly ScriptBlock[];
}): string {
  const css = `
    main { max-width: 8.5in; font: 12pt/1.25 "Courier Prime", "Courier New", Courier, monospace; }
    .title { text-align: center; margin: 2in 0 1in; break-after: page; }
    .title h1 { font: inherit; font-weight: 700; text-transform: uppercase; margin-bottom: 1em; }
    .heading { font-weight: 700; text-transform: uppercase; margin: 1.5em 0 0.6em; }
    .action { margin: 0 0 1em; white-space: pre-wrap; }
    .dialogue { margin: 0 0 1em 1.5in; width: 3.5in; }
    .character { margin-left: 1in; text-transform: uppercase; }
    .paren { margin-left: 0.5in; }
    .transition { text-align: right; text-transform: uppercase; margin: 1em 0; }
    @media print { main { max-width: none; } @page { margin: 1in 1in 1in 1.5in; } }
  `;
  const blocks = input.blocks
    .map(block => {
      if (block.kind === 'heading') return `<p class="heading">${escapeHtml(block.text)}</p>`;
      if (block.kind === 'action') return `<p class="action">${escapeHtml(block.text)}</p>`;
      if (block.kind === 'transition') return `<p class="transition">${escapeHtml(block.text)}</p>`;
      return `<div class="dialogue"><div class="character">${escapeHtml(block.character)}</div>${
        block.parenthetical ? `<div class="paren">(${escapeHtml(block.parenthetical)})</div>` : ''
      }<div>${escapeHtml(block.text)}</div></div>`;
    })
    .join('');
  return page(
    `${input.title} — script`,
    css,
    `<section class="title"><h1>${escapeHtml(input.title)}</h1>${
      input.author ? `<p>Written by<br>${escapeHtml(input.author)}</p>` : ''
    }</section>${blocks}`
  );
}

/**
 * The same script in Fountain (plain-text screenplay markup) — opens in Highland, Fade In,
 * WriterSolo, Final Draft (import) and the like.
 */
export function scriptFountain(input: {
  title: string;
  author?: string;
  blocks: readonly ScriptBlock[];
}): string {
  const head = [`Title: ${input.title}`, ...(input.author ? [`Author: ${input.author}`] : []), ''];
  const body = input.blocks.map(block => {
    if (block.kind === 'heading') {
      // A forced heading (".") when it doesn't start INT. / EXT.
      const text = block.text.toUpperCase();
      return `${/^(INT|EXT|EST|INT\.\/EXT|I\/E)[ .]/.test(text) ? '' : '.'}${text}\n`;
    }
    if (block.kind === 'action') return `${block.text}\n`;
    if (block.kind === 'transition') return `> ${block.text.toUpperCase()}\n`;
    return `${block.character.toUpperCase()}\n${block.parenthetical ? `(${block.parenthetical})\n` : ''}${block.text}\n`;
  });
  return `${head.join('\n')}\n${body.join('\n')}`;
}

/** A sheet of tables: a title, facts, then sections each a heading and a table (or a list). */
export function tableSheetHtml(input: {
  title: string;
  subtitle?: string;
  facts?: Array<[string, string | undefined]>;
  sections: ReadonlyArray<{
    heading: string;
    /** A note under the heading (what to do, why it matters). */
    note?: string;
    columns: readonly string[];
    rows: ReadonlyArray<ReadonlyArray<string | undefined>>;
    /** Shown instead of an empty table. */
    empty?: string;
  }>;
}): string {
  const css = `
    .facts { display: flex; flex-wrap: wrap; gap: 6px 24px; margin-bottom: 14px; font-size: 10pt; }
    .facts b { color: #555; font-weight: 600; margin-right: 4px; }
    h2 { font-size: 12.5pt; margin: 22px 0 4px; }
    .note { color: #555; font-size: 9.5pt; margin: 0 0 6px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
    th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; color: #555; border-bottom: 1.5px solid #111; padding: 4px 6px; }
    td { border-bottom: 1px solid #ddd; padding: 5px 6px; vertical-align: top; }
    tr { break-inside: avoid; }
    .empty { color: #666; font-style: italic; }
  `;
  const facts = (input.facts ?? [])
    .filter(([, value]) => value?.trim())
    .map(([label, value]) => `<span><b>${escapeHtml(label)}</b>${escapeHtml(value!.trim())}</span>`)
    .join('');
  const sections = input.sections
    .map(section => {
      const body = section.rows.length
        ? `<table><thead><tr>${section.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${section.rows
            .map(
              row =>
                `<tr>${row.map(cell => `<td>${escapeHtml(cell?.trim() ?? '')}</td>`).join('')}</tr>`
            )
            .join('')}</tbody></table>`
        : `<p class="empty">${escapeHtml(section.empty ?? 'Nothing.')}</p>`;
      return `<h2>${escapeHtml(section.heading)}</h2>${
        section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ''
      }${body}`;
    })
    .join('');
  return page(
    input.title,
    css,
    `<header><h1>${escapeHtml(input.title)}</h1><div class="meta">${escapeHtml(
      input.subtitle ?? ''
    )}</div></header>${facts ? `<div class="facts">${facts}</div>` : ''}${sections}`
  );
}

/** One outfit in a wardrobe plan's cell: its picture (or a held tile), its name and where it is from. */
export type WardrobeSheetOutfit = {
  name: string;
  image?: string;
  held?: boolean;
  /** "worn by the Shots", "picked at the first take"… */
  tag?: string;
  /** "Scenes 3, 4" when the row's scenes don't all wear it. */
  scenes?: string;
};

/**
 * A script's wardrobe plan (Outfit brief item 2): one table per story day — a row per block
 * (Day, Evening; a scene each on Vacation), a column per person, each cell the outfit's picture,
 * name and where it comes from — then the day's scenes, the Shots that keep their own outfit and
 * the story days that disagree. A held picture is left out: a held tile stands in its place.
 */
export function wardrobePlanSheetHtml(input: {
  title: string;
  subtitle?: string;
  note?: string;
  people: readonly string[];
  days: ReadonlyArray<{
    day: number;
    rows: ReadonlyArray<{ label: string; cells: ReadonlyArray<readonly WardrobeSheetOutfit[]> }>;
    scenes: readonly string[];
  }>;
  ownOutfit: readonly string[];
  dayDisagrees: readonly string[];
  origin: string;
}): string {
  const css = `
    h2 { font-size: 12.5pt; margin: 22px 0 4px; }
    .note { color: #555; font-size: 9.5pt; margin: 0 0 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5pt; table-layout: fixed; }
    th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: .04em; color: #555; border-bottom: 1.5px solid #111; padding: 4px 6px; }
    td { border-bottom: 1px solid #ddd; padding: 6px; vertical-align: top; }
    td.block { width: 7em; font-weight: 600; }
    tr { break-inside: avoid; }
    .outfit { display: flex; gap: 8px; align-items: flex-start; margin-bottom: 6px; }
    .pic { width: 64px; height: 64px; flex: none; border-radius: 4px; background: #eee; overflow: hidden; display: flex; align-items: center; justify-content: center; font-size: 7.5pt; color: #666; text-align: center; }
    .pic img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .pic.held { background: #f4f4f5; border: 1px dashed #999; padding: 3px; }
    .tag, .scenes { color: #666; font-size: 8.5pt; }
    .chips { color: #444; font-size: 9pt; margin: 4px 0 0; }
    ul { margin: 4px 0 0; padding-left: 18px; }
  `;
  const outfit = (item: WardrobeSheetOutfit) => {
    const src = item.held ? '' : absoluteUrl(item.image, input.origin);
    const pic = item.held
      ? `<div class="pic held" data-held="1">${escapeHtml(HELD_PICTURE_TILE)}</div>`
      : `<div class="pic">${src ? `<img src="${escapeHtml(src)}" alt="">` : ''}</div>`;
    return `<div class="outfit">${pic}<div><div>${escapeHtml(item.name)}</div>${
      item.tag ? `<div class="tag">${escapeHtml(item.tag)}</div>` : ''
    }${item.scenes ? `<div class="scenes">${escapeHtml(item.scenes)}</div>` : ''}</div></div>`;
  };
  const days = input.days
    .map(
      day =>
        `<section class="day" data-day="${day.day}"><h2>Day ${day.day}</h2><table><thead><tr><th></th>${input.people
          .map(person => `<th>${escapeHtml(person)}</th>`)
          .join('')}</tr></thead><tbody>${day.rows
          .map(
            row =>
              `<tr><td class="block">${escapeHtml(row.label)}</td>${row.cells
                .map(cell => `<td>${cell.map(outfit).join('')}</td>`)
                .join('')}</tr>`
          )
          .join('')}</tbody></table>${
          day.scenes.length
            ? `<p class="chips">${day.scenes.map(scene => escapeHtml(scene)).join(' · ')}</p>`
            : ''
        }</section>`
    )
    .join('');
  const list = (heading: string, items: readonly string[]) =>
    items.length
      ? `<h2>${escapeHtml(heading)}</h2><ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '';
  return page(
    `${input.title} — wardrobe`,
    css,
    `<header><h1>${escapeHtml(input.title)} — wardrobe</h1><div class="meta">${escapeHtml(
      input.subtitle ?? ''
    )}</div></header>${input.note ? `<p class="note">${escapeHtml(input.note)}</p>` : ''}${days}${list(
      'Shots that keep their own outfit',
      input.ownOutfit
    )}${list('Story days that disagree', input.dayDisagrees)}`
  );
}

/**
 * A press kit: the poster, the title and a line about it, the story in brief, who is in it, a
 * page of stills and the credits — one page to print or save as PDF and send with the film.
 */
export function pressKitHtml(input: {
  title: string;
  /** One line about it (a logline), when there is one. */
  tagline?: string;
  poster?: string;
  /** The story in brief: scene by scene, or a synopsis as one entry. */
  story: readonly string[];
  cast: readonly string[];
  stills: readonly string[];
  credits?: readonly string[];
  /** Running time, shape, size: "1:42 · widescreen". */
  facts?: string;
  origin: string;
}): string {
  const css = `
    .top { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 24px; align-items: start; }
    .poster { width: 100%; border-radius: 6px; display: block; background: #eee; }
    .tagline { font-size: 13pt; font-style: italic; margin: 6px 0 14px; }
    h2 { font-size: 11pt; text-transform: uppercase; letter-spacing: .06em; color: #555; margin: 18px 0 6px; }
    ol { margin: 0; padding-left: 20px; }
    .stills { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .stills img { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 4px; background: #eee; }
    .credits { white-space: pre-line; text-align: center; }
    @media print { .stills { break-inside: avoid; } }
  `;
  const poster = absoluteUrl(input.poster, input.origin);
  const stills = input.stills
    .map(url => absoluteUrl(url, input.origin))
    .filter(Boolean)
    .slice(0, 9)
    .map(src => `<img src="${escapeHtml(src)}" alt="">`)
    .join('');
  const body = `<header><h1>${escapeHtml(input.title)}</h1><div class="meta">${escapeHtml(input.facts ?? '')}<br>Press kit</div></header>
  <section class="top">
    <div>${poster ? `<img class="poster" src="${escapeHtml(poster)}" alt="">` : ''}</div>
    <div>
      ${input.tagline ? `<p class="tagline">${escapeHtml(input.tagline)}</p>` : ''}
      ${input.story.length ? `<h2>The story</h2><ol>${input.story.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ol>` : ''}
      ${input.cast.length ? `<h2>Starring</h2><p>${input.cast.map(escapeHtml).join(' · ')}</p>` : ''}
    </div>
  </section>
  ${stills ? `<h2>Stills</h2><section class="stills">${stills}</section>` : ''}
  ${input.credits?.length ? `<h2>Credits</h2><p class="credits">${input.credits.map(escapeHtml).join('\n')}</p>` : ''}`;
  return page(`${input.title} — press kit`, css, body);
}
