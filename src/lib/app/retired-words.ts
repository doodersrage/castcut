/**
 * Old names the docs no longer use (docs/glossary.md): the owner chose Film for Play, Shot for the
 * Scene tool, "run" for a Scene run, Move director for the pose Director, Cut for the Cut step,
 * Phone view for the phone version, Film Director on the phone too, and Checks for the Settings
 * list once called Play checks. Only exact phrases that can mean nothing else are listed — bare
 * "Play" is also the name of a code layer (docs/architecture-boundaries.md), and "scene" is still
 * a part of a script.
 *
 * Checked over the docs only (scripts/check-docs-words.mts), not the app's own text, stored keys,
 * routes or anything sent to an LLM. History keeps its words: see RETIRED_WORDS_ALLOWED_FILES.
 */

export type RetiredWord = { pattern: RegExp; use: string };

export const RETIRED_WORDS: readonly RetiredWord[] = [
  { pattern: /\bPlay workspace\b/, use: 'Film workspace' },
  { pattern: /\bPlay hub\b/, use: 'the Film page' },
  { pattern: /\bPlay film\b/, use: 'Film (the Film loop, the Film guide)' },
  { pattern: /\bPlay nav\b/, use: "the sidebar's Film group" },
  { pattern: /\bPlay bottom bar\b/, use: 'Film bottom bar' },
  { pattern: /\bPlay chrome\b/, use: 'Film chrome' },
  { pattern: /\bPlay handoff\b/, use: 'Film handoff' },
  { pattern: /\bPlay happy path\b/, use: 'Film happy path' },
  { pattern: /\bWhen to use Play\b/, use: 'When to use Film' },
  { pattern: /\bScene runs?\b/, use: 'run' },
  { pattern: /\bScene nav\b/, use: "the sidebar's Film group" },
  { pattern: /\bpose Director\b/i, use: 'Move director' },
  // Film item 1: one name per page (the steps row, the desk dock and the phone dock agree).
  { pattern: /\bFilm hub\b/, use: 'the Film page' },
  { pattern: /\bMobile Studio\b/, use: 'Phone view' },
  { pattern: /\bCastcut (?:phone|Film)\b/, use: 'Phone view' },
  { pattern: /\bCreate & continue\b/, use: 'Create' },
  { pattern: /More → Director\b/, use: 'More → Film Director' },
  { pattern: /→ Look\b|\bLook →/, use: 'Cast → Outfit → Short → Cut (the Look step is retired)' },
  { pattern: /\bfilm campaign\b/i, use: 'film' },
  { pattern: /\bCut film →/, use: 'Open Cut → (only the encode button on Cut says Cut film)' },
  // App-wide 6, the owner's accepted names (2026-12-11): the Settings list is Checks.
  { pattern: /\bPlay[- ]checks?\b/, use: 'Checks (Settings → Overview → Checks)' },
  // Story's four choices are scenes (was beats); Short's action line and the Move director keep "beat".
  {
    pattern:
      /\b[Ss]tory beats?\b|\b[Pp]ick a beat\b|\b[Tt]ap a beat\b|(?<=\b[Rr]olls? )new beats\b|\bBeat picker\b/,
    use: 'Story scene (one of Story’s choices)',
  },
  // A card on Short is a moment (was slot).
  {
    pattern:
      /\b[Ss]lot sheet\b|\bEdit slot\b|\bthis slot only\b|\bSlot cards\b|\bslot before \/ after\b|\b[Dd]ay slots?\b|\bslot to slot\b|\b(?:[Ee]ach|[Ee]very|[Ss]econd) slot\b|\bthe slot['’]s\b|\bthe slot has\b/,
    use: 'moment (a card on Short): the moment sheet, Edit moment',
  },
  // The Cast's base picture is the plate; in an outfit, the dressed plate.
  {
    pattern:
      /(?<!full-)\b(?:[Ll]ook|Cast|[Bb]ody|[Cc]haracter|[Oo]utfit) plates?\b|\b[Ff]ace plates?\b/,
    use: 'plate (or dressed plate for one in an outfit; face crop for the face alone)',
  },
  // Cast's tab is the Character bible (was Bible).
  {
    pattern: /\*\*Bible\*\*|(?<!Character |Story )\bBible →|→ Bible\b/,
    use: 'Character bible (the Cast tab)',
  },
];

/**
 * Files that keep the old words on purpose: the changelog and release notes, dated run reports,
 * the archive, and the glossary itself (it lists each old name beside the new one).
 */
export const RETIRED_WORDS_ALLOWED_FILES: readonly RegExp[] = [
  /^CHANGELOG\.md$/,
  /^docs\/glossary\.md$/,
  /^docs\/archive\//,
  /^docs\/performance\//,
  /^docs\/consistency-report\.md$/,
  /(^|\/)release-notes[^/]*\.md$/,
];

/** The docs the check reads: Markdown under docs/, and the README. */
export function retiredWordsChecksFile(file: string): boolean {
  if (!/\.md$/i.test(file)) return false;
  if (file !== 'README.md' && !file.startsWith('docs/')) return false;
  return !RETIRED_WORDS_ALLOWED_FILES.some(pattern => pattern.test(file));
}

export type RetiredWordHit = { line: number; found: string; use: string };

/** Each old name in a text, by line (1-based). */
export function findRetiredWords(text: string): RetiredWordHit[] {
  const hits: RetiredWordHit[] = [];
  text.split('\n').forEach((line, index) => {
    for (const word of RETIRED_WORDS) {
      const match = word.pattern.exec(line);
      if (match) hits.push({ line: index + 1, found: match[0], use: word.use });
    }
  });
  return hits;
}
