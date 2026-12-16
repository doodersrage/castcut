/**
 * The question before "Interrupt queue" (2026-12-15). An untargeted `/interrupt` stops whatever
 * ComfyUI is running, whoever queued it (Castcut, another app, someone on ComfyUI's own page), so
 * the Queue page asks first: what runs, by the app's own name for it where it has one, and how
 * many jobs on ComfyUI Castcut didn't start. ComfyUI's `/interrupt` stops only the running job;
 * waiting jobs keep their place.
 *
 * Castcut's own jobs: the server's record of the prompts it queued (`comfy_owned_jobs`,
 * sqlite/comfy-file-owners.ts, read by GET /api/comfyui/interrupt), plus this browser's Gallery.
 */

/**
 * What a going Scene run does next when this job of its is stopped (run-interrupt.ts, read from
 * the server's run): `pauses` — its take failed, the run stops there (run-loop-server.ts);
 * `other-take` — one of a shot's two takes: the run goes on with the other, and pauses if it
 * failed too or can't be shown (#382); `next-shot` — its clip: marked failed, the run goes on.
 */
export type InterruptRunNext = 'pauses' | 'other-take' | 'next-shot';

/** One job on ComfyUI, as GET /api/comfyui/interrupt answers it. */
export type InterruptQueueJob = {
  promptId: string;
  /** Castcut queued it (the server's record). */
  castcut: boolean;
  /** A going run's job: what the run does next if it is stopped. Absent: no run's. */
  run?: InterruptRunNext;
  /**
   * A going run's job: its shot, "Shot · ‹name›" (the server's run; its takes reach this page's
   * Gallery only once they land). Used when the Gallery has no entry for it.
   */
  label?: string;
};

/** What ComfyUI is running and holding, read just before the question. */
export type InterruptQueueRead = {
  /** The job ComfyUI is running (null: nothing). */
  running: InterruptQueueJob | null;
  /** Jobs waiting on ComfyUI. */
  waiting: InterruptQueueJob[];
};

/** A job the app knows (in this browser's Gallery): its label and progress, when known. */
export type KnownQueueJob = { label?: string | null; percent?: number | null };

export type InterruptConfirmText = {
  title: string;
  /** Absent when there is nothing more to say. */
  body?: string;
  /** Absent when nothing is rendering: there is nothing to stop, only Close. */
  confirmLabel?: string;
  cancelLabel: string;
};

export const INTERRUPT_CONFIRM_LABEL = 'Stop this render';
export const INTERRUPT_CANCEL_LABEL = 'Keep running';
export const INTERRUPT_CLOSE_LABEL = 'Close';

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

const RUN_NEXT_TEXT: Record<InterruptRunNext, string> = {
  pauses: 'The run pauses.',
  'other-take': "The run goes on with this shot's other take, or pauses if that one fails too.",
  'next-shot': 'The run moves on to the next shot.',
};

/**
 * The question's words, from the queue as read (`null`: the read failed or timed out) and what
 * the app knows of each job (`known`: a job in this Gallery; undefined for any other). Said: what
 * is stopped and that its progress is lost, what a going run does next, and what carries on —
 * Castcut's waiting jobs and those it didn't start (ComfyUI's `/interrupt` stops only the running
 * job). Keep running stays the default answer (danger tone: it has the focus).
 */
export function interruptConfirmText(
  read: InterruptQueueRead | null,
  known: KnownLookup = () => undefined
): InterruptConfirmText {
  const labels = { confirmLabel: INTERRUPT_CONFIRM_LABEL, cancelLabel: INTERRUPT_CANCEL_LABEL };
  if (!read) {
    return {
      title: 'Stop the running job?',
      body: "Couldn't check what's running on ComfyUI.",
      ...labels,
    };
  }
  const running = read.running;
  if (!running) {
    return { title: 'Nothing is rendering right now.', cancelLabel: INTERRUPT_CLOSE_LABEL };
  }
  const ours = oursFor(known);
  const lines: string[] = [];
  if (!ours(running)) lines.push(NOT_CASTCUT_LINE);
  const name = runningName(running, ours(running), known);
  lines.push(PROGRESS_LOST_LINE);
  if (running.run && ours(running)) lines.push(RUN_NEXT_TEXT[running.run]);
  lines.push(...waitingLines(read.waiting, ours));
  return {
    title: name ? `Stop ${name}?` : 'Stop the running job?',
    body: lines.join(' '),
    ...labels,
  };
}

type KnownLookup = (promptId: string) => KnownQueueJob | null | undefined;

const NOT_CASTCUT_LINE = "This job wasn't started by Castcut.";
const PROGRESS_LOST_LINE = 'Its progress is lost.';

/** Castcut's job: the server's record says so, or it is in this Gallery. */
const oursFor = (known: KnownLookup) => (job: InterruptQueueJob) =>
  job.castcut || known(job.promptId) != null;

/**
 * The running job's name in the question, “‹label›” (and “(N% done)” with live progress) — from
 * this Gallery's entry, else the shot a going run names — or null when it has none (or isn't
 * Castcut's).
 */
function runningName(job: InterruptQueueJob, ours: boolean, known: KnownLookup): string | null {
  if (!ours) return null;
  const entry = known(job.promptId) ?? (job.label ? { label: job.label } : undefined);
  const label = entry?.label?.trim();
  if (!label) return null;
  const percent =
    typeof entry?.percent === 'number' && Number.isFinite(entry.percent)
      ? ` (${Math.round(entry.percent)}% done)`
      : '';
  return `“${label}”${percent}`;
}

/** What carries on: Castcut's waiting jobs, and those it didn't start (never stopped). */
function waitingLines(waiting: InterruptQueueJob[], ours: (job: InterruptQueueJob) => boolean) {
  const lines: string[] = [];
  const own = waiting.filter(ours).length;
  if (own > 0) {
    lines.push(
      `Castcut's ${own} waiting ${plural(own, 'job', 'jobs')} ${plural(own, 'carries', 'carry')} on.`
    );
  }
  const foreign = waiting.length - own;
  if (foreign > 0) {
    lines.push(
      `${foreign} ${plural(foreign, 'job', 'jobs')} Castcut didn't start ${plural(foreign, 'stays', 'stay')} in ComfyUI's queue.`
    );
  }
  return lines;
}

const RUN_NEXT = new Set<string>(Object.keys(RUN_NEXT_TEXT));

/** Parses GET /api/comfyui/interrupt's answer; null when it isn't one. */
export function parseInterruptQueueRead(raw: unknown): InterruptQueueRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { ok?: unknown; running?: unknown; waiting?: unknown };
  if (record.ok !== true || !Array.isArray(record.waiting)) return null;
  const job = (value: unknown): InterruptQueueJob | null => {
    if (!value || typeof value !== 'object') return null;
    const { promptId, castcut, run, label } = value as {
      promptId?: unknown;
      castcut?: unknown;
      run?: unknown;
      label?: unknown;
    };
    if (typeof promptId !== 'string' || !promptId || typeof castcut !== 'boolean') return null;
    const named = typeof label === 'string' && label.trim() ? label.trim().slice(0, 200) : '';
    return {
      promptId,
      castcut,
      ...(typeof run === 'string' && RUN_NEXT.has(run) ? { run: run as InterruptRunNext } : {}),
      ...(named ? { label: named } : {}),
    };
  };
  const running = record.running == null ? null : job(record.running);
  if (record.running != null && !running) return null;
  const waiting = record.waiting.map(job);
  if (waiting.some(entry => entry === null)) return null;
  return { running, waiting: waiting as InterruptQueueJob[] };
}

/*
 * Several ComfyUIs (a pool, #369; the owner's answer 2026-12-15, option 1): one button that stops
 * the job on whichever ComfyUI is rendering it. Every member is read first. With more than one,
 * the question names the machine (host:port: members have no other name); with two or more
 * rendering it lists each running job with its machine and you pick (never guessed); a machine
 * that doesn't answer is said, and nothing there is stopped or claimed stopped. The stop goes to
 * the picked member only, for that job only (POST /api/comfyui/interrupt `runningPromptId`).
 */

/** One ComfyUI as GET /api/comfyui/interrupt?pool=1 answers it. */
export type InterruptMemberRead = {
  url: string;
  /** Its name in the question: host:port. */
  label: string;
  /** False: it didn't answer (nothing known about it; nothing there is stopped). */
  ok: boolean;
  running: InterruptQueueJob | null;
  waiting: InterruptQueueJob[];
};

export type InterruptPoolRead = { members: InterruptMemberRead[] };

/** One running job you can pick to stop. */
export type InterruptChoice = {
  url: string;
  promptId: string;
  /** The row: what runs, and where. */
  text: string;
  /** Under it: not Castcut's, or what its run does next. */
  note?: string;
};

/** What Stop this render stops. */
export type InterruptStop =
  /** Nothing can be stopped: only Close. */
  | { kind: 'none' }
  /** This job, on this ComfyUI only. */
  | { kind: 'job'; url: string; promptId: string }
  /** The one picked of these (none picked first). */
  | { kind: 'pick'; choices: InterruptChoice[] }
  /** One ComfyUI that couldn't be read: whatever it runs (as before #369). */
  | { kind: 'whatever-runs'; url?: string };

export type InterruptQuestion = InterruptConfirmText & { stop: InterruptStop };

const joinNames = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * The question and what it stops, from every ComfyUI as read (`null`: the read failed). `several`:
 * the page knows of more than one ComfyUI (said when the read fails); `url`: the one ComfyUI the
 * page uses, when there is no pool.
 */
export function interruptQuestion(
  read: InterruptPoolRead | null,
  known: KnownLookup = () => undefined,
  options: { several?: boolean; url?: string } = {}
): InterruptQuestion {
  const members = read?.members ?? [];
  if (members.length === 0 || (members.length === 1 && !members[0]!.ok)) {
    if (options.several) {
      return {
        title: "Couldn't check what's running on ComfyUI.",
        body: 'Nothing was stopped.',
        cancelLabel: INTERRUPT_CLOSE_LABEL,
        stop: { kind: 'none' },
      };
    }
    // One ComfyUI, not read: asked as before (#368), whatever it runs.
    const url = members[0]?.url ?? options.url;
    return {
      ...interruptConfirmText(null, known),
      stop: { kind: 'whatever-runs', ...(url ? { url } : {}) },
    };
  }
  if (members.length === 1) {
    const member = members[0]!;
    return {
      ...interruptConfirmText(member, known),
      stop: member.running
        ? { kind: 'job', url: member.url, promptId: member.running.promptId }
        : { kind: 'none' },
    };
  }

  const ours = oursFor(known);
  const reached = members.filter(member => member.ok);
  const unreached = members.filter(member => !member.ok).map(member => member.label);
  const waiting = waitingLines(
    reached.flatMap(member => member.waiting),
    ours
  );
  const unreachedLine = unreached.length
    ? [`Couldn't reach ${joinNames(unreached)}, so nothing there was checked or stopped.`]
    : [];
  const rendering = reached.filter(member => member.running);

  if (rendering.length === 0) {
    return {
      title: !unreached.length
        ? 'Nothing is rendering right now.'
        : reached.length
          ? `Nothing is rendering on ${joinNames(reached.map(member => member.label))}.`
          : "Couldn't reach any ComfyUI.",
      ...(unreached.length && reached.length
        ? { body: unreachedLine.join(' ') }
        : unreached.length
          ? { body: 'Nothing was checked or stopped.' }
          : {}),
      cancelLabel: INTERRUPT_CLOSE_LABEL,
      stop: { kind: 'none' },
    };
  }

  const labels = { confirmLabel: INTERRUPT_CONFIRM_LABEL, cancelLabel: INTERRUPT_CANCEL_LABEL };
  if (rendering.length === 1) {
    const member = rendering[0]!;
    const job = member.running!;
    const own = ours(job);
    const name = runningName(job, own, known);
    return {
      title: `Stop ${name ?? 'the running job'} on ${member.label}?`,
      body: [
        ...(own ? [] : [NOT_CASTCUT_LINE]),
        PROGRESS_LOST_LINE,
        ...(job.run && own ? [RUN_NEXT_TEXT[job.run]] : []),
        ...waiting,
        ...unreachedLine,
      ].join(' '),
      ...labels,
      stop: { kind: 'job', url: member.url, promptId: job.promptId },
    };
  }

  // Two or more rendering: each listed with its machine, and you pick.
  const choices: InterruptChoice[] = rendering.map(member => {
    const job = member.running!;
    const own = ours(job);
    const name = runningName(job, own, known);
    const note = !own ? NOT_CASTCUT_LINE : job.run ? RUN_NEXT_TEXT[job.run] : undefined;
    return {
      url: member.url,
      promptId: job.promptId,
      text: `${name ?? 'The running job'} on ${member.label}`,
      ...(note ? { note } : {}),
    };
  });
  return {
    title: `${rendering.length} machines are rendering. Which job do you want to stop?`,
    body: [
      PROGRESS_LOST_LINE,
      rendering.length === 2 ? 'The other job keeps running.' : 'The other jobs keep running.',
      ...waiting,
      ...unreachedLine,
    ].join(' '),
    ...labels,
    stop: { kind: 'pick', choices },
  };
}

/** Parses GET /api/comfyui/interrupt?pool=1's answer; null when it isn't one. */
export function parseInterruptPoolRead(raw: unknown): InterruptPoolRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { ok?: unknown; members?: unknown };
  if (record.ok !== true || !Array.isArray(record.members)) return null;
  const members: InterruptMemberRead[] = [];
  for (const value of record.members) {
    if (!value || typeof value !== 'object') return null;
    const { url, label, ok } = value as { url?: unknown; label?: unknown; ok?: unknown };
    if (typeof url !== 'string' || !url || typeof label !== 'string' || typeof ok !== 'boolean') {
      return null;
    }
    if (!ok) {
      members.push({ url, label: label.slice(0, 200), ok, running: null, waiting: [] });
      continue;
    }
    const queue = parseInterruptQueueRead({ ...(value as object), ok: true });
    if (!queue) return null;
    members.push({ url, label: label.slice(0, 200), ok, ...queue });
  }
  return { members };
}

/**
 * Reads every ComfyUI (GET /api/comfyui/interrupt?pool=1; with no pool, the one the page uses).
 * Null on any failure or timeout.
 */
export async function readInterruptPool(
  comfyUrl?: string,
  timeoutMs = 6000
): Promise<InterruptPoolRead | null> {
  try {
    const params = new URLSearchParams({ pool: '1' });
    if (comfyUrl?.trim()) params.set('comfyUrl', comfyUrl.trim());
    const response = await fetch(`/api/comfyui/interrupt?${params.toString()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return parseInterruptPoolRead(await response.json());
  } catch {
    return null;
  }
}
