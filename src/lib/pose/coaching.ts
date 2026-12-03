/**
 * Pose coaching: words for what the Image 3 guide draws, and what a still got wrong.
 *
 * Edit reads both the skeleton and the prompt. For layouts it keeps missing, saying the key
 * joints in words ("one hand stirring a pot, head tilted down to it") often lands the pose
 * where the skeleton alone didn't — so the cue is added after a pose miss, and always for
 * layouts with a poor record, before the guide gives up and draws a plainer pose.
 *
 * Pure; no browser or ComfyUI.
 */

import { CROSS_STRETCH_ARMS } from '@/lib/pose/stretch-words';
import type { NormalizedBody } from '@/lib/pose/library';
import { DAY_CLOTHED_RECIPE_MARK } from '@/lib/prompt/recipe-mark';
import { danceMoveWords } from '@/lib/pose/dance-move';

/** Body-part description per layout — what must be true of the joints, not the scene. */
export const POSE_LAYOUT_CUES: Record<string, string> = {
  // Everyday
  phone: 'one hand holds a phone up near the face, elbow bent, eyes on the screen',
  drink: 'one hand holds a cup or glass at chest height, elbow bent close to the body',
  read: 'both hands hold a book or page open at chest height, head tilted down reading',
  carry: 'one arm hangs straight down holding a bag or strap, shoulders level',
  wave: 'one arm raised high with an open palm, the other arm relaxed at the side',
  point: 'one arm extended straight out pointing into the distance, head turned the same way',
  pockets: 'both hands tucked into pockets, elbows slightly out, relaxed shoulders',
  cross_arms: 'both forearms folded across the chest, hands tucked at the elbows',
  hands_hips: 'both hands on the hips, elbows bent out to the sides',
  hair_touch: 'one hand raised touching the hair behind the ear, elbow up and out',
  shrug: 'both palms turned up at waist height, shoulders raised',
  look_back: 'body turned away, head and shoulders twisted back over one shoulder to look behind',
  stretch_one: 'one arm stretched high overhead, the other arm low by the side, back long',
  stretch_cross: CROSS_STRETCH_ARMS,
  stretch: 'both arms stretched high overhead, back long, up on the balls of the feet',
  lean_wall: 'one shoulder and hip leaning against a wall, one foot crossed over the other',
  rail: 'both forearms resting on a rail in front, upper body leaning forward onto it',
  foot_up: 'one foot raised up onto a step or bench, knee bent high, the other leg straight',
  bend_pick: 'bent forward at the hips, one arm reaching down toward the ground',
  stairs: 'mid-step on stairs, one foot a step higher than the other, knee bent',
  climb: 'climbing: one arm reaching up for a hold, one knee raised high',
  sit_floor: 'sitting on the floor cross-legged, knees wide apart, hands resting on the knees',
  lounge_elbows: 'lying back propped up on both elbows, legs stretched out in front',
  lie_front: 'lying on the stomach, propped on the forearms, lower legs raised behind',
  lie_side: 'lying on one side, head propped on one hand, top knee bent forward',
  perch_edge: 'sitting on a high edge, legs dangling down, hands on the edge beside the hips',
  hands_behind_head: 'both hands clasped behind the head, elbows wide open to the sides',
  arms_up: 'both arms thrown straight up above the head in a V',
  selfie: 'one arm extended up and out holding a phone toward the face, looking at it',
  photograph: 'both hands hold a camera up to one eye, elbows raised',
  cook: 'standing at a counter or stove, one hand stirring or chopping in front, head tilted down to it',
  laptop:
    'seated with both hands on a laptop keyboard in front, forearms forward, eyes on the screen',
  eat: 'one hand brings food or a fork up to the mouth, elbow bent',
  // Two people
  hug: 'the two people face each other, arms wrapped around each other, chests close',
  dance: 'the two people face each other, one hand joined and held out, the other at the waist',
  fight: 'both in a sparring stance facing each other, fists raised, knees bent',
  hold_hands: 'side by side, the inner hands joined between them, both walking the same way',
  piggyback:
    'one person carries the other on their back, arms around the shoulders, legs at the hips',
  high_five: 'facing each other, each with one arm raised so the palms meet above head height',
  toast: 'facing each other, each raising a glass so the glasses meet in the middle',
  head_shoulder: "side by side, one person's head resting on the other's shoulder",
  selfie_duo:
    'side by side with heads close, the lead holds a phone out at arm length toward both faces',
  // Sport
  sport_sprint:
    'mid-sprint: one knee driven high, opposite arm swung forward, body leaning forward',
  sport_yoga_warrior:
    'warrior pose: feet wide, front knee bent over the ankle, both arms straight out',
  sport_yoga_dog:
    'downward dog: hands and feet on the mat, hips pushed up high, body in an upside-down V',
  sport_cycle:
    'on a bike: leaning forward to the handlebars, one knee up and one leg extended on the pedals',
  sport_swing:
    'golf swing follow-through: arms high over the lead shoulder, torso rotated, back heel up',
  sport_serve:
    'tennis serve: racket arm reaching straight up overhead, other arm pointing up, back arched',
  sport_forehand:
    'forehand: racket arm swung across the body at waist height, torso rotated, knees bent',
  sport_jump_shot: 'jump shot: both feet off the ground, ball held above the head in both hands',
  sport_kick: 'kicking: kicking leg swung forward high, arms out for balance, standing leg planted',
  sport_throw:
    'throwing: throwing arm cocked back behind the head, other arm pointing forward, long stride',
  sport_lunge:
    'deep lunge: front knee bent at ninety degrees, back knee near the ground, torso upright',
  sport_handstand: 'handstand: upside down on straight arms, legs straight up together',
  sport_pitch: 'pitching: throwing arm high behind, front knee lifted, torso turned sideways',
  sport_stick:
    'stick handling: bent low at the knees and hips, both hands on the stick near the ground',
  sport_block: 'blocking: both arms raised straight up at the net, up on the toes',
  sport_hurdle:
    'clearing a hurdle: lead leg straight out in front, trail leg bent out to the side, body leaning forward',
  sport_slide:
    'sliding: one leg extended forward along the ground, the other bent under, one arm raised',
  sport_dunk: 'dunk: in the air with one arm reaching up high above the rim, knees bent under',
  sport_ski: 'skiing: knees bent, hips low, both poles angled back, leaning forward down the slope',
  sport_putt:
    'putting: bent over at the hips, both hands together on the putter down between the feet',
  sport_overhead: 'overhead smash: racket arm reaching high above the head, other arm pointing up',
  sport_swim: 'swimming: body horizontal, one arm reaching forward over the water, face down',
  sport_spike: 'spiking: in the air, hitting arm cocked high behind the head, other arm forward',
  sport_box: 'boxing: fists up guarding the chin, one arm extended in a punch, knees bent',
  sport_surf: 'surfing: crouched sideways on the board, knees bent, arms out wide for balance',
  sport_squat: 'barbell squat: bar across the upper back, hips down level with the knees, chest up',
  sport_deadlift:
    'deadlift: bent at the hips with a flat back, both hands gripping the bar near the shins',
  sport_pushup: 'push-up: body in a straight horizontal line on straight arms and toes',
  sport_plank: 'plank: body straight and horizontal, resting on the forearms and toes',
  sport_pullup:
    'pull-up: hanging from a bar overhead with both hands, chin at the bar, feet off the ground',
  sport_skate: 'skateboarding: sideways on the board, knees bent, arms out for balance',
};

/** Words for a layout's key joints, or null for layouts without one (plain postures, sex). */
export function poseLayoutCue(layout: string | null | undefined): string | null {
  const key = layout?.trim();
  return key ? (POSE_LAYOUT_CUES[key] ?? null) : null;
}

/**
 * Sport layouts whose cue goes right after the sport brief's opening ACTION sentence on Rapid AIO
 * (the brief carries no cue of its own). Pose report card sweep 2026-10-03, Nora: a reverse punch
 * came out as a high kick 3 of 3; with "Pose: <cue>." after the ACTION sentence it was a punch
 * 2/2 on the same graphs and 2/2 again through the app (new seeds). Tried and left out: the
 * forehand cue (racket overhead 3/3 before; 2/2 on the replay but 1/2 through the app) and the
 * pull-up cue (she only hung under the bar, 0/2).
 */
export const SPORT_ACTION_CUE_LAYOUTS: ReadonlySet<string> = new Set(['sport_box']);

/**
 * Only an ACTION that is the cue's own move: the same layout is drawn for a clinch, shadowboxing
 * or a slipped punch, and "one arm extended in a punch" would contradict those.
 */
/** A layout's stance when the beat is not its cue's own move (no thrown punch). */
const SPORT_STANCE_CUES: Record<string, string> = {
  sport_box:
    'boxing stance: fists up guarding the chin, elbows in, knees bent, bouncing on the balls of the feet',
};

const SPORT_ACTION_CUE_MOVES: Record<string, RegExp> = {
  sport_box: /\b(?:punch(?:es|ing)?|jab|cross|hook|uppercut|one-two)\b/i,
};

/**
 * Qwen-Image 2.1 sport stills (no pose map): "POSE FIRST: mid-action — <layout cue>; <ACTION>."
 * ahead of the long sport brief. Turbo, six sport beats × two seeds (2026-10-17): the swimmer
 * stood on the pool deck 2/2 and sprint / hockey / tennis came out upright; with this line she
 * swam 2/2 and the others leaned into the move. The ACTION words alone did not (swimmer standing
 * 2/2) — the layout cue is what carries it. A punch cue only for a punch (SPORT_ACTION_CUE_MOVES).
 */
export function sportPoseFirstLine(prompt: string, layout: string | null | undefined): string {
  const key = layout?.trim() ?? '';
  if (!key.startsWith('sport_')) return '';
  const action = /\bACTION: ([^\n]*?)\.(?=\s|$)/.exec(prompt)?.[1]?.trim();
  if (!action) return '';
  const move = SPORT_ACTION_CUE_MOVES[key];
  // Not the cue's own move (shadowboxing, footwork): its stance without the punch — with no line
  // at all she stood still in the ring (night sweep, 2026-10-17).
  const cue = move && !move.test(action) ? (SPORT_STANCE_CUES[key] ?? null) : poseLayoutCue(key);
  return cue ? `POSE FIRST: mid-action — ${cue}; ${action}.` : '';
}

/** "ACTION: driving a reverse punch …. Pose: boxing: fists up …." — once, sport briefs only. */
export function withSportActionPoseCue(prompt: string, layout: string | null | undefined): string {
  const key = layout?.trim() ?? '';
  const cue = SPORT_ACTION_CUE_LAYOUTS.has(key) ? poseLayoutCue(key) : null;
  if (!cue || /\bPose: /.test(prompt)) return prompt;
  const action = /\bACTION: [^\n]*?\.(?=\s|$)/.exec(prompt);
  if (!action || !SPORT_ACTION_CUE_MOVES[key]?.test(action[0])) return prompt;
  if (/\bslipping a punch\b/i.test(action[0])) return prompt;
  return prompt.replace(action[0], `${action[0]} Pose: ${cue}.`);
}

/**
 * A short recipe with the layout's cue in it: "… Moment: photographing brunch. Pose: both hands
 * hold a camera up to one eye, elbows raised. Place: …". The recipes state the beat but not the
 * gesture, and the gesture was what went missing: the camera lay on the table, hair-touching
 * became a phone selfie, hands missed the pockets. With the cue, Rapid AIO: hair touch, jump,
 * camera and foot-up 7 of 7 (pose sweep 2026-10-02). In the sentence, not as a "POSE DETAIL (as
 * Image 3 shows)" line: engines that drop the pose map drop every sentence that names it.
 */
/**
 * Plain postures the recipes still lost. A pool-ledge jump rendered as a crouch at the water's
 * edge on Rapid and Edit 2511 although the recipe says "She jumps mid-air"; with this cue it was
 * in the air 2 of 2 (Rapid, 2026-10-02).
 */
const RECIPE_POSTURE_CUES: Record<string, string> = {
  jump: 'in mid-air, both feet off the ground, knees tucked up',
};

/**
 * The plain lie guide is also drawn for side and front beats and for beats that never say she
 * lies (a windowsill sit) — only a recipe that has her lying, not on her side or front, gets it.
 */
const LIES_RE = /\b(?:lies|lying|reclining)\b/i;
const LIES_SIDE_OR_FRONT_RE = /\bon (?:her|his) (?:side|stomach|front)\b|\bface[\s-]down\b/i;

/**
 * Plain postures cued in the clothed Day recipe only. Lying on the back had no cue at all ("lying
 * on her back on a picnic blanket" sent no Pose: sentence) and came out sitting on Qwen-Image 2.1
 * (live 2026-10-03). Not in the Vacation / Suggestive / adult recipes, whose reclining beats prop
 * her up or raise a knee.
 */
const DAY_RECIPE_POSTURE_CUES: Record<string, string> = {
  lie: 'lying on the back, hips and back down on the surface, whole body horizontal',
};

/** One-person wording for layouts whose own cue describes two people. */
const SOLO_RECIPE_CUES: Record<string, string> = {
  // The move is the beat's own (dance-move.ts); this entry only marks the layout as cued.
  dance: 'dancing alone, nobody else beside her',
  toast: 'one hand raises a glass at shoulder height, the other arm relaxed',
  high_five: 'one arm raised high with an open palm',
  selfie_duo: 'one arm extended up and out holding a phone toward the face, looking at it',
};

export function withRecipePoseCue(
  prompt: string,
  layout: string | null | undefined,
  /** The drawn guide's pose key ("jump:1") — plain postures with a recipe cue of their own. */
  poseKey?: string | null
): string {
  // These recipes are one-person stills. A layout that also exists for two ("dance", "toast")
  // has a cue about "the two people" — in a solo recipe it put a second copy of her on the
  // dance floor. Use the solo wording, or no cue.
  const key = layout?.trim() ?? '';
  const layoutCue = ALWAYS_CUED_DUO_LAYOUTS.has(key)
    ? key === 'dance'
      ? `dancing alone: ${danceMoveWords(prompt)}, nobody else beside her`
      : (SOLO_RECIPE_CUES[key] ?? null)
    : poseLayoutCue(layout);
  const posture = poseKey?.split(':')[0]?.trim() ?? '';
  const cue =
    layoutCue ??
    RECIPE_POSTURE_CUES[posture] ??
    (prompt.includes(DAY_CLOTHED_RECIPE_MARK) &&
    LIES_RE.test(prompt) &&
    !LIES_SIDE_OR_FRONT_RE.test(prompt)
      ? DAY_RECIPE_POSTURE_CUES[posture]
      : undefined) ??
    null;
  if (!cue || /\bPose: /.test(prompt)) return prompt;
  const sentence = `Pose: ${cue}. `;
  if (prompt.includes(' Place: ')) return prompt.replace(' Place: ', ` ${sentence}Place: `);
  return prompt.includes(' Moment: ')
    ? prompt.replace(' Moment: ', ` ${sentence}Moment: `)
    : prompt;
}

/** Prompt line for a cued layout. */
export function poseLayoutCueLine(
  layout: string | null | undefined,
  /** Figures on the drawn guide — a one-person still never gets a "the two people…" cue. */
  people?: number
): string {
  const key = layout?.trim() ?? '';
  const cue =
    people === 1 && ALWAYS_CUED_DUO_LAYOUTS.has(key)
      ? (SOLO_RECIPE_CUES[key] ?? null)
      : poseLayoutCue(layout);
  return cue ? `POSE DETAIL (as Image 3 shows): ${cue}.` : '';
}

/** How a two-person Day still names its people, in the prompt's own voice. */
export type DuoPoseNames = {
  /** The lead: 'she' (the usual voice) or 'he' (a couple recipe written for a man lead). */
  lead: 'she' | 'he';
  /**
   * The other person: 'he' / 'she' for a mixed pair, or a name the prompt already uses for a
   * same-sex partner ("her friend", "her girlfriend").
   */
  partner: string;
};

/**
 * Two-person social layouts placed body by body for a Day still. On Edit 2511 and Rapid the pose
 * comes from the words, not the map: with the generic cue ("one person carries the other on their
 * back") a piggyback was a front carry in her arms 4/4, and with "one person's head resting on the
 * other's shoulder" both heads tilted together (or his on hers) 4/4. Live A/B 2026-10-05 on a
 * clothed Day duo graph, same seeds, same drawn map, Edit 2511: piggyback 0/4 → 2/4 (one more a
 * shoulder ride), head on a shoulder 0/4 → 4/4; Rapid AIO's couple recipe, head on a shoulder
 * 1/4 → 4/4 (his head stays straight). Used in the recipes only: on Rapid's long two-person
 * brief the same words as the cue line changed nothing.
 */
export function dayDuoPoseWords(
  layout: string | null | undefined,
  names: DuoPoseNames,
  /** The beat, for standing vs seated head-on-shoulder wording. */
  beat?: string | null
): string | null {
  const key = layout?.trim() ?? '';
  const she = names.lead;
  const her = she === 'he' ? 'his' : 'her';
  const herObject = she === 'he' ? 'him' : 'her';
  const pronoun = names.partner === 'he' || names.partner === 'she';
  const other = names.partner;
  const others = pronoun ? (other === 'he' ? 'his' : 'her') : `${other}’s`;
  // A pronoun partner keeps the tested wording ("his hands … at his hips"); a named one says it
  // once ("her friend stands … hands holding her thighs at the hips").
  const otherOwn = pronoun ? `${others} ` : '';
  if (key === 'piggyback') {
    return (
      `piggyback ride: ${she} rides up on ${others} back, ${her} arms around ${others} shoulders ` +
      `from behind and ${her} legs wrapped around ${others} waist; ${other} stands leaning ` +
      `forward, ${otherOwn}hands holding ${her} thighs at ${pronoun ? `${others} ` : 'the '}hips; ` +
      'both faces toward the camera, seen from the side'
    );
  }
  if (key === 'head_shoulder') {
    const posture = /\b(?:stand\w*|walk\w*)\b/i.test(beat ?? '') ? 'stands' : 'sits';
    return (
      `side by side, ${she} leans ${her} head down onto ${others} shoulder, ${her} cheek ` +
      `resting on ${others} shoulder, eyes closed; ${other} ${posture} upright, head straight, ` +
      `${pronoun ? others : 'an'} arm around ${herObject}`
    );
  }
  return null;
}

/** "… Moment: piggyback ride …. Pose: <words>. …" — right after the recipe's Moment sentence. */
export function withDuoRecipePoseSentence(prompt: string, words: string): string {
  if (/\bPose: /.test(prompt)) return prompt;
  const moment = /\bMoment: [^\n]*?\.(?=\s|$)/.exec(prompt);
  if (!moment) return prompt;
  return prompt.replace(moment[0], `${moment[0]} Pose: ${words}.`);
}

/**
 * Plain postures Rapid Edit keeps getting wrong from the stick figure alone — spelled out on every
 * still, not learned from pose scores (DWPose can't tell a kneel from a crouch reliably).
 * Live 2026-09-27: "kneels in the flower bed" rendered as a squat on both seeds.
 */
const POSTURE_CUES: Record<string, string> = {
  kneel:
    'kneeling upright on both knees, knees and shins resting flat on the ground, thighs straight up under the hips, torso upright',
};

/** Prompt line for a plain posture Rapid misreads, or '' ("kneel:1" → the kneel line). */
export function postureCueLine(poseKey: string | null | undefined): string {
  const posture = poseKey?.split(':')[0]?.trim();
  const cue = posture ? POSTURE_CUES[posture] : undefined;
  return cue ? `POSE DETAIL (as Image 3 shows): ${cue}.` : '';
}

/**
 * Two-person layouts Story always spells out: from the figures alone Rapid squeezed a third face
 * in behind a hug on 3 of 6 seeds; with the cue, 0 of 6 (live 2026-09-27).
 */
export const ALWAYS_CUED_DUO_LAYOUTS: ReadonlySet<string> = new Set([
  'hug',
  'dance',
  'fight',
  'hold_hands',
  'piggyback',
  'high_five',
  'toast',
  'head_shoulder',
  'selfie_duo',
]);

/** Every layout with a cue (for tests and docs). */
export const CUED_POSE_LAYOUTS: readonly string[] = Object.keys(POSE_LAYOUT_CUES);

// ── What a still got wrong ────────────────────────────────────────────────────────────────

type Pt = { x: number; y: number };

/** COCO-18 joint indices (the person's own left / right). */
const J = {
  neck: 1,
  rShoulder: 2,
  rElbow: 3,
  rWrist: 4,
  lShoulder: 5,
  lElbow: 6,
  lWrist: 7,
  rHip: 8,
  rKnee: 9,
  rAnkle: 10,
  lHip: 11,
  lKnee: 12,
  lAnkle: 13,
} as const;

type Limb = {
  name: string;
  root: number;
  mid: number;
  tip: number;
  kind: 'arm' | 'leg';
};

const LIMBS: readonly Limb[] = [
  { name: 'right arm', root: J.rShoulder, mid: J.rElbow, tip: J.rWrist, kind: 'arm' },
  { name: 'left arm', root: J.lShoulder, mid: J.lElbow, tip: J.lWrist, kind: 'arm' },
  { name: 'right leg', root: J.rHip, mid: J.rKnee, tip: J.rAnkle, kind: 'leg' },
  { name: 'left leg', root: J.lHip, mid: J.lKnee, tip: J.lAnkle, kind: 'leg' },
];

/** Undo the canvas aspect so angles are measured in real proportions. */
function scaled(p: Pt | null | undefined, aspect: number): Pt | null {
  return p ? { x: p.x * aspect, y: p.y } : null;
}

/** Angle of a→b from straight down, 0–180°. */
function angleFromDown(a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dy / len))) * 180) / Math.PI;
}

/** Bend at the middle joint, 0 (straight) – 180 (folded). */
function bendAt(a: Pt, b: Pt, c: Pt): number {
  const u = { x: a.x - b.x, y: a.y - b.y };
  const v = { x: c.x - b.x, y: c.y - b.y };
  const lu = Math.hypot(u.x, u.y);
  const lv = Math.hypot(v.x, v.y);
  if (lu < 1e-6 || lv < 1e-6) return 0;
  const cos = (u.x * v.x + u.y * v.y) / (lu * lv);
  return 180 - (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

function limbDirection(kind: 'arm' | 'leg', fromDown: number, bend: number): string {
  if (kind === 'arm') {
    if (fromDown >= 125) return 'raised';
    if (fromDown >= 55) return 'out to the side';
    return bend >= 70 ? 'bent at the elbow' : 'down';
  }
  if (fromDown >= 55) return 'lifted';
  return bend >= 60 ? 'bent at the knee' : 'straight down';
}

function torsoLean(body: NormalizedBody, aspect: number): number | null {
  const neck = scaled(body[J.neck], aspect);
  const hips = [scaled(body[J.rHip], aspect), scaled(body[J.lHip], aspect)].filter((p): p is Pt =>
    Boolean(p)
  );
  if (!neck || hips.length === 0) return null;
  const mid = {
    x: hips.reduce((sum, p) => sum + p.x, 0) / hips.length,
    y: hips.reduce((sum, p) => sum + p.y, 0) / hips.length,
  };
  // Angle of hips→neck from straight up.
  return angleFromDown(neck, mid);
}

function torsoWord(fromUpright: number): string {
  if (fromUpright >= 60) return 'horizontal';
  if (fromUpright >= 25) return 'leaning';
  return 'upright';
}

export type PoseLimbMiss = {
  part: string;
  guide: string;
  still: string;
};

/**
 * The lead's limbs (and torso) whose direction in the still differs clearly from the guide,
 * body orientation first, then worst limb first — e.g. `{ part: 'left arm', guide: 'raised', still: 'down' }`. Joints missing
 * on either side are skipped.
 */
export function describePoseLimbMisses(input: {
  guide: NormalizedBody;
  guideAspect: number;
  still: NormalizedBody;
  stillAspect: number;
  /** Degrees of direction difference that count as a miss. */
  threshold?: number;
}): PoseLimbMiss[] {
  const threshold = input.threshold ?? 45;
  const misses: Array<PoseLimbMiss & { off: number }> = [];
  const guideTorso = torsoLean(input.guide, input.guideAspect);
  const stillTorso = torsoLean(input.still, input.stillAspect);
  if (guideTorso !== null && stillTorso !== null) {
    const off = Math.abs(guideTorso - stillTorso);
    const g = torsoWord(guideTorso);
    const s = torsoWord(stillTorso);
    if (off >= threshold && g !== s) {
      misses.push({ part: 'body', guide: g, still: s, off });
    }
  }
  for (const limb of LIMBS) {
    const g = [limb.root, limb.mid, limb.tip].map(i => scaled(input.guide[i], input.guideAspect));
    const s = [limb.root, limb.mid, limb.tip].map(i => scaled(input.still[i], input.stillAspect));
    if (g.some(p => !p) || s.some(p => !p)) continue;
    const [g0, g1, g2] = g as [Pt, Pt, Pt];
    const [s0, s1, s2] = s as [Pt, Pt, Pt];
    const gDir = angleFromDown(g0, g2);
    const sDir = angleFromDown(s0, s2);
    const gBend = bendAt(g0, g1, g2);
    const sBend = bendAt(s0, s1, s2);
    const off = Math.max(Math.abs(gDir - sDir), Math.abs(gBend - sBend) * 0.75);
    const guideWord = limbDirection(limb.kind, gDir, gBend);
    const stillWord = limbDirection(limb.kind, sDir, sBend);
    if (off >= threshold && guideWord !== stillWord) {
      misses.push({ part: limb.name, guide: guideWord, still: stillWord, off });
    }
  }
  // A wrong body orientation (lying vs upright) comes first — it explains the limbs too.
  return misses
    .sort((a, b) => Number(b.part === 'body') - Number(a.part === 'body') || b.off - a.off)
    .map(({ part, guide, still }) => ({ part, guide, still }));
}

/** One line for a card: "left arm down (guide: raised) · body upright (guide: leaning)". */
export function formatPoseLimbMisses(misses: PoseLimbMiss[], max = 2): string {
  return misses
    .slice(0, max)
    .map(miss => `${miss.part} ${miss.still} (guide: ${miss.guide})`)
    .join(' · ');
}

// ── Miss view: the still's skeleton laid over the guide ───────────────────────────────────

/** What a card shows for a pose miss: the lead as drawn, the lead as rendered, and the diff. */
export type PoseMissView = {
  imageUrl: string;
  score: number;
  /** Guide lead, 0–1 of the guide canvas. */
  guide: NormalizedBody;
  /** Guide canvas width / height. */
  aspect: number;
  /** Still lead, moved and scaled onto the guide (neck and hips lined up), 0–1 of the guide. */
  still: NormalizedBody;
  misses: PoseLimbMiss[];
  /** The beat's gesture the still dropped ("holding the cup"), when the gesture check missed. */
  gesture?: string;
  /**
   * A custom pose's limb-only miss (`limbMissWords` in score.ts): the limb score, the bar it
   * fell under and the limbs that are off — the posture held.
   */
  limbs?: { score: number; needed: number; off: string[] };
};

function torsoAnchors(body: NormalizedBody, aspect: number): { neck: Pt; hips: Pt } | null {
  const neck = scaled(body[J.neck], aspect);
  const hips = [scaled(body[J.rHip], aspect), scaled(body[J.lHip], aspect)].filter((p): p is Pt =>
    Boolean(p)
  );
  if (!neck || hips.length === 0) return null;
  return {
    neck,
    hips: {
      x: hips.reduce((sum, p) => sum + p.x, 0) / hips.length,
      y: hips.reduce((sum, p) => sum + p.y, 0) / hips.length,
    },
  };
}

/**
 * Move and scale the still's lead onto the guide's so their necks meet and torsos are the same
 * length — no rotation, so a lean or a lie still shows as a lean or a lie.
 */
export function alignBodyToGuide(input: {
  still: NormalizedBody;
  stillAspect: number;
  guide: NormalizedBody;
  guideAspect: number;
}): NormalizedBody {
  const g = torsoAnchors(input.guide, input.guideAspect);
  const s = torsoAnchors(input.still, input.stillAspect);
  if (!g || !s) {
    return input.still.map(p => (p ? { ...p } : null));
  }
  const gLen = Math.hypot(g.hips.x - g.neck.x, g.hips.y - g.neck.y);
  const sLen = Math.hypot(s.hips.x - s.neck.x, s.hips.y - s.neck.y);
  const scale = sLen > 1e-6 ? gLen / sLen : 1;
  return input.still.map(p => {
    const q = scaled(p, input.stillAspect);
    if (!q) return null;
    return {
      x: (g.neck.x + (q.x - s.neck.x) * scale) / input.guideAspect,
      y: g.neck.y + (q.y - s.neck.y) * scale,
    };
  });
}

/** Miss view for the lead, or null when either side has no usable lead. */
export function buildPoseMissView(input: {
  imageUrl: string;
  score: number;
  guide: NormalizedBody[];
  guideAspect: number;
  /** Detected people in guide order (lead first), as the pose score assigned them. */
  still: Array<NormalizedBody | undefined>;
  stillAspect: number;
  /** A posture miss in words (`posturePairWords` in pose-score.ts) — leads the misses. */
  posture?: { guide: string; still: string } | null;
  /** The gesture the still dropped (`gestureCheck.missed` in pose-score.ts). */
  gesture?: string | null;
  /** A custom pose's limb-only miss (`limbMissWords` in pose-score.ts). */
  limbs?: { score: number; needed: number; off: string[] } | null;
}): PoseMissView | null {
  const guide = input.guide[0];
  const still = input.still[0];
  if (!guide || !still) return null;
  const limbMisses = describePoseLimbMisses({
    guide,
    guideAspect: input.guideAspect,
    still,
    stillAspect: input.stillAspect,
  });
  return {
    imageUrl: input.imageUrl,
    score: input.score,
    guide,
    aspect: input.guideAspect,
    still: alignBodyToGuide({
      still,
      stillAspect: input.stillAspect,
      guide,
      guideAspect: input.guideAspect,
    }),
    // A different posture explains the body and the limbs: it replaces the torso-tilt line.
    misses: input.posture
      ? [
          { part: 'body', guide: input.posture.guide, still: input.posture.still },
          ...limbMisses.filter(miss => miss.part !== 'body'),
        ]
      : limbMisses,
    ...(input.gesture ? { gesture: input.gesture } : {}),
    ...(input.limbs ? { limbs: input.limbs } : {}),
  };
}

/** The miss view's gesture from a pose match (`gestureCheck`), or null on no gesture miss. */
export function gestureMissWords(
  result: { gestureCheck?: { miss: boolean; missed: string | null } } | null | undefined
): string | null {
  return result?.gestureCheck?.miss ? result.gestureCheck.missed : null;
}

/**
 * The prompt already says what a hand does ("her left hand cups her breast", "one hand is
 * braced on the bed", "the other grips the sheets").
 */
export function promptGivesHandsAJob(text: string | null | undefined): boolean {
  return /\b(?:(?:her|his|their)\s+(?:left|right|other|free|top|bottom)\s+(?:hand|arm)|one\s+(?:hand|arm)|the\s+other\s+(?:hand|arm)|;\s*the\s+other\s+(?:is|grips|rests|holds|hooks|cups)|both\s+(?:of\s+(?:her|his|their)\s+)?hands)\b/i.test(
    text ?? ''
  );
}

/**
 * Requeue nudge naming the limbs to fix ("left arm raised, not down"). With `handsInWords` the
 * arms are left out: a beat that gives each hand a job ("her left hand cups her breast") plus
 * "left arm down, not bent at the elbow" was obeyed both ways — a third hand (live 2026-10-13,
 * Rapid redos of a counter lean and a laundry-pile prone still).
 */
export function poseLimbFixNudge(
  misses: PoseLimbMiss[],
  max = 3,
  options?: { handsInWords?: boolean }
): string {
  const kept = options?.handsInWords ? misses.filter(miss => !/\barm\b/.test(miss.part)) : misses;
  if (kept.length === 0) return '';
  const parts = kept.slice(0, max).map(miss => `${miss.part} ${miss.guide}, not ${miss.still}`);
  return `Fix the pose: ${parts.join('; ')}.`;
}

// ── Where the lead looks ──────────────────────────────────────────────────────────────────

const POSE_LOOK_LINES: Record<string, string> = {
  camera: 'GAZE: looking straight into the camera lens.',
  away: 'GAZE: head turned away, looking off to the side out of frame — not at the camera.',
  down: 'GAZE: head tipped down, eyes lowered — not looking at the camera.',
  partner: 'GAZE: looking at the other person in the frame, not at the camera.',
};

/**
 * Prompt line for a Look choice. Partner with no one else in the shot: turned to the one they're
 * talking to, just past the frame's side (a single in a conversation), not into the lens.
 */
export function poseLookLine(
  look: string | null | undefined,
  people = 1,
  /** Alone: past which edge of the frame the other person stands (the scene's screen direction). */
  side?: 'left' | 'right'
): string {
  if (!look) return '';
  // Two people talking: both turned to each other, not to the audience (the flagship, 2026-11-16).
  if (look === 'partner' && people >= 2) {
    return "GAZE: the two of them turned toward each other mid-conversation, each looking at the other one's face, not at the camera — seen from a slight angle, faces in three-quarter view.";
  }
  if (look === 'partner' && people < 2 && side) {
    return `GAZE: turned three-quarters toward frame ${side}, to the person they are talking to, who stands just outside the frame's ${side} edge — looking at them, not into the camera; face in three-quarter view, toward the ${side} of the picture.`;
  }
  if (look === 'partner' && people < 2) {
    return "GAZE: turned three-quarters toward the person they are talking to, who stands just outside the frame's edge — looking at them, not into the camera; face in three-quarter view.";
  }
  const key = look;
  return POSE_LOOK_LINES[key] ?? '';
}
