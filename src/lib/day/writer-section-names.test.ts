/**
 * The writer's section names are words the local LLM is told and then read back (the glossary,
 * app-wide item 6). Renaming Cast's bible to "Character bible" in the app must not reach them:
 * changing them changes what the writer is asked, and the parsers read PEOPLE / HAPPENED /
 * UNRESOLVED back by name. Change them only with before/after writer samples, and then here.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  episodeBibleMessages,
  episodeSceneMessages,
  episodeStoryNoteMessages,
  type EpisodeOutline,
} from './episode-writer';
import { WRITER_FALLBACK_STEPS } from './episode-writer-run';
import { parseBibleDraft, parseSceneNote, scriptBibleForPrompt } from './script-bible';

const outline: EpisodeOutline = {
  title: 'Night Shift',
  logline: 'A nurse finds a letter.',
  scenes: [
    { heading: 'INT. WARD - NIGHT', summary: 'She finds it.', who: ['Mara'] },
    { heading: 'INT. CAR - DAWN', summary: 'She reads it.', who: ['Mara'] },
  ],
};

const text = (messages: ReadonlyArray<{ content: string }>) =>
  messages.map(message => message.content).join('\n');

describe("the writer's section names stay as the LLM knows them", () => {
  it('a scene is told the story bible by that name', () => {
    const prompt = text(
      episodeSceneMessages({ outline, index: 1, lead: 'Mara', cast: [], bible: 'The people:\nMara' })
    );
    assert.ok(
      prompt.includes(
        'The story bible — keep it true; each person sounds like themselves, and threads left open are\n'
      )
    );
    const noBible = text(
      episodeSceneMessages({ outline, index: 1, lead: 'Mara', cast: [], story: 'She found it.' })
    );
    assert.ok(noBible.includes('The story so far — keep it true:\n'));
  });

  it('the bible draft: PEOPLE and UNRESOLVED, the bible so far', () => {
    const prompt = text(
      episodeBibleMessages({ outline, lead: 'Mara', cast: [], before: 'Mara: a nurse.' })
    );
    assert.ok(prompt.includes('You keep a script’s story bible. Write two short sections and nothing else.\n'));
    assert.ok(prompt.includes('PEOPLE: one line for each person in the episode'));
    assert.ok(prompt.includes('UNRESOLVED: the open threads as the episode begins'));
    assert.ok(prompt.includes('The bible so far (the episodes before) — keep who they are and how they talk:\n'));
    assert.deepEqual(parseBibleDraft('PEOPLE: Mara, a nurse.\nUNRESOLVED: Who wrote it?'), {
      people: 'Mara, a nurse.',
      open: 'Who wrote it?',
    });
  });

  it("a scene's note: HAPPENED and UNRESOLVED", () => {
    const prompt = text(episodeStoryNoteMessages({ scene: 'MARA\nWho sent this?', bible: true }));
    assert.ok(prompt.includes('You keep a script’s story bible. From the scene below, write two short sections and nothing else.\n'));
    assert.ok(prompt.includes('HAPPENED: one to three short plain sentences'));
    assert.ok(prompt.includes('UNRESOLVED: the open threads after this scene'));
    assert.deepEqual(parseSceneNote('HAPPENED: She found a letter.\nUNRESOLVED: Who sent it?'), {
      happened: 'She found a letter.',
      open: 'Who sent it?',
    });
  });

  it('the bible as a prompt reads it: The people, What has happened, Unresolved', () => {
    assert.equal(
      scriptBibleForPrompt({ people: 'Mara, a nurse.', happened: ['She found a letter.'], open: 'Who sent it?' }),
      'The people:\nMara, a nurse.\n\nWhat has happened:\n- She found a letter.\n\nUnresolved:\nWho sent it?'
    );
  });

  it("the run's fallback lines name the story bible", () => {
    assert.deepEqual(WRITER_FALLBACK_STEPS.note, ['Story notes', 'not added to the story bible', 'scene']);
    assert.deepEqual(WRITER_FALLBACK_STEPS.bible, ['The story bible', 'started from the Cast', 'draft']);
  });
});
