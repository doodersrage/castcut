import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RETIRED_WORDS } from './retired-words';
import { STUDIO_EXTRAS_FIELD_LABELS } from './studio-extras-labels';

describe('the studio-extras field labels (#411)', () => {
  it('use no retired word', () => {
    for (const [field, label] of Object.entries(STUDIO_EXTRAS_FIELD_LABELS)) {
      for (const { pattern, use } of RETIRED_WORDS) {
        assert.doesNotMatch(label, pattern, `${field}: "${label}" — use ${use}`);
      }
    }
  });
});
