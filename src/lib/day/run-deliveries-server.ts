/**
 * How each line of a run is said (line-delivery.ts), written before the run renders its first take
 * (2026-12-06): asked during the run, the LLM had to load beside ComfyUI's models, and a load that
 * failed read the line flat. Before it starts, ComfyUI is idle and the LLM's room is made the usual
 * way (llm-room-server.ts). A clip reads its line's delivery from here; a line written since (an
 * edit mid-run) is asked when its clip is made, as before.
 */
import type { CharacterRecord } from '@/lib/character/os';
import { castVoiceOf } from '@/lib/cast/voice';
import { DELIVERY_BATCH, type LineDeliveryAsk } from '@/lib/film/line-delivery';
import { writeLineDeliveries } from '@/lib/film/line-delivery-server';
import {
  LLM_FALLBACK_REASON_TEXT,
  llmFailureReason,
  type LlmFallbackReason,
} from '@/lib/llm/fallback-tally';
import type { LlmRequestOptions } from '@/lib/llm/request-options';
import { normalizeSpokenLine } from '@/lib/video/ltx25-renderer';
import { episodeAnimates } from './episode-run';
import { dayPartnerNoun, inventedDayPartner } from './partner';
import type { RunBundle } from './run-bundle';
import type { SceneRun } from './scene-run';

/** The line a shot's clip says, as the clip picks it: hers, else the partner's. */
export function runDeliveryLine(slot: { line?: string; partnerLine?: string }): string {
  return normalizeSpokenLine(slot.line) || normalizeSpokenLine(slot.partnerLine);
}

/**
 * What it did says of a clip whose line had a delivery written before the run but can't take
 * one (issue #281: an LTX-2.5 talking clip, two people talking): null when nothing was written
 * for it, or it isn't such a clip.
 */
export function unusedDeliveryNote(
  unfit: 'ltx' | 'conversation' | undefined,
  byLine: Record<string, string> | undefined,
  slot: { line?: string; partnerLine?: string }
): string | null {
  if (!unfit || !byLine) return null;
  const delivery = byLine[runDeliveryKey(runDeliveryLine(slot))]?.trim();
  if (!delivery) return null;
  const clip = unfit === 'ltx' ? 'an LTX-2.5 talking clip' : 'a clip of two people talking';
  return `the written delivery (“${delivery}”) went unused — ${clip} can’t take one`;
}

/** A line's key: its words, spaced and cased alike (the clip asks with the same words). */
export function runDeliveryKey(text: string): string {
  return normalizeSpokenLine(text).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The lines this run's clips will say, one ask each (a line said twice is asked once): a kept
 * take the run animates, with a line and no tone set by hand, said by someone with a kept voice
 * (the delivery is only for the voice engine's read in it — with none, never read: issue #281).
 * Speaker and context as the clip asks them (day-animate-run.ts).
 */
export function runDeliveryAsks(
  bundle: Pick<RunBundle, 'scenes' | 'cast' | 'castId'> & {
    queue?: { shared?: { activeCharacterId?: string | null } };
  },
  run: Pick<SceneRun, 'auto'> | undefined
): LineDeliveryAsk[] {
  if (!run?.auto?.keep || !run.auto.animate) return [];
  const castById = new Map(bundle.cast.map(record => [record.id, record]));
  const lookup = (id: string | null | undefined) =>
    (id ? castById.get(id) : undefined) as CharacterRecord | undefined;
  const leadId = bundle.queue?.shared?.activeCharacterId || bundle.castId;
  const lead = lookup(bundle.queue?.shared?.activeCharacterId) ?? lookup(bundle.castId);
  const manLead = dayPartnerNoun(lead ?? {}) === 'man';
  const asks = new Map<string, LineDeliveryAsk>();
  for (const scene of bundle.scenes) {
    const slot = scene.slot;
    if (slot.placeOnly || slot.lineTone || !episodeAnimates(run.auto, slot)) continue;
    const leadLine = normalizeSpokenLine(slot.line);
    const partnerLine = leadLine ? '' : normalizeSpokenLine(slot.partnerLine);
    const text = runDeliveryLine(slot);
    if (!text || asks.has(runDeliveryKey(text))) continue;
    // Whose voice reads it, as the clip picks it: the partner's for their line, else the lead's.
    const partnerId = scene.partnerCharacterId?.trim();
    if (!castVoiceOf(partnerLine && partnerId ? partnerId : leadId, lookup)) continue;
    const partner = lookup(partnerId);
    const partnerNoun = partner
      ? dayPartnerNoun(partner)
      : inventedDayPartner(scene.partnerCharacterId)?.noun;
    const speaker = partnerLine
      ? partner?.name || (partnerNoun === 'woman' ? 'She' : 'He')
      : lead?.name || (manLead ? 'He' : 'She');
    asks.set(runDeliveryKey(text), {
      id: String(asks.size + 1),
      speaker,
      text,
      context: (slot.sceneHints ?? '').replace(/\S+ says: “[^”]*”/g, '').trim(),
    });
  }
  return [...asks.values()];
}

export type RunDeliveries = {
  /** Line key → how it's said. */
  byLine: Record<string, string>;
  /** Lines asked, and those that came back with none (the LLM gave up): said in What it did. */
  asked: number;
  missed: number;
  reason?: LlmFallbackReason;
};

/** Every line's delivery, DELIVERY_BATCH lines a call. A failed batch is counted, not thrown. */
export async function prepareRunDeliveries(
  asks: readonly LineDeliveryAsk[],
  llm: LlmRequestOptions | undefined,
  write: typeof writeLineDeliveries = writeLineDeliveries
): Promise<RunDeliveries> {
  const byLine: Record<string, string> = {};
  let reason: LlmFallbackReason | undefined;
  for (let at = 0; at < asks.length; at += DELIVERY_BATCH) {
    const batch = asks.slice(at, at + DELIVERY_BATCH);
    const written = await write(batch, llm).catch(error => {
      reason ??= llmFailureReason(error);
      return {} as Record<string, string>;
    });
    for (const ask of batch) {
      const delivery = written[ask.id]?.trim();
      if (delivery) byLine[runDeliveryKey(ask.text)] = delivery;
    }
  }
  const missed = asks.filter(ask => !byLine[runDeliveryKey(ask.text)]).length;
  return {
    byLine,
    asked: asks.length,
    missed,
    ...(missed ? { reason: reason ?? 'empty' } : {}),
  };
}

/**
 * The clip's lines answered from what was written before the run: null when any line wasn't
 * (written since), so the clip asks for those then.
 */
export function preparedDeliveries(
  byLine: Record<string, string> | undefined,
  lines: ReadonlyArray<{ id: string; text: string }>
): Record<string, string> | null {
  if (!byLine || !lines.length) return null;
  const out: Record<string, string> = {};
  for (const line of lines) {
    const delivery = byLine[runDeliveryKey(line.text)];
    if (!delivery) return null;
    out[line.id] = delivery;
  }
  return out;
}

/** What the run says of it in What it did: only when lines went without one. */
export function runDeliveriesNote(prepared: RunDeliveries): string | null {
  if (!prepared.missed) return null;
  return `Line delivery: ${prepared.missed} of ${prepared.asked} line${prepared.asked === 1 ? '' : 's'} got none before the run (${LLM_FALLBACK_REASON_TEXT[prepared.reason ?? 'empty']}) — each is asked again when its clip is made.`;
}
