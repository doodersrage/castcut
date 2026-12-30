/**
 * Animate a moment: its clip's engine, prompt, start and end frames, voice and queue options, and
 * the queue itself — what useDayPlannerToolOrchestrationPart2's animateSlot did inline, as
 * day-take-run.ts is for its still. The page runs it with its own steps (its routes, the canvas,
 * the Gallery); a server run with the server's (run-animate-server.ts), so a short's clips render
 * with the page closed. The caller files the result on the moment's card.
 */

import { VoiceClipNotReadyError, voiceClipProblem } from '@/lib/cast/voice-words';
import { withCameraMove, type ClipCameraMove } from '@/lib/video/camera-move';
import { inSpokenLanguage, normalizeDubLanguage } from '@/lib/day/dub';
import { castAccent, pronounceForCast, withAccent } from '@/lib/cast/speech';
import { pairInShot } from '@/lib/cast/pair-names';
import { deliveryLabel, h3RefModelReady, isH3Model } from '@/lib/engine/h3-renderer';
import { lineSounds } from '@/lib/clip/sound-line';
import { formatStillCheckNote, stillWordsSeated } from '@/lib/clip/talking-clip-framing';
import { clipLineHash } from '@/lib/day/take-made-from';
import {
  isLtx25Model,
  ROOM_SOUND_UNDER_TALKING,
  stillHeldGesture,
  stillInMotion,
  withAdultLtxLines,
  conversationClipPrompt,
  conversationPartnerNoun,
  conversationSpeakers,
  LTX25_TALKING_FULL_FRAME_LONG_SIDE,
  normalizeSpokenLine,
  talkingClipPrompt,
} from '@/lib/video/ltx25-renderer';
import { castConversationVoiceFields, castVoiceOf, castVoiceSampleFor } from '@/lib/cast/voice';
import {
  VOICE_READ_NO_VOICE,
  VOICE_READ_NOTHING,
  type VoiceReadMiss,
} from '@/lib/cast/voice-read-url';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import { dayEventClipPrompt, dayEventMomentWords, activeDayEvent } from '@/lib/day/event';
import { activeDayEndPose, dayEndPoseSupported, type DayEndPose } from '@/lib/day/end-pose';
import { dayPartnerNoun, inventedDayPartner } from '@/lib/day/partner';
import { castLoraSessionIds } from '@/lib/character/os';
import { type DaySlot, isDayAdultMood } from '@/lib/day/planner';
import { buildDaySlotClipPrompt } from '@/lib/day/clip-direction';
import { masterCutWhoOf } from '@/lib/day/scene-master';
import { RAPID_DUO_RECIPE_MARK } from '@/lib/prompt/recipe-mark';
import { stillPromptPeople } from '@/lib/still/clip-prompt';
import { reactionSoundLine, slotReactor } from '@/lib/day/clip-direction';
import {
  dayClipFrames,
  normalizeDayClipExtraSeconds,
  type DayPendingDialogue,
} from '@/lib/day/clip-length';
import { adultAgeLineIn, isAdultContentPrompt } from '@/lib/adult/adult-age-safeguard';
import { withCastFaceQueueParams } from '@/lib/look/outfit-plate';

import type { TalkingFraming, StillLimbHolds } from '@/lib/clip/talking-clip-framing';
import type { CharacterRecord } from '@/lib/character/os';
import type { DayToolCache } from '@/lib/play/settings';
import type { DaySlotStill } from '@/lib/day/planner';
import type { SharedToolSettings } from '@/lib/settings/cache';

/** A queue's start picture: the still (a URL), or a crop of it (the page's File, a server's input). */
export type DayAnimateStart = { inputImage: File } | { inputImageFilename: string };

/** What Animate needs that the page and the server do differently. */
export type DayAnimateSteps = {
  /** The still's Gallery entry (its prompt as queued): the Gallery on the page, the run's report on a server. */
  galleryEntry: (promptId: string) => { id?: string; prompt?: string } | undefined;
  /** The clip engine (useDayEndPose.ts resolveDayClipEngine with this page's Video settings). */
  clipEngine: (input: {
    stillPromptId?: string;
    dayMood?: DayToolCache['dayMood'];
    sharedModel: string;
    speaking: boolean;
  }) => string;
  /** The Video tool's switches Animate reads. */
  videoTool: () => { ltxRefine?: boolean; talkAmbience?: boolean };
  /** ComfyUI's node types (null: unknown), for an end pose. */
  nodeTypes: () => Promise<Set<string> | null>;
  /** Put a picture in ComfyUI's input folder: its name there. */
  uploadInput: (input: {
    imageUrl: string;
    filename: string;
    model: string;
  }) => Promise<string | undefined>;
  framing: (imageUrl: string) => Promise<TalkingFraming>;
  /** Optional check-aware framing read that reports failed face detection with its reason. */
  framingCheck?: (
    imageUrl: string
  ) => Promise<
    { checked: true; framing: TalkingFraming } | { checked: false; framing: 'mid'; reason: string }
  >;
  /** A chest-up crop to start a talking clip from (null: the still as it is). */
  framedStill: (imageUrl: string) => Promise<DayAnimateStart | null>;
  stillBody: (
    imageUrl: string,
    stillPrompt?: string | null
  ) => Promise<{ posture: 'seated' | 'upright' | null; limbs: StillLimbHolds } | null>;
  /** Optional check-aware pose read that reports failed pose detection with its reason. */
  stillBodyCheck?: (
    imageUrl: string,
    stillPrompt?: string | null
  ) => Promise<
    | {
        checked: true;
        body: { posture: 'seated' | 'upright' | null; limbs: StillLimbHolds } | null;
      }
    | { checked: false; body: null; reason: string }
  >;
  lineDeliveries: (
    lines: Array<{ id: string; speaker: string; text: string; context?: string }>,
    llm: ReturnType<typeof sharedLlmRequestBody>
  ) => Promise<Record<string, string>>;
  /**
   * The line read in the speaker's kept voice: a ComfyUI input name, or why it wasn't read (no
   * kept voice, the voice engine off or failing) — said on the clip's notice and in What it did.
   */
  readLine: (input: {
    castId: string | null | undefined;
    line: string;
    speaker: 'woman' | 'man';
    delivery?: string;
  }) => Promise<string | VoiceReadMiss | undefined>;
  /**
   * A voice kept before voice clips were cut gets its clip (the page cuts and keeps it; a run cuts
   * it for itself). `{ notReady: reason }`: it couldn't be prepared, and no talking clip is made.
   */
  ensureVoiceClip: (castId: string | null | undefined) => Promise<unknown>;
  /** The still widened to 16:9 (a widescreen film), or null. */
  wideStill: (slotId: DaySlot['id'], imageUrl: string) => Promise<string | null | undefined>;
  sendComfyUi: (prompt: string, options: Record<string, unknown>) => Promise<string | void>;
  /** The page keeps the session's identity in step with the Cast (not on a server). */
  syncIdentity?: (character: CharacterRecord) => void;
};

export type DayAnimateOptions = {
  manageBusy?: boolean;
  direction?: string;
  extraSeconds?: number;
  /** The camera move picked in the Animate sheet (camera-move.ts). */
  camera?: ClipCameraMove;
  /**
   * Longer (Animate sheet): continued in parts once this clip lands — LTX dialogue, or
   * MiniMax-H3 parts (H3 cuts to a new shot past its own ~5 s).
   */
  dialogue?: Pick<
    DayPendingDialogue,
    'targetSec' | 'lines' | 'beats' | 'partSeconds' | 'tones' | 'speakers' | 'scene'
  >;
  /**
   * A continuous take (day/continuous-take.ts): the clip starts on this frame of the shot
   * before's clip (`frameUrl`, a ComfyUI input) and ends on this slot's own still.
   */
  chain?: import('@/lib/day/continuous-take-client').ChainStart;
  /** Draft size (the Animate sheet): MiniMax-H3 renders the clip at 768, about 2× faster. */
  draft?: boolean;
  /**
   * Hold the shot (a run's drift redo, wordless, MiniMax-H3): the clip ends on its own still,
   * pinned as the last frame, whatever the framing. Live (2026-11-22): a still of her
   * mid-stride toward the lens walked her into it on 4 of 5 seeds, the words "stays as far
   * from the camera" on 5 of 5; pinned, all 5 held the shot and still moved.
   */
  holdShot?: boolean;
};

export type DayAnimateInput = {
  slot: DaySlot;
  /** The moment's still as it is now (completed, with its image). */
  still: DaySlotStill;
  imageUrl: string;
  /** Every still (the next moment's, for an event's end pose). */
  stills: DaySlotStill[];
  slots: DaySlot[];
  toolSettings: DayToolCache;
  shared: SharedToolSettings;
  character?: CharacterRecord;
  /** Who a Cast id is (the page's store, or a server run's copy). */
  lookup: (id: string | undefined) => CharacterRecord | undefined;
  options?: DayAnimateOptions;
  steps: DayAnimateSteps;
};

export type DayAnimateResult = {
  promptId?: string;
  endImageFilename?: string;
  endPoseNote: string;
  dialogue?: DayPendingDialogue;
  clipChain?: { sceneId: string; clipUrl: string; atSec: number; frame?: number; fps?: number };
  /** The words this clip says, hashed (take-made-from.ts clipLineHash): kept with the clip. */
  clipLine?: string;
  /**
   * The line wasn't read in the speaker's kept voice ({@link voiceReadNote}): the clip went ahead
   * on the sample, and the delivery written for the read went unused (issue #281). Said on the
   * page's notice and in a run's What it did; unset when it was read, or no read was tried.
   */
  voiceReadNote?: string;
  /**
   * The still's face framing or pose check could not run (#993): plain-language note with the
   * detector's real reason. Shown on the page notice and logged once per Shot on both page and
   * server runs; unset when checks ran (even if no face or pose was found).
   */
  stillCheckNote?: string;
  /**
   * A talking clip that can't take a written delivery (issue #281): LTX-2.5 ('ltx') or two people
   * talking ('conversation'). A server run says so when it wrote one for the line before the run
   * (run-deliveries-server.ts unusedDeliveryNote); unset otherwise, or with a tone set by hand.
   */
  deliveryUnfit?: 'ltx' | 'conversation';
};

/**
 * What a talking clip says when its line wasn't read in a kept voice (issue #281), in What it
 * did ("Kitchen: Nora’s kept voice wasn’t used …"): who, why, and the delivery that went unused.
 */
export function voiceReadNote(input: { who?: string; why: string; delivery?: string }): string {
  const who = input.who?.trim() || 'The speaker';
  if (input.why === VOICE_READ_NO_VOICE) {
    return `${who} has no kept voice, so the line used the clip’s own voice`;
  }
  const delivery = input.delivery?.trim();
  return `${who}’s kept voice wasn’t used for this line — ${input.why}${
    delivery ? `; the written delivery (“${delivery}”) went unused` : ''
  }`;
}

export async function runDayAnimate(input: DayAnimateInput): Promise<DayAnimateResult> {
  const {
    slot,
    still,
    imageUrl,
    stills,
    slots,
    toolSettings,
    shared,
    character,
    lookup,
    options,
    steps,
  } = input;
  const parentEntry = still?.promptId ? steps.galleryEntry(still.promptId) : undefined;
  // LTX-2.5 drifts off two-person sex acts — those clips stay on WAN.
  // A spoken line makes a talking clip (LTX-2.5 speaks it, lip-synced, with sound).
  // Her line — or, on a script's two-shot where only the partner speaks, his (partnerLine):
  // he says it in his kept voice while she listens.
  const leadLine = normalizeSpokenLine(slot.line);
  const partnerSays = leadLine ? '' : normalizeSpokenLine(slot.partnerLine);
  const spokenLine = leadLine || partnerSays;
  // The partner's line on their close-up, cut from the scene's wide (scene-master.ts, issue #112):
  // the partner alone in the picture, the lead just off frame — not the two-shot's wording.
  const partnerAlone = Boolean(partnerSays) && masterCutWhoOf(still?.promptId) === 'partner';
  const partnerTwoShot = Boolean(partnerSays) && !partnerAlone;
  const partnerId = partnerSays ? toolSettings.partnerCharacterId?.trim() || '' : '';
  const partnerCast = lookup(toolSettings.partnerCharacterId?.trim() || undefined);
  // "A woman (same face all day)" has no Cast record: the pick itself says it.
  const partnerNoun = partnerCast
    ? dayPartnerNoun(partnerCast)
    : inventedDayPartner(toolSettings.partnerCharacterId)?.noun;
  const partnerWho: 'He' | 'She' = partnerNoun === 'woman' ? 'She' : 'He';
  const voiceOf = partnerSays && partnerId ? partnerId : shared.activeCharacterId;
  const videoModel = steps.clipEngine({
    stillPromptId: still?.promptId,
    dayMood: toolSettings.dayMood,
    sharedModel: shared.model,
    speaking: Boolean(spokenLine),
  });
  // MiniMax-H3 speaks a line too (with its own sound); the voice sample, room sound and
  // larger canvas below are LTX-2.5's and do nothing there.
  const speaking = Boolean(spokenLine) && (isLtx25Model(videoModel) || isH3Model(videoModel));
  // End pose: the clip lands on a second picture (first+last frame) when this ComfyUI
  // has the node for the engine; otherwise the plain clip, said once.
  // One event: the clip ends on the next moment's still (day-event.ts) — the joins line up
  // in Cut. An end pose picked by hand still wins. A moment with a line says it on the way.
  const dayEvent = activeDayEvent(toolSettings.dayEvent, slots);
  const momentIndex = dayEvent ? slots.findIndex(entry => entry.id === slot.id) : -1;
  const nextMoment = momentIndex >= 0 ? slots[momentIndex + 1] : undefined;
  const nextMomentStill = nextMoment
    ? stills.find(entry => entry.slotId === nextMoment.id)
    : undefined;
  // The last moment ends on its own still: with nothing to land on, its camera pushed in to
  // her face; its ending is a small gesture that leaves her as she was.
  const lastMoment = momentIndex >= 0 && !nextMoment;
  const landOn = lastMoment ? slot : nextMoment;
  const landOnStill = lastMoment ? still : nextMomentStill;
  const eventEndPose =
    landOn && landOnStill?.status === 'completed' && landOnStill.imageUrl?.trim()
      ? {
          imageUrl: landOnStill.imageUrl.trim(),
          source: 'still' as const,
          fromSlotId: landOn.id,
          poseWords: dayEventMomentWords(landOn),
        }
      : undefined;
  // A continuous take ends on its own still: it starts on the shot before's last frame, and
  // lands back on the keyframe approved for it (first and last frame).
  const chainEndPose = options?.chain
    ? ({ imageUrl, source: 'still', fromSlotId: slot.id } as DayEndPose)
    : undefined;
  const endPose = chainEndPose ?? activeDayEndPose(still) ?? eventEndPose;
  let endImageFilename: string | undefined;
  let endPoseNote = '';
  if (endPose) {
    const nodeTypes = await steps.nodeTypes().catch(() => null);
    if (dayEndPoseSupported(videoModel, nodeTypes)) {
      endImageFilename = await steps.uploadInput({
        imageUrl: endPose.imageUrl,
        filename: `ffab-day-end-pose-${slot.id}-${Date.now()}.png`,
        model: videoModel,
      });
    } else {
      endPoseNote = ' End pose skipped — this ComfyUI can’t pin a last frame on that engine.';
    }
  }
  // A man lead: the beats are written for a woman (see day-lead-gender).
  const manLead = dayPartnerNoun(character ?? {}) === 'man';
  // The slot's beat, or the direction the player gave in the Animate sheet — formatted by
  // the same templates either way (day-clip-direction.ts).
  // A shot framed "head" whose still came out wide (10D: her on the floor) is no close-up:
  // told it was, H3 zoomed in on her face, and pinned to the still it snapped back out
  // (2026-11-16). Its still's face size says which it is.
  const stillCloseUp =
    slot.poseCamera?.shot === 'head' && !spokenLine && imageUrl
      ? (await steps.framing(imageUrl)) === 'close'
      : undefined;
  let prompt = buildDaySlotClipPrompt({
    slot,
    ...(stillCloseUp === false ? { stillNotCloseUp: true } : {}),
    direction: options?.direction,
    characterName: character?.name,
    dayMood: toolSettings.dayMood,
    stillPrompt: parentEntry?.prompt,
    manLead,
    endPoseWords: endImageFilename ? endPose?.poseWords : undefined,
    durationSec: 4 + normalizeDayClipExtraSeconds(options?.extraSeconds),
  });
  // One event, no line and no direction of the player's: she moves into the next moment
  // (or, on the last, rounds the event off) with the camera held.
  if (dayEvent && !spokenLine && !options?.direction?.trim()) {
    prompt = dayEventClipPrompt({
      place: dayEvent.place,
      move: slot.eventMove,
      nextBeat:
        endImageFilename && endPose === eventEndPose && !lastMoment
          ? dayEventMomentWords(landOn ?? {})
          : undefined,
      speaker: manLead ? 'He' : 'She',
    });
  }
  // The player's camera move (Animate sheet), in place of the locked-off camera.
  if (!spokenLine && options?.camera) prompt = withCameraMove(prompt, options.camera);
  // An adult clip on LTX-2.5 — two-person (Video ltxAdultDuo) or a nude solo still: a calm
  // tempo line, a firmer hold on the still and 1024 (comfyui-config); two-person clips also
  // say the anatomy outright. Solo (2026-10-11): kept her anatomy where the plain clip lost
  // it, and moved like WAN where plain LTX overshot.
  const adultDuoStill = (parentEntry?.prompt ?? '').includes(RAPID_DUO_RECIPE_MARK);
  const fastPace =
    !spokenLine &&
    isLtx25Model(videoModel) &&
    isDayAdultMood(toolSettings.dayMood) &&
    (adultDuoStill || isAdultContentPrompt(parentEntry?.prompt));
  if (fastPace) prompt = withAdultLtxLines(prompt, adultDuoStill);
  // A clothed one-person clip on LTX also holds the still harder at 1024: her face stayed
  // closer to the still than plain LTX or WAN (8 stills, 2026-10-11: 0.55 vs 0.71 / 0.79).
  const holdStill =
    fastPace ||
    (!spokenLine &&
      isLtx25Model(videoModel) &&
      stillPromptPeople(parentEntry?.prompt) === 1 &&
      !isAdultContentPrompt(parentEntry?.prompt));
  // A reply on a two-person still: a one-shot conversation (both speak, LTX gives each a
  // voice and their own lip movement).
  const replyLine = normalizeSpokenLine(slot.replyLine);
  const conversation =
    speaking && Boolean(replyLine) && stillPromptPeople(parentEntry?.prompt) >= 2;
  // A talking clip starts chest-up when her face is small in the still (the lips are
  // unreadable full-body) — not with an end pose, whose frame matches the full still.
  const framed =
    speaking &&
    !conversation &&
    !partnerTwoShot &&
    !endImageFilename &&
    !slot.lineFullFrame &&
    imageUrl
      ? await steps.framedStill(imageUrl)
      : null;
  // Kept whole and not already close: wording that holds the framing, or LTX punches in
  // to her face (talking-clip-framing.ts).
  let framingReason: string | undefined;
  let framing: TalkingFraming;
  if (speaking && !conversation && !partnerTwoShot && !framed && imageUrl) {
    if (steps.framingCheck) {
      const checked = await steps.framingCheck(imageUrl);
      framing = checked.framing;
      if (!checked.checked) framingReason = checked.reason;
    } else {
      framing = await steps.framing(imageUrl);
    }
  } else {
    framing = partnerTwoShot ? 'wide' : 'close';
  }
  // The still's pose: seated or lying (else its words) — only then the seated hold — and the
  // limbs it caught mid-action, which the clip relaxes instead of freezing.
  let bodyReason: string | undefined;
  let stillBody: { posture: 'seated' | 'upright' | null; limbs: StillLimbHolds } | null = null;
  if (speaking && !conversation && !partnerTwoShot && imageUrl) {
    if (steps.stillBodyCheck) {
      const checked = await steps.stillBodyCheck(imageUrl, parentEntry?.prompt);
      stillBody = checked.body;
      if (!checked.checked) bodyReason = checked.reason;
    } else {
      stillBody = await steps.stillBody(imageUrl, parentEntry?.prompt);
    }
  }
  const stillCheckNote = formatStillCheckNote({ framingReason, bodyReason });
  const seated =
    framing !== 'close' &&
    (stillBody?.posture ?? (stillWordsSeated(parentEntry?.prompt) ? 'seated' : null)) === 'seated';
  // On MiniMax-H3 the line is read first in the speaker's kept voice (the voice engine),
  // and H3 says it as heard there — one voice across the film (2026-11-16).
  // Directed as Cut directs its read lines (line-delivery.ts): the shot's moment turned into
  // a short delivery by the LLM — a line read with none came out flat (2026-11-16).
  // Only for a speaker with a kept voice: with none the line is never read, and the delivery
  // was the LLM's time for nothing (issue #281).
  const readDelivery =
    speaking &&
    !conversation &&
    isH3Model(videoModel) &&
    !slot.lineTone &&
    castVoiceOf(voiceOf, lookup)
      ? (
          await steps
            .lineDeliveries(
              [
                {
                  id: 'line',
                  speaker:
                    (partnerSays
                      ? lookup(toolSettings.partnerCharacterId ?? '')?.name
                      : character?.name) || (partnerSays ? partnerWho : manLead ? 'He' : 'She'),
                  text: spokenLine,
                  context: (slot.sceneHints ?? '').replace(/\S+ says: “[^”]*”/g, '').trim(),
                },
              ],
              sharedLlmRequestBody(shared)
            )
            .catch(() => ({}) as Record<string, string>)
        ).line
      : undefined;
  const voiceRead =
    speaking && !conversation && isH3Model(videoModel)
      ? await steps.readLine({
          castId: voiceOf,
          line: pronounceForCast(spokenLine, voiceOf, lookup),
          speaker: (partnerSays ? partnerWho : manLead ? 'He' : 'She') === 'He' ? 'man' : 'woman',
          ...(slot.lineTone || readDelivery ? { delivery: slot.lineTone || readDelivery } : {}),
        })
      : undefined;
  // Not read (no kept voice, the voice engine off or failing): the clip goes ahead on the sample,
  // and says so — the delivery written for the read never reaches the clip (issue #281). A tone
  // set by hand still does, through the prompt's wording.
  const voiceReadFile = typeof voiceRead === 'string' && voiceRead.trim() ? voiceRead : undefined;
  // Not read, the delivery still reaches the clip (issue #281): a label after the line in an H3
  // prompt in the kept voice (h3VoiceLinePrompt). Never over a read (it already carries the
  // delivery, and Cut lays the read over the clip), nor for a sound line or a dubbed one.
  const lineDelivery =
    speaking &&
    !conversation &&
    isH3Model(videoModel) &&
    !slot.lineTone &&
    !voiceReadFile &&
    !lineSounds(spokenLine) &&
    !normalizeDubLanguage(slot.lineLanguage) &&
    // Without H3's reference model the clip goes on the plain model, which never puts it in.
    h3RefModelReady(await steps.nodeTypes().catch(() => null))
      ? deliveryLabel(readDelivery)
      : null;
  const voiceMissed =
    speaking && !conversation && isH3Model(videoModel) && !voiceReadFile
      ? voiceReadNote({
          // Whose kept voice it would have been, as voiceOf picks it: the partner's id on their
          // line whenever one is set (an invented partner has no Cast name: "a kept voice"),
          // else the lead's.
          who: lookup(voiceOf || undefined)?.name ?? '',
          why:
            (voiceRead && typeof voiceRead === 'object' && voiceRead.notRead.trim()) ||
            VOICE_READ_NOTHING,
          // Sent as the label, it wasn't unused.
          ...(readDelivery && !lineDelivery ? { delivery: readDelivery } : {}),
        })
      : undefined;
  // A delivery is only ever taken by one speaker on MiniMax-H3 (the read, or the label above):
  // an LTX-2.5 talking clip and two people talking never take one (issue #281).
  const deliveryUnfit: DayAnimateResult['deliveryUnfit'] =
    speaking && !slot.lineTone && !lineSounds(spokenLine)
      ? isLtx25Model(videoModel)
        ? 'ltx'
        : conversation
          ? 'conversation'
          : undefined
      : undefined;
  // A reaction shot (no line): it reacts out loud without words — a laugh — on MiniMax-H3.
  const reactor = !speaking && isH3Model(videoModel) ? slotReactor(slot) : null;
  const reactorWho: 'He' | 'She' =
    reactor && reactor === character?.name?.trim()
      ? manLead
        ? 'He'
        : 'She'
      : dayPartnerNoun(lookup(toolSettings.partnerCharacterId ?? '') ?? {}) === 'woman'
        ? 'She'
        : 'He';
  const videoReaction = reactor ? reactionSoundLine(slot, reactor, reactorWho) : '';
  // Who the line is said to: the other person in a two-shot (him, or her when he speaks),
  // else the partner just off camera — not the lens (the flagship, 2026-11-16).
  const sceneHasPartner = Boolean(toolSettings.partnerCharacterId?.trim());
  const twoShot = stillPromptPeople(parentEntry?.prompt) >= 2;
  const { speaker: speakerName, listener: listenerNoun } = pairInShot({
    lead: character,
    leadNoun: manLead ? 'man' : 'woman',
    partner: partnerCast,
    partnerNoun,
    partnerSpeaks: Boolean(partnerSays),
    // Tested on MiniMax-H3's plain model only: with a kept voice it fell short (pairInShot).
    byHair:
      speaking &&
      !conversation &&
      isH3Model(videoModel) &&
      framing !== 'close' &&
      !castVoiceSampleFor(voiceOf, lookup).videoVoiceSample,
  });
  const talkingListener = partnerAlone
    ? { noun: 'the person they are talking to', inFrame: false }
    : twoShot || partnerSays
      ? { noun: listenerNoun, inFrame: true }
      : sceneHasPartner
        ? { noun: 'the person they are talking to', inFrame: false }
        : undefined;
  if (speaking) {
    // Talking: she stays put facing the camera (the beat's motion walked her out of frame
    // mid-line). An adult still's age sentence stays with the clip.
    const ageLine = adultAgeLineIn(parentEntry?.prompt ?? '');
    const lead = manLead ? 'man' : 'woman';
    prompt = [
      dayEvent && !conversation && endImageFilename && endPose === eventEndPose
        ? dayEventClipPrompt({
            place: dayEvent.place,
            move: slot.eventMove,
            nextBeat: lastMoment ? undefined : dayEventMomentWords(landOn ?? {}),
            speaker: manLead ? 'He' : 'She',
            line: pronounceForCast(spokenLine, shared.activeCharacterId, lookup),
          })
        : conversation
          ? conversationClipPrompt({
              setting: slot.location,
              line: pronounceForCast(spokenLine, shared.activeCharacterId, lookup),
              reply: replyLine && pronounceForCast(replyLine, shared.activeCharacterId, lookup),
              tone: slot.lineTone,
              lead,
              partner: conversationPartnerNoun(parentEntry?.prompt, lead),
            })
          : talkingClipPrompt({
              setting: slot.location,
              line: pronounceForCast(spokenLine, voiceOf, lookup),
              speaker: partnerSays ? partnerWho : manLead ? 'He' : 'She',
              tone: slot.lineTone,
              framing,
              seated,
              inMotion: stillInMotion(parentEntry?.prompt),
              heldGesture: stillHeldGesture(parentEntry?.prompt),
              ...(stillBody ? { limbs: stillBody.limbs } : {}),
              ...(talkingListener ? { listener: talkingListener } : {}),
              ...(speakerName && talkingListener?.inFrame ? { speakerName } : {}),
              ...(isH3Model(videoModel) ? { lively: true } : {}),
            }),
      // He speaks; she, beside him, listens (her mouth stays shut — one voice).
      // The other one in the shot listens — and is seen to: nodding, small expressions
      // (held still, the flagship's two-shots read stiff, 2026-11-16) — never speaking.
      talkingListener?.inFrame && !conversation
        ? `${talkingListener.noun.charAt(0).toUpperCase()}${talkingListener.noun.slice(1)} listens and reacts — nods, small smiles and expressions — and does not speak.`
        : '',
      ageLine,
    ]
      .filter(Boolean)
      .join(' ');
    // The Cast's accent (Cast → Voice); a dubbed line has the language's own.
    if (!normalizeDubLanguage(slot.lineLanguage)) {
      prompt = withAccent(
        prompt,
        castAccent(voiceOf, lookup),
        conversation
          ? manLead
            ? 'The man'
            : 'The woman'
          : speakerName && talkingListener?.inFrame
            ? `${speakerName.charAt(0).toUpperCase()}${speakerName.slice(1)}`
            : partnerSays
              ? partnerWho
              : manLead
                ? 'He'
                : 'She'
      );
    }
    // Dub: the line (and reply) said in the slot's language (day-dub.ts).
    prompt = inSpokenLanguage(prompt, slot.lineLanguage);
  }
  // 2.0: keep Cast face + pinned LoRAs on Animate — I2V init still is Image 1.
  if (character) steps.syncIdentity?.(character);
  const castLoras = castLoraSessionIds(character);
  // Widescreen film: the clip starts from the still widened to 16:9 (kept on the still).
  // A continuous take starts on the shot before's frame (already the film's framing).
  let startUrl = options?.chain?.frameUrl || imageUrl;
  if (toolSettings.widescreenFilm === true && !framed && !options?.chain) {
    const wide = await steps.wideStill(slot.id, imageUrl);
    if (wide) startUrl = wide;
  }
  // A close-up with no line on MiniMax-H3 ends on its own still: left free it flew to her
  // hands or brought new people in for the beat's action (the flagship, 2026-11-15). Only a
  // close-up, where her face still moves: a pinned wide shot froze into a still, or kept
  // still while a second her walked about behind (the flagship's 1A, 2026-11-16).
  if (
    !endImageFilename &&
    !speaking &&
    isH3Model(videoModel) &&
    (options?.holdShot ||
      (slot.poseCamera?.shot === 'head' &&
        // One face: a two-shot framed "head" (4D, the two holding up boxes) froze under the pin.
        stillPromptPeople(parentEntry?.prompt) === 1 &&
        // And a close-up still: a wide one zoomed in and snapped back (10D).
        stillCloseUp === true))
  ) {
    const nodeTypes = await steps.nodeTypes().catch(() => null);
    if (dayEndPoseSupported(videoModel, nodeTypes)) {
      endImageFilename = await steps
        .uploadInput({
          imageUrl: startUrl,
          filename: `ffab-day-hold-${slot.id}-${Date.now()}.png`,
          model: videoModel,
        })
        .catch(() => undefined);
    }
  }
  // A voice kept before voice clips were cut gets its clip now, once (MiniMax-H3 speaks in it) —
  // the speaker's: a partner's line made sure of the lead's, and the partner spoke over the 5 s
  // sample, whose own words leak into clips (issue #114).
  const ensured = new Map<string, unknown>();
  const ensure = async (castId: string | null | undefined) => {
    const id = castId?.trim();
    if (!id) return;
    ensured.set(id, await steps.ensureVoiceClip(id).catch(() => null));
  };
  if (speaking && !conversation) {
    await ensure(voiceOf);
  }
  // Both people's, in a conversation on MiniMax-H3 (their clips' words, heard once).
  if (conversation && isH3Model(videoModel)) {
    await ensure(shared.activeCharacterId);
    if (toolSettings.partnerCharacterId?.trim()) {
      await ensure(toolSettings.partnerCharacterId);
    }
  }
  // MiniMax-H3 speaks in the voice clip and is told its words: a clip that couldn't be cut, or
  // whose words are unknown (Whisper #376), makes no talking clip — never the sample in its place,
  // whose own words leak (the words-unknown rule; page and run alike, voice-words.ts).
  if (speaking && isH3Model(videoModel)) {
    for (const id of ensured.keys()) {
      const told = ensured.get(id) as { notReady?: unknown } | null | undefined;
      const reason =
        (typeof told?.notReady === 'string' && told.notReady) ||
        voiceClipProblem(castVoiceOf(id, lookup));
      if (reason) {
        throw new VoiceClipNotReadyError({ castId: id, who: lookup(id)?.name ?? '', reason });
      }
    }
  }
  const promptId = await steps.sendComfyUi(prompt, {
    queueTool: 'video',
    queueModel: videoModel,
    ...(framed ?? { inputImageUrl: startUrl }),
    parentGalleryEntryId: parentEntry?.id,
    derivedKind: 'i2v',
    clipMode: 'i2v',
    qualityProfile: 'final',
    queueParamsBase: withCastFaceQueueParams(
      {
        // Motion ~4 s, talking ~5 s (a line of ~14 words), a conversation ~6 s — plus
        // the Animate sheet's Length pick (day-clip-length.ts).
        videoFrames: dayClipFrames({
          speaking,
          conversation,
          extraSeconds: options?.extraSeconds,
        }),
        ...(holdStill ? { videoStillHold: 'on' as const } : {}),
        // Refine detail (Video ltxRefine): any LTX clip — a talking one keeps its voice
        // and lip timing (4 clips, 2026-10-11).
        ...(isLtx25Model(videoModel) && steps.videoTool().ltxRefine === true
          ? { videoRefine: 'on' as const }
          : {}),
        videoFps: 16,
        ...(options?.draft && isH3Model(videoModel) ? { videoDraft: 'on' as const } : {}),
        ...(endImageFilename ? { videoEndImageFilename: endImageFilename } : {}),
        ...(videoReaction ? { videoReaction } : {}),
        ...(speaking
          ? {
              videoSpeech: 'on',
              // A kept voice would pull both speakers toward hers — not in a conversation;
              // on MiniMax-H3 each speaks in their own (M11 T21): the line in hers, the
              // reply in the partner Cast member's.
              ...(conversation
                ? isH3Model(videoModel)
                  ? castConversationVoiceFields(
                      shared.activeCharacterId,
                      toolSettings.partnerCharacterId,
                      conversationSpeakers(
                        manLead ? 'man' : 'woman',
                        conversationPartnerNoun(parentEntry?.prompt, manLead ? 'man' : 'woman')
                      ),
                      lookup
                    )
                  : {}
                : {
                    ...castVoiceSampleFor(voiceOf, lookup),
                    ...(voiceReadFile ? { videoVoiceRead: voiceReadFile } : {}),
                    ...(lineDelivery ? { videoLineDelivery: lineDelivery } : {}),
                    ...(partnerSays ? { videoVoiceWho: partnerWho } : {}),
                  }),
              // Not cropped chest-up: render larger so the small face holds.
              ...(framed ? {} : { videoLongSide: LTX25_TALKING_FULL_FRAME_LONG_SIDE }),
              // The place's room sound under the voice (ROOM_SOUND_UNDER_TALKING; the
              // talkAmbience checkbox under the line, on by default).
              ...(ROOM_SOUND_UNDER_TALKING &&
              slot.location?.trim() &&
              steps.videoTool().talkAmbience !== false
                ? { videoAmbience: slot.location.trim() }
                : {}),
            }
          : {}),
      },
      character,
      shared.ipAdapterStrength ?? 0.75
    ),
    ...(castLoras ? { sessionActiveLoraIds: castLoras } : {}),
    characterId: shared.activeCharacterId,
    lookId: shared.activeLookId ?? character?.activeLookId,
  });
  // Longer: a one-person talking clip on LTX-2.5 lip-syncs its extension parts; a
  // MiniMax-H3 clip not pinned to a last frame grows in H3 parts. Kept on the still for this
  // clip job; a new Animate replaces or clears it.
  // Two people talking grow on MiniMax-H3 only (each part in its speaker's voice, M11 T21).
  const growsInParts =
    (!conversation || isH3Model(videoModel)) &&
    ((speaking && isLtx25Model(videoModel)) || (isH3Model(videoModel) && !endImageFilename));
  const dialogue =
    options?.dialogue?.lines.length && growsInParts && typeof promptId === 'string'
      ? {
          targetSec: options.dialogue.targetSec,
          lines: options.dialogue.lines,
          // Each part's own tone (Animate), else the slot's for every line.
          ...(options.dialogue.tones?.some(Boolean)
            ? {
                tones: options.dialogue.lines.map(
                  (_, index) =>
                    options.dialogue!.tones?.[index] ||
                    (slot.lineTone && slot.lineTone !== 'natural' ? slot.lineTone : '')
                ),
              }
            : slot.lineTone && slot.lineTone !== 'natural' && options.dialogue.lines.some(Boolean)
              ? { tones: options.dialogue.lines.map(() => slot.lineTone as string) }
              : {}),
          ...(options.dialogue.beats?.length ? { beats: options.dialogue.beats } : {}),
          ...(options.dialogue.scene ? { scene: options.dialogue.scene } : {}),
          ...(options.dialogue.partSeconds?.length
            ? { partSeconds: options.dialogue.partSeconds }
            : {}),
          ...(options.dialogue.speakers?.length ? { speakers: options.dialogue.speakers } : {}),
          forClip: promptId,
        }
      : undefined;

  return {
    ...(typeof promptId === 'string' && promptId ? { promptId, clipLine: clipLineHash(slot) } : {}),
    ...(endImageFilename ? { endImageFilename } : {}),
    endPoseNote,
    ...(stillCheckNote ? { stillCheckNote } : {}),
    ...(voiceMissed && typeof promptId === 'string' && promptId
      ? { voiceReadNote: voiceMissed }
      : {}),
    ...(deliveryUnfit && typeof promptId === 'string' && promptId ? { deliveryUnfit } : {}),
    ...(dialogue ? { dialogue } : {}),
    ...(options?.chain && promptId
      ? {
          clipChain: {
            sceneId: options.chain.sceneId,
            clipUrl: options.chain.clipUrl,
            atSec: options.chain.atSec,
            ...(options.chain.frame !== undefined && options.chain.fps
              ? { frame: options.chain.frame, fps: options.chain.fps }
              : {}),
          },
        }
      : {}),
  };
}
