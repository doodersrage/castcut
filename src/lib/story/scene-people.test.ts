import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countPoseGuidePeople } from '../day/pose-guide';
import {
  storyPoseForcePeople,
  storySceneNamesCompanion,
  storySceneNamesSecondPerson,
} from './scene-people';

describe('Story scene people', () => {
  it('counts a second person named by a plain noun', () => {
    for (const text of [
      'She pours coffee for the man beside her at the kitchen counter.',
      'Pemble steps onto the train as a man in a velvet vest offers her a seat.',
      'Rook leans against a bookshelf while a barista hands him a pastry.',
      'sitting across a café table from her friend, both laughing over coffee',
      // The built-in "Uninvited guest" card: its still came out alone (live 2026-10-05).
      'A new person walks in on Mateo after rooftop run prep and changes the power dynamic.',
      // A role beside her, ending its phrase or going on with an -ing verb (live 2026-10-05).
      'Nora slips past a startled security guard, leaving behind a trail of glittering hourglasses.',
      'she nudges a glittering shard toward a startled security guard still clutching his walkie-talkie',
    ]) {
      assert.equal(storySceneNamesSecondPerson(text), true, text);
    }
  });

  it('counts "him" beside her and a named group (live 2026-12-17)', () => {
    for (const text of [
      'Marlow Finch turns to face him with lips parted, one boot heel tapping stone',
      'she turns her back to him and lights a candle',
      'She hands him the map.',
      'She gestures wildly to three kids in yellow vests propping the mailbox upright.',
      'she scribbles a map on the mailbox, ignoring the kids’ protests',
      'several tourists snap photos as she juggles',
    ]) {
      assert.equal(storySceneNamesCompanion(text), true, text);
      const force = { text, solo: false, playerPosed: false };
      assert.equal(storyPoseForcePeople({ ...force, adult: false, companions: true }), 2, text);
      // Only clean and PG-13 force a figure from these words (two-people.test.ts).
      assert.equal(storyPoseForcePeople({ ...force, adult: false }), undefined, text);
      // Adult stories and Day's planner keep the old count: no forced figure from these words.
      assert.equal(storyPoseForcePeople({ ...force, adult: true }), undefined, text);
      assert.equal(storySceneNamesSecondPerson(text), false, text);
    }
  });

  it("Day's planner keeps its count for friends and onlookers (review 2026-12-17)", () => {
    for (const text of [
      'She laughs as her friends cheer from the pier',
      'She dances while the other guests clap',
      'She smiles at the street musicians playing for tourists',
      'She waits by the fountain for the people to pass',
    ]) {
      assert.equal(storySceneNamesSecondPerson(text), false, text);
    }
    // Known limit on clothed Story stills: "the people to pass" still reads as a group there.
    assert.equal(storySceneNamesCompanion('She waits by the fountain for the people to pass'), true);
  });

  it('not "him" who is away, nor "him" as a male lead', () => {
    for (const text of [
      'She waits for him by the door, checking her phone.',
      'She texts him from the bus stop.',
      'she thinks of him while the rain falls',
      'He stretches by the window and the sun warms him.',
    ]) {
      assert.equal(storySceneNamesCompanion(text), false, text);
    }
  });

  it('not a possession, an alone scene, or one the counter already reads as two', () => {
    for (const text of [
      "She wears the man's coat on the pier.",
      'She waits alone on the platform; a conductor’s whistle sounds far off.',
      'She and a friend sit side by side on a bench.',
      'She reads on the windowsill.',
      'leaning against a brick wall waiting for a friend',
      'waving down a friend across the plaza, other hand holding an iced coffee',
      'texting her sister from the bus stop',
      'SEATED in a convertible passenger seat with the map open',
      'SEATED at a market stool trying on sunglasses from a vendor tray',
      'hands on hips outside the florist, a bunch of flowers tucked under one arm',
      'she sits behind the driver seat with the map open',
      'standing near the baker counter with a paper bag',
      undefined as unknown as string,
    ]) {
      assert.equal(storySceneNamesSecondPerson(text), false, text);
    }
  });

  it('counts someone she touches, named by their body part', () => {
    for (const text of [
      "sits on a bench with her head on her boyfriend's shoulder",
      'sits on a bench with her head on her boyfriend’s shoulder',
      "leans her head against her mother's shoulder on the train",
      "holds her boyfriend's hand",
      "holding on to her husband's arm as they cross the ice",
      "sits on her boyfriend's lap",
      "rests a hand on an old friend's arm",
      "one arm around her husband's waist",
      "stands with her hand on another woman's shoulder",
      "sleeps on the sofa, her cheek against her mother's chest",
    ]) {
      assert.equal(storySceneNamesSecondPerson(text), true, text);
    }
  });

  it('not their things, a picture or a thought of them, or the lead herself', () => {
    for (const text of [
      "wears her boyfriend's jacket over her shoulders",
      "rests her head on her boyfriend's jacket",
      "holds her boyfriend's hand luggage",
      "puts her hand in her boyfriend's coat pocket",
      "sits on her cousin's back porch",
      "sits in her brother's arm chair",
      "leans against her father's chest of drawers",
      "walks into her friend's house",
      "looks at her friend's photo",
      "looks at a photo of her head on her boyfriend's shoulder",
      "smiles at a framed picture of herself holding her boyfriend's hand",
      "remembers holding her boyfriend's hand",
      "dreaming of resting her head on her husband's shoulder",
      "wishes she was holding her sister's hand",
      "sits alone, thinking of her head on her boyfriend's shoulder",
      "not holding her boyfriend's hand",
      "walks home without holding her boyfriend's hand",
      // Story names the lead like this too.
      "A cup rests in the woman's hand.",
      "A ring sits on a woman's hand.",
      'rests her head on his shoulder',
    ]) {
      // Not just left to the counter: it reads one person too.
      assert.equal(countPoseGuidePeople(text, { sexVocabulary: false }), 1, text);
      assert.equal(storySceneNamesSecondPerson(text), false, text);
    }
  });

  it('Solo wins on an adult story, and a picked pose is left alone', () => {
    const text = 'She pours coffee for the man beside her.';
    assert.equal(storyPoseForcePeople({ text, adult: true, solo: true, playerPosed: false }), 1);
    assert.equal(storyPoseForcePeople({ text, adult: false, solo: true, playerPosed: false }), 2);
    assert.equal(storyPoseForcePeople({ text, adult: false, solo: false, playerPosed: true }), undefined);
  });
});
