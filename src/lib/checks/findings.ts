/**
 * Continuity findings, one shape (M2 C1, ROADMAP §5.5). About ten checks already look at each
 * render — face and pose match, the marks check, a clip that cuts to another shot or has no
 * sound, the adult gate, your own "Looks wrong" — and each keeps its answer in a field of its own
 * on the Gallery entry. This reads those answers as findings: the rule, what it is about, how
 * much it matters, the evidence, and what to do. A finding's id is stable (subject + rule), so a
 * decision about it (C2) can be kept. Changes no check and stores nothing. Pure.
 */
import { entryPlayChecks } from '../gallery/needs-look';
import { normalizeTakeUnchecked, uncheckedCheckPhrase } from '../gallery/play-checks';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

export type ContinuityRule =
  | 'face-miss'
  | 'pose-miss'
  | 'marks-missing'
  | 'clip-cuts'
  | 'clip-silent'
  | 'clip-speech'
  | 'adult-withheld'
  | 'looks-wrong'
  /** Auto-review saw another outfit than the planned one (M7 T2). */
  | 'outfit-miss'
  /** Auto-review's place check saw somewhere other than the planned place (M7 T2). */
  | 'place-miss'
  /** Not the room of its scene's reference (still/room.ts; advisory). */
  | 'room-miss'
  | 'anatomy-miss'
  /** A longer clip's part ran from a keyframe that failed every draft's checks (M12 T3). */
  | 'keyframe-miss'
  /** The realism check called the still computer-made (2026-11-11). */
  | 'realism-miss'
  /**
   * A clip whose hearing hasn't run (a server clip filed later, 2026-12-08: does it say its line,
   * or nothing?) — a reminder, not a check's verdict: it plays as it is.
   */
  | 'clip-unheard'
  /** A shot plays media whose source is gone (Cut's pins, film/cut-pins.ts). */
  | 'source-gone'
  /** Cross-shot (film/continuity-rules.ts): the outfit or look changes with no stated change. */
  | 'outfit-jump'
  /** The shot was rendered in another look than the one it uses now. */
  | 'look-mismatch'
  /** The look's plate failed the likeness guard. */
  | 'plate-drift'
  /** Script coverage (day/script-coverage.ts, M3 S5): a planned scene has no establishing shot. */
  | 'coverage-establishing'
  /** A dialogue exchange with no reaction shot. */
  | 'coverage-reaction'
  /** Shots made into Scenes, none with a kept take. */
  | 'coverage-kept'
  /** A place two or more planned shots go to, with no location record (M8 T4). */
  | 'location-unset'
  /** A shot drops what an earlier shot at the same story time carries over (M8 T6). */
  | 'state-dropped'
  /** Two shots of the same two people, same place and time: the lead swaps sides (180° rule). */
  | 'crossed-line'
  /** Script notes (day/script-notes.ts): three or more people speak on screen in one scene. */
  | 'script-many'
  /** A spoken line over NOTE_LINE_WORDS words. */
  | 'script-long-line'
  /** A montage, flashback, crowd, a car driving off… in the action. */
  | 'script-unfilmable'
  /** A camera direction in the action (shots are planned). */
  | 'script-camera'
  /** Lines with no action line: nothing seen happening. */
  | 'script-no-action'
  /** A line says the feeling outright ("I'm so angry"): craft, the writer talks around it. */
  | 'script-on-the-nose'
  /** Names said in several lines of one scene. */
  | 'script-names'
  /** A scene that ends on a goodbye or someone walking out, not a turn. */
  | 'script-weak-ending'
  /** A scene of more than NOTE_SCENE_BEATS beats (a page is 8–16). */
  | 'script-long-scene'
  /** The same line said twice in one scene. */
  | 'script-repeated-line'
  /** The action tells what someone thinks or knows: nothing a still can show. */
  | 'script-unseen'
  /** A clip that said its line again: Cut ends it just after the first saying (clipLineEnd). */
  | 'clip-line-trimmed';

/** Rules that remind rather than judge: left out of how good each check is (check-quality.ts). */
export const REMINDER_RULES: ReadonlySet<ContinuityRule> = new Set<ContinuityRule>([
  'clip-unheard',
]);

export type ContinuitySeverity =
  /** Objectively required: the shot can't be used as it is. */
  | 'blocks'
  /** Worth a look; never stops anything on its own (ROADMAP §5.5). */
  | 'warns';

export type ContinuityFinding = {
  /** `${subject}:${rule}` — stable, so a decision about it survives a reload. */
  id: string;
  rule: ContinuityRule;
  /** What it is about: a render's Gallery prompt id, a Cut shot's key, or a script scene. */
  subject: string;
  severity: ContinuitySeverity;
  /** The check that found it, as the app calls it. */
  source: string;
  /** What was measured, in a few words: "Face match 41%". */
  evidence: string;
  /** The picture it is about, when the caller has one. */
  evidenceUrl?: string;
  /** What to do about it. */
  suggestion: string;
};

export type FindingsEntry = Pick<
  ComfyGalleryEntry,
  'promptId' | 'playChecks' | 'adultCheck' | 'playerVerdict' | 'derivedKind'
>;

const percent = (value: number | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * 100)}%` : '';

/** The findings the checks already recorded on a render, most serious first. */
export function findingsForGalleryEntry(
  entry: FindingsEntry,
  options: { imageUrl?: string | null } = {}
): ContinuityFinding[] {
  const subject = entry.promptId?.trim();
  if (!subject) return [];
  const url = options.imageUrl?.trim() || undefined;
  const out: ContinuityFinding[] = [];
  const add = (
    rule: ContinuityRule,
    severity: ContinuitySeverity,
    source: string,
    evidence: string,
    suggestion: string
  ) =>
    out.push({
      id: `${subject}:${rule}`,
      rule,
      subject,
      severity,
      source,
      evidence,
      ...(url ? { evidenceUrl: url } : {}),
      suggestion,
    });

  if (entry.adultCheck?.state === 'withheld') {
    add(
      'adult-withheld',
      'blocks',
      'Adult check',
      entry.adultCheck.reason?.trim() ||
        (entry.adultCheck.cause === 'bare'
          ? 'Bare skin on a clothed still'
          : 'Did not read as clearly adult'),
      'Withheld for good — render it again.'
    );
  }
  const checks = entryPlayChecks(entry);
  if (checks?.faceMiss) {
    add(
      'face-miss',
      'warns',
      'Face match',
      `Face match ${percent(checks.face) || 'low'}`,
      "Redo the still, or check the look's face lock."
    );
  }
  if (checks?.poseMiss) {
    const gesture = checks.gestureMiss?.trim();
    add(
      'pose-miss',
      'warns',
      'Pose match',
      `Pose match ${percent(checks.pose) || 'low'}${gesture ? ` · ${gesture}` : ''}`,
      'Redo it, or try another pose.'
    );
  }
  if (checks?.outfitMiss?.trim()) {
    add(
      'outfit-miss',
      'warns',
      'Auto-review',
      `Not the planned outfit — the still shows ${checks.outfitMiss.trim()}`,
      'Redo it, or say the outfit changes here.'
    );
  }
  if (checks?.placeMiss?.trim()) {
    add(
      'place-miss',
      'warns',
      'Auto-review',
      `Not the planned place — the still shows ${checks.placeMiss.trim()}`,
      'Redo it, or change where the shot is set.'
    );
  }
  if (checks?.roomMiss?.trim()) {
    add(
      'room-miss',
      'warns',
      'Same room',
      `Maybe not the scene's room — ${checks.roomMiss.trim()}`,
      'Check it against the scene’s first shot; redo it, or keep it if the place is right.'
    );
  }
  if (checks?.anatomyMiss) {
    add(
      'anatomy-miss',
      'warns',
      'Anatomy',
      'A visible body may not match who it should be (read so twice, the second time with an anatomy line)',
      'Check it; redo it on a new seed, or keep it if it is right.'
    );
  }
  if (checks?.realismMiss?.trim()) {
    add(
      'realism-miss',
      'warns',
      'Realism',
      `It ${checks.realismMiss.trim()}`,
      'Redo it, or pick another take.'
    );
  }
  if (checks?.keyframeMiss?.trim()) {
    add(
      'keyframe-miss',
      'warns',
      'Longer clip',
      `A keyframe failed its checks — ${checks.keyframeMiss.trim()}`,
      'Watch that part; make it longer again, or cut before it in Cut.'
    );
  }
  if (checks?.marksMissing?.trim()) {
    add(
      'marks-missing',
      'warns',
      'Marks check',
      `Missing after the repair: ${checks.marksMissing.trim()}`,
      'Redo it, or fix the area.'
    );
  }
  if (typeof checks?.clipCutAt === 'number' && checks.clipCutAt > 0) {
    add(
      'clip-cuts',
      'warns',
      'Clip check',
      `Cuts to another shot at ${checks.clipCutAt.toFixed(1)} s`,
      'Trim the clip before the cut, or make a new take.'
    );
  }
  if (checks?.clipSilent) {
    add(
      'clip-silent',
      'warns',
      'Clip check',
      'A talking clip with no sound',
      'Add the voice, or make the clip again.'
    );
  }
  if (typeof checks?.clipLineEnd === 'number') {
    add(
      'clip-line-trimmed',
      'warns',
      'Clip check',
      `A repeated line was trimmed: Cut ends the clip at ${checks.clipLineEnd.toFixed(1)} s`,
      'Listen to the end of the line; make the clip again if the cut is too tight.'
    );
  }
  if (checks?.clipSpeechMiss?.trim()) {
    add(
      'clip-speech',
      'warns',
      'Clip check',
      `The clip ${checks.clipSpeechMiss.trim()}`,
      'Listen to it; if it is wrong, make the clip again.'
    );
  }
  // Its hearing not run yet (a server clip filed later): Cut plays it as it is, and says so here.
  const unheard = (normalizeTakeUnchecked(checks?.unchecked) ?? []).find(
    item => item.check === 'hearing'
  );
  if (unheard) {
    add(
      'clip-unheard',
      'warns',
      'Clip check',
      `${uncheckedCheckPhrase(unheard)} — it plays as it is`,
      'Listen to it; it is heard when the model is free, or make the clip again.'
    );
  }
  if (entry.playerVerdict?.verdict === 'looks-wrong') {
    add(
      'looks-wrong',
      'warns',
      'You',
      'You marked it Looks wrong',
      'Redo it, or keep another take.'
    );
  }
  return out;
}

/** A Cut shot pinned to media whose source is gone (the scene deleted, its take let go). */
export function sourceGoneFinding(shotKey: string, imageUrl?: string | null): ContinuityFinding {
  const url = imageUrl?.trim();
  return {
    id: `${shotKey}:source-gone`,
    rule: 'source-gone',
    subject: shotKey,
    severity: 'warns',
    source: 'Cut',
    evidence: 'Its source is gone — it plays the take it was cut with',
    ...(url ? { evidenceUrl: url } : {}),
    suggestion: 'Keep it as it is, or unpin it to let it leave the cut.',
  };
}

/** Whether a finding about `subject` under `rule` was dismissed (C2). */
export function isFindingDismissed(
  decisions: ReadonlyMap<string, { decision: string }>,
  subject: string | undefined,
  rule: ContinuityRule
): boolean {
  const id = subject?.trim();
  return Boolean(id && decisions.get(`${id}:${rule}`)?.decision === 'dismissed');
}
