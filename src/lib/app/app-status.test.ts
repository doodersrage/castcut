/**
 * The app frame's one status line (owner's UI brief item 5): ComfyUI connected or not, what is
 * rendering, how many wait, an ETA only when one is known; a phone's line with counts only; and
 * never "nothing rendering" while a count is unknown.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServerJobRow, ServerJobsSnapshot } from './server-jobs-poll';
import {
  APP_STATUS_LABEL_MAX,
  appStatusHealth,
  appStatusJobs,
  buildAppStatus,
  type AppStatusInput,
} from './app-status';

const ready = { comfyOk: true, diffusersOk: false, llmOk: true, llmOff: false };
const idle: AppStatusInput = {
  health: ready,
  running: null,
  alsoRunning: 0,
  waiting: 0,
  needsYou: 0,
  jobsKnown: true,
  eta: '',
};

const row = (key: string, kind: string, state: ServerJobRow['state'], label = kind): ServerJobRow => ({
  key,
  kind,
  label,
  state,
  progress: null,
  startedAt: null,
});
const known = (jobs: ServerJobRow[]): ServerJobsSnapshot => {
  const live = jobs.filter(job => ['queued', 'running', 'waiting'].includes(job.state));
  return {
    state: 'known',
    counts: {
      live: live.length,
      active: live.filter(job => job.state !== 'waiting').length,
      waiting: live.filter(job => job.state === 'waiting').length,
      byKind: {},
    },
    jobs,
  };
};
const noJobs = {
  gallery: [],
  clipsRunning: [],
  held: 0,
  comfyQueue: { running: 0, pending: 0 },
  server: known([]),
};

describe('the status line, in words', () => {
  it('idle and connected: ComfyUI ready · nothing rendering', () => {
    const status = buildAppStatus(idle);
    assert.equal(status.text, 'ComfyUI ready · nothing rendering');
    assert.equal(status.short, 'ComfyUI ready');
    assert.equal(status.tone, 'ready');
    assert.equal(status.engine, 'ready');
    assert.equal(status.ariaLabel, 'ComfyUI ready, nothing rendering. Open the Queue');
  });

  it('checking before /api/health answers', () => {
    const status = buildAppStatus({ ...idle, health: null, jobsKnown: false });
    assert.equal(status.text, 'Checking ComfyUI…');
    assert.equal(status.short, 'Checking…');
    assert.equal(status.tone, 'checking');
  });

  it('ComfyUI offline is said in words (and Diffusers, when it still renders)', () => {
    const offline = buildAppStatus({ ...idle, health: { ...ready, comfyOk: false } });
    assert.equal(offline.text, 'ComfyUI offline');
    assert.equal(offline.short, 'ComfyUI offline');
    assert.equal(offline.tone, 'offline');
    assert.equal(offline.engine, 'offline');
    const diffusers = buildAppStatus({
      ...idle,
      health: { ...ready, comfyOk: false, diffusersOk: true },
    });
    assert.equal(diffusers.text, 'ComfyUI offline · Diffusers ready');
    assert.equal(diffusers.tone, 'warn');
  });

  it('offline with jobs waiting: both said; the phone shortens "ComfyUI offline"', () => {
    const status = buildAppStatus({ ...idle, health: { ...ready, comfyOk: false }, waiting: 2 });
    assert.equal(status.text, 'ComfyUI offline · 2 waiting');
    assert.equal(status.short, 'Offline · 2 waiting');
  });

  it('rendering + waiting + ETA: the job by its short name, ComfyUI implied', () => {
    const status = buildAppStatus({
      ...idle,
      running: { label: 'Shot 3 clip', render: true, ownRender: true },
      waiting: 2,
      eta: '~6 min',
    });
    assert.equal(status.text, 'Rendering Shot 3 clip · 2 waiting · ~6 min left');
    // Most telling first: a tight phone header keeps "2 waiting" whole (the pulsing dot says
    // something runs) and drops "1 running".
    assert.equal(status.short, '2 waiting · 1 running');
    assert.deepEqual(status.shortParts, ['2 waiting', '1 running']);
    assert.equal(status.tone, 'busy');
    assert.equal(
      status.ariaLabel,
      'Rendering Shot 3 clip, 2 waiting, ~6 min left. Open the Queue'
    );
  });

  it('an ETA only beside this browser’s own render, never a server job or another session’s', () => {
    const own = buildAppStatus({
      ...idle,
      running: { label: 'Shot 3', render: true, ownRender: true },
      eta: '~6 min',
    });
    assert.equal(own.text, 'Rendering Shot 3 · ~6 min left');
    for (const running of [
      { label: 'Writing the episode', render: false },
      { label: 'a ComfyUI job', render: true },
      { label: 'Upscale', render: true },
    ]) {
      const status = buildAppStatus({ ...idle, running, eta: '~6 min' });
      assert.doesNotMatch(status.text, /left|~/, running.label);
      assert.doesNotMatch(status.ariaLabel, /left|~/, running.label);
    }
  });

  it('no ETA unless one is given (none is made up)', () => {
    const status = buildAppStatus({ ...idle, running: { label: 'Shot 3', render: true } });
    assert.equal(status.text, 'Rendering Shot 3');
    assert.doesNotMatch(status.text, /left|min/);
  });

  it('the server’s own work is named as it is, with ComfyUI’s state', () => {
    const status = buildAppStatus({
      ...idle,
      running: { label: 'Writing the episode', render: false },
      needsYou: 1,
    });
    assert.equal(status.text, 'ComfyUI ready · Writing the episode · 1 needs you');
    assert.equal(status.short, '1 needs you · 1 running');
  });

  it('more than one running: "+N more"; a long name is cut, read out whole', () => {
    const long = 'A very long beat that goes on and on about the morning light in the kitchen';
    const status = buildAppStatus({ ...idle, running: { label: long, render: true }, alsoRunning: 1 });
    const shown = status.text.replace(/^Rendering /, '').replace(/ \(\+1 more\)$/, '');
    assert.equal(shown.length, APP_STATUS_LABEL_MAX);
    assert.ok(shown.endsWith('…'));
    assert.ok(status.text.endsWith('(+1 more)'));
    assert.ok(status.ariaLabel.includes(long));
    assert.equal(status.short, '2 running');
  });

  it('unknown counts: "nothing rendering" is not said', () => {
    const status = buildAppStatus({ ...idle, jobsKnown: false });
    assert.equal(status.text, 'ComfyUI ready');
  });

  it('the LLM down is named; switched off on purpose is not', () => {
    const down = buildAppStatus({ ...idle, health: { ...ready, llmOk: false } });
    assert.equal(down.text, 'ComfyUI ready · nothing rendering · LLM offline');
    assert.equal(down.tone, 'warn');
    const off = buildAppStatus({ ...idle, health: { ...ready, llmOk: false, llmOff: true } });
    assert.equal(off.text, 'ComfyUI ready · nothing rendering');
    assert.equal(off.tone, 'ready');
  });

  it('bad numbers count as none', () => {
    const status = buildAppStatus({ ...idle, waiting: Number.NaN, needsYou: -3 });
    assert.equal(status.text, 'ComfyUI ready · nothing rendering');
  });
});

describe('the desk line in parts: in a tight header a count stays whole, a name gives way first', () => {
  const parts = (input: AppStatusInput) =>
    buildAppStatus(input).deskParts.map(part => `${part.give}:${part.text}`);

  it('the parts read as the line does', () => {
    for (const input of [
      idle,
      { ...idle, running: { label: 'Writing the episode', render: false }, waiting: 2 },
      { ...idle, health: { ...ready, comfyOk: false, diffusersOk: true }, waiting: 1 },
      { ...idle, health: { ...ready, llmOk: false } },
    ]) {
      const status = buildAppStatus(input);
      assert.equal(status.deskParts.map(part => part.text).join(' · '), status.text);
    }
  });

  it('a server job and waiting: the name is cut first, the count never', () => {
    assert.deepEqual(
      parts({ ...idle, running: { label: 'Writing the episode', render: false }, waiting: 2 }),
      ['keep:ComfyUI ready', 'first:Writing the episode', 'keep:2 waiting']
    );
  });

  it('this browser’s render with an ETA: the name and the time left give way, the count stays', () => {
    assert.deepEqual(
      parts({
        ...idle,
        running: { label: 'Shot 3', render: true, ownRender: true },
        waiting: 1,
        eta: '~4 min',
      }),
      ['first:Rendering Shot 3', 'keep:1 waiting', 'first:~4 min left']
    );
  });

  it('a problem stays whole: ComfyUI offline, the LLM offline, and who needs you', () => {
    assert.deepEqual(
      parts({ ...idle, health: { ...ready, comfyOk: false, diffusersOk: true }, waiting: 1 }),
      ['keep:ComfyUI offline', 'first:Diffusers ready', 'keep:1 waiting']
    );
    assert.deepEqual(parts({ ...idle, health: { ...ready, llmOk: false }, needsYou: 1 }), [
      'keep:ComfyUI ready',
      'keep:1 needs you',
      'keep:LLM offline',
    ]);
    // "ComfyUI ready" is never cut (owner, 4C); "nothing rendering" is left out whole where the
    // header is tightest, not cut.
    assert.deepEqual(parts(idle), ['keep:ComfyUI ready', 'drop:nothing rendering']);
    assert.deepEqual(parts({ ...idle, health: null }), ['keep:Checking ComfyUI…']);
    // Castcut's own server not answering, while this browser still follows its render.
    assert.deepEqual(
      parts({
        ...idle,
        health: appStatusHealth(null),
        running: { label: 'Shot 3', render: true, ownRender: true },
        waiting: 1,
        eta: '~4 min',
      }),
      ['keep:Castcut’s server isn’t answering', 'first:Rendering Shot 3', 'keep:1 waiting', 'first:~4 min left']
    );
  });
});

describe('the phone view’s compact form: the dot and one count', () => {
  const compact = (input: AppStatusInput) => buildAppStatus(input).compact;

  it('the most telling count: waiting, then needs you, then running', () => {
    assert.equal(
      compact({ ...idle, running: { label: 'Shot 3', render: true }, waiting: 2, needsYou: 1 }),
      '2 waiting'
    );
    assert.equal(compact({ ...idle, needsYou: 1 }), '1 needs you');
    assert.equal(
      compact({ ...idle, running: { label: 'Shot 3', render: true }, alsoRunning: 1 }),
      '2 running'
    );
  });

  it('nothing going: only a problem is said; all well, the dot alone', () => {
    assert.equal(compact(idle), '');
    assert.equal(compact({ ...idle, health: { ...ready, comfyOk: false } }), 'Offline');
    assert.equal(compact({ ...idle, health: appStatusHealth(null) }), 'Offline');
    assert.equal(compact({ ...idle, health: { ...ready, comfyOk: false }, waiting: 3 }), '3 waiting');
  });
});

describe('the jobs behind the line', () => {
  it('nothing anywhere: known, nothing running', () => {
    assert.deepEqual(appStatusJobs(noJobs), {
      running: null,
      alsoRunning: 0,
      waiting: 0,
      needsYou: 0,
      jobsKnown: true,
    });
  });

  it('this browser’s render first, its queue counted once against ComfyUI’s', () => {
    const jobs = appStatusJobs({
      ...noJobs,
      gallery: [
        { status: 'running', label: 'Shot 3 clip' },
        { status: 'pending', label: 'Shot 4' },
        { status: 'pending', label: 'Shot 5' },
      ],
      comfyQueue: { running: 1, pending: 2 },
      held: 1,
    });
    assert.deepEqual(jobs.running, { label: 'Shot 3 clip', render: true, ownRender: true });
    assert.equal(jobs.alsoRunning, 0);
    assert.equal(jobs.waiting, 3);
  });

  it('a hidden take has no words: "a picture"', () => {
    const jobs = appStatusJobs({ ...noJobs, gallery: [{ status: 'running', label: '' }] });
    assert.deepEqual(jobs.running, { label: 'a picture', render: true, ownRender: true });
  });

  it('the server’s jobs: running named, queued waiting, waiting-for-you apart', () => {
    const jobs = appStatusJobs({
      ...noJobs,
      server: known([
        row('1', 'writer', 'running', 'Writing the episode'),
        row('2', 'cut-render', 'queued', 'Film render'),
        row('3', 'autopilot', 'waiting', 'Episode autopilot'),
        row('4', 'film', 'done', 'Film encode'),
      ]),
    });
    assert.deepEqual(jobs.running, { label: 'Writing the episode', render: false });
    assert.equal(jobs.waiting, 1);
    assert.equal(jobs.needsYou, 1);
  });

  it('a clip this browser follows is not counted again from the server', () => {
    const jobs = appStatusJobs({
      ...noJobs,
      clipsRunning: [{ label: 'Upscale' }],
      comfyQueue: { running: 1, pending: 0 },
      server: known([row('1', 'clip', 'running', 'Clip tool')]),
    });
    assert.deepEqual(jobs.running, { label: 'Upscale', render: true });
    assert.equal(jobs.alsoRunning, 0);
  });

  it('only ComfyUI’s queue knows of it (another session): "a ComfyUI job"', () => {
    const jobs = appStatusJobs({ ...noJobs, comfyQueue: { running: 1, pending: 3 } });
    assert.deepEqual(jobs.running, { label: 'a ComfyUI job', render: true });
    assert.equal(jobs.waiting, 3);
  });

  it('the server not answered (or refused): not known, nothing made up', () => {
    for (const server of [
      { state: 'unknown' } as const,
      { state: 'unknown', failed: true } as const,
    ]) {
      const jobs = appStatusJobs({ ...noJobs, server });
      assert.equal(jobs.jobsKnown, false);
      assert.equal(jobs.needsYou, 0);
      assert.equal(buildAppStatus({ ...idle, ...jobs }).text, 'ComfyUI ready');
    }
  });

  it('a source that only counts: going, unnamed', () => {
    const jobs = appStatusJobs({
      ...noJobs,
      server: { state: 'known', counts: { live: 2, active: 1, waiting: 1, byKind: {} } },
    });
    assert.deepEqual(jobs.running, { label: 'Server job', render: false });
    assert.equal(jobs.needsYou, 1);
  });
});

describe('/api/health, read', () => {
  it('reads the fixed fields; nothing answering is all down', () => {
    assert.deepEqual(
      appStatusHealth({
        comfyui: { ok: true },
        llm: { ok: false },
        diffusers: { ok: false },
        config: { llmEnabled: false },
      }),
      { comfyOk: true, diffusersOk: false, llmOk: false, llmOff: true }
    );
  });

  it('no answer from Castcut’s own server is not "ComfyUI offline"', () => {
    for (const raw of [null, 'not json', { error: 'Sign in required.' }]) {
      const health = appStatusHealth(raw);
      assert.equal(health.noAnswer, true);
      const status = buildAppStatus({ ...idle, health });
      assert.equal(status.text, 'Castcut’s server isn’t answering');
      assert.equal(status.short, 'Server offline');
      assert.equal(status.engine, 'no-answer');
      assert.equal(status.tone, 'warn');
      assert.doesNotMatch(status.text, /ComfyUI|LLM/);
    }
    // A real answer saying ComfyUI is down still says so.
    assert.equal(
      buildAppStatus({ ...idle, health: appStatusHealth({ comfyui: { ok: false } }) }).text,
      'ComfyUI offline · LLM offline'
    );
  });
});
