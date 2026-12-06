import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DayDressPlateEntry } from './dress-plate-cache';
import {
  dayDressPlateRequestKey,
  ensureDayDressPlate,
  type DayDressPlateDeps,
  type DayDressPlateRequest,
} from './dress-plate-client';

function request(suffix: string): DayDressPlateRequest {
  return {
    model: 'qwen-image-edit-2511-lightning-8',
    plate: { filename: `cast-plate-${suffix}.png` },
    clothingKey: 'kit:dress-01',
    clothingLabel: 'black dress',
    footwear: '',
    subject: 'she',
  };
}

type Waiter = NonNullable<Parameters<typeof ensureDayDressPlate>[1]['waitForPromptIds']>;

describe('ensureDayDressPlate — a plate job that does not finish', () => {
  it('still queued when the wait runs out: the next still re-attaches, it does not queue another', async () => {
    let sent = 0;
    const waits: number[] = [];
    const waiter = (async (_ids: string[], options?: { timeoutMs?: number }) => {
      waits.push(options?.timeoutMs ?? 0);
      return [{ status: 'pending' }];
    }) as unknown as Waiter;
    const deps = {
      sendComfyUi: async () => {
        sent += 1;
        return 'prompt-1';
      },
      waitForPromptIds: waiter,
    };
    await assert.rejects(ensureDayDressPlate(request('stuck'), deps), /still waiting/);
    await assert.rejects(ensureDayDressPlate(request('stuck'), deps), /still waiting/);
    assert.equal(sent, 1);
    assert.equal(waits.length, 2);
    // The second look is brief — the first still already waited the long time.
    assert.ok(waits[1]! < waits[0]! / 10);
  });

  it('a failed render: later stills skip the plate for a while instead of queueing it again', async () => {
    let sent = 0;
    const waiter = (async () => [{ status: 'error' }]) as unknown as Waiter;
    const deps = {
      sendComfyUi: async () => {
        sent += 1;
        return 'prompt-2';
      },
      waitForPromptIds: waiter,
    };
    await assert.rejects(ensureDayDressPlate(request('failed'), deps), /did not render/);
    await assert.rejects(ensureDayDressPlate(request('failed'), deps), /failed a moment ago/);
    assert.equal(sent, 1);
  });
});

describe('ensureDayDressPlate — a shoe check that could not run (2026-12-06)', () => {
  function shoeDeps(verdicts: Array<'unchecked' | 'ok' | 'wrong'>) {
    const plates = new Map<string, DayDressPlateEntry>();
    let sent = 0;
    let checks = 0;
    let uploads = 0;
    const deps: DayDressPlateDeps = {
      sendComfyUi: async () => `prompt-${++sent}`,
      waitForPromptIds: (async (ids: string[]) =>
        ids.map(id => ({ status: 'completed', id }))) as unknown as Waiter,
      resultUrl: entry => `/view/${(entry as { id: string }).id}.png`,
      visionShared: {} as DayDressPlateDeps['visionShared'],
      checkFootwear: async (_options, hook) => {
        const verdict = verdicts[checks++] ?? 'ok';
        if (verdict === 'unchecked') {
          hook?.onUnchecked?.('timeout');
          return null;
        }
        return verdict === 'ok'
          ? ({ ok: true } as never)
          : ({ ok: false, reason: 'barefoot' } as never);
      },
      installed: () => true,
      io: {
        loadBlob: async () => new Blob(['x'], { type: 'image/png' }),
        upload: async () => ({ filename: `staged-${++uploads}.png` }),
        inputExists: async () => true,
      },
      store: {
        all: () => [...plates.values()],
        find: key => plates.get(key) ?? null,
        save: entry => void plates.set(entry.key, entry),
      },
    };
    return { deps, plates, sent: () => sent, checks: () => checks };
  }

  const shod = (suffix: string): DayDressPlateRequest => ({
    ...request(suffix),
    footwear: 'red sneakers',
  });

  it('no verdict: the shoes are put on, but the plate is not stamped checked — it says why', async () => {
    const { deps, sent } = shoeDeps(['unchecked']);
    const { entry } = await ensureDayDressPlate(shod('nov-1'), deps);
    assert.equal(entry.shoesChecked, undefined);
    assert.equal(entry.shoesUnchecked, 'timeout');
    // The plate render and the blind feet pass.
    assert.equal(sent(), 2);
  });

  it('a plate left unchecked is checked once again when next used; a check that runs clears it', async () => {
    const { deps, plates, sent, checks } = shoeDeps(['unchecked', 'ok']);
    const first = await ensureDayDressPlate(shod('nov-2'), deps);
    assert.equal(first.entry.shoesUnchecked, 'timeout');
    const again = await ensureDayDressPlate(shod('nov-2'), deps);
    assert.equal(checks(), 2);
    assert.equal(again.entry.shoesUnchecked, undefined);
    assert.ok((again.entry.shoesChecked ?? 0) >= 1);
    assert.equal(plates.get(again.entry.key)?.shoesUnchecked, undefined);
    // Checked and right: no second feet pass.
    assert.equal(sent(), 2);
  });

  it('checked again and still no verdict: no second blind pass, still unchecked', async () => {
    const { deps, sent, checks } = shoeDeps(['unchecked', 'unchecked']);
    const first = await ensureDayDressPlate(shod('nov-3'), deps);
    // Stored before this session's cooldown: as on the next day.
    deps.store!.save({ ...first.entry, key: dayDressPlateRequestKey(shod('nov-3b')) });
    const again = await ensureDayDressPlate(shod('nov-3b'), deps);
    assert.equal(checks(), 2);
    assert.equal(again.entry.shoesUnchecked, 'timeout');
    assert.equal(again.entry.shoesChecked, undefined);
    assert.equal(sent(), 2);
  });

  it('a checked plate is stamped as before', async () => {
    const { deps } = shoeDeps(['ok']);
    const { entry } = await ensureDayDressPlate(shod('nov-4'), deps);
    assert.ok((entry.shoesChecked ?? 0) >= 1);
    assert.equal(entry.shoesUnchecked, undefined);
  });
});
