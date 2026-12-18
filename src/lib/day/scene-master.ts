/**
 * A script scene shot from one master (the flagship, 2026-11-17: "it looks a little jumpy but way
 * more consistent"). The scene's wide shot of the two of them is its master; every other shot
 * is cut from it — the two-shot, closer on her, closer on him — and given its detail back by
 * Qwen-Image 2.1 from the cut itself, so the place, the light, what they hold and where each
 * stands are the master's in every shot. Rendered one by one, the stairwell's shots each had
 * their own wall, light and lamp, and swapped who stood where. Pure.
 */

import { slotReactor } from './clip-direction';
import { keptTakeOf, type SavedScene } from './scenes';
import { keptMasterCutHolds } from './take-made-from';
import type { SavedScript } from './scene-scripts';
import { shotsForScene } from './script-shots';

/** What a shot cuts from its master: both, or one of them; how close. */
export type MasterCut = { who: 'both' | 'lead' | 'partner'; shot: 'waist' | 'head' };

/**
 * Who a take cut from its master shows, read from its id (`master-<who>-<shot>-…`, the server
 * run's cut step and Shoot from the masters; a cut's still carries it as its prompt id). Null for
 * any other take.
 */
export function masterCutWhoOf(takeId: string | null | undefined): MasterCut['who'] | null {
  return masterCutOfTakeId(takeId)?.who ?? null;
}

/** The cut a take cut from its master is, read from its id (`master-<who>-<shot>-…`); else null. */
export function masterCutOfTakeId(takeId: string | null | undefined): MasterCut | null {
  const match = /^master-(both|lead|partner)-(waist|head)-/.exec(takeId?.trim() ?? '');
  return match ? { who: match[1] as MasterCut['who'], shot: match[2] as MasterCut['shot'] } : null;
}

/** The script scene a Scene belongs to (its shots share a master). */
export function sceneMasterGroup(scene: SavedScene): string | null {
  const from = scene.fromScript;
  return from?.scriptId && from.sceneId ? `${from.scriptId}|${from.sceneId}` : null;
}

function isEstablishing(scene: SavedScene): boolean {
  return /·\s*Establishing\s*$/i.test(scene.name);
}

/** Each script scene's master: its wide shot of the two of them, with a kept take. */
export function sceneMasters(scenes: readonly SavedScene[]): Map<string, SavedScene> {
  const out = new Map<string, SavedScene>();
  for (const scene of scenes) {
    const group = sceneMasterGroup(scene);
    if (!group || out.has(group) || !isEstablishing(scene)) continue;
    if (scene.allowCompanions !== true || !scene.keptTakeId) continue;
    out.set(group, scene);
  }
  return out;
}

/**
 * The cut a shot takes from its scene's master; null for the master itself, a shot of the place
 * alone, or a wide of its own. A two-shot is both of them (waist up — two don't fit a head
 * shot); a close reaction is the one who reacts; her alone is her.
 */
export function masterCutFor(scene: SavedScene, leadName?: string): MasterCut | null {
  if (isEstablishing(scene) || scene.slot.placeOnly) return null;
  const framing = scene.slot.poseCamera?.shot;
  if (framing === 'full') return null;
  const shot: MasterCut['shot'] = framing === 'head' ? 'head' : 'waist';
  if (scene.allowCompanions !== true) return { who: 'lead', shot };
  if (shot === 'head') {
    // The partner's own line framed close: their close-up, in place of the two-shot (issue #112,
    // the owner's choice 2026-12-10: "A, close lines, replace"). A line framed wider stays the
    // two of them.
    if (scene.slot.partnerLine?.trim() && !scene.slot.line?.trim()) {
      return { who: 'partner', shot: 'head' };
    }
    const reactor = slotReactor(scene.slot);
    if (reactor) {
      const lead = leadName?.trim().toLowerCase();
      return { who: lead && reactor.toLowerCase() === lead ? 'lead' : 'partner', shot: 'head' };
    }
  }
  return { who: 'both', shot: 'waist' };
}

/** What the detail pass is told: the cut kept exactly, only sharper. */
export const MASTER_CUT_KEEP_PROMPT =
  '<image1> is the photograph to keep: keep it exactly — the same people in the same places and poses, the same hands and whatever they hold, the same room, the same light and the same framing. ' +
  '<image2> is only the woman’s face and hair, <image3> only the man’s face and hair: those are the faces in <image1>. ' +
  'Make <image1> a sharp, detailed, natural photograph — real skin texture, crisp edges. Change nothing else; nothing added, removed or moved.';

/** The same for a master of her alone (a covered moment's solo wide, Short, 2026-12-03). */
export const MASTER_CUT_KEEP_PROMPT_SOLO =
  '<image1> is the photograph to keep: keep it exactly — the same woman in the same place and pose, the same hands and whatever she holds, the same room, the same light and the same framing. ' +
  '<image2> is only her face and hair: that is the face in <image1>. ' +
  'Make <image1> a sharp, detailed, natural photograph — real skin texture, crisp edges. Change nothing else; nothing added, removed or moved.';

/** How much of the cut is drawn again: enough to restore detail, too little to move anything. */
export const MASTER_CUT_START_SIGMA = 0.85;

type Node = { class_type: string; inputs: Record<string, unknown> };

/**
 * The detail pass, from the master's own Qwen-Image 2.1 graph (its models and the two faces it
 * was given): the cut is the picture to keep and the starting latent (from MASTER_CUT_START_SIGMA
 * on its schedule). Null when the graph isn't one.
 */
export function buildMasterCutDetailGraph(
  masterGraph: Record<string, unknown>,
  cutImage: string,
  seed: number
): Record<string, Node> | null {
  const graph = JSON.parse(JSON.stringify(masterGraph)) as Record<string, Node>;
  const entries = Object.entries(graph);
  // ComfyUI's encoder, or Castcut's pack node that stands in for it at cfg 1 (castcut/nodes.ts
  // withCastcutQwen21Encode) — every 2.1 render since the pack's 1.10.0, whose masters were all
  // "no detail-pass settings" until this read it too (live 2026-12-03). Its pictures are
  // `image_N`, the core node's `images.image_N`.
  const encode = entries.find(
    ([, node]) =>
      node?.class_type === 'TextEncodeQwenImage21' ||
      node?.class_type === 'CastcutEncodeQwenImage21'
  );
  const vae = entries.find(([, node]) => node?.class_type === 'VAELoader')?.[0];
  const sampler = entries.find(([, node]) => node?.class_type === 'SamplerCustomAdvanced')?.[1];
  const sigmas = entries.find(([, node]) => node?.class_type === 'ManualSigmas')?.[1];
  if (!encode || !vae || !sampler || !sigmas) return null;
  const inputs = encode[1].inputs;
  const image = (n: number) =>
    encode[1].class_type === 'CastcutEncodeQwenImage21' ? `image_${n}` : `images.image_${n}`;
  const faceOfLead = inputs[image(1)];
  const faceOfPartner = inputs[image(2)];
  for (const key of Object.keys(inputs))
    if (/^(?:images\.)?image_\d+$/.test(key)) delete inputs[key];
  graph.mastercut = { class_type: 'LoadImage', inputs: { image: cutImage } };
  graph.mastercutlatent = {
    class_type: 'VAEEncode',
    inputs: { pixels: ['mastercut', 0], vae: [vae, 0] },
  };
  inputs.prompt = faceOfPartner ? MASTER_CUT_KEEP_PROMPT : MASTER_CUT_KEEP_PROMPT_SOLO;
  inputs[image(1)] = ['mastercut', 0];
  if (faceOfLead) inputs[image(2)] = faceOfLead;
  if (faceOfPartner) inputs[image(3)] = faceOfPartner;
  sampler.inputs.latent_image = ['mastercutlatent', 0];
  const schedule = String(sigmas.inputs.sigmas ?? '')
    .split(',')
    .map(value => Number(value.trim()))
    .filter(value => Number.isFinite(value));
  const tail = schedule.filter(value => value <= MASTER_CUT_START_SIGMA + 1e-6);
  sigmas.inputs.sigmas = (tail.length >= 2 ? tail : [MASTER_CUT_START_SIGMA, 0.4, 0])
    .map(value => value.toFixed(6))
    .join(', ');
  for (const node of Object.values(graph)) {
    if (node.class_type === 'RandomNoise') node.inputs.noise_seed = seed;
    if (node.class_type === 'SaveImage') node.inputs.filename_prefix = 'Castcut-master-cut';
    // The empty latent the master started from is no longer used.
  }
  for (const [id, node] of Object.entries(graph)) {
    if (node.class_type === 'EmptyLatentImage') delete graph[id];
  }
  return graph;
}

/**
 * The pictures a master's graph loaded, in graph order: a face-finished master (Edit 2511) loads
 * the still it finished first — that still's own graph is the Qwen-Image 2.1 one the detail pass
 * is built from (the flagship's remade masters, 2026-11-18, all face-finished, were cut plain).
 */
export function masterGraphSources(graph: Record<string, unknown> | null | undefined): string[] {
  if (!graph) return [];
  return Object.entries(graph)
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([, node]) => node as Partial<Node>)
    .filter(node => node?.class_type === 'LoadImage' && typeof node.inputs?.image === 'string')
    .map(node => String(node.inputs!.image));
}

const sameCut = (a: MasterCut | null, b: MasterCut | null) =>
  !!a && !!b && a.who === b.who && a.shot === b.shot;

/** Script order within a scene: 7B before 7C. */
const shotLabel = (scene: SavedScene) => scene.name.split(' ')[0] ?? scene.name;

/**
 * Each shot's cut in script order, no two in a row the same (the flagship's stairwell,
 * 2026-11-17: "a little jumpy" — two two-shots back to back from one master are a jump cut).
 * A repeat goes closer: on her while she has a line, on him listening when she hasn't.
 */
export function masterCutsInOrder(
  shots: readonly SavedScene[],
  leadName?: string,
  /**
   * A shot whose kept cut holds (take-made-from.ts keptMasterCutHolds): that cut, kept as it is,
   * and the shots beside it planned from it — never the same cut twice in a row (#112: shots cut
   * before the partner's close-up rule keep their cut, 2026-12-10).
   */
  held?: (scene: SavedScene) => MasterCut | null
): Map<string, MasterCut> {
  const out = new Map<string, MasterCut>();
  const ordered = [...shots].sort((a, b) =>
    shotLabel(a).localeCompare(shotLabel(b), undefined, { numeric: true })
  );
  let previous: MasterCut | null = null;
  for (const scene of ordered) {
    const kept = held?.(scene);
    if (kept) {
      out.set(scene.id, kept);
      previous = kept;
      continue;
    }
    let cut = masterCutFor(scene, leadName);
    if (cut && sameCut(cut, previous)) {
      const speaks = !!scene.slot.line?.trim();
      const closer: MasterCut =
        cut.who === 'both' && scene.allowCompanions === true
          ? { who: speaks ? 'lead' : 'partner', shot: 'head' }
          : { who: cut.who, shot: cut.shot === 'head' ? 'waist' : 'head' };
      cut = closer;
    }
    if (cut) out.set(scene.id, cut);
    previous = cut;
  }
  return out;
}

/** A PNG's width and height, from its header. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The `held` of {@link masterCutsInOrder} for one master, the one rule for Shoot from the masters
 * and a Short run's covered moments: a shot whose kept cut holds (take-made-from.ts
 * keptMasterCutHolds — by hand, or from this master take with its shot unchanged) keeps that cut,
 * read from its id. A held take whose id doesn't say its cut (no code makes one today: both cut
 * steps name it `master-<who>-<shot>-…`) is planned by the rule, and still left as it is.
 */
export function heldMasterCut(
  master: SavedScene,
  scenes: readonly SavedScene[]
): (scene: SavedScene) => MasterCut | null {
  const masterTake = keptTakeOf(master);
  return scene =>
    masterTake && keptMasterCutHolds(scene, masterTake, scenes)
      ? masterCutOfTakeId(scene.keptTakeId)
      : null;
}

/** A shot of a covered moment to cut from its master: which Scene is the master, and the cut. */
export type CoveredMasterCut = MasterCut & { master: string };

/**
 * A Short's covered moments (Cover this moment, 2026-12-03) shot from one master: each scene with
 * a `cover` shot has its wide (its first full shot's Scene) as the master — her alone too, unlike
 * Scene's masters (sceneMasters wants the two of them) — and its other shots' Scenes cut from it,
 * in order, no two cuts in a row the same (masterCutsInOrder). A Scene that is a card (the moment's
 * own, `fromDaySlot`) is never cut. By Scene id. Pure.
 */
export function coveredMasterCuts(
  script: Pick<SavedScript, 'shots'>,
  scenes: readonly SavedScene[],
  leadName?: string
): Record<string, CoveredMasterCut> {
  const byId = new Map(scenes.map(scene => [scene.id, scene]));
  const covered = [
    ...new Set((script.shots ?? []).filter(shot => shot.cover).map(shot => shot.sceneId)),
  ];
  const out: Record<string, CoveredMasterCut> = {};
  for (const sceneId of covered) {
    const shots = shotsForScene(script.shots, sceneId);
    const wide = shots.find(shot => shot.framing === 'full' && shot.madeSceneId);
    const master = wide ? byId.get(wide.madeSceneId!) : undefined;
    if (!master) continue;
    const targets = shots
      .filter(shot => shot !== wide && shot.madeSceneId)
      .map(shot => byId.get(shot.madeSceneId!))
      .filter((scene): scene is SavedScene => Boolean(scene) && !scene!.fromDaySlot);
    // In the script's shot order (masterCutsInOrder sorts by label; these are in order already),
    // planned around the cuts kept (#112: a cut made before a rule changed stays, and a new cut
    // beside it isn't the same cut).
    const cuts = masterCutsInOrder(targets, leadName, heldMasterCut(master, scenes));
    for (const target of targets) {
      const cut = cuts.get(target.id);
      if (cut) out[target.id] = { ...cut, master: master.id };
    }
  }
  return out;
}
