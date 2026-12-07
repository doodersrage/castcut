import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CastVoice, CharacterRecord } from '../character/os';
import { castVoiceIsBase } from '../cast/voice';
import { lineSoundsCut } from './narration';
import { speakerSeed, stillLineOf } from './still-lines';
import { audioDescriptionLine } from './audio-description';
import {
  cutSpeakerOf,
  deliveryKeyOf,
  describedLinesToRead,
  keptReadCut,
  lineCastOf,
  lineDeliveryAskOf,
  lineSpeakerNames,
  narrationLinesToRead,
  spokenLineNeeded,
  spokenLinesOf,
  spokenLinesToRead,
  spokenReadOf,
  type CutLineShot,
  type SpokenReadContext,
} from './cut-lines';

/**
 * The page's lists before they moved here (useCutRoom cutNow at v4.12.0, d404b0a9), copied as
 * they were with the page's stores passed in: the shared builder must give the same keys and the
 * same fields on the same shots — films must not change.
 */
type Shot = CutLineShot & { spoken?: string };
type Store = { characters: CharacterRecord[] };
const pageBefore = {
  speakerOf:
    (store: Store, leadId: string | undefined) =>
    (said: NonNullable<ReturnType<typeof stillLineOf>>) => {
      const getCharacter = (id: string) => store.characters.find(entry => entry.id === id);
      const people = store.characters;
      return said.speaker.lead
        ? leadId
          ? getCharacter(leadId)
          : undefined
        : people.find(
            member =>
              member.name.trim().toLowerCase() ===
              (said.speaker as { name: string }).name.toLowerCase()
          );
    },
  narration: (picked: Shot[], storyLineOf: (shot: Shot) => string, storyMan: boolean) => {
    const narrationKeyOf = (line: string) => `narration:${storyMan ? 'man' : 'woman'}:${line}`;
    return picked.flatMap(shot => {
      const line = storyLineOf(shot);
      return line
        ? [{ key: narrationKeyOf(line), input: { line, speaker: storyMan ? 'man' : 'woman' } }]
        : [];
    });
  },
  spoken: (
    picked: Shot[],
    store: Store,
    cast: CharacterRecord | undefined,
    deliveries: Record<string, string>
  ) => {
    const castVoiceOf = (id: string): CastVoice | null => {
      const voice = store.characters.find(entry => entry.id === id)?.voice;
      return voice?.sample?.trim() ? voice : null;
    };
    const speakerOf = pageBefore.speakerOf(store, cast?.id);
    const spokenReadOf = (shot: Shot) => {
      if (shot.narrationUrl) return null;
      const said = stillLineOf(shot);
      if (!said) return null;
      const who = speakerOf(said);
      const delivery = deliveries[shot.key] ?? '';
      const sex: 'woman' | 'man' =
        who?.traits?.sex === 'man'
          ? 'man'
          : who?.traits?.sex === 'woman'
            ? 'woman'
            : said.speaker.lead
              ? 'woman'
              : cast?.traits?.sex === 'woman'
                ? 'man'
                : 'woman';
      const voice = who ? castVoiceOf(who.id) : null;
      const sample = voice?.sample;
      const seed = speakerSeed(
        who?.id ?? `${sex}:${said.speaker.lead ? 'lead' : (said.speaker as { name: string }).name}`
      );
      const cacheKey = `sline2:${who?.id ?? sex}:${seed}:${sample ?? ''}:${delivery}:${said.text}`;
      const input = {
        line: said.text,
        speaker: sex,
        seed,
        inScene: true,
        ...(sample ? { voiceSample: sample } : {}),
        ...(castVoiceIsBase(voice) ? { voiceBase: true } : {}),
        ...(delivery ? { delivery } : {}),
      };
      return { said, cacheKey, input };
    };
    return picked.flatMap(shot => {
      const spoken = spokenReadOf(shot);
      return spoken
        ? [{ key: spoken.cacheKey, secsKey: `secs:${spoken.cacheKey}`, input: spoken.input }]
        : [];
    });
  },
  asks: (picked: Shot[], store: Store, cast: CharacterRecord | undefined, notes: Record<string, string>) => {
    const speakerOf = pageBefore.speakerOf(store, cast?.id);
    const spokenLines = picked.flatMap(shot => {
      const said = shot.narrationUrl ? null : stillLineOf(shot);
      return said ? [{ shot, said }] : [];
    });
    return spokenLines.map(({ shot, said }) => {
      const who = speakerOf(said);
      return {
        id: shot.key,
        speaker:
          who?.name ??
          (said.speaker.lead ? cast?.name || 'She' : (said.speaker as { name: string }).name),
        text: said.text,
        ...(notes[shot.key] ? { note: notes[shot.key] } : {}),
        context: (shot.caption ?? '').replace(/\S+ says: “[^”]*”/g, '').trim(),
      };
    });
  },
  keptReadCut: (text: string, key: string, known: Record<string, string>, justRead: Set<string>) =>
    !justRead.has(key) && lineSoundsCut(text, Number(known[`secs:${key}`]) || undefined),
  described: (picked: Shot[], beatText: Record<string, string>, leadMan: boolean) => {
    const describedOf = (shot: Shot) =>
      shot.narrationUrl || shot.spoken?.trim()
        ? ''
        : audioDescriptionLine(beatText[shot.key] ?? shot.caption ?? '');
    const describeKeyOf = (line: string) => `ad:${leadMan ? 'woman' : 'man'}:${line}`;
    return picked.flatMap(shot => {
      const line = describedOf(shot);
      return line
        ? [{ key: describeKeyOf(line), input: { line, speaker: leadMan ? 'woman' : 'man' } }]
        : [];
    });
  },
};

// ── Fixtures: an episode's stills (the lead's lines, others' by name), clips, narrated shots ──

const voice = (sample: string, extra: Partial<CastVoice> = {}): CastVoice =>
  ({ sample, at: 1, ...extra }) as CastVoice;
const person = (id: string, name: string, extra: Partial<CharacterRecord> = {}): CharacterRecord =>
  ({ id, name, version: 1, updatedAt: 1, ...extra }) as CharacterRecord;

const mara = person('mara', 'Mara', { traits: { sex: 'woman' } as never, voice: voice('mara.wav') });
const rob = person('rob', 'Rob', {
  traits: { sex: 'man' } as never,
  voice: voice('rob-base.wav', { base: true }),
});
const robTwin = person('rob-2', 'rob', { traits: { sex: 'man' } as never, voice: voice('rob2.wav') });
const june = person('june', 'June', { traits: { sex: 'woman' } as never });
const legacyBase = person('ida', 'Ida', {
  voice: voice('ida.wav', { fromClipUrl: '/api/comfyui/view?filename=Castcut-narration_1.mp3' }),
});
const store: Store = { characters: [mara, rob, robTwin, june, legacyBase] };

const shots: Shot[] = [
  { key: 'scenes:s1', kind: 'still', title: '1A', caption: 'She waits by the door.', stillLine: 'Where were you?' },
  { key: 'scenes:s2', kind: 'still', title: '1B', caption: 'Rob says: “Out. Just out.” He shrugs.' },
  { key: 'scenes:s3', kind: 'still', title: '1C', caption: 'June says: “Leave him be.”' },
  { key: 'scenes:s4', kind: 'still', title: '1D', caption: 'Teo says: “Nobody asked me.”' },
  { key: 'scenes:s5', kind: 'still', title: '1E', caption: 'Ida says: “Tea?”' },
  { key: 'scenes:s6', kind: 'clip', title: '2A', caption: 'Rob says: “Fine.”', spoken: 'Fine.' },
  { key: 'scenes:s7', kind: 'still', title: '2B', caption: 'A quiet kitchen · morning' },
  { key: 'scenes:s8', kind: 'still', title: '2C', stillLine: 'I said it.', narrationUrl: '/n.wav' },
  { key: 'story:b1@3', kind: 'still', title: 'Beat', caption: 'She pours coffee · kitchen' },
];
const deliveries = { 'scenes:s1': 'sharp, worried', 'scenes:s2': 'flat, evasive' };

describe('the lines a cut reads (cut-lines.ts): the page’s lists as before', () => {
  for (const cast of [mara, undefined, person('lead-man', 'Leo', { traits: { sex: 'man' } as never })]) {
    it(`still lines: the same keys, lengths' keys and fields (lead ${cast?.name ?? 'none'})`, () => {
      const lookup = (id: string) => store.characters.find(entry => entry.id === id);
      const ctx: SpokenReadContext = {
        speakerOf: said =>
          cutSpeakerOf(said, { lead: cast?.id ? lookup(cast.id) : undefined, people: store.characters }),
        voiceOf: id => {
          const kept = lookup(id)?.voice;
          return kept?.sample?.trim() ? kept : null;
        },
        deliveries,
        castSex: cast?.traits?.sex,
      };
      const before = pageBefore.spoken(shots, store, cast, deliveries);
      assert.ok(before.length >= 5);
      assert.deepEqual(spokenLinesToRead(shots, ctx), before);
    });
  }

  it('the speaker: the lead’s record, else the first Cast member of that name', () => {
    const said = stillLineOf(shots[1]!)!;
    assert.equal(cutSpeakerOf(said, { lead: mara, people: store.characters })?.id, 'rob');
    assert.equal(
      cutSpeakerOf(said, { lead: mara, people: store.characters })?.id,
      pageBefore.speakerOf(store, 'mara')(said)?.id
    );
    assert.equal(cutSpeakerOf(stillLineOf(shots[3]!)!, { lead: mara, people: store.characters }), undefined);
  });

  it('delivery asks: the same speaker, words, note and context', () => {
    const notes = { 'scenes:s2': '(muttering)' };
    const speakers = { lead: mara, people: store.characters };
    const asks = spokenLinesOf(shots).map(({ shot, said }) =>
      lineDeliveryAskOf({ shot, said, who: cutSpeakerOf(said, speakers), castName: 'Mara', note: notes[shot.key as keyof typeof notes] })
    );
    assert.deepEqual(asks, pageBefore.asks(shots, store, mara, notes));
    assert.equal(deliveryKeyOf('scenes:s1', 'Where were you?'), 'delivery:scenes:s1:Where were you?');
  });

  it('narration and audio description: the same keys and fields', () => {
    const lineOf = (shot: Shot) => (shot.key.startsWith('story:') ? 'She pours the coffee.' : '');
    for (const man of [true, false]) {
      assert.deepEqual(narrationLinesToRead(shots, lineOf, man), pageBefore.narration(shots, lineOf, man));
      const beatText = { 'scenes:s7': 'waits · the hall' };
      assert.deepEqual(
        describedLinesToRead(shots, key => beatText[key as keyof typeof beatText], man),
        pageBefore.described(shots, beatText, man)
      );
    }
  });

  it('a kept read too short is read again, unless read for this cut', () => {
    const line = spokenLinesToRead(shots.slice(0, 1), {
      speakerOf: () => mara,
      voiceOf: () => mara.voice!,
      deliveries: {},
      castSex: 'woman',
    })[0]!;
    const long = { ...line, input: { ...line.input, line: 'one two three four five six seven eight nine' } };
    const known = { [long.key]: '/a.wav', [`secs:${long.key}`]: '0.8' };
    for (const justRead of [new Set<string>(), new Set([long.key])]) {
      assert.equal(
        keptReadCut(long.input.line, long.key, known, justRead),
        pageBefore.keptReadCut(long.input.line, long.key, known, justRead)
      );
    }
    assert.equal(spokenLineNeeded(long, known), true);
    assert.equal(spokenLineNeeded(long, known, new Set([long.key])), false);
    assert.equal(spokenLineNeeded(line, {}), true);
  });
});

describe('a stale read can’t be used: its key holds what it was read with', () => {
  const ctx = (over: Partial<SpokenReadContext> = {}): SpokenReadContext => ({
    speakerOf: said => cutSpeakerOf(said, { lead: mara, people: store.characters }),
    voiceOf: id => store.characters.find(entry => entry.id === id)?.voice ?? null,
    deliveries,
    castSex: 'woman',
    ...over,
  });
  const keyOf = (shot: Shot, over?: Partial<SpokenReadContext>) => spokenReadOf(shot, ctx(over))!.cacheKey;
  it('the words, the delivery, the voice and the speaker each change the key', () => {
    const base = keyOf(shots[0]!);
    assert.notEqual(keyOf({ ...shots[0]!, stillLine: 'Where were you, then?' }), base);
    assert.notEqual(keyOf(shots[0]!, { deliveries: { 'scenes:s1': 'softly' } }), base);
    assert.notEqual(keyOf(shots[0]!, { deliveries: {} }), base);
    assert.notEqual(keyOf(shots[0]!, { voiceOf: () => voice('mara-new.wav') }), base);
    assert.notEqual(keyOf(shots[1]!), keyOf({ ...shots[1]!, caption: 'June says: “Out. Just out.”' }));
    // A read kept under the old key isn't found under the new one: the page reads it again.
    const edited = spokenLinesToRead([{ ...shots[0]!, stillLine: 'Where were you, then?' }], ctx())[0]!;
    assert.equal(spokenLineNeeded(edited, { [base]: '/old.wav' }), true);
  });
});

describe('who says a run’s lines, captured at Start (run-bundle.ts lineCast)', () => {
  it('the other speakers’ names, and every Cast member of those names in order', () => {
    const scenes = [
      { name: '1A', slot: { line: 'Where were you?', sceneHints: 'Rob says: “No.”' } },
      { name: '1B', slot: { sceneHints: 'Rob says: “Out.”' } },
      { name: 'June says: “Hi.”', slot: {} },
      { name: '1D', slot: { sceneHints: 'An empty hall' } },
    ];
    const names = lineSpeakerNames(scenes);
    assert.deepEqual(names, ['rob', 'june']);
    const cast = lineCastOf(names, store.characters);
    assert.deepEqual(
      cast.members.map(member => member.id),
      ['rob', 'rob-2', 'june']
    );
  });
});
