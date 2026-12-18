/**
 * A clip's motion text is often the still's own prompt (Play / Story beats send it as "Motion"),
 * and a still prompt talks to the edit model: "Image 3 is an OpenPose keypoint skeleton map…",
 * "Keep Image 1 face…", "replace the reference clothing…". A video model has one picture (the
 * start frame) and no pose map, so those lines are noise at best — at worst it draws the
 * skeleton it was told about. Found live (2026-10-03): a queued clip prompt carried the whole
 * Image 3 OpenPose block.
 */

/** Sentences that address an edit model's numbered inputs or the pose map. */
const STILL_INPUT_SENTENCE_RE =
  /\bImage\s*[1-4]\b|<image\s*\d>|\bopen\s*pose\b|\bskeletons?\b|\bkey\s*points?\b|\bpose[-\s](?:guide|map|diagram|control)\b|\bschematic\b|\bmannequin\b/i;

/**
 * Sentences that only steer how the still is made: the pose map's own wording ("POSE FIRST: she
 * is standing, her left arm raised overhead") and the edit model's must-change line. A clip starts
 * from the finished still, which already shows that pose. Live 2026-12-17: Story's "Teacup Tips
 * Over" clip got "standing, left arm raised overhead" beside "leans forward mid-pour", the writer
 * joined them as "A woman stands poised, left arm raised overhead — then cuts to…", and H3 cut to
 * a different picture mid-clip.
 */
const STILL_ONLY_SENTENCE_RE =
  /^POSE (?:FIRST|DETAIL)\b|\bdo not return an unchanged photo\b|\bthe requested change is required\b/i;

/**
 * Day's planner writes its pose line and the beat as one: "POSE FIRST: SEATED = hips ON a chair …
 * Beat (SETTING is backdrop/lighting only — …): sitting on a stool scrolling a phone"
 * (day/planner.ts). The pose instruction goes; the beat after the SETTING note stays.
 */
const DAY_POSE_LEAD_RE = /^(?:POSE FIRST:.*?|.*?\bBeat\s*)\(SETTING is [^()]*\):\s*/i;

/** "Replace the scene with …": an edit instruction; to a video model it says "change the scene". */
const SCENE_EDIT_LEAD_RE =
  /^(?:Edit Image \d:\s*)?(?:Replace|Change|Swap) the (?:scene|setting|background) (?:with|to|for)\s+/i;

/** Comma clauses that only tell an edit model what to do with its reference photo. */
const REFERENCE_EDIT_CLAUSE_RE =
  /\b(?:reference (?:photo|image|picture|plate|clothing|outfit)|not from the reference)\b/i;

/** The still prompt with its edit-input / pose-map lines taken out (whitespace tidied). */
export function stripStillPromptForClip(text: string | null | undefined): string {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';
  const sentences = raw
    .split(/\n+|(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const line of sentences) {
    const sentence = line.replace(DAY_POSE_LEAD_RE, '');
    if (!sentence) continue;
    if (STILL_INPUT_SENTENCE_RE.test(sentence) || STILL_ONLY_SENTENCE_RE.test(sentence)) continue;
    const scene = sentence.replace(SCENE_EDIT_LEAD_RE, '').replace(/^the place:\s*/i, '');
    if (!scene) continue;
    const clauses = scene
      // "Exactly one person in the still." — the clip is a shot, not a still.
      .replace(/\bin the still\b/gi, 'in the shot')
      .split(/,\s+/);
    const cleaned = clauses.filter(clause => !REFERENCE_EDIT_CLAUSE_RE.test(clause));
    if (cleaned.length === 0) continue;
    let joined = cleaned.join(', ').trim();
    // Dropping the last clause took the full stop with it.
    if (cleaned.length < clauses.length && !/[.!?]$/.test(joined) && /[.!?]$/.test(sentence)) {
      joined += sentence.slice(-1);
    }
    kept.push(joined);
  }
  return kept.join(' ').replace(/\s+/g, ' ').trim();
}
