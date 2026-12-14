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
  appStatusNameShortenings,
  fitAppStatusParts,
  fitAppStatusPartsWrapped,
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

  it('offline with jobs waiting: both said; the phone names ComfyUI too (owner, #286)', () => {
    const status = buildAppStatus({ ...idle, health: { ...ready, comfyOk: false }, waiting: 2 });
    assert.equal(status.text, 'ComfyUI offline · 2 waiting');
    assert.equal(status.short, 'ComfyUI offline · 2 waiting');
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
    assert.deepEqual(
      status.shortParts.map(part => part.text),
      ['2 waiting', '1 running']
    );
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
    // Shortened at a word, never mid-word.
    assert.ok(shown.length <= APP_STATUS_LABEL_MAX);
    assert.ok(shown.endsWith('…'));
    assert.ok(long.startsWith(shown.slice(0, -1)));
    assert.equal(long[shown.length - 1], ' ');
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

describe('the line in parts, each with its place in the drop order', () => {
  const parts = (input: AppStatusInput) =>
    buildAppStatus(input).deskParts.map(part => `${part.role}:${part.text}`);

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

  it('a name, a count, the time left, and what never drops', () => {
    assert.deepEqual(
      parts({ ...idle, running: { label: 'Writing the episode', render: false }, waiting: 2 }),
      ['ready:ComfyUI ready', 'name:Writing the episode', 'count:2 waiting']
    );
    assert.deepEqual(
      parts({
        ...idle,
        running: { label: 'Shot 3', render: true, ownRender: true },
        waiting: 1,
        eta: '~4 min',
      }),
      ['name:Rendering Shot 3', 'count:1 waiting', 'eta:~4 min left']
    );
    assert.deepEqual(
      parts({ ...idle, health: { ...ready, comfyOk: false, diffusersOk: true }, waiting: 1 }),
      ['never:ComfyUI offline', 'ready:Diffusers ready', 'count:1 waiting']
    );
    assert.deepEqual(parts({ ...idle, health: { ...ready, llmOk: false }, needsYou: 1 }), [
      'ready:ComfyUI ready',
      'never:1 needs you',
      'never:LLM offline',
    ]);
    assert.deepEqual(parts(idle), ['ready:ComfyUI ready', 'nothing:nothing rendering']);
    assert.deepEqual(parts({ ...idle, health: null }), ['ready:Checking ComfyUI…']);
    assert.deepEqual(parts({ ...idle, health: appStatusHealth(null) }), [
      'never:Castcut’s server isn’t answering',
    ]);
  });
});

describe('a narrow line: whole pieces drop in the owner’s order, nothing cut mid-word', () => {
  /** Fits when the words, joined as the line joins them, are at most `room` characters. */
  const within = (room: number) => (texts: readonly string[]) => texts.join(' · ').length <= room;
  const fit = (input: AppStatusInput, room: number) =>
    fitAppStatusParts(buildAppStatus(input).deskParts, within(room)).map(part => part.text);
  const render = {
    ...idle,
    running: { label: 'Shot 3 — she pours the coffee', render: true, ownRender: true },
    waiting: 1,
    eta: '~4 min',
  };
  // "Rendering Shot 3 — she pours the coffee · 1 waiting · ~4 min left"

  it('room for all: nothing drops', () => {
    assert.deepEqual(fit(render, 200), [
      'Rendering Shot 3 — she pours the coffee',
      '1 waiting',
      '~4 min left',
    ]);
  });

  it('1: the time left goes first', () => {
    assert.deepEqual(fit(render, 51), ['Rendering Shot 3 — she pours the coffee', '1 waiting']);
  });

  it('2: then "nothing rendering"', () => {
    const llm = { ...idle, health: { ...ready, llmOk: false } };
    // "ComfyUI ready · nothing rendering · LLM offline" (47)
    assert.deepEqual(fit(llm, 46), ['ComfyUI ready', 'LLM offline']);
  });

  it('3: then "ComfyUI ready", only when something else shows', () => {
    const needs = { ...idle, health: { ...ready, llmOk: false }, needsYou: 1 };
    // "ComfyUI ready · 1 needs you · LLM offline" (41): the 1024 case.
    assert.deepEqual(fit(needs, 40), ['1 needs you', 'LLM offline']);
    // Alone it stays (nothing else would show).
    assert.deepEqual(fit(idle, 5), ['ComfyUI ready']);
  });

  it('4: then the name, shortened at a word with "…", a word at a time', () => {
    const room = (name: string) => `${name} · 1 waiting`.length;
    assert.deepEqual(fit(render, room('Rendering Shot 3 — she pours…')), [
      'Rendering Shot 3 — she pours…',
      '1 waiting',
    ]);
    assert.deepEqual(fit(render, room('Rendering Shot 3 — she…')), [
      'Rendering Shot 3 — she…',
      '1 waiting',
    ]);
    // Never on the dash: "Rendering Shot 3 —…" is skipped.
    assert.deepEqual(fit(render, room('Rendering Shot 3 —…')), ['Rendering Shot 3…', '1 waiting']);
    // Never one word of the name and "…" ("Rendering Shot…"): "Rendering" isn't the name's.
    assert.deepEqual(fit(render, room('Rendering Shot…')), ['Rendering', '1 waiting']);
  });

  it('4: never down to one word and "…": what is being done, alone, then nothing', () => {
    // "Rendering Shot 3… · 1 waiting" is 29; "Rendering Shot…" and "Rendering…" are never shown.
    assert.deepEqual(fit(render, 26), ['Rendering', '1 waiting']);
    // "Rendering · 1 waiting" is 21: below that, no form of the name fits.
    assert.deepEqual(fit(render, 21), ['Rendering', '1 waiting']);
    assert.deepEqual(fit(render, 20), ['1 waiting']);
  });

  it('the owner’s examples: "Rendering · 2 waiting", "Writing · 1 waiting"', () => {
    const tight = (label: string, render: boolean, waiting: number) =>
      fit({ ...idle, running: { label, render }, waiting }, 21);
    assert.deepEqual(tight('Shot 3 — she pours the coffee', true, 2), ['Rendering', '2 waiting']);
    assert.deepEqual(tight('Writing the episode', false, 1), ['Writing', '1 waiting']);
  });

  it('every job kind, where only one word of its name would be left', () => {
    // [the name as the line says it, what it reads with room for one word and "…"]
    const kinds: Array<[string, boolean, string | null]> = [
      ['Shot 3 — she pours the coffee', true, 'Rendering'], // this browser's render
      ['Shot 3 clip', true, 'Rendering'], // a clip tool this browser follows
      ['a ComfyUI job', true, 'Rendering'], // only ComfyUI's queue knows of it
      ['Film render', false, null],
      ['Scene run', false, null],
      ['Writing the episode', false, 'Writing'],
      ['Episode autopilot', false, null],
      ['Reading lines aloud', false, 'Reading'],
      ['Getting ready to cut', false, null],
      ['Clip tool', false, null],
      ['Make longer', false, null],
      ['Film encode', false, null],
      ['LoRA training', false, null],
      ['Server job', false, null],
    ];
    for (const [label, render, left] of kinds) {
      const status = buildAppStatus({ ...idle, running: { label, render }, waiting: 1 });
      const name = status.deskParts.find(part => part.role === 'name')!;
      // Room for "<first word>… · 1 waiting", not for two words.
      const first = name.text.split(' ')[0]!;
      const shown = fitAppStatusParts(status.deskParts, within(`${first}… · 1 waiting`.length));
      assert.deepEqual(
        shown.map(part => part.text),
        left ? [left, '1 waiting'] : ['1 waiting'],
        name.text
      );
    }
  });

  it('a "(+1 more)" goes before any of the name’s words', () => {
    const two = { ...idle, running: { label: 'Shot 3', render: true }, alsoRunning: 1 };
    assert.deepEqual(fit(two, 26), ['Rendering Shot 3 (+1 more)']);
    assert.deepEqual(fit(two, 25), ['Rendering Shot 3…']);
  });

  it('no shown piece ever ends cut mid-word', () => {
    for (let room = 0; room <= 70; room += 1) {
      for (const part of fit(render, room)) {
        if (!part.endsWith('…')) continue;
        const words = part.slice(0, -1);
        assert.ok(
          'Rendering Shot 3 — she pours the coffee'.startsWith(`${words} `),
          `${room}: "${part}"`
        );
      }
    }
  });

  it('who needs you, an offline service and "isn’t answering" never drop', () => {
    const offline = {
      ...idle,
      health: { ...ready, comfyOk: false, llmOk: false },
      needsYou: 1,
      waiting: 2,
    };
    assert.deepEqual(fit(offline, 0), ['ComfyUI offline', '1 needs you', 'LLM offline']);
    assert.deepEqual(fit({ ...idle, health: appStatusHealth(null) }, 0), [
      'Castcut’s server isn’t answering',
    ]);
  });

  it('last of all (not in the owner’s order) the counts, the last first', () => {
    const busy = {
      ...idle,
      running: { label: 'Shot 3', render: true },
      waiting: 2,
      needsYou: 1,
    };
    // "Rendering Shot 3 · 2 waiting · 1 needs you"
    assert.deepEqual(fit(busy, 23), ['2 waiting', '1 needs you']);
    assert.deepEqual(fit(busy, 11), ['1 needs you']);
  });

  it('wrapped rows (the Studio sidebar): only a name wider than a row is shortened', () => {
    const parts = buildAppStatus(render).deskParts;
    const row = (room: number) =>
      fitAppStatusPartsWrapped(parts, text => text.length <= room).map(part => part.text);
    assert.deepEqual(row(40), ['Rendering Shot 3 — she pours the coffee', '1 waiting', '~4 min left']);
    assert.deepEqual(row(20), ['Rendering Shot 3…', '1 waiting', '~4 min left']);
    // Only its activity word fits a row: that alone, with no "…".
    assert.deepEqual(row(9), ['Rendering', '1 waiting', '~4 min left']);
    // Not even that: it is left out; the rest stay whole.
    assert.deepEqual(row(8), ['1 waiting', '~4 min left']);
  });

  it('the name’s shorter forms, longest first: two words at least, never ending on "the"', () => {
    const forms = (text: string) => appStatusNameShortenings({ text, role: 'name' });
    assert.deepEqual(forms('Writing the episode'), ['Writing']);
    assert.deepEqual(forms('Rendering Shot 3'), ['Rendering']);
    assert.deepEqual(forms('Reading lines aloud'), ['Reading']);
    assert.deepEqual(
      appStatusNameShortenings({ text: 'Rendering Shot 3 (+1 more)', role: 'name', words: 'Rendering Shot 3' }),
      ['Rendering Shot 3…', 'Rendering']
    );
    assert.deepEqual(forms('Getting ready to cut'), ['Getting ready…']);
    assert.deepEqual(forms('Film render'), []);
    assert.deepEqual(forms('Rendering a ComfyUI job'), ['Rendering a ComfyUI…', 'Rendering']);
  });
});

describe('the phone: needs you, then a problem in words, then waiting, then running', () => {
  const compact = (input: AppStatusInput) => buildAppStatus(input).compact;
  const offline = { ...ready, comfyOk: false };
  const llmDown = { ...ready, llmOk: false };

  it('the compact form: every piece there is, a problem always in words', () => {
    const rendering = { label: 'Shot 3', render: true };
    assert.equal(compact({ ...idle, needsYou: 1, waiting: 2 }), '1 needs you · 2 waiting');
    assert.equal(
      compact({ ...idle, health: offline, needsYou: 1, waiting: 2 }),
      '1 needs you · ComfyUI offline · 2 waiting'
    );
    assert.equal(compact({ ...idle, health: offline, waiting: 3 }), 'ComfyUI offline · 3 waiting');
    assert.equal(
      compact({ ...idle, health: appStatusHealth(null), waiting: 3 }),
      'Server not answering · 3 waiting'
    );
    assert.equal(compact({ ...idle, running: rendering, waiting: 2 }), '2 waiting · 1 running');
    assert.equal(compact({ ...idle, running: rendering, alsoRunning: 1 }), '2 running');
    assert.equal(compact({ ...idle, health: llmDown, needsYou: 1 }), '1 needs you · LLM offline');
  });

  it('nothing going: a problem is named, never the dot alone; all well, the dot alone', () => {
    assert.equal(compact(idle), '');
    assert.equal(compact({ ...idle, health: null, jobsKnown: false }), '');
    assert.equal(compact({ ...idle, health: offline }), 'ComfyUI offline');
    assert.equal(compact({ ...idle, health: { ...offline, diffusersOk: true } }), 'ComfyUI offline');
    assert.equal(compact({ ...idle, health: appStatusHealth(null) }), 'Server not answering');
    assert.equal(compact({ ...idle, health: llmDown }), 'LLM offline');
  });

  it('the phone line in the same order', () => {
    const short = (input: AppStatusInput) => buildAppStatus(input).short;
    assert.equal(
      short({ ...idle, health: offline, needsYou: 1, waiting: 2 }),
      '1 needs you · ComfyUI offline · 2 waiting'
    );
    assert.equal(short({ ...idle, health: offline, waiting: 2 }), 'ComfyUI offline · 2 waiting');
    assert.equal(short({ ...idle, health: llmDown }), 'LLM offline · ComfyUI ready');
    assert.equal(short({ ...idle, health: appStatusHealth(null) }), 'Server not answering');
  });

  /** Room for `one` characters a row, two rows at most, words breaking at a space. */
  const phoneFit = (input: AppStatusInput, one: number, parts = 'compactParts' as const) => {
    const all = buildAppStatus(input)[parts];
    const row = (texts: readonly string[]) => texts.join(' · ').length <= one;
    const twoRows = (texts: readonly string[]) => {
      let rows = 1;
      let line = '';
      for (const word of texts.join(' · ').split(' ')) {
        if (word.length > one) return false;
        const longer = line ? `${line} ${word}` : word;
        if (longer.length <= one) line = longer;
        else {
          rows += 1;
          line = word;
        }
      }
      return rows <= 2;
    };
    return fitAppStatusParts(all, row, twoRows).map(part => part.text);
  };

  it('room for one thing only: the problem shows, the count gives way', () => {
    assert.deepEqual(phoneFit({ ...idle, health: offline, waiting: 2 }, 15), ['ComfyUI offline']);
    assert.deepEqual(phoneFit({ ...idle, health: appStatusHealth(null), waiting: 2 }, 20), [
      'Server not answering',
    ]);
    assert.deepEqual(phoneFit({ ...idle, health: llmDown, waiting: 2 }, 11), ['LLM offline']);
  });

  it('who needs you and a problem: both, on two rows if need be', () => {
    const both = { ...idle, health: offline, needsYou: 1, waiting: 2 };
    assert.deepEqual(phoneFit(both, 41), ['1 needs you', 'ComfyUI offline', '2 waiting']);
    // "1 needs you · ComfyUI offline" (29): one row at 29, two rows below.
    assert.deepEqual(phoneFit(both, 29), ['1 needs you', 'ComfyUI offline']);
    assert.deepEqual(phoneFit(both, 15), ['1 needs you', 'ComfyUI offline']);
  });

  it('not even two rows for both: the problem stays, "needs you" gives way (the jobs panel lists it)', () => {
    const both = { ...idle, health: offline, needsYou: 1 };
    // "1 needs you ·" / "ComfyUI" / "offline": three rows at 13.
    assert.deepEqual(phoneFit(both, 13), ['ComfyUI offline']);
    const llm = { ...idle, health: llmDown, needsYou: 1 };
    assert.deepEqual(phoneFit(llm, 9), ['LLM offline']);
    // Two problems: ComfyUI stays before the LLM.
    const two = { ...idle, health: { ...offline, llmOk: false } };
    assert.deepEqual(phoneFit(two, 9), ['ComfyUI offline']);
    // The last piece always shows, even when it can't fit.
    assert.deepEqual(phoneFit({ ...idle, health: appStatusHealth(null) }, 5), [
      'Server not answering',
    ]);
  });

  it('the desk never yields what never drops (one row or two, all of it)', () => {
    const desk = buildAppStatus({ ...idle, health: { ...offline, llmOk: false }, needsYou: 1 });
    const shown = fitAppStatusParts(desk.deskParts, () => false).map(part => part.text);
    assert.deepEqual(shown, ['ComfyUI offline', '1 needs you', 'LLM offline']);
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
      assert.equal(status.short, 'Server not answering');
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
