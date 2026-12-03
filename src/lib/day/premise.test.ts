import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyDayPremiseBeats,
  buildDayPremiseMessages,
  dayPremiseAvailable,
  parseDayPremiseBeats,
} from './premise';
import type { DaySlot } from './planner';

const SLOTS = ['morning', 'afternoon', 'evening', 'night', 'morning-2'];

describe('Day from an idea', () => {
  it('serves clothed moods only', () => {
    assert.equal(dayPremiseAvailable('everyday'), true);
    assert.equal(dayPremiseAvailable('vacation'), true);
    assert.equal(dayPremiseAvailable('date-night'), true);
    // Intimate only where the server allows adult content (2026-11-19).
    assert.equal(dayPremiseAvailable('intimate'), false);
    assert.equal(dayPremiseAvailable('intimate', { adult: true }), true);
    assert.equal(dayPremiseAvailable('raunchy', { adult: true }), true);
    // Sport writes too (its writer picks the sport; the beat is Sport's tuned line).
    assert.equal(dayPremiseAvailable('sport'), true);
    assert.equal(dayPremiseAvailable('sport', { adult: true }), true);
    // Suggestive is clothed too (2026-11-13: Write it vanished on it, so it looked broken).
    assert.equal(dayPremiseAvailable('suggestive'), true);
  });

  it('writes Suggestive beats flirty and glamorous, still clothed — lingerie yes, nudity no', () => {
    const asked = buildDayPremiseMessages({
      premise: 'a date night',
      slotIds: ['evening', 'night'],
      companions: true,
      mood: 'suggestive',
    });
    const system = asked[0]!.content as string;
    assert.match(system, /flirty/i);
    assert.match(system, /always clothed/i);
    assert.doesNotMatch(system, /non-sexual/);
    // Everyday keeps its own words.
    const everyday = buildDayPremiseMessages({ premise: 'x', slotIds: ['evening'], companions: false });
    assert.match(everyday[0]!.content as string, /everyday, non-sexual/);
    const reply = JSON.stringify([
      { slot: 'evening', beat: 'leaning on the bar in a black lace slip dress, smiling at her partner', setting: 'dim cocktail bar' },
      { slot: 'night', beat: 'standing topless at the window', setting: 'hotel room' },
    ]);
    const kept = parseDayPremiseBeats(reply, ['evening', 'night'], { companions: true, mood: 'suggestive' });
    assert.deepEqual(kept.map(beat => beat.slotId), ['evening']);
    const lingerie = JSON.stringify([
      { slot: 'night', beat: 'sitting on the bed in silk lingerie, looking over her shoulder', setting: 'hotel suite' },
    ]);
    assert.equal(parseDayPremiseBeats(lingerie, ['night'], { companions: false, mood: 'suggestive' }).length, 1);
    // On Everyday, lingerie is still dropped.
    assert.equal(parseDayPremiseBeats(lingerie, ['night'], { companions: false }).length, 0);
  });

  it('asks for a short — every moment, close together in time, titled — solo or with people', () => {
    const solo = buildDayPremiseMessages({ premise: 'rainy Saturday', slotIds: SLOTS, companions: false });
    // Not a day: the moments are one stretch of the story, a time of day for them all.
    assert.match(solo.at(-1)!.content as string, /Slots: "morning", "afternoon", "evening", "night", "morning-2"/);
    assert.match(solo[0]!.content as string, /within an hour or two/);
    assert.match(solo[0]!.content as string, /short title/);
    assert.doesNotMatch(solo[0]!.content as string, /morning to night/);
    assert.match(solo[0]!.content as string, /alone in every beat/);
    const duo = buildDayPremiseMessages({ premise: 'x', slotIds: SLOTS, companions: true });
    assert.match(duo[0]!.content as string, /partner or a friend/);
  });

  it('keeps beats with a stance; drops adult, crowded-solo and stance-less ones', () => {
    const reply = `Sure! [
      {"slot":"morning","beat":"sitting at the window seat with a coffee, watching the rain","setting":"grey-lit living room"},
      {"slot":"afternoon","beat":"the gallery is full of paintings","setting":"white gallery"},
      {"slot":"evening","beat":"walking with her partner under one umbrella","setting":"wet street at dusk"},
      {"slot":"night","beat":"lying naked on the bed","setting":"bedroom"},
      {"slot":"morning-2","beat":"lying in bath sipping tea","setting":"bathroom"}
    ]`;
    const beats = parseDayPremiseBeats(reply, SLOTS, { companions: false });
    assert.deepEqual(beats.map(beat => beat.slotId), ['morning']);
    assert.equal(beats[0]!.setting, 'grey-lit living room');
    const withPartner = parseDayPremiseBeats(reply, SLOTS, { companions: true });
    assert.deepEqual(withPartner.map(beat => beat.slotId), ['morning', 'evening']);
  });

  it('maps misnamed slots by order and ignores junk', () => {
    const reply = '[{"slot":"1","beat":"standing at the stove stirring a pot","setting":"kitchen"},{"slot":"2","beat":"leaning on the balcony rail","setting":"balcony at sunset"}]';
    assert.deepEqual(
      parseDayPremiseBeats(reply, ['morning', 'evening'], { companions: false }).map(beat => beat.slotId),
      ['morning', 'evening']
    );
    assert.deepEqual(parseDayPremiseBeats('no json here', SLOTS, { companions: false }), []);
    assert.deepEqual(parseDayPremiseBeats('[{"slot":', SLOTS, { companions: false }), []);
  });

  it("writes the beats in as Day's own, clearing the old pose", () => {
    const slots = [
      { id: 'morning', label: 'Morning', sceneHints: 'old', sceneHintsTyped: 'old', poseLayout: 'cook' },
      { id: 'evening', label: 'Evening', sceneHints: 'keep me' },
    ] as DaySlot[];
    const next = applyDayPremiseBeats(slots, [
      { slotId: 'morning', beat: 'sitting on the step tying her shoes', setting: 'front porch' },
    ]);
    assert.equal(next[0]!.sceneHints, 'sitting on the step tying her shoes');
    assert.equal(next[0]!.location, 'front porch');
    assert.equal(next[0]!.sceneHintsTyped, undefined);
    assert.equal(next[0]!.poseLayout, undefined);
    assert.equal(next[1]!.sceneHints, 'keep me');
  });
});

describe('Write it on an Intimate short (adult content allowed)', () => {
  const reply = JSON.stringify([
    {
      slot: 'morning',
      title: 'Slow start',
      time: 'morning',
      beat: 'missionary on the rumpled bed with her partner, morning light',
      setting: 'bedroom with white sheets',
    },
    {
      slot: 'evening',
      title: 'Alone',
      time: 'evening',
      beat: 'lying alone on the sofa, one hand between her thighs',
      setting: 'living room lit by a lamp',
    },
  ]);

  it('asks for explicit beats between consenting adults, in the mix and tone the card has', () => {
    const duo = buildDayPremiseMessages({
      premise: 'a lazy Sunday',
      slotIds: ['morning'],
      companions: false,
      mood: 'intimate',
      intimateMix: 'duo',
    });
    const system = duo[0]!.content as string;
    assert.match(system, /explicit adult short/);
    assert.match(system, /consenting adult, well over 18/);
    assert.match(system, /with her partner/);
    assert.doesNotMatch(system, /Fully clothed/);
    const playful = buildDayPremiseMessages({
      premise: 'x',
      slotIds: ['morning'],
      companions: false,
      mood: 'intimate',
      intimateMix: 'solo',
      playful: true,
    });
    assert.match(playful[0]!.content as string, /crude sexual comedy/);
    assert.match(playful[0]!.content as string, /alone in every moment/);
  });

  it('keeps explicit beats and seals each as solo or duo for the planner', () => {
    const beats = parseDayPremiseBeats(reply, ['morning', 'evening'], {
      companions: false,
      mood: 'intimate',
    });
    assert.equal(beats.length, 2);
    assert.match(beats[0]!.beat, /— both adults fully visible$/);
    assert.match(beats[1]!.beat, /— Cast alone$/);
    assert.equal(beats[0]!.title, 'Slow start');
  });

  it('drops a beat that does not fit Solo or Duo', () => {
    const solo = parseDayPremiseBeats(reply, ['morning', 'evening'], {
      companions: false,
      mood: 'intimate',
      intimateMix: 'solo',
    });
    assert.deepEqual(
      solo.map(beat => beat.slotId),
      ['evening']
    );
    const duo = parseDayPremiseBeats(reply, ['morning', 'evening'], {
      companions: false,
      mood: 'intimate',
      intimateMix: 'duo',
    });
    assert.deepEqual(
      duo.map(beat => beat.slotId),
      ['morning']
    );
  });

  it('reads a partnered act as duo, and a beat that says neither as the mix has it', () => {
    const rows = JSON.stringify([
      { slot: 'morning', beat: 'kissing while undressing by the mirror', setting: 'a bathroom' },
      { slot: 'evening', beat: 'on the rug by the fire, candles lit', setting: 'a cabin' },
    ]);
    const mixed = parseDayPremiseBeats(rows, ['morning', 'evening'], {
      companions: true,
      mood: 'intimate',
    });
    assert.match(mixed[0]!.beat, /both adults fully visible$/);
    assert.match(mixed[1]!.beat, /Cast alone$/);
    const duo = parseDayPremiseBeats(rows, ['morning', 'evening'], {
      companions: true,
      mood: 'intimate',
      intimateMix: 'duo',
    });
    assert.equal(duo.length, 2);
    assert.match(duo[1]!.beat, /both adults fully visible$/);
  });

  it('takes youth-coded words out of what it writes', () => {
    const beats = parseDayPremiseBeats(
      JSON.stringify([
        {
          slot: 'night',
          beat: 'on top of her boyfriend, a petite girl in a dorm room',
          setting: 'a college dorm room',
        },
      ]),
      ['night'],
      { companions: false, mood: 'intimate' }
    );
    assert.equal(beats.length, 1);
    assert.doesNotMatch(beats[0]!.beat, /\b(girl|petite)\b/i);
    // Its lock is not doubled when the writer already wrote one.
    assert.equal(beats[0]!.beat.match(/both adults fully visible/g)?.length, 1);
  });
});

describe('the adult check on a written day', () => {
  it('keeps a striped awning or umbrella; still drops undressing', () => {
    const reply = JSON.stringify([
      { slot: 'morning', beat: 'standing in the fish market gripping a paper bag', setting: 'wet dock under striped awnings' },
      { slot: 'afternoon', beat: 'lying on a towel with arms behind her head', setting: 'beach with a striped umbrella' },
      { slot: 'evening', beat: 'standing by the stage watching the stripper', setting: 'dim club' },
      { slot: 'night', beat: 'sitting on the bed, stripped to her underwear', setting: 'hotel room' },
    ]);
    assert.deepEqual(
      parseDayPremiseBeats(reply, SLOTS, { companions: false }).map(beat => beat.slotId),
      ['morning', 'afternoon']
    );
  });
});

describe('Write it: titles and times', () => {
  it('reads each moment’s title and time, and writes them in', () => {
    const reply =
      '[{"slot":"morning","title":"Last touches","time":"Evening","beat":"standing at the set table straightening a napkin","setting":"candlelit dining room"},' +
      '{"slot":"evening","title":"A toast","time":"noon","beat":"standing at the table raising a glass","setting":"candlelit dining room"}]';
    const beats = parseDayPremiseBeats(reply, ['morning', 'evening'], { companions: false });
    assert.deepEqual(
      beats.map(beat => [beat.slotId, beat.title, beat.timeOfDay]),
      [
        ['morning', 'Last touches', 'evening'],
        ['evening', 'A toast', undefined],
      ]
    );
    const slots = applyDayPremiseBeats(
      [
        { id: 'morning', label: 'Morning' },
        { id: 'evening', label: 'Evening' },
      ] as DaySlot[],
      beats
    );
    assert.deepEqual(
      slots.map(slot => [slot.label, slot.timeOfDay]),
      [
        ['Last touches', 'evening'],
        ['A toast', undefined],
      ]
    );
  });
});


describe('a premise reply that is not quite JSON (Nemo, nine moments, 2026-11-14)', () => {
  const slots = ['morning', 'morning-2', 'afternoon'];
  const entry = (slot: string, beat: string) =>
    `{"slot":"${slot}","title":"T","time":"morning","beat":"${beat}","setting":"sunlit kitchen"}`;

  it('the closing bracket left off: every complete entry is kept', () => {
    const reply = `[${entry('morning', 'sitting at the table, holding a mug, gazing out')},${entry('morning-2', 'standing at the counter, slicing bread, looking down')},${entry('afternoon', 'walking along the river, hands in pockets, looking ahead')}`;
    assert.deepEqual(
      parseDayPremiseBeats(reply, slots, { companions: false }).map(beat => beat.slotId),
      slots
    );
  });

  it('cut off mid-entry: the entries before it are kept', () => {
    const reply = `[${entry('morning', 'sitting at the table, holding a mug, gazing out')},{"slot":"morning-2","title":"Cut`;
    assert.deepEqual(
      parseDayPremiseBeats(reply, slots, { companions: false }).map(beat => beat.slotId),
      ['morning']
    );
  });

  it('no array at all: nothing', () => {
    assert.deepEqual(parseDayPremiseBeats('Sorry, I cannot help.', slots, { companions: false }), []);
  });
});

describe('the story shape and Sport', () => {
  it('the writer is told the hook, the turn and the payoff, by moment, in every mood', async () => {
    const { buildDayPremiseMessages } = await import('./premise');
    for (const mood of ['everyday', 'suggestive', 'sport', 'intimate']) {
      const system = buildDayPremiseMessages({
        premise: 'her big day',
        slotIds: ['morning', 'afternoon', 'evening', 'night'],
        companions: false,
        mood,
      })[0]!.content as string;
      assert.match(system, /"morning" is the hook/, mood);
      assert.match(system, /"evening" is the turn/, mood);
      assert.match(system, /"night" is the payoff/, mood);
    }
  });

  it('Sport: each moment its sport’s tuned line, an unknown sport left to the board', async () => {
    const { parseDayPremiseBeats } = await import('./premise');
    const beats = parseDayPremiseBeats(
      JSON.stringify([
        { slot: 'morning', title: 'Nerves', time: 'morning', sport: 'tennis', action: 'serving', place: 'practice court' },
        { slot: 'evening', title: 'The final', time: 'evening', sport: 'quidditch', action: 'flying', place: 'pitch' },
      ]),
      ['morning', 'evening'],
      { companions: false, mood: 'sport' }
    );
    assert.equal(beats.length, 1);
    assert.equal(beats[0]!.slotId, 'morning');
    assert.equal(beats[0]!.title, 'Nerves');
    assert.match(beats[0]!.beat, /tennis athletic action/);
    assert.ok(beats[0]!.setting);
  });
});
