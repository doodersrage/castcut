/**
 * Server: the adult check asked beforehand about the older stills in the Gallery whose picture read
 * alone isn't enough (stillNeedOf), so that they don't wait for it on their way out.
 *
 * - When: only while every ComfyUI the app uses has been idle for ten minutes, no server run
 *   renders, no language model call is going and no picture someone asked for is being checked. It
 *   looks again between pictures, and once a minute while it waits.
 * - What: each picture by the very path its way out takes (untracedFileState, keptCopyLeaving): the
 *   same questions, answers and holds.
 * - With: the vision model the settings name, never one it only found. It never asks ComfyUI to let
 *   go of memory, and unloads nothing.
 * - Its place is the stored answers: a restart goes on where it stopped, and one that has an answer
 *   isn't asked again.
 */

type NamedFile = { filename: string; subfolder: string; type: string };

export type OlderPicture = {
  owner: string;
  entryId: string;
  index: number;
  key: string;
  /** ComfyUI's file; null: the app's own copy only. */
  file: NamedFile | null;
};

export type OlderPicturesDeps = {
  /** Every such picture, answered or not. */
  list: () => Promise<OlderPicture[]>;
  /** Is there an answer on record? */
  answered: (picture: OlderPicture) => boolean;
  /** Ask about it. false: it couldn't be read. 'silent': no model answered. */
  ask: (picture: OlderPicture) => Promise<boolean | 'silent'>;
  /** The vision model the settings name. */
  model: () => string | undefined;
  idle: () => Promise<boolean>;
  /** How many replies a model has given, to any check. */
  replies: () => number;
  /** It is a picture that gets no answer, not the model: no notice says otherwise. */
  modelAnswers: () => void;
};

export type OlderPicturesStatus = {
  state: 'off' | 'checking' | 'waiting' | 'no model' | 'silent' | 'done';
  checked: number;
  total: number;
  /** Left for their way out, or the next start: not read, no usable answer, or refused. */
  unread: number;
};

/** On globalThis: instrumentation starts it, and routes read it with their own copy of this module. */
type Holder = { status: OlderPicturesStatus; going: Promise<void> | null };
const pass: Holder = ((globalThis as { __castcutOlderPictures?: Holder }).__castcutOlderPictures ??=
  {
    status: { state: 'off', checked: 0, total: 0, unread: 0 },
    going: null,
  });

export const olderPicturesStatus = (): OlderPicturesStatus => ({ ...pass.status });

/** "Checking older pictures: 40 of 200", and what it waits for; '' when it isn't going. */
export function olderPicturesLine(status = olderPicturesStatus()): string {
  const { state, checked, total } = status;
  if (state === 'off' || state === 'done' || checked >= total) return '';
  const said = `Checking older pictures: ${checked.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
  if (state === 'waiting') return `${said} (goes on once ComfyUI has been idle for 10 minutes)`;
  if (state === 'no model')
    return `${said} (needs a vision model named in the settings: LLM_VISION_MODEL)`;
  if (state === 'silent') return `${said} (waits for the vision model, which didn’t answer)`;
  return said;
}

const RETRY_MS = 60_000;
/** Silent this often in a row, a picture is set aside for the next one. */
const SILENCES = 3;
/** Between two looks when only those are left. */
const ASIDE_RETRY_MS = 10 * 60_000;
const pause = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms).unref?.();
  });

/** Lets other requests be answered, once this has gone on for a while: called between two pictures. */
function givesTurns(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < 25) return;
    await new Promise(resolve => setImmediate(resolve));
    since = performance.now();
  };
}

/** Start it. One at a time; false: it is going. */
export function startOlderPicturesCheck(
  deps: OlderPicturesDeps,
  options: { sleep?: (ms: number) => Promise<void>; onFailed?: (error: unknown) => void } = {}
): boolean {
  if (pass.going) return false;
  const sleep = options.sleep ?? pause;
  const say = (now: Partial<OlderPicturesStatus>) => (pass.status = { ...pass.status, ...now });
  pass.going = (async () => {
    const all = await deps.list();
    let left: OlderPicture[] = [];
    const turn = givesTurns();
    for (const picture of all) {
      await turn();
      if (!deps.answered(picture)) left.push(picture);
    }
    say({ state: 'waiting', total: all.length, checked: all.length - left.length, unread: 0 });
    const giveUp = (count: number) => say({ unread: pass.status.unread + count });
    /** No model answered about it: how often in a row, and how many replies had come by then. */
    const silences = new Map<string, { times: number; heard: number }>();
    /** Three times in a row. */
    let aside: OlderPicture[] = [];
    let rested = false;
    while (true) {
      // Others were answered since: it is this picture, not the model.
      const refused = aside.filter(({ key }) => deps.replies() > silences.get(key)!.heard);
      if (refused.length > 0) {
        aside = aside.filter(picture => !refused.includes(picture));
        giveUp(refused.length);
        deps.modelAnswers();
      }
      const slow = left.length === 0;
      if (slow && aside.length === 0) break;
      if (slow && !rested) {
        say({ state: 'silent' });
        await sleep(ASIDE_RETRY_MS);
        rested = true;
        continue;
      }
      const picture = (slow ? aside : left)[0]!;
      const next = () => {
        if (slow) aside = aside.slice(1);
        else left = left.slice(1);
      };
      // Asked about on its way out meanwhile, or with another of its entry's.
      if (!deps.answered(picture)) {
        if (!deps.model()) {
          say({ state: 'no model' });
          await sleep(RETRY_MS);
          continue;
        }
        if (!(await deps.idle())) {
          say({ state: 'waiting' });
          await sleep(RETRY_MS);
          continue;
        }
        say({ state: 'checking' });
        const put = await deps.ask(picture);
        if (put === 'silent' && !deps.answered(picture)) {
          const silence = silences.get(picture.key) ?? { times: 0, heard: deps.replies() };
          silence.times += 1;
          silences.set(picture.key, silence);
          say({ state: 'silent' });
          if (slow || silence.times >= SILENCES) {
            next();
            aside = [...aside, picture];
            rested = false;
          }
          if (!slow) await sleep(RETRY_MS);
          continue;
        }
        // It couldn't be read, or the reply said nothing: it is asked about on its way out.
        if (!put || !deps.answered(picture)) {
          next();
          giveUp(1);
          continue;
        }
      }
      next();
      say({ checked: pass.status.checked + 1 });
    }
    say({ state: 'done' });
    if (all.length > 0)
      console.info(
        `[older-pictures] checked ${pass.status.checked} of ${all.length}; ${pass.status.unread} got no answer`
      );
  })()
    .catch((error: unknown) => {
      say({ state: 'off' });
      console.error('[older-pictures] stopped:', error);
      options.onFailed?.(error);
    })
    .finally(() => {
      pass.going = null;
    });
  return true;
}

/** Tests wait on it. */
export const olderPicturesGoing = (): Promise<void> | null => pass.going;

/* ---- the server's own ---- */

export const COMFY_IDLE_MS = 10 * 60_000;

/** Since when a ComfyUI was seen with nothing to do, by address. */
const quietSince = new Map<string, number>();

type History = Record<
  string,
  { status?: { messages?: [string, { timestamp?: number } | undefined][] } } | undefined
>;

/**
 * Has this ComfyUI had nothing to do for ten minutes: nothing queued, and its last job ended that
 * long ago? When it can't say when that was, it has to be seen idle for as long. null: no answer.
 */
export async function comfyIdleLongEnough(
  baseUrl: string,
  now = Date.now(),
  get: typeof fetch = fetch
): Promise<boolean | null> {
  const read = async (path: string) => {
    const response = await get(`${baseUrl}${path}`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'manual',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as unknown;
  };
  let queue: { queue_running?: unknown[]; queue_pending?: unknown[] };
  try {
    queue = (await read('/queue')) as typeof queue;
    if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending))
      throw new Error('no queue');
  } catch {
    quietSince.delete(baseUrl);
    return null;
  }
  if (queue.queue_running!.length + queue.queue_pending!.length > 0) {
    quietSince.delete(baseUrl);
    return false;
  }
  const seen = quietSince.get(baseUrl) ?? now;
  quietSince.set(baseUrl, seen);
  let ended = 0;
  try {
    const history = (await read('/history?max_items=24')) as History;
    for (const job of Object.values(history))
      for (const [, data] of job?.status?.messages ?? [])
        ended = Math.max(ended, Number(data?.timestamp) || 0);
  } catch {
    ended = 0;
  }
  return now - (ended || seen) >= COMFY_IDLE_MS;
}

/** Tests: forget what was seen. */
export function resetOlderPicturesForTests(): void {
  quietSince.clear();
  pass.status = { state: 'off', checked: 0, total: 0, unread: 0 };
}

/** What the server lists, asks and waits for. `idle` and `model`: a test's stand-ins. */
export async function olderPicturesDeps(
  stand: Partial<Pick<OlderPicturesDeps, 'idle' | 'model'>> = {}
): Promise<OlderPicturesDeps> {
  const [
    db,
    register,
    untraced,
    verdicts,
    reads,
    kept,
    held,
    media,
    release,
    client,
    pool,
    llm,
    auto,
    bg,
  ] = await Promise.all([
    import('@/lib/sqlite/studio-db'),
    import('@/lib/sqlite/adult-held'),
    import('./untraced-file-check-server'),
    import('./server-verdict-server'),
    import('@/lib/comfyui/file-read-server'),
    import('./kept-copy-server'),
    import('@/lib/gallery/adult-held-server'),
    import('@/lib/gallery/media-store'),
    import('./adult-release-server'),
    import('@/lib/comfyui/client'),
    import('@/lib/comfyui/pool'),
    import('@/lib/llm/backpressure'),
    import('@/lib/vision/model-auto'),
    import('./background-picture-check-server'),
  ]);
  const { sha256Hex } = await import('@/lib/gallery/adult-seal-server');
  const { sawNobodyIn } = await import('./untraced-file-check');
  const { adultModelReplies, adultModelSilences, noModelAnswered, noteAdultModel } =
    await import('./adult-check-model-server');
  /** By key: its content has its answer under another name, so nothing was asked. */
  const goes = new Set<string>();

  const list = async () => {
    const database = db.getStudioDb();
    // (From an index alone: the rows themselves are read one at a time.)
    const rows = database
      .prepare(
        'SELECT rowid AS at, completed_at AS ended, queued_at AS asked, owner FROM gallery_entries'
      )
      .all() as { at: number; ended: number | null; asked: number | null; owner: string }[];
    const time = (row: (typeof rows)[number]) => row.ended ?? row.asked ?? 0;
    rows.sort((a, b) => time(b) - time(a));
    const idOf = database.prepare('SELECT id FROM gallery_entries WHERE rowid = ?');
    const found = new Map<string, OlderPicture>();
    const turn = givesTurns();
    for (const owner of new Set(rows.map(row => row.owner)))
      await register.readRowsNamingFilesAhead(owner, turn);
    for (const { owner, at } of rows) {
      await turn();
      const id = (idOf.get(at) as { id: string } | undefined)?.id;
      if (id === undefined) continue;
      for (const picture of kept.stillsOfEntry(owner, id)) {
        const { key, name } = picture;
        if (found.has(key)) continue;
        const need = untraced.stillNeedOf(key, { name, of: id });
        if (need.clean || need.clip) continue;
        found.set(key, { owner, entryId: id, index: picture.index, key, file: picture.file });
      }
    }
    return [...found.values()];
  };

  const answered = ({ key, entryId }: OlderPicture) => {
    if (goes.has(key)) return true;
    const need = untraced.stillNeedOf(key, { of: entryId });
    // (Known by now as a clip, by its bytes.)
    if (need.clean || need.clip) return true;
    if (verdicts.gateWithheldFile(key) || verdicts.noUnderKey(key)) return true;
    return verdicts.gateAnswersOnFile(key).some(
      answer =>
        verdicts.stillAnswered(answer, { full: need.full, bare: need.skin }) ||
        // (Passed on age before: asked about again on its way out, not all at once here.)
        answer.earlier !== undefined ||
        (answer.asked.has('bare') &&
          answer.state === 'pending' &&
          (verdicts.bareAnswerStands(answer) ||
            verdicts.ageUnsettled(answer) ||
            sawNobodyIn(answer.why)))
    );
  };

  const ask = async (picture: OlderPicture) => {
    const { owner, entryId, index, key, file } = picture;
    const where = { userId: owner || null, entryId, index };
    const before = adultModelSilences();
    return untraced.askQuietly(async () => {
      const read = file ? await release.readServerComfyFileBytes(file) : 'gone';
      const bytes = typeof read === 'string' ? media.readGalleryOriginalFile(where)?.buffer : read;
      // (Only a small copy left: that is checked as itself, on its way out.)
      if (!bytes) return false;
      // It waits for good, by its content under another name: that is its answer.
      if (verdicts.unsettledContents().has(sha256Hex(bytes))) {
        goes.add(key);
        return true;
      }
      const state = file ? stateOf(file, bytes) : null;
      // The app's own copy, by the way it goes.
      const verdict =
        state === null
          ? await kept.keptCopyLeaving({
              ...{ owner: owner || null, entryId, comfyUrl: client.getComfyUiBaseUrl() },
              index: held.adultHeldIndexFor(owner || null),
            })
          : null;
      await untraced.untracedChecksIdle();
      if (state === 'clear' || verdict === 'go' || verdict === 'adult') goes.add(key);
      // (Or another check of it was silent a moment ago, so that nothing was asked now.)
      const last = verdicts.readGateVerdict(verdicts.gateKeyOf(key), sha256Hex(bytes));
      return adultModelSilences() > before || noModelAnswered(last?.why) ? 'silent' : true;
    });
  };
  const stateOf = (file: NamedFile, bytes: Uint8Array) =>
    reads.untracedFileState({
      ...{ file, sha256: sha256Hex(bytes), contentType: null, bytes, traced: true },
      load: async () => {
        const again = await release.readServerComfyFileBytes(file);
        return typeof again === 'string' ? bytes : again;
      },
    });

  return {
    list,
    answered,
    ask,
    replies: adultModelReplies,
    modelAnswers: () => noteAdultModel(true),
    model: stand.model ?? auto.namedVisionModel,
    idle:
      stand.idle ??
      (async () => {
        const free = () =>
          !bg.serverRunRendering() && !llm.isLlmInUse() && !untraced.askedPictureCheckGoing();
        if (!free()) return false;
        const own = client.getComfyUiBaseUrl();
        for (const url of new Set([own, ...pool.parseComfyUiPool()])) {
          const idle = await comfyIdleLongEnough(url.replace(/\/+$/, ''));
          // Another one of the app's that is off does nothing now; its own has to answer.
          if (idle === false || (idle === null && url === own)) return false;
        }
        return free();
      }),
  };
}

/**
 * At server start (instrumentation-node.ts). One that can't start, or stops, is said to the
 * administrator (`notice`). Never throws.
 */
export async function startOlderPicturesAtStartup(
  notice: (input: { key: string; title: string; reason: string }) => unknown
): Promise<void> {
  const failed = (error: unknown) => {
    const detail = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '');
    void notice({
      key: 'older-pictures-check',
      title: 'The check of the older pictures stopped',
      reason: `${detail}. The ones left are checked before they leave the app. Restarting the app starts it again.`,
    });
  };
  try {
    const { nudityClassifierEnabled } = await import('./nudity-classifier');
    if (!nudityClassifierEnabled()) return;
    startOlderPicturesCheck(await olderPicturesDeps(), { onFailed: failed });
  } catch (error) {
    console.error('[older-pictures] did not start:', error);
    failed(error);
  }
}
