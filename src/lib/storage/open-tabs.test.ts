/** #723: a tab knows whether Castcut is open in another one, and forgets one that is gone. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const load = createRequire(import.meta.url);
const FILE = load.resolve('./open-tabs');

/** A tab: its own window, document and copy of the module. */
class Tab {
  static open: Tab[] = [];
  static current: Tab | undefined;
  hears: Array<(event: { data: unknown }) => void> = [];
  sent: unknown[] = [];
  answers = true;
  visible = true;
  private events = new Map<string, Array<(event: unknown) => void>>();
  readonly lib: typeof import('./open-tabs');

  constructor({ visible = true } = {}) {
    this.visible = visible;
    Tab.open.push(this);
    delete load.cache[FILE];
    this.lib = this.in(() => load('./open-tabs'));
    this.in(() => this.lib.subscribeOpenTabs(() => undefined));
  }
  in<T>(work: () => T): T {
    const before = Tab.current;
    this.enter();
    try {
      return work();
    } finally {
      before?.enter();
    }
  }
  private enter(): void {
    Tab.current = this;
    const target = {
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        void this.events.set(type, [...(this.events.get(type) ?? []), listener]),
    };
    const visibilityState = this.visible ? 'visible' : 'hidden';
    Object.assign(globalThis, { window: target, document: { ...target, visibilityState } });
  }
  fire(type: string, event: object = {}): void {
    this.in(() => this.events.get(type)?.forEach(listener => listener(event)));
  }
  look(visible: boolean): void {
    this.visible = visible;
    this.fire('visibilitychange');
  }
  close(): void {
    this.fire('pagehide');
    this.answers = false;
  }
  crash(): void {
    this.answers = false;
  }
  get state() {
    return this.lib.otherTabState();
  }
  get shown(): boolean {
    return this.state === 'open';
  }
}

class Channel {
  private readonly tab = Tab.current!;
  postMessage(data: unknown): void {
    if (!this.tab.answers) return;
    this.tab.sent.push(data);
    for (const tab of Tab.open) {
      if (tab === this.tab || !tab.answers) continue;
      tab.in(() => tab.hears.forEach(hear => hear({ data })));
    }
  }
  addEventListener(_type: string, hear: (event: { data: unknown }) => void): void {
    this.tab.hears.push(hear);
  }
}

const real = globalThis.BroadcastChannel;
/** Time passes; an interval asks in the tab that set it (timers don't know their tab). */
const pass = (ms: number) => mock.timers.tick(ms);

describe('open in another tab (#723)', () => {
  beforeEach(() => {
    Tab.open = [];
    Tab.current = undefined;
    globalThis.BroadcastChannel = Channel as never;
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  });
  afterEach(() => {
    mock.timers.reset();
    globalThis.BroadcastChannel = real;
    for (const key of ['window', 'document']) delete (globalThis as Record<string, unknown>)[key];
  });

  it('one tab says nothing; with two, both say so', () => {
    const one = new Tab();
    pass(60_000);
    assert.equal(one.shown, false);
    const two = new Tab();
    assert.deepEqual([one.shown, two.shown], [true, true]);
    pass(60_000);
    assert.deepEqual([one.shown, two.shown], [true, true]);
  });

  it('a tab in the background answers and is told', () => {
    const one = new Tab({ visible: false });
    const two = new Tab();
    pass(60_000);
    assert.deepEqual([one.shown, two.shown], [true, true]);
  });

  it('goes when the other tabs have closed, and only with the last one', () => {
    const one = new Tab();
    const two = new Tab();
    const three = new Tab();
    two.close();
    assert.deepEqual([one.shown, three.shown], [true, true]);
    three.close();
    pass(5_000);
    assert.equal(one.shown, false);
  });

  it('goes soon after the other tab crashed', () => {
    const one = new Tab();
    const two = new Tab();
    two.crash();
    pass(5_000);
    assert.equal(one.shown, true, 'it may only be busy');
    pass(10_000);
    assert.equal(one.shown, false);
  });

  it('a tab looked at again forgets one that crashed meanwhile', () => {
    const one = new Tab();
    const two = new Tab();
    one.look(false);
    two.crash();
    pass(600_000);
    one.look(true);
    pass(10_000);
    assert.equal(one.shown, false);
  });

  it('put away, it stays away until another tab opens', () => {
    const one = new Tab();
    const two = new Tab();
    one.in(() => one.lib.putOtherTabNoticeAway());
    pass(60_000);
    assert.deepEqual([one.shown, two.shown], [false, true]);
    const three = new Tab();
    assert.deepEqual([one.shown, three.shown], [true, true]);
  });

  it('the other tab reloading doesn’t bring it back; one opened later does', () => {
    const one = new Tab();
    const two = new Tab();
    one.in(() => one.lib.putOtherTabNoticeAway());
    two.close();
    pass(3_000);
    const reloaded = new Tab();
    assert.deepEqual([one.shown, reloaded.shown], [false, true]);
    reloaded.close();
    pass(60_000);
    new Tab();
    assert.equal(one.shown, true);
  });

  it('a page kept by the browser’s Back button counts again when it is back', () => {
    const one = new Tab();
    const two = new Tab();
    two.close();
    pass(5_000);
    assert.equal(one.state, 'closed');
    two.answers = true;
    two.fire('pageshow', { persisted: true });
    assert.deepEqual([one.shown, two.shown], [true, true]);
  });

  it('the last tab says to reload once the other is closed, or has crashed', () => {
    for (const end of ['close', 'crash'] as const) {
      const one = new Tab();
      const two = new Tab();
      two[end]();
      pass(15_000);
      assert.equal(one.state, 'closed', end);
      pass(600_000);
      assert.equal(one.state, 'closed', end);
      one.in(() => one.lib.putOtherTabNoticeAway());
      assert.equal(one.state, null, end);
      one.close();
    }
  });

  it('says so though the notice was put away while both were open, and once', () => {
    const one = new Tab();
    const two = new Tab();
    one.in(() => one.lib.putOtherTabNoticeAway());
    two.close();
    pass(5_000);
    assert.equal(one.state, 'closed');
    one.in(() => one.lib.putOtherTabNoticeAway());
    pass(600_000);
    assert.equal(one.state, null);
    // Another one, which may save too: said again.
    new Tab().close();
    pass(5_000);
    assert.equal(one.state, 'closed');
  });

  it('a tab opened or reloaded after the other closed never says so', () => {
    const one = new Tab();
    const two = new Tab();
    two.close();
    one.close();
    const reloaded = new Tab();
    pass(600_000);
    assert.equal(reloaded.state, null);
  });

  it('the other tab reloading is not taken for closed', () => {
    const one = new Tab();
    const two = new Tab();
    two.close();
    pass(4_000);
    assert.equal(one.state, 'open');
    new Tab();
    pass(60_000);
    assert.equal(one.state, 'open');
  });

  it('tells the other tab a random id and nothing else', () => {
    const one = new Tab();
    new Tab();
    for (const message of one.sent as object[]) {
      assert.deepEqual(Object.keys(message).sort(), ['id', 'type']);
    }
  });

  it('a browser without tab messages: no notice, no error', () => {
    globalThis.BroadcastChannel = undefined as never;
    assert.equal(new Tab().state, null);
  });
});
