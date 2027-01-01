/**
 * A run animating a Scene's kept take (an episode run's "Animate the kept takes", Make the
 * short's clips): the clip rendered, heard (does it say its line, or nothing when it has none)
 * and checked for drift (does it stay on the shot), and animated again when it doesn't — at most
 * CLIP_HEAR_RETRIES times. Shared by the page's run (useSceneRun) and the server's
 * (run-animate-server.ts): each passes its own steps.
 */
import type { GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import {
  checkNotRun,
  checksOffByChoice,
  uncheckedCheckPhrase,
  uncheckedEntry,
  type CheckNotRun,
} from '../gallery/play-checks';

/**
 * A drifted clip with no line, animated again: only the shot as it stands, so nothing the still
 * lacks is asked for.
 */
export const HOLD_THE_SHOT_DIRECTION =
  'They stay where they are with small natural movements — a glance, a breath, a small smile. The room stays exactly as it is in the first frame: nothing is added, nothing is taken away, nobody comes or goes, and the camera holds the same framing.';

/** Times a talking clip heard saying the wrong thing is animated again (Make longer's two). */
export const CLIP_HEAR_RETRIES = 2;

export type KeptClip = { clipUrl?: string; clipPromptId?: string } | null | undefined;

/**
 * A try's line not read in the speaker's kept voice (day-animate-run.ts voiceReadNote): the clip
 * went ahead without it — said once in What it did, never silent (issue #281).
 * `stillCheckNote`: a talking clip's face framing or pose check could not run (#993).
 */
type VoiceReadSaid = { voiceNote?: string; stillCheckNote?: string };

/** A clip that didn't land, and why — one short reason per cause ({@link clipFailedReason}). */
export type ClipFailure = { ok: false; reason: string } & VoiceReadSaid;

/** A clip that landed, with what its try had to say ({@link VoiceReadSaid}). */
export type ClipLanded = { ok: true } & VoiceReadSaid;

/** A try's answer with its voice and still-check notes, if any: `true` stays `true` when there are none. */
export function withVoiceNote(
  result: true | ClipFailure,
  voiceNote: string | undefined,
  stillCheckNote?: string
): true | ClipFailure | ClipLanded {
  const note = voiceNote?.trim();
  const checkNote = stillCheckNote?.trim();
  if (!note && !checkNote) return result;
  const extra: VoiceReadSaid = {
    ...(note ? { voiceNote: note } : {}),
    ...(checkNote ? { stillCheckNote: checkNote } : {}),
  };
  return result === true ? { ok: true, ...extra } : { ...result, ...extra };
}

/** Why a run's clip didn't land, as said on the shot and in What it did. */
export type ClipFailedCause =
  | 'no-animate'
  | 'not-queued'
  | 'stopped'
  | 'unresponsive'
  | 'out-of-memory'
  | 'comfy-error'
  | 'no-output'
  | 'timed-out'
  /** Its still is held for the adult check (pending, withheld, unchecked): not animated. */
  | 'adult-held'
  /** The adult check record could not be read: every still is held, so it is not animated. */
  | 'adult-unreadable'
  /** The clip's own adult check withheld it (a server run's clip — run-clip-adult-server.ts). */
  | 'adult-withheld'
  | 'unknown';

const CLIP_FAILED_REASONS: Record<ClipFailedCause, string> = {
  'no-animate': 'this server can’t animate',
  'not-queued': 'it didn’t queue',
  stopped: 'the run stopped before it landed',
  unresponsive: 'ComfyUI stopped answering',
  'out-of-memory': 'ComfyUI ran out of memory',
  'comfy-error': 'ComfyUI failed it',
  'no-output': 'ComfyUI gave back no clip',
  'timed-out': 'it took too long',
  'adult-held': 'its still is held for the adult check',
  'adult-unreadable': 'the adult check record could not be read',
  'adult-withheld': 'the adult check withheld it',
  unknown: 'it didn’t render',
};

/** A take whose clip failed: what its shot shows (the user's words, 2026-12-08). */
export const CLIP_FAILED_MARK = 'Clip failed, showing the still';

/** The longest reason stored or said (a ComfyUI or queue error is cut to fit). */
export const CLIP_FAILED_REASON_MAX = 160;

/** One short reason for a cause, with what ComfyUI or the queue said (`detail`) when there is. */
export function clipFailedReason(cause: ClipFailedCause, detail?: string): string {
  const said = (detail ?? '').replace(/\s+/g, ' ').trim();
  const reason = said ? `${CLIP_FAILED_REASONS[cause]} — ${said}` : CLIP_FAILED_REASONS[cause];
  return reason.length > CLIP_FAILED_REASON_MAX
    ? `${reason.slice(0, CLIP_FAILED_REASON_MAX - 1).trimEnd()}…`
    : reason;
}

/**
 * The line a clip that failed gets in What it did and on its shot ("Clip failed, showing the
 * still" — the user's rule, 2026-12-08: a clip that fails to render is never silent). `hasClip`:
 * the take keeps a clip made before (a retry failed): that one plays, not the still.
 */
export function clipFailedText(reason: string, hasClip = false): string {
  return `clip failed: ${reason}; ${hasClip ? 'its earlier clip stays' : 'showing the still'}`;
}

/**
 * A shot with no line whose clip was still heard talking after its last retry (the user's
 * decision, 2026-12-08): the clip is set aside on its take as a rejected clip, the film shows the
 * still, and the run lists it in To check — with one click to use the clip anyway or make
 * another. Its words in the flag, What it did and on the shot.
 */
export const CLIP_TALKED_FLAG = 'talked on every try';

/** On the shot (Shot's takes, Make it move) while its talking clip is set aside. */
export const CLIP_TALKED_MARK = 'Clip talked on every try — showing the still';

/** What a run's outcome sets aside ({@link AnimateKeptOutcome.rejected}). */
export type RejectedClipOutcome = {
  /** The clip set aside (the take's clip as it was heard). */
  clipUrl: string;
  clipPromptId?: string;
  reason: 'talked';
  /** Where it starts talking (seconds), when heard. */
  talksAtSec?: number;
};

export type ClipHearingVerdict = {
  wrong: boolean;
  /**
   * It couldn't be heard, and why ("ComfyUI has no Whisper (transcribe) node"): the shot is listed
   * to check, "not heard — …", never passed (#240, owner 2026-12-11).
   */
  unheard?: string;
  transcript?: string;
  lineEndSec?: number;
  talksAtSec?: number;
  /**
   * A sound-only line's measured level ("sound −34.2 dB, 32.4 dB over its floor"): said in the
   * run log, never stored on the take (hear-server.ts ClipHearing.soundLevel).
   */
  soundLevel?: string;
  /** A sound-only line not said, and why ("too quiet", "only room tone"): the flag says it. */
  notSaid?: string;
} | null;

/** A hearing as /api/clip/hear answers it (hear-server.ts ClipHearing), or as JSON-parsed. */
export type ClipHearingAnswer = {
  heard?: boolean;
  why?: string;
  wrong?: boolean;
  transcript?: string;
  lineEndSec?: number;
  talksAtSec?: number;
  soundLevel?: string;
  notSaid?: string;
} | null;

/**
 * A hearing as a run reads it — the page's run (the route's JSON) and the server's (hearClip's
 * answer) both, so the same clip gets the same verdict on either.
 */
export function clipHearingVerdict(answer: ClipHearingAnswer | undefined): ClipHearingVerdict {
  // Not heard (or no answer: the route failed, hearClip threw): why, listed to check (#240).
  const soundLevel =
    typeof answer?.soundLevel === 'string' && answer.soundLevel.trim()
      ? { soundLevel: answer.soundLevel.trim().slice(0, 120) }
      : {};
  if (!answer?.heard) {
    return { wrong: false, unheard: answer?.why?.trim() || 'the hearing failed', ...soundLevel };
  }
  const notSaid =
    answer.wrong && typeof answer.notSaid === 'string' && answer.notSaid.trim()
      ? { notSaid: answer.notSaid.trim().slice(0, 60) }
      : {};
  return {
    wrong: Boolean(answer.wrong),
    ...soundLevel,
    ...notSaid,
    ...(typeof answer.transcript === 'string' ? { transcript: answer.transcript } : {}),
    ...(typeof answer.lineEndSec === 'number' ? { lineEndSec: answer.lineEndSec } : {}),
    ...(typeof answer.talksAtSec === 'number' ? { talksAtSec: answer.talksAtSec } : {}),
  };
}

export type AnimateKeptSteps = {
  /**
   * Render the clip (again): true (or a {@link ClipLanded}) when it landed; false or a
   * {@link ClipFailure} (with why) when it didn't. `holdShot` pins it to its own still.
   */
  animateOnce: (
    direction?: string,
    holdShot?: boolean
  ) => Promise<boolean | ClipFailure | ClipLanded>;
  /** The kept take's clip as it is now. */
  kept: () => KeptClip;
  /** `partner`: the line is the partner's (heard a bit leniently, lineHeardWrong). */
  hear: (kept: KeptClip, line: string, partner: boolean) => Promise<ClipHearingVerdict>;
  /**
   * Did it hold its shot; `{ unchecked: why }` when it couldn't be looked at (the LLM busy, off,
   * no vision model, the clip unreadable); null when there was nothing to look at (no clip).
   */
  drift: (kept: KeptClip) => Promise<{ drifted: boolean; reasons: string[] } | CheckNotRun | null>;
  /** On the clip's Gallery entry (its play checks). */
  recordChecks: (clipPromptId: string, checks: Partial<GalleryPlayChecks>) => void;
  log: (event: 'redo' | 'animated', detail: string) => void;
};

export type AnimateKeptOutcome = {
  ok: boolean;
  /** Why the Scene is flagged for a look (none: animated as it should be). */
  flag?: string;
  /** The run log's last entry for it. */
  event: 'animated' | 'flagged';
  detail: string;
  /** Its clip's drift couldn't be checked: why (recorded on the clip, and in the flag). */
  unchecked?: CheckNotRun;
  /** Its clip didn't land: why ({@link clipFailedReason}) — marked on the shot, said in What it did. */
  clipFailed?: string;
  /**
   * Its clip is set aside (a shot with no line, heard talking on every try): the take doesn't keep
   * it as its clip — the caller moves it to the take's rejected clip (scenes.ts
   * withTakeClipRejected), so the film shows the still. `ok` stays true: a clip landed.
   */
  rejected?: RejectedClipOutcome;
};

/** A clip with no line that talks, set aside: the film shows the still (null: no clip to set aside). */
function talkedSetAside(
  name: string,
  kept: KeptClip,
  talksAt: number | undefined,
  /** Why it couldn't be animated again, when that is what ended it. */
  failed?: string
): AnimateKeptOutcome | null {
  const clipUrl = kept?.clipUrl?.trim();
  if (!clipUrl) return null;
  const why = failed ? ` (not animated again: ${failed})` : '';
  return {
    ok: true,
    flag: CLIP_TALKED_FLAG,
    event: 'flagged',
    detail: `${name}: ${CLIP_TALKED_FLAG}${why} — showing the still; the clip is kept to check`,
    rejected: {
      clipUrl,
      ...(kept?.clipPromptId ? { clipPromptId: kept.clipPromptId } : {}),
      reason: 'talked',
      ...(talksAt !== undefined ? { talksAtSec: talksAt } : {}),
    },
  };
}

export async function animateKeptWithChecks(input: {
  name: string;
  /** The line it should say ('' when it has none). */
  line: string;
  /** The line is the partner's: a two-shot where only the partner speaks. */
  partner?: boolean;
  steps: AnimateKeptSteps;
}): Promise<AnimateKeptOutcome> {
  const { name, line, steps } = input;
  const partner = Boolean(line) && input.partner === true;
  let failure = '';
  // Its line not read in the kept voice: said in What it did, once while it says the same.
  let voiceSaid = '';
  let stillCheckSaid = '';
  const animateOnce = async (direction?: string, holdShot?: boolean) => {
    const result = await steps.animateOnce(direction, holdShot);
    const voiceNote = typeof result === 'object' ? result.voiceNote?.trim() : '';
    if (voiceNote && voiceNote !== voiceSaid) {
      voiceSaid = voiceNote;
      steps.log('animated', `${name}: ${voiceNote}`);
    }
    const stillCheckNote = typeof result === 'object' ? result.stillCheckNote?.trim() : '';
    if (stillCheckNote && stillCheckNote !== stillCheckSaid) {
      stillCheckSaid = stillCheckNote;
      steps.log('animated', `${name}: ${stillCheckNote}`);
    }
    if (result === true || (typeof result === 'object' && result.ok)) return true;
    failure = (result && result.reason?.trim()) || clipFailedReason('unknown');
    return false;
  };
  let ok = await animateOnce();
  let heardWrong = '';
  // A sound-only line's measured level, as last heard: said in the run log (never stored).
  let levelSaid = '';
  // A sound-only line not said, as last heard ("too quiet", "only room tone"): the flag says why.
  let notSaid = '';
  let driftUnchecked: CheckNotRun | null = null;
  for (let attempt = 0; ok && attempt <= CLIP_HEAR_RETRIES; attempt += 1) {
    const hearing = await steps.hear(steps.kept(), line, partner);
    notSaid = (hearing?.wrong && hearing.notSaid) || '';
    levelSaid = hearing?.soundLevel
      ? ` (${notSaid ? `${notSaid}: ` : ''}${hearing.soundLevel})`
      : '';
    if (hearing?.unheard) {
      // Not heard: its drift is still checked (never skipped), and the hearing goes on the clip
      // as its speech check ("couldn’t be heard — …"). Not animated again: nothing was heard
      // wrong. Gallery has no unchecked kind for a hearing (TakeCheckKind) and none is added.
      const drift = await steps.drift(steps.kept());
      const clipId = steps.kept()?.clipPromptId;
      const driftNotRun = checkNotRun(drift) ? drift : null;
      if (clipId) {
        steps.recordChecks(clipId, {
          clipSpeechMiss: `couldn’t be heard — ${hearing.unheard}`,
          ...(driftNotRun
            ? { unchecked: [uncheckedEntry('drift', driftNotRun.unchecked, driftNotRun.detail)] }
            : drift && !checkNotRun(drift)
              ? { clipDrift: drift.drifted ? drift.reasons.join(', ') : '' }
              : {}),
        });
      }
      const driftSaid = driftNotRun
        ? uncheckedCheckPhrase({
            check: 'drift',
            reason: driftNotRun.unchecked,
            ...(driftNotRun.detail ? { detail: driftNotRun.detail } : {}),
          })
        : drift && !checkNotRun(drift) && drift.drifted
          ? `its clip drifts — ${drift.reasons.join(', ')}`
          : '';
      return {
        ok,
        flag: `not heard — ${hearing.unheard}`,
        event: 'flagged',
        detail: `${name}: its clip couldn’t be heard (${hearing.unheard})${levelSaid}${driftSaid ? `; ${driftSaid}` : ''} — kept to check`,
        ...(driftNotRun ? { unchecked: driftNotRun } : {}),
      };
    }
    if (!hearing?.wrong) {
      heardWrong = '';
      driftUnchecked = null;
      const drift = await steps.drift(steps.kept());
      const clipId = steps.kept()?.clipPromptId;
      if (checkNotRun(drift)) {
        // Couldn't look: unchecked on the clip, and said — never read as holding its shot.
        driftUnchecked = drift;
        if (clipId) {
          steps.recordChecks(clipId, {
            unchecked: [uncheckedEntry('drift', drift.unchecked, drift.detail)],
          });
        }
        break;
      }
      if (drift && clipId) {
        steps.recordChecks(clipId, { clipDrift: drift.drifted ? drift.reasons.join(', ') : '' });
      }
      if (!drift?.drifted) break;
      steps.log(
        attempt < CLIP_HEAR_RETRIES ? 'redo' : 'animated',
        `${name}: its clip drifts — ${drift.reasons.join(', ')}${attempt < CLIP_HEAR_RETRIES ? ' — animated again' : ' — kept, no retries left'}`
      );
      if (attempt === CLIP_HEAR_RETRIES) break;
      ok = await animateOnce(line ? undefined : HOLD_THE_SHOT_DIRECTION, !line);
      continue;
    }
    heardWrong = hearing.transcript?.trim() || '(nothing)';
    // Out of retries, the line said and then something more: Cut ends it just after the line.
    if (attempt === CLIP_HEAR_RETRIES && line && typeof hearing.lineEndSec === 'number') {
      const clipId = steps.kept()?.clipPromptId;
      if (clipId) steps.recordChecks(clipId, { clipLineEnd: hearing.lineEndSec });
      heardWrong = '';
      steps.log(
        'animated',
        `${name}: a repeated line was trimmed — Cut ends it just after the line`
      );
      break;
    }
    if (attempt < CLIP_HEAR_RETRIES) {
      steps.log(
        'redo',
        `${name}: its clip said “${heardWrong.slice(0, 80)}”${levelSaid} — animated again`
      );
    }
    if (attempt === CLIP_HEAR_RETRIES) {
      const kept = steps.kept();
      const clipId = kept?.clipPromptId;
      const talksAt = typeof hearing.talksAtSec === 'number' ? hearing.talksAtSec : undefined;
      if (!line && clipId) {
        steps.recordChecks(clipId, {
          clipTalks: true,
          ...(talksAt !== undefined ? { clipTalksAt: talksAt } : {}),
        });
      }
      // No line, still talking after every retry: set aside, never kept silently (2026-12-08).
      const aside = line ? null : talkedSetAside(name, kept, talksAt);
      if (aside) return aside;
      break;
    }
    const talked = steps.kept();
    ok = await animateOnce(line ? undefined : HOLD_THE_SHOT_DIRECTION);
    // No line, heard talking, and the next try didn't land: the same, not its babble in the film.
    if (!ok && !line) {
      const talksAt = typeof hearing.talksAtSec === 'number' ? hearing.talksAtSec : undefined;
      const aside = talkedSetAside(name, talked, talksAt, failure);
      if (aside) {
        if (talked?.clipPromptId) {
          steps.recordChecks(talked.clipPromptId, {
            clipTalks: true,
            ...(talksAt !== undefined ? { clipTalksAt: talksAt } : {}),
          });
        }
        return aside;
      }
    }
  }
  if (ok && heardWrong && line) {
    return {
      ok,
      flag: notSaid ? `not said — ${notSaid}` : `its clip says “${heardWrong.slice(0, 80)}”`,
      event: 'flagged',
      detail: `${name}: its clip still doesn’t say its line${levelSaid} — kept for review`,
    };
  }
  // The LLM off by choice: counted (the run's one "Checks are off" line), not flagged to check.
  if (ok && driftUnchecked && checksOffByChoice(driftUnchecked.unchecked)) {
    return {
      ok,
      event: 'animated',
      detail: `${name}: animated${levelSaid}`,
      unchecked: driftUnchecked,
    };
  }
  if (ok && driftUnchecked) {
    const said = uncheckedCheckPhrase({
      check: 'drift',
      reason: driftUnchecked.unchecked,
      ...(driftUnchecked.detail ? { detail: driftUnchecked.detail } : {}),
    });
    return {
      ok,
      flag: said,
      event: 'flagged',
      detail: `${name}: animated — ${said}`,
      unchecked: driftUnchecked,
    };
  }
  if (ok) return { ok, event: 'animated', detail: `${name}: animated${levelSaid}` };
  const reason = failure || clipFailedReason('unknown');
  const said = clipFailedText(reason, Boolean(steps.kept()?.clipUrl?.trim()));
  return { ok, flag: said, event: 'flagged', detail: `${name}: ${said}`, clipFailed: reason };
}
