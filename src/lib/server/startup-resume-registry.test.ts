import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  declareNoStartupResumes,
  registerStartupResume,
  resetStartupResumesForTest,
  runStartupResumes,
  startupResumeNames,
} from './startup-resume-registry';

type Said = { key: string; title: string; reason: string };

const SAVED = {
  NEXT_PUBLIC_PLAYWRIGHT: process.env.NEXT_PUBLIC_PLAYWRIGHT,
  CASTCUT_E2E_RESUME_FAULT: process.env.CASTCUT_E2E_RESUME_FAULT,
};

describe('startup resume registry', () => {
  let said: Said[] = [];
  const notice = (input: Said) => {
    said.push(input);
  };

  beforeEach(() => {
    resetStartupResumesForTest();
    said = [];
    delete process.env.NEXT_PUBLIC_PLAYWRIGHT;
    delete process.env.CASTCUT_E2E_RESUME_FAULT;
    mock.method(console, 'warn', () => {});
  });

  afterEach(() => {
    mock.restoreAll();
    resetStartupResumesForTest();
    for (const [key, value] of Object.entries(SAVED)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('runs every registered resume once', async () => {
    const ran: string[] = [];
    registerStartupResume('a', { label: 'A', run: () => ran.push('a') });
    registerStartupResume('b', { label: 'B', run: async () => void ran.push('b') });
    const result = await runStartupResumes({ notice });
    assert.deepEqual(ran.sort(), ['a', 'b']);
    assert.deepEqual(result.resumed.sort(), ['a', 'b']);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(said, []);
  });

  it('registering a name again replaces the earlier function', async () => {
    const ran: string[] = [];
    registerStartupResume('writer', { label: 'Old', run: () => ran.push('old') });
    registerStartupResume('writer', { label: 'New', run: () => ran.push('new') });
    assert.deepEqual(startupResumeNames(), ['writer']);
    await runStartupResumes({ notice });
    assert.deepEqual(ran, ['new']);
  });

  it('refuses an empty name', () => {
    assert.throws(() => registerStartupResume('  ', { label: 'X', run: () => {} }));
  });

  it('one that throws (at once or later) does not stop the others, and each failure is said', async () => {
    const ran: string[] = [];
    registerStartupResume('sync', {
      label: 'Sync work',
      run: () => {
        throw new Error('no table');
      },
    });
    registerStartupResume('async', {
      label: 'Async work',
      run: async () => {
        await Promise.resolve();
        throw new Error('disk full');
      },
    });
    registerStartupResume('fine', { label: 'Fine work', run: () => ran.push('fine') });
    const result = await runStartupResumes({ notice });
    assert.deepEqual(ran, ['fine']);
    assert.deepEqual(result.resumed, ['fine']);
    assert.deepEqual(result.failed.sort(), ['async', 'sync']);
    const byKey = Object.fromEntries(said.map(entry => [entry.key, entry]));
    assert.equal(byKey['startup-resume:sync']?.title, "Sync work didn't resume after the restart");
    assert.match(byKey['startup-resume:sync']?.reason ?? '', /no table/);
    assert.match(byKey['startup-resume:async']?.reason ?? '', /disk full/);
    assert.equal(said.length, 2);
  });

  it('says a failure once per function per start, however often it is run', async () => {
    registerStartupResume('flaky', {
      label: 'Flaky',
      run: () => {
        throw new Error('down');
      },
    });
    await runStartupResumes({ notice });
    await runStartupResumes({ notice });
    assert.equal(said.length, 1);
    // A new start (as a new process) says it again.
    resetStartupResumesForTest();
    registerStartupResume('flaky', {
      label: 'Flaky',
      run: () => {
        throw new Error('down');
      },
    });
    await runStartupResumes({ notice });
    assert.equal(said.length, 2);
  });

  it('an empty registry is said, once per start', async () => {
    const result = await runStartupResumes({ notice });
    assert.deepEqual(result, { resumed: [], failed: [] });
    assert.equal(said.length, 1);
    assert.equal(said[0]?.key, 'startup-resume:none');
    assert.match(said[0]?.title ?? '', /didn't resume/);
    await runStartupResumes({ notice });
    assert.equal(said.length, 1);
  });

  it('an app with nothing to resume (the classic core) says nothing about an empty registry', async () => {
    declareNoStartupResumes();
    const result = await runStartupResumes({ notice });
    assert.deepEqual(result, { resumed: [], failed: [] });
    assert.equal(said.length, 0);
  });

  it('a notice that fails to write does not throw, and the other resumes still run', async () => {
    const ran: string[] = [];
    registerStartupResume('bad', {
      label: 'Bad',
      run: () => {
        throw new Error('x');
      },
    });
    registerStartupResume('good', { label: 'Good', run: () => ran.push('good') });
    const result = await runStartupResumes({
      notice: () => {
        throw new Error('db locked');
      },
    });
    assert.deepEqual(ran, ['good']);
    assert.deepEqual(result.failed, ['bad']);
  });

  it('the e2e fault only applies in a Playwright build', async () => {
    const ran: string[] = [];
    registerStartupResume('cut-renders', { label: "Cut's renders", run: () => ran.push('cut') });
    process.env.CASTCUT_E2E_RESUME_FAULT = 'cut-renders';
    await runStartupResumes({ notice });
    assert.deepEqual(ran, ['cut'], 'ignored without NEXT_PUBLIC_PLAYWRIGHT (unset)');
    // A release build inlines NEXT_PUBLIC_PLAYWRIGHT as '' (next.config.base.cjs).
    for (const value of ['', '0', 'true']) {
      process.env.NEXT_PUBLIC_PLAYWRIGHT = value;
      await runStartupResumes({ notice });
    }
    assert.deepEqual(ran, ['cut', 'cut', 'cut', 'cut'], "ignored unless it is exactly '1'");
    assert.equal(said.length, 0);
    process.env.NEXT_PUBLIC_PLAYWRIGHT = '1';
    const result = await runStartupResumes({ notice });
    assert.deepEqual(result.failed, ['cut-renders']);
    assert.equal(said[0]?.title, "Cut's renders didn't resume after the restart");
  });

  it('keeps one registry per process, on globalThis (instrumentation and the routes share it)', async () => {
    registerStartupResume('shared', { label: 'Shared', run: () => {} });
    const holder = (globalThis as Record<symbol, { resumes: Map<string, unknown> } | undefined>)[
      Symbol.for('castcut.startupResumes')
    ];
    assert.ok(holder?.resumes.has('shared'));
  });
});
