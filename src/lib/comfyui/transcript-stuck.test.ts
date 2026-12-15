import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('a Whisper stuck on one word is not what a clip said (#376)', () => {
  it('reads "people people people …" as stuck', async () => {
    const { transcriptLooksStuck } = await import('./comfy-utility-graph-server');
    assert.equal(transcriptLooksStuck(Array(400).fill('people').join(' ')), true);
    assert.equal(transcriptLooksStuck(`${Array(30).fill('people').join(' ')} the end`), true);
  });

  it('keeps real lines, sounds and short repeats', async () => {
    const { transcriptLooksStuck } = await import('./comfy-utility-graph-server');
    for (const said of [
      'I love you. I love you.',
      'Hahaha',
      'Heh, heh, heh.',
      'Mm-hmm.',
      '',
      'I honestly, uh...',
      'You always say that, and every single time you say it I believe you again for a while.',
    ]) {
      assert.equal(transcriptLooksStuck(said), false, said);
    }
  });
});
