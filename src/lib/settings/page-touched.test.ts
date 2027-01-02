import assert from 'node:assert/strict';
import { it } from 'node:test';

/** What counts as a person on the page (#716), on a stand-in window. */

const listening = new Map<string, (event: object) => void>();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    addEventListener: (type: string, run: (event: object) => void, capture: boolean) =>
      void (capture && listening.set(type, run)),
    removeEventListener: (type: string) => void listening.delete(type),
  },
});
const browserSays = (userActivation: object | undefined) =>
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: userActivation });

for (const type of ['input', 'change', 'click', 'drop', 'paste']) {
  it(`a person's ${type} counts, a script's doesn't`, async () => {
    listening.clear();
    browserSays({ hasBeenActive: false });
    // A page of its own.
    const page = (await import(
      `./page-touched?${type}`
    )) as typeof import('./page-touched');
    assert.equal(page.hasPersonTouchedPage(), false);
    listening.get(type)!({ isTrusted: false });
    assert.equal(page.hasPersonTouchedPage(), false);
    listening.get(type)!({ isTrusted: true });
    assert.equal(page.hasPersonTouchedPage(), true);
    assert.equal(listening.size, 0, 'it stops listening');
  });
}

it('a press or a key the browser knows of counts; so does a browser that can’t tell', async () => {
  const page = await import('./page-touched');
  browserSays({ hasBeenActive: true });
  assert.equal(page.hasPersonTouchedPage(), true);
  browserSays(undefined);
  assert.equal(page.hasPersonTouchedPage(), true);
  browserSays({ hasBeenActive: false });
  assert.equal(page.hasPersonTouchedPage(), false);
});
