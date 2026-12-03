import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BIBLE_PROMPT_MAX,
  nextEpisodeBible,
  normalizeScriptBible,
  parseBibleDraft,
  parseSceneNote,
  scriptBibleForPrompt,
  scriptBibleFromCast,
  withSceneNote,
} from './script-bible';
import { createScript, normalizeSavedScript, readScriptArchive, scriptArchiveText } from './scene-scripts';

/** A script's story bible (Script brief item 1, 2026-12-03). */
const bible = {
  people: 'Mara — runs the bakery, dry, short sentences.\nJonah — her brother, talks too much when nervous.',
  happened: ['Jonah turned up at closing time.', 'Mara let him stay the night.'],
  open: 'Why did Jonah leave?\nThe buyer comes tomorrow.',
};

describe('the story bible as a scene reads it', () => {
  it('whole when it fits', () => {
    const text = scriptBibleForPrompt(bible);
    assert.match(text, /^The people:\nMara/);
    assert.match(text, /What has happened:\n- Jonah turned up at closing time\.\n- Mara let him stay/);
    assert.match(text, /Unresolved:\nWhy did Jonah leave\?/);
  });

  it('too long: the oldest of what has happened goes first, then the unresolved, the people last', () => {
    const long = { ...bible, happened: Array.from({ length: 40 }, (_, i) => `Scene ${i + 1}: ${'x'.repeat(80)}.`) };
    const text = scriptBibleForPrompt(long, 1200);
    assert.ok(text.length <= 1200);
    assert.doesNotMatch(text, /Scene 1:/);
    assert.match(text, /Scene 40:/);
    assert.match(text, /Why did Jonah leave/);
    assert.match(text, /Jonah — her brother/);
    // Tighter still: what is unresolved is cut before the people are.
    const tight = scriptBibleForPrompt({ ...bible, happened: [], open: 'q'.repeat(500) }, 300);
    assert.match(tight, /Jonah — her brother/);
    assert.ok(tight.length <= 300);
    assert.equal(BIBLE_PROMPT_MAX, 2400);
  });
});

describe('the writer’s replies, read', () => {
  it('a draft in sections — with the local model’s markdown — or plain', () => {
    assert.deepEqual(parseBibleDraft('**PEOPLE:**\n- Mara: dry.\n- Jonah: chatty.\n\n**UNRESOLVED:**\n- Why did he leave?'), {
      people: '- Mara: dry.\n- Jonah: chatty.',
      open: '- Why did he leave?',
    });
    assert.deepEqual(parseBibleDraft('Mara is dry.'), { people: 'Mara is dry.', open: '' });
    assert.equal(parseBibleDraft(''), null);
  });
  it("a scene's note: its bullets one entry of sentences, what is unresolved now", () => {
    assert.deepEqual(parseSceneNote('HAPPENED:\n- Jonah has been on a farm\n- Mara saw his hands.\nUNRESOLVED:\nWhy he left.'), {
      happened: 'Jonah has been on a farm. Mara saw his hands.',
      open: 'Why he left.',
    });
    // The note as before (no sections): what happened; unresolved left as it was.
    assert.deepEqual(parseSceneNote('She agreed to sell.'), { happened: 'She agreed to sell.' });
    assert.deepEqual(withSceneNote(bible, { happened: 'She agreed to sell.' }).happened.at(-1), 'She agreed to sell.');
    assert.equal(withSceneNote(bible, { happened: 'x' }).open, bible.open);
    assert.equal(withSceneNote(bible, { happened: 'x', open: '' }).open, '');
  });
});

describe('a bible down a series, and with the script', () => {
  it('the next episode starts from it: its people, its open threads, the episode in one line', () => {
    const next = nextEpisodeBible(bible, { name: 'Closing Time', summary: 'Jonah came back; Mara kept the bakery.' })!;
    assert.equal(next.people, bible.people);
    assert.equal(next.open, bible.open);
    assert.deepEqual(next.happened, ['In “Closing Time”: Jonah came back; Mara kept the bakery.']);
    // And the one after keeps both episodes, each a line — the first not repeated in the second.
    const after = nextEpisodeBible({ ...next, happened: [...next.happened, 'A scene of episode 2.'] }, { name: 'Ep 2' })!;
    assert.deepEqual(after.happened, [
      'In “Closing Time”: Jonah came back; Mara kept the bakery.',
      'In “Ep 2”: A scene of episode 2.',
    ]);
    assert.equal(nextEpisodeBible(undefined, { name: 'x' }), undefined);
  });
  it('with the LLM off: the people from the Cast', () => {
    assert.equal(scriptBibleFromCast('Mara', [{ name: 'Jonah', about: 'her brother' }]).people, 'Mara\nJonah — her brother');
  });
  it('kept with the script, read back, and in its archive file', () => {
    const script = createScript({ castId: 'mara', source: 'INT. BAKERY - NIGHT\n\nShe waits.\n', bible, now: 1, id: 's1' })!;
    assert.deepEqual(script.bible, bible);
    assert.deepEqual(normalizeSavedScript(JSON.parse(JSON.stringify(script)))?.bible, bible);
    assert.deepEqual(readScriptArchive(scriptArchiveText(script), 'mara', 5)?.bible, bible);
    // A script from before bibles: none, and a broken one dropped.
    const { bible: _none, ...old } = script;
    assert.equal(normalizeSavedScript(old)?.bible, undefined);
    assert.equal(normalizeScriptBible({ people: 3, happened: 'x' }), undefined);
  });
});
