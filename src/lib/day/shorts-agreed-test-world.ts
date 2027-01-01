/**
 * Test-only: a stand-in server, browsers and pages around shorts-agreed.ts, with the truth beside
 * them. The checks see contents only (a content is its own fingerprint here). The truth knows which
 * version was made from which, so it can say when something a person made is gone, and whether a
 * question was needed. Not imported by the app.
 */
import {
  AGREED_LIMITS,
  answerCounts,
  answerRead,
  boundMemory,
  decideShort,
  heldAfterChoice,
  heldAfterSend,
  heldNow,
  memoryAfterAnswer,
  memoryAfterEdit,
  memoryAfterTaking,
  NEW_PART,
  NO_SENDS,
  partTaken,
  recordTaken,
  sendMade,
  withPartMemory,
  type AgreedLimits,
  type HeldPart,
  type PartMemory,
  type SendLog,
  type Verdict,
} from './shorts-agreed';

/** One version of a part. 0 is "no such part". */
type Version = number;
type Memory = Record<string, PartMemory>;
type StoredRecord = { tools: Record<string, Version>; updatedAt: number };
/** What a page that closes leaves behind of a change it hadn't stored. */
type Journal = { record: StoredRecord; memory?: Memory };

export type Browser = {
  id: string;
  /** Without IndexedDB the record goes to localStorage, which can be full. */
  localStorageOnly: boolean;
  full: boolean;
  stored?: StoredRecord;
  /** The memory, in a row of its own beside the record. */
  memory?: Memory;
  journals: Journal[];
};
export type Page = {
  browser: Browser;
  /** An older version of the app: it knows no memory. */
  old: boolean;
  open: boolean;
  record: StoredRecord;
  memory?: Memory;
  dirty: boolean;
  /** Pages save only once they have pulled. */
  pulled: boolean;
  log: SendLog;
  told: string[];
};
type AskedPart = { v: Version; memory?: PartMemory };
export type Message = {
  kind: 'pull' | 'save';
  page: Page;
  atStart: boolean;
  /** The page-exit send: its answer is never read. */
  flush: boolean;
  number: number;
  parts: Record<string, AskedPart>;
  answers?: Record<string, { verdict: Verdict | 'not kept' | 'refused'; live: Version }>;
};
export type Kept = { part: string; v: Version };
type ServerState = {
  live: Record<string, Version>;
  rows: Record<string, HeldPart>;
  kept: Kept[];
};

/** The two guards a test can take out, to see what they hold. */
export type Guards = { boundMemory: typeof boundMemory; answerCounts: typeof answerCounts };
export type WorldOptions = {
  guards?: Partial<Guards>;
  limits?: Partial<AgreedLimits>;
  /** How often a write of the memory's row fails while the record's own succeeds (0 to 1). */
  memoryFails?: number;
  /** Which of those writes. */
  seed?: number;
};

const copy = <T>(value: T): T => structuredClone(value);

/** Numbers from 0 to 1, the same for the same seed. */
export function randomNumbers(seed: number): () => number {
  let at = seed >>> 0;
  return () => {
    at = (at + 0x6d2b79f5) >>> 0;
    let t = at;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class World {
  private contents: string[] = [''];
  private parents: Version[][] = [[]];
  private clock = 0;
  server: ServerState = { live: {}, rows: {}, kept: [] };
  /** The kept table takes no new row. */
  keptFull = false;
  backup: ServerState | null = null;
  /** The next accepted save of this part has something joined in by the server. */
  joinNext: string | null = null;
  browsers: Browser[] = [];
  pages: Page[] = [];
  messages: Message[] = [];
  private dismissed = new Set<Version>();
  private everOnServer = new Set<Version>();
  private gone = new Set<Version>();
  /** What a person made that nobody holds, keeps or proved older: `step: content`. */
  lost: string[] = [];
  /** Gone before the design had it (a crash, a tab over another, a restore). */
  outside: string[] = [];
  /** A person's return to an older content that was taken back. */
  returnsUndone: string[] = [];
  /** Questions put: `needless` when one of the two was made from the other. */
  asks: Array<{ step: string; needless: boolean }> = [];
  /** Questions before every browser opened once more: none may come after. */
  askedBeforeLastRound = 0;
  private step = '';

  /** Called after each step, to look at. */
  trace?: (step: string) => void;

  private readonly guards: Guards;
  private readonly limits: AgreedLimits;
  private readonly memoryWriteFails: () => boolean;

  constructor({ guards, limits, memoryFails = 0, seed = 1 }: WorldOptions = {}) {
    this.guards = { boundMemory, answerCounts, ...guards };
    this.limits = { ...AGREED_LIMITS, ...limits };
    const next = randomNumbers(seed);
    this.memoryWriteFails = () => memoryFails > 0 && next() < memoryFails;
  }

  // ---- the truth
  private make(content: string, ...from: Version[]): Version {
    this.contents.push(content);
    this.parents.push(from);
    return this.contents.length - 1;
  }
  content = (v: Version | undefined): string => this.contents[v ?? 0]!;
  private family(v: Version): Set<Version> {
    const seen = new Set<Version>();
    const todo = [v];
    while (todo.length) {
      const at = todo.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      todo.push(...this.parents[at]!);
    }
    return seen;
  }
  private holders(): Set<Version> {
    const all = [...Object.values(this.server.live), ...this.server.kept.map(row => row.v)];
    const records: StoredRecord[] = this.pages.filter(page => page.open).map(page => page.record);
    for (const { stored, journals } of this.browsers)
      records.push(...(stored ? [stored] : []), ...journals.map(left => left.record));
    for (const record of records) all.push(...Object.values(record.tools));
    for (const message of this.messages)
      if (message.kind === 'save' && !message.answers)
        all.push(...Object.values(message.parts).map(part => part.v));
    return new Set([...all, ...this.dismissed]);
  }
  /** Runs one step and looks at what it cost. `may`: what that step may lose by itself. */
  private run(step: string, act: () => void, may?: 'unsent' | 'all'): void {
    this.step = step;
    act();
    this.trace?.(step);
    const alive = new Set<Version>();
    const same = new Set<string>();
    const holders = this.holders();
    for (const holder of holders) same.add(this.content(holder));
    // A content put back by hand is the same as the one it went back to, wherever that is held.
    this.contents.forEach((content, v) => {
      if (content && same.has(content)) for (const older of this.family(v)) alive.add(older);
    });
    const olderContents = new Set([...alive].map(this.content));
    const left: Version[] = [];
    for (let v = 1; v < this.contents.length; v += 1)
      if (this.content(v) && !alive.has(v)) left.push(v);
    // Put back by hand to an older content, and that return is gone: what it left goes with it.
    const returns = left.filter(v => olderContents.has(this.content(v)));
    for (const v of left) {
      if (this.gone.has(v)) continue;
      this.gone.add(v);
      const line = `${step}: ${this.content(v)}`;
      if (returns.some(back => this.family(back).has(v))) this.returnsUndone.push(line);
      else if (may === 'all' || (may === 'unsent' && !this.everOnServer.has(v)))
        this.outside.push(line);
      else this.lost.push(line);
    }
  }

  private store(page: Page): void {
    const { browser } = page;
    browser.stored = copy(page.record);
    if (page.old || this.memoryWriteFails()) return;
    if (page.memory) browser.memory = copy(page.memory);
    else delete browser.memory;
  }
  /** What a memory says about the record beside it. */
  private bound(record: StoredRecord, memory: Memory | undefined): Memory | undefined {
    const parts = Object.entries(memory ?? {}).filter(([part, entry]) =>
      this.guards.boundMemory(entry, this.content(record.tools[part]))
    );
    return parts.length ? copy(Object.fromEntries(parts)) : undefined;
  }
  /** The memory a page that opened now would have. */
  storedMemory = (browser: Browser): Memory | undefined =>
    browser.stored && this.bound(browser.stored, browser.memory);

  // ---- browsers and pages
  browser(id: string, options: Partial<Browser> = {}): Browser {
    const made = { id, localStorageOnly: false, full: false, journals: [], ...options };
    this.browsers.push(made);
    return made;
  }
  /** Opens a page: the stored record, then the journals pages left, oldest first. */
  open(browser: Browser, options: { old?: boolean } = {}): Page {
    const page: Page = {
      browser,
      old: options.old ?? false,
      open: true,
      record: copy(browser.stored ?? { tools: {}, updatedAt: 0 }),
      dirty: false,
      pulled: options.old ?? false,
      log: NO_SENDS,
      told: [],
    };
    if (!page.old) page.memory = this.storedMemory(browser);
    this.run(
      `open ${browser.id}`,
      () => {
        for (const { record, memory } of browser.journals) {
          if (page.record.updatedAt > record.updatedAt) continue;
          page.record = copy(record);
          if (!page.old) page.memory = this.bound(record, memory);
          page.dirty = true;
        }
        browser.journals = [];
        this.pages.push(page);
      },
      'unsent'
    );
    return page;
  }
  private write(page: Page, tools: Record<string, Version>): void {
    this.clock += 1;
    page.record = { tools, updatedAt: this.clock };
    page.dirty = true;
  }
  private remember(page: Page, part: string, memory: PartMemory | undefined): void {
    if (memory) page.memory = withPartMemory(page.memory ?? {}, part, memory, this.limits);
  }
  /**
   * A person changes a part. A content that was there before is a return to it, '' empties it
   * (`by: 'app'`: it came out empty, and nobody asked for that).
   */
  edit(page: Page, part: string, content: string, by: 'person' | 'app' = 'person'): void {
    this.run(`edit ${page.browser.id}`, () => {
      const before = page.record.tools[part] ?? 0;
      const replaced = this.content(before);
      if (replaced === content) return;
      // What a person empties isn't lost.
      if (!content) this.dismissed.add(before);
      this.write(page, { ...page.record.tools, [part]: this.make(content, before) });
      if (!page.memory) return;
      const known = page.memory[part] ?? { ...NEW_PART, here: replaced };
      this.remember(
        page,
        part,
        memoryAfterEdit(known, content, { emptied: by === 'person', limits: this.limits })
      );
    });
  }
  /** Any other setting: the whole record is written again. */
  otherSetting(page: Page): void {
    this.run(`other setting ${page.browser.id}`, () => this.write(page, page.record.tools));
  }
  /** The record goes into the browser's store, over whatever another tab wrote. */
  persist(page: Page): void {
    this.run(
      `persist ${page.browser.id}`,
      () => {
        if (!page.dirty) return;
        if (page.browser.localStorageOnly && page.browser.full) {
          page.told.push('not saved in this browser');
          return;
        }
        this.store(page);
        page.dirty = false;
      },
      'unsent'
    );
  }
  /** Another tab saved: its record is read, unless this page has a write of its own waiting. */
  tabSync(page: Page): void {
    this.run(
      `tab sync ${page.browser.id}`,
      () => {
        const { stored } = page.browser;
        if (page.dirty || !stored || stored.updatedAt === page.record.updatedAt) return;
        page.record = copy(stored);
        page.memory = page.old ? undefined : this.storedMemory(page.browser);
        page.log = recordTaken(page.log);
      },
      'unsent'
    );
  }
  crash(page: Page): void {
    this.run(`crash ${page.browser.id}`, () => void (page.open = false), 'unsent');
  }
  /** The page goes: a journal of what isn't stored, and the exit send, whose answer nobody reads. */
  close(page: Page): Message | undefined {
    let sent: Message | undefined;
    this.run(
      `close ${page.browser.id}`,
      () => {
        if (page.dirty && !page.browser.full)
          page.browser.journals.push({
            record: copy(page.record),
            ...(page.memory && !this.memoryWriteFails() ? { memory: copy(page.memory) } : {}),
          });
        if (page.pulled) sent = this.request(page, 'save', { flush: true });
        page.open = false;
      },
      'unsent'
    );
    return sent;
  }

  // ---- messages
  private request(
    page: Page,
    kind: Message['kind'],
    options: { flush?: boolean; atStart?: boolean; only?: string[] } = {}
  ): Message {
    page.log = sendMade(page.log);
    const parts: Record<string, AskedPart> = {};
    for (const [part, v] of Object.entries(page.record.tools)) {
      if (options.only && !options.only.includes(part)) continue;
      const memory = page.memory?.[part];
      parts[part] = { v, ...(memory ? { memory: copy(memory) } : {}) };
    }
    const message: Message = {
      kind,
      page,
      atStart: options.atStart ?? false,
      flush: options.flush ?? false,
      number: page.log.made,
      parts,
    };
    this.messages.push(message);
    return message;
  }
  pull(page: Page): Message {
    return this.request(page, 'pull', { atStart: true });
  }
  save(page: Page): Message | undefined {
    return page.pulled ? this.request(page, 'save') : undefined;
  }
  /** It never arrives, or its answer doesn't. */
  drop(message: Message): void {
    this.run(
      'drop',
      () => void (this.messages = this.messages.filter(entry => entry !== message)),
      'unsent'
    );
  }

  // ---- the server
  private row(part: string): HeldPart {
    const found = this.content(this.server.live[part]);
    return (this.server.rows[part] = heldNow(this.server.rows[part], found, this.limits));
  }
  private keep(part: string, { v, memory }: AskedPart): boolean {
    const content = this.content(v);
    const rows = this.server.kept.filter(row => row.part === part);
    if (rows.some(row => this.content(row.v) === content)) return true;
    const known = [...(memory?.sent ?? []), ...(memory?.base ? [memory.base] : [])];
    const same = rows.find(row => known.includes(this.content(row.v)));
    if (same) same.v = v;
    else if (this.keptFull) return false;
    else {
      this.server.kept.push({ part, v });
      const live = this.server.live[part]!;
      this.asks.push({
        step: this.step,
        needless: this.family(v).has(live) || this.family(live).has(v),
      });
    }
    this.everOnServer.add(v);
    return true;
  }
  /** The server takes a message and answers. Table and content change together. */
  deliver(message: Message): void {
    const what = message.flush ? 'exit send' : message.kind;
    const { parts, page } = message;
    this.run(
      `${what} of ${page.browser.id} arrives`,
      () => {
        const answers: NonNullable<Message['answers']> = {};
        message.answers = answers;
        if (page.old) {
          const live = (part: string) => this.server.live[part] ?? 0;
          const differs = Object.entries(parts).some(
            ([part, { v }]) => this.content(v) !== this.content(live(part))
          );
          for (const part of Object.keys(parts))
            answers[part] = { verdict: differs ? 'refused' : 'same', live: live(part) };
          return;
        }
        const names = new Set([...Object.keys(parts), ...Object.keys(this.server.live)]);
        for (const part of names) {
          // Missing never counts as changed: only a pull hears of a part it doesn't have.
          if (message.kind === 'save' && !parts[part]) continue;
          const asked = parts[part] ?? { v: 0 };
          const row = this.row(part);
          const here = this.content(asked.v);
          let verdict: Verdict | 'not kept' = decideShort({ here, memory: asked.memory }, row);
          if (message.kind === 'save' && verdict === 'ours') {
            let v = asked.v;
            this.everOnServer.add(v);
            if (this.joinNext === part) {
              this.joinNext = null;
              v = this.make(`${here}+joined`, asked.v, this.server.live[part] ?? 0);
            }
            this.server.live[part] = v;
            this.everOnServer.add(v);
            this.server.rows[part] = heldAfterSend(
              row,
              { here, sent: asked.memory?.sent, live: this.content(v) },
              this.limits
            );
          }
          if (message.kind === 'save' && verdict === 'ask' && !this.keep(part, asked))
            verdict = 'not kept';
          answers[part] = { verdict, live: this.server.live[part] ?? 0 };
        }
        // A refused save keeps nothing: what only that send still held is gone with it.
      },
      page.old || this.keptFull ? 'unsent' : undefined
    );
  }
  /** The page reads an answer (never an exit send's, nor once it is gone). */
  read(message: Message): void {
    const { page, answers } = message;
    this.messages = this.messages.filter(entry => entry !== message);
    if (!page.open || message.flush || !answers) return;
    this.run(`${page.browser.id} reads the answer to a ${message.kind}`, () => {
      page.log = answerRead(page.log, message.number);
      if (page.old) {
        if (Object.values(answers).some(answer => answer.verdict === 'refused'))
          page.told.push('refused: reload');
        return;
      }
      page.pulled = true;
      const toKeep: string[] = [];
      for (const [part, { verdict, live }] of Object.entries(answers)) {
        if (!this.guards.answerCounts(page.log, message.number, part)) continue;
        const asked = message.parts[part]?.v ?? 0;
        const unedited = (page.record.tools[part] ?? 0) === asked;
        const kept = verdict === 'ask' && message.kind === 'save';
        if (verdict === 'not kept') page.told.push('not saved: could not keep both');
        else if (message.atStart && (verdict === 'server' || kept)) {
          if (unedited) this.take(page, part, live);
        } else if (message.atStart && verdict === 'ask') toKeep.push(part);
        else if (message.kind === 'save' || verdict === 'same')
          this.agree(page, part, this.content(asked), this.content(live));
      }
      // Only the server keeps copies: ours goes there, and only its answer lets the page take.
      if (toKeep.length) this.request(page, 'save', { atStart: true, only: toKeep });
    });
  }
  private take(page: Page, part: string, live: Version): void {
    const clean = !page.dirty && page.browser.stored?.updatedAt === page.record.updatedAt;
    this.write(page, { ...page.record.tools, [part]: live });
    this.remember(page, part, memoryAfterTaking(this.content(live)));
    page.log = partTaken(page.log, part);
    if (clean) {
      this.store(page);
      page.dirty = false;
    }
  }
  private agree(page: Page, part: string, sent: string, live: string): void {
    const here = this.content(page.record.tools[part]);
    const next = memoryAfterAnswer(page.memory?.[part], { here, sent, live });
    if (!next) return;
    this.remember(page, part, next);
    // The stored memory follows only if the record beside it is this page's.
    const { stored } = page.browser;
    if (
      stored?.updatedAt === page.record.updatedAt &&
      this.content(stored.tools[part]) === here &&
      !this.memoryWriteFails()
    )
      page.browser.memory = { ...page.browser.memory, [part]: copy(next) };
  }

  // ---- what people do on the server's side
  takeBackup(): void {
    this.backup = copy(this.server);
  }
  /** The whole folder comes back, or (an old version put it there) only the stored content. */
  restore(only?: 'content'): void {
    const { backup } = this;
    if (!backup) return;
    this.run(
      'server restored',
      () => {
        this.server = only ? { ...this.server, live: copy(backup.live) } : copy(backup);
        // What came later never reached this server.
        this.everOnServer = new Set(
          [...Object.values(this.server.live), ...this.server.kept.map(row => row.v)].flatMap(v => [
            ...this.family(v),
          ])
        );
      },
      'all'
    );
  }
  /** The person answers the question about a kept copy. */
  choose(row: Kept, which: 'live' | 'kept'): void {
    this.run('the person chooses', () => {
      const live = this.server.live[row.part] ?? 0;
      this.server.kept = this.server.kept.filter(entry => entry !== row);
      this.dismissed.add(which === 'live' ? row.v : live);
      const chosen = which === 'live' ? live : row.v;
      const other = which === 'live' ? row.v : live;
      const part = this.row(row.part);
      this.server.live[row.part] = chosen;
      this.everOnServer.add(chosen);
      this.server.rows[row.part] = heldAfterChoice(
        part,
        { live: this.content(chosen), others: [this.content(other)] },
        this.limits
      );
    });
  }
  /** An old version of the app takes a page's save: it writes the content and knows no table. */
  oldServerTakes(page: Page): void {
    this.run(
      'old server takes a save',
      () => {
        for (const [part, v] of Object.entries(page.record.tools)) {
          this.server.live[part] = v;
          this.everOnServer.add(v);
        }
      },
      'all'
    );
  }

  // ---- shorthands
  /** Arrives, and its answer is read. */
  answer(message: Message | undefined): void {
    if (!message) return;
    if (!message.answers) this.deliver(message);
    this.read(message);
  }
  /** Reads a start's answers, the one about the copy it sends included. */
  finishStart(page: Page): void {
    for (let turn = 0; turn < 3; turn += 1)
      for (const message of this.messages.filter(entry => entry.page === page && entry.atStart))
        this.answer(message);
  }
  /** A page opened with its start done and stored. */
  start(browser: Browser): Page {
    const page = this.open(browser);
    this.pull(page);
    this.finishStart(page);
    this.persist(page);
    return page;
  }
  /** Everything arrives, every page closes, then every browser opens, saves and closes, twice. */
  settle(): void {
    for (const message of [...this.messages]) this.answer(message);
    for (const page of this.pages.filter(entry => entry.open)) {
      if (!page.pulled) this.pull(page);
      this.finishStart(page);
      this.persist(page);
      this.answer(this.save(page));
      this.answer(this.close(page));
    }
    for (let round = 0; round < 2; round += 1) {
      this.askedBeforeLastRound = this.asks.length;
      for (const browser of this.browsers) {
        const page = this.start(browser);
        this.answer(this.save(page));
        this.persist(page);
        this.answer(this.close(page));
      }
    }
  }
  /** What a person finds: the server's, the copies kept beside it, and this browser's. */
  finds(browser: Browser, part = 'short') {
    return {
      live: this.content(this.server.live[part]),
      kept: this.server.kept.filter(row => row.part === part).map(row => this.content(row.v)),
      here: this.content(browser.stored?.tools[part]),
    };
  }
}
