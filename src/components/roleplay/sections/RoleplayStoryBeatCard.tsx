'use client';

import { openClipRestyle } from '@/lib/clip/restyle-open';
import { useClipJobProgress } from '@/hooks/useClipJobProgress';
import ClipExtendSheet from '@/components/ClipExtendSheet';
import { clipUrlIsVideo } from '@/lib/clip/media-kind';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import ShotCardMenu, {
  SHOT_CARD_DANGER_MENU_ITEM_CLASS,
  SHOT_CARD_MENU_ITEM_CLASS,
  ShotCardMenuGroup,
} from '@/components/ui/ShotCardMenu';
import SlotMediaSheet, { type SlotMediaSheetKind } from '@/components/day-planner/SlotMediaSheet';
import SketchSheet from '@/components/day-planner/SketchSheet';
import dynamic from 'next/dynamic';
import { getCharacter } from '@/lib/character/os';
import { dayPartnerNoun } from '@/lib/day/partner';
import { continueClipActionLabel } from '@/lib/video/clip-mode';
import { loadEngineSettings } from '@/lib/engine/settings';
import { engineIdForTool } from '@/lib/engine/play-tools';
import {
  canRetryRoleplayClip,
  canRetryRoleplayStill,
  lastCompletedRoleplayStillUrl,
  roleplayClipTakes,
  roleplayStillTakeIndex,
  roleplayStillTakes,
  type RoleplayStoryBeat,
} from '@/lib/story/roleplay';
import { looksLikeMotionUrl } from '@/lib/story/roleplay-film';
import { useGalleryJobEntry } from '@/hooks/useGalleryJobEntry';
import { useTakeCastVoice } from '@/hooks/useTakeCastVoice';
import PoseMissPanel from '@/components/pose/PoseMissPanel';
import StillPromptCheckNote from '@/components/StillPromptCheckNote';
import { adultCheckWaits, adultHoldMessage } from '@/lib/adult/adult-appearance-gate';
import OpenInComfyButton from '@/components/OpenInComfyButton';
import StoryBeatSheet from '@/components/roleplay/sections/StoryBeatSheet';
import { storyBeatKey } from '@/lib/play/pose-targets';
import { SCENE_AT_WORK, SCENE_FULL, sceneFull } from '@/lib/story/scene-takes';
import { useStoryBeatEditActions } from '@/components/roleplay/StoryBeatEditContext';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import {
  storyBeatAwaitsRewrite,
  canRetryStuckClipWrite,
  storyBeatTextLocked,
} from '@/hooks/roleplay/story-beat-edit';
import { RoleplayStillFrame } from '@/components/roleplay/sections/RoleplayStillFrame';
import FixAreaSessionChip from '@/components/fix-area/FixAreaSessionChip';
import {
  storyFaceMatchLabel,
  storyPoseMatchLabel,
  storyRealismLabel,
} from '@/lib/story/roleplay-pose-check';
import { STORY_MIN_FACE_MATCH, STORY_FACE_MATCH_WARN_BELOW } from '@/lib/face/match';
import { DEFAULT_MIN_POSE_MATCH } from '@/lib/pose/score';
import { pickedPostures } from '@/lib/pose/rig3d-posture-points';
import { useTakeHolds } from '@/hooks/roleplay/useTakeHolds';
import { shownBeat } from '@/lib/story/shown-takes';
import {
  beatMotionUrl,
  beatPreviewUrl,
  isBusyStatus,
} from '@/components/roleplay/roleplay-story-helpers';

// Three.js and the pose body load only when the Director opens.
const DirectorSheet = dynamic(() => import('@/components/director/DirectorSheet'), {
  ssr: false,
});

type Props = {
  beat: RoleplayStoryBeat;
  index: number;
  liveUrl: string | null;
  busy: boolean;
  onOpen?: () => void;
  onQueue?: (beat: RoleplayStoryBeat) => void;
  onCopy?: (beat: RoleplayStoryBeat) => void;
  onRetry?: (beat: RoleplayStoryBeat) => void;
  onRetryClip?: (beat: RoleplayStoryBeat) => void;
  onAnimate?: (beat: RoleplayStoryBeat) => void;
  /** Make a face close-up and a detail of the still for the film (useStoryCloseUps). */
  onCloseUps?: (beat: RoleplayStoryBeat) => void;
  /** The scene whose close-ups are being made. */
  closeUpsBusy?: boolean;
  onExtend?: (beat: RoleplayStoryBeat) => void;
  onSelectTake?: (beat: RoleplayStoryBeat, index: number) => void;
  onSelectClipTake?: (beat: RoleplayStoryBeat, index: number) => void;
  /** ⋯ → Fix an area…: paint over what's wrong in the shown still (fix-area.ts). */
  onFixArea?: (beat: RoleplayStoryBeat) => void;
  /** Right under the picture, before its title (Story's end line on the stage). */
  afterFrame?: ReactNode;
  onPoseChange?: (
    beat: RoleplayStoryBeat,
    patch: Pick<
      RoleplayStoryBeat,
      'poseLayout' | 'poseVariant' | 'posePhoto' | 'poseCamera' | 'poseLead' | 'poseLook'
    >
  ) => void;
};

/** Why entries of the menu are off, for a phone too: it shows no tooltip. */
const MenuNote = ({ children }: { children: ReactNode }) => (
  <p className="type-caption max-w-56 px-2 py-1 text-[var(--text-muted)]">{children}</p>
);

/**
 * One scene in the reel: its frame (tap for full size; prev / next takes), title, text, the
 * check lines, and one ⋯ menu for everything else (Edit scene, Pose…, Open full size, Queue
 * still, Animate, Play another still / clip, Extend, Copy prompt, Open in ComfyUI). Editing the
 * text or the pose opens the scene's side sheet.
 */
export function RoleplayStoryBeatCard({
  beat,
  index,
  liveUrl,
  busy,
  onOpen,
  onQueue,
  onCopy,
  onRetry,
  onRetryClip,
  onAnimate,
  onCloseUps,
  closeUpsBusy = false,
  onExtend,
  onSelectTake,
  onSelectClipTake,
  onFixArea,
  afterFrame = null,
  onPoseChange,
}: Props) {
  // What is drawn: without what the adult check holds. `beat` is the saved scene, for every action.
  const { beat: shown, still: stillHold, clip: clipHold } = shownBeat(beat, useTakeHolds());
  const clipHeld = clipHold?.why ?? null;
  const takes = roleplayStillTakes(shown);
  const take = takes[roleplayStillTakeIndex(beat)];
  const adultCheck = useGalleryJobEntry(take?.promptId)?.adultCheck;
  // Withheld, or waiting because the check gave no answer.
  const heldBack =
    stillHold !== null ||
    take?.adultHold === 'withheld' ||
    (take?.adultHold === 'checking' && adultCheckWaits(adultCheck));
  const shownLiveUrl = heldBack ? null : liveUrl;
  const edit = useStoryBeatEditActions();
  const [sheetOpen, setSheetOpen] = useState(false);
  const voice = useTakeCastVoice();
  const [addVoiceNote, setAddVoiceNote] = useState<string | null>(null);
  const [extendNote, setExtendNote] = useState<string | null>(null);
  const [extendSheetOpen, setExtendSheetOpen] = useState(false);
  const [mediaSheet, setMediaSheet] = useState<SlotMediaSheetKind | null>(null);
  const [directing, setDirecting] = useState(false);
  // Closed for good when its still becomes held: it doesn't open again by itself.
  if (directing && stillHold) setDirecting(false);
  const [mediaNote, setMediaNote] = useState<string | null>(null);
  const jobProgress = useClipJobProgress('story');
  const [sketchOpen, setSketchOpen] = useState(false);
  const media = edit?.media;
  const mediaBusyHere = media?.busy?.key === storyBeatKey(beat);
  const mediaWait =
    media?.busy && !mediaBusyHere ? 'Wait until the other tool finishes.' : undefined;
  const runMedia = (work: Promise<string | null>, done: string) => {
    setMediaNote(null);
    void work.then(error => setMediaNote(error ?? done));
  };
  const extendRequest = extendSheetOpen && edit && !clipHeld ? edit.extendRequestFor(beat) : null;
  const voiceKey = storyBeatKey(beat);
  const voiceNote = voice.noteFor(voiceKey);
  const takingVoice = voice.taking(voiceKey);
  // A line and a finished clip: a talking clip (the server says so if it has no sound).
  const canTakeVoice = Boolean(
    beat.line?.trim() && beat.clipStatus === 'completed' && beat.clipUrl?.trim()
  );
  const takeVoice = () => voice.take(voiceKey, beat.clipUrl ?? '', beat.castId);
  const rewriting = edit?.rewritingKey === storyBeatKey(beat);
  // The job in flight was sent with the text as it was — it cannot change underneath it.
  const textLocked = storyBeatTextLocked(beat) || rewriting;
  const awaitsRewrite = storyBeatAwaitsRewrite(beat);
  const stillsFull = sceneFull(beat, 'still');
  const clipsFull = sceneFull(beat, 'clip');
  const hasStill = takes.some(take => take.imageUrl?.trim() || take.promptId?.trim());
  const poseMatch = storyPoseMatchLabel(beat, DEFAULT_MIN_POSE_MATCH);
  const faceMatch = storyFaceMatchLabel(beat, {
    miss: STORY_MIN_FACE_MATCH,
    warn: STORY_FACE_MATCH_WARN_BELOW,
  });
  const realismMiss = storyRealismLabel(beat);
  const clipTakes = roleplayClipTakes(beat);
  const hasClipAttempt = clipTakes.some(
    take =>
      take.clipPromptId ||
      take.clipUrl ||
      take.clipStatus === 'completed' ||
      take.clipStatus === 'error' ||
      isBusyStatus(take.clipStatus)
  );
  const canQueue = Boolean(
    beat.prompt &&
    onQueue &&
    !beat.promptId &&
    !takes.some(
      take =>
        take.promptId ||
        take.imageUrl ||
        take.stillStatus === 'completed' ||
        take.stillStatus === 'error' ||
        isBusyStatus(take.stillStatus)
    )
  );
  const canCopy = Boolean(beat.prompt && onCopy);
  const canOpen = Boolean(beatPreviewUrl(shown, shownLiveUrl));
  const clipBusy =
    beat.clipStatus === 'writing' || beat.clipStatus === 'queued' || beat.clipStatus === 'running';
  const canAnimateStill = Boolean(
    onAnimate &&
    lastCompletedRoleplayStillUrl(shown) &&
    shown.stillStatus === 'completed' &&
    !hasClipAttempt &&
    !clipBusy
  );
  const canAnimateT2v = Boolean(
    onAnimate &&
    !stillHold &&
    beat.prompt?.trim() &&
    !canAnimateStill &&
    !hasClipAttempt &&
    !clipBusy
  );
  const canAnimate = canAnimateStill || canAnimateT2v;
  const canExtend = Boolean(onExtend && beat.clipStatus === 'completed' && beat.clipUrl?.trim());
  // The frame used to carry these as overlay buttons; they live in the menu now.
  const motionClip = Boolean(
    beatMotionUrl(shown) && looksLikeMotionUrl(beatMotionUrl(shown) ?? '')
  );
  const canRetryStillAction = Boolean(!motionClip && onRetry && canRetryRoleplayStill(beat));
  const canRetryClipAction = Boolean(
    onRetryClip && (canRetryRoleplayClip(beat) || canRetryStuckClipWrite(beat))
  );
  const stuckClipWrite = canRetryStuckClipWrite(beat);
  const retryClipClick = async () => {
    if (!onRetryClip) return;
    if (stuckClipWrite) {
      const ok = await confirmAction({
        title: 'Another tab or window may still be making this clip. Make it again?',
        confirmLabel: 'Make it again',
        cancelLabel: 'Cancel',
      });
      if (!ok) return;
    }
    onRetryClip(beat);
  };
  // The shown take's exact graph can go to ComfyUI's editor once it has rendered.
  const comfyPromptId =
    shown.stillStatus === 'completed' && beat.promptId?.trim() ? beat.promptId.trim() : '';
  const waitToRemove = Boolean(edit?.atWork(beat) || closeUpsBusy);
  // Also the still behind a clip: with eight of them nothing else could make room.
  const canRemoveStill = Boolean(edit && takes.length > 0);
  const canRemoveClip = Boolean(edit && clipTakes.length > 0);
  const openSheet = () => setSheetOpen(true);
  const stillTools = Boolean(
    media && shown.stillStatus === 'completed' && shown.imageUrl?.trim() && !heldBack
  );

  return (
    <li key={`${beat.id}-${beat.at}`}>
      <article className="space-y-2" data-testid="story-beat-card">
        {/* On a desk the scene's picture fits whole above Story's pinned "What happens next?"
            picker (its measured height, --sticky-bottom-height) and the header: the width is
            capped at 4/5 of that height, so the 4:5 frame keeps its shape and the menu stays on
            its corner (2026-12-11; it ran 598 px under the picker). On the stage the height is
            from where the picture starts on the page (--story-stage-top, useStoryStageTop), so
            the newest picture is whole as the page opens, not only once scrolled to. */}
        <div className="relative lg:mx-auto lg:max-w-[max(6rem,calc((100dvh-var(--story-stage-top,calc(var(--header-offset,4.35rem)+1.5rem))-var(--story-panel-rest,var(--sticky-bottom-height,0px))-var(--story-end-line,0px)-1rem)*0.8))]">
          <RoleplayStillFrame
            beat={shown}
            liveUrl={shownLiveUrl}
            clipHeld={clipHeld}
            onOpen={canOpen ? onOpen : undefined}
            onSelectTake={onSelectTake ? nextIndex => onSelectTake(beat, nextIndex) : undefined}
            onSelectClipTake={
              onSelectClipTake ? nextIndex => onSelectClipTake(beat, nextIndex) : undefined
            }
          />
          <ShotCardMenu
            label={beat.title}
            testId="story-beat-menu"
            className="absolute right-1.5 top-1.5 z-20"
          >
            <ShotCardMenuGroup>
              {edit ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || textLocked}
                  title={
                    textLocked
                      ? 'This scene is being written or queued — edit it once that is done.'
                      : undefined
                  }
                  data-testid="story-beat-edit"
                  onClick={openSheet}
                >
                  Edit scene
                </button>
              ) : null}
              {onPoseChange ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  data-testid="story-beat-pose-open"
                  onClick={openSheet}
                >
                  Pose…
                </button>
              ) : null}
              {canOpen && onOpen ? (
                <button type="button" className={SHOT_CARD_MENU_ITEM_CLASS} onClick={onOpen}>
                  Open full size
                </button>
              ) : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup label="Redo">
              {canQueue ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy}
                  onClick={() => onQueue?.(beat)}
                >
                  Queue still
                </button>
              ) : null}
              {canRetryStillAction ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || stillsFull}
                  title={stillsFull ? SCENE_FULL.still : 'Play another still with a new seed'}
                  data-testid="story-beat-retry"
                  onClick={() => onRetry?.(beat)}
                >
                  Play another still
                </button>
              ) : null}
              {canRetryClipAction ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || clipsFull}
                  title={clipsFull ? SCENE_FULL.clip : 'Play another clip with a new seed'}
                  data-testid="story-beat-retry-clip"
                  onClick={() => void retryClipClick()}
                >
                  {stuckClipWrite ? 'Retry clip' : 'Play another clip'}
                </button>
              ) : null}
              {stillsFull ? <MenuNote>{SCENE_FULL.still}</MenuNote> : null}
              {clipsFull ? <MenuNote>{SCENE_FULL.clip}</MenuNote> : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup label="Touch up the still">
              {onFixArea &&
              !heldBack &&
              beat.stillStatus === 'completed' &&
              beat.imageUrl?.trim() &&
              !looksLikeMotionUrl(beat.imageUrl) ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={stillsFull}
                  title={
                    stillsFull
                      ? SCENE_FULL.still
                      : 'Paint over a wrong hand, a stray object or a glitch and redraw only that area.'
                  }
                  data-testid="story-beat-fix-area"
                  onClick={() => onFixArea(beat)}
                >
                  Fix an area…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={stillsFull}
                  title={stillsFull ? SCENE_FULL.still : undefined}
                  data-testid="story-beat-sketch"
                  onClick={() => setSketchOpen(true)}
                >
                  Sketch over this still…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || stillsFull}
                  title={stillsFull ? SCENE_FULL.still : mediaWait}
                  data-testid="story-beat-relight"
                  onClick={() => setMediaSheet('relight')}
                >
                  Relight…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || stillsFull}
                  title={stillsFull ? SCENE_FULL.still : mediaWait}
                  data-testid="story-beat-upscale"
                  onClick={() =>
                    runMedia(
                      media.upscale(beat),
                      'Done — the 4K still is the shown take (the original is one take back).'
                    )
                  }
                >
                  Upscale to 4K
                </button>
              ) : null}
              {onCloseUps && lastCompletedRoleplayStillUrl(shown) ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || closeUpsBusy}
                  title="Two more shots of this moment for the film — a face close-up and a detail — cut in for a beat right after it. Two Edit 2511 passes, about a minute."
                  data-testid="story-beat-close-ups"
                  onClick={() => onCloseUps(beat)}
                >
                  {closeUpsBusy
                    ? 'Making close-ups…'
                    : beat.angles?.some(angle => angle.for === lastCompletedRoleplayStillUrl(beat))
                      ? 'Redo close-ups'
                      : 'Add close-ups'}
                </button>
              ) : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup label="Make it move">
              {canAnimate ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy}
                  onClick={() => onAnimate?.(beat)}
                >
                  {canAnimateStill ? 'Animate still' : 'Text to video'}
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipsFull}
                  title={clipsFull ? SCENE_FULL.clip : mediaWait}
                  data-testid="story-beat-moves"
                  onClick={() => setMediaSheet('moves')}
                >
                  Copy moves from a video…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipsFull}
                  title={
                    clipsFull
                      ? SCENE_FULL.clip
                      : (mediaWait ??
                        "Pose a few beats on the 3D body (or pick ready-made moves): the scene's person acts them out.")
                  }
                  data-testid="story-beat-director"
                  onClick={() => setDirecting(true)}
                >
                  Direct a move…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipsFull}
                  title={clipsFull ? SCENE_FULL.clip : mediaWait}
                  data-testid="story-beat-dance"
                  onClick={() => setMediaSheet('dance')}
                >
                  Dance to music…
                </button>
              ) : null}
              {media && stillTools ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipsFull}
                  title={clipsFull ? SCENE_FULL.clip : mediaWait}
                  data-testid="story-beat-lip-sync"
                  onClick={() => setMediaSheet('lip-sync')}
                >
                  Lip-sync to a recording…
                </button>
              ) : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup label="The clip">
              {canExtend ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || clipHeld !== null}
                  title={clipHeld ?? undefined}
                  onClick={() => onExtend?.(beat)}
                >
                  {continueClipActionLabel({
                    parentUrl: beat.clipUrl,
                    engine: engineIdForTool('roleplay', loadEngineSettings().engine),
                  })}
                </button>
              ) : null}
              {media && beat.clipStatus === 'completed' && beat.clipUrl?.trim() ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipHeld !== null || clipsFull}
                  title={clipHeld ?? (clipsFull ? SCENE_FULL.clip : mediaWait)}
                  data-testid="story-beat-finish"
                  onClick={() =>
                    runMedia(media.finish(beat), 'Done — the clip is sharper and smoother.')
                  }
                >
                  Sharpen &amp; smooth clip
                </button>
              ) : null}
              {media && beat.clipStatus === 'completed' && beat.clipUrl?.trim() ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipHeld !== null || clipsFull}
                  title={
                    clipHeld ??
                    (clipsFull
                      ? SCENE_FULL.clip
                      : (mediaWait ??
                        'Re-render the clip at low strength on WAN 2.2 for real skin, water and detail; motion and framing stay — several minutes.'))
                  }
                  data-testid="story-beat-realism"
                  onClick={() =>
                    runMedia(
                      media.realism(beat),
                      'Done — the clip looks more real (the original is in the Gallery).'
                    )
                  }
                >
                  Make more realistic
                </button>
              ) : null}
              {media && beat.clipStatus === 'completed' && beat.clipUrl?.trim() ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || media.busy !== null || clipHeld !== null || clipsFull}
                  title={
                    clipHeld ??
                    (clipsFull
                      ? SCENE_FULL.clip
                      : (mediaWait ??
                        'Repaint the clip in a look (anime, film noir… or your own words); its scene and motion stay — several minutes.'))
                  }
                  data-testid="story-beat-restyle"
                  onClick={() =>
                    openClipRestyle({
                      clipUrl: beat.clipUrl!.trim(),
                      run: choice =>
                        runMedia(
                          media.restyle(beat, choice),
                          'Done — the clip is in its new style (the original is in the Gallery).'
                        ),
                    })
                  }
                >
                  Restyle…
                </button>
              ) : null}
              {edit && beat.clipStatus === 'completed' && beat.clipUrl?.trim() ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || Boolean(edit.extending) || clipHeld !== null || clipsFull}
                  title={
                    clipHeld ??
                    (clipsFull
                      ? SCENE_FULL.clip
                      : 'Carry this clip on to about 30 seconds: what happens next is written from the scene and rendered in parts that continue from each other (a few minutes).')
                  }
                  data-testid="story-beat-extend"
                  onClick={() => setExtendSheetOpen(true)}
                >
                  {edit.extending?.key === storyBeatKey(beat)
                    ? 'Making it longer…'
                    : 'Make it 30 s'}
                </button>
              ) : null}
              {edit &&
              beat.clipStatus === 'completed' &&
              beat.clipUrl?.trim() &&
              !clipUrlIsVideo(beat.clipUrl, { promptId: beat.clipPromptId }) ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || Boolean(edit.voicingKey) || clipHeld !== null || clipsFull}
                  title={
                    clipHeld ??
                    (clipsFull
                      ? SCENE_FULL.clip
                      : 'Give this silent clip its sound — breathing, moans, the room — with the picture as it is. No words: the picture cannot move the lips.')
                  }
                  data-testid="story-beat-add-voice"
                  onClick={() => {
                    void edit
                      .voiceBeatClip(beat)
                      .then(error =>
                        setAddVoiceNote(error ?? 'Sound added — the clip now has its room sound.')
                      )
                      .catch(err =>
                        setAddVoiceNote(
                          err instanceof Error ? err.message : 'Could not add sound to the clip.'
                        )
                      );
                  }}
                >
                  {edit.voicingKey === storyBeatKey(beat) ? 'Adding sound…' : 'Add sound'}
                </button>
              ) : null}
              {canTakeVoice ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy || takingVoice || clipHeld !== null}
                  title={
                    clipHeld ??
                    "Keep this clip's voice on the Cast: their later talking clips speak in it."
                  }
                  data-testid="story-beat-take-voice"
                  onClick={() => void takeVoice()}
                >
                  Use this voice
                </button>
              ) : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup>
              {canCopy ? (
                <button
                  type="button"
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  disabled={busy}
                  onClick={() => onCopy?.(beat)}
                >
                  Copy prompt
                </button>
              ) : null}
              {comfyPromptId ? (
                <OpenInComfyButton
                  promptId={comfyPromptId}
                  className={SHOT_CARD_MENU_ITEM_CLASS}
                  testId="story-beat-open-in-comfy"
                />
              ) : null}
            </ShotCardMenuGroup>
            <ShotCardMenuGroup>
              {edit && canRemoveStill ? (
                <button
                  type="button"
                  className={SHOT_CARD_DANGER_MENU_ITEM_CLASS}
                  disabled={busy || waitToRemove}
                  title={waitToRemove ? SCENE_AT_WORK : undefined}
                  data-testid="story-beat-remove-still"
                  onClick={() => void edit.removeTake(beat, 'still')}
                >
                  Remove this still
                </button>
              ) : null}
              {edit && canRemoveClip ? (
                <button
                  type="button"
                  className={SHOT_CARD_DANGER_MENU_ITEM_CLASS}
                  disabled={busy || waitToRemove}
                  title={waitToRemove ? SCENE_AT_WORK : undefined}
                  data-testid="story-beat-remove-clip"
                  onClick={() => void edit.removeTake(beat, 'clip')}
                >
                  Remove this clip
                </button>
              ) : null}
              {waitToRemove && (canRemoveStill || canRemoveClip) ? (
                <MenuNote>{SCENE_AT_WORK}</MenuNote>
              ) : null}
            </ShotCardMenuGroup>
          </ShotCardMenu>
        </div>
        {afterFrame}
        <div className="space-y-1">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            <span className="type-caption mr-2 text-[var(--text-muted)]">{index + 1}.</span>
            {beat.title}
            {shown.stillStatus === 'completed' ? (
              <FixAreaSessionChip
                url={shown.imageUrl}
                className="ml-2 align-middle"
                testId="story-fix-area-chip"
              />
            ) : null}
          </p>
          <p className="type-caption text-[var(--text-muted)]">{beat.blurb}</p>
          {beat.line?.trim() ? (
            <p
              className="type-caption italic text-[var(--text-secondary)]"
              data-testid="story-beat-line-shown"
            >
              “{beat.line.trim()}”
            </p>
          ) : null}
          {media ? (
            <SketchSheet
              open={sketchOpen}
              stillUrl={shown.imageUrl?.trim() || null}
              onClose={() => setSketchOpen(false)}
              onUse={url =>
                runMedia(
                  media.applySketch(beat, url),
                  'Done — the sketch is the shown take (the original is one take back).'
                )
              }
              testId="story-sketch-sheet"
            />
          ) : null}
          {media && directing && !stillHold ? (
            <StoryDirector
              beat={beat}
              busy={media.busy !== null}
              onClose={() => setDirecting(false)}
              onRender={(video, options) =>
                runMedia(
                  media.moves(beat, video, options),
                  'Done — the clip now has the directed moves.'
                )
              }
            />
          ) : null}
          {media ? (
            <SlotMediaSheet
              kind={mediaSheet}
              onClose={() => setMediaSheet(null)}
              onMoves={(video, options) =>
                runMedia(
                  media.moves(beat, video, options),
                  'Done — the clip now has the copied moves.'
                )
              }
              onDance={(music, options) =>
                runMedia(
                  media.dance(beat, music, options),
                  'Done — the clip now dances to your song.'
                )
              }
              onLipSync={(audio, audio2) =>
                runMedia(
                  media.lipSync(beat, audio, audio2),
                  'Done — the clip now says your recording.'
                )
              }
              onRelight={look =>
                runMedia(
                  media.relight(beat, look),
                  'Done — the relit still is the shown take (the original is one take back).'
                )
              }
            />
          ) : null}
          {mediaWait ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-media-wait"
            >
              {mediaWait}
            </p>
          ) : null}
          {mediaBusyHere || mediaNote ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-media-note"
            >
              {mediaBusyHere
                ? `Working on it… ${jobProgress[storyBeatKey(beat)] ? `— ${jobProgress[storyBeatKey(beat)]}` : '(a few minutes)'}`
                : mediaNote}
            </p>
          ) : null}
          {edit && extendRequest ? (
            <ClipExtendSheet
              open
              onClose={() => setExtendSheetOpen(false)}
              request={extendRequest}
              onStart={choice => {
                setExtendNote(null);
                void edit
                  .extendBeatClip(beat, choice)
                  .then(error =>
                    setExtendNote(error ?? 'Done — the clip is now about 30 seconds.')
                  );
              }}
              testId="story-extend-sheet"
            />
          ) : null}
          {edit?.extending?.key === storyBeatKey(beat) ||
          extendNote ||
          edit?.extendResult?.key === storyBeatKey(beat) ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-extend-note"
            >
              {edit?.extending?.key === storyBeatKey(beat)
                ? edit.extending.note
                : (extendNote ?? edit?.extendResult?.text)}
            </p>
          ) : null}
          {edit?.voicingKey === storyBeatKey(beat) || addVoiceNote ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-add-voice-note"
            >
              {edit?.voicingKey === storyBeatKey(beat)
                ? 'Adding sound… (about a minute)'
                : addVoiceNote}
            </p>
          ) : null}
          {voiceNote ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-voice-note"
            >
              {voiceNote}
            </p>
          ) : null}
          {edit && awaitsRewrite ? (
            <div
              className="space-y-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
              data-testid="story-beat-rewrite"
            >
              <p className="type-caption text-[var(--text-muted)]">
                {rewriting
                  ? 'Writing this scene again from its new text…'
                  : beat.stillWriteInterrupted
                    ? 'Its still was not written.'
                    : hasStill
                      ? 'Scene text changed — the still shows the earlier text. Write it again to match; the earlier still stays as a take.'
                      : 'Scene text changed — its still has not been written yet.'}
              </p>
              <Button
                size="sm"
                // Secondary: one per edited scene, and Story has one solid button.
                variant="secondary"
                loading={rewriting}
                loadingLabel="Writing the scene again"
                disabled={busy || textLocked || stillsFull}
                data-testid="story-beat-rewrite-button"
                onClick={() => void edit.rewriteBeat(beat)}
              >
                Write and queue again
              </Button>
              {stillsFull && !textLocked ? (
                <p className="type-caption text-[var(--text-muted)]">{SCENE_FULL.still}</p>
              ) : null}
            </div>
          ) : null}
          {beat.stillTakeAutoPicked && takes.length > 1 ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              data-testid="story-take-autopicked"
            >
              Showing take {roleplayStillTakeIndex(beat) + 1} of {takes.length} — it did better in
              the checks than the newest. Tap another take to pick it yourself.
            </p>
          ) : null}
          {poseMatch ? (
            <p
              className={`type-caption ${
                poseMatch.miss
                  ? 'text-[var(--tint-warning-text,var(--text-muted))]'
                  : 'text-[var(--text-muted)]'
              }`}
              data-testid="story-pose-match"
            >
              {poseMatch.text}
            </p>
          ) : null}
          {poseMatch?.miss && beat.poseMatch?.missView ? (
            <PoseMissPanel view={beat.poseMatch.missView} testId="story-pose-miss" />
          ) : null}
          {faceMatch ? (
            <p
              className={`type-caption ${
                faceMatch.miss
                  ? 'text-[var(--tint-warning-text,var(--text-muted))]'
                  : 'text-[var(--text-muted)]'
              }`}
              data-testid="story-face-match"
            >
              {faceMatch.text}
            </p>
          ) : null}
          {realismMiss ? (
            <p
              className="type-caption text-[var(--tint-warning-text,var(--text-muted))]"
              data-testid="story-realism-miss"
            >
              {realismMiss.text}
            </p>
          ) : null}
          {heldBack ? (
            <p
              className="type-caption text-[var(--tint-danger-text)]"
              role="status"
              data-testid="story-beat-withheld"
            >
              {stillHold?.why ?? adultHoldMessage(adultCheck)}
            </p>
          ) : null}
          {clipHeld ? (
            <p
              className="type-caption text-[var(--tint-danger-text)]"
              role="status"
              data-testid="story-beat-clip-held"
            >
              {`The clip. ${clipHeld}`}
            </p>
          ) : null}
          {beat.shotCut?.note && beat.shotCut.promptId === beat.promptId ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-shot-cut"
            >
              {beat.shotCut.note}
            </p>
          ) : null}
          {beat.marksCheck?.note && beat.marksCheck.imageUrl === beat.imageUrl ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              role="status"
              data-testid="story-beat-marks-check"
            >
              {beat.marksCheck.note}
            </p>
          ) : null}
          {beat.referenceNote ? (
            <p
              className="type-caption text-[var(--tint-warning-text,var(--text-muted))]"
              role="status"
              data-testid="story-beat-reference-note"
            >
              {beat.referenceNote}
            </p>
          ) : null}
          <StillPromptCheckNote check={beat.promptCheck} testId="story-beat-prompt-check" />
        </div>
      </article>
      {sheetOpen ? (
        <StoryBeatSheet
          open
          onClose={() => setSheetOpen(false)}
          beat={beat}
          index={index}
          busy={busy}
          edit={edit}
          textLocked={textLocked}
          onPoseChange={onPoseChange}
        />
      ) : null}
    </li>
  );
}

/** The Director on a Story scene's still, for the scene's Cast member. */
function StoryDirector({
  beat,
  busy,
  onClose,
  onRender,
}: {
  beat: RoleplayStoryBeat;
  busy: boolean;
  onClose: () => void;
  onRender: (video: Blob, options: { motion: string; place?: string; seat?: string }) => void;
}) {
  const cast = beat.castId ? getCharacter(beat.castId) : undefined;
  return (
    <DirectorSheet
      open
      stillUrl={beat.imageUrl?.trim() || ''}
      castId={beat.castId}
      castName={cast?.name}
      body={dayPartnerNoun(cast ?? {}) === 'man' ? 'male' : 'female'}
      postures={pickedPostures(beat)}
      pose3d={beat.posePhoto?.rig3d}
      poseId={beat.posePhoto ? undefined : beat.poseLayout}
      busy={busy}
      onClose={onClose}
      onRender={onRender}
      testId="story-director"
    />
  );
}
