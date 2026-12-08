/**
 * Does this take need the adult check (adult-appearance-gate.ts)? One answer for every path that
 * makes or brings in a picture — the Short and Story pages, a Scene run on the server, the
 * autopilot's run, a scheduled batch, a Gallery requeue or variation, the Generate page, ComfyUI
 * history import / claim, uploads, Cast transfer (2026-12-06).
 *
 * Decided by what the picture is, never by a setting that says Everyday: the words actually sent
 * (the prompt, the graph's text inputs), the Adult generator as the target, an adult mood or
 * rating as played (Suggestive counts), an adult parent, or — for a picture whose words this app
 * cannot show (imported, uploaded, transferred) — not knowing. `pictureFlag` is the picture
 * check's read (nudity-classifier.ts, a small local classifier run once the picture has landed):
 * 'adult' or 'unknown' asks for the check, 'clean' adds nothing (it never overrides another
 * signal). No vision call is made here: a take that needs the check is marked pending and the gate
 * decides.
 *
 * Pure — shared by client and server.
 */

import { isAdultContentPrompt } from './adult-age-safeguard';
import {
  dayMoodNeedsAdultSafeguards,
  storyRatingNeedsAdultSafeguards,
} from './adult-appearance-gate';

/** The picture check's read (nudity-classifier.ts): 'unknown' needs the gate, as 'adult' does. */
export type AdultPictureFlag = 'adult' | 'clean' | 'unknown';

/** Why a take needs the check. */
export type AdultCheckSignal =
  /** The prompt sent is sexual, nude or otherwise adult (isAdultContentPrompt). */
  | 'prompt'
  /** A text input of the graph sent is. */
  | 'graph'
  /** Made by the Adult generator, or a batch targeting it. */
  | 'generator'
  /** An adult Short mood (Suggestive, Intimate, Raunchy) or Story rating, as played. */
  | 'mood'
  /** Made from a picture that carries an adult mark. */
  | 'parent'
  /** A picture classifier said adult, or could not say. */
  | 'picture'
  /** Brought in from outside with no words this app can show are not adult. */
  | 'unknown-source';

/** The Adult generator's tool id (gallery tool-href.ts) — also a scheduled batch's target. */
export const ADULT_GENERATOR_TOOL = 'nsfw-generator';

export type AdultCheckInput = {
  /** The positive prompt actually sent (or stored on the imported entry). */
  prompt?: string | null;
  /**
   * The source can't show its words: imported from ComfyUI history, uploaded, transferred.
   * With no prompt (or a placeholder) such a picture needs the check.
   */
  external?: boolean;
  /** The graph sent (API JSON, as a string or parsed): its text inputs are read too. */
  graph?: string | Record<string, unknown> | null;
  /** The tool it was made with (`nsfw-generator`: the Adult generator). */
  tool?: string | null;
  /** The render targets the Adult generator (a scheduled batch's `target`). */
  adultTarget?: boolean;
  /** A Short mood as played, or a Story rating. */
  mood?: string | null;
  /** The picture it was made from. Any adult mark on it — passed too — counts. */
  parent?: { adultCheck?: { state?: string } | null } | null;
  /** The picture check's read (nudity-classifier.ts), once the picture has landed. */
  pictureFlag?: AdultPictureFlag;
};

/** Text inputs of a ComfyUI graph worth reading for adult words (not seeds, sizes or names). */
const GRAPH_TEXT_KEY =
  /^(?:text|text_[a-z0-9_]+|prompt|positive|caption|string|value|t5xxl|clip_l)$/i;

/** The graph's text inputs joined, for the adult-word check. Never throws. */
export function adultGraphText(graph: AdultCheckInput['graph']): string {
  let parsed: unknown = graph;
  if (typeof graph === 'string') {
    if (!graph.trim()) return '';
    try {
      parsed = JSON.parse(graph);
    } catch {
      return '';
    }
  }
  if (!parsed || typeof parsed !== 'object') return '';
  const texts: string[] = [];
  for (const node of Object.values(parsed as Record<string, unknown>)) {
    const inputs = (node as { inputs?: unknown } | null)?.inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const [key, value] of Object.entries(inputs as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim() && GRAPH_TEXT_KEY.test(key)) {
        texts.push(value);
      }
    }
  }
  return texts.join('\n');
}

/** A prompt that is only a placeholder ("Host job 1a2b3c4d", "Imported …") says nothing. */
function knownWords(prompt: string | null | undefined): string {
  const text = prompt?.trim() ?? '';
  if (!text) return '';
  if (/^(?:host job|imported|upload(?:ed)?)\b/i.test(text) && text.length < 64) return '';
  return text;
}

/** An adult Short mood (Suggestive included) or Story rating. */
export function isAdultMoodSignal(mood: string | null | undefined): boolean {
  return dayMoodNeedsAdultSafeguards(mood) || storyRatingNeedsAdultSafeguards(mood);
}

/** Every reason this take needs the adult check; empty when none applies. */
export function adultCheckSignals(input: AdultCheckInput): AdultCheckSignal[] {
  const signals: AdultCheckSignal[] = [];
  const words = knownWords(input.prompt);
  if (isAdultContentPrompt(words)) signals.push('prompt');
  const graphText = input.graph ? adultGraphText(input.graph) : '';
  if (graphText && isAdultContentPrompt(graphText)) signals.push('graph');
  if (input.adultTarget === true || input.tool?.trim() === ADULT_GENERATOR_TOOL) {
    signals.push('generator');
  }
  if (isAdultMoodSignal(input.mood)) signals.push('mood');
  const parentState = input.parent?.adultCheck?.state;
  if (typeof parentState === 'string' && parentState) signals.push('parent');
  if (input.pictureFlag === 'adult' || input.pictureFlag === 'unknown') signals.push('picture');
  // From outside with nothing to read: it can't be shown not to be adult.
  if (input.external === true && !words && !graphText) signals.push('unknown-source');
  return signals;
}

export function adultCheckNeeded(input: AdultCheckInput): boolean {
  return adultCheckSignals(input).length > 0;
}

/** The longest prompt or graph text read for adult words (a page sends them; never trusted to clear). */
export const ADULT_WORDS_MAX_CHARS = 50_000;

/**
 * Do the words that made a picture have adult words — the explicit question's own ask, on adult-off
 * installs (explicit-check.ts)? The prompt sent and the graph's text inputs, by the rule above
 * (isAdultContentPrompt; a placeholder prompt says nothing) — or `graphText`, a graph's text
 * inputs already joined (adultGraphText) by a page that has the graph and the server doesn't.
 * Words can only add an ask, never take one away.
 */
export function adultWordsAsk(input: {
  prompt?: string | null;
  graph?: AdultCheckInput['graph'];
  graphText?: string | null;
}): boolean {
  const cap = (text: unknown) =>
    typeof text === 'string' ? text.slice(0, ADULT_WORDS_MAX_CHARS) : null;
  const signals = adultCheckSignals({
    prompt: cap(input.prompt),
    graph: input.graph ?? null,
  });
  if (signals.includes('prompt') || signals.includes('graph')) return true;
  const graphText = cap(input.graphText)?.trim();
  return Boolean(graphText) && isAdultContentPrompt(graphText!);
}

/** The reason line a pending mark carries ("adult words in the prompt", …). */
export function adultCheckSignalReason(signals: readonly AdultCheckSignal[]): string {
  const said: Record<AdultCheckSignal, string> = {
    prompt: 'adult words in the prompt',
    graph: 'adult words in the graph',
    generator: 'made by the Adult generator',
    mood: 'an adult mood',
    parent: 'made from an adult picture',
    picture: 'the picture read as adult',
    'unknown-source': 'brought in with no prompt to show it is not adult',
  };
  return `held for the adult check: ${signals.map(signal => said[signal]).join(', ')}`;
}
