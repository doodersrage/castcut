/**
 * What "Update bible" hands back (#646): every line of every field, and a field nobody edited
 * exactly as it was stored. The real editor, rendered on the server; its button is pressed as is.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { RoleplayBio } from '../lib/story/roleplay';

const buttons = new Map<string, () => void>();
mock.module('./ui/Button', {
  namedExports: {
    Button: ({ children, onClick }: { children: string; onClick: () => void }) => {
      buttons.set(children, onClick);
      return null;
    },
  },
});

let Editor: typeof import('./RoleplayBibleEditor').default;
before(async () => {
  Editor = (await import('./RoleplayBibleEditor')).default;
});

function update(initial: RoleplayBio): RoleplayBio | undefined {
  let applied: RoleplayBio | undefined;
  renderToString(
    createElement(Editor, {
      initial,
      applyLabel: 'Update bible',
      onApply: (bio: RoleplayBio) => {
        applied = bio;
      },
    })
  );
  buttons.get('Update bible')?.();
  return applied;
}

describe('Update bible', () => {
  const plain = { name: 'Mara', look: 'a coat', personality: 'dry', catchphrase: 'notes first' };
  for (const field of ['look', 'personality', 'catchphrase'] as const) {
    it(`keeps every line of the ${field}`, () => {
      const stored = { ...plain, [field]: 'First line.\n\nSecond paragraph.\nThird: line.' };
      assert.deepEqual(update(stored), stored);
    });
  }
  it('hands back untouched fields exactly as stored, long ones and their spaces too', () => {
    const stored = {
      name: 'Mara',
      look: ` a coat\r\n${'and a hat, '.repeat(100)}`,
      personality: 'Look: at me.\nName: none.\n',
      catchphrase: 'notes first ',
    };
    assert.deepEqual(update(stored), stored);
  });
});
