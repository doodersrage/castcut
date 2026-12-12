import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dayPoseFirstLine,
  assembleDayStillPrompt,
  finishDayStillPrompt,
  queuedDayStillPrompt,
  type DayStillPromptFacts,
} from './still-prompt';
import { auditStillPrompt } from '../still/prompt-audit';
import { buildCompactDayDuoRecipe, buildRapidSuggestiveDuoRecipe } from '../play/rapid-duo-recipe';
import { dayDuoPoseWords } from '../pose/coaching';

const RECIPE =
  'Edit Image 1: Day photo: One woman alone. She dances. She wears the outfit from the second image. Moment: dancing under club lights. Place: nightclub dance floor. Keep her face from the first image. Match her body to the third image (pose map).';

const facts = (over: Partial<DayStillPromptFacts> = {}): DayStillPromptFacts => ({
  slotPrompt: RECIPE,
  beat: 'dancing under club lights',
  setting: 'nightclub dance floor',
  dayMood: 'everyday',
  adult: false,
  leadNoun: 'woman',
  partner: null,
  partnerOutfit: null,
  leadOutfit: null,
  dressedPlateIsClothingImage: false,
  pickedShoes: '',
  footwear: '',
  footwearImage: null,
  pose: { layout: 'dance', poseKey: 'dance:1', figures: 1 },
  cueLayouts: new Set(['dance']),
  kleinFace: false,
  ...over,
});

describe('assembleDayStillPrompt', () => {
  it('a one-person recipe carries a one-person cue, inside the recipe', () => {
    const { prompt, cued, recipe } = assembleDayStillPrompt(facts());
    assert.equal(recipe, true);
    assert.equal(cued, false);
    assert.match(prompt, /Pose: dancing alone/);
    assert.deepEqual(auditStillPrompt(prompt, { people: 1, imageCount: 3 }), []);
  });

  it('the dressed plate as the clothing image is named as a picture of her, with the shoes', () => {
    const { prompt } = assembleDayStillPrompt(
      facts({
        dressedPlateIsClothingImage: true,
        pickedShoes: 'white sneakers',
        footwear: 'white sneakers',
      })
    );
    assert.match(
      prompt,
      /the outfit and the shoes shown in the second image \(the same person, dressed, standing\)/
    );
    assert.match(prompt, /FOOTWEAR \(mandatory\)/);
  });

  it('a lying still does not call the dressed plate standing', () => {
    const lying = facts({
      dressedPlateIsClothingImage: true,
      beat: 'lying on her back on a picnic blanket',
      pose: { layout: 'lie', poseKey: 'lie:1', figures: 1 },
    });
    const { prompt } = assembleDayStillPrompt(lying);
    assert.match(prompt, /the outfit shown in the second image \(the same person, dressed\)/);
    assert.doesNotMatch(prompt, /standing/);
  });

  it('a reroll nudge is appended once, and a pose-miss nudge spells the pose out', () => {
    const brief =
      'Edit instruction for a Day still — evening: she leans on the rail.\nMatch Image 3 silhouette exactly.';
    const { prompt, cued } = assembleDayStillPrompt(
      facts({
        slotPrompt: brief,
        pose: { layout: 'rail', poseKey: 'rail:1', figures: 1 },
        cueLayouts: new Set(),
        qualityNudge: 'pose did not match the guide',
      })
    );
    assert.match(prompt, /QUALITY FIX: pose did not match the guide/);
    assert.equal(typeof cued, 'boolean');
  });

  it('a man lead is swapped at the end, keeping his own description', () => {
    const assembled = assembleDayStillPrompt(facts({ leadNoun: 'man' }));
    assert.equal(assembled.swapLead, true);
    const finished = finishDayStillPrompt(assembled.prompt, {
      adultMood: false,
      adult: false,
      swapLead: assembled.swapLead,
      leadDescriptor: 'a tall man with a grey beard',
    });
    assert.match(finished, /One man alone/);
    assert.doesNotMatch(finished, /\bShe\b/);
  });
});

describe('queuedDayStillPrompt', () => {
  it('with nothing in the second slot the pose map is the second image', () => {
    const brief = 'Keep the Keep/Image 2 outfit. Match Image 3 silhouette exactly.';
    const queued = queuedDayStillPrompt(brief, { second: false, third: true });
    assert.equal(queued.guideIsImage2, true);
    assert.equal(queued.imageCount, 2);
    assert.deepEqual(auditStillPrompt(queued.prompt, { imageCount: queued.imageCount }), []);
    const three = queuedDayStillPrompt(brief, { second: true, third: true });
    assert.equal(three.prompt, brief);
    assert.equal(three.imageCount, 3);
  });
});

describe('a beat the player typed for a man lead', () => {
  it('reaches the prompt as typed, a built-in beat is left to the usual swap', async () => {
    const { buildDaySlotPromptForStill, dayBeatIsTyped } = await import('./still-prompt');
    const { resolveDayQueueIdentityPlate } = await import('./plate');
    const typed = 'he fixes his bike in the garage, grease on his hands';
    const plate = { filename: 'cast-plate-mateo.png', source: 'cast' as const };
    const character = {
      id: 'char-mateo',
      name: 'Mateo',
      version: 1,
      updatedAt: 1,
      descriptor: 'a man with a short beard',
    };
    const build = (slot: Record<string, unknown>) =>
      buildDaySlotPromptForStill(
        { id: 'morning', label: 'morning', location: 'garage', ...slot } as never,
        {
          plate,
          queuePlate: resolveDayQueueIdentityPlate({ character, displayPlate: plate } as never),
          character,
          hasPlate: true,
          leadNoun: 'man',
          dayMood: 'everyday',
          intimateEnabled: false,
          allowCompanions: false,
          model: 'qwen-image-edit-2511-lightning-8',
          defaultPoseGuideStyle: 'openpose',
        } as never
      );
    assert.equal(dayBeatIsTyped({ sceneHints: typed, sceneHintsTyped: typed }), true);
    assert.equal(dayBeatIsTyped({ sceneHints: 'lying on her side', sceneHintsTyped: typed }), false);
    const prompt = build({ sceneHints: typed, sceneHintsTyped: typed });
    // In the prompt's working voice (swapped back for him at the end).
    assert.match(prompt, /she fixes her bike/);
    const finished = finishDayStillPrompt(prompt, { adultMood: false, adult: false, swapLead: true });
    assert.match(finished, /he fixes his bike in the garage, grease on his hands/);
    assert.doesNotMatch(finished, /she fixes|her bike/);
  });
});

describe('a Scene set in a location record (M8 T2)', () => {
  it('draws the location\'s look in every shot set there, never her home\'s', async () => {
    const { buildDaySlotPromptForStill } = await import('./still-prompt');
    const { resolveDayQueueIdentityPlate } = await import('./plate');
    const plate = { filename: 'cast-plate-mara.png', source: 'cast' as const };
    const character = { id: 'char-mara', name: 'Mara', version: 1, updatedAt: 1 };
    const locations = [
      {
        id: 'loc-cafe',
        name: 'Corner café',
        setting: 'INT' as const,
        look: 'green tiled counter, brass espresso machine, chalkboard menu',
        aliases: [],
        createdAt: 1,
      },
      {
        id: 'loc-flat',
        name: "Lena's flat",
        setting: 'INT' as const,
        look: 'yellow kitchen cabinets, a checkered floor',
        aliases: [],
        createdAt: 1,
      },
    ];
    const build = (slot: Record<string, unknown>) =>
      buildDaySlotPromptForStill(
        { id: 'morning', label: 'morning', ...slot } as never,
        {
          plate,
          queuePlate: resolveDayQueueIdentityPlate({ character, displayPlate: plate } as never),
          character,
          hasPlate: true,
          leadNoun: 'woman',
          dayMood: 'everyday',
          intimateEnabled: false,
          allowCompanions: false,
          locations,
          model: 'qwen-image-edit-2511-lightning-8',
          defaultPoseGuideStyle: 'openpose',
        } as never
      );
    const look = /at Corner café: green tiled counter, brass espresso machine, chalkboard menu/;
    for (const [location, beat] of [
      ['at the counter', 'orders a coffee'],
      ['by the window table', 'reads a paper'],
    ]) {
      assert.match(build({ location, sceneHints: beat, locationId: 'loc-cafe' }), look);
    }
    // A kitchen at someone else's place: that place, not her own apartment's design.
    const flat = build({ location: 'kitchen', sceneHints: 'makes tea', locationId: 'loc-flat' });
    assert.match(flat, /at Lena's flat: yellow kitchen cabinets/);
    assert.doesNotMatch(flat, /in her apartment:/);
    // Without a record, her kitchen is her home's, as before.
    assert.match(build({ location: 'kitchen', sceneHints: 'makes tea' }), /in her apartment:/);
    // A record that is gone: the words as they are.
    assert.doesNotMatch(
      build({ location: 'at the counter', sceneHints: 'orders', locationId: 'loc-gone' }),
      /Corner café/
    );
  });
});

describe('a shot\'s story state (M8 T5)', () => {
  it('follows the beat in the prompt, and a typed beat stays typed', async () => {
    const { buildDaySlotPromptForStill } = await import('./still-prompt');
    const { resolveDayQueueIdentityPlate } = await import('./plate');
    const plate = { filename: 'cast-plate-mara.png', source: 'cast' as const };
    const character = { id: 'char-mara', name: 'Mara', version: 1, updatedAt: 1 };
    const beat = 'waits at the bus stop in the rain';
    const prompt = buildDaySlotPromptForStill(
      {
        id: 'evening',
        label: 'evening',
        location: 'bus stop',
        sceneHints: beat,
        sceneHintsTyped: beat,
        state: {
          carries: [{ text: 'the red umbrella' }],
          changes: [{ text: 'left hand bandaged' }],
        },
      } as never,
      {
        plate,
        queuePlate: resolveDayQueueIdentityPlate({ character, displayPlate: plate } as never),
        character,
        hasPlate: true,
        leadNoun: 'woman',
        dayMood: 'everyday',
        intimateEnabled: false,
        allowCompanions: false,
        model: 'qwen-image-edit-2511-lightning-8',
        defaultPoseGuideStyle: 'openpose',
      } as never
    );
    assert.match(
      prompt,
      /waits at the bus stop in the rain\. She carries the red umbrella\. Keep visible: left hand bandaged\./
    );
  });
});

describe('pubic hair (a Cast trait)', () => {
  it('is said on a nude Raunchy still and never on a clothed one', async () => {
    const { buildDaySlotPromptForStill } = await import('./still-prompt');
    const { resolveDayQueueIdentityPlate } = await import('./plate');
    const plate = { filename: 'cast-plate-nora.png', source: 'cast' as const };
    const character = {
      id: 'char-nora',
      name: 'Nora',
      version: 1,
      updatedAt: 1,
      descriptor: 'a woman with long red hair',
      traits: { sex: 'woman', pubicHair: 'trimmed' },
    };
    const build = (dayMood: string, sceneHints: string) =>
      buildDaySlotPromptForStill(
        { id: 'morning', label: 'morning', location: 'bedroom', sceneHints } as never,
        {
          plate,
          queuePlate: resolveDayQueueIdentityPlate({ character, displayPlate: plate } as never),
          character,
          hasPlate: true,
          leadNoun: 'woman',
          dayMood,
          intimateEnabled: true,
          allowCompanions: false,
          model: 'qwen-image-edit-2511-lightning-8',
          defaultPoseGuideStyle: 'openpose',
        } as never
      );
    assert.match(
      build('raunchy', 'solo naked lying on her back on the unmade bed fingering herself'),
      /neatly trimmed pubic hair/
    );
    assert.doesNotMatch(build('everyday', 'making coffee in the kitchen'), /pubic/);
  });
});

  describe('piggyback and head on a shoulder are placed body by body (live A/B 2026-10-05)', () => {
    const PIGGYBACK = "piggyback ride on a friend's back across the park, both laughing";
    const HEAD = "resting her head on her partner's shoulder on a bench by the river at night";
    const duo = (beat: string, layout: string, over: Partial<DayStillPromptFacts> = {}) =>
      facts({
        slotPrompt: buildRapidSuggestiveDuoRecipe({ beat, poseGuide: 'third' })!,
        beat,
        dayMood: 'suggestive',
        pose: { layout, poseKey: `${layout}:2`, figures: 2 },
        cueLayouts: new Set([layout]),
        ...over,
      });

    it('the couple recipe gets a Pose: sentence after the Moment, and no generic cue line', () => {
      const { prompt, cued } = assembleDayStillPrompt(duo(PIGGYBACK, 'piggyback'));
      assert.equal(cued, true);
      assert.match(
        prompt,
        /Moment: piggyback ride on a friend's back across the park, both laughing\. Pose: piggyback ride: she rides up on his back, her arms around his shoulders from behind and her legs wrapped around his waist; he stands leaning forward, his hands holding her thighs at his hips; both faces toward the camera, seen from the side\./
      );
      assert.doesNotMatch(prompt, /POSE DETAIL|one person carries the other/);
    });

    it('head on a shoulder: her head down on his, his head straight; standing beats stand', () => {
      const seated = assembleDayStillPrompt(duo(HEAD, 'head_shoulder')).prompt;
      assert.match(
        seated,
        /Pose: side by side, she leans her head down onto his shoulder, her cheek resting on his shoulder, eyes closed; he sits upright, head straight, his arm around her\./
      );
      const standing = assembleDayStillPrompt(
        duo('standing at the rail, her head on his shoulder', 'head_shoulder')
      ).prompt;
      assert.match(standing, /he stands upright/);
    });

    it('the long brief keeps its usual cue (the words changed nothing on Rapid’s brief)', () => {
      const brief = (cueLayouts: Set<string>) =>
        assembleDayStillPrompt(
          duo(PIGGYBACK, 'piggyback', {
            slotPrompt: `Edit instruction for a Day still: ${PIGGYBACK}.`,
            cueLayouts,
          })
        );
      assert.doesNotMatch(brief(new Set()).prompt, /POSE DETAIL|rides up on/);
      assert.match(
        brief(new Set(['piggyback'])).prompt,
        /^POSE DETAIL \(as Image 3 shows\): one person carries the other on their back/m
      );
    });

    it('a same-sex partner keeps the name the prompt uses', () => {
      const partner = { name: 'Ana', noun: 'woman' as const };
      const slotPrompt = buildCompactDayDuoRecipe({
        beat: PIGGYBACK,
        poseGuide: 'third',
        partner: { partner, image: 'second' },
      })!;
      const { prompt } = assembleDayStillPrompt(
        duo(PIGGYBACK, 'piggyback', { slotPrompt, partner, dayMood: 'everyday' })
      );
      assert.match(
        prompt,
        /she rides up on her friend’s back, .*; her friend stands leaning forward, hands holding her thighs at the hips;/
      );
    });

    it('a couple recipe written for a man lead names him first', () => {
      const slotPrompt = buildRapidSuggestiveDuoRecipe({
        beat: HEAD,
        poseGuide: 'third',
        lead: 'man',
      })!;
      const { prompt, swapLead } = assembleDayStillPrompt(
        duo(HEAD, 'head_shoulder', { slotPrompt, leadNoun: 'man' })
      );
      assert.equal(swapLead, false);
      assert.match(prompt, /Pose: side by side, he leans his head down onto her shoulder/);
    });

    it('other layouts, one-person stills, adult stills and custom poses are left alone', () => {
      assert.equal(dayDuoPoseWords('hug', { lead: 'she', partner: 'he' }), null);
      const solo = assembleDayStillPrompt(
        duo(PIGGYBACK, 'piggyback', { pose: { layout: 'piggyback', figures: 1 } })
      ).prompt;
      assert.doesNotMatch(solo, /rides up on/);
      assert.doesNotMatch(
        assembleDayStillPrompt(duo(PIGGYBACK, 'piggyback', { adult: true })).prompt,
        /rides up on/
      );
      assert.doesNotMatch(
        assembleDayStillPrompt(duo(PIGGYBACK, 'piggyback', { customPose: 'standing' })).prompt,
        /rides up on/
      );
    });
  });

describe('dayPoseFirstLine', () => {
  it('leads with the recipe stance, then the beat\'s action, and names the pose map image', () => {
    const prompt =
      'SCENE: she is on the bridge.\nDay photo: One woman alone. Camera: a low angle. She walks across the frame, seen from a three-quarter side angle — not toward the camera — mid-step, one foot ahead of the other, full body in frame. She wears the outfit and the shoes shown in the second image (the same person, dressed, standing). Moment: pausing mid-stride. Match her body to the third image (pose map).';
    assert.equal(
      dayPoseFirstLine(prompt),
      'POSE FIRST: she walks across the frame, seen from a three-quarter side angle — not toward the camera — mid-step, one foot ahead of the other, full body in frame — pausing mid-stride, exactly as the pose map in Image 3 shows.'
    );
  });

  it('falls back to the Pose: sentence, then the Moment', () => {
    assert.equal(
      dayPoseFirstLine(
        'Day photo: One woman alone. She wears the outfit from the second image. Moment: checking a phone. Pose: one hand holds a phone up near the face, elbow bent. Match her body to the third image (pose map).'
      ),
      'POSE FIRST: one hand holds a phone up near the face, elbow bent — checking a phone, exactly as the pose map in Image 3 shows.'
    );
    assert.equal(
      dayPoseFirstLine(
        'Day photo: One woman alone. She wears everyday clothes. Moment: raising a glass for a toast. Match her body to the second image (pose map).'
      ),
      'POSE FIRST: she is raising a glass for a toast, exactly as the pose map in Image 2 shows.'
    );
  });

  it('without a map (Qwen-Image 2.1): a couple recipe leads with its Pose:, said once', () => {
    assert.equal(
      dayPoseFirstLine(
        'Day photo: A woman and a man together, both fully clothed. Moment: hugging on the balcony. Pose: the two people face each other, arms wrapped around each other.',
        { withoutMap: true }
      ),
      'POSE FIRST: the two people — face each other, arms wrapped around each other.'
    );
  });

  it('without a map (Qwen-Image 2.1): stance and action, no map named', () => {
    const recipe =
      'Day photo: One woman alone. She crouches low, knees bent deep. Moment: crouching to lock a bike at the rack, keys in hand. Match her body to the third image (pose map).';
    assert.equal(
      dayPoseFirstLine(recipe, { withoutMap: true }),
      'POSE FIRST: she crouches low, knees bent deep — crouching to lock a bike at the rack, keys in hand.'
    );
    assert.equal(
      dayPoseFirstLine('Day photo: One woman alone. Moment: reading on the bench.', {
        withoutMap: true,
      }),
      'POSE FIRST: she is reading on the bench.'
    );
  });

  it('says nothing without a pose map', () => {
    assert.equal(dayPoseFirstLine('Day photo: One woman alone. She walks mid-step.'), '');
  });
});

describe('dayPoseFirstLine — two people', () => {
  it('leads a duo recipe with its Pose: sentence, else the Moment', () => {
    assert.equal(
      dayPoseFirstLine(
        'Day photo: A woman and a man together, both fully clothed. Moment: sitting on the steps. Pose: side by side, she leans her head onto his shoulder. Match their two bodies to the third image (pose map).'
      ),
      'POSE FIRST: the two people — side by side, she leans her head onto his shoulder, exactly as the pose map in Image 3 shows.'
    );
    assert.equal(
      dayPoseFirstLine(
        'Day photo: A woman and a man together. Moment: hugging a friend hello on the sidewalk, both smiling. Match their two bodies to the third image (pose map).'
      ),
      'POSE FIRST: the two people — hugging a friend hello on the sidewalk, both smiling, exactly as the pose map in Image 3 shows.'
    );
  });
});

describe('withNudeBodyPlateLine', () => {
  it('puts the body line after the face line, once (2026-10-18)', async () => {
    const { withNudeBodyPlateLine } = await import('./still-prompt');
    const out = withNudeBodyPlateLine('Explicit solo photo. Keep her face from the first image. Photorealistic photograph.');
    assert.match(out, /Keep her face from the first image\. Her body is the second image \(the same woman\): keep her figure/);
    assert.match(out, /she wears nothing here/);
    assert.equal(withNudeBodyPlateLine(out), out);
    assert.match(withNudeBodyPlateLine('Keep his face from the first image.', true), /His body is the second image \(the same man\)/);
  });
});

describe('withDuoLeadBodyLine', () => {
  it('names the third image as her body and clothes, after the faces sentence (2026-10-18)', async () => {
    const { withDuoLeadBodyLine } = await import('./still-prompt');
    const out = withDuoLeadBodyLine(
      'Day photo. Keep her face from the first image; the man has the face from the second image (a bald man). Place: a rooftop.'
    );
    assert.match(out, /\(a bald man\)\. Her body and clothes are the third image: her figure/);
    assert.equal(withDuoLeadBodyLine(out), out);
  });
});

describe('withDuoPartnerBodyLine', () => {
  it('names the partner picture and lets the outfit words defer to it (2026-10-18)', async () => {
    const { withDuoPartnerBodyLine } = await import('./still-prompt');
    const out = withDuoPartnerBodyLine(
      'She wears a burgundy mini dress; he wears a casual shirt and jeans. Keep her face from the first image; the man has the face from the second image. Place: a bar.',
      'man',
      'fourth'
    );
    assert.match(out, /; he wears the outfit shown in the fourth image\./);
    assert.match(out, /The man's body and clothes are the fourth image: his figure/);
    assert.doesNotMatch(out, /casual shirt and jeans/);
    assert.equal(withDuoPartnerBodyLine(out, 'man', 'fourth'), out);
  });
});

describe('withNudeDuoLeadBodyLine', () => {
  it('puts the lead body sentence after the faces sentence, once', async () => {
    const { withNudeDuoLeadBodyLine } = await import('./still-prompt');
    const prompt =
      'Explicit sex photo: Side view, exactly two people. The woman sits on the edge of the bed. Keep her face from the first image; the man has the face from the second image (a man in his forties, with a bald head). Photorealistic photograph.';
    const out = withNudeDuoLeadBodyLine(prompt);
    assert.match(
      out,
      /second image \(a man in his forties, with a bald head\)\. Her body is the third image \(the same woman\)/
    );
    assert.match(out, /she wears nothing here; never paste that photo/);
    assert.equal(withNudeDuoLeadBodyLine(out), out);
    assert.match(withNudeDuoLeadBodyLine(prompt, false, 'fourth'), /Her body is the fourth image/);
  });
});

describe('POSE FIRST for custom poses (2.1 and Edit 2511)', () => {
  const CUSTOM = 'reclining back against a sofa, her left arm raised overhead, legs apart';

  it('a custom pose opens the prompt as POSE FIRST, and stays in the Pose: sentence', () => {
    const { prompt } = assembleDayStillPrompt(
      facts({ poseFirst: true, poseFirstWithoutMap: true, customPose: CUSTOM })
    );
    assert.match(prompt, new RegExp(`^POSE FIRST: she is ${CUSTOM}\\.\\n`));
    assert.match(prompt, new RegExp(`Pose: ${CUSTOM}\\.`));
  });

  it('an adult still on 2.1 leads with its pose too; Edit 2511 keeps its clothed-only rule', () => {
    const adult = { dayMood: 'intimate', adult: true };
    const qwen21 = assembleDayStillPrompt(
      facts({ ...adult, poseFirst: true, poseFirstWithoutMap: true })
    ).prompt;
    assert.match(qwen21, /^POSE FIRST: /);
    const edit2511 = assembleDayStillPrompt(facts({ ...adult, poseFirst: true })).prompt;
    assert.doesNotMatch(edit2511, /^POSE FIRST: /);
  });

  it('Edit 2511: a custom pose leads as POSE FIRST pointed at its map, and stays in the Pose: sentence', () => {
    // Pose bench (2026-10-21): mid-prompt only, 2511 stood a plank up 4/4 and faced back views
    // to the camera.
    const { prompt } = assembleDayStillPrompt(facts({ poseFirst: true, customPose: CUSTOM }));
    assert.match(
      prompt,
      new RegExp(`^POSE FIRST: she is ${CUSTOM}, exactly as the pose map in Image 3 shows\\.\\n`)
    );
    assert.match(prompt, new RegExp(`Pose: ${CUSTOM}\\.`));
  });

  it('an engine that does not lead with POSE FIRST keeps a custom pose in the Pose: sentence only', () => {
    const { prompt } = assembleDayStillPrompt(facts({ customPose: CUSTOM }));
    assert.doesNotMatch(prompt, /^POSE FIRST/);
    assert.match(prompt, new RegExp(`Pose: ${CUSTOM}\\.`));
  });

  it('a custom pose never calls the dressed plate standing', () => {
    const { prompt } = assembleDayStillPrompt(
      facts({
        poseFirst: true,
        customPose: 'face down, body raised on straight arms',
        dressedPlateIsClothingImage: true,
        beat: 'a morning workout',
      })
    );
    assert.doesNotMatch(prompt, /dressed, standing/);
  });
});

describe('a picked plain posture on an engine that drops the map (Qwen-Image 2.1)', () => {
  // A neutral beat: the pick lived only on the map 2.1 drops, and "Sit" came out standing
  // (camera bench, 2026-10-22).
  const NEUTRAL =
    'Edit Image 1: Day photo: One woman alone. She wears the outfit from the second image. Moment: takes a quiet moment for herself. Place: a sunny city park. Keep her face from the first image. Match her body to the third image (pose map).';
  const sit = (over: Partial<DayStillPromptFacts> = {}) =>
    assembleDayStillPrompt(
      facts({
        slotPrompt: NEUTRAL,
        beat: 'takes a quiet moment for herself',
        setting: 'a sunny city park',
        pose: { layout: null, poseKey: 'sit:1', figures: 1 },
        cueLayouts: new Set(),
        poseFirst: true,
        poseFirstWithoutMap: true,
        pickedPosture: 'sit',
        ...over,
      })
    ).prompt;

  it('says the pick as the Pose: sentence, and POSE FIRST leads with it', () => {
    const prompt = sit();
    assert.match(prompt, /Pose: seated, knees bent/);
    assert.match(prompt, /^POSE FIRST: seated, knees bent/);
  });

  it('not when the map rides along (Edit 2511), for standing, or when a Pose: cue is there', () => {
    assert.doesNotMatch(sit({ poseFirstWithoutMap: false }), /Pose: seated/);
    assert.doesNotMatch(sit({ pickedPosture: 'stand' }), /Pose: /);
    assert.doesNotMatch(sit({ pickedPosture: null }), /Pose: /);
    const jump = sit({
      pickedPosture: 'jump',
      pose: { layout: null, poseKey: 'jump:1', figures: 1 },
    });
    assert.equal(jump.match(/Pose: /g)?.length, 1);
  });
});


describe('a shot’s picked light and the Cast’s film style (Part 18 R3)', () => {
  it('ride on the still’s prompt only when picked', async () => {
    const { buildDaySlotPromptForStill } = await import('./still-prompt');
    const { resolveDayQueueIdentityPlate } = await import('./plate');
    const plate = { filename: 'cast-plate-mara.png', source: 'cast' as const };
    const build = (slot: Record<string, unknown>, character: Record<string, unknown>) =>
      buildDaySlotPromptForStill(
        { id: 'evening', label: 'evening', location: 'the balcony', sceneHints: 'leans on the rail', ...slot } as never,
        {
          plate,
          queuePlate: resolveDayQueueIdentityPlate({ character, displayPlate: plate } as never),
          character,
          hasPlate: true,
          leadNoun: 'woman',
          dayMood: 'everyday',
          intimateEnabled: false,
          allowCompanions: false,
          model: 'qwen-image-edit-2511-lightning-8',
          defaultPoseGuideStyle: 'openpose',
        } as never
      );
    const mara = { id: 'char-mara', name: 'Mara', version: 1, updatedAt: 1 };
    const plain = build({}, mara);
    assert.doesNotMatch(plain, /STYLE:|coloured neon/);
    const lit = build({ lighting: 'neon' }, { ...mara, filmStyle: { preset: 'film-35' } });
    assert.match(lit, /^LIGHT: coloured neon light/m);
    assert.equal((lit.match(/^LIGHT:/gm) ?? []).length, 1, 'one light line — Day’s own replaced');
    assert.match(lit, /\nSTYLE: the whole picture looks shot on 35 mm film/);
  });
});

describe('a picked lean names something to lean on (2026-11-12, Turbo)', () => {
  it('says a wall, post or railing — "something solid" stood her upright', async () => {
    const { withPickedPostureCue } = await import('./still-prompt');
    const out = withPickedPostureCue('Day photo: One woman alone. Moment: waits. Place: a plaza.', 'lean');
    assert.match(out, /Pose: leaning with her shoulder and hip against a wall, post or railing beside her\. Place:/);
  });
});

describe('a moment already a sentence leads the pose line as written', () => {
  // The flagship's close-ups (2026-11-15): "POSE FIRST: she is She stops at a crosswalk…" and
  // "she is Sunlight across a small, tidy kitchen…".
  const line = (moment: string) =>
    dayPoseFirstLine(`Day photo: One woman alone. Moment: ${moment}.`, { withoutMap: true });
  it('her own sentence, the place’s, or a verb of hers', () => {
    assert.equal(line('She stops at a crosswalk and laughs'), 'POSE FIRST: she stops at a crosswalk and laughs.');
    assert.equal(line('Sunlight across a small, tidy kitchen'), 'POSE FIRST: Sunlight across a small, tidy kitchen.');
    assert.equal(line('reads a book'), 'POSE FIRST: she reads a book.');
    assert.equal(line('on a park bench'), 'POSE FIRST: she is on a park bench.');
  });
});

describe('an adult Short where Adult is off', () => {
  it('is blocked at the queue, not played as Everyday with its adult beats', async () => {
    const { dayAdultQueueBlocked, DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE } = await import('./still-prompt');
    assert.equal(dayAdultQueueBlocked('intimate', false), DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE);
    assert.equal(dayAdultQueueBlocked('raunchy', false), DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE);
    assert.equal(dayAdultQueueBlocked('intimate', true), null);
    assert.equal(dayAdultQueueBlocked('everyday', false), null);
    assert.equal(dayAdultQueueBlocked('suggestive', false), null);
  });
});

describe('an adult Short while the page does not know yet whether Adult is on', () => {
  it('says it is checking, or could not check — never "turn Adult on"', async () => {
    const {
      dayAdultStatusBlocked,
      DAY_ADULT_STATUS_CHECKING_MESSAGE,
      DAY_ADULT_STATUS_UNKNOWN_MESSAGE,
      DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE,
    } = await import('./still-prompt');
    const status = (enabled: boolean, ready: boolean, checked: boolean) => ({ enabled, ready, checked });
    assert.equal(dayAdultStatusBlocked('intimate', status(false, false, false)), DAY_ADULT_STATUS_CHECKING_MESSAGE);
    assert.equal(dayAdultStatusBlocked('raunchy', status(false, true, false)), DAY_ADULT_STATUS_UNKNOWN_MESSAGE);
    // Known: on renders; off is left to dayAdultQueueBlocked's own message.
    assert.equal(dayAdultStatusBlocked('intimate', status(true, true, true)), null);
    assert.equal(dayAdultStatusBlocked('intimate', status(false, true, true)), null);
    assert.equal(dayAdultStatusBlocked('everyday', status(false, false, false)), null);
    assert.doesNotMatch(DAY_ADULT_STATUS_CHECKING_MESSAGE, /turn Adult on/);
    assert.doesNotMatch(DAY_ADULT_STATUS_UNKNOWN_MESSAGE, /turn Adult on/);
    assert.match(DAY_ADULT_OFF_QUEUE_BLOCKED_MESSAGE, /turn Adult on/);
  });
});
