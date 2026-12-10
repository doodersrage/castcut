/**
 * A Day slot's clip prompt from its direction — the plain words of what happens in the clip
 * (by default the slot's beat). Shared by Animate and the Animate sheet, so the sheet shows the
 * same prompt the queue sends, and a direction the player types is formatted the same way the
 * default is: the fixed intimate-clip template on adult moods (the LLM writer drifted there),
 * the still-clip template on clothed clips — whichever engine runs it (LTX-2.5 converts the
 * same prompt at queue time). Talking clips use their own prompt (talkingClipPrompt).
 */

import { adultAgeLineIn } from '../adult/adult-age-safeguard';
import { swapDayPromptGender } from './lead-gender';
import { buildDaySlotMotionSubject, isDayAdultMood, type DaySlot } from './planner';
import { buildIntimateClipPrompt } from '../play/intimate-clip-prompt';
import { RAPID_DUO_RECIPE_MARK } from '../prompt/recipe-mark';
import { buildStillClipPrompt, stillPromptPeople } from '../still/clip-prompt';

/**
 * A speaker as script-shots.ts names them (a Cast name or the script's cue, as written): "Jason",
 * "Matéo Ruiz", "Mary Anne Van Dyke", "V.o. Young Woman". Each word capitalised (or a name's
 * particle), so a sentence before it isn't taken in; a word before the last ends in a full stop
 * only inside it ("V.o."), so "She looks at Ted. Ted says" keeps the first sentence whole.
 */
const NAME_WORD = String.raw`\p{Lu}[\p{L}\p{M}'’-]*(?:(?:\.[\p{L}\p{M}]+)+\.?)?`;
const PARTICLE = String.raw`(?:van|von|de|del|der|da|di|du|la|le|bin|al)`;
const QUOTE_SPEAKER = String.raw`(?:${NAME_WORD}\s+(?:${PARTICLE}\s+)?){0,4}${NAME_WORD}`;
/**
 * Someone's line quoted in a shot's text, as script-shots.ts writes it (curly quotes only, so a
 * straight quote inside the line can't end it; nor can a curly-quoted phrase within it):
 * `Jason says: “…”`, and the full stop after it.
 */
const QUOTED_LINE_RE = new RegExp(
  String.raw`${QUOTE_SPEAKER} says: “(?:[^“”\n]|“[^“”\n]*”)*”\.?`,
  'gu'
);
/** Its "Jason is heard, not seen." (a voice off screen). */
const HEARD_NOT_SEEN_RE = new RegExp(String.raw`${QUOTE_SPEAKER} is heard, not seen\.`, 'gu');

/**
 * The shot's text without anyone's line in it. A clip with no line of its own is wordless (H3's
 * tail: "Nobody speaks in this shot"), but its beat carried the line of whoever speaks in it — a
 * voice off screen, someone not in the Cast, the lead's own line a name slip kept off `line` — and
 * the clip said it: 29 of 57 wordless MiniMax-H3 clips in the 2026-12-03 data were sent a quoted
 * line, and two of a run's five redos for talking said that very line (issue #114). Cut still finds
 * the line in the shot's caption (film/cut-lines.ts); what the people do stays.
 */
export function withoutQuotedLines(text: string): string {
  return text
    .replace(QUOTED_LINE_RE, ' ')
    .replace(HEARD_NOT_SEEN_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The slot with {@link withoutQuotedLines} shot text: what a clip with no line of its own reads. */
function wordlessSlot(slot: DaySlot): DaySlot {
  const hints = withoutQuotedLines(slot.sceneHints ?? '');
  return hints === (slot.sceneHints ?? '') ? slot : { ...slot, sceneHints: hints || undefined };
}

/** The direction Animate uses when the player gives none. */
export function defaultDayClipDirection(slot: DaySlot, characterName?: string): string {
  const quiet = wordlessSlot(slot);
  return quiet.sceneHints?.trim() || buildDaySlotMotionSubject(quiet, characterName);
}

export function buildDaySlotClipPrompt(input: {
  slot: DaySlot;
  /** What happens in the clip (unset / empty: the slot's beat). */
  direction?: string;
  characterName?: string;
  dayMood?: string | null;
  /** The still's own prompt (its people, ages, duo recipe). */
  stillPrompt?: string;
  /** A man lead: Day's text is written for a woman and is swapped. */
  manLead?: boolean;
  /** End pose words, when the clip lands on an end pose. */
  endPoseWords?: string;
  /** Clip length the prompt names (default 4; the Animate sheet's Length adds to it). */
  durationSec?: number;
  /** The still of a shot framed "head" came out wider: not told it is a close-up. */
  stillNotCloseUp?: boolean;
}): string {
  // The shot's text without anyone's quoted line; a direction the player typed stays as typed.
  const slot = wordlessSlot(input.slot);
  const durationSec = input.durationSec && input.durationSec > 0 ? input.durationSec : 4;
  const direction = input.direction?.trim() || '';
  const beat = direction || slot.sceneHints?.trim() || '';
  const stillPrompt = input.stillPrompt ?? '';
  if (isDayAdultMood(input.dayMood)) {
    const subject = input.manLead
      ? swapDayPromptGender(buildDaySlotMotionSubject(slot, input.characterName))
      : buildDaySlotMotionSubject(slot, input.characterName);
    const twoWomen = /\bher girlfriend has (?:the face from|her own face)/.test(stillPrompt);
    const twoMen = /\bhis boyfriend has (?:the face from|his own face)/.test(stillPrompt);
    let prompt = buildIntimateClipPrompt(beat || subject, durationSec, {
      twoWomen,
      twoMen,
      ageLine: adultAgeLineIn(stillPrompt),
    });
    if (input.manLead && !stillPrompt.includes(RAPID_DUO_RECIPE_MARK)) {
      prompt = swapDayPromptGender(prompt, { solo: true });
    }
    return prompt;
  }
  // A head-and-shoulders shot with no direction typed: only what a close-up holds. Its beat's
  // action ("Oriel pours the coffee") had MiniMax-H3 fly the camera to her hands or put a second
  // her behind her to do it (the flagship, 2026-11-15).
  const people = stillPromptPeople(stillPrompt);
  const closeUp =
    !direction && slot.poseCamera?.shot === 'head' && people <= 1 && !input.stillNotCloseUp;
  const who = input.characterName?.trim() || 'She';
  const closeBeat = `${who} in a close shot of her face and shoulders: she listens and reacts with small, natural expressions and head movements. Nothing else happens, nobody else appears and nothing is picked up, poured or carried.`;
  const clip = buildStillClipPrompt(
    closeUp ? closeBeat : beat || buildDaySlotMotionSubject(slot, input.characterName),
    {
      durationSec,
      people,
      ...(input.endPoseWords ? { endPoseWords: input.endPoseWords } : {}),
    }
  );
  return input.manLead ? swapDayPromptGender(clip) : clip;
}

/**
 * A script shot that is someone's reaction (script-shots.ts ends its text "Jason reacts."): who
 * reacts, else null. Its clip reacts without words — a smile, a laugh — out loud (the flagship,
 * 2026-11-16: muted, its made-up words left mouths going with no voice; told to react without
 * words, 5 of 6 laughed and none spoke).
 */
export function slotReactor(
  slot: Pick<DaySlot, 'sceneHints' | 'line' | 'partnerLine'>
): string | null {
  if (slot.line?.trim() || slot.partnerLine?.trim()) return null;
  const match = /(?:^|[.!?]\s+)([A-Z][\w'’-]*(?: [A-Z][\w'’-]*)?) reacts\.\s*$/.exec(
    slot.sceneHints?.trim() ?? ''
  );
  return match?.[1] ?? null;
}

/** How a reaction shot's clip reacts, out loud and without words (H3's sound line). */
export function reactionSoundLine(
  slot: Pick<DaySlot, 'sceneHints'>,
  reactor: string,
  who: 'She' | 'He'
): string {
  const he = who === 'He' ? 'he' : 'she';
  const laughs = /\blaugh/i.test(slot.sceneHints ?? '');
  return laughs
    ? `${reactor} reacts without words: real, happy laughter — no words at all.`
    : `${reactor} reacts without words: ${he} smiles and gives a short, quiet laugh — a laugh and a breath are the only sounds ${he} makes, never a word.`;
}
