/**
 * Two takes (the owner's rule, 2026-12-14): a pair's take is held in the adult register while the
 * run checks it (run-clip-adult-server.ts serverTakeHold). The shared check every file-read route
 * goes through (adult-seal-server.ts adultFileVerdict) then treats the second take of a pair as
 * pending before its adult check — its owner only, never another account — withheld for everyone
 * by its gate, and let go once it passed.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

import { closeStudioDb } from '../sqlite/studio-db';
import { adultFileKey } from '../gallery/adult-check';
import { adultHeldIndexForUser, resetAdultHeldRegisterCache } from '../sqlite/adult-held';

const file = { filename: 'job-2.png', subfolder: '', type: 'output' };
const view = `/api/comfyui/view?filename=${file.filename}&subfolder=&type=output`;
const take = { promptId: 'job-2', imageUrl: view };
const passed = { promptId: 'job-2', imageUrls: [view] };

describe('a pair’s second take before its adult check (the shared held check)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-run-take-hold-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(() => {
    closeStudioDb();
    resetAdultHeldRegisterCache();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('pending: its owner only; withheld: nobody; passed: let go', async () => {
    const { serverTakeHold } = await import('./run-clip-adult-server');
    const { adultFileChecksActive, adultFileVerdict } = await import(
      '../gallery/adult-seal-server'
    );
    const verdict = (userId: string) =>
      adultFileVerdict(userId, { file, ownedBy: 'owner-a' }).verdict;
    assert.equal(verdict('owner-b'), 'serve', 'nothing held before the run lands it');

    serverTakeHold('owner-a', take, 'pending');
    assert.equal(adultHeldIndexForUser('owner-a').state({ url: view }), 'pending');
    assert.equal(adultFileChecksActive(), true, 'the readers judge every file now');
    assert.equal(verdict('owner-b'), 'refuse', 'another account: not before its check');
    assert.equal(verdict('owner-a'), 'serve', 'its owner, as a pending Gallery take');

    serverTakeHold('owner-a', take, 'withheld');
    assert.equal(verdict('owner-a'), 'refuse', 'withheld by its gate: nobody, its owner too');
    assert.equal(verdict('owner-b'), 'refuse');

    serverTakeHold('owner-a', take, null);
    assert.equal(adultHeldIndexForUser('owner-a').state({ url: view }), null);
    assert.equal(verdict('owner-b'), 'serve', 'passed: let go');
  });

  it('a file it can’t name is never held silently: it throws', async () => {
    const { serverTakeHold } = await import('./run-clip-adult-server');
    assert.throws(() => serverTakeHold('owner-a', { promptId: 'x', imageUrl: 'data:,' }, 'pending'));
  });

  const png = new TextEncoder().encode('the take, as it landed');
  const sum = createHash('sha256').update(png).digest('hex');
  const other = createHash('sha256').update('another picture').digest('hex');
  type Verdicts = typeof import('../adult/server-verdict-server');
  const NOES: Array<[string, (verdicts: Verdicts) => void]> = [
    [
      'the adult check, this name',
      v => v.writeGateVerdict(v.gateFileKey(file)!, sum, 'withheld', ['age'], 'no'),
    ],
    [
      'the adult check, another name',
      v =>
        v.writeGateVerdict(
          v.gateFileKey({ ...file, filename: 'copy.png' })!,
          sum,
          'withheld',
          ['age'],
          'no'
        ),
    ],
    [
      'the picture check',
      v => void v.writeFileCheckUnlessWithheld(adultFileKey(file)!, sum, 'withheld', 'no'),
    ],
  ];
  for (const owner of [null, 'owner-a']) {
    const mode = owner ? 'with accounts' : 'without accounts';
    for (const [name, sayNo] of NOES) {
      it(`${mode}: the run passed it, and an answer on record (${name})`, async () => {
        const { serverTakeHold, serverTakePassed } = await import('./run-clip-adult-server');
        const verdicts = await import('../adult/server-verdict-server');
        serverTakeHold(owner, take, 'pending');
        sayNo(verdicts);
        // The run's own pass.
        verdicts.keepServerRunVerdict({
          file,
          bytes: png,
          kind: 'gate',
          state: 'clear',
          asked: ['age', 'bare'],
          why: 'passed',
        });
        assert.equal(await serverTakePassed(owner, passed, async () => png), 'withheld');
        assert.equal(adultHeldIndexForUser(owner).state({ url: view }), 'withheld');
      });
    }

    it(`${mode}: the run passed it: let go`, async () => {
      const { serverTakeHold, serverTakePassed } = await import('./run-clip-adult-server');
      const { writeGateVerdict, gateFileKey } = await import('../adult/server-verdict-server');
      serverTakeHold(owner, take, 'pending');
      writeGateVerdict(
        gateFileKey({ ...file, filename: 'copy.png' })!,
        other,
        'withheld',
        ['age'],
        'no'
      );
      assert.equal(await serverTakePassed(owner, passed, async () => png), undefined);
      assert.equal(adultHeldIndexForUser(owner).state({ url: view }), null);
    });

    it(`${mode}: an answer on record about another picture`, async () => {
      const { serverTakeHold, serverTakePassed } = await import('./run-clip-adult-server');
      const v = await import('../adult/server-verdict-server');
      serverTakeHold(owner, take, 'pending');
      v.writeGateVerdict(v.gateFileKey(file)!, other, 'withheld', ['age'], 'no');
      assert.equal(await serverTakePassed(owner, passed, async () => png), undefined);
      assert.equal(adultHeldIndexForUser(owner).state({ url: view }), null);
    });

    for (const sayNo of [true, false]) {
      const then = sayNo ? 'an answer about the second' : 'the second can’t be read';
      it(`${mode}: two files, ${then}`, async () => {
        const { serverTakeHold, serverTakePassed } = await import('./run-clip-adult-server');
        const v = await import('../adult/server-verdict-server');
        const second = view.replace('job-2', 'job-2-ff');
        const urls = [view, second];
        for (const imageUrl of urls) serverTakeHold(owner, { ...take, imageUrl }, 'pending');
        v.writeGateVerdict('gate:f:elsewhere', sum, 'withheld', ['age'], 'no');
        const states = () => urls.map(url => adultHeldIndexForUser(owner).state({ url }));
        const between: unknown[] = [];
        const letGo = serverTakePassed(owner, { ...passed, imageUrls: urls }, async url => {
          between.push(states());
          if (url === view) return new TextEncoder().encode('the raw one');
          if (!sayNo) throw new Error('no answer');
          return png;
        });
        if (sayNo) assert.equal(await letGo, 'withheld');
        else await assert.rejects(letGo);
        assert.deepEqual(between, [
          ['pending', 'pending'],
          ['pending', 'pending'],
        ]);
        assert.deepEqual(states(), sayNo ? ['withheld', 'withheld'] : ['pending', 'pending']);
      });
    }

    it(`${mode}: its bytes can’t be read now`, async () => {
      const { serverTakeHold, serverTakePassed } = await import('./run-clip-adult-server');
      serverTakeHold(owner, take, 'pending');
      await assert.rejects(
        serverTakePassed(owner, passed, async () => {
          throw new Error('no answer');
        })
      );
      assert.equal(adultHeldIndexForUser(owner).state({ url: view }), 'pending');
    });
  }
});
