/**
 * Readiness of Play's optional checks and Cut extras, shared by server and client (pure).
 * The server fills it from ComfyUI object_info and the local ffmpeg; the UI renders it.
 */

import { insightFaceInstallCommand } from '../comfyui/node-pack-catalog';
import { NUDITY_MODEL_DOWNLOAD_MB } from '../adult/nudity-classifier';

/** The picture check's measured rates, as Settings says them (nudity-classifier.ts). */
const PICTURE_CHECK_RATES =
  'A second trigger that catches most unexpected results, not a guarantee: on 160 labelled pictures it missed 0 of 34 nude stills and 0 of 13 nude clips, and flagged 6 of 73 that were neither nude nor revealing.';

export type PlayCheckReadiness = {
  ready: boolean;
  /** Short status for the UI ("DWPreprocessor", "missing FaceEmbedDistance"). */
  detail: string;
  /** What to install when not ready. */
  install?: { name: string; url: string };
  /** A command to run on the ComfyUI machine (the pack is there but does not load). */
  command?: string;
  /** One more line about the command (where to run it, what else it may need). */
  note?: string;
  /** LM Studio can download a vision model from here (vision-model-download-server.ts). */
  offerVisionDownload?: boolean;
};

export type PlayChecksReadiness = {
  /** False when ComfyUI could not be reached at all (the other fields are then unknown). */
  comfyReachable: boolean;
  pose: PlayCheckReadiness;
  face: PlayCheckReadiness;
  cutTitles: PlayCheckReadiness;
  /** Vision model for still review (Auto-review, Look tile roles); absent on older probes. */
  review?: PlayCheckReadiness;
  /**
   * The adult-appearance gate on adult Day / Story stills (adult-appearance-gate.ts). Always on;
   * with no vision model, adult stills are withheld (none is shown unchecked).
   */
  adultGate?: PlayCheckReadiness;
  /**
   * The picture check (nudity-classifier.ts): a small local nudity classifier that sends a take
   * to the adult check whatever its prompt said. Absent on older probes.
   */
  pictureCheck?: PlayCheckReadiness;
  /** The face pass on talking clips (ReActor + a CodeFormer / GFPGAN model); absent on older probes. */
  talkFace?: PlayCheckReadiness;
  /** Score this film (ACE-Step 1.5 nodes + model); absent on older probes. */
  filmScore?: PlayCheckReadiness;
};

export const DWPOSE_PACK = {
  name: 'comfyui_controlnet_aux',
  url: 'https://github.com/Fannovel16/comfyui_controlnet_aux',
};

export const REACTOR_PACK = {
  name: 'ComfyUI-ReActor',
  url: 'https://github.com/Gourieff/ComfyUI-ReActor',
};

export const FACE_ANALYSIS_PACK = {
  name: 'ComfyUI_FaceAnalysis',
  url: 'https://github.com/cubiq/ComfyUI_FaceAnalysis',
};

/**
 * ComfyUI_FaceAnalysis refuses to load without InsightFace (or dlib): installed through the
 * Manager, the pack is there but its nodes never show up. The fix is the Python package, in the
 * Python ComfyUI runs on.
 */
// One copy, shared with the Switching ComfyUI assistant (comfyui/node-pack-catalog.ts).
export { insightFaceInstallCommand };

/** Build readiness from which nodes ComfyUI reported and what ffmpeg can do. */
export function buildPlayChecksReadiness(input: {
  comfyReachable: boolean;
  poseNode: string | null;
  faceNodes: { models: boolean; distance: boolean; previewAny: boolean };
  ffmpeg: { available: boolean; drawtext: boolean; font: boolean };
  /** Which vision model still review will use, and where it came from. */
  vision?: {
    llmEnabled: boolean;
    model?: string;
    source?: 'session' | 'env' | 'detected';
    /** The LLM server is LM Studio, which can download a vision model for the player. */
    lmStudio?: boolean;
  };
  /** Packs ComfyUI-Manager lists as installed and enabled (null: no Manager to ask). */
  installedPacks?: { faceAnalysis: boolean; controlnetAux: boolean } | null;
  /** ComfyUI's /system_stats: which Python to name in a command. */
  system?: { os?: string | null; embeddedPython?: boolean } | null;
  /** ReActorRestoreFace and the restore models it lists (null: not probed). */
  faceRestore?: { node: boolean; models: string[] } | null;
  /** ACE-Step 1.5 nodes and model (null: not probed; model null: could not tell). */
  filmScore?: { nodes: boolean; model: boolean | null } | null;
  /** The picture check's state on this server (nudity-classifier-server nudityClassifierStatus). */
  pictureCheck?: {
    enabled: boolean;
    /** The e2e harness's words-only switch (a Playwright build only). */
    wordsOnly?: boolean;
    loaded: boolean;
    backend: string | null;
    /** Why the reads run on onnxruntime-web rather than onnxruntime-node (absent otherwise). */
    backendWhy?: string;
    lastError?: string;
    /**
     * The model files (nudity-classifier-server nudityModelStatus). Missing on an older server:
     * then the row can't say the model is there, and says so.
     */
    model?: {
      state: 'off' | 'bundled' | 'downloaded' | 'fetching' | 'missing' | 'mismatch';
      files?: string[];
      lastError?: string;
    } | null;
  } | null;
}): PlayChecksReadiness {
  const { faceNodes, ffmpeg } = input;
  const faceMissing = [
    faceNodes.models ? null : 'FaceAnalysisModels',
    faceNodes.distance ? null : 'FaceEmbedDistance',
  ].filter((name): name is string => Boolean(name));
  const faceReady = input.comfyReachable && faceMissing.length === 0 && faceNodes.previewAny;
  const vision = input.vision;
  const review: PlayCheckReadiness | undefined = !vision
    ? undefined
    : !vision.llmEnabled
      ? { ready: false, detail: 'LLM is off (LLM_ENABLED)' }
      : vision.model
        ? {
            ready: true,
            detail:
              vision.source === 'detected'
                ? `${vision.model} (found on the LLM server)`
                : vision.source === 'session'
                  ? `${vision.model} (Settings → LLM)`
                  : `${vision.model} (LLM_VISION_MODEL)`,
          }
        : vision.lmStudio
          ? {
              ready: false,
              detail: 'no vision model in LM Studio — download one below',
              offerVisionDownload: true,
            }
          : {
              ready: false,
              detail: 'no vision model on the LLM server — pull one (e.g. qwen2.5vl or gemma3)',
            };
  const adultGate: PlayCheckReadiness | undefined = !vision
    ? undefined
    : review?.ready
      ? {
          ready: true,
          detail: `always on — every adult still is checked with ${vision.model} before it is shown`,
        }
      : {
          ready: false,
          detail:
            'no vision model — adult stills are withheld until one is set up (none is shown unchecked), and ordinary pictures wait before they leave the app',
        };
  const picture = input.pictureCheck;
  const pictureCheck: PlayCheckReadiness | undefined = !picture
    ? undefined
    : pictureCheckReadiness(picture);
  const restore = input.faceRestore;
  const restoreModel = restore?.models.find(name => /codeformer|gfpgan/i.test(name));
  const talkFace: PlayCheckReadiness | undefined = !restore
    ? undefined
    : !input.comfyReachable
      ? { ready: false, detail: 'ComfyUI unreachable' }
      : !restore.node
        ? {
            ready: false,
            detail: 'not installed — talking clips can smear the mouth in some frames',
            install: REACTOR_PACK,
          }
        : restoreModel
          ? { ready: true, detail: `ReActor + ${restoreModel}` }
          : {
              ready: false,
              detail:
                'ReActor has no face restore model — download “CodeFormer face restore” under Settings → ComfyUI → Models',
            };
  const score = input.filmScore;
  const filmScore: PlayCheckReadiness | undefined = !score
    ? undefined
    : !input.comfyReachable
      ? { ready: false, detail: 'ComfyUI unreachable' }
      : !score.nodes
        ? {
            ready: false,
            detail: 'ComfyUI is too old for the ACE-Step 1.5 audio nodes — update it',
          }
        : score.model === false
          ? {
              ready: false,
              detail:
                'no model — download “ACE-Step 1.5 (film scores)” under Settings → ComfyUI → Models (10 GB)',
            }
          : { ready: true, detail: 'ACE-Step 1.5 — Cut options → Score this film' };
  return {
    ...(review ? { review } : {}),
    ...(talkFace ? { talkFace } : {}),
    ...(filmScore ? { filmScore } : {}),
    ...(adultGate ? { adultGate } : {}),
    ...(pictureCheck ? { pictureCheck } : {}),
    comfyReachable: input.comfyReachable,
    pose: input.poseNode
      ? { ready: true, detail: input.poseNode }
      : input.comfyReachable && input.installedPacks?.controlnetAux
        ? {
            ready: false,
            detail:
              'comfyui_controlnet_aux is installed but its nodes did not load — the ComfyUI log names the error (usually a missing Python package); fix it and restart ComfyUI',
          }
        : {
            ready: false,
            detail: input.comfyReachable ? 'DWPose not installed' : 'ComfyUI unreachable',
            ...(input.comfyReachable ? { install: DWPOSE_PACK } : {}),
          },
    face: faceReady
      ? { ready: true, detail: 'FaceAnalysis (InsightFace)' }
      : input.comfyReachable && faceMissing.length > 0 && input.installedPacks?.faceAnalysis
        ? {
            ready: false,
            detail:
              'ComfyUI_FaceAnalysis is installed but does not load — its InsightFace Python package is missing',
            ...insightFaceInstallCommand(input.system),
          }
        : {
            ready: false,
            detail: !input.comfyReachable
              ? 'ComfyUI unreachable'
              : faceMissing.length > 0
                ? `missing ${faceMissing.join(', ')}`
                : 'needs a newer ComfyUI (PreviewAny node)',
            ...(input.comfyReachable && faceMissing.length > 0
              ? { install: FACE_ANALYSIS_PACK }
              : {}),
          },
    cutTitles: !ffmpeg.available
      ? { ready: false, detail: 'no server ffmpeg — browser Cut draws titles instead' }
      : !ffmpeg.drawtext
        ? {
            ready: false,
            detail: 'server ffmpeg lacks drawtext — browser Cut draws titles instead',
          }
        : !ffmpeg.font
          ? { ready: false, detail: 'no font for titles — set FILM_FONT_FILE' }
          : { ready: true, detail: 'server ffmpeg + font' },
  };
}

/** Until the picture check can run, every take is held for the adult check. */
const PICTURE_CHECK_HELD = 'every take goes to the adult check until it is';

/**
 * The picture check's row: ready only once the model's files are there and pass the model
 * integrity check (2026-12-08: it said ready before the model was downloaded).
 */
function pictureCheckReadiness(
  picture: NonNullable<Parameters<typeof buildPlayChecksReadiness>[0]['pictureCheck']>
): PlayCheckReadiness {
  if (picture.wordsOnly) {
    return { ready: false, detail: 'words only (a test build) — only the words decide' };
  }
  if (!picture.enabled) {
    return {
      ready: false,
      detail:
        'switched off on this server (CASTCUT_NUDITY_CLASSIFIER=off) — every take goes to the adult check',
    };
  }
  const model = picture.model;
  const fix = 'Settings → Overview → Heal & ready';
  if (!model) {
    return {
      ready: false,
      detail: `the model's state could not be read — ${PICTURE_CHECK_HELD} known to be ready`,
    };
  }
  if (model.state === 'mismatch') {
    return {
      ready: false,
      detail: `model integrity check failed (${(model.files ?? []).join(', ') || 'a model file'}) — ${PICTURE_CHECK_HELD} re-fetched from ${fix}`,
    };
  }
  if (model.state === 'fetching') {
    return {
      ready: false,
      detail: `downloading the model (~${NUDITY_MODEL_DOWNLOAD_MB} MB) — ${PICTURE_CHECK_HELD} ready`,
    };
  }
  if (model.state === 'missing' || model.state === 'off') {
    const why = model.lastError ?? picture.lastError;
    return {
      ready: false,
      detail: `model not downloaded (~${NUDITY_MODEL_DOWNLOAD_MB} MB)${why ? ` — the last try failed: ${why}` : ''} — it is fetched on the first take, or now from ${fix}; ${PICTURE_CHECK_HELD} there`,
    };
  }
  if (picture.lastError && !picture.loaded) {
    return {
      ready: false,
      detail: `the model could not be loaded (${picture.lastError}) — ${PICTURE_CHECK_HELD} loaded`,
    };
  }
  const where = model.state === 'bundled' ? 'ships with the app' : 'downloaded';
  return {
    ready: true,
    detail: picture.loaded
      ? `every still and clip is read (${picture.backend}${picture.backendWhy ? ` — ${picture.backendWhy}` : ''}; model ${where}, integrity checked); a flag sends it to the adult check. ${PICTURE_CHECK_RATES}`
      : `model ${where} and integrity checked; it loads on the first take. ${PICTURE_CHECK_RATES}`,
  };
}

/** One line for Day's Auto-review chip: what the review will and won't check. */
export function summarizePlayChecks(readiness: PlayChecksReadiness | null): string | null {
  if (!readiness) return null;
  if (!readiness.comfyReachable) return 'Pose / face checks: ComfyUI unreachable.';
  const on = [readiness.pose.ready ? 'pose' : null, readiness.face.ready ? 'face' : null].filter(
    Boolean
  );
  const off = [
    readiness.pose.ready ? null : `pose (${readiness.pose.install?.name ?? readiness.pose.detail})`,
    readiness.face.ready ? null : `face (${readiness.face.install?.name ?? readiness.face.detail})`,
  ].filter(Boolean);
  if (off.length === 0) return 'Pose and face checks ready.';
  return `${on.length ? `${on.join(' + ')} check ready; ` : ''}off: ${off.join(', ')} — install to enable.`;
}
