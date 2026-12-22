/**
 * #606: a Castcut pack call that failed during a run left only a warning in the server's log. The
 * run says so in What it did: one line, each kind once, only its own calls.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { withRunPackFallbacks } from './run-pack-fallbacks';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const line = (kinds: string) =>
  `Castcut nodes failed during this run for: ${kinds}. The slower way was used instead, so those steps may have taken longer. More in Settings → ComfyUI → Castcut nodes.`;

describe('What it did names the Castcut pack calls that failed (#606)', () => {
  it('nothing failed: nothing said', () => {
    assert.equal(withRunPackFallbacks(['Held: 1 take'], []), null);
  });

  it('one line, first, in Settings’ words; the other notes stay', () => {
    assert.deepEqual(withRunPackFallbacks(['Held: 1 take'], ['face-distance']), [
      line('face match'),
      'Held: 1 take',
    ]);
  });

  it('the same kind again: no change; a new kind: the line names both, still one', () => {
    const once = withRunPackFallbacks([], ['face-distance'])!;
    assert.equal(withRunPackFallbacks(once, ['face-distance']), null);
    assert.deepEqual(withRunPackFallbacks(once, ['face-distance', 'pose']), [
      line('face match, pose'),
    ]);
  });

  it('picked up after a restart (nothing counted yet): the kinds it named stay', () => {
    const before = withRunPackFallbacks([], ['face-distance', 'stage'])!;
    assert.equal(withRunPackFallbacks(before, []), null);
    assert.deepEqual(withRunPackFallbacks(before, ['pose']), [
      line('face match, still copies, pose'),
    ]);
  });

  it('every kind the app records has words, and they fit a note (400 characters)', () => {
    const kinds = [
      'face-distance',
      'face-boxes',
      'face-probe',
      'pose',
      'person-poses',
      'duo-counts',
      'stage',
      'png-text',
    ];
    const [note] = withRunPackFallbacks([], kinds)!;
    for (const kind of kinds.filter(each => each !== 'pose')) assert.ok(!note!.includes(kind), kind);
    assert.ok(note!.length <= 400, `${note!.length}`);
  });
});

describe('whose failed calls they are', () => {
  afterEach(async () => {
    const routes = await import('../castcut/routes-server');
    routes.resetCastcutFallbackCounts();
    routes.forgetCastcutRoutes();
  });

  it('two runs and a page at once: each run gets its own; the process counts them all', async () => {
    const routes = await import('../castcut/routes-server');
    // A pack whose picture reads fail, as ComfyUI answers it.
    const failing = async (input: string) =>
      input.endsWith('/castcut/info')
        ? Response.json({ version: '1.6.0', routes: ['png-text'], analyze: { ops: [] } })
        : Response.json({ error: 'boom' }, { status: 500 });
    const read = () =>
      routes.castcutPngPrompt(
        'http://127.0.0.1:8188',
        { filename: 'a.png', subfolder: '', type: 'output' },
        failing
      );
    const first = new Set<string>();
    const second = new Set<string>();
    await Promise.all([
      routes.collectCastcutFallbacks(first, async () => {
        await read();
        await read();
      }),
      routes.collectCastcutFallbacks(second, async () => {
        await new Promise(done => setTimeout(done, 5));
        routes.recordCastcutFallback('pose');
      }),
      read(),
    ]);
    assert.deepEqual([...first], ['png-text']);
    assert.deepEqual([...second], ['pose']);
    assert.deepEqual(routes.castcutFallbackCounts(), { 'png-text': 3, pose: 1 });
  });

  it('a server run’s work is collected, and handed to its loop', () => {
    const source = readFileSync(path.join(import.meta.dirname, 'run-service-server.ts'), 'utf8');
    assert.match(
      source,
      /collectCastcutFallbacks\(packFallbacks, \(\) =>\s+renderOnServer\([^)]*packFallbacks\)/
    );
    assert.match(source, /packFallbacks: \(\) => packFallbacks,/);
  });
});
