/**
 * Checks a still's edit prompt for contradictions before it is queued — the kind of mistake that
 * only showed up as a bad render: a one-person still whose pose line talks about "the two
 * people" (she danced with a copy of herself), shoes ordered on a barefoot beat (loose feet and
 * heels in the foreground), a sentence about a third image when two are attached.
 *
 * Pure text rules: no model, no render. Used at queue time (a warning, never a block) and by the
 * tests that walk the planner's beats.
 */

import { sceneSurfaceConflicts } from '../scene/surface';

export type StillPromptIssueCode =
  | 'solo-mentions-two'
  | 'duo-says-alone'
  | 'image-not-attached'
  | 'shoes-on-barefoot'
  | 'shoes-in-water'
  | 'repeated-line'
  | 'outfit-two-sources'
  | 'template-leftover'
  | 'feet-out-of-frame'
  | 'spoken-words'
  | 'empty-slot'
  | 'scene-surface-mismatch';

export type StillPromptIssue = {
  code: StillPromptIssueCode;
  /** One plain sentence for the player. */
  message: string;
  /** The words that triggered it. */
  evidence: string;
};

export type StillPromptContext = {
  /** People the still is meant to show (the drawn guide's figures, or the planner's count). */
  people?: number;
  /** Images attached to the job (Image 1..N). Unknown: the image rule is skipped. */
  imageCount?: number;
  /**
   * The still's Setting, for the furniture check (a sofa named on a plaza, lying down on a
   * street). Day passes it on clothed stills; without it (adult stills, whose beats own their
   * rooms; Story, whose writer names its own places) the check is skipped. A corpus run can read
   * it back from the prompt with {@link settingInStillPrompt}.
   */
  setting?: string | null;
  /**
   * The shot's framing, when it has one (a script shot's camera): a close-up or a medium leaves
   * the feet out of frame, so a line that orders shoes "on both feet" or asks for "both legs"
   * pulls the shot wide (2026-11-11: a run's head shots came back as wides of the kitchen).
   */
  framing?: 'full' | 'knees' | 'waist' | 'head' | null;
};

const SOLO_DECLARED_RE =
  /\bOne (?:wo)?man alone\b|\bexactly one person\b|\bonly one person\b|\bSOLO(?: LOCK)?\b/;
const DUO_DECLARED_RE = /\bTWO PEOPLE\b|\bTwo people\b|\bwith (?:her|his) partner\b/;
/** Wording that only makes sense with two people in frame. */
const TWO_PEOPLE_RE =
  /\bthe two people\b|\bTWO PEOPLE\b|\bboth people\b|\beach other\b|\bone another\b|\bside by side\b|\btheir hands\b|\bthe two of them\b/i;
/** The pair said outright: the layout or recipe is wrong, not the words — left for the notice. */
const PAIR_NAMED_RE = /\b(?:the two people|TWO PEOPLE|both people|the two of them)\b/i;
/** "no second person", "nobody else", "never two people" are guards, not contradictions. */
const NEGATED_BEFORE_RE = /\b(?:no|not|never|without|nobody|avoid|do not show)\b[^.;\n]{0,40}$/i;

const FOOTWEAR_LINE_RE =
  /FOOTWEAR \(mandatory\):[^\n]*|\bon (?:her|his) feet (?:she|he) wears[^.\n]*/i;
const BAREFOOT_RE = /\bbarefoot\b|\bbare feet\b|\bshoes? (?:kicked )?off\b/i;
/** The dressed plate's own shoes, kept by the outfit line. */
const KEEP_PLATE_SHOES_RE =
  /\b(?:the outfit and (?:the )?shoes (?:she|he) (?:has on|wears) in (?:Image 1|the reference photo)|the exact outfit and shoes (?:she|he) wears in the reference photo)\b/i;
// "swimming pool", "swimming costume" and "wading pool" are places and things, not swimming.
const WATER_SCENE_RE =
  /\b(?:swims\b|swimming\b(?! (?:pool|costume|trunks|suit|cap|goggles|lesson))|float(?:s|ing)? on (?:her|his) back\b|underwater\b(?! lights?)|wading\b(?! pool)|treading water\b)/i;

/** The Setting as the prompt states it (Day briefs and recipes, Story). */
const SETTING_IN_PROMPT_RES: readonly RegExp[] = [
  /\bSCENE: (?:she|he|they) (?:is|are) in (?:the |a |an )?([^\n]+?) — show that place/,
  /\bSETTING \([^)]*\): ([^\n]+?) — put them/,
  /\bPlace: ([^\n]+?)\.(?= |$)/m,
  /\bRoom: ([^\n]+?)\.(?= |$)/m,
];

export function settingInStillPrompt(prompt: string): string | null {
  for (const re of SETTING_IN_PROMPT_RES) {
    const found = re.exec(prompt)?.[1]?.trim();
    if (found) return found;
  }
  return null;
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };

function firstUnnegated(text: string, pattern: RegExp): string | null {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 60), match.index ?? 0);
    if (!NEGATED_BEFORE_RE.test(before)) return match[0];
  }
  return null;
}

/** Highest image number the text refers to ("Image 3", "the third image"). */
export function highestImageReference(prompt: string): number {
  let highest = 0;
  for (const match of prompt.matchAll(/\bImage (\d)\b/g)) {
    highest = Math.max(highest, Number(match[1]));
  }
  for (const match of prompt.matchAll(/\b(first|second|third|fourth|fifth) image\b/gi)) {
    highest = Math.max(highest, ORDINALS[match[1]!.toLowerCase()] ?? 0);
  }
  return highest;
}

/** A line quoted as said in a beat (day/script-shots.ts): `Rob says: “…”`. */
// The speaker as a script shot names them: "Rob", "Rob Hale", and a part — "Elderly man" got past
// a capitalised-only second word and was sent with its line (live 2026-11-11).
const SPOKEN_LINE_RE = /([A-Z][\w'’.-]*(?: [\w'’.-]+)?) says: [“"][^”"\n]*[”"] ?/;

export function auditStillPrompt(
  prompt: string | null | undefined,
  context: StillPromptContext = {}
): StillPromptIssue[] {
  const text = String(prompt ?? '');
  if (!text.trim()) return [];
  const issues: StillPromptIssue[] = [];
  const add = (code: StillPromptIssueCode, message: string, evidence: string) => {
    if (!issues.some(issue => issue.code === code)) {
      issues.push({ code, message, evidence: evidence.replace(/\s+/g, ' ').trim().slice(0, 120) });
    }
  };

  // The planner's count wins over wording: "a couple of cocktails", "waving to her partner"
  // on a one-figure still are not a second person.
  const duoDeclared =
    typeof context.people === 'number' ? context.people >= 2 : DUO_DECLARED_RE.test(text);
  const soloDeclared = !duoDeclared && (SOLO_DECLARED_RE.test(text) || context.people === 1);

  if (soloDeclared) {
    const two = firstUnnegated(text, TWO_PEOPLE_RE);
    if (two) {
      add(
        'solo-mentions-two',
        'A one-person still describes two people — it may render her twice.',
        two
      );
    }
  }
  if (duoDeclared) {
    const alone = firstUnnegated(text, /\bone (?:wo)?man alone\b/i);
    if (alone) {
      add('duo-says-alone', 'A two-person still also says the lead is alone.', alone);
    }
  }

  if (typeof context.imageCount === 'number' && context.imageCount > 0) {
    const highest = highestImageReference(text);
    if (highest > context.imageCount) {
      add(
        'image-not-attached',
        `The prompt refers to image ${highest}, but ${context.imageCount} ${
          context.imageCount === 1 ? 'image is' : 'images are'
        } attached.`,
        `Image ${highest}`
      );
    }
  }

  // Shoes are ordered by a FOOTWEAR line, or by the dressed plate's "the outfit and the shoes
  // she has on in Image 1" (a scene written "beneath her bare feet" got both).
  const footwearLine =
    FOOTWEAR_LINE_RE.exec(text)?.[0] ?? KEEP_PLATE_SHOES_RE.exec(text)?.[0] ?? '';
  const shoesOrdered = Boolean(footwearLine) && !BAREFOOT_RE.test(footwearLine);
  if (shoesOrdered) {
    const rest = text.replace(footwearLine, ' ');
    const barefoot = firstUnnegated(rest, BAREFOOT_RE);
    if (barefoot) {
      add('shoes-on-barefoot', 'Shoes are ordered on a barefoot scene.', barefoot);
    }
    const water = WATER_SCENE_RE.exec(rest)?.[0];
    if (water) {
      add('shoes-in-water', 'Shoes are ordered on a swimming scene.', water);
    }
  }

  for (const label of ['Pose: ', 'FOOTWEAR (mandatory):', 'OUTFIT (mandatory):', 'SCENE:']) {
    if (text.split(label).length - 1 > 1) {
      add('repeated-line', `The prompt has two "${label.trim()}" lines.`, label);
    }
  }

  const outfitSources = new Set(
    [
      ...text.matchAll(
        /\bwears (?:exactly )?the outfit[^.\n]{0,40}?\b(first|second|third) image\b/gi
      ),
    ].map(match => match[1]!.toLowerCase())
  );
  if (outfitSources.size > 1) {
    add(
      'outfit-two-sources',
      'The outfit is said to come from two different images.',
      [...outfitSources].join(' and ')
    );
  }

  // Furniture the Setting does not have, or lying down where nobody lies (scene-surface.ts).
  const setting = context.setting?.trim();
  if (setting) {
    const clash = sceneSurfaceConflicts(text, setting)[0];
    if (clash) {
      add(
        'scene-surface-mismatch',
        clash.kind === 'posture'
          ? 'The pose lies down in a place with nowhere to lie — it may paint a bed or sofa there.'
          : 'The pose names furniture the setting does not have — it may paint it there.',
        clash.evidence
      );
    }
  }

  if (context.framing === 'head' || context.framing === 'waist') {
    const feet =
      FOOTWEAR_LINE_RE.exec(text)?.[0] ?? /\bboth arms and both legs\b/i.exec(text)?.[0] ?? '';
    if (feet) {
      add(
        'feet-out-of-frame',
        'A close or medium shot orders shoes or legs — it may pull the shot wide.',
        feet
      );
    }
  }

  const spoken = SPOKEN_LINE_RE.exec(text)?.[0];
  if (spoken) {
    add(
      'spoken-words',
      'A spoken line is quoted in the prompt — the model may paint it as a caption or a sign.',
      spoken.trim()
    );
  }

  const leftover = /\{\{[^}]{1,40}\}\}|\[object Object\]|\bundefined\b|\bNaN\b/.exec(text)?.[0];
  if (leftover) {
    add('template-leftover', 'The prompt contains an unfilled placeholder.', leftover);
  }
  const empty =
    /\b(?:Place|Moment|Pose|SCENE|ACTION|OUTFIT \(mandatory\)|FOOTWEAR \(mandatory\)):[ \t]*(?:\.|$)/.exec(
      text
    )?.[0];
  if (empty) {
    add('empty-slot', 'A line in the prompt is empty.', empty);
  }

  return issues;
}

/**
 * Repair what can be repaired without guessing, so the still goes out right instead of with a
 * warning: shoes ordered where the scene rules them out (the footwear line goes), a two-person
 * still that also says she is alone (that phrase goes), a line that appears twice (the first
 * stays), a one-person still's "each other" or "side by side" (withoutPairWords). Everything
 * else — a one-person still naming "the two people", an image that is not attached — needs the
 * cause fixed and is left for the notice. Returns the prompt to queue, what
 * was repaired, and what is still wrong.
 */
export function repairStillPrompt(
  prompt: string,
  context: StillPromptContext = {}
): { prompt: string; repaired: StillPromptIssue[]; remaining: StillPromptIssue[] } {
  const issues = auditStillPrompt(prompt, context);
  if (issues.length === 0) return { prompt, repaired: [], remaining: [] };
  let next = prompt;
  const has = (code: StillPromptIssueCode) => issues.some(issue => issue.code === code);
  if (has('shoes-on-barefoot') || has('shoes-in-water')) {
    next = next
      .replace(/^[ \t]*FOOTWEAR \(mandatory\):[^\n]*\n?/gm, '')
      .replace(/\s*\b(?:On|on) (?:her|his) feet (?:she|he) wears[^.\n]*\./g, '')
      .replace(/\bthe outfit and the shoes shown in\b/g, 'the outfit shown in')
      // The dressed plate keeps its outfit, not its shoes, on a barefoot or swimming scene.
      .replace(
        /\bthe outfit and (?:the )?shoes ((?:she|he) (?:has on|wears) in)\b/g,
        'the outfit $1'
      )
      .replace(/\bthe exact outfit and shoes ((?:she|he) wears in)\b/g, 'the exact outfit $1');
  }
  if (has('feet-out-of-frame')) {
    next = next
      .replace(/^[ \t]*FOOTWEAR \(mandatory\):[^\n]*\n?/gm, '')
      .replace(/\btorso angle, both arms and both legs\b/g, 'torso angle and both arms');
  }
  if (has('spoken-words')) {
    // The words are heard, never drawn: "Rob says: “…”" → "Rob speaks." (2026-11-11: a live
    // Short painted its lines as captions and a bookshop sign).
    next = next
      .replace(new RegExp(SPOKEN_LINE_RE.source, 'g'), (_, name: string) => `${name} speaks. `)
      .replace(/ speaks\. +(?=\n|$)/g, ' speaks.');
  }
  if (has('solo-mentions-two')) {
    next = withoutPairWords(next, /\bOne man alone\b/.test(next) ? 'his' : 'her');
  }
  if (has('duo-says-alone')) {
    next = next
      .replace(/\bExplicit solo photo:\s*/gi, 'Explicit sex photo: ')
      .replace(/\bsolo photo:\s*/gi, '')
      .replace(/,\s*one (?:wo)?man alone(?=,|\.|;|$)/gi, '')
      .replace(/\bOne (?:wo)?man alone[.,]?\s*/g, '');
  }
  if (has('repeated-line')) {
    for (const label of ['Pose: ', 'FOOTWEAR (mandatory):', 'OUTFIT (mandatory):', 'SCENE:']) {
      let seen = false;
      next = next
        .split('\n')
        .filter(line => {
          if (!line.trimStart().startsWith(label)) return true;
          if (seen) return false;
          seen = true;
          return true;
        })
        .join('\n');
    }
  }
  const remaining = auditStillPrompt(next, context);
  const stillWrong = new Set(remaining.map(issue => issue.code));
  return {
    prompt: next,
    repaired: issues.filter(issue => !stillWrong.has(issue.code)),
    remaining,
  };
}

/**
 * A one-person still's words that pair her with someone, taken out: a clause about "each other" or
 * "one another" goes, "side by side" goes, "their hands" are hers. A card written "sitting across
 * from each other, hands around mugs" on a still of her alone drew her twice, facing herself
 * (live 2026-11-11, four stills). A sentence naming the pair outright is left as it is.
 */
function withoutPairWords(text: string, pronoun: 'her' | 'his'): string {
  return text.replace(/[^.!?\n]+/g, sentence => {
    if (PAIR_NAMED_RE.test(sentence) || !TWO_PEOPLE_RE.test(sentence)) return sentence;
    const lead = /^\s*/.exec(sentence)![0];
    const pieces = sentence.slice(lead.length).split(/(,\s*|;\s*|\s+—\s+|\s+then\s+)/);
    // A labelled line ("Moment: …", "POSE (most important): …") keeps its label.
    const label = /^(?:[A-Z][A-Za-z ()]{0,40}):\s*/.exec(pieces[0] ?? '')?.[0] ?? '';
    pieces[0] = (pieces[0] ?? '').slice(label.length);
    const kept: string[] = [];
    for (let index = 0; index < pieces.length; index += 2) {
      const clause = pieces[index]!.replace(/\s*\bside by side\b/gi, '').replace(
        /\btheir hands\b/gi,
        `${pronoun} hands`
      );
      const pair = /\b(?:each other|one another)\b/i.exec(clause);
      if (pair && !NEGATED_BEFORE_RE.test(clause.slice(0, pair.index))) continue;
      if (!clause.trim()) continue;
      kept.push(kept.length ? `${pieces[index - 1]}${clause}` : clause);
    }
    const body = kept.join('');
    // Nothing left of a labelled line: it stays as it was, for the notice (an empty Moment is worse).
    return body ? `${lead}${label}${body}` : label ? sentence : lead;
  });
}

/**
 * What the queue-time check did to a still's prompt, kept on the Day slot / Story beat so its
 * card can say so after the tray notice is gone. Replaced each time the still is queued.
 */
export type StillPromptCheck = {
  /** Plain sentences: what was wrong and got fixed before the still was sent. */
  repaired: string[];
  /** What is still wrong — the still was sent with it. */
  remaining: string[];
};

const PROMPT_CHECK_MAX_ITEMS = 8;
const PROMPT_CHECK_MAX_TEXT = 200;

function promptCheckMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    .map(entry => entry.trim().slice(0, PROMPT_CHECK_MAX_TEXT))
    .slice(0, PROMPT_CHECK_MAX_ITEMS);
}

/** The record for a `repairStillPrompt` result; undefined when the prompt was clean. */
export function stillPromptCheckRecord(result: {
  repaired: StillPromptIssue[];
  remaining: StillPromptIssue[];
}): StillPromptCheck | undefined {
  return normalizeStillPromptCheck({
    repaired: result.repaired.map(issue => issue.message),
    remaining: result.remaining.map(issue => issue.message),
  });
}

/** A stored record, tidied (saved settings / a restored story); undefined when empty or junk. */
export function normalizeStillPromptCheck(value: unknown): StillPromptCheck | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const repaired = promptCheckMessages(record.repaired);
  const remaining = promptCheckMessages(record.remaining);
  return repaired.length > 0 || remaining.length > 0 ? { repaired, remaining } : undefined;
}

/**
 * The card's one-line note: "Prompt check: fixed 1" (quiet) or "Prompt check: 1 problem"
 * (warning). Null when there is nothing to say.
 */
export function promptCheckSummary(
  check: StillPromptCheck | null | undefined
): { label: string; tone: 'muted' | 'warning' } | null {
  const fixed = check?.repaired.length ?? 0;
  const problems = check?.remaining.length ?? 0;
  if (fixed === 0 && problems === 0) return null;
  const parts = [
    problems > 0 ? `${problems} ${problems === 1 ? 'problem' : 'problems'}` : '',
    fixed > 0 ? `fixed ${fixed}` : '',
  ].filter(Boolean);
  return {
    label: `Prompt check: ${parts.join(', ')}`,
    tone: problems > 0 ? 'warning' : 'muted',
  };
}

/** One line for a notice: "Prompt check (afternoon): …; …". */
export function stillPromptIssuesLine(issues: StillPromptIssue[], label?: string): string {
  if (issues.length === 0) return '';
  const where = label?.trim() ? ` (${label.trim()})` : '';
  return `Prompt check${where}: ${issues.map(issue => issue.message).join(' ')}`;
}
