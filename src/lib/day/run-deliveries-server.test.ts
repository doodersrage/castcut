import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  preparedDeliveries,
  prepareRunDeliveries,
  runDeliveriesNote,
  runDeliveryAsks,
  runDeliveryKey,
} from './run-deliveries-server';

const cast = [
  { id: 'lena', name: 'Lena', gender: 'woman', voice: { sample: 'lena.wav' } },
  { id: 'rob', name: 'Rob', gender: 'man', voice: { sample: 'rob.wav' } },
  // No kept voice: a line of hers is never read, so never asked (issue #281).
  { id: 'ida', name: 'Ida', gender: 'woman' },
] as never;
const scene = (id: string, slot: Record<string, unknown>, partnerCharacterId?: string) => ({
  id,
  slot: { id: `slot-${id}`, ...slot },
  ...(partnerCharacterId ? { partnerCharacterId } : {}),
});
const bundle = (scenes: unknown[]) => ({ castId: 'lena', cast, scenes: scenes as never });
const animating = { auto: { keep: true, redo: 0, animate: true } } as never;

describe('line delivery written before a run', () => {
  it('asks each line its clips will say once: the lead’s, the partner’s; not a tone set by hand', () => {
    const asks = runDeliveryAsks(
      bundle([
        scene('a', { line: 'Dinner is ready.', sceneHints: 'Kitchen. Rob says: “Coming.” She waits.' }),
        scene('b', { partnerLine: 'Coming!' }, 'rob'),
        scene('c', { line: 'dinner is  ready.' }),
        scene('d', { line: 'Not now.', lineTone: 'whisper' }),
        scene('e', { line: 'Look.', placeOnly: true }),
        scene('f', {}),
      ]),
      animating
    );
    assert.deepEqual(
      asks.map(ask => [ask.speaker, ask.text, ask.context]),
      [
        ['Lena', 'Dinner is ready.', 'Kitchen.  She waits.'],
        ['Rob', 'Coming!', ''],
      ]
    );
    assert.deepEqual(runDeliveryAsks(bundle([scene('a', { line: 'Hi.' })]), { auto: { keep: true, redo: 0, animate: false } } as never), []);
    assert.deepEqual(runDeliveryAsks(bundle([scene('a', { line: 'Hi.' })]), undefined), []);
  });

  it('not for a speaker with no kept voice: the delivery is only for the read in it (#281)', () => {
    const asks = runDeliveryAsks(
      {
        ...bundle([
          scene('a', { line: 'Morning.' }),
          scene('b', { partnerLine: 'Coming!' }, 'rob'),
          scene('c', { partnerLine: 'Wait for me.' }, 'ida'),
        ]),
        castId: 'ida',
      },
      animating
    );
    assert.deepEqual(
      asks.map(ask => [ask.speaker, ask.text]),
      [['Rob', 'Coming!']]
    );
  });

  it('asks in batches of 30; a failed batch is counted with its reason, the rest kept', async () => {
    const asks = Array.from({ length: 35 }, (_, i) => ({ id: String(i + 1), speaker: 'Lena', text: `Line ${i + 1}.` }));
    const sizes: number[] = [];
    const prepared = await prepareRunDeliveries(asks, undefined, async batch => {
      sizes.push(batch.length);
      if (sizes.length === 2) throw new Error('LLM request failed (400): Failed to load model');
      return Object.fromEntries(batch.map(ask => [ask.id, `soft ${ask.id}`]));
    });
    assert.deepEqual(sizes, [30, 5]);
    assert.equal(prepared.asked, 35);
    assert.equal(prepared.missed, 5);
    assert.equal(prepared.byLine[runDeliveryKey('Line 3.')], 'soft 3');
    assert.match(runDeliveriesNote(prepared)!, /^Line delivery: 5 of 35 lines got none before the run \(the LLM could not load \(the GPU was full\)\)/);
    const all = await prepareRunDeliveries(asks.slice(0, 2), undefined, async batch =>
      Object.fromEntries(batch.map(ask => [ask.id, 'calm']))
    );
    assert.equal(runDeliveriesNote(all), null);
  });

  it('a clip reads its line from what was written; a line changed since is asked then', () => {
    const byLine = { [runDeliveryKey('Dinner is ready.')]: 'warm, tired' };
    assert.deepEqual(preparedDeliveries(byLine, [{ id: 'line', text: 'Dinner  is ready.' }]), { line: 'warm, tired' });
    assert.equal(preparedDeliveries(byLine, [{ id: 'line', text: 'Supper is ready.' }]), null);
    assert.equal(preparedDeliveries(undefined, [{ id: 'line', text: 'Dinner is ready.' }]), null);
  });
});

describe('a delivery written for a clip that can’t take one is said (#281)', () => {
  it('names the delivery and the kind of clip; nothing when none was written or the clip takes it', async () => {
    const { unusedDeliveryNote } = await import('./run-deliveries-server');
    const byLine = { 'i can’t stay.': 'whispering', 'then go.': 'flat, tired' };
    assert.equal(
      unusedDeliveryNote('ltx', byLine, { line: 'I can’t  stay.' }),
      'the written delivery (“whispering”) went unused — an LTX-2.5 talking clip can’t take one'
    );
    // The partner's line when she has none, as the clip picks it.
    assert.equal(
      unusedDeliveryNote('conversation', byLine, { partnerLine: 'Then go.' }),
      'the written delivery (“flat, tired”) went unused — a clip of two people talking can’t take one'
    );
    assert.equal(unusedDeliveryNote(undefined, byLine, { line: 'I can’t stay.' }), null);
    assert.equal(unusedDeliveryNote('ltx', undefined, { line: 'I can’t stay.' }), null);
    assert.equal(unusedDeliveryNote('ltx', byLine, { line: 'Something else.' }), null);
  });
});
