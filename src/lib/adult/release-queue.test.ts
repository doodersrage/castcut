/** The asks for a release run one at a time, each in its turn. */
import assert from 'node:assert/strict';
import { it } from 'node:test';

import { MODES, setUpExits, userOf } from './copies-of-held-harness';

setUpExits();

for (const mode of MODES) {
  it(`an ask that comes as the last one ends (${mode})`, async () => {
    const owner = userOf(mode).userId ?? '';
    const { adultReleasesIdle, queueAdultReleases } = await import('./adult-release-server');
    const looked = new Set<string>();
    /** An ask for a take that isn't there: it says when it is looked at. */
    const ask = (id: string) => ({
      id,
      entryId: id,
      get files() {
        looked.add(id);
        return [];
      },
    });
    // Each a step further from the start of the one before it.
    for (let steps = 0; steps < 40; steps += 1) {
      queueAdultReleases(owner, [ask(`first-${steps}`)]);
      for (let step = 0; step < steps; step += 1) await null;
      queueAdultReleases(owner, [ask(`then-${steps}`)]);
      await adultReleasesIdle();
      assert.equal(looked.has(`then-${steps}`), true, `${steps} steps after it`);
    }
  });
}
