import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RoleplayStoryBeat } from './roleplay';
import { addRoleplayFixedTakePatch } from './roleplay-gallery-takes';
import { withStoryOutfitImageClothes, salvageJsonArrayObjects,
  appendRoleplayStoryBeat,
  continueRoleplayScenes,
  extractJsonValue,
  filterFreshRoleplayScenes,
  formatRoleplayAvoidedScenes,
  formatRoleplayStoryDigest,
  mergeRoleplayRejectedScenes,
  mergeRoleplaySceneOptions,
  mergeRoleplayStoryStills,
  normalizeRoleplayTone,
  normalizeRoleplayContent,
  parseRoleplayAllowGore,
  applyRoleplayCharacterName,
  MAX_ROLEPLAY_CHARACTER_NAME,
  normalizeRoleplayCharacterName,
  parseRoleplayBio,
  parseRoleplayBioFromText,
  readPastedRoleplayBio,
  isRoleplayBioComplete,
  normalizeAvoidedRoleplayNames,
  pickFreshRoleplayName,
  resolveRoleplayLockedCharacterName,
  parseRoleplayScenes,
  patchRoleplayStoryBeat,
  resolveRoleplayPersonaPrompt,
  resolveRoleplayToneAndContent,
  ROLEPLAY_TONES,
  roleplayScenesTooSimilar,
  roleplayToneLine,
  roleplayToneTemperature,
  isRoleplayAdultContent,
  clampRoleplayContentForAdultGate,
  lastRoleplayPlotBeat,
  lastRoleplayStillImage,
  lastCompletedRoleplayStillUrl,
  MAX_ROLEPLAY_STILL_TAKES,
  MAX_ROLEPLAY_CLIP_TAKES,
  MAX_ROLEPLAY_PLOT_BEATS,
  roleplayPlotBeatCount,
  roleplayStoryPhase,
  formatRoleplayStoryProgress,
  normalizeRoleplayIsolateSubject,
  normalizeRoleplayPlayAs,
  resolveRoleplaySetting,
  formatRoleplaySettingCue,
  formatRoleplayWardrobeCue,
  formatRoleplayPoseGuideCue,
  withRoleplayPoseGuidePrompt,
  storyBeatOmitsGarmentPackshot,
  storyIdentityLockStrengthForBeat,
  storyIntimateSnofsStrengthOverrides,
  storyStillPromptSource,
  withStoryEverydayWardrobe,
  keepFirstStoryTake,
  stripRestatedStoryLook,
  storyStillRetryQueueParamsBase,
  rollRoleplaySetting,
  ROLEPLAY_SETTING_PRESETS,
  roleplayIntroScene,
  roleplayStillBasename,
  roleplayStillTakes,
  roleplayStoryPromptIds,
  beginRoleplayStillRetryPatch,
  beginRoleplayClipRetryPatch,
  canRetryRoleplayStill,
  canRetryRoleplayClip,
  roleplayClipQueueResultPatch,
  roleplayClipTakes,
  roleplayStillQueueResultPatch,
  selectRoleplayStillTakePatch,
  selectRoleplayClipTakePatch,
  ROLEPLAY_ARCHETYPES,
  ROLEPLAY_INTRO_SCENE_ID,
  formatRoleplayStoryMarkdown,
  slugRoleplayExportPart,
  templateRoleplayBio,
  templateRoleplayScenes,
  roleplayQueueBlockReason,
  storySessionStatusLine,
  buildStoryProgressLightboxState,
  countRoleplayCompletedStills,
  countRoleplayCompletedClips,
  roleplayIntimateMixLine,
} from './roleplay';

describe('roleplay parsers', () => {
  it('reads fenced JSON bios and fills required fields', () => {
    const parsed = parseRoleplayBio(
      extractJsonValue(`Here you go
\`\`\`json
{ "name": "Crisp", "look": "a toaster with a scarf", "personality": "sincere", "catchphrase": "heat!" }
\`\`\``)
    );
    assert.equal(parsed.name, 'Crisp');
    assert.equal(parsed.look, 'a toaster with a scarf');
    assert.equal(parsed.catchphrase, 'heat!');
  });

  it('falls back when JSON is junk', () => {
    const fallback = templateRoleplayBio('sentient-toaster');
    const parsed = parseRoleplayBio(extractJsonValue('not json'), fallback);
    assert.equal(parsed.name, fallback.name);
  });

  it('locks a player-assigned character name on bios', () => {
    assert.equal(normalizeRoleplayCharacterName('  Alex   Quill  '), 'Alex Quill');
    assert.equal(normalizeRoleplayCharacterName('x'.repeat(80)).length, MAX_ROLEPLAY_CHARACTER_NAME);
    const named = applyRoleplayCharacterName(templateRoleplayBio('raccoon-pirate'), 'Alex Quill');
    assert.equal(named.name, 'Alex Quill');
    assert.equal(named.look, templateRoleplayBio('raccoon-pirate').look);
    const parsed = parseRoleplayBio(
      { name: 'Captain Nib', look: 'a raccoon in a hat', personality: 'bold' },
      undefined,
      'Alex Quill'
    );
    assert.equal(parsed.name, 'Alex Quill');
    assert.equal(templateRoleplayBio('raccoon-pirate', undefined, 'Mara').name, 'Mara');
    assert.equal(applyRoleplayCharacterName(named, '').name, 'Alex Quill');
    assert.equal(resolveRoleplayLockedCharacterName(''), undefined);
    assert.equal(resolveRoleplayLockedCharacterName('   '), undefined);
    assert.equal(resolveRoleplayLockedCharacterName('Alex Quill'), 'Alex Quill');
    assert.deepEqual(normalizeAvoidedRoleplayNames(['Alex Quill', 'alex quill', '', 'Mara']), [
      'Alex Quill',
      'Mara',
    ]);
    assert.equal(pickFreshRoleplayName(['Ivy Finch', 'Rook Vale'], () => 0), 'Sable Quinn');
    assert.equal(
      templateRoleplayBio('raccoon-pirate', undefined, undefined, {
        fresh: true,
        avoidNames: ['Captain Nib'],
      }).name !== 'Captain Nib',
      true
    );
  });

  it('parses a labeled or unlabeled character bible', () => {
    const labeled = parseRoleplayBioFromText(
      'Name: Mara Quill\nLook: ink-stained coat, gold-rim glasses\nPersonality: dry, loyal, always late\nCatchphrase: notes first'
    );
    assert.ok(labeled);
    assert.equal(labeled.name, 'Mara Quill');
    assert.equal(labeled.look, 'ink-stained coat, gold-rim glasses');
    assert.equal(labeled.personality, 'dry, loyal, always late');
    assert.equal(labeled.catchphrase, 'notes first');
    assert.equal(isRoleplayBioComplete(labeled), true);

    const paragraphs = parseRoleplayBioFromText(
      'Alex Quill\na raccoon in a rain coat\ndry and loyal, keeps the receipts',
      'Ignored'
    );
    assert.ok(paragraphs);
    assert.equal(paragraphs.name, 'Alex Quill');
    assert.equal(paragraphs.look, 'a raccoon in a rain coat');
    assert.match(paragraphs.personality, /dry and loyal/);

    assert.equal(parseRoleplayBioFromText('just a name'), null);
    assert.equal(isRoleplayBioComplete({ name: 'Mara', look: 'a coat' }), false);
  });

  it('keeps every line of every field of a pasted bible (#646)', () => {
    const fields = {
      look: 'ink-stained coat\ngold-rim glasses\n\na satchel',
      personality: 'First line.\n\nSecond paragraph.\nThird line.',
      catchphrase: 'notes first\n\nthen tea',
    };
    const text = (['look', 'personality', 'catchphrase'] as const)
      .map(key => `${key[0].toUpperCase()}${key.slice(1)}: ${fields[key]}`)
      .join('\n');
    const expected = { name: 'Mara Quill', ...fields };
    assert.deepEqual(parseRoleplayBioFromText(`Name: Mara Quill\n${text}`), expected);
    // Windows line breaks, and blank lines between the fields.
    assert.deepEqual(
      parseRoleplayBioFromText(`Name: Mara Quill\n${text}`.replace(/\n/g, '\r\n')),
      expected
    );
    assert.deepEqual(
      parseRoleplayBioFromText(
        `Name: Mara Quill\n\nLook: ${fields.look}\n\nPersonality: ${fields.personality}`
      ),
      { name: 'Mara Quill', look: fields.look, personality: fields.personality }
    );
    // The name comes from the page when the paste has none.
    assert.deepEqual(parseRoleplayBioFromText(text, 'Mara Quill'), expected);
  });

  it('keeps a long field whole (#646)', () => {
    const personality = 'Dry and loyal. '.repeat(120).trim();
    const bio = parseRoleplayBioFromText(`Name: Mara\nLook: a coat\nPersonality: ${personality}`);
    assert.equal(bio?.personality, personality);
  });

  it("splits a model's bible into its fields, several lines each (#646)", () => {
    const expected = {
      name: 'Mara Quill',
      look: 'ink-stained coat\ngold-rim glasses',
      personality: 'Dry.\n\nLoyal, always late.',
      catchphrase: 'notes first',
    };
    const written = [
      'Here is the bible:\n\nName: Mara Quill\nAppearance: ink-stained coat\ngold-rim glasses\nBio: Dry.\n\nLoyal, always late.\nPhrase: notes first',
      '**Name:** Mara Quill\n\n**Look:** ink-stained coat\ngold-rim glasses\n\n**Personality:** Dry.\n\nLoyal, always late.\n\n**Catchphrase:** notes first',
      '## Name:\nMara Quill\n## Look:\nink-stained coat\ngold-rim glasses\n## Personality:\nDry.\n\nLoyal, always late.\n## Catchphrase:\nnotes first',
      // Another order.
      'Catchphrase: notes first\nPersonality: Dry.\n\nLoyal, always late.\nLook: ink-stained coat\ngold-rim glasses\nName: Mara Quill',
    ];
    for (const text of written) assert.deepEqual(parseRoleplayBioFromText(text), expected, text);
    // The writer's own answer is JSON, and keeps its lines too.
    assert.deepEqual(parseRoleplayBio(expected), expected);
  });

  it('two labels for one field, in either order, both keep their text there (#646)', () => {
    const rest = { name: 'Mara', look: 'a coat', personality: 'Dry.', catchphrase: 'notes first' };
    const pairs = [
      ['look', 'Look', 'Appearance'],
      ['personality', 'Personality', 'Bio'],
      ['catchphrase', 'Catchphrase', 'Phrase'],
    ] as const;
    for (const [field, main, other] of pairs) {
      const others = (['look', 'personality', 'catchphrase'] as const)
        .filter(key => key !== field)
        .map(key => `${key}: ${rest[key]}`)
        .join('\n');
      const read = (first: string, second: string) =>
        parseRoleplayBioFromText(`Name: Mara\n${first}: one\n${others}\n${second}: two\nthree`);
      assert.deepEqual(read(other, main), { ...rest, [field]: 'one\ntwo\nthree' });
      assert.deepEqual(read(main, other), { ...rest, [field]: `one\n${other}: two\nthree` });
    }
  });

  it('keeps the lines that have no field of their own, and says which it left out (#650)', () => {
    const labelled = 'Look: a coat\nPersonality: Dry.\nLoyal.\nCatchphrase: notes first';
    const read = (text: string) => readPastedRoleplayBio(text);
    const bio = { name: 'Mara', look: 'a coat', catchphrase: 'notes first' };
    // Under the name, and before it.
    for (const text of [`Name: Mara\nAge: 32\n---\n${labelled}`, `Age: 32\nName: Mara\n${labelled}`]) {
      assert.deepEqual(read(text), {
        bio: { ...bio, personality: 'Dry.\nLoyal.\nAge: 32' },
        leftOut: [],
      });
    }
    // A writer's opening words aren't the character.
    assert.deepEqual(read(`Sure! Here it is.\n\n---\n# Mara\nName: Mara\n${labelled}`), {
      bio: { ...bio, personality: 'Dry.\nLoyal.' },
      leftOut: ['Sure! Here it is.', '# Mara'],
    });
    // "Name:" inside a text, when the name came from "Character:".
    assert.deepEqual(
      read('Character: Mara\nLook: a coat\nPersonality: Dry.\nName: she hates hers.\nLoyal.'),
      {
        bio: { name: 'Mara', look: 'a coat', personality: 'Dry.\nName: she hates hers.\nLoyal.' },
        leftOut: [],
      }
    );
    assert.deepEqual(read('Character: the lead\nName: Mara\nLook: a coat\nBio: dry'), {
      bio: { name: 'Mara', look: 'a coat', personality: 'dry\nCharacter: the lead' },
      leftOut: [],
    });
    // Longer than a name can be.
    const long = 'Mara Quill of the Northern Harbour Office, Archivist';
    const cut = read(`Name: ${long}\n${labelled}`)!;
    assert.equal(cut.bio.name.length, 40);
    // Whole, not the end of a word.
    assert.deepEqual(cut.leftOut, [long]);
    // No labels at all: nothing is an opening, and the order stays.
    assert.deepEqual(read('Mara\na coat\nDry.\nHere is where she lives:\nthe harbour'), {
      bio: {
        name: 'Mara',
        look: 'a coat',
        personality: 'Dry.\nHere is where she lives:\nthe harbour',
      },
      leftOut: [],
    });
  });

  it('reads labels in lists, italics and bold lines, without their marks (#650)', () => {
    const expected = { name: 'Mara', look: 'a *red* coat', personality: 'Dry.' };
    for (const mark of [
      (label: string, text: string) => `- ${label}: ${text}`,
      (label: string, text: string) => `1. ${label}: ${text}`,
      (label: string, text: string) => `2) **${label}:** ${text}`,
      (label: string, text: string) => `• ${label}: ${text}`,
      (label: string, text: string) => `*${label}:* ${text}`,
      (label: string, text: string) => `* _${label}_: ${text}`,
      (label: string, text: string) => `**${label}: ${text}**`,
      (label: string, text: string) => `### ${label}:\n${text}`,
    ]) {
      const text = [
        mark('Name', expected.name),
        mark('Look', expected.look),
        mark('Personality', expected.personality),
      ].join('\n');
      assert.deepEqual(readPastedRoleplayBio(text), { bio: expected, leftOut: [] }, text);
    }
    // Marks in the text itself stay.
    assert.equal(
      parseRoleplayBioFromText('Name: Mara\nLook: *red* coat\nPersonality: dry')?.look,
      '*red* coat'
    );
  });

  it('a label written a second time is text, not a new field (#646)', () => {
    const bio = parseRoleplayBioFromText(
      'Name: Mara\nLook: a coat\nPersonality: Dry.\nLook: at me when I talk.\nBio: none of your business.'
    );
    assert.equal(bio?.look, 'a coat');
    assert.equal(
      bio?.personality,
      'Dry.\nLook: at me when I talk.\nBio: none of your business.'
    );
    assert.equal(
      parseRoleplayBioFromText('Character: the lead\nName: Mara\nLook: a coat\nBio: dry')?.name,
      'Mara'
    );
  });

  it('keeps the lines of a bible pasted without labels (#646)', () => {
    assert.deepEqual(
      parseRoleplayBioFromText('Mara\n\na coat\ngold glasses\n\nDry.\n\nLoyal.\nLate.'),
      { name: 'Mara', look: 'a coat\ngold glasses', personality: 'Dry.\n\nLoyal.\nLate.' }
    );
    assert.deepEqual(parseRoleplayBioFromText('Mara\na coat\nDry.\n\nLoyal.'), {
      name: 'Mara',
      look: 'a coat',
      personality: 'Dry.\n\nLoyal.',
    });
    assert.deepEqual(parseRoleplayBioFromText('Name: Mara\na coat\nDry.\nLoyal.'), {
      name: 'Mara',
      look: 'a coat',
      personality: 'Dry.\nLoyal.',
    });
    // Only the personality has no label.
    assert.deepEqual(parseRoleplayBioFromText('Name: Mara\nLook: a coat\nDry.\nLoyal.'), {
      name: 'Mara',
      look: 'a coat',
      personality: 'Dry.\nLoyal.',
    });
  });

  it('reads scene arrays from a wrapper object', () => {
    const scenes = parseRoleplayScenes(
      extractJsonValue(
        '{ "scenes": [{ "title": "Airport security", "blurb": "Empty your crumbs." }, "Open mic"] }'
      )
    );
    assert.equal(scenes.length, 2);
    assert.equal(scenes[0]?.title, 'Airport security');
    assert.equal(scenes[1]?.title, 'Open mic');
  });

  it('normalizes tone, content rating, and custom persona prompts', () => {
    assert.equal(normalizeRoleplayTone('CHAOTIC'), 'chaotic');
    assert.equal(normalizeRoleplayTone('noir'), 'noir');
    assert.equal(normalizeRoleplayTone('MELANCHOLY'), 'melancholy');
    assert.equal(normalizeRoleplayTone('sultry'), 'silly');
    assert.equal(normalizeRoleplayTone('nope'), 'silly');
    assert.equal(ROLEPLAY_TONES.length, 12);
    assert.match(roleplayToneLine('horror'), /dread/i);
    assert.equal(roleplayToneTemperature('cozy'), 0.7);
    assert.equal(roleplayToneTemperature('chaotic'), 0.95);
    assert.equal(normalizeRoleplayContent('SFW'), 'clean');
    assert.equal(normalizeRoleplayContent('suggestive'), 'suggestive');
    assert.equal(normalizeRoleplayContent('explicit'), 'explicit');
    assert.equal(normalizeRoleplayContent(''), 'pg13');
    assert.deepEqual(resolveRoleplayToneAndContent('sultry'), {
      tone: 'silly',
      content: 'sultry',
    });
    assert.deepEqual(resolveRoleplayToneAndContent('nsfw'), {
      tone: 'silly',
      content: 'explicit',
    });
    assert.deepEqual(resolveRoleplayToneAndContent('cinematic', 'raunchy'), {
      tone: 'cinematic',
      content: 'raunchy',
    });
    assert.equal(normalizeRoleplayPlayAs('photo'), 'photo');
    assert.equal(normalizeRoleplayPlayAs('img2img'), 'photo');
    assert.equal(normalizeRoleplayPlayAs(''), 'text');
    assert.equal(isRoleplayAdultContent('sultry'), true);
    assert.equal(isRoleplayAdultContent('pg13'), false);
    assert.equal(clampRoleplayContentForAdultGate('explicit', false), 'pg13');
    assert.equal(clampRoleplayContentForAdultGate('explicit', true), 'explicit');
    assert.equal(clampRoleplayContentForAdultGate('suggestive', false), 'suggestive');
    assert.deepEqual(resolveRoleplayToneAndContent('cinematic', 'raunchy', { adultEnabled: false }), {
      tone: 'cinematic',
      content: 'pg13',
    });
    assert.deepEqual(resolveRoleplayToneAndContent('sultry', undefined, { adultEnabled: false }), {
      tone: 'silly',
      content: 'pg13',
    });
    assert.equal(parseRoleplayAllowGore(true), true);
    assert.equal(parseRoleplayAllowGore('true'), true);
    assert.equal(parseRoleplayAllowGore(false), false);
    assert.match(resolveRoleplayPersonaPrompt('hoodie-dragon'), /dragon/i);
    assert.equal(resolveRoleplayPersonaPrompt('custom', ' a sentient lamp '), 'a sentient lamp');
  });

  it('resolves a seeded setting and writes replace-scene cues for From photo', () => {
    assert.equal(resolveRoleplaySetting('  neon alley  ', 'studio lock'), 'neon alley');
    assert.equal(resolveRoleplaySetting('', 'locked tavern'), 'locked tavern');
    assert.equal(resolveRoleplaySetting('', ''), '');
    assert.ok(ROLEPLAY_SETTING_PRESETS.length >= 60);
    const rolled = rollRoleplaySetting();
    assert.ok(ROLEPLAY_SETTING_PRESETS.some(entry => entry.setting === rolled));
    assert.match(
      formatRoleplaySettingCue({
        setting: 'flooded cathedral',
        hasReferenceImage: true,
        phase: 'prompt',
      }),
      /Replace the scene with flooded cathedral/i
    );
    assert.match(
      formatRoleplaySettingCue({
        setting: 'flooded cathedral',
        hasReferenceImage: true,
        phase: 'bio',
      }),
      /not the photo's background/i
    );
    assert.match(
      formatRoleplaySettingCue({
        setting: 'tavern',
        phase: 'scenes',
      }),
      /opening options happen in or around this place/i
    );
    assert.match(
      formatRoleplaySettingCue({
        hasReferenceImage: true,
        isolatedSubject: true,
        setting: 'neon alley',
        phase: 'prompt',
      }),
      /isolated on a blank white backdrop/i
    );
    assert.match(
      formatRoleplaySettingCue({
        hasReferenceImage: true,
        isolatedSubject: true,
        phase: 'prompt',
      }),
      /Do not keep the white background/i
    );
    assert.match(
      formatRoleplaySettingCue({
        hasReferenceImage: true,
        isolatedSubject: true,
        setting: 'neon alley',
        phase: 'prompt',
      }),
      /Replace the photo's clothing/i
    );
    assert.match(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'prompt',
      }),
      /beat's clothes win/i
    );
    assert.match(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'prompt',
        hasGarmentReference: true,
        garmentDescription: 'navy trench over ivory trousers',
        wardrobeLabel: 'navy trench',
      }),
      /Image 2 is a clothing-only packshot/i
    );
    assert.match(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'scenes',
        wardrobeLabel: 'linen set',
      }),
      /Locked kit: linen set/i
    );
    // A locked outfit: scenes don't name clothes (the bible's cargo pants fought the kit).
    assert.match(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'scenes',
        wardrobeLabel: 'linen set',
      }),
      /do not name, add, swap, hike up or remove clothes/i
    );
    assert.doesNotMatch(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'scenes',
        wardrobeLabel: 'linen set',
      }),
      /name the garments in the blurb/i
    );
    assert.match(
      formatRoleplayWardrobeCue({
        hasReferenceImage: true,
        phase: 'bio',
      }),
      /not the photo/i
    );
    assert.match(
      formatRoleplayPoseGuideCue({
        hasReferenceImage: true,
        phase: 'prompt',
      }),
      /Image 3 is an OpenPose keypoint/i
    );
    assert.match(
      formatRoleplayPoseGuideCue({
        hasReferenceImage: true,
        phase: 'prompt',
        poseGuideStyle: 'legacy',
      }),
      /Image 3 is a flat SCHEMATIC|Image 3 is a flat mannequin|Image 3 is a crude stick-figure/i
    );
    assert.match(
      formatRoleplayPoseGuideCue({
        hasReferenceImage: true,
        phase: 'prompt',
      }),
      /photorealistic live-action photograph/i
    );
    assert.equal(
      formatRoleplayPoseGuideCue({
        hasReferenceImage: false,
        phase: 'prompt',
      }),
      ''
    );
    assert.match(
      withRoleplayPoseGuidePrompt('a raccoon on a pier', true),
      /photorealistic live-action photograph/i
    );
    assert.equal(withRoleplayPoseGuidePrompt('a raccoon on a pier', false), 'a raccoon on a pier');
    assert.match(
      withRoleplayPoseGuidePrompt('fingers into her slick core on the bed', false),
      /fingers penetrating her vagina/i
    );
    // Clean-rated Story: a wall lean gets no wall-duo lock and no sex rewrite.
    const cleanWall = withRoleplayPoseGuidePrompt(
      'She leans against a brick wall under a streetlamp, arms folded.',
      true,
      undefined,
      undefined,
      undefined,
      false
    );
    assert.doesNotMatch(cleanWall, /Wall duo|two adults|partner|Match Image 3 body positions/i);
    assert.match(cleanWall, /brick wall/);
    assert.match(
      withRoleplayPoseGuidePrompt('She leans against a brick wall, arms folded.', true),
      /Wall duo/
    );
    assert.equal(formatRoleplayWardrobeCue({ phase: 'prompt' }), '');
    assert.equal(normalizeRoleplayIsolateSubject(undefined), true);
    assert.equal(normalizeRoleplayIsolateSubject(false), false);
    const oralBlurb =
      "She's kneeling on a lacquered piano bench as he kneels beside her—his tongue laps at her inner thigh while his fingers curl around her clit.";
    assert.equal(storyBeatOmitsGarmentPackshot({ blurb: oralBlurb }), true);
    assert.equal(
      storyBeatOmitsGarmentPackshot({
        blurb: 'Oral sex on the bench, she still in lingerie.',
      }),
      false
    );
    assert.equal(storyBeatOmitsGarmentPackshot({ blurb: 'Clothes coming off, lingerie unzip.' }), false);
    const sourced = storyStillPromptSource({
      llmPrompt: 'A woman stands in lingerie by a piano.',
      blurb: oralBlurb,
      title: 'Crystal lamp',
    });
    assert.match(sourced, /Piano oral:|kneeling ON the piano bench|kneels BESIDE|clit/i);
    assert.doesNotMatch(sourced, /A woman stands in lingerie by a piano/i);
    const elevatorBlurb =
      'She leans against the mirrored elevator wall as he presses her back, tongue sliding slow across her collarbone while one hand cups her throat and the other sinks into her wet core—glass doors reflect their sweat-drenched bodies as the city’s neon bleeds through.';
    const elevatorSourced = storyStillPromptSource({
      llmPrompt: 'A soft romantic elevator portrait with city lights.',
      blurb: elevatorBlurb,
      title: 'Elevator neon',
    });
    assert.match(elevatorSourced, /Rear wall press|Exactly TWO adults/i);
    assert.doesNotMatch(elevatorSourced, /soft romantic elevator portrait|tongue sliding|sweat-drenched/i);
    assert.ok(elevatorSourced.length < 1100, `elevator still source too long (${elevatorSourced.length})`);
    const doggyBlurb =
      'Copper Office bent over after velvet lullaby, taken from behind — doggy or bent-over sex, explicit and readable.';
    const doggySourced = storyStillPromptSource({
      llmPrompt: 'A soft bedroom portrait of two people standing apart.',
      blurb: doggyBlurb,
      title: 'Copper Office',
    });
    assert.match(doggySourced, /^Behind:\s*rear-entry sex|Exactly two adults/i);
    assert.match(doggySourced, /office|desk/i);
    assert.match(doggySourced, /bent OVER the desk|never a dog|humans only|two faces/i);
    assert.doesNotMatch(doggySourced, /doggy|doggystyle/i);
    assert.doesNotMatch(doggySourced, /soft bedroom portrait|velvet lullaby|Copper Office bent|on hands and knees/i);
    assert.ok(doggySourced.length < 900, `behind still source too long (${doggySourced.length})`);
    const cabinetBlurb =
      "She's slumped sideways in the steel cabinet’s open drawer, thighs parted as he thrusts from behind—his hand grips her waist while the other sinks deep into her vagina, office lights casting long shadows over her bare calves and his sweat-slicked back.";
    const cabinetGuided = withRoleplayPoseGuidePrompt(cabinetBlurb, true);
    assert.match(cabinetGuided, /Cabinet drawer: exactly TWO nude adults/i);
    assert.match(cabinetGuided, /^Cabinet drawer:|Cabinet drawer: rear-entry/im);
    assert.match(cabinetGuided, /Image 1 face only|clothed third|discard Image 1 standing clothes/i);
    assert.doesNotMatch(cabinetGuided, /Behind duo: exactly TWO solid humans — lead bent over desk/i);
    const drawerAfterglowBlurb =
      "She lies still in the drawer's dim glow, eyes closed as he withdraws slowly—his thumb smears her clit one last time before his hand slips free, leaving only the scent of him on her thighs.";
    const drawerAfterglowGuided = withRoleplayPoseGuidePrompt(drawerAfterglowBlurb, true);
    assert.match(drawerAfterglowGuided, /Drawer afterglow: exactly TWO nude adults/i);
    assert.match(drawerAfterglowGuided, /^Drawer afterglow:/im);
    assert.doesNotMatch(drawerAfterglowGuided, /Wall duo:|Cabinet drawer: exactly TWO nude adults — lead slumped/i);
    const chairBlurb =
      "She's hunched over the ergonomic chair, arms locked around his neck as he thrusts from behind—her thighs clamp tight, fingers digging into his shoulders while his hand slides down to stroke her clit through damp silk pajama bottoms.";
    const chairSourced = storyStillPromptSource({
      llmPrompt: 'Candlelit velvet bench with three people in lingerie.',
      blurb: chairBlurb,
      title: 'Ergonomic chair',
    });
    assert.match(chairSourced, /^Chair bent:|Exactly two adults/i);
    assert.doesNotMatch(chairSourced, /Candlelit velvet bench|three people|^Behind:|^Doggy:/i);
    assert.equal(
      storyIdentityLockStrengthForBeat(0.75, {
        beat: { blurb: oralBlurb },
        hasPoseGuide: true,
      }),
      0.12
    );
    assert.equal(
      storyIdentityLockStrengthForBeat(0.75, {
        beat: { blurb: oralBlurb },
        hasPoseGuide: false,
        omitGarment: true,
      }),
      0.12
    );
    // Clean-rated Story never takes the intimate caps, nude face or garment drop.
    assert.equal(storyBeatOmitsGarmentPackshot({ blurb: oralBlurb }, false), false);
    assert.equal(
      storyIdentityLockStrengthForBeat(0.75, {
        beat: { blurb: oralBlurb },
        hasPoseGuide: true,
        adult: false,
      }),
      0.75
    );
    assert.equal(
      storyStillPromptSource({
        llmPrompt: 'She leans against a brick wall, arms folded.',
        blurb: 'Leaning on the wall, waiting for a friend.',
        adult: false,
      }),
      'She leans against a brick wall, arms folded.'
    );
    // Clean still with no clothes named: say what they wear (the Cast plate is underwear).
    assert.match(
      withStoryEverydayWardrobe('She hugs her best friend at the arrivals gate.', 2),
      /\nWardrobe: everyone wears casual everyday clothes/
    );
    assert.equal(
      withStoryEverydayWardrobe('She lies on the car hood in a cotton nightgown.'),
      'She lies on the car hood in a cotton nightgown.'
    );
    // A rambling writer's second take restarts on the name — keep take one only.
    const rambling =
      'Dara stands in the terminal hallway, arms wrapped around her best friend as they both laugh. Warm light spills through high windows. Dara leans into a playful shoulder bump, one foot planted near a suitcase. Dara spins her friend in a circle.';
    assert.equal(
      keepFirstStoryTake(rambling, 'Dara'),
      'Dara stands in the terminal hallway, arms wrapped around her best friend as they both laugh. Warm light spills through high windows.'
    );
    const single = "Dara kneels in the flower bed. Dara's gloves are caked in dirt.";
    assert.equal(keepFirstStoryTake(single, 'Dara'), single);
    assert.equal(
      keepFirstStoryTake(`${'She sits on the stoop with lemonade, laughing at the neighbor. '.repeat(3)}\n\nTake two.`),
      'She sits on the stoop with lemonade, laughing at the neighbor. '.repeat(3).trim()
    );
    const snofsDip = storyIntimateSnofsStrengthOverrides({
      beat: { blurb: doggyBlurb },
      hasPoseGuide: true,
      sessionActiveLoraIds: ['qwen-snofs'],
      library: [{ id: 'qwen-snofs', label: 'Qwen SNOFS', tokenValue: 'qwen_snofs.safetensors' }],
    });
    assert.equal(snofsDip?.['qwen-snofs']?.strengthModel, 0.45);
    assert.equal(
      storyIntimateSnofsStrengthOverrides({
        beat: { blurb: 'Walking down the pier at dusk.' },
        hasPoseGuide: true,
        sessionActiveLoraIds: ['qwen-snofs'],
        library: [{ id: 'qwen-snofs', label: 'Qwen SNOFS' }],
      }),
      undefined
    );
    assert.equal(
      storyIdentityLockStrengthForBeat(0.75, {
        beat: { blurb: 'Walking down the pier at dusk.' },
        hasPoseGuide: true,
      }),
      0.75
    );
    const retry = storyStillRetryQueueParamsBase();
    assert.match(retry.seed, /^\d+$/);
    assert.ok(retry.denoise >= 0.94 && retry.denoise <= 1);
  });

  it('closes the episode at 12 panels (first look, ten plot beats, ending)', () => {
    let story = appendRoleplayStoryBeat(
      [],
      roleplayIntroScene({ name: 'Crisp', look: 'a toaster with a scarf', personality: 'sincere' })
    );
    assert.equal(roleplayStoryPhase(story), 'open');
    for (let index = 0; index < MAX_ROLEPLAY_PLOT_BEATS; index += 1) {
      story = appendRoleplayStoryBeat(story, {
        id: `s${index}`,
        title: `Beat ${index}`,
        blurb: 'x',
      });
    }
    assert.equal(roleplayPlotBeatCount(story), MAX_ROLEPLAY_PLOT_BEATS);
    assert.equal(roleplayStoryPhase(story), 'finale');
    assert.equal(story[0]?.id, ROLEPLAY_INTRO_SCENE_ID);

    const endings = templateRoleplayScenes('raccoon-pirate', undefined, story, 'Crisp');
    assert.equal(endings.length, 4);
    assert.ok(endings.every(scene => scene.kind === 'ending'));

    story = appendRoleplayStoryBeat(story, endings[0]!);
    assert.equal(roleplayStoryPhase(story), 'complete');
    assert.equal(story.length, 1 + MAX_ROLEPLAY_PLOT_BEATS + 1);
    assert.equal(story.at(-1)?.kind, 'ending');
    const frozen = appendRoleplayStoryBeat(story, { id: 'extra', title: 'Too late', blurb: 'nope' });
    assert.equal(frozen, story);
    assert.equal(formatRoleplayStoryProgress(story).heading, 'The end');
    // The progress bar's count: every plot scene, of the ten.
    assert.equal(formatRoleplayStoryProgress(story).plot, MAX_ROLEPLAY_PLOT_BEATS);
    assert.equal(formatRoleplayStoryProgress(story).plotTotal, MAX_ROLEPLAY_PLOT_BEATS);
    assert.equal(formatRoleplayStoryProgress([]).plot, 0);
    assert.match(formatRoleplayStoryDigest(story), /already ended/i);
  });

  it('builds an establishing first-look still from the bio', () => {
    const intro = roleplayIntroScene({
      name: 'Crisp',
      look: 'a toaster with a scarf',
      personality: 'sincere',
    });
    assert.equal(intro.id, ROLEPLAY_INTRO_SCENE_ID);
    assert.equal(intro.title, 'First look');
    assert.match(intro.blurb, /Crisp/);
    assert.match(intro.blurb, /toaster with a scarf/);
    const still = lastRoleplayStillImage([
      { ...intro, at: 1, stillStatus: 'queued' },
      {
        id: 'dock',
        title: 'Foggy dock',
        blurb: 'Tide in.',
        at: 2,
        imageUrl: '/view/dock.png',
        stillStatus: 'completed',
      },
    ]);
    assert.equal(still?.url, '/view/dock.png');
    assert.equal(still?.title, 'Foggy dock');
    assert.equal(lastRoleplayStillImage([{ ...intro, at: 1 }]), null);
  });

  it('"Use last still" never offers a still waiting for its check or withheld', () => {
    // "Use last still" never offers a still waiting for its picture check or withheld (nor an
    // older one in its place): its upload as the Cast's photo would carry no hold.
    const beats = [
      {
        id: 'older',
        title: 'Older',
        blurb: 'Before.',
        at: 1,
        imageUrl: '/view/older.png',
        stillStatus: 'completed' as const,
      },
      {
        id: 'dock',
        title: 'Foggy dock',
        blurb: 'Tide in.',
        at: 2,
        imageUrl: '/view/dock.png',
        stillStatus: 'completed' as const,
      },
    ];
    assert.equal(lastRoleplayStillImage(beats, url => url === '/view/dock.png'), null);
    assert.equal(lastRoleplayStillImage(beats, () => false)?.url, '/view/dock.png');
  });

  it('rolls later options from the last chosen beat instead of the starter vignettes', () => {
    const opening = templateRoleplayScenes('raccoon-pirate');
    assert.equal(opening[0]?.title, 'Mutiny at brunch');

    const intro = roleplayIntroScene(templateRoleplayBio('raccoon-pirate'));
    const afterIntro = templateRoleplayScenes('raccoon-pirate', undefined, [
      { ...intro, at: 1 },
    ]);
    assert.equal(afterIntro[0]?.title, 'Mutiny at brunch');

    const chosen = {
      id: 'mutiny-at-brunch-1',
      title: 'Mutiny at brunch',
      blurb: 'The crew wants pancakes. You want the map. The syrup is a hostage.',
      at: 2,
    };
    const story = [
      { ...intro, at: 1 },
      chosen,
    ];
    assert.equal(lastRoleplayPlotBeat(story)?.title, 'Mutiny at brunch');

    const next = templateRoleplayScenes('raccoon-pirate', undefined, story, 'Captain Nib');
    assert.equal(next.length, 4);
    assert.ok(next.every(scene => scene.title !== 'Mutiny at brunch'));
    assert.ok(next.every(scene => scene.title !== 'Foggy dock heist'));
    assert.equal(new Set(next.map(scene => scene.title)).size, 4);
    assert.ok(next.some(scene => /mutiny|brunch/i.test(`${scene.title} ${scene.blurb}`)));
    assert.ok(next.every(scene => /Captain Nib|brunch|mutiny|pancakes|syrup|map/i.test(scene.blurb)));
    assert.ok(
      next.some(scene => /room|later|guest|wardrobe|night|opposite|public|stunt/i.test(scene.title))
    );

    const digest = formatRoleplayStoryDigest(story);
    assert.match(digest, /Last chosen beat/);
    assert.match(digest, /Mutiny at brunch/);
    assert.match(digest, /continue from here/i);
    assert.match(digest, /different photographs/i);
    assert.match(digest, /Already offered or played/);

    const openingDigest = formatRoleplayStoryDigest([{ ...intro, at: 1 }]);
    assert.match(openingDigest, /opening plot options/i);
    assert.doesNotMatch(openingDigest, /Last chosen beat/);
  });

  it('drops already-played titles and fills from continuations', () => {
    const story = [
      {
        id: 'mutiny-at-brunch-1',
        title: 'Mutiny at brunch',
        blurb: 'The syrup is a hostage.',
        at: 1,
      },
    ];
    const fresh = filterFreshRoleplayScenes(
      [
        { id: 'dup', title: 'Mutiny at brunch', blurb: 'again' },
        { id: 'new', title: 'Syrup tribunal', blurb: 'The crew holds court.' },
      ],
      story
    );
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]?.title, 'Syrup tribunal');

    const merged = mergeRoleplaySceneOptions(
      [{ id: 'dup', title: 'Mutiny at brunch', blurb: 'again' }],
      continueRoleplayScenes(story[0]!, story, 'Captain Nib'),
      story
    );
    assert.equal(merged.length, 4);
    assert.ok(merged.every(scene => scene.title.toLowerCase() !== 'mutiny at brunch'));
  });

  it('uses adult template forks when content is explicit', () => {
    const story = [
      {
        id: 's1',
        at: 1,
        title: 'First kiss',
        blurb: 'They almost undress in the doorway.',
      },
    ];
    const next = continueRoleplayScenes(story[0]!, story, 'Rin', undefined, 'explicit');
    assert.equal(next.length, 4);
    assert.ok(
      next.some(scene =>
        /sex|nude|fuck|oral|bed|wall|straddl|doggy|threesome|undress|lingerie|naked/i.test(
          scene.blurb
        )
      ),
      'adult forks should name sexual action'
    );
    assert.ok(
      next.every(scene => !/explicit and readable|you can photograph|as the still|fade-to-black/i.test(scene.blurb)),
      'adult forks should not use meta still-language'
    );
    const fromBehind = next.find(scene => /from behind/i.test(scene.title));
    if (fromBehind) {
      assert.match(fromBehind.blurb, /hands and knees|rear-entry|from behind/i);
      assert.doesNotMatch(fromBehind.blurb, /doggy or bent-over/i);
    }
    const openings = templateRoleplayScenes(
      'custom',
      'a sultry lead',
      [],
      'Rin',
      undefined,
      'sultry'
    );
    assert.equal(openings.length, 4);
    assert.ok(openings.every(scene => /skin|naked|sexual|erotic|undress|lingerie|heat/i.test(scene.blurb)));
  });

  it('remembers unpicked cards across rolls without keeping the chosen beat', () => {
    const prior = mergeRoleplayRejectedScenes(
      [],
      [
        { id: 'a', title: 'Foggy dock heist', blurb: 'Picnic basket.' },
        { id: 'b', title: 'Parley with pigeons', blurb: 'Half a croissant.' },
      ]
    );
    assert.equal(prior.length, 2);
    const afterPick = mergeRoleplayRejectedScenes(
      prior,
      [
        { id: 'b', title: 'Parley with pigeons', blurb: 'Half a croissant.' },
        { id: 'c', title: 'Storm in a teacup', blurb: 'Tiny barrel.' },
        { id: 'd', title: 'Mutiny at brunch', blurb: 'Syrup hostage.' },
      ],
      { title: 'Mutiny at brunch' }
    );
    assert.ok(afterPick.every(scene => scene.title.toLowerCase() !== 'mutiny at brunch'));
    assert.ok(afterPick.some(scene => scene.title === 'Foggy dock heist'));
    assert.ok(afterPick.some(scene => scene.title === 'Storm in a teacup'));
  });

  it('drops near-duplicate titles and rejected reroll options', () => {
    assert.equal(
      roleplayScenesTooSimilar(
        { title: 'Mutiny at brunch', blurb: 'The syrup is a hostage.' },
        { title: 'Right after Mutiny at brunch', blurb: 'Same syrup, same table.' }
      ),
      true
    );
    assert.equal(
      roleplayScenesTooSimilar(
        { title: 'Syrup tribunal', blurb: 'The crew holds court.' },
        { title: 'Night shift', blurb: 'Light flips after mutiny at brunch.' }
      ),
      false
    );

    const story = [
      {
        id: 'mutiny-at-brunch-1',
        title: 'Mutiny at brunch',
        blurb: 'The syrup is a hostage.',
        at: 1,
      },
    ];
    const fresh = filterFreshRoleplayScenes(
      [
        { id: 'echo', title: 'Right after Mutiny at brunch', blurb: 'Still at the table.' },
        { id: 'dup-blurb', title: 'Pancake standoff', blurb: 'The syrup is a hostage.' },
        { id: 'new', title: 'Syrup tribunal', blurb: 'The crew holds court on the roof.' },
      ],
      story
    );
    assert.equal(fresh.some(scene => scene.title === 'Syrup tribunal'), true);
    assert.equal(fresh.some(scene => /mutiny at brunch/i.test(scene.title)), false);

    const rejected = [{ id: 'old', title: 'Syrup tribunal', blurb: 'The crew holds court on the roof.' }];
    const reroll = mergeRoleplaySceneOptions(
      [{ id: 'again', title: 'Syrup tribunal', blurb: 'Court, but louder.' }],
      continueRoleplayScenes(story[0]!, story, 'Captain Nib', rejected),
      story,
      4,
      rejected
    );
    assert.ok(reroll.every(scene => scene.title.toLowerCase() !== 'syrup tribunal'));
    assert.match(formatRoleplayAvoidedScenes(rejected), /Syrup tribunal/);
  });

  it('patches a beat and hydrates stills from gallery jobs', () => {
    const story = appendRoleplayStoryBeat([], { id: 'intro', title: 'First look', blurb: 'hi' }, {
      stillStatus: 'writing',
    });
    const beat = story[0];
    assert.ok(beat);
    const patched = patchRoleplayStoryBeat(story, beat, {
      prompt: 'a raccoon',
      promptId: 'job-1',
      stillStatus: 'queued',
    });
    assert.equal(patched[0]?.promptId, 'job-1');
    const merged = mergeRoleplayStoryStills(patched, [
      { promptId: 'job-1', status: 'pending', imageUrl: null },
    ]);
    assert.equal(merged.changed, false);
    const done = mergeRoleplayStoryStills(patched, [
      { promptId: 'job-1', status: 'completed', imageUrl: '/view/1.png' },
    ]);
    assert.equal(done.changed, true);
    assert.equal(done.story[0]?.stillStatus, 'completed');
    assert.equal(done.story[0]?.imageUrl, '/view/1.png');
  });

  it('archives completed stills on retry and hydrates every take from the gallery', () => {
    const beat = {
      id: 'intro',
      title: 'First look',
      blurb: 'hi',
      at: 1,
      prompt: 'a raccoon',
      promptId: 'job-1',
      imageUrl: '/view/1.png',
      stillStatus: 'completed' as const,
    };
    assert.equal(canRetryRoleplayStill(beat), true);
    assert.equal(canRetryRoleplayStill({ ...beat, prompt: undefined }), false);

    const retrying = { ...beat, ...beginRoleplayStillRetryPatch(beat) };
    assert.equal(retrying.stillTakes?.length, 2);
    assert.equal(retrying.stillTakes?.[0]?.imageUrl, '/view/1.png');
    assert.equal(retrying.promptId, undefined);
    assert.equal(retrying.stillStatus, 'writing');
    assert.equal(canRetryRoleplayStill(retrying), false);
    assert.equal(lastCompletedRoleplayStillUrl(retrying), '/view/1.png');
    assert.equal(lastRoleplayStillImage([retrying])?.url, '/view/1.png');

    const queued = { ...retrying, ...roleplayStillQueueResultPatch(retrying, 'job-2') };
    assert.equal(queued.promptId, 'job-2');
    assert.equal(queued.stillStatus, 'queued');
    assert.deepEqual(roleplayStoryPromptIds([queued]), ['job-1', 'job-2']);

    const done = mergeRoleplayStoryStills([queued], [
      { promptId: 'job-1', status: 'completed', imageUrl: '/view/1.png' },
      { promptId: 'job-2', status: 'completed', imageUrl: '/view/2.png' },
    ]);
    assert.equal(done.changed, true);
    assert.equal(done.story[0]?.imageUrl, '/view/2.png');
    assert.equal(done.story[0]?.stillTakes?.[0]?.imageUrl, '/view/1.png');
    assert.equal(done.story[0]?.stillTakes?.[1]?.imageUrl, '/view/2.png');

    const selected = {
      ...done.story[0]!,
      ...selectRoleplayStillTakePatch(done.story[0]!, 0),
    };
    assert.equal(selected.imageUrl, '/view/1.png');
    assert.equal(selected.stillTakeIndex, 0);
    assert.equal(selected.promptId, 'job-1');

    const later = mergeRoleplayStoryStills([selected], [
      { promptId: 'job-2', status: 'completed', imageUrl: '/view/2b.png' },
    ]);
    assert.equal(later.story[0]?.imageUrl, '/view/1.png');
    assert.equal(later.story[0]?.stillTakeIndex, 0);
    assert.equal(later.story[0]?.stillTakes?.[1]?.imageUrl, '/view/2b.png');
  });

  it('takes no still off a full scene for a new one', () => {
    const stillTakes = Array.from({ length: MAX_ROLEPLAY_STILL_TAKES }, (_, index) => ({
      promptId: `job-${index}`,
      imageUrl: `/view/${index}.png`,
      stillStatus: 'completed' as const,
    }));
    const beat = {
      id: 'intro',
      title: 'First look',
      blurb: 'hi',
      at: 1,
      prompt: 'a raccoon',
      promptId: 'job-7',
      imageUrl: '/view/7.png',
      stillStatus: 'completed' as const,
      stillTakes,
      stillTakeIndex: 7,
    };
    assert.equal(roleplayStillTakes(beat).length, MAX_ROLEPLAY_STILL_TAKES);
    assert.deepEqual(beginRoleplayStillRetryPatch(beat), {});
    const fixed = { promptId: 'fixed', imageUrl: '/view/fixed.png' };
    assert.deepEqual(addRoleplayFixedTakePatch(beat, fixed), {});
    const seven = { ...beat, stillTakes: stillTakes.slice(1), stillTakeIndex: 6 };
    const retrying = beginRoleplayStillRetryPatch(seven);
    assert.equal(retrying.stillTakes?.length, MAX_ROLEPLAY_STILL_TAKES);
    assert.equal(retrying.stillTakes?.[0]?.promptId, 'job-1');
    assert.equal(retrying.stillTakes?.at(-1)?.stillStatus, 'writing');
  });

  it('hydrates clip jobs on a beat that has no still takes', () => {
    const beat = {
      id: 'dock',
      title: 'Dock',
      blurb: 'Arrives',
      at: 1,
      prompt: 'walks the pier',
      clipPromptId: 'clip-1',
      clipStatus: 'queued' as const,
    };
    assert.deepEqual(roleplayStoryPromptIds([beat]), ['clip-1']);
    const queued = { ...beat, ...roleplayClipQueueResultPatch(beat, 'clip-1') };
    assert.equal(queued.clipStatus, 'queued');
    assert.equal(queued.clipTakes?.length, 1);
    const done = mergeRoleplayStoryStills([queued], [
      { promptId: 'clip-1', status: 'completed', imageUrl: '/view/clip.mp4' },
    ]);
    assert.equal(done.changed, true);
    assert.equal(done.story[0]?.clipUrl, '/view/clip.mp4');
    assert.equal(done.story[0]?.clipStatus, 'completed');
  });

  it('archives completed clips on retry and hydrates every take from the gallery', () => {
    const beat = {
      id: 'dock',
      title: 'Dock',
      blurb: 'Arrives',
      at: 1,
      prompt: 'walks the pier',
      promptId: 'still-1',
      imageUrl: '/view/still.png',
      stillStatus: 'completed' as const,
      clipPromptId: 'clip-1',
      clipUrl: '/view/clip-1.mp4',
      clipStatus: 'completed' as const,
    };
    assert.equal(canRetryRoleplayClip(beat), true);
    assert.equal(
      canRetryRoleplayClip({
        ...beat,
        prompt: undefined,
        blurb: '',
        imageUrl: undefined,
        stillStatus: undefined,
      }),
      false
    );

    const retrying = { ...beat, ...beginRoleplayClipRetryPatch(beat) };
    assert.equal(retrying.clipTakes?.length, 2);
    assert.equal(retrying.clipTakes?.[0]?.clipUrl, '/view/clip-1.mp4');
    assert.equal(retrying.clipPromptId, undefined);
    assert.equal(retrying.clipStatus, 'writing');
    assert.equal(canRetryRoleplayClip(retrying), false);

    const queued = { ...retrying, ...roleplayClipQueueResultPatch(retrying, 'clip-2') };
    assert.equal(queued.clipPromptId, 'clip-2');
    assert.equal(queued.clipStatus, 'queued');
    assert.deepEqual(roleplayStoryPromptIds([queued]), ['still-1', 'clip-1', 'clip-2']);

    const done = mergeRoleplayStoryStills([queued], [
      { promptId: 'clip-1', status: 'completed', imageUrl: '/view/clip-1.mp4' },
      { promptId: 'clip-2', status: 'completed', imageUrl: '/view/clip-2.mp4' },
    ]);
    assert.equal(done.changed, true);
    assert.equal(done.story[0]?.clipUrl, '/view/clip-2.mp4');
    assert.equal(done.story[0]?.clipTakes?.[0]?.clipUrl, '/view/clip-1.mp4');
    assert.equal(done.story[0]?.clipTakes?.[1]?.clipUrl, '/view/clip-2.mp4');

    const selected = {
      ...done.story[0]!,
      ...selectRoleplayClipTakePatch(done.story[0]!, 0),
    };
    assert.equal(selected.clipUrl, '/view/clip-1.mp4');
    assert.equal(selected.clipTakeIndex, 0);
    assert.equal(selected.clipPromptId, 'clip-1');

    const later = mergeRoleplayStoryStills([selected], [
      { promptId: 'clip-2', status: 'completed', imageUrl: '/view/clip-2b.mp4' },
    ]);
    assert.equal(later.story[0]?.clipUrl, '/view/clip-1.mp4');
    assert.equal(later.story[0]?.clipTakeIndex, 0);
    assert.equal(later.story[0]?.clipTakes?.[1]?.clipUrl, '/view/clip-2b.mp4');
  });

  it('takes no clip off a full scene for a new one', () => {
    const clipTakes = Array.from({ length: MAX_ROLEPLAY_CLIP_TAKES }, (_, index) => ({
      clipPromptId: `clip-${index}`,
      clipUrl: `/view/clip-${index}.mp4`,
      clipStatus: 'completed' as const,
    }));
    const beat = {
      id: 'dock',
      title: 'Dock',
      blurb: 'Arrives',
      at: 1,
      prompt: 'walks the pier',
      clipPromptId: 'clip-7',
      clipUrl: '/view/clip-7.mp4',
      clipStatus: 'completed' as const,
      clipTakes,
      clipTakeIndex: 7,
    };
    assert.equal(roleplayClipTakes(beat).length, MAX_ROLEPLAY_CLIP_TAKES);
    assert.deepEqual(beginRoleplayClipRetryPatch(beat), {});
    const seven = { ...beat, clipTakes: clipTakes.slice(1), clipTakeIndex: 6 };
    const retrying = beginRoleplayClipRetryPatch(seven);
    assert.equal(retrying.clipTakes?.length, MAX_ROLEPLAY_CLIP_TAKES);
    assert.equal(retrying.clipTakes?.[0]?.clipPromptId, 'clip-1');
    assert.equal(retrying.clipTakes?.at(-1)?.clipStatus, 'writing');
  });

  it('keeps unique starter parts and includes the new cast', () => {
    const ids = ROLEPLAY_ARCHETYPES.map(entry => entry.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.length >= 24);
    assert.ok(ids.includes('subway-mermaid'));
    assert.ok(ids.includes('lava-lamp'));
    assert.equal(resolveRoleplayPersonaPrompt('moon-intern').length > 0, true);
  });

  it('formats a downloadable story markdown with still filenames', () => {
    assert.equal(slugRoleplayExportPart('First look!'), 'first-look');
    assert.equal(roleplayStillBasename('First look', 0), '01-first-look');
    const markdown = formatRoleplayStoryMarkdown({
      bio: {
        name: 'Crisp',
        look: 'a toaster with a scarf',
        personality: 'sincere',
        catchphrase: 'heat!',
      },
      tone: 'Silly',
      content: 'PG-13',
      personaLabel: 'Sentient toaster',
      story: [
        { id: 'intro', title: 'First look', blurb: 'Hello crumbs.', at: 1, prompt: 'a toaster' },
      ],
      stillFilenames: ['01-first-look.png'],
      clipFilenames: ['01-first-look.mp4'],
      filmFilename: 'crisp-film-2026-08-16.webm',
    });
    assert.match(markdown, /^# Crisp/m);
    assert.match(markdown, /Part: Sentient toaster/);
    assert.match(markdown, /Content: PG-13/);
    assert.match(markdown, /Still: `stills\/01-first-look.png`/);
    assert.match(markdown, /Clip: `clips\/01-first-look.mp4`/);
    assert.match(markdown, /Assembled: `crisp-film-2026-08-16.webm`/);
    assert.match(markdown, /a toaster/);
  });
});

describe('roleplay Story UX helpers', () => {
  it('roleplayQueueBlockReason returns user-facing block strings', () => {
    assert.equal(
      roleplayQueueBlockReason({ hasCharacter: false, hasBio: true }),
      'Pick a Cast lead on Film first.'
    );
    assert.equal(
      roleplayQueueBlockReason({ hasCharacter: true, hasBio: false }),
      'Set a character bible on Cast before rolling scenes.'
    );
    assert.equal(
      roleplayQueueBlockReason({
        hasCharacter: true,
        hasBio: true,
        playAsPhoto: true,
        hasPlate: false,
      }),
      'Add a plate on Cast (From photo) before queuing stills.'
    );
    assert.equal(
      roleplayQueueBlockReason({ hasCharacter: true, hasBio: true }),
      null
    );
  });

  it('storySessionStatusLine names Cast · plate · progress', () => {
    assert.match(
      storySessionStatusLine({
        hasCharacter: false,
        hasPlate: false,
        completedStills: 0,
        completedClips: 0,
        beatTotal: 0,
      }),
      /No Cast lead · no plate/
    );
    assert.match(
      storySessionStatusLine({
        hasCharacter: true,
        characterName: 'Sam',
        hasPlate: true,
        hasWardrobe: true,
        completedStills: 2,
        completedClips: 1,
        beatTotal: 4,
      }),
      /Sam · plate ready · outfit · 2\/4 stills · 1 clip/
    );
  });

  it('buildStoryProgressLightboxState opens beats in order', () => {
    const story = [
      {
        id: 'a',
        title: 'First',
        blurb: 'One',
        at: 1,
        prompt: 'p1',
        stillStatus: 'completed' as const,
        imageUrl: 'https://example.com/a.png',
      },
      {
        id: 'b',
        title: 'Second',
        blurb: 'Two',
        at: 2,
        prompt: 'p2',
        stillStatus: 'completed' as const,
        imageUrl: 'https://example.com/b.png',
      },
    ];
    const state = buildStoryProgressLightboxState(story, 'b', beat => beat.imageUrl);
    assert.ok(state);
    assert.equal(state!.index, 1);
    assert.deepEqual(state!.beatIds, ['a', 'b']);
    assert.equal(state!.title, 'Second');
  });

  it('counts completed stills and clips', () => {
    const story = [
      {
        id: 'a',
        title: 'A',
        blurb: '',
        at: 1,
        stillStatus: 'completed' as const,
        imageUrl: 'https://x/a.png',
        clipStatus: 'completed' as const,
        clipUrl: 'https://x/a.mp4',
      },
      {
        id: 'b',
        title: 'B',
        blurb: '',
        at: 2,
        stillStatus: 'completed' as const,
        imageUrl: 'https://x/b.png',
      },
    ];
    assert.equal(countRoleplayCompletedStills(story), 2);
    assert.equal(countRoleplayCompletedClips(story), 1);
  });

  it('roleplayIntimateMixLine only applies to adult content', () => {
    assert.equal(roleplayIntimateMixLine('pg13', 'solo'), '');
    assert.match(roleplayIntimateMixLine('explicit', 'solo'), /SOLO only/i);
    assert.match(roleplayIntimateMixLine('sultry', 'duo'), /DUO only/i);
  });
});

describe('Story with no Part', () => {
  it('does not fall back to the first archetype', () => {
    assert.doesNotMatch(resolveRoleplayPersonaPrompt(''), /raccoon|pirate/i);
    assert.doesNotMatch(resolveRoleplayPersonaPrompt(undefined), /raccoon|pirate/i);
    const opening = templateRoleplayScenes('', undefined, [], 'Nova');
    assert.ok(opening.length > 0);
    assert.ok(opening.every(scene => !/raccoon|pirate/i.test(`${scene.title} ${scene.blurb}`)));
    assert.match(opening.map(scene => scene.blurb).join(' '), /Nova/);
  });
});

describe('storyStillPromptSource on reroll', () => {
  const allFoursRecipe =
    'Behind: rear-entry sex. indoors, on a firm surface. Exactly TWO adults, exactly two faces, four hands only. Lead on hands and knees, hips raised; partner kneeling behind. ¾ rear three-quarter camera, clean separate bodies, readable anatomy.';

  it('drops a stale all-fours recipe from the stored prompt when the beat is standing', async () => {
    const { storyStillPromptSource } = await import('./roleplay');
    const prompt = storyStillPromptSource({
      llmPrompt: `Match Image 3 body positions.\n${allFoursRecipe}\nWarm rim light.`,
      title: 'Iron Balcony',
      blurb:
        'Dara stands barefoot on a rusted iron railing, back pressed to steel as he fucks her up against the metal',
    });
    assert.doesNotMatch(prompt, /hands and knees/);
    assert.match(prompt, /Warm rim light/);
  });

  it('keeps all fours when the beat itself is on hands and knees', async () => {
    const { storyStillPromptSource } = await import('./roleplay');
    const prompt = storyStillPromptSource({
      llmPrompt: allFoursRecipe,
      title: 'Late night',
      blurb: 'She is on her hands and knees on the bed as he takes her from behind',
    });
    assert.match(prompt, /hands and knees/);
  });
});

describe('storyStillPromptSource legacy wording', () => {
  it('upgrades old garment-naming lines in a stored prompt', async () => {
    const { storyStillPromptSource } = await import('./roleplay');
    const prompt = storyStillPromptSource({
      llmPrompt:
        'She rides him on the couch. Both adults bare skin only — nothing worn; discard Image 1 and Image 2 clothing entirely (no turtleneck, suit, lingerie, bra, or panties); bare skin only.. Two adults — show the sex act, not a standing lingerie portrait.',
      title: 'Couch',
      blurb: 'She rides him on the couch, both naked',
    });
    assert.doesNotMatch(prompt, /\b(lingerie|bra|panties)\b/i);
  });
});

describe('stripRestatedStoryLook', () => {
  it('drops a restated (wrong) hair colour / length, eye colour and freckles', () => {
    assert.equal(
      stripRestatedStoryLook(
        'Dara leans half-in the sunlit doorway, shoulder-length auburn hair catching golden afternoon light as she sips — sleeves rolled up to reveal freckled forearms — and grins.'
      ),
      'Dara leans half-in the sunlit doorway, hair catching golden afternoon light as she sips — sleeves rolled up to reveal forearms — and grins.'
    );
    assert.equal(
      stripRestatedStoryLook('She tosses her long wavy blonde hair over one shoulder, green eyes bright.'),
      'She tosses her hair over one shoulder, eyes bright.'
    );
    assert.equal(
      stripRestatedStoryLook(
        'A brunette in a red dress walks the red carpet with short hair and a dusting of freckles.'
      ),
      'A woman in a red dress walks the red carpet.'
    );
  });

  it('leaves clothing colours and plain hair mentions alone', () => {
    const text = 'Sunny Dara kneels in a red dress in the garden, dewdrops on petals and her tousled hair.';
    assert.equal(stripRestatedStoryLook(text), text);
  });
});

describe('storyStillPromptSource follows the drawn pose guide', () => {
  const blurb =
    'She arches back into his grip on the bed as he drives deeper from behind, mid-thrust, both nude.';

  it('keeps the canned rear-entry recipe for a bent guide', () => {
    const sourced = storyStillPromptSource({
      llmPrompt: 'Two nude adults on a bed.',
      blurb,
      title: 'Arched',
      guideLayout: 'bent',
    });
    assert.match(sourced, /^Behind:/);
  });

  it('never forces the all-fours recipe onto a spoon guide', () => {
    const sourced = storyStillPromptSource({
      llmPrompt: 'Two nude adults on a bed.',
      blurb,
      title: 'Arched',
      guideLayout: 'spoon',
    });
    assert.doesNotMatch(sourced, /^Behind:|on hands and knees/i);
    assert.match(sourced, /arches back into his grip/i);
  });
});

describe('adult template scenes follow the People setting', () => {
  const plot = (title: string, index: number): RoleplayStoryBeat =>
    ({ id: `b${index}`, at: index, kind: 'plot', title, blurb: title }) as RoleplayStoryBeat;

  it('Solo offers one-person scenes only, Duo only scenes with a partner — four cards each', async () => {
    const { adultTemplateScenePeople } = await import('./roleplay');
    for (const rating of ['sultry', 'explicit', 'raunchy'] as const) {
      const story = [plot('First look', 0), plot('The hallway', 1)];
      const finale = Array.from({ length: 10 }, (_, index) => plot(`Plot ${index}`, index));
      for (const [label, scenes] of [
        ['opening', (mix: string) => templateRoleplayScenes('', undefined, [], 'Dara', [], rating, mix)],
        ['next', (mix: string) => templateRoleplayScenes('', undefined, story, 'Dara', [], rating, mix)],
        ['ending', (mix: string) => templateRoleplayScenes('', undefined, finale, 'Dara', [], rating, mix)],
      ] as const) {
        const solo = scenes('solo');
        const duo = scenes('duo');
        assert.equal(solo.length, 4, `${rating} ${label} solo`);
        assert.equal(duo.length, 4, `${rating} ${label} duo`);
        for (const scene of solo) {
          assert.equal(adultTemplateScenePeople(scene.blurb), 1, `${rating} ${label}: ${scene.title}`);
        }
        for (const scene of duo) {
          assert.ok(adultTemplateScenePeople(scene.blurb) >= 2, `${rating} ${label}: ${scene.title}`);
        }
        assert.equal(scenes('mixed').length, 4);
      }
    }
  });

  it('leaves SFW ratings alone', () => {
    const sfw = templateRoleplayScenes('raccoon-pirate', undefined, [], 'Crisp', [], 'pg13', 'solo');
    assert.deepEqual(sfw, templateRoleplayScenes('raccoon-pirate', undefined, [], 'Crisp', [], 'pg13'));
  });
});

describe('built-in fallback cards', () => {
  it('refer back to the last beat with a story of its own, not to another built-in card', () => {
    const story: RoleplayStoryBeat[] = [
      {
        id: 'b1',
        title: 'Midnight Mischief in the Hallway',
        blurb: 'Nora slips past a sleeping guard with a trail of hourglasses.',
        at: 1,
      },
      { id: 'b2', title: 'Hours later', blurb: 'Later the same day, Nora is somewhere else.', at: 2 },
    ];
    const next = continueRoleplayScenes(story[1]!, story, 'Nora');
    assert.ok(next.length > 0);
    for (const scene of next) {
      assert.doesNotMatch(scene.blurb, /hours later/i);
    }
    assert.ok(next.some(scene => /midnight mischief in the hallway/i.test(scene.blurb)));
  });

  it('name the lead on the opening cards instead of "you" or the Part text', () => {
    const scenes = templateRoleplayScenes(
      'custom',
      'a weekend lighthouse keeper training for his first marathon',
      [],
      'Mateo',
      [],
      'clean'
    );
    assert.ok(scenes.length >= 3);
    for (const scene of scenes) {
      assert.doesNotMatch(scene.blurb, /\byou\b|lighthouse keeper/i);
      assert.match(scene.blurb, /Mateo/);
    }
  });
});

describe('salvageJsonArrayObjects', () => {
  it('keeps the complete objects of a cut-off scenes array', () => {
    const cut =
      '{"scenes":[{"title":"A","blurb":"one {braces} in text"},{"title":"B","blurb":"two"},{"title":"C","blu';
    assert.deepEqual(salvageJsonArrayObjects(cut), [
      { title: 'A', blurb: 'one {braces} in text' },
      { title: 'B', blurb: 'two' },
    ]);
    assert.deepEqual(salvageJsonArrayObjects('{"scenes":[{"title":"A"'), []);
  });
});

describe('withStoryEverydayWardrobe — top only', () => {
  it('adds the lower half when the scene names only a top', () => {
    const out = withStoryEverydayWardrobe(
      'Lena balances on a pile of laundry baskets, her faded tank top stretched taut over her ribs.'
    );
    assert.match(out, /Wardrobe: with it she wears jeans, trousers or a skirt/);
  });

  it('leaves a full outfit, a dress or a two-person still alone', () => {
    for (const text of [
      'She wears ripped jeans and a faded tank top.',
      'She twirls in a red sundress.',
      'She zips her parka over a hoodie.',
    ]) {
      assert.equal(withStoryEverydayWardrobe(text), text);
    }
    const duo = 'She hugs him, her tank top creased.';
    assert.equal(withStoryEverydayWardrobe(duo, 2), duo);
  });
});

describe('withStoryOutfitImageClothes', () => {
  it('turns the scene clothing words into her outfit, keeping the OUTFIT line', () => {
    const out = withStoryOutfitImageClothes(
      'Edit Image 1: OUTFIT (mandatory): she wears exactly the outfit in Image 1.\nReplace the scene with Lena balancing on newspapers, her faded tank top stretched taut over her ribs.'
    );
    assert.match(out, /^Edit Image 1: OUTFIT \(mandatory\): she wears exactly the outfit in Image 1\./);
    assert.match(out, /Lena balancing on newspapers, her outfit stretched taut/);
    assert.doesNotMatch(out, /tank top/);
  });

  it('leaves non-clothing uses alone', () => {
    const text = 'Replace the scene with Lena at the top of the stairs, by the coat rack.';
    assert.equal(withStoryOutfitImageClothes(text), text);
  });
});
