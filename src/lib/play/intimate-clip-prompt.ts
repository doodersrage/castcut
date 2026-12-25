import { parseIntimateLayout, type IntimateLayout } from '../day/pose-guide';
import { twoMenBeat, twoWomenBeat } from './rapid-duo-recipe';
import { adultAgeLine, neutralizeYouthWords } from '../adult/adult-age-safeguard';

/**
 * Animate prompt for an Intimate / Raunchy Day still (WAN I2V). The LLM clip writer asked for
 * camera drifts and dolly pushes, carried the gag ("when the chair tips back", "partner's laughter
 * echoes") into the motion, and wrote "passionate embrace" for sex — clips turned the rider around,
 * dropped the partner out of frame, pushed the camera into a crop and grew laughs into cackles.
 * This keeps the first frame: locked camera, one steady motion for the pose, calm faces.
 */
const CLIP_GARMENT_RE =
  /\b(?:corset|bodice|garter(?:\s+belt|\s+strap)?s?|stockings|thigh[- ]?highs?|chemise|lingerie|bra|panties|thong|bodysuit|teddy|gown|nightgown|dress|skirt|shorts|jeans|trousers|pants|shirt|blouse|robe|heels|boots)\b/i;

/**
 * Drop clauses mentioning garments from a clip beat when the rendered still is completely nude,
 * so the video model does not hallucinate clothing that was absent from frame 1.
 */
export function stripClipWardrobeMentions(text: string): string {
  const parts = text.split(/(\s*(?:,|;|—|–)\s*)/).filter(Boolean);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i] ?? '';
    if (!clause.trim() || CLIP_GARMENT_RE.test(clause)) continue;
    if (kept.length > 0 && parts[i - 1]) {
      kept.push(parts[i - 1]!);
    }
    kept.push(clause);
  }
  return kept
    .join('')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;—–.]+|[\s,;—–]+$/g, '')
    .trim();
}

/**
 * Whether a still was asked for nude, so its clip isn't given clothes the first frame doesn't have.
 * Only for a story with an adult rating: any other keeps its clothes in words, whatever its stills
 * say. A still that was asked to cover up counts as clothed.
 */
export function clipFromNudeStill(stillPrompt: string, adultStory: boolean): boolean {
  if (!adultStory || /\bImplied nudity only:/i.test(stillPrompt)) return false;
  return /(?<!\b(?:not|never|isn['’]t|aren['’]t)\s+)\b(?:completely nude|fully nude|zero fabric on (?:either|her|his) body|bare skin only|he is nude|her girlfriend is nude)\b/i.test(
    stillPrompt
  );
}

/** Extract the exact accessory-only phrase from a still prompt ("She keeps only X; he/her girlfriend is nude."). */
export function clipAccessoryFromStill(stillPrompt: string): {
  item: string;
  partner: 'he' | 'her girlfriend' | null;
} | null {
  const match = stillPrompt.match(
    /\bShe keeps only ([^;.]+?)(?:;\s*(he|her girlfriend) is nude)?\./i
  );
  if (!match?.[1]?.trim()) return null;
  const partnerRaw = match[2]?.toLowerCase();
  return {
    item: match[1].trim(),
    partner: partnerRaw === 'he' ? 'he' : partnerRaw === 'her girlfriend' ? 'her girlfriend' : null,
  };
}

export function buildIntimateClipPrompt(
  beat: string,
  durationSec = 4,
  options?: {
    twoWomen?: boolean;
    twoMen?: boolean;
    /**
     * The still's own age sentence (adult-age-safeguard.ts: adultAgeLineIn) — the clip names
     * the same ages. Without one, the mature default for the layout.
     */
    ageLine?: string | null;
    /** Frame 1 was rendered completely nude — strip stale garment clauses and keep it nude. */
    nude?: boolean;
    /** Frame 1 kept only this accessory on her while he is nude ("a gold garter belt"). */
    keepOnly?: string | null;
  }
): string {
  const twoWomen = options?.twoWomen === true;
  const twoMen = !twoWomen && options?.twoMen === true;
  const rawAct = stripLaughter(
    stripInterruption(
      neutralizeYouthWords(twoWomen ? twoWomenBeat(beat) : twoMen ? twoMenBeat(beat) : beat)
    )
  )
    .replace(/\bmid-doggy(?:[- ]?style)?\b/gi, 'mid-sex from behind')
    .replace(/\bdoggy(?:[- ]?style)?\b/gi, 'from behind')
    // Face-sit and 69 are drawn as seated oral — a Scene line naming them pulls the clip off it.
    .replace(
      /\b(?:sixty-?nine|69|face-?sit(?:ting)?(?:\s+a\s+partner)?|sitting\s+on\s+(?:his|her|their)\s+face)\b/gi,
      'oral sex'
    )
    // Scissors stills render as missionary (two men: kneeling) — don't ask the clip for scissoring.
    .replace(/\bscissor(?:ing|ed|s)?(?:\s+(?:position|pose|style))?\b/gi, 'making love');
  const keepOnly = options?.keepOnly?.trim() || null;
  // Do NOT strip dialogue/thoughts inside buildIntimateClipPrompt — Short's typed text must stay
  // unchanged; Story cleans its own beat before calling this helper.
  const act = options?.nude && !keepOnly ? stripClipWardrobeMentions(rawAct) || rawAct : rawAct;
  const layout = parseIntimateLayout(beat);
  const solo = layout === 'solo';
  const ageLine =
    options?.ageLine?.trim() ||
    adultAgeLine({ lead: { noun: twoMen ? 'man' : 'woman' }, people: solo ? 1 : 2 });
  return [
    `${durationSec}s clip, one continuous shot.`,
    `Scene: ${act}.`,
    // Every person's adult age, right after the scene (WAN runs at CFG 1: the positive says it).
    ageLine,
    `Motion: ${twoWomen ? twoWomenMotion(layout, beat) : twoMen ? twoMenMotion(layout, beat) : layoutMotion(layout, beat)}`,
    keepOnly
      ? twoWomen
        ? `She keeps only ${keepOnly}; her girlfriend is nude, as in the first frame.`
        : `She keeps only ${keepOnly}; he is nude, as in the first frame.`
      : options?.nude
        ? solo
          ? 'She stays completely nude as in the first frame.'
          : 'Both stay completely nude as in the first frame.'
        : '',
    solo
      ? 'Her body keeps the exact pose and position of the first frame the whole time — she does not turn around, stand up, or leave the frame.'
      : 'Both bodies keep the exact pose and position of the first frame the whole time — nobody turns around, stands up, slides away, or leaves the frame.',
    'Faces calm: eyes soft or half-closed, lips closed or softly parted — no laughing, no wide-open mouth.',
    'Camera: locked-off static tripod shot — no camera movement, no zoom, no push-in, framing stays as the first frame.',
    'Stable identity, consistent limb count, coherent hands, no extra people, no mirror doubles.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The gag stays in the still; as motion it turned bodies ("when the chair tips back"). */
function stripInterruption(beat: string): string {
  return beat
    .replace(
      /\s+(?:when|as|while)\s+(?:it|the|a|an|her|his|their|she|he|they)\b[^—,.]*(?=\s*—|,|\.|$)/gi,
      ''
    )
    .replace(/\s*—\s*/g, ' — ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Clips escalate any laugh into a wide-open cackle — drop it; the Faces line sets the mood. */
function stripLaughter(text: string): string {
  return text
    .replace(
      /,?\s*(?:both\s+(?:scramble|freeze)\s+)?(?:laughing|laughs?|mid-laugh)(?:\s+mid-(?:thrust|act|sex))?/gi,
      ''
    )
    .replace(/\s+(—|,)/g, ' $1')
    .replace(/(—|,)\s*(—|,)/g, '$1')
    .replace(/[\s,—]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * The wall still is from behind only when the beat says so or the wall is glass (the recipe's own
 * rule, rapid-duo-recipe.ts); otherwise she stands with her back to the wall, face to face.
 */
function wallFromBehind(beat: string): boolean {
  return /\b(?:partner\s+behind|from\s+behind|window|glass)\b/i.test(beat);
}

/**
 * Two women (Day Partner): the motion the still shows. Their recipes draw a hand between the
 * thighs (no strap-on) for spoon, prone, standing and wall, and seated oral for face-sit / 69.
 */
function twoWomenMotion(layout: IntimateLayout | null, beat: string): string {
  switch (layout) {
    case 'straddle':
    case 'reverse_straddle':
    case 'lap':
      return 'she rocks her hips slowly on her girlfriend in a small, steady rhythm; her girlfriend stays under her.';
    case 'missionary':
    case 'mating_press':
      return 'her girlfriend moves her hips slowly and steadily against her; she stays on her back.';
    case 'bent':
      return "her girlfriend's hand moves slowly between her thighs from behind; she stays bent in place.";
    case 'prone':
      return "her girlfriend's hand moves slowly between her thighs from behind; she stays face-down.";
    case 'standing':
      return "her girlfriend's hand moves slowly between her thighs from behind; both stay standing side by side.";
    case 'wall':
      return wallFromBehind(beat)
        ? "her girlfriend's hand moves slowly between her thighs from behind; she stays standing against the wall."
        : "her girlfriend's hand moves slowly between her thighs; both stay standing chest to chest, her back against the wall.";
    case 'spoon':
      return "slow, small movements of her girlfriend's hand between her thighs while both lie on their sides.";
    case 'oral':
    case 'facesit':
    case 'sixty_nine':
      // Face-sit and 69 are drawn as seated oral (Rapid cannot draw either).
      return 'slow, steady motion of the head at the hips; the other body stays still.';
    case 'scissors':
      // Rendered as their missionary recipe: side by side, her hand between her thighs.
      return "her girlfriend's hand moves slowly between her thighs; both stay lying side by side.";
    case 'lift':
      return 'her girlfriend holds her up and moves her hips slowly; her legs stay wrapped around her.';
    case 'afterglow':
      return 'they lie still and breathe slowly, a hand resting on skin — no thrusting, nobody sits up.';
    case 'undress':
      return 'hands move slowly over clothes and skin — nobody turns away.';
    default:
      return layoutMotion(layout, beat);
  }
}

/** Two men: the motion the still shows (their wall and scissors recipes differ from a couple's). */
function twoMenMotion(layout: IntimateLayout | null, beat: string): string {
  switch (layout) {
    case 'straddle':
    case 'reverse_straddle':
    case 'lap':
      return 'he rocks his hips slowly on his boyfriend in a small, steady rhythm; his boyfriend stays under him.';
    case 'missionary':
    case 'mating_press':
      return 'his boyfriend thrusts slowly and steadily; he stays on his back.';
    case 'bent':
    case 'standing':
    case 'wall':
      // Their standing / wall recipes both stand him bent forward, braced, partner behind.
      return 'his boyfriend thrusts slowly from behind in a small, steady rhythm; he stays bent forward, braced in place.';
    case 'prone':
      return 'his boyfriend thrusts slowly from behind in a small, steady rhythm; he stays face-down.';
    case 'spoon':
      return 'his boyfriend thrusts slowly from behind while both lie on their sides.';
    case 'oral':
    case 'facesit':
    case 'sixty_nine':
      return 'slow, steady motion of the head at the hips; the other body stays still.';
    case 'scissors':
    case 'kneeling':
      // Their scissors recipe kneels them face to face, stroking each other.
      return 'both stay kneeling upright face to face, chests together, hands moving slowly.';
    case 'lift':
      return 'his boyfriend holds him up and thrusts slowly; his legs stay wrapped around him.';
    case 'afterglow':
      return 'they lie still and breathe slowly, a hand resting on skin — no thrusting, nobody sits up.';
    case 'undress':
      return 'hands move slowly over clothes and skin — nobody turns away.';
    default:
      void beat;
      return 'slow, small, steady rhythmic motion of the hips; bodies stay in place.';
  }
}

function layoutMotion(layout: IntimateLayout | null, beat = ''): string {
  if (
    /\bacross\s+the\s+bed\s+edge\b|\bhips\s+at\s+the\s+edge.{0,60}\bstanding\s+on\s+the\s+floor\b/i.test(
      beat
    )
  ) {
    return 'he moves his hips slowly forward and back while standing on the floor at the bed edge, holding her hips steady as she lies on her back with knees bent.';
  }
  if (
    /\b(?:lying\s+on\s+their\s+sides?\s+facing\s+each\s+other|side\s+by\s+side,\s*facing)\b/i.test(
      beat
    )
  ) {
    return 'slow, gentle rocking together face to face on their sides, one leg resting over his hip, steady breathing.';
  }
  if (
    /\bon\s+the\s+(?:kitchen\s+|bathroom\s+|vanity\s+)?counter(?:\s+edge)?\b.{0,80}\b(?:wrapped\s+around|between\s+her\s+knees)\b/i.test(
      beat
    )
  ) {
    return 'he moves his hips gently forward and back while standing between her knees, holding her waist as she leans back on the counter.';
  }
  if (/\blap\b.{0,80}\bfacing\s+away\b|\breverse\s+lap\b/i.test(beat)) {
    return 'she moves her hips slowly up and down on his lap facing away, his hands holding her waist steady.';
  }
  if (/\blying\s+flat\s+on\s+his\s+stomach\s+between\s+her\s+legs\b/i.test(beat)) {
    return 'steady gentle oral motion between her thighs, his hands resting on her inner thighs while she breathes softly.';
  }
  if (/\blow\s+on\s+(?:her\s+)?elbows\s+and\s+knees\b|\bhips\s+raised\s+high\b/i.test(beat)) {
    return 'he thrusts smoothly and steadily from behind while she stays low on her elbows and knees with hips raised.';
  }
  if (/\bkneeling\s+naked\s+facing\s+a\s+mirror\b|\bmirror\s+kneel\b/i.test(beat)) {
    return 'slow, subtle swaying while kneeling before the mirror, her hand moving gently between her thighs.';
  }
  if (/\bone\s+foot\s+propped\s+up\s+on\s+the\s+edge\b/i.test(beat)) {
    return 'slow, subtle motion of her hand between her thighs while seated on the edge with one foot propped up.';
  }
  if (
    /\breclined\s+straddle\b|\bleaning\s+back\s+on\s+both\s+hands\s+braced\s+behind\s+her\b/i.test(
      beat
    )
  ) {
    return 'she rocks her hips slowly on top of him while leaning back on both hands, chest arched and steady.';
  }
  if (/\bchair\s+bent\b|\bgripping\s+the\s+backrest\s+of\s+a\s+wooden\s+chair\b/i.test(beat)) {
    return 'he thrusts smoothly from behind while she stays bent forward gripping the chair backrest steady.';
  }
  if (
    /\bcouch\s+kneel\b|\bkneeling\s+on\s+a\s+couch\s+seat\s+facing\s+the\s+backrest\b/i.test(beat)
  ) {
    return 'he moves his hips steadily from behind while she kneels facing the couch cushions with hands braced.';
  }
  if (/\bside\s+lifted\b|\bholding\s+her\s+top\s+leg\s+raised\s+over\s+his\s+hip\b/i.test(beat)) {
    return 'steady rhythmic motion as he kneels beside her hips holding her top leg raised over his hip.';
  }
  if (/\bshower\s+wall\b|\bstanding\s+wet\s+against\s+tiled\s+shower\s+walls\b/i.test(beat)) {
    return 'gentle standing motion against the tiled shower wall as warm water runs steadily over their skin.';
  }
  if (/\breverse\s+lean\b|\bhands\s+braced\s+forward\s+on\s+his\s+knees\b/i.test(beat)) {
    return 'she rocks her hips slowly facing away with both hands braced forward on his knees, back arched.';
  }
  if (/\bback\s+spread\b|\bknees\s+bent\s+wide\s+open\b/i.test(beat)) {
    return 'slow, gentle motion of her hand between her thighs while lying flat on her back with knees bent wide.';
  }
  if (/\bwall\s+arch\b|\bboth\s+palms\s+braced\s+high\s+on\s+it\b/i.test(beat)) {
    return 'subtle swaying of her hips and breathing while standing with both palms braced high on the wall.';
  }
  if (/\blegs\s+on\s+shoulders\b|\bkneel\s+bj\b|\bstand\s+bj\b|\blotus\b/i.test(beat)) {
    return 'slow, gentle rhythmic motion keeping the exact position and head placement of the first frame.';
  }
  if (
    /\bclose\s+missionary\b|\bdesk\s+back\b|\bcowgirl\s+chest\s+down\b|\bchair\s+straddle\b/i.test(
      beat
    )
  ) {
    return 'slow, steady rhythmic hip motion chest to chest, both bodies staying closely connected in frame.';
  }
  if (
    /\breverse\s+wall\b|\bstanding\s+leg\s+up\b|\bprone\s+spoon\b|\bcouch\s+edge\s+rear\b/i.test(
      beat
    )
  ) {
    return 'steady, gentle rhythmic motion from behind while both bodies hold the exact stance of the first frame.';
  }
  if (
    /\bsolo\s+squat\b|\bsolo\s+puppy\b|\bsolo\s+chair\s+recline\b|\bsolo\s+bath\s+edge\b/i.test(
      beat
    )
  ) {
    return 'slow, subtle motion of her hand between her thighs while holding the exact pose of the first frame.';
  }
  switch (layout) {
    case 'straddle':
    case 'reverse_straddle':
    case 'lap':
      return 'she rocks her hips slowly on him in a small, steady rhythm; he stays under her.';
    case 'missionary':
    case 'mating_press':
      return 'he thrusts slowly and steadily into her; she stays on her back under him.';
    case 'bent':
      return 'he thrusts slowly from behind in a small, steady rhythm, hands on her hips; she stays bent in place.';
    case 'prone':
      return 'he thrusts slowly from behind in a small, steady rhythm; she stays face-down under him.';
    case 'standing':
      return 'he moves his hips slowly against her in a small, steady rhythm; both stay standing, feet on the floor.';
    case 'wall':
      return wallFromBehind(beat)
        ? 'he thrusts slowly from behind in a small, steady rhythm; she stays standing facing the wall, feet on the floor.'
        : 'he moves his hips slowly against her in a small, steady rhythm; both stay standing chest to chest, her back against the wall, her raised knee at his hip.';
    case 'spoon':
      return 'slow, small hip thrusts from behind while both lie on their sides.';
    case 'oral':
      return 'slow, steady motion of the head at the hips; the other body stays still.';
    case 'sixty_nine':
    case 'facesit':
      // Drawn as seated oral (Rapid cannot draw a 69 or face-sitting): animate what is there.
      return 'slow, steady motion of the head at the hips; the other body stays still.';
    case 'scissors':
      // Rendered as seated scissoring for a couple (rapid-duo-recipe.ts).
      return 'both sit facing each other with legs interlocked, rocking their hips together in a small, steady rhythm.';
    case 'lift':
      return 'he holds her up and thrusts slowly; her legs stay wrapped around his waist.';
    case 'kneeling':
      return 'both stay on their knees and move their hips slowly together in a small rhythm.';
    case 'afterglow':
      return 'they lie still and breathe slowly, a hand resting on skin — no thrusting, nobody sits up.';
    case 'undress':
      return 'hands move slowly over clothes and skin, fabric shifting — nobody turns away.';
    case 'solo':
      return /\b(?:dildo|vibrator|wand\s+vibrator|magic\s*wand|rabbit\s+vibe|sex\s+toy|toy\s+play)\b/i.test(
        beat
      )
        ? 'her hands move the toy slowly and steadily in place; her body stays in place.'
        : 'her fingers move slowly and steadily between her thighs; her body stays in place.';
    case 'generic':
    default:
      return 'slow, small, steady rhythmic motion of the hips; bodies stay in place.';
  }
}
