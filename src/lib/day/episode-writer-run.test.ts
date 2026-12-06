import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fallbackLines } from '../llm/fallback-tally';
import { countWriterFallback, writeEpisodeScenes } from './episode-writer-run';

const outline = {
  title: 'The Letter',
  logline: 'A letter brings her home.',
  scenes: [1, 2, 3].map(n => ({ heading: 'INT. CAFÉ - DAY', summary: `Beat ${n}`, who: ['Mara'] })),
};

const sceneText = (n: number) =>
  `INT. CAFÉ - DAY\n\nMara reads line ${n}.\n\nMARA\nNot again, number ${n}.\n\nMARA\nFine, ${n}.\n`;

describe('the writer loop: where the LLM gives up, counted (no silent fallbacks)', () => {
  it('counts the editor’s read, the rewrite and the story note that failed, and why', async () => {
    const post = async <T>(body: Record<string, unknown>): Promise<T> => {
      const which = String(body.scene ?? '').match(/line (\d)/)?.[1];
      if (body.step === 'scene') return { text: sceneText(Number(body.index) + 1) } as T;
      if (body.step === 'critique') {
        if (which === '1') throw new Error('The LLM request timed out after 240s');
        return { notes: ['Cut the second line.'] } as T;
      }
      if (body.step === 'revise') {
        if (which === '2') {
          const busy = new Error('The LLM is busy handling other requests.');
          busy.name = 'LlmBusyError';
          throw busy;
        }
        return { text: String(body.scene) } as T;
      }
      if (body.step === 'note') {
        if (which === '3') throw new Error('Failed to load model "x"');
        return { text: `Happened ${which}` } as T;
      }
      throw new Error(`unexpected ${String(body.step)}`);
    };
    const state = await writeEpisodeScenes(
      {
        base: { lead: 'Mara' },
        outline,
        written: [],
        notes: [],
        bible: { people: '', happened: [], open: '' },
        seriesHappened: 0,
        checkScenes: false,
        editScenes: true,
        bestOfTwo: false,
        fallbacks: countWriterFallback([], 'bible', new Error('fetch failed')),
      },
      { post }
    );
    assert.equal(state.written.length, 3, 'every scene still written');
    assert.deepEqual(fallbackLines(state.fallbacks), [
      'The story bible: 1 draft started from the Cast, not the LLM — the LLM could not be reached.',
      'The editor’s read: 1 of 3 scenes skipped, not the LLM — the LLM timed out.',
      'Story notes: 1 of 3 scenes not added to the story bible, not the LLM — the LLM could not load (the GPU was full).',
      'Scene checks: 1 of 2 scenes kept as written (not rewritten for its notes), not the LLM — the LLM was busy with other requests.',
    ]);
  });

  it('says nothing when the LLM answered every step', async () => {
    const post = async <T>(body: Record<string, unknown>): Promise<T> =>
      (body.step === 'scene'
        ? { text: sceneText(Number(body.index) + 1) }
        : { text: 'Happened.' }) as T;
    const state = await writeEpisodeScenes(
      {
        base: {},
        outline,
        written: [],
        notes: [],
        bible: { people: '', happened: [], open: '' },
        seriesHappened: 0,
        checkScenes: false,
        editScenes: false,
        bestOfTwo: false,
      },
      { post }
    );
    assert.deepEqual(fallbackLines(state.fallbacks), []);
  });
});
