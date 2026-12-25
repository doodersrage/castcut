/**
 * #606: a Castcut pack call that failed during a run left only a warning in the server's log. The
 * run says so in What it did: one line, counted by kind, only its own calls.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { runPackFallbacksSaid, withRunPackFallbacks } from './run-pack-fallbacks';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const line = (kinds: string) =>
  `Castcut nodes failed during this run: ${kinds}. The app tried the slower way each time, so those steps may have taken longer. Check the nodes in Settings → ComfyUI → Castcut nodes.`;
const none = new Map<string, number>();
const failed = (counts: Record<string, number>) => new Map(Object.entries(counts));
const HELD = 'Held: 1 take the run let through stayed held.';

describe('What it did counts the Castcut pack calls that failed (#606)', () => {
  it('nothing failed: nothing said', () => {
    assert.equal(withRunPackFallbacks([HELD], none, none), null);
  });

  it('one line, first, in Settings’ words: two failures of a kind show ×2', () => {
    assert.deepEqual(
      withRunPackFallbacks([HELD], none, failed({ 'face-distance': 2, pose: 1 })),
      [line('face match ×2, pose ×1'), HELD]
    );
  });

  it('asked again with no new failure: no change', () => {
    const now = failed({ 'face-distance': 2 });
    const notes = withRunPackFallbacks([], none, now)!;
    assert.equal(withRunPackFallbacks(notes, none, now), null);
    assert.equal(withRunPackFallbacks(notes, none, now), null);
  });

  it('a run picked up again adds to what its line said, once', () => {
    const saved = [line('face match ×12, still copies ×1')];
    const before = runPackFallbacksSaid(saved);
    assert.deepEqual([...before], [
      ['face match', 12],
      ['still copies', 1],
    ]);
    assert.equal(withRunPackFallbacks(saved, before, none), null, 'nothing failed since');
    const once = withRunPackFallbacks(saved, before, failed({ 'face-distance': 2, pose: 1 }))!;
    assert.deepEqual(once, [line('face match ×14, still copies ×1, pose ×1')]);
    assert.equal(
      withRunPackFallbacks(once, before, failed({ 'face-distance': 2, pose: 1 })),
      null,
      'not added twice'
    );
  });

  it('changed where it stands: a note above it stays above', () => {
    const notes = [HELD, line('pose ×1'), 'Another note.'];
    assert.deepEqual(withRunPackFallbacks(notes, none, failed({ pose: 2 })), [
      HELD,
      line('pose ×2'),
      'Another note.',
    ]);
  });

  it('every kind the app records has words; all eight, two digits each, fit a note (400)', () => {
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
    const all = failed(Object.fromEntries(kinds.map(kind => [kind, 99])));
    const notes = withRunPackFallbacks([], none, all)!;
    for (const kind of kinds.filter(each => each !== 'pose')) {
      assert.ok(!notes[0]!.includes(kind), kind);
    }
    assert.ok(notes[0]!.length <= 400, `${notes[0]!.length}`);
    assert.equal(runPackFallbacksSaid(notes).size, 8, 'and are read back');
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
    const first = new Map<string, number>();
    const second = new Map<string, number>();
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
    assert.deepEqual([...first], [['png-text', 2]]);
    assert.deepEqual([...second], [['pose', 1]]);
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
