import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

const SOURCE = readFileSync(
  join(
    dirname(new URL(import.meta.url).pathname),
    '..',
    '..',
    'components',
    'roleplay',
    'StoryStartOverDialog.tsx'
  ),
  'utf8'
);

describe('StoryStartOverDialog (UI2 S1/S2 reviewer decision)', () => {
  it('renders both destructive answers as DangerAction (red text, never solid) and keeps Cancel ghost', () => {
    assert.match(SOURCE, /<DangerAction\b[^]*?testId="story-start-over-keep"/);
    assert.match(SOURCE, /<DangerAction\b[^]*?testId="story-start-over-new-bible"/);
    assert.doesNotMatch(SOURCE, /variant="(primary|secondary|danger)"/);
    assert.doesNotMatch(SOURCE, /<Button\b[^>]*data-testid="story-start-over-(keep|new-bible)"/);
    assert.match(SOURCE, /<Button\b[^]*?variant="ghost"[^]*?data-testid="story-start-over-cancel"/);
  });
});
