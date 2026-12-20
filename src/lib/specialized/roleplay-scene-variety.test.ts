import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

const replies: string[] = [];
const prompts: string[] = [];
const chatCompletion = mock.fn(async (input: { messages: Array<{ content: string }> }) => {
  prompts.push(input.messages.map(message => message.content).join('\n'));
  const reply = replies.shift() ?? '';
  // A reply that stands for the LLM failing (no silent fallbacks: the roll says why).
  if (reply.startsWith('THROW:')) throw new Error(reply.slice(6));
  return reply;
});
// isLlmEnabled: a still prompt's finishing pass asks it (no server LLM: the pass is skipped).
mock.module('../llm/client', { namedExports: { chatCompletion, isLlmEnabled: () => false } });

const PLACES = [
  ['Rooftop garden', 'They slip onto the rooftop as the city lights come on'],
  ['Library after hours', 'A locked reading room and a borrowed key'],
  ['Garden greenhouse', 'Warm glass, rain on the roof, nobody around'],
  ['Sleeper train cabin', 'The sleeper car rocks through the countryside'],
];
const DIRECTIONS = ['escalate', 'complicate', 'quiet', 'turn'];
const scenes = (acts: string[]) =>
  JSON.stringify({
    scenes: acts.map((act, i) => ({
      title: PLACES[i]![0],
      blurb: PLACES[i]![1],
      pose: { body: 'stand', people: 2, act },
      // Mid-story cards each carry their own job (Story brief item 5).
      direction: DIRECTIONS[i],
    })),
  });

describe('Story scene pose variety', () => {
  it('re-asks once when options repeat a pose, and keeps the more varied set', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.push(scenes(['bent', 'bent', 'oral', 'lap']), scenes(['bent', 'prone', 'oral', 'lap']));
    const result = await generateRoleplayScenes({
      content: 'explicit',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [{ id: 'b1', title: 'Hotel', blurb: 'missionary on the hotel bed', at: 1 }],
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 2);
    assert.match(prompts[0]!, /Recent beats already used: missionary/);
    assert.match(prompts[1]!, /Your last options repeated these poses: bent/);
    assert.deepEqual(
      result.scenes.map(scene => scene.pose?.act),
      ['bent', 'prone', 'oral', 'lap']
    );
  });

  it('does not re-ask when the options are already varied', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.push(scenes(['bent', 'prone', 'oral', 'lap']));
    await generateRoleplayScenes({
      content: 'explicit',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 1);
  });
});

describe('Story scene cards are checked before the player picks', () => {
  const four = (blurbs: string[]) =>
    JSON.stringify({
      scenes: blurbs.map((blurb, i) => ({ title: PLACES[i]![0], blurb })),
    });

  it('rewrites "they" for the lead without asking again', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.length = 0;
    replies.push(
      four([
        'Mara lowers their cup on the rooftop ledge.',
        'She reads alone in the locked reading room.',
        'She waters the ferns under the glass roof.',
        'She watches fields roll past the window.',
      ])
    );
    const result = await generateRoleplayScenes({
      content: 'pg13',
      bio: { name: 'Mara', look: 'a woman in a yellow raincoat', personality: 'curious' },
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 1);
    assert.equal(result.scenes[0]!.blurb, 'Mara lowers her cup on the rooftop ledge.');
  });

  it('asks once more about a sexual card on a clean story, and drops it if it stays', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.length = 0;
    const bad = four([
      'She is naked on the rooftop ledge.',
      'She reads alone in the locked reading room.',
      'She waters the ferns under the glass roof.',
      'She watches fields roll past the window.',
    ]);
    replies.push(bad, bad);
    const result = await generateRoleplayScenes({
      content: 'pg13',
      bio: { name: 'Mara', look: 'a woman in a yellow raincoat', personality: 'curious' },
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 2);
    assert.match(prompts.at(-1)!, /A clean story scene has sexual wording/);
    assert.ok(result.scenes.every(scene => !/naked/.test(scene.blurb)));
  });
});

describe('Story bible for a photo story', () => {
  it('asks the writer for clothes and props only, never the face or body', async () => {
    const { generateRoleplayBio } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.length = 0;
    prompts.length = 0;
    replies.push(JSON.stringify({ name: 'Mateo', look: 'a grey wool coat and a red scarf', personality: 'patient' }));
    await generateRoleplayBio({
      content: 'pg13',
      characterName: 'Mateo',
      hasReferenceImage: true,
      llm: { llmEnabled: true, allowTemplateFallback: false },
    } as never);
    assert.match(prompts[0]!, /never face, hair, skin, age or body/);
  });
});

describe('Story writer reads the Cast lead Sex trait', () => {
  const genderlessBio = {
    name: 'Sam',
    look: 'a grey wool coat and a red scarf',
    personality: 'patient',
  };
  const cards = JSON.stringify({
    // Four different cards: four copies of one would be a short hand, which is asked again.
    scenes: PLACES.map(([title], i) => ({
      title,
      blurb: ['Sam waits by the window.', 'Sam shelves a borrowed book.', 'Sam repots a fern.', 'Sam reads a timetable.'][i],
    })),
  });

  it('writes "he" for a man lead whose look says nothing about gender', async () => {
    const { generateRoleplayScenes, generateRoleplayPrompt } = await import('./roleplay-generator');
    replies.length = 0;
    prompts.length = 0;
    replies.push(cards, 'Sam waits by the rain-streaked window in a grey wool coat.');
    await generateRoleplayScenes({
      content: 'pg13',
      bio: genderlessBio,
      leadSex: 'man',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.match(prompts[0]!, /write "he" and "his" for Sam/);
    const { normalizeSharedGenerationOptions } = await import('./normalize');
    await generateRoleplayPrompt({
      ...normalizeSharedGenerationOptions({ llmEnabled: true, allowTemplateFallback: false }),
      content: 'pg13',
      bio: genderlessBio,
      leadSex: 'man',
      situation: { title: 'Rainy window', blurb: 'Sam waits by the window.' },
      story: [],
    } as never);
    assert.match(prompts.at(-1)!, /write "he" and "his" for Sam/);
  });

  it('maps the built-in scenes for a man lead from the Sex trait', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    const { storySceneForManLead } = await import('../story/lead-gender');
    const builtIn = (leadSex: string) =>
      generateRoleplayScenes({
        // A continued adult story: one built-in card says "behind her".
        content: 'explicit',
        bio: genderlessBio,
        leadSex,
        llm: { llmEnabled: false },
        story: [{ id: 'b1', title: 'Hotel bar', blurb: 'A drink at the hotel bar', at: 1 }],
      } as never);
    const woman = await builtIn('woman');
    const man = await builtIn('man');
    assert.equal(man.provider, 'template');
    assert.deepEqual(man.scenes, woman.scenes.map(storySceneForManLead));
    assert.notDeepEqual(man.scenes, woman.scenes);
  });

  it('keeps a woman lead "she" when her look mentions his boyfriend', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    const bio = {
      name: 'Mara',
      look: 'a yellow raincoat, holding his boyfriend’s umbrella',
      personality: 'curious',
    };
    replies.length = 0;
    prompts.length = 0;
    replies.push(cards, cards);
    await generateRoleplayScenes({
      content: 'pg13',
      bio,
      leadSex: 'woman',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.match(prompts[0]!, /write "she" and "her" for Mara/);
    // Without the trait the look alone reads as a man: the trait is what keeps her.
    await generateRoleplayScenes({
      content: 'pg13',
      bio,
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: [],
    } as never);
    assert.match(prompts.at(-1)!, /write "he" and "his" for Mara/);
  });
});

describe('Story still without the writer', () => {
  const story = [
    {
      id: 'b1',
      title: 'Book swap',
      blurb: 'Nora swaps an atlas',
      at: 1,
      stillBrief:
        'Nora balances a stack of books on her hip — warm wool cardigan over a faded floral dress, sunlit nook',
    },
  ];
  const base = {
    model: 'qwen-rapid-aio-edit',
    detail: 'balanced',
    content: 'clean',
    hasReferenceImage: true,
    isolatedSubject: true,
    bio: { name: 'Nora', look: 'a woman with blue eyes and a slim build', personality: 'kind' },
    situation: { title: 'Opposite play', blurb: 'Nora tries the opposite tactic.' },
    llm: { llmEnabled: false, allowTemplateFallback: true },
    story,
  };

  it('keeps the last still’s clothes and leaves the look to the reference', async () => {
    const { generateRoleplayPrompt } = await import('./roleplay-generator');
    const result = await generateRoleplayPrompt(base as never);
    assert.match(result.prompt, /she wears warm wool cardigan over a faded floral dress/);
    assert.doesNotMatch(result.prompt, /beat outfit|blue eyes|storybook/);
  });

  it('a picked outfit keeps the phrase the dressed plate rewords', async () => {
    const { generateRoleplayPrompt } = await import('./roleplay-generator');
    const result = await generateRoleplayPrompt({ ...base, wardrobeLabel: 'Denim kit' } as never);
    assert.match(result.prompt, /replace the reference clothing with the beat outfit/);
  });
});

describe('Story rolls say when the cards are the built-in ones (no silent fallbacks)', () => {
  it('the LLM off: every card built in, and that is why', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: false },
      story: [],
    } as never);
    assert.equal(result.provider, 'template');
    assert.ok(result.scenes.length > 0);
    assert.deepEqual(result.fallback, {
      cards: result.scenes.length,
      of: result.scenes.length,
      reason: 'the LLM is off',
    });
  });

  it('the LLM failing (the GPU full): built-in cards, with the reason', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    replies.push('THROW:LLM request failed (400): Failed to load model "x".');
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: true, allowTemplateFallback: true },
      story: [],
    } as never);
    assert.equal(result.provider, 'template');
    assert.equal(result.fallback?.reason, 'the LLM could not load (the GPU was full)');
  });

  // 2026-12-10: counted from what the writer wrote, not from the hand, these read as 0 built-in.
  it('the writer’s cards dropped as repeats of earlier scenes: the built-in ones in their place are said', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    replies.push(scenes(['stand', 'sit', 'lean', 'walk']));
    const story = PLACES.slice(0, 2).map(([title, blurb], i) => ({ id: `b${i}`, title, blurb, at: i + 1 }));
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: true, allowTemplateFallback: true },
      story,
    } as never);
    const titles = result.scenes.map(scene => scene.title);
    assert.ok(titles.includes(PLACES[2]![0]) && titles.includes(PLACES[3]![0]));
    assert.ok(!titles.includes(PLACES[0]![0]) && !titles.includes(PLACES[1]![0]));
    assert.equal(result.provider, 'llm');
    assert.deepEqual(result.fallback, {
      cards: result.scenes.length - 2,
      of: result.scenes.length,
      reason: 'cards it wrote were too close to earlier or turned-down scenes and were dropped',
    });
    assert.ok(result.scenes.length > 2, 'built-in cards filled the dropped places');
  });

  it('six cards from the writer, three dropped as repeats: the one built-in card is said', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    const six = JSON.parse(scenes(['stand', 'sit', 'lean', 'walk']));
    six.scenes.push(
      { title: 'Harbour wall', blurb: 'Boats knock against the stones at low tide', pose: { body: 'stand', people: 2, act: 'kneel' } },
      { title: 'Attic studio', blurb: 'Paint tins and a skylight full of stars', pose: { body: 'stand', people: 2, act: 'lie' } }
    );
    replies.push(JSON.stringify(six));
    const story = PLACES.slice(0, 3).map(([title, blurb], i) => ({ id: `b${i}`, title, blurb, at: i + 1 }));
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: true, allowTemplateFallback: true },
      story,
    } as never);
    assert.equal(result.scenes.length, 4);
    assert.deepEqual(result.fallback, {
      cards: 1,
      of: 4,
      reason: 'cards it wrote were too close to earlier or turned-down scenes and were dropped',
    });
  });

  it('six cards from the writer, four kept: nothing to say', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    const six = JSON.parse(scenes(['stand', 'sit', 'lean', 'walk']));
    six.scenes.push(
      { title: 'Harbour wall', blurb: 'Boats knock against the stones at low tide', pose: { body: 'stand', people: 2, act: 'kneel' } },
      { title: 'Attic studio', blurb: 'Paint tins and a skylight full of stars', pose: { body: 'stand', people: 2, act: 'lie' } }
    );
    replies.push(JSON.stringify(six));
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: true, allowTemplateFallback: true },
      story: [],
    } as never);
    assert.equal(result.scenes.length, 4);
    assert.equal(result.fallback, undefined);
  });

  it('four good cards from the LLM: nothing to say', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    replies.push(scenes(['stand', 'sit', 'lean', 'walk']));
    const result = await generateRoleplayScenes({
      content: 'pg13',
      llm: { llmEnabled: true, allowTemplateFallback: true },
      story: [],
    } as never);
    assert.equal(result.provider, 'llm');
    assert.equal(result.fallback, undefined);
  });
});

describe('Story cards: word checks and short hands (Story item 5)', () => {
  const midStory = [
    { id: 'b1', title: 'The night train', blurb: 'She boards the night train with a ticket.', at: 1 },
    { id: 'b2', title: 'Dining car', blurb: 'She follows a man to the dining car.', at: 2 },
  ];
  const hand = (blurbs: string[]) =>
    JSON.stringify({
      scenes: blurbs.map((blurb, i) => ({
        title: ['Raise the stakes', 'A rival boards', 'Tea with the porter', 'The wrong stop'][i],
        blurb,
        direction: DIRECTIONS[i],
      })),
    });

  it('asks once more about a time-of-day word, and keeps the card if it is still there', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.length = 0;
    prompts.length = 0;
    const withDawn = hand([
      'She waits at dawn for the conductor.',
      'A rival detective takes the seat opposite.',
      'She shares a pot of tea with the porter.',
      'The train halts at a station not on the timetable.',
    ]);
    replies.push(withDawn, withDawn);
    const result = await generateRoleplayScenes({
      content: 'pg13',
      bio: { name: 'Mara', look: 'a grey raincoat', personality: 'stubborn' },
      leadSex: 'woman',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: midStory,
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 2);
    assert.match(prompts.at(-1)!, /mentions the time of day \("dawn"\)/);
    // "night" is the story's own word ("the night train"): not named.
    assert.doesNotMatch(prompts.at(-1)!, /\("night"\)/);
    assert.equal(result.scenes.length, 4);
    assert.ok(result.scenes.some(scene => /dawn/.test(scene.blurb)));
    assert.equal(result.fallback, undefined);
  });

  it('gives a short hand the extra try before any built-in card', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    chatCompletion.mock.resetCalls();
    replies.length = 0;
    prompts.length = 0;
    const one = JSON.stringify({
      scenes: [{ title: 'Raise the stakes', blurb: 'She corners the man.', direction: 'escalate' }],
    });
    const four = hand([
      'She corners the man by the window.',
      'A rival detective takes the seat opposite.',
      'She shares a pot of tea with the porter.',
      'The train halts at a station not on the timetable.',
    ]);
    replies.push(one, four);
    const result = await generateRoleplayScenes({
      content: 'pg13',
      bio: { name: 'Mara', look: 'a grey raincoat', personality: 'stubborn' },
      leadSex: 'woman',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story: midStory,
    } as never);
    assert.equal(chatCompletion.mock.callCount(), 2);
    assert.match(prompts.at(-1)!, /Only 1 of your options were usable/);
    assert.equal(result.fallback, undefined);
    assert.equal(result.scenes.length, 4);
  });
});

describe('Story card word checks', () => {
  it('names time, clothes and stock surprises the story did not set up', async () => {
    const { roleplaySceneWordIssues } = await import('../story/roleplay');
    const story = [{ id: 'b1', title: 'Night train', blurb: 'She boards the night train.', at: 1 }];
    const issues = (blurb: string) => roleplaySceneWordIssues({ title: 'Card', blurb }, story as never);
    assert.match(issues('She waits until dawn.')[0]!, /time of day/);
    assert.match(issues('She grabs her coat.')[0]!, /clothes/);
    assert.match(issues('She finds a hidden door.')[0]!, /stock surprise/);
    assert.match(issues('A safe sits behind the portrait.')[0]!, /stock surprise/);
    assert.deepEqual(issues('She keeps a safe distance.'), []);
    assert.deepEqual(issues('The night train slows.'), []);
  });

  it('no longer offers "Hours later" or "Wardrobe change" mid-story', async () => {
    const { templateRoleplayScenes } = await import('../story/roleplay');
    const titles = Array.from({ length: 6 }, (_, n) =>
      templateRoleplayScenes(
        'noir',
        undefined,
        Array.from({ length: n + 1 }, (_, i) => ({
          id: `b${i}`,
          title: `Scene ${i}`,
          blurb: `Something ${i}.`,
          at: i,
        })) as never,
        'Mara'
      ).map(scene => scene.title)
    ).flat();
    assert.ok(titles.length > 0);
    assert.ok(titles.every(title => !/^(Hours later|Wardrobe change)/.test(title)));
  });
});

describe('Story facts reach the writers (Story item 5)', () => {
  const story = [
    { id: 'b1', title: 'A client', blurb: 'The accountant asks Mara to find his brother.', at: 1 },
    { id: 'b2', title: 'The flat', blurb: 'Mara searches the brother’s flat.', at: 2 },
  ];
  const bio = { name: 'Mara', look: 'a grey raincoat', personality: 'stubborn' };

  it('writes the facts section from the whole story', async () => {
    const { generateRoleplayStoryFacts } = await import('./roleplay-generator');
    replies.length = 0;
    prompts.length = 0;
    replies.push(
      JSON.stringify({
        who: 'Mara: the lead. The accountant: her client. His brother: missing.',
        where: 'The brother’s flat is above a laundrette.',
        question: 'Where is the accountant’s brother?',
      })
    );
    const facts = await generateRoleplayStoryFacts({
      content: 'pg13',
      bio,
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story,
      previousFacts: 'Who: Mara: the lead.',
    } as never);
    assert.match(facts, /^Who: Mara: the lead\. The accountant: her client\./);
    assert.match(facts, /Open question: Where is the accountant’s brother\?$/);
    assert.match(prompts.at(-1)!, /Facts sheet so far:\nWho: Mara: the lead\./);
    assert.match(prompts.at(-1)!, /1\. A client — The accountant asks Mara/);
  });

  it('gives the scene writer the facts section', async () => {
    const { generateRoleplayScenes } = await import('./roleplay-generator');
    replies.length = 0;
    prompts.length = 0;
    replies.push(scenes(['bent', 'prone', 'oral', 'lap']));
    await generateRoleplayScenes({
      content: 'pg13',
      bio,
      leadSex: 'woman',
      llm: { llmEnabled: true, allowTemplateFallback: false },
      story,
      storyFacts: 'Open question: Where is the accountant’s brother?',
    } as never);
    assert.match(prompts[0]!, /Story facts \(keep to these\):\nOpen question: Where is the accountant’s brother\?/);
  });
});
