import assert from 'node:assert/strict';
import { adultAgeLine, withAdultAgeLine } from '../adult/adult-age-safeguard';
import { describe, it } from 'node:test';
import {
  buildDaySlotPrompt,
  DAY_LATE_SLOT_INTIMATE_BEAT_PRESETS,
  DAY_LATE_SLOT_RAUNCHY_BEAT_PRESETS,
  DAY_SLOT_INTIMATE_BEAT_PRESETS,
  DAY_SLOT_RAUNCHY_BEAT_PRESETS,
  DAY_CLOTHED_MOOD_SEX_LEAK_RE,
  DAY_LATE_SLOT_SUGGESTIVE_BEAT_PRESETS,
  DAY_SLOT_SUGGESTIVE_BEAT_PRESETS,
  DAY_SLOT_SUGGESTIVE_DUO_BEAT_PRESETS,
  daySlotMatchesAdultMix,
  diversifyDaySlotScenes,
  isDayIntimateSoloBeat,
  isDayRaunchySoloBeat,
} from '../day/planner';
import { parseIntimateLayout } from '../day/pose-guide';
import { reinforceIntimateStillPrompt } from '../adult/intimate-prompt-clarify';
import { applyQueuePromptSteering } from '../queue/prompt-prep';
import {
  duoBeatClothing,
  rapidAdultSkipsPoseGuide,
  beatLiesDown,
  buildCompactDayRecipe,
  buildRapidDuoRecipe,
  buildRapidSoloRecipe,
  calmSexLaughter,
  buildRapidSuggestiveRecipe,
  buildRapidVacationRecipe,
  isRapidDuoRecipePrompt,
  rapidDuoSurface,
  suggestiveBeatClothes,
} from './rapid-duo-recipe';

const DUO_BEATS = [
  ...Object.values(DAY_SLOT_INTIMATE_BEAT_PRESETS).flat(),
  ...Object.values(DAY_LATE_SLOT_INTIMATE_BEAT_PRESETS).flat(),
  ...Object.values(DAY_SLOT_RAUNCHY_BEAT_PRESETS).flat(),
  ...Object.values(DAY_LATE_SLOT_RAUNCHY_BEAT_PRESETS).flat(),
].filter(beat => !isDayIntimateSoloBeat(beat) && !isDayRaunchySoloBeat(beat));

const nightSlot = { id: 'night', label: 'Night', sceneHints: '', location: 'bedroom' } as never;

function duoPrompt(beat: string, model: string): string {
  return buildDaySlotPrompt({
    slot: { ...(nightSlot as object), sceneHints: beat } as never,
    characterName: 'Lana',
    characterDescriptor: 'white woman in her 30s',
    hasPlate: true,
    plateSource: 'cast',
    poseGuide: true,
    model,
    dayMood: 'raunchy',
    intimateMix: 'duo',
    omitGarment: true,
    faceOnlyIdentity: true,
  });
}

describe('Rapid duo recipe', () => {
  it('gives every duo beat preset a compact recipe', () => {
    for (const beat of DUO_BEATS) {
      const recipe = buildRapidDuoRecipe({ beat, timeOfDay: 'night', poseGuide: true });
      assert.ok(recipe, beat);
      // Compact, not the ~9k brief that drowned the beat; the anatomy and sweat lines (2026-11-04)
      // added ~260 chars and the poses held on the user's stills.
      assert.ok(recipe.length < 1500, `${recipe.length} chars: ${beat}`);
      assert.doesNotMatch(recipe, /\bdoggy/i, beat);
    }
  });

  it('replaces the full brief on Rapid AIO and Edit 2511', () => {
    const beat = 'against the bedroom wall mid-sex, night city glow';
    const rapid = duoPrompt(beat, 'qwen-rapid-aio-edit-nsfw');
    assert.ok(isRapidDuoRecipePrompt(rapid));
    assert.match(rapid, /leans her back against the bedroom wall/);
    assert.doesNotMatch(rapid, /DUO ACT:|POSE LOCK:|HEADCOUNT/);
    // Edit 2511 shares the adult recipes (pose-model-profile: compactDayRecipes); others don't.
    assert.ok(isRapidDuoRecipePrompt(duoPrompt(beat, 'qwen-image-edit-2511')));
    assert.ok(!isRapidDuoRecipePrompt(duoPrompt(beat, 'qwen-image-edit-2509')));
  });

  it('survives reinforce and Rapid queue steering unchanged', () => {
    const bare = duoPrompt('bent over the bathroom sink mid-sex with a partner behind', 'qwen-rapid-aio-edit-nsfw');
    assert.equal(reinforceIntimateStillPrompt(bare), bare);
    // As Day queues it: with the people's age sentence after the pose (finishDayStillPrompt).
    const recipe = withAdultAgeLine(
      bare,
      adultAgeLine({ lead: { noun: 'woman' }, partner: { noun: 'man' }, people: 2 })
    );
    const steer = (positive: string) =>
      applyQueuePromptSteering({
        positive,
        model: 'qwen-rapid-aio-edit-nsfw',
        realismMode: 'off' as never,
        anatomyMode: 'off' as never,
        tool: 'day',
      }).positive;
    const positive = steer(recipe);
    assert.ok(positive.startsWith(recipe));
    assert.ok(positive.length < recipe.length + 200);
    // A recipe that reaches the queue with no age sentence gets the generic one.
    assert.match(steer(bare), /Everyone in the picture is an adult in their thirties/);
  });

  it('drops worn-clothes clauses from a nude two-men Moment after the beat is masculinised', () => {
    const men = { lead: 'man' as const, partner: { partner: { kind: 'cast', noun: 'man' }, image: 'face' } } as never;
    for (const beat of [
      'straddling his boyfriend on the couch, a shirt and trousers pushed up, both adults fully visible mid-kiss',
      'bent over the hotel desk mid-sex with his boyfriend behind, a shirt and trousers around his waist',
    ]) {
      const moment = /Moment: [^.]*\./.exec(buildRapidDuoRecipe({ beat, ...(men as object) })!)?.[0] ?? '';
      assert.doesNotMatch(moment, /shirt|trousers/, moment);
    }
  });

  it('reads who gives oral and which furniture the beat names', () => {
    assert.match(
      buildRapidDuoRecipe({ beat: 'she goes down on her partner on the couch — oral, both adults fully visible' })!,
      /woman kneels on the floor between his knees/
    );
    // She gives: a side view with her face in profile (contact 5/6 vs 0/6 for "both faces in frame").
    for (const beat of [
      'she goes down on her partner on the couch — oral, both adults fully visible',
      'she kneels on the kitchen floor giving her partner oral sex',
    ]) {
      const recipe = buildRapidDuoRecipe({ beat })!;
      assert.match(recipe, /Side view, exactly one man and one woman\..*her face in profile at his (?:hips|lap)/, beat);
      assert.doesNotMatch(recipe, /both faces in frame|looking up at him/, beat);
    }
    assert.match(
      buildRapidDuoRecipe({ beat: 'going down on her at the edge of the bed in morning light, partner kneeling between her thighs' })!,
      /sits on the edge of the bed, feet on the floor, leaning back/
    );
    assert.match(
      buildRapidDuoRecipe({ beat: 'going down on her in the late-morning sheets, partner between her thighs' })!,
      /sits on the edge of the bed, feet on the floor, leaning back.*the man kneels upright on the floor between her knees, his back straight, his face in profile/
    );
    // No kneel and a rug: she sits on the couch edge, not on "the edge of the rug".
    assert.match(
      buildRapidDuoRecipe({ beat: 'oral sex on the living-room rug with a partner when the pizza arrives' })!,
      /sits on the edge of the couch,/
    );
    assert.match(
      buildRapidDuoRecipe({ beat: 'A distinct adult partner kneeling for oral sex on Lana — head between thighs' })!,
      /woman stands with her back against the wall/
    );
    assert.equal(rapidDuoSurface('partner mid-sex over the arm of the couch as takeout spills across the floor'), 'arm of the couch');
    assert.equal(rapidDuoSurface('going down on her at the edge of the bed'), 'edge of the bed');
    assert.equal(rapidDuoSurface('reverse cowgirl on the hotel armchair'), 'hotel armchair');
  });

  it('draws the seated-oral guide for a Rapid 69 / face-sit beat so the pose check agrees', async () => {
    const { planDaySlotPose } = await import('../day/slot-pose');
    const { resolveSceneGuidePlan } = await import('../day/pose-guide');
    const layoutFor = (
      model: string,
      beat = 'sixty-nine on the couch in afternoon light — both adults fully visible'
    ) => {
      const plan = planDaySlotPose({
        slot: { id: 'afternoon', sceneHints: beat, location: 'apartment' } as never,
        dayMood: 'raunchy',
        intimateMix: 'duo',
        allowCompanions: true,
        model,
      });
      return resolveSceneGuidePlan(plan.sceneText, 0, { ...plan.options, openPose: true }).intent.intimate;
    };
    assert.equal(layoutFor('qwen-rapid-aio-edit-nsfw'), 'oral');
    assert.equal(
      layoutFor('qwen-rapid-aio-edit-nsfw', 'sitting on his face on the bed — face-sitting a partner'),
      'oral'
    );
    assert.equal(layoutFor('qwen-image-edit-2511'), 'sixty_nine');
    // v23 draws neither a 69 nor face-sitting: the recipe says seated oral, not the act's name.
    const { buildRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const recipe = buildRapidDuoRecipe({
      beat: 'sixty-nine on the living-room rug with a partner when the pizza arrives',
    })!;
    assert.match(recipe, /sits on the edge of the couch.* pressed to her vulva/);
    assert.doesNotMatch(recipe, /sixty-nine|astride his face/);
  });

  it('builds Story recipes only on Rapid, with the right image slots and wardrobe', async () => {
    const { buildStoryRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const clothed = buildStoryRapidDuoRecipe({
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb:
        'Lana having quick standing sex with a distinct adult partner in a half-hidden public spot — clothes open, risk of being seen.',
      omitGarment: false,
      hasGarmentImage: true,
      hasPoseGuide: true,
    })!;
    assert.match(clothed, /his penis penetrating her vaginal opening from behind/);
    assert.match(clothed, /outfit from the second image, pushed open/);
    assert.match(clothed, /third image \(pose map\)/);
    // When no garment packshot is attached, keep the outfit wording from the Story brief so the
    // still and its animated clip match (instead of generic "top pulled up … bottoms pulled down").
    const namedOutfit = buildStoryRapidDuoRecipe({
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb: 'She wraps her fingers around his neck during oral sex on the edge of the bed.',
      omitGarment: false,
      hasGarmentImage: false,
      hasPoseGuide: true,
      guideLayout: 'oral',
      outfit: 'draped in blood-red silk gown slit to thigh',
    })!;
    assert.match(namedOutfit, /She wears draped in blood-red silk gown slit to thigh, pushed open/);
    assert.doesNotMatch(namedOutfit, /bottoms pulled down/);
    assert.doesNotMatch(clothed, /completely nude/);
    const nude = buildStoryRapidDuoRecipe({
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb: 'A distinct adult partner kneeling for oral sex on Lana — head between thighs, nude bodies.',
      omitGarment: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
    })!;
    assert.match(nude, /completely nude/);
    assert.match(nude, /second image \(pose map\)/);
    assert.equal(
      buildStoryRapidDuoRecipe({
        model: 'qwen-image-edit-2511',
        blurb: 'missionary on the bed',
        omitGarment: true,
        hasGarmentImage: false,
        hasPoseGuide: false,
      }),
      null
    );
    const qwen21 = buildStoryRapidDuoRecipe({
      model: 'qwen-image-2.1-edit-turbo-8',
      blurb: 'reverse cowgirl on the bed',
      omitGarment: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
      guideLayout: 'bent',
    })!;
    assert.match(qwen21, /^Explicit sex photo:/);
    assert.match(qwen21, /Reverse cowgirl/);
    assert.doesNotMatch(qwen21, /pose map|bent forward/i);
  });

  it("Story: places the bodies the pose map draws, not the blurb's other layout", async () => {
    const { buildStoryRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const blurb =
      'She’s standing with her back against a filing cabinet, heels planted wide as she pulls you forward into a slow, grinding reverse straddle — hands gripping your hips';
    const input = {
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb,
      omitGarment: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
    };
    // The writer's pose drew a standing map: the recipe stands them too.
    const standing = buildStoryRapidDuoRecipe({ ...input, guideLayout: 'standing' })!;
    assert.match(standing, /^Explicit sex photo: Both stand\./);
    assert.doesNotMatch(standing, /lies flat on his back|astride/);
    // A map that isn't a sex layout (or no map) leaves the blurb's own read.
    const own = buildStoryRapidDuoRecipe({ ...input, guideLayout: 'stand' })!;
    assert.match(own, /Reverse cowgirl/);
    assert.equal(
      buildStoryRapidDuoRecipe({ ...input, hasPoseGuide: false, guideLayout: 'standing' }),
      buildStoryRapidDuoRecipe({ ...input, hasPoseGuide: false })
    );
  });

  it('drops conflicting Moment text on layout override / strapon facesit and strips "still in " from outfit', async () => {
    const { buildStoryRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const override = buildStoryRapidDuoRecipe({
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb: 'She is in reverse cowgirl straddling a distinct adult partner.',
      omitGarment: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
      guideLayout: 'bent',
    })!;
    assert.match(override, /bent forward/);
    assert.doesNotMatch(override, /Moment:|reverse cowgirl/i);

    const straponFacesit = buildStoryRapidDuoRecipe({
      model: 'qwen-rapid-aio-edit-nsfw',
      blurb: 'She lifts her hip, strapon hovering inches from the partner’s lips.',
      omitGarment: false,
      outfit: 'still in glossy black leather corset',
      hasGarmentImage: false,
      hasPoseGuide: true,
      guideLayout: 'facesit',
    })!;
    assert.doesNotMatch(straponFacesit, /Moment:|strapon/i);
    assert.match(straponFacesit, /She wears glossy black leather corset/);
    assert.doesNotMatch(straponFacesit, /She wears still in/i);
  });

  describe("the scene's own sentence beside a pose guide", () => {
    const LAYOUTS = [
      'missionary',
      'mating_press',
      'straddle',
      'reverse_straddle',
      'bent',
      'prone',
      'spoon',
      'scissors',
      'standing',
      'wall',
      'lift',
      'oral',
      'sixty_nine',
      'facesit',
      'kneeling',
      'lap',
    ] as const;
    /** Who the lead and the partner are. */
    const PAIRS = [
      ['woman', 'man'],
      ['man', 'woman'],
      ['woman', 'woman'],
      ['man', 'man'],
    ] as const;
    const recipe = async (
      beat: string,
      layout: string | null,
      [lead, noun]: (typeof PAIRS)[number] = PAIRS[0],
      more: { nude?: boolean; setting?: string; outfit?: string; keeps?: string[] } = {}
    ) => {
      const { buildRapidDuoRecipe } = await import('./rapid-duo-recipe');
      return buildRapidDuoRecipe({
        beat,
        layout: layout as never,
        poseGuide: Boolean(layout),
        lead,
        partner: { partner: { name: '', noun, descriptor: 'short dark hair' }, image: 'third' },
        ...more,
      })!;
    };

    for (const guide of ['generic', 'solo']) {
      it(`a ${guide} guide keeps it: the pose comes from the scene`, async () => {
        for (const pair of PAIRS) {
          const beat = 'cowgirl astride a partner on the couch, candles lit';
          assert.match(await recipe(beat, guide, pair), /Moment: [^.]*candles lit\./);
          assert.equal(
            await recipe(beat, guide, pair),
            (await recipe(beat, null, pair)).replace(
              /(?= Photorealistic photograph)/,
              ' Match the two bodies in the second image (pose map).'
            )
          );
        }
      });
    }

    it('two layouts drawn as the same pose do not conflict', async () => {
      for (const pair of PAIRS) {
        for (const [beat, guide] of [
          ['69 with a partner on the bed, candles lit', 'facesit'],
          ['face-sitting with a partner on the bed, candles lit', 'sixty_nine'],
        ]) {
          const text = await recipe(beat!, guide!, pair);
          assert.match(text, /Moment: oral sex[^.]*candles lit\./);
          assert.doesNotMatch(text, /\b69\b|face-sitting/);
        }
      }
      // Two women's scissors are drawn side by side, and the sentence says so.
      const women = await recipe('scissoring with a partner, candles lit', 'missionary', PAIRS[2]);
      assert.match(women, /Moment: making love[^.]*candles lit\./);
      assert.doesNotMatch(women, /scissor/);
    });

    it('a real conflict drops the position and keeps the rest of a clothed scene', async () => {
      const beat =
        'reverse cowgirl on a partner, her green tartan skirt pushed up, a pearl necklace and black leather boots still on';
      for (const pair of PAIRS) {
        const text = await recipe(beat, 'bent', pair, { nude: false });
        assert.doesNotMatch(text, /Moment:|cowgirl|facing away|riding/);
        const kept = /Also in the scene: ([^.]*)\./.exec(text)?.[1] ?? '';
        const twoMen = pair[0] === 'man' && pair[1] === 'man';
        assert.equal(
          kept,
          twoMen
            ? 'his green tartan shorts pushed up, a pearl necklace and black leather boots still on'
            : 'her green tartan skirt pushed up, a pearl necklace and black leather boots still on'
        );
        // Nothing is said twice where the scene's own sentence stays.
        assert.doesNotMatch(await recipe(beat, null, pair, { nude: false }), /Also in the scene/);
      }
      // A nude scene still says nothing is worn.
      assert.doesNotMatch(await recipe(beat, 'bent'), /Moment:|Also in the scene|necklace/);
    });

    for (const [worn, beat] of [
      ['a lampshade hat on', 'a lampshade hat on, reverse cowgirl on a partner'],
      [
        'grandmother\'s chatelaine at',
        "she rides a partner in reverse cowgirl, her grandmother's chatelaine at her waist",
      ],
      ['in a tabard', 'reverse cowgirl on a partner in a tabard'],
    ] as const) {
      it(`keeps what no list knows: ${worn}`, async () => {
        for (const pair of PAIRS) {
          const text = await recipe(beat, 'bent', pair, { nude: false });
          assert.equal(text.split(worn).length - 1, 1);
          assert.doesNotMatch(text, /Moment:|cowgirl|\brid(?:es|ing)\b|facing away/);
        }
      });
    }

    it("keeps the partner's clothes on the partner", async () => {
      for (const pair of PAIRS) {
        const partner =
          pair[0] !== pair[1] ? null : pair[0] === 'woman' ? 'her girlfriend' : 'his boyfriend';
        const her = pair[0] === 'man' && pair[1] === 'man' ? 'his' : 'her';
        for (const [beat, guide, want] of [
          [
            'Bent over the desk in her grey blazer, the partner behind her in a blue shirt',
            'straddle',
            `in ${her} grey blazer, ${partner ?? 'the partner'} in a blue shirt`,
          ],
          [
            'reverse cowgirl on a partner in a tabard',
            'bent',
            `${partner ?? 'a partner'} in a tabard`,
          ],
          [
            'pressed against the wall by a partner in a boiler suit',
            'straddle',
            `${partner ?? 'a partner'} in a boiler suit`,
          ],
        ] as const) {
          const text = await recipe(beat, guide, pair, { nude: false });
          assert.equal(/Also in the scene: ([^.]*)\./.exec(text)?.[1], want);
        }
      }
    });

    it('names an outfit once when the scene says it too', async () => {
      const beat = 'reverse cowgirl on a partner, her green tartan skirt pushed up, a tabard over it';
      const more = { nude: false, outfit: 'a green tartan skirt' };
      const text = await recipe(beat, 'bent', PAIRS[0], more);
      assert.equal(text.split('green tartan skirt').length - 1, 1);
      assert.match(text, /a tabard over it\..* Her clothes are pushed open or pulled aside/);
      // An outfit the scene doesn't name is still named.
      assert.match(
        await recipe(beat, 'bent', PAIRS[0], { nude: false, outfit: 'a red dress' }),
        /She wears a red dress, pushed open/
      );
    });

    it('a line added to the prompt comes after the whole pose, with and without the sentence', async () => {
      const { withAdultAgeLine } = await import('../adult/adult-age-safeguard');
      const AGE = 'Both are adults in their thirties, with mature adult faces and bodies.';
      const scenes = [
        'reverse cowgirl on a partner, her red dress pushed up',
        'reverse cowgirl on a partner',
        'bent over the desk, partner behind',
      ];
      const styles = [
        {},
        { keeps: ['heels'] },
        { nude: false },
        { nude: false, outfit: 'a red dress' },
        { nude: false, clothedHerOnly: true },
        { nude: false, outfitImage: 'second' as const },
      ];
      const places = [
        {},
        { setting: 'a small bedroom' },
        { timeOfDay: 'night' },
        { timeOfDay: 'morning' },
      ];
      let without = 0;
      for (const pair of PAIRS) {
        for (const layout of LAYOUTS) {
          for (const scene of scenes) {
            // The pose: what the prompt says before anything that differs by room or clothes.
            const pose = (await recipe(scene, layout, pair)).split(
              / (?:Moment:|Both (?:women |men )?are )/
            )[0]!;
            for (const style of styles) {
              for (const place of places) {
                const text = await recipe(scene, layout, pair, { ...style, ...place });
                without += text.includes('Moment:') ? 0 : 1;
                const aged = withAdultAgeLine(text, AGE);
                assert.equal(aged.slice(0, pose.length + AGE.length + 1), `${pose} ${AGE}`);
                assert.equal(aged.replace(` ${AGE}`, ''), text);
              }
            }
          }
        }
      }
      assert.ok(without > 0);
    });
  });
});

const SOLO_BEATS = [
  ...Object.values(DAY_SLOT_INTIMATE_BEAT_PRESETS).flat(),
  ...Object.values(DAY_LATE_SLOT_INTIMATE_BEAT_PRESETS).flat(),
].filter(isDayIntimateSoloBeat);
const RAUNCHY_SOLO_BEATS = [
  ...Object.values(DAY_SLOT_RAUNCHY_BEAT_PRESETS).flat(),
  ...Object.values(DAY_LATE_SLOT_RAUNCHY_BEAT_PRESETS).flat(),
].filter(isDayRaunchySoloBeat);

function soloPrompt(
  beat: string,
  model: string,
  dayMood: 'intimate' | 'raunchy' = 'intimate',
  location = 'bedroom'
): string {
  return buildDaySlotPrompt({
    slot: { ...(nightSlot as object), sceneHints: beat, location } as never,
    characterName: 'Lana',
    characterDescriptor: 'white woman in her 30s',
    hasPlate: true,
    plateSource: 'cast',
    poseGuide: true,
    model,
    dayMood,
    intimateMix: 'solo',
    omitGarment: true,
    faceOnlyIdentity: true,
  });
}

describe('Rapid solo recipe', () => {
  it('replaces the long solo brief on Rapid with a short, partner-free recipe', () => {
    for (const [beats, mood] of [
      [SOLO_BEATS, 'intimate'],
      [RAUNCHY_SOLO_BEATS, 'raunchy'],
    ] as const) {
      for (const beat of beats) {
        const prompt = soloPrompt(beat, 'qwen-rapid-aio-edit-nsfw', mood);
        assert.match(prompt, /^Explicit solo photo: One woman alone/, beat);
        assert.ok(prompt.length < 1400, `${prompt.length}: ${beat}`);
        assert.doesNotMatch(prompt, /partner|two adults|\bman\b|rear-entry|missionary/i, beat);
        assert.ok(isRapidDuoRecipePrompt(prompt));
        // Queue steering must not append its long packs to it either.
        assert.equal(reinforceIntimateStillPrompt(prompt), prompt);
      }
    }
  });

  it('never gives her a third hand: a pose that holds her up leaves one hand free', () => {
    // Live 2026-10-13: all fours / face-down on the laundry with "the other hand rests on her
    // breast" drew three hands (the guide draws the supporting arm).
    const beats = [
      ...SOLO_BEATS,
      ...RAUNCHY_SOLO_BEATS,
      'solo naked on all fours on the bed, looking back over a shoulder, one hand reaching between her thighs',
      'alone naked face-down on a pile of clean laundry grinding into the towels, one hand between her thighs',
      'solo fingering on the bathroom sink, both hands between her thighs',
      'on all fours on the bed with a purple dildo, both hands on it',
    ];
    let supported = 0;
    for (const beat of beats) {
      for (const toy of [false, true]) {
        const prompt = buildRapidSoloRecipe({ beat, poseGuide: true, toy }) ?? '';
        if (/on both hands/.test(prompt)) assert.fail(`both hands spent on support: ${beat}`);
        if (!/on all fours|bent forward over|on her stomach|leaning back on one hand/.test(prompt))
          continue;
        supported += 1;
        assert.doesNotMatch(
          prompt,
          /rests on her breast|cups her breast|both of her hands|both hands/,
          beat
        );
        assert.match(
          prompt,
          /braced on the (?:bed|armchair|chair|bench|sofa|couch|counter|table|desk|windowsill|bathtub|tub|rug|floor|daybed|mattress)|forearm is folded under her chest|holds herself up on that one hand/,
          beat
        );
      }
    }
    assert.ok(supported >= 6, `only ${supported} supporting poses covered`);
  });

  it("keeps the beat's own room and names the toy", async () => {
    const { buildRapidSoloRecipe } = await import('./rapid-duo-recipe');
    // "kitchen floor … toaster" under a rolled bathroom rendered a bathroom with a toaster.
    const kitchen = buildRapidSoloRecipe({
      beat: 'alone on the kitchen floor naked with knees pulled to her chest fingering herself when the toaster pops',
      setting: 'steamy bathroom with fogged glass and warm tile',
      timeOfDay: 'morning',
    })!;
    assert.match(kitchen, /sits on the kitchen floor/);
    assert.doesNotMatch(kitchen, /bathroom/);
    // A bed beat never lands in a bed-less room.
    assert.doesNotMatch(
      buildRapidSoloRecipe({
        beat: 'alone on her back in rumpled morning sheets, both hands between her thighs',
        setting: 'steamy bathroom with fogged glass and warm tile',
      })!,
      /Room:/
    );
    assert.match(
      buildRapidSoloRecipe({
        beat: 'alone on her back on the bed masturbating',
        setting: 'dim hotel suite with warm lamp light',
      })!,
      /Room: dim hotel suite/
    );
    const toy = buildRapidSoloRecipe({
      beat: 'solo kneeling upright naked after dark — both hands on the base of a dildo, never invent a man',
      toy: true,
    })!;
    assert.match(toy, /bright purple silicone dildo, holding it steady as it pushes halfway inside her vagina/);
    // "penis-shaped … tip of the penis" drew a penis growing from her; the toy stays a toy.
    const penisWords = buildRapidSoloRecipe({
      beat: 'alone on her back with a realistic penis-shaped silicone dildo — the tip of the penis pushed into her vaginal opening, shaft entering her vagina',
      toy: true,
    })!;
    assert.doesNotMatch(penisWords, /penis/);
    assert.match(penisWords, /tip of the dildo/);
    // A kitchen sink is a counter, not a bathroom vanity.
    assert.match(
      buildRapidSoloRecipe({ beat: 'solo fingering naked against the kitchen sink, one knee on the counter' })!,
      /kitchen counter beside the sink/
    );
    assert.match(
      buildRapidSoloRecipe({
        beat: 'solo masturbation reclining on the couch, clothes half off',
        clothedOutfit: 'low-rise powder blue slip dress',
      })!,
      /She wears a low-rise powder blue slip dress, pulled down off her breasts/
    );
    assert.doesNotMatch(toy, /never|invent a man/);
    assert.match(
      buildRapidSoloRecipe({ beat: 'alone face-down on the bed masturbating, hips grinding' })!,
      /flat on her stomach .* bare back and buttocks up/
    );
  });

  it('anchors side-lying arms to her own body and keeps one light', async () => {
    const { buildRapidSoloRecipe, buildRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const side = buildRapidSoloRecipe({
      beat: 'solo masturbation on her side on the couch, top knee raised, hand between her thighs',
    })!;
    assert.match(side, /top arm reaches down across her own belly .* bottom arm is folded under her head/);
    // The beat's own light wins over the slot's time of day.
    const duo = buildRapidDuoRecipe({
      beat: 'spooning sex on the couch, afternoon light',
      timeOfDay: 'morning',
    })!;
    assert.doesNotMatch(duo, /Morning light/);
    assert.match(
      buildRapidDuoRecipe({ beat: 'missionary on the rumpled bed', timeOfDay: 'morning' })!,
      /Morning light/
    );
  });

  it('never stages a partner on a solo beat for other models either', () => {
    for (const beat of [...SOLO_BEATS, ...RAUNCHY_SOLO_BEATS]) {
      const out = reinforceIntimateStillPrompt(beat);
      assert.doesNotMatch(
        out,
        /Two adults|rear-entry|Partner's|both adults|missionary position|STANDING upright sex/i,
        beat
      );
    }
    // "riding her own hand" is not straddling a partner.
    assert.match(
      reinforceIntimateStillPrompt('solo kneeling on the sheets masturbating, riding her own hand'),
      /riding her own hand/
    );
  });
});

describe('Rapid suggestive recipe', () => {
  const beats = [
    ...Object.values(DAY_SLOT_SUGGESTIVE_BEAT_PRESETS).flat(),
    ...Object.values(DAY_LATE_SLOT_SUGGESTIVE_BEAT_PRESETS).flat(),
  ];
  const suggestivePrompt = (beat: string, model: string, extra: object = {}) =>
    buildDaySlotPrompt({
      slot: { ...(nightSlot as object), sceneHints: beat } as never,
      characterName: 'Lana',
      characterDescriptor: 'white woman in her 30s',
      hasPlate: true,
      plateSource: 'cast',
      poseGuide: true,
      model,
      dayMood: 'suggestive',
      faceOnlyIdentity: true,
      ...extra,
    });

  it('names clothes for every preset beat and stays short', () => {
    for (const beat of beats) {
      const recipe = buildRapidSuggestiveRecipe({ beat, timeOfDay: 'night', poseGuide: true });
      assert.ok(recipe && recipe.length < 900, beat);
      // Implied nudity names its cover instead (a sheet, a towel).
      assert.match(recipe, /She wears |She is wrapped in /, beat);
      assert.doesNotMatch(recipe, /\bnever\b|Cast alone|Image 2/i, beat);
    }
  });

  it('takes the clothes, not the place, from the beat', () => {
    assert.equal(suggestiveBeatClothes('leaning in a doorway in lingerie and an open robe'), 'lingerie and an open robe');
    assert.equal(suggestiveBeatClothes('lounging late in bed in an oversized shirt and panties'), 'an oversized shirt and panties');
    assert.equal(suggestiveBeatClothes('sitting on the hotel bed edge unzipping a dress halfway — lingerie visible'), 'a dress over lingerie');
  });

  it('keeps window beats at the window instead of the bed', () => {
    const recipe = buildRapidSuggestiveRecipe({
      beat: 'leaning on the sill in lingerie under an open shirt, looking back over a shoulder',
      poseGuide: true,
    })!;
    assert.match(recipe, /leaning on the windowsill, weight on one hip, looking back over her shoulder/);
    assert.match(recipe, /She wears lingerie under an open shirt\./);
  });

  it('replaces the brief on Rapid and Edit 2511, and names an attached garment or Keep outfit', () => {
    const beat = 'pouring coffee barefoot in a silk robe loosely tied — leaning on the counter';
    const rapid = suggestivePrompt(beat, 'qwen-rapid-aio-edit-nsfw');
    assert.ok(isRapidDuoRecipePrompt(rapid));
    assert.doesNotMatch(rapid, /CLOTHING LOCK|catalog wardrobe kit/);
    // Suggestive stays clothed: the coverage line sits between the clothes and the Moment.
    assert.match(rapid, /She wears [^.]+\. Her clothes stay on, covering her chest and hips\. Moment:/);
    assert.match(rapid, /second image \(pose map\)/);
    // Edit 2511 shares the recipe (pose-model-profile: compactClothedRecipes); others keep the brief.
    assert.match(suggestivePrompt(beat, 'qwen-image-edit-2511'), /Suggestive photo: One woman alone, clothed\./);
    assert.ok(!isRapidDuoRecipePrompt(suggestivePrompt(beat, 'qwen-image-edit-2509')));
    const packshot = suggestivePrompt(beat, 'qwen-rapid-aio-edit-nsfw', { garmentReinforce: true });
    assert.match(packshot, /outfit from the second image.*third image \(pose map\)/);
    const keep = suggestivePrompt(beat, 'qwen-rapid-aio-edit-nsfw', { faceOnlyIdentity: false, plateSource: 'keeper' });
    assert.match(keep, /outfit from the first image/);
    // Companions on: a solo beat keeps the solo recipe; a couple beat gets the couple one.
    assert.match(
      suggestivePrompt(beat, 'qwen-rapid-aio-edit-nsfw', { allowCompanions: true }),
      /One woman alone, clothed\./
    );
    const couple = 'kissing her partner in a doorway, up on her toes in a short dress — his hands on her waist';
    const duo = suggestivePrompt(couple, 'qwen-rapid-aio-edit-nsfw', { allowCompanions: true });
    assert.match(duo, /A woman and a man together, both fully clothed.*She wears a short dress; he wears a casual shirt and jeans\..*the man has his own face/);
    assert.match(duo, /Match their two bodies/);
    // Companions off: the same beat stays one woman.
    assert.match(suggestivePrompt(couple, 'qwen-rapid-aio-edit-nsfw'), /One woman alone, clothed\./);
  });
});

describe('Rapid vacation recipe', () => {
  it('a passing "sundress" does not overrule the outfit the Day picked', () => {
    const beat = 'WAVING from the hotel balcony rail in a sundress — one arm raised high overhead';
    // A clothing photo (Image 2) or a kit is what she wears; the moment no longer names another.
    const photo = buildRapidVacationRecipe({ beat, outfitImage: 'second' })!;
    assert.match(photo, /She wears the outfit from the second image\./);
    assert.match(photo, /Moment: waving from the hotel balcony rail in her outfit —/);
    assert.doesNotMatch(photo, /sundress/);
    const kit = buildRapidVacationRecipe({ beat, outfit: 'black lace mini dress' })!;
    assert.match(kit, /She wears a black lace mini dress\./);
    assert.doesNotMatch(kit, /sundress/);
    // No outfit picked: the scene's own words dress her, as before.
    assert.match(buildRapidVacationRecipe({ beat })!, /She wears a sundress\./);
    // Clothes the scene needs still win over the Day's outfit.
    for (const [scene, worn] of [
      ['FLOATING on her back in the hotel pool in a swimsuit', 'a swimsuit'],
      ['STRETCHING by the window in a hotel robe', 'a robe'],
    ] as const) {
      assert.match(
        buildRapidVacationRecipe({ beat: scene, outfitImage: 'second' })!,
        new RegExp(`She wears ${worn}\\.`)
      );
    }
  });

  it('says the class body plainly and dresses from the beat first', () => {
    const swim = buildRapidVacationRecipe({
      beat: 'SWIMMING freestyle mid-stroke in the resort pool — swimsuit, head turned for a breath',
      outfit: 'outfit-relaxed-fit-fuchsia-wrap-dress',
      poseGuide: true,
    })!;
    assert.match(swim, /^Vacation photo:.*swims face-down.*She wears a swimsuit\..*Moment: swimming freestyle/);
    const cafe = buildRapidVacationRecipe({
      beat: 'SEATED at a café terrace sipping morning coffee — hips on the chair, one elbow on the table',
      outfit: 'outfit-relaxed-fit-fuchsia-wrap-dress',
    })!;
    // A kit id reads as words; a table seat is a chair at the table.
    assert.match(cafe, /She sits on the chair, knees bent\. She wears a relaxed fit fuchsia wrap dress\./);
    assert.match(
      buildRapidVacationRecipe({ beat: 'SEATED at a sidewalk café table after dinner — elbows on the table' })!,
      /on a chair at the (?:sidewalk café )?table/
    );
    assert.match(
      buildRapidVacationRecipe({ beat: 'RELAXING in a lit pool at night — floating on her back', outfit: 'wrap dress' })!,
      /floats on her back.*She wears a swimsuit\./
    );
    assert.match(
      buildRapidVacationRecipe({ beat: 'KICKING through the morning surf — sundress hem wet' })!,
      /walks through ankle-deep surf.*She wears a sundress\./
    );
  });

  it('uses the right article and a lounge surface, not a side table', () => {
    const recipe = buildRapidVacationRecipe({
      beat: 'RELAXING on a pool lounge with an iced drink on the side table — one knee raised, one-piece swimsuit',
    })!;
    assert.match(recipe, /lies back on the pool lounge.*She wears a one-piece swimsuit\./);
    assert.match(buildRapidVacationRecipe({ beat: 'DANCING on a terrace — evening wear' })!, /She wears evening wear\./);
  });

  it('replaces the Vacation brief on Rapid solo and on Edit 2511', () => {
    const slot = { ...(nightSlot as object), sceneHints: 'PEDALING a rental bike along the promenade — sundress' } as never;
    const build = (model: string, extra: object = {}) =>
      buildDaySlotPrompt({ slot, hasPlate: true, plateSource: 'cast', poseGuide: true, model, dayMood: 'vacation', ...extra });
    assert.match(build('qwen-rapid-aio-edit-nsfw'), /^Vacation photo:.*rides a bicycle/);
    // Edit 2511 held poses 7/7 with the recipe vs about 2/8 with the brief (live 2026-10-01).
    assert.match(build('qwen-image-edit-2511'), /Vacation photo:.*rides a bicycle/);
    const noMap = build('qwen-image-edit-2511', { poseGuide: false });
    assert.match(noMap, /Vacation photo:.*rides a bicycle/);
    assert.doesNotMatch(noMap, /pose map/);
    assert.ok(!isRapidDuoRecipePrompt(build('qwen-image-edit')));
  });
});

describe('Suggestive couple beats', () => {
  const beats = Object.values(DAY_SLOT_SUGGESTIVE_DUO_BEAT_PRESETS).flat();

  it('name two clothed people and never read as a leftover sex beat', () => {
    for (const beat of beats) {
      assert.match(beat, /\bher partner\b/, beat);
      assert.doesNotMatch(beat, DAY_CLOTHED_MOOD_SEX_LEAK_RE, beat);
    }
  });

  it('lift the solo-only locks from the long brief on other models', () => {
    const slot = { id: 'evening', label: 'Evening', sceneHints: beats[10], location: 'rooftop bar' } as never;
    const prompt = buildDaySlotPrompt({
      slot,
      hasPlate: true,
      plateSource: 'cast',
      poseGuide: true,
      model: 'qwen-image-edit-2509',
      dayMood: 'suggestive',
      allowCompanions: true,
    });
    assert.doesNotMatch(prompt, /never invent a man|second adult or muscular man|one woman alone/i);
    assert.match(prompt, /her partner stays fully clothed/);
  });

  it('only fit a Suggestive slot while companions are on', () => {
    const slot = { id: 'evening', label: 'Evening', sceneHints: beats[10], location: 'rooftop bar' } as never;
    assert.equal(daySlotMatchesAdultMix({ slot, dayMood: 'suggestive', allowCompanions: true }), true);
    assert.equal(daySlotMatchesAdultMix({ slot, dayMood: 'suggestive' }), false);
    const moved = { id: 'morning', label: 'Morning', sceneHints: beats[10], location: 'bedroom' } as never;
    assert.equal(daySlotMatchesAdultMix({ slot: moved, dayMood: 'suggestive', allowCompanions: true }), true);
  });

  it('roll into about half the slots with companions on, none without', () => {
    const slots = ['morning', 'afternoon', 'evening', 'night'].map(id => ({ id, label: id })) as never[];
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const rolled = (allowCompanions: boolean) =>
      Array.from({ length: 10 }, () =>
        diversifyDaySlotScenes(slots, { dayMood: 'suggestive', allowCompanions, forceBeats: true, random } as never)
          .slots.map(slot => slot.sceneHints ?? '')
      ).flat();
    const duoCount = (list: string[]) => list.filter(beat => beats.includes(beat)).length;
    const on = duoCount(rolled(true));
    assert.ok(on >= 8 && on <= 32, `${on}/40`);
    assert.equal(duoCount(rolled(false)), 0);
  });
});

describe('Rapid clothed recipes and kit labels', () => {
  it('drop trouser rise words from dress kits and keep picnics out of sleep pants', () => {
    const recipe = buildRapidSuggestiveRecipe({ beat: 'leaning in a doorway', outfit: 'low-rise powder blue slip dress' })!;
    assert.match(recipe, /She wears a powder blue slip dress\./);
    assert.match(
      buildRapidVacationRecipe({ beat: 'SEATED at a café', outfit: 'outfit-low-rise-denim-shorts' })!,
      /low rise denim shorts/
    );
    const picnic = buildDaySlotPrompt({
      slot: { ...(nightSlot as object), sceneHints: DAY_SLOT_SUGGESTIVE_DUO_BEAT_PRESETS.afternoon[3] } as never,
      hasPlate: true,
      plateSource: 'cast',
      poseGuide: true,
      model: 'qwen-rapid-aio-edit-nsfw',
      dayMood: 'suggestive',
      allowCompanions: true,
    });
    assert.match(picnic, /he wears a casual shirt and jeans/);
  });
});

describe('Cast descriptors in recipes', () => {
  const pemble =
    'A half-mushroom humanoid draped in a mossy hoodie, glowing cap-drones humming where sleeves end, bikini straps woven from bioluminescent mycelium that pulse with each beat.';

  it('keep the body, drop clothing and props', async () => {
    const { recipeBodyDescriptor } = await import('./rapid-duo-recipe');
    assert.equal(recipeBodyDescriptor(pemble), 'A half-mushroom humanoid');
    assert.equal(
      recipeBodyDescriptor('white woman in her 30s, freckles, athletic build, wearing a red leather jacket'),
      'white woman in her 30s, freckles, athletic build'
    );
    assert.equal(
      recipeBodyDescriptor('woman with a sleeve tattoo on her left arm, short platinum hair'),
      'woman with a sleeve tattoo on her left arm, short platinum hair'
    );
    assert.equal(recipeBodyDescriptor('young woman with long dark-blonde hair'), 'young woman with long dark-blonde hair');
  });

  it('never put a costume on a nude still', () => {
    const recipe = buildRapidDuoRecipe({
      beat: 'missionary on the rumpled bed with morning light through blinds',
      descriptor: pemble,
      poseGuide: true,
    })!;
    assert.match(recipe, /The woman: A half-mushroom humanoid\./);
    assert.doesNotMatch(recipe, /hoodie|drones|straps|mycelium/);
  });
});

describe('calmSexLaughter', () => {
  it('turns Raunchy laughing into closed-lip amusement', () => {
    assert.equal(
      calmSexLaughter('mating press on the couch when the doorbell rings — both adults fully visible, laughing'),
      'mating press on the couch when the doorbell rings — both adults fully visible, amused, lips closed'
    );
    assert.match(
      calmSexLaughter('bent over a desk when the chair rolls away — both scramble laughing'),
      /both scramble, glancing at the interruption, lips closed, amused/
    );
    assert.match(calmSexLaughter('a partner slips and face-plants laughing'), /face-plants, both glancing at each other/);
    assert.match(calmSexLaughter('fingering herself — laughing mid-act'), /lips closed, amused mid-act/);
    assert.doesNotMatch(calmSexLaughter('laughing mid-thrust, then laughs again'), /laugh/i);
  });

  it('reaches the duo recipe Moment line', () => {
    const recipe = buildRapidDuoRecipe({
      beat: 'mating press on the couch with a partner when the doorbell rings — both adults fully visible, laughing',
    });
    assert.ok(recipe);
    assert.doesNotMatch(recipe!, /laugh/i);
  });
});

describe('wall layout on glass', () => {
  it('a window wall turns to face the glass from behind; a plain wall stays face to face', () => {
    const glass = String(buildRapidDuoRecipe({ beat: 'pressed against a hotel window wall mid-sex at dusk', poseGuide: true }));
    assert.match(glass, /stands facing the hotel window, her palms flat on it/);
    assert.doesNotMatch(glass, /leans her back against/);
    const wall = String(buildRapidDuoRecipe({ beat: 'pressed against the hallway wall mid-sex', poseGuide: true }));
    assert.match(wall, /leans her back against the hallway wall/);
  });
});

describe('vacationBeatDressesItself', () => {
  it('water, robe and beach-lounging scenes dress her themselves; named street clothes do not', async () => {
    const { vacationBeatDressesItself } = await import('./rapid-duo-recipe');
    for (const beat of [
      'SWIMMING freestyle mid-stroke in the resort pool — swimsuit, head turned for a breath',
      'FLOATING on her back in a lit pool at night',
      'stretching on the bed in a hotel robe',
      'lounging on a beach towel under an umbrella',
    ]) {
      assert.equal(vacationBeatDressesItself(beat), true, beat);
    }
    for (const beat of [
      'KICKING through the morning surf — sundress hem wet',
      'SEATED at a café terrace sipping morning coffee',
      'WAVING from the hotel balcony rail in a sundress',
      '',
    ]) {
      assert.equal(vacationBeatDressesItself(beat), false, beat);
    }
  });
});

describe('Story clothed two-person stills on Rapid', () => {
  it('use the compact couple recipe with the right image numbers', async () => {
    const { buildStoryClothedDuoRecipe } = await import('./rapid-duo-recipe');
    const blurb = 'She pours a second cup for the man beside her at the kitchen window.';
    const dressed = buildStoryClothedDuoRecipe({
      model: 'qwen-rapid-aio-edit',
      blurb,
      fromDressedPlate: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
    });
    assert.match(dressed ?? '', /A woman and a man together, both fully clothed, both fully in frame/);
    assert.match(dressed ?? '', /outfit from the first image/);
    assert.match(dressed ?? '', /second image \(pose map\)/);
    const withClothing = buildStoryClothedDuoRecipe({
      model: 'qwen-rapid-aio-edit',
      blurb,
      fromDressedPlate: false,
      hasGarmentImage: true,
      hasPoseGuide: true,
    });
    assert.match(withClothing ?? '', /outfit from the second image/);
    assert.match(withClothing ?? '', /third image \(pose map\)/);
    const man = buildStoryClothedDuoRecipe({
      model: 'qwen-rapid-aio-edit',
      blurb: 'He pours a second cup for the woman beside him.',
      fromDressedPlate: true,
      hasGarmentImage: false,
      hasPoseGuide: true,
      lead: 'man',
    });
    assert.match(man ?? '', /Keep his face from the first image/);
    assert.equal(
      buildStoryClothedDuoRecipe({
        model: 'qwen-image-edit-2511-lightning-8',
        blurb,
        fromDressedPlate: true,
        hasGarmentImage: false,
        hasPoseGuide: true,
      }),
      null
    );
  });
});

describe('Day couple recipe for friends', () => {
  it('keeps a friends beat as friends for a same-sex pair', async () => {
    const { buildCompactDayDuoRecipe } = await import('./rapid-duo-recipe');
    const recipe = buildCompactDayDuoRecipe({
      beat: 'walking side by side through the park with her friend, takeaway coffees in hand',
      poseGuide: 'third',
      partner: { partner: { name: 'Sam', noun: 'man', descriptor: 'a man with curly hair' }, image: 'second' },
      lead: 'man',
    } as never);
    assert.doesNotMatch(recipe ?? '', /boyfriend/);
    assert.match(recipe ?? '', /his friend/);
  });

  it('is a Day photo, never the Suggestive couple: a friend is not a date', async () => {
    const { buildCompactDayDuoRecipe } = await import('./rapid-duo-recipe');
    // The user's Edit 2511 still: "clinking glasses with a friend at the wine bar" went out as
    // "Suggestive photo: A woman and a man together, both fully clothed, affectionate."
    for (const partner of [
      undefined,
      { partner: { name: 'Theo', noun: 'man' as const, descriptor: 'a bald man' }, image: 'second' as const },
    ]) {
      const recipe = buildCompactDayDuoRecipe({
        beat: 'clinking glasses with a friend at the wine bar',
        setting: 'wine bar with candlelit tables',
        poseGuide: 'third',
        lead: 'woman',
        ...(partner ? { partner } : {}),
      } as never);
      assert.match(recipe ?? '', /^Day photo: /);
      assert.doesNotMatch(recipe ?? '', /Suggestive photo|affectionate/);
      assert.match(recipe ?? '', /both fully clothed, both fully in frame\./);
      assert.match(recipe ?? '', /Moment: clinking glasses with a friend at the wine bar/);
    }
  });
});

describe('Day recipe: lying beats', () => {
  const placement = (beat: string) =>
    /One woman alone\. (.*?) She wears/.exec(
      buildCompactDayRecipe({ beat, setting: 'park', outfitImage: 'second', faceOnly: true }) ?? ''
    )?.[1] ?? null;

  it('says the whole body, horizontal on the surface, not sitting', () => {
    // Live 2026-10-03, Qwen-Image 2.1: "She lies on her back." alone came out sitting up.
    assert.equal(
      placement('lying on her back on a picnic blanket'),
      'She lies flat on her back on the picnic blanket, whole body horizontal, head resting on it, legs stretched out — not sitting.'
    );
    assert.equal(
      placement('lying on her side on the sofa, head propped on one hand, reading'),
      'She lies on her side on the sofa, whole body horizontal along it, head propped on one hand — not sitting.'
    );
    assert.equal(
      placement('lying on her stomach on the bed, feet kicked up behind, scrolling the news'),
      'She lies on her stomach on the bed, whole body horizontal along it, propped on her forearms — not sitting.'
    );
    assert.equal(
      placement('propped back on her elbows on the grass watching the sunset'),
      'She lies back on the grass, propped up on both elbows, whole body horizontal along it, legs stretched out — not sitting.'
    );
    // The beat's own legs are left to it.
    assert.equal(
      placement('lying on the park lawn with sunglasses on, one knee up'),
      'She lies flat on her back on the park lawn, whole body horizontal, head resting on it — not sitting.'
    );
  });

  it('knows a lie from a chair sprawl or a negated one', () => {
    assert.equal(beatLiesDown('lying on the rug mid-stretch'), true);
    assert.equal(beatLiesDown('reclining on the couch with feet up'), true);
    assert.equal(beatLiesDown('sprawled sideways in an armchair still in the coat'), false);
    assert.equal(beatLiesDown('sitting on the bed, never lying down'), false);
    assert.equal(beatLiesDown('leaning on the rail, propped on her elbows'), false);
    assert.equal(placement('sprawled sideways in an armchair still in the coat'), null);
  });
});

describe('Rapid duo recipe: surface wording', () => {
  const recipe = (beat: string, partner?: 'woman' | 'man', lead?: 'man') =>
    buildRapidDuoRecipe({
      beat,
      ...(partner ? { partner: { partner: { noun: partner } as never, image: 'third' as const } } : {}),
      ...(lead ? { lead } : {}),
    }) ?? '';
  const body = (beat: string, partner?: 'woman' | 'man', lead?: 'man') =>
    recipe(beat, partner, lead).split('Moment:')[0]!;

  it('names the edge once, whatever the beat calls it', () => {
    for (const beat of [
      'he kneels and goes down on her on the bed edge — both adults fully visible',
      'he kneels and goes down on her at the edge of the bed — both adults fully visible',
    ]) {
      assert.match(body(beat), /sits on the edge of the bed,/, beat);
    }
    for (const beat of [
      'her partner goes down on her at the edge of the bed — both adults fully visible',
      'she goes down on her partner on the bed edge — both adults fully visible',
    ]) {
      const text = body(beat, 'woman');
      assert.match(text, /sits on the edge of the bed,/, beat);
      assert.doesNotMatch(text, /edge of the (?:edge|bed edge)/, beat);
    }
    assert.match(
      body('she goes down on him at the edge of the bed — both adults fully visible', undefined, 'man'),
      /sits on the edge of the bed\b/
    );
    for (const beat of DUO_BEATS) {
      for (const partner of [undefined, 'woman'] as const) {
        assert.doesNotMatch(recipe(beat, partner), /edge of the (?:edge\b|[\w-]+ edge\b)/, beat);
      }
    }
  });

  it('reads sheets and a mattress as the bed', () => {
    assert.equal(rapidDuoSurface('going down on her in the late-morning sheets'), 'bed');
    assert.equal(rapidDuoSurface('tangled up on the rumpled sheets'), 'rumpled bed');
    assert.equal(rapidDuoSurface('on the bare mattress'), 'bed');
    assert.match(
      body('going down on her in the late-morning sheets, partner between her thighs — both adults fully visible'),
      /sits on the edge of the bed,/
    );
  });

  it('puts rear entry on a rug or floor on all fours, not bent over the rug', () => {
    const beat = 'on all fours on the rug, partner behind her — both adults fully visible';
    for (const text of [body(beat), body(beat, 'woman'), body(beat, 'man', 'man')]) {
      assert.match(text, /on all fours on the rug/);
      assert.match(text, /kneels/);
      assert.doesNotMatch(text, /bent forward over the rug/);
    }
    assert.match(body('bent over the desk from behind with a partner'), /stands bent forward over the desk/);
  });

  it('does not read light on her face as face-sitting', () => {
    assert.equal(
      parseIntimateLayout(
        'lying on her stomach across the bed in a silk camisole and shorts, ankles crossed in the air, chin on her hands, phone glow on her face, clothes stay on'
      ),
      null
    );
    assert.equal(parseIntimateLayout('sun on her face as she rides him'), 'straddle');
    assert.equal(parseIntimateLayout('sitting on his face on the bed'), 'facesit');
  });
});

describe('Vacation recipe: reclining on her side', () => {
  it('says the side, not "lies back", when the beat has her on her side', () => {
    const side = buildRapidVacationRecipe({
      beat: 'RECLINING on the hotel bed on her side, head propped on one hand — room-service tray',
      outfitImage: 'second',
    })!;
    assert.match(side, /She lies on her side on the bed, head propped on one hand, legs along it\./);
    assert.doesNotMatch(side, /lies back/);
    const back = buildRapidVacationRecipe({
      beat: 'RECLINING on a pool lounger with sunglasses on — afternoon sun',
      outfitImage: 'second',
    })!;
    assert.match(back, /She lies back on the (?:pool lounge|lounger), hips and back on it/);
  });
});

describe('scissors fallback', () => {
  it('a couple scissors leg by leg with no map; two women keep side by side; two men kneel', () => {
    const beat = 'scissoring on the bed, legs interlocked — both adults fully visible';
    const couple = buildRapidDuoRecipe({ beat }) ?? '';
    assert.match(couple, /Side view, exactly two people\. The woman and the man sit facing each other/);
    assert.match(couple, /Both of her legs rest over his thighs/);
    assert.equal(
      rapidAdultSkipsPoseGuide({ model: 'qwen-rapid-aio-edit', adultMood: true, beat }),
      true
    );
    assert.equal(
      rapidAdultSkipsPoseGuide({ model: 'qwen-rapid-aio-edit', adultMood: true, beat, pairing: 'two-women' }),
      false
    );
    const women =
      buildRapidDuoRecipe({ beat, partner: { partner: { noun: 'woman' } as never, image: 'third' } }) ?? '';
    assert.match(women, /side by side/);
    assert.doesNotMatch(women, /scissor/i);
    const men =
      buildRapidDuoRecipe({
        beat,
        lead: 'man',
        partner: { partner: { noun: 'man' } as never, image: 'third' },
      }) ?? '';
    assert.match(men, /kneel/);
  });
});


describe('limb-safe wording (extra hands / melded limbs, 2026-10-16)', () => {
  it('on her back, the free hand holds the raised knee — no breast hand to double', () => {
    const prompt =
      buildRapidSoloRecipe({
        beat: 'solo masturbation lying across the bed, one hand between her thighs — alone',
        poseGuide: true,
      }) ?? '';
    assert.match(prompt, /Her left hand holds her raised knee; her right hand is between her thighs/);
    assert.doesNotMatch(prompt, /rests on her breast/);
  });

  it('sitting with her knees up, her free arm holds a knee — no third hand at the vulva', () => {
    const prompt =
      buildRapidSoloRecipe({
        beat: 'alone on the kitchen floor naked with knees pulled to her chest, both hands between her thighs',
        poseGuide: true,
      }) ?? '';
    assert.match(prompt, /She sits on the kitchen floor/);
    assert.match(prompt, /Her left arm hooks under her left knee, holding that leg up and open; her right hand is between her thighs, two fingers pushed inside her vagina/);
    assert.doesNotMatch(prompt, /breast\./);
  });

  it('a lift says the hold Rapid draws: his arms under her knees, two hands each', () => {
    const prompt =
      buildRapidDuoRecipe({ beat: 'he lifts her against him, legs wrapped around his waist' }) ?? '';
    assert.match(prompt, /his two arms hook under her knees and his hands grip her buttocks/);
    assert.doesNotMatch(prompt, /legs are wrapped around his waist/);
  });

  it('riding him on a couch: her near leg goes down to the floor, his hands on her waist', () => {
    const couch =
      buildRapidDuoRecipe({ beat: 'riding him on the couch, straddling his hips' }) ?? '';
    assert.match(couch, /her near leg hanging down off the front of the couch/);
    assert.match(couch, /his hands holding her waist/);
    const bed = buildRapidDuoRecipe({ beat: 'riding him on the bed, straddling his hips' }) ?? '';
    assert.match(bed, /her near knee on the bed beside his hip/);
  });
});

describe('spooning keeps four legs apart', () => {
  it('a low camera at the foot of the bed, her legs in front and his behind', () => {
    const prompt = buildRapidDuoRecipe({ beat: 'spoon position in bed' }) ?? '';
    assert.match(prompt, /Spooning, seen from the front/);
    assert.match(prompt, /seen from the foot of the bed at mattress height: her legs in front, together and bent, his legs behind hers/);
  });
});

describe('one job per leg on seated stances', () => {
  it('the bath keeps its knee over the rim; the free hand takes the rim, not the knee', () => {
    const prompt =
      buildRapidSoloRecipe({ beat: 'alone in the bath masturbating by candlelight, one knee out of the water', poseGuide: true }) ?? '';
    assert.match(prompt, /one knee hooked over the rim/);
    assert.match(prompt, /Her left hand rests on the rim of the tub/);
    assert.doesNotMatch(prompt, /hooks under her left knee/);
  });
});

describe('vanity stance', () => {
  it('"sitting at the vanity" sits her on its stool facing the mirror, not on the counter (2026-10-18)', async () => {
    const { buildCompactDayRecipe } = await import('./rapid-duo-recipe');
    const recipe = buildCompactDayRecipe({
      beat: 'sitting at the vanity doing her makeup, leaning toward the mirror',
      setting: 'her bedroom',
      faceBreak: false,
    } as Parameters<typeof buildCompactDayRecipe>[0]);
    assert.match(recipe ?? '', /She sits on a stool at the vanity table, facing its large lit mirror/);
    assert.doesNotMatch(recipe ?? '', /She sits on the vanity/);
  });
});

describe('Intimate duos say the act, keep what the beat keeps on, and sweat (2026-11-04)', () => {
  it('names penetration in the position, in the user\'s words', () => {
    const missionary = buildRapidDuoRecipe({ beat: 'missionary on the rumpled bed' })!;
    assert.match(missionary, /his penis penetrating her vaginal opening/);
    const lap = buildRapidDuoRecipe({ beat: 'sitting on his lap facing him on a kitchen chair mid-sex' })!;
    assert.match(lap, /riding him, his penis penetrating her vaginal opening/);
    assert.match(missionary, /flushed and glistening with sweat/);
  });

  it('keeps clothes the beat keeps on: pushed open, or her heels on a nude body', () => {
    assert.deepEqual(duoBeatClothing('bent over the hotel desk mid-sex with a partner behind, cocktail dress around her waist'), {
      kind: 'pushed',
    });
    assert.deepEqual(duoBeatClothing('straddling a partner on the couch after dinner, dress pushed up'), { kind: 'pushed' });
    assert.deepEqual(duoBeatClothing('missionary on the hotel bed after a night out, heels still on'), {
      kind: 'keeps',
      items: ['heels'],
    });
    assert.equal(duoBeatClothing('missionary on the rumpled bed with morning light'), null);
    const heels = buildRapidDuoRecipe({ beat: 'missionary on the hotel bed, heels still on', keeps: ['heels'] })!;
    assert.match(heels, /Both are nude except her heels/);
    assert.doesNotMatch(heels, /zero fabric/);
    const pushed = buildRapidDuoRecipe({
      beat: 'bent over the hotel desk mid-sex with a partner behind, cocktail dress around her waist',
      nude: false,
      clothedHerOnly: true,
    })!;
    assert.match(pushed, /cocktail dress around her waist/);
    assert.match(pushed, /Her clothes stay on, pushed open as the beat says/);
    assert.match(pushed, /he is completely nude/);
    assert.doesNotMatch(pushed, /trousers/);
    assert.doesNotMatch(pushed, /Both are completely nude/);
  });
});

describe('a solo moment away from the bed that names no furniture', () => {
  it('sits or lies on what the room has, and keeps the bed in a bedroom', async () => {
    const { buildRapidSoloRecipe } = await import('./rapid-duo-recipe');
    const pose = (beat: string, setting: string) =>
      (buildRapidSoloRecipe({ beat, setting, poseGuide: true }) ?? '').match(
        /She (?:sits|lies|kneels|stands|is|leans)[^.]*\./
      )?.[0] ?? '';
    // Live 2026-11-20 (Castcut_13251): a shower room, "hand on tile" — sat on a bed edge.
    const shower = pose('solo with hand on tile, body arched, warm glow from vanity light — alone', 'shower room dimmed, soft gold lamp');
    assert.match(shower, /tiled shower bench/);
    assert.doesNotMatch(shower, /\bbed\b/);
    const fireside = pose('alone on her back, eyes closed, one hand between her thighs — Cast alone', 'cabin living room with a crackling fireplace');
    assert.match(fireside, /on the couch/);
    assert.doesNotMatch(fireside, /pillow|\bbed\b/);
    assert.match(pose('alone on her back, eyes closed, one hand between her thighs — Cast alone', 'hotel bedroom with white sheets'), /on the bed, head on the pillow/);
    assert.match(pose('solo masturbation lying in late-morning sheets — Cast alone', 'sunlit kitchen'), /on the bed/);
  });
});

describe('a two-person moment away from the bed that names no furniture', () => {
  it('sits her on what the room has, and keeps the bed in a bedroom', async () => {
    const { buildRapidDuoRecipe } = await import('./rapid-duo-recipe');
    const recipe = (beat: string, setting: string) =>
      buildRapidDuoRecipe({ beat, setting, timeOfDay: 'morning', poseGuide: true }) ?? '';
    // Live 2026-11-20 (Castcut_13257): a tiled bathroom, "oral while leaning back" — a bed edge.
    const bathroom = recipe(
      'oral while leaning back, soap in hair — both adults fully visible',
      'bathroom tiled walls, sunlit mirror'
    );
    assert.match(bathroom, /sits on the edge of the bathtub/);
    assert.doesNotMatch(bathroom, /\bbed\b/);
    const shower = recipe('oral while leaning back, water running — both adults fully visible', 'glass shower');
    assert.match(shower, /tiled shower bench/);
    assert.doesNotMatch(shower, /\bbed\b/);
    assert.match(
      recipe('oral while leaning back — both adults fully visible', 'hotel bedroom with white sheets'),
      /edge of the bed/
    );
  });
});

describe('the arms of a solo stretch (2026-11-29)', () => {
  const CROSS = 'stretches before a run, one arm pulled across the chest';

  it('says the arms the Suggestive beat writes', () => {
    const recipe = (beat: string) => buildRapidSuggestiveRecipe({ beat, poseGuide: true })!;
    assert.match(recipe(CROSS), /one arm stretched straight out across the chest/);
    assert.doesNotMatch(recipe(CROSS), /overhead/);
    assert.match(recipe('stretching both arms overhead by the window'), /both arms overhead/);
    assert.match(recipe('stretching by the window, one arm overhead'), /stretching.*one arm overhead/);
    // Unsaid: as it was.
    assert.match(recipe('stretching by the window in a slip'), /one arm overhead, hip cocked/);
  });

  it('says the arms the Vacation beat writes', () => {
    const recipe = (beat: string) => buildRapidVacationRecipe({ beat, poseGuide: true })!;
    assert.match(recipe(`STRETCHING on the sand, one arm pulled across her chest`), /one arm stretched straight out across the chest/);
    assert.doesNotMatch(recipe(`STRETCHING on the sand, one arm pulled across her chest`), /overhead/);
    assert.match(recipe('STRETCHING on the sand, one arm overhead'), /She stands stretching, one arm overhead/);
    // The wording the 2.1 rewrites look for stays as it was.
    assert.match(
      recipe('STRETCHING on the sand at sunrise'),
      /She stands stretching both arms overhead, weight on one leg\./
    );
  });
});
