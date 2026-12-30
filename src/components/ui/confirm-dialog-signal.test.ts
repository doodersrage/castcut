import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { confirmAction } from './ConfirmDialog';

const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
afterEach(() => {
  if (before) Object.defineProperty(globalThis, 'document', before);
  else delete (globalThis as { document?: unknown }).document;
});

describe('confirmAction', () => {
  it('answers no, without a dialog, when what it asks about is already gone', async () => {
    let dialogs = 0;
    const open = () => {
      dialogs += 1;
      throw new Error('a dialog was opened');
    };
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { createElement: open, body: { appendChild: open } },
    });
    assert.equal(await confirmAction({ title: 'Go on?', signal: AbortSignal.abort() }), false);
    assert.equal(dialogs, 0);
  });
});
