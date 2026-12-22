import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { episodeCastAbout, episodeCastRelation } from './episode-cast';
import { episodeBibleMessages, episodeOutlineMessages } from './episode-writer';
import {
  BIBLE_LEAD_SHARE,
  BIBLE_PEOPLE_MAX,
  BIBLE_PERSON_MIN,
  bibleAfterDraft,
  scriptBibleFromCast,
  withDraftedPeople,
  scriptPeopleFromCast,
  scriptPeopleShortenedNote,
  SCRIPT_BIBLE_TITLE,
  BIBLE_PEOPLE_LABEL,
  draftedPersonName,
  parseBibleDraft,
} from './script-bible';
import { buildSpokenLineMessages } from '../audio/spoken-line';

/** Cast item 1, PR 2: the writers read the Cast's Character. Made-up people only. */

const character = {
  personality: 'Dry, loyal and always late to everything she cares about. Hates being rushed.',
  manner: 'says little, jokes when nervous',
  sampleLines: ['Not now, I am counting.', 'Fine. Fine!', 'Third line never sent.'],
  history:
    'Grew up over a bakery in a small port town; left at seventeen after a fight with her father and never went back.',
  wants: 'To be taken seriously by her older sister.',
  never: 'Lie to a child.',
};

describe('the cast line', () => {
  it('adds a trimmed personality and what they want, within the 320 cap', () => {
    const about = episodeCastAbout(
      {
        id: 'ivo',
        descriptor: 'a tall man in his fifties with a grey beard and a heavy wool coat',
        speech: { manner: 'slow, says less than he knows' },
        bio: { name: 'Ivo', look: 'coat', personality: character.personality },
        characterProfile: { wants: 'To sell the boat before winter.', history: 'Never sent.' },
        props: [{ id: 'p', name: 'brass compass', looks: 'dented' }],
      },
      { id: 'mara', relationships: [{ castId: 'ivo', kind: 'parent' }] }
    );
    assert.match(about, /personality: Dry, loyal and always late to everything she cares about\./);
    assert.match(about, /wants: To sell the boat before winter\./);
    assert.doesNotMatch(about, /Hates being rushed|Never sent/);
    assert.ok(about.length <= 320, String(about.length));
  });

  it("the lead's own description reaches the writer's cast line", () => {
    const messages = episodeOutlineMessages({
      premise: 'A boat is sold.',
      minutes: 5,
      lead: 'Mara',
      cast: [
        { name: 'Mara', sex: 'woman', about: 'a short woman with cropped red hair' },
        { name: 'Ivo', sex: 'man', about: 'her father' },
      ],
    } as Parameters<typeof episodeOutlineMessages>[0]);
    const text = messages.map(message => message.content).join('\n');
    assert.match(text, /Mara \(a woman — a short woman with cropped red hair\)/);
  });

  it('names the relationship with the lead’s pronoun', () => {
    const ivo = { id: 'ivo' };
    assert.equal(
      episodeCastRelation(ivo, {
        id: 'tom',
        traits: { sex: 'man' },
        relationships: [{ castId: 'ivo', kind: 'best-friend' }],
      }),
      'his best friend'
    );
    assert.equal(
      episodeCastRelation(ivo, {
        id: 'rae',
        traits: { sex: 'nonbinary' },
        descriptor: "in his father's coat",
        relationships: [{ castId: 'ivo', kind: 'friend' }],
      }),
      'their friend'
    );
    assert.equal(episodeCastRelation(ivo, { id: 'ivo' }), '');
  });
});

describe('the story bible’s start: the Characters, within the budget', () => {
  it('keeps the lead first, everyone in, and the owner’s trim order', () => {
    const cast = [
      { name: 'Mara', about: 'tall', character },
      ...Array.from({ length: 7 }, (_, i) => ({
        name: `Person${i}`,
        relation: 'her friend',
        character,
      })),
    ];
    const { people, shortened } = scriptPeopleFromCast('Mara', cast);
    const lines = people.split('\n');
    assert.ok(people.length <= BIBLE_PEOPLE_MAX);
    assert.ok(lines[0]!.startsWith('Mara.'));
    assert.ok(lines[0]!.length <= BIBLE_LEAD_SHARE);
    assert.equal(lines.length, 8);
    for (const line of lines.slice(1)) assert.ok(line.length >= BIBLE_PERSON_MIN, line);
    // No sample lines: Suggest a line's only (writer test, 2026-12-15: copied word for word).
    assert.doesNotMatch(people, /Not now, I am counting|Fine\. Fine!|Third line|don’t reuse/);
    // The others lost, in order: history, would never, wants.
    const cut = shortened.find(entry => entry.name === 'Person0')!.cut;
    assert.deepEqual(cut.slice(0, 3), ['history', 'would never', 'wants']);
    assert.match(lines[1]!, /^Person0 — her friend\. Dry, loyal/);
    assert.match(lines[1]!, /Talks: Says little/);
  });

  it('after the history, would never goes before wants (the owner’s order)', () => {
    const tight = {
      personality:
        'Careful, warm with children, short with adults who waste her time; she counts everything twice and keeps lists in her coat pocket, folded small, in pencil, dated and signed. She hums old songs while she works, and nobody has ever heard the end of one of them.',
      manner: 'clipped, dry',
      sampleLines: ['Count it again.'],
      never: 'Raise her voice at a child, whatever happened, whoever asked her to, on any day at all, in any weather, for any reason she could name.',
      wants: 'To keep the shop open through one more winter.',
      history: 'x'.repeat(300),
    };
    const { people, shortened } = scriptPeopleFromCast({ name: 'Mara', character: tight }, []);
    assert.ok(people.length <= BIBLE_LEAD_SHARE, String(people.length));
    assert.doesNotMatch(people, /History:/);
    assert.doesNotMatch(people, /Would never:/);
    assert.match(people, /Wants: To keep the shop open/);
    assert.doesNotMatch(people, /Count it again/);
    assert.deepEqual(shortened[0]!.cut, ['history', 'would never']);
  });

  // Writer test, 2026-12-15: a third person's history crossed the 1,200 cap and the text was cut
  // mid-word ("…across the continen"). Each part fits whole or goes whole; the note names it.
  it('never cuts mid-word: a third person whose history crosses the cap loses it whole', () => {
    // The writer test's own made-up cast (depot premise), as the Script sheet sent it.
    const cast = [
      {
        "name": "Dez",
        "character": {
          "personality": "Clever and disorganised, kind to strangers, terrible at accepting kindness. Hides worry behind jokes.",
          "manner": "fast, sarcastic, trails off when he is hurt",
          "sampleLines": [
            "Car seven, you are a legend, never change.",
            "I had a system. The system was vibes."
          ],
          "history": "Dropped out of engineering when his father left; has worked nights ever since.",
          "wants": "To prove he can hold this job on his own.",
          "never": "Leave a driver stranded."
        }
      },
      {
        "name": "Priya",
        "relation": "his coworker",
        "character": {
          "personality": "Steady, private, quietly proud of keeping everything running.",
          "manner": "calm, deadpan, one word where five would do",
          "sampleLines": [
            "Fixed it.",
            "You owe me eleven coffees. I am counting."
          ],
          "history": "Ran her family’s corner shop for ten years before the depot.",
          "wants": "For someone to notice what she carries.",
          "never": "Ask for credit."
        }
      },
      {
        "name": "Arno",
        "relation": "his parent",
        "character": {
          "personality": "Warm on the surface and slippery underneath; sorry, but not sure for what.",
          "manner": "charming, roundabout, answers questions with stories",
          "sampleLines": [
            "Funny story about that.",
            "You have your mother’s frown, you know."
          ],
          "history": "Left the family when Dez was sixteen and drove long-haul across the continent.",
          "wants": "To be forgiven without having to explain.",
          "never": "Admit he was wrong first."
        }
      }
    ];
    const { people, shortened } = scriptPeopleFromCast('Dez', cast);
    assert.ok(people.length <= BIBLE_PEOPLE_MAX, String(people.length));
    // Every line ends where a part ends: never mid-word.
    for (const line of people.split('\n')) assert.match(line, /[.!?…”]$/, line);
    assert.doesNotMatch(people, /continen(?!t)/);
    const arno = people.split('\n').find(line => line.startsWith('Arno'))!;
    // Arno's history is there whole, or gone whole and named in the note.
    if (arno.includes('History:')) assert.match(arno, /across the continent\.$/);
    else assert.ok(shortened.find(entry => entry.name === 'Arno')?.cut.includes('history'));
    // Whatever the third person's history, the same holds at every length.
    for (let extra = 0; extra <= 420; extra += 3) {
      const history = `${'Drove long-haul for years '.repeat(20).slice(0, 60 + extra).trim()}.`;
      const longer = cast.map(member =>
        member.name === 'Arno' ? { ...member, character: { ...member.character, history } } : member
      );
      const out = scriptPeopleFromCast('Dez', longer);
      assert.ok(out.people.length <= BIBLE_PEOPLE_MAX, `${extra}: ${out.people.length}`);
      const line = out.people.split('\n').find(entry => entry.startsWith('Arno'))!;
      assert.match(line, /[.!?…”]$/, `${extra}: ${line.slice(-30)}`);
      if (line.includes('History:')) assert.ok(line.endsWith(`History: ${history}`), String(extra));
      else assert.ok(out.shortened.find(entry => entry.name === 'Arno')?.cut.includes('history'));
    }
  });

  it('cuts history first: with a little too little room, only the history goes', () => {
    const full = scriptPeopleFromCast({ name: 'Mara', character }, []).people;
    const { people, shortened } = scriptPeopleFromCast({ name: 'Mara', character }, [
      { name: 'Ivo', relation: 'her father', character },
    ]);
    assert.equal(people.split('\n')[0], full);
    const ivo = shortened.find(entry => entry.name === 'Ivo');
    // Ivo had more than the lead's share left over: nothing was cut.
    assert.equal(ivo, undefined);
    const tight = scriptPeopleFromCast(
      'Mara',
      Array.from({ length: 4 }, (_, i) => ({ name: `P${i}`, character }))
    );
    for (const entry of tight.shortened) assert.equal(entry.cut[0], 'history');
    assert.match(tight.people, /Would never: Lie to a child\./);
    assert.doesNotMatch(tight.people, /History:/);
  });

  it('with a very large cast, the people furthest down keep their name and relation; nobody goes', () => {
    const cast = Array.from({ length: 30 }, (_, i) => ({
      name: `Person${i}`,
      relation: 'her coworker',
      character,
    }));
    const { people } = scriptPeopleFromCast('Mara', cast);
    assert.ok(people.length <= BIBLE_PEOPLE_MAX);
    for (const person of cast) assert.ok(people.includes(person.name), person.name);
    assert.match(people, /\nPerson29 — her coworker$/);
  });

  it('a Cast without a Character starts as before', () => {
    assert.equal(
      scriptBibleFromCast('Mara', [{ name: 'Jonah', about: 'her brother' }]).people,
      'Mara\nJonah — her brother'
    );
    assert.deepEqual(scriptPeopleFromCast('Mara', [{ name: 'Jonah', about: 'x' }]).shortened, []);
  });

  it('the script says when its copy was shortened, and that the Cast is unchanged', () => {
    assert.equal(scriptPeopleShortenedNote([]), '');
    assert.equal(
      scriptPeopleShortenedNote([{ name: 'Ivo', cut: ['history', 'wants'] }]),
      'To fit, this script’s Story bible holds less about Ivo (history, wants). Their Cast page is unchanged.'
    );
    assert.equal(
      scriptPeopleShortenedNote([
        { name: 'Ana', cut: ['history', 'wants'] },
        { name: 'Ben', cut: ['how they talk'] },
      ]),
      'To fit, this script’s Story bible holds less about Ana (history, wants) and Ben (how they talk). Their Cast pages are unchanged.'
    );
    assert.equal(
      scriptPeopleShortenedNote([
        { name: 'Ana', cut: ['history'] },
        { name: 'Ben', cut: ['wants'] },
        { name: 'Cy', cut: ['about'] },
      ]),
      'To fit, this script’s Story bible holds less about Ana (history), Ben (wants) and Cy (about). Their Cast pages are unchanged.'
    );
  });

  // Review 2026-12-16: the note names the panel and the field by the words on screen, from the same
  // constants ScriptBibleFields shows; renaming either on screen changes the note with it.
  it('the note names the Story bible and its people field by the labels on screen', () => {
    const fields = readFileSync(
      new URL('../../components/day-planner/ScriptBibleFields.tsx', import.meta.url),
      'utf8'
    );
    assert.equal(SCRIPT_BIBLE_TITLE, 'Story bible');
    assert.equal(BIBLE_PEOPLE_LABEL, 'The people');
    assert.match(fields, /\{SCRIPT_BIBLE_TITLE\} — \{SCRIPT_BIBLE_TITLE_HINT\}/);
    assert.match(fields, /\{BIBLE_PEOPLE_LABEL\} — \{BIBLE_PEOPLE_LABEL_HINT\}/);
    assert.doesNotMatch(fields, />\s*(Story bible|The people) —/, 'no second copy of either label');
    const note = scriptPeopleShortenedNote([{ name: 'Ivo', cut: ['history'] }], 1, ['Sara']);
    assert.ok(note.includes(`this script’s ${SCRIPT_BIBLE_TITLE} holds less`));
    assert.ok(note.includes(`shorten “${BIBLE_PEOPLE_LABEL}” in the ${SCRIPT_BIBLE_TITLE}.`));
    assert.doesNotMatch(note, /\d,\d{3}|characters/, 'no character count on screen');
  });
});

describe('the bible after the LLM’s draft', () => {
  const start = { people: 'Mara. Dry.\nIvo — her father. Slow.', happened: [], open: '' };
  const castNames = ['Mara', 'Ivo'];

  it('keeps the Cast’s lines and adds only people who are not Cast', () => {
    const { bible, failed } = bibleAfterDraft({
      start,
      series: false,
      castNames,
      draft: {
        people: 'Mara: a baker who wants out.\nIvo talks a lot.\nThe buyer — polite, in a hurry.',
        open: 'Will the boat sell?',
      },
      failed: null,
    });
    assert.equal(bible.people, `${start.people}\nThe buyer — polite, in a hurry.`);
    assert.equal(bible.open, 'Will the boat sell?');
    assert.equal(failed, null);
  });

  it('a draft that adds no one but answers is not counted as a failure; an empty one is', () => {
    const none = bibleAfterDraft({
      start,
      series: false,
      castNames,
      draft: { people: 'none', open: 'Will the boat sell?' },
      failed: null,
    });
    assert.equal(none.bible.people, start.people);
    assert.equal(none.failed, null);
    const empty = bibleAfterDraft({ start, series: false, castNames, draft: null, failed: null });
    assert.equal(empty.bible.people, start.people);
    assert.ok(empty.failed instanceof Error);
    const error = new Error('502');
    assert.equal(
      bibleAfterDraft({ start, series: false, castNames, draft: null, failed: error }).failed,
      error
    );
  });

  it('adds whole lines only, and counts and names the ones that do not fit', () => {
    const castPeople = 'Mara. ' + 'x'.repeat(1100);
    const drafted = withDraftedPeople(
      castPeople,
      ['Mara'],
      'The buyer — polite.\nThe harbour master — ' + 'y'.repeat(200) + '\nA child — curious.'
    );
    // Room for the short lines; the long one is left out whole, not cut mid-sentence.
    assert.equal(drafted.people, `${castPeople}\nThe buyer — polite.\nA child — curious.`);
    assert.equal(drafted.added, 2);
    assert.equal(drafted.left, 1);
    assert.ok(drafted.people.length <= BIBLE_PEOPLE_MAX);
    assert.doesNotMatch(drafted.people, /harbour/);
    const after = bibleAfterDraft({
      start: { people: castPeople, happened: [], open: '' },
      series: false,
      castNames: ['Mara'],
      draft: { people: 'The harbour master — ' + 'y'.repeat(200), open: 'Sold?' },
      failed: null,
    });
    assert.equal(after.left, 1);
    assert.deepEqual(after.leftNames, ['The harbour master']);
    assert.equal(
      scriptPeopleShortenedNote([{ name: 'Ivo', cut: ['history'] }], after.left, after.leftNames),
      'To fit, this script’s Story bible holds less about Ivo (history). Their Cast page is unchanged. The writer suggested 1 more person, but the Story bible had no room: The harbour master. To add them, shorten “The people” in the Story bible.'
    );
    assert.equal(
      scriptPeopleShortenedNote([], 2, ['Mr. Andersson', 'Sara']),
      'The writer suggested 2 more people, but the Story bible had no room: Mr. Andersson, Sara. To add them, shorten “The people” in the Story bible.'
    );
    assert.equal(
      scriptPeopleShortenedNote([], 2, ['Mr. Andersson'], 1),
      'The writer suggested 2 more people, but the Story bible had no room: Mr. Andersson and 1 more. To add them, shorten “The people” in the Story bible.'
    );
  });

  // Writer test review (2026-12-16): only 4 of the 15 people the writer added fit, and the note
  // gave a count only. Nobody is dropped by the 1,200 budget without being named, with a count.
  it('names each of the writer’s people left out, from the lines the writer test got back', () => {
    for (const [line, name] of [
      ['- Mr. Andersson (an old man — a regular customer; talks: softly)', 'Mr. Andersson'],
      ['* Mrs. Henderson (an elderly woman – a regular customer)', 'Mrs. Henderson'],
      ['- Driver Harry - A veteran cabbie in his fifties', 'Driver Harry'],
      ['- Marlene (A woman in her late fifties - a regular)', 'Marlene'],
      ['**Sam**: a neighbour, nosy', 'Sam'],
      ['3. Old Ruth, the keeper', 'Old Ruth'],
      ['- ', ''],
    ] as const) {
      assert.equal(draftedPersonName(line), name, line);
    }
    const castPeople = 'Mara. ' + 'x'.repeat(900);
    const lines = Array.from(
      { length: 5 },
      (_, i) => `- Person ${i + 1} (a regular — ${'z'.repeat(90)})`
    );
    const after = bibleAfterDraft({
      start: { people: castPeople, happened: [], open: '' },
      series: false,
      castNames: ['Mara'],
      draft: { people: lines.join('\n'), open: '' },
      failed: null,
    });
    assert.ok(after.bible.people.length <= BIBLE_PEOPLE_MAX);
    assert.equal(after.left + after.bible.people.split('\n').length - 1, 5, 'everyone kept or counted');
    assert.equal(after.leftNames.length, after.left);
    const note = scriptPeopleShortenedNote([], after.left, after.leftNames);
    for (const name of after.leftNames) assert.ok(note.includes(name), name);
    assert.match(note, new RegExp(`The writer suggested ${after.left} more people, but the Story bible had no room: `));
  });

  // Review 2026-12-16, draftedPersonName edge cases, one each.
  it('a name: an en or em dash splits with or without spaces; a hyphen only with spaces', () => {
    assert.equal(draftedPersonName('Sara—her neighbour'), 'Sara');
    assert.equal(draftedPersonName('Sara–her neighbour'), 'Sara');
    assert.equal(draftedPersonName('Mary-Jane, the cook'), 'Mary-Jane');
    assert.equal(draftedPersonName('Mary-Jane - the cook'), 'Mary-Jane');
  });

  it('a name: a long line with no separator gives its first 5 words and “…”', () => {
    assert.equal(
      draftedPersonName('A tall quiet fisherman who never speaks to anyone at the harbour'),
      'A tall quiet fisherman who…'
    );
    assert.equal(draftedPersonName('The old harbour master Jonas'), 'The old harbour master Jonas');
  });

  it('a heading line is not a person: not kept, not counted as added or left out', () => {
    const full = 'Mara. ' + 'x'.repeat(1192);
    const drafted = withDraftedPeople(full, ['Mara'], 'People:\n**Others:**\n- Sam: a neighbour');
    assert.equal(drafted.added, 0);
    assert.equal(drafted.left, 1);
    assert.deepEqual(drafted.leftNames, ['Sam']);
    const roomy = withDraftedPeople('Mara.', ['Mara'], 'People:\n**Others:**\n- Sam: a neighbour');
    assert.equal(roomy.people, 'Mara.\n- Sam: a neighbour');
    assert.equal(roomy.added, 1);
  });

  it('someone whose name begins like a Cast member’s, or who is told by them, is not dropped', () => {
    const lines = [
      'Anaïs — runs the kiosk.',
      'Ana-Lucia — a cousin.',
      'Anabel — a nurse.',
      'Ana’s mother — worries.',
      "Ana's brother — owes money.",
    ];
    const drafted = withDraftedPeople('Ana — the lead.', ['Ana'], lines.join('\n'));
    assert.equal(drafted.people, ['Ana — the lead.', ...lines].join('\n'));
    assert.equal(drafted.added, 5);
    // The Cast's own, however the draft writes them, are still left out.
    for (const own of ['Ana — bold.', '- **Ana**: bold.', 'ANA (the lead)', 'Ana']) {
      assert.equal(withDraftedPeople('Ana — the lead.', ['Ana'], own).added, 0, own);
    }
  });

  it('a line that gives no name is still counted, shown as “and N more”', () => {
    const full = 'Mara. ' + 'x'.repeat(1192);
    const drafted = withDraftedPeople(full, ['Mara'], '- Sara: a cook\n- (a stranger)');
    assert.equal(drafted.left, 2);
    assert.deepEqual(drafted.leftNames, ['Sara']);
    assert.equal(drafted.leftUnnamed, 1);
    assert.match(
      scriptPeopleShortenedNote([], drafted.left, drafted.leftNames, drafted.leftUnnamed),
      /suggested 2 more people, but the Story bible had no room: Sara and 1 more\./
    );
  });

  it('a name given twice is listed once', () => {
    const full = 'Mara. ' + 'x'.repeat(1192);
    const drafted = withDraftedPeople(full, ['Mara'], '- Sara: a cook\n- Sara (again)\n- Tom: a boy');
    assert.equal(drafted.left, 3);
    assert.deepEqual(drafted.leftNames, ['Sara', 'Tom']);
  });

  it('a series’ next episode: its people fitted whole line by whole line, and whoever is left out named', () => {
    const long = Array.from({ length: 8 }, (_, i) => `Person ${i + 1} — ${'w'.repeat(200)}`).join('\n');
    // The draft is read past 1,200 (it was cut there, mid-line, and the last people were lost).
    const parsed = parseBibleDraft(`PEOPLE:\n${long}\nUNRESOLVED: x`)!;
    assert.equal(parsed.people, long);
    const after = bibleAfterDraft({
      start: { people: 'Before.', happened: [], open: '' },
      series: true,
      castNames: [],
      draft: parsed,
      failed: null,
    });
    const kept = after.bible.people.split('\n');
    assert.ok(after.bible.people.length <= BIBLE_PEOPLE_MAX);
    for (const line of kept) assert.match(line, /^Person \d — w{200}$/, 'whole lines only');
    assert.equal(kept.length + after.left, 8);
    assert.deepEqual(after.leftNames, Array.from({ length: after.left }, (_, i) => `Person ${kept.length + i + 1}`));
    assert.match(scriptPeopleShortenedNote([], after.left, after.leftNames), /Person 8/);
  });

  it('a draft that only repeats the Cast and leaves UNRESOLVED empty is not an answer', () => {
    const only = bibleAfterDraft({
      start,
      series: false,
      castNames,
      draft: { people: 'Mara: a baker.\nIvo talks a lot.', open: '' },
      failed: null,
    });
    assert.equal(only.bible.people, start.people);
    assert.ok(only.failed instanceof Error);
    // "none" is an answer; so is a line added, or UNRESOLVED filled.
    for (const draft of [
      { people: 'none', open: '' },
      { people: 'The buyer — polite.', open: '' },
      { people: 'Mara: a baker.', open: 'Will the boat sell?' },
    ]) {
      assert.equal(
        bibleAfterDraft({ start, series: false, castNames, draft, failed: null }).failed,
        null,
        JSON.stringify(draft)
      );
    }
  });

  it('a series keeps today’s behaviour: the draft’s people replace the episode before’s', () => {
    const { bible, failed } = bibleAfterDraft({
      start,
      series: true,
      castNames,
      draft: { people: 'Mara: older now.', open: '' },
      failed: null,
    });
    assert.equal(bible.people, 'Mara: older now.');
    assert.equal(failed, null);
    assert.ok(
      bibleAfterDraft({ start, series: true, castNames, draft: { open: 'x' }, failed: null })
        .failed instanceof Error
    );
  });

  it('the draft prompt is told to keep the Cast’s people and add only others (not in a series)', () => {
    const outline = { title: 'The boat', logline: 'A boat is sold.', scenes: [] };
    const asked = episodeBibleMessages({
      outline,
      lead: 'Mara',
      cast: [],
      castPeople: start.people,
    } as unknown as Parameters<typeof episodeBibleMessages>[0]);
    assert.match(asked[0]!.content, /NOT in "The Cast’s people"/);
    assert.match(asked[1]!.content, /The Cast’s people \(fixed[^)]*\):\nMara\. Dry\./);
    const series = episodeBibleMessages({
      outline,
      lead: 'Mara',
      cast: [],
      castPeople: start.people,
      before: 'The people:\nMara',
    } as unknown as Parameters<typeof episodeBibleMessages>[0]);
    assert.doesNotMatch(series.map(m => m.content).join('\n'), /The Cast’s people/);
  });
});

describe('Suggest a line reads how they talk', () => {
  it('adds the manner and at most two lines, marked as how they sound', () => {
    const messages = buildSpokenLineMessages({
      scene: 'She counts the till.',
      manner: 'says little',
      sampleLines: ['Not now.', 'Fine.', 'Never sent.'],
    });
    const user = messages[1]!.content;
    assert.match(user, /How they talk: says little/);
    assert.match(user, /How they sound — don’t reuse these words: “Not now\.” \/ “Fine\.”/);
    assert.doesNotMatch(user, /Never sent/);
  });
});
