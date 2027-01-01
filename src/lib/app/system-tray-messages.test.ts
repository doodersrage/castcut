import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

let toastPreference: string | null = null;
mock.module('../storage/browser-storage', {
  namedExports: {
    readBrowserString: () => toastPreference,
    writeBrowserString: (_key: string, value: string) => {
      toastPreference = value;
    },
  },
});

type FakeWindow = {
  dispatchEvent: (event: unknown) => void;
  setTimeout: (fn: () => void, ms: number) => number;
  events: { type: string; detail: unknown }[];
  timers: { fn: () => void; ms: number }[];
};

function installWindow(): FakeWindow {
  const events: { type: string; detail: unknown }[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const fakeWindow: FakeWindow = {
    events,
    timers,
    dispatchEvent: (event: unknown) => {
      const e = event as { type: string; detail: unknown };
      events.push({ type: e.type, detail: e.detail });
    },
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length;
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  return fakeWindow;
}

describe('system tray messages (the one notice store)', async () => {
  const {
    SYSTEM_TRAY_MESSAGES_EVENT,
    clearSystemTrayMessages,
    dismissSystemTrayMessage,
    getSystemTrayMessages,
    getSystemTrayMessagesSnapshot,
    SYSTEM_TRAY_RESUME_GRACE_MS,
    holdSystemTrayMessages,
    pushSystemTrayMessage,
    subscribeSystemTrayMessages,
  } = await import('./system-tray-messages');

  afterEach(() => {
    clearSystemTrayMessages();
    toastPreference = null;
    delete (globalThis as { window?: unknown }).window;
  });

  it('keeps an action callback (an Undo) with its label', () => {
    installWindow();
    let undone = 0;
    pushSystemTrayMessage({
      text: 'Snapshot removed',
      action: { label: ' Undo ', onClick: () => (undone += 1) },
    });
    const [message] = getSystemTrayMessages();
    assert.equal(message?.actionLabel, 'Undo');
    message?.onAction?.();
    assert.equal(undone, 1);
  });

  it('returns null without a window, for blank text, or when notices are muted', () => {
    assert.equal(pushSystemTrayMessage({ text: 'hi' }), null);
    installWindow();
    assert.equal(pushSystemTrayMessage({ text: '   ' }), null);
    toastPreference = '0';
    assert.equal(pushSystemTrayMessage({ text: 'hello' }), null);
  });

  it('pushes newest first, keeps four, and emits the window event', () => {
    const win = installWindow();
    for (const text of ['one', 'two', 'three', 'four', 'five']) {
      pushSystemTrayMessage({ text });
    }
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['five', 'four', 'three', 'two']
    );
    assert.equal(win.events[0]!.type, SYSTEM_TRAY_MESSAGES_EVENT);
  });

  it('newer notices never push out one with its own buttons', () => {
    installWindow();
    pushSystemTrayMessage({ text: 'not saved', ttlMs: 0, buttons: [{ label: 'Retry', onClick() {} }] });
    for (const text of ['one', 'two', 'three', 'four', 'five']) pushSystemTrayMessage({ text });
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['five', 'four', 'three', 'two', 'not saved']
    );
  });

  it('keeps every notice with buttons even past MAX_VISIBLE (#963)', () => {
    installWindow();
    const buttons = [{ label: 'Action', onClick() {} }];
    for (const text of ['one', 'two', 'three', 'four', 'five', 'six']) {
      pushSystemTrayMessage({ text, ttlMs: 0, buttons });
    }
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['six', 'five', 'four', 'three', 'two', 'one']
    );
  });

  it('four notices with buttons plus a new plain one keeps all five (#963)', () => {
    installWindow();
    const buttons = [{ label: 'Action', onClick() {} }];
    for (const text of ['b1', 'b2', 'b3', 'b4']) {
      pushSystemTrayMessage({ text, ttlMs: 0, buttons });
    }
    pushSystemTrayMessage({ text: 'plain-new' });
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['plain-new', 'b4', 'b3', 'b2', 'b1']
    );
  });

  it('treats action/onAction and actionEvent as notices with buttons (#963)', () => {
    installWindow();
    pushSystemTrayMessage({
      text: 'undo-one',
      ttlMs: 0,
      action: { label: 'Undo', onClick() {} },
    });
    pushSystemTrayMessage({
      text: 'event-one',
      ttlMs: 0,
      actionLabel: 'Open',
      actionEvent: 'castcut:test',
    });
    for (const text of ['p1', 'p2', 'p3', 'p4', 'p5']) pushSystemTrayMessage({ text });
    const texts = getSystemTrayMessages().map(message => message.text);
    assert.ok(texts.includes('undo-one'));
    assert.ok(texts.includes('event-one'));
    assert.deepEqual(texts.slice(0, 4), ['p5', 'p4', 'p3', 'p2']);
  });

  it('one that keeps words is never replaced or pushed out, however many there are', () => {
    installWindow();
    const buttons = [{ label: 'Copy it', onClick() {} }];
    const keep = () => pushSystemTrayMessage({ text: 'not kept', ttlMs: 0, keep: true, buttons });
    for (let count = 0; count < 5; count += 1) keep();
    for (const text of ['one', 'two', 'three', 'four', 'five']) pushSystemTrayMessage({ text });
    const texts = getSystemTrayMessages().map(message => message.text);
    assert.equal(texts.filter(text => text === 'not kept').length, 5);
    assert.deepEqual(texts.slice(0, 4), ['five', 'four', 'three', 'two']);
  });

  it('shows one that must always be seen with notices off, and only that', () => {
    installWindow();
    toastPreference = '0';
    pushSystemTrayMessage({ text: 'queued' });
    pushSystemTrayMessage({ text: 'not saved', always: true });
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['not saved']
    );
  });

  it('fades after the TTL, and a 0 TTL is sticky', () => {
    const win = installWindow();
    pushSystemTrayMessage({ text: 'fades' });
    assert.equal(win.timers[0]!.ms, 6500);
    pushSystemTrayMessage({ text: 'stays', tone: 'danger', ttlMs: 0 });
    assert.equal(win.timers.length, 1);
    assert.equal(getSystemTrayMessages()[0]!.sticky, true);
    win.timers[0]!.fn();
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['stays']
    );
  });

  it('replaces a repeat of the same notice instead of stacking it', () => {
    installWindow();
    pushSystemTrayMessage({ text: 'Queue failed', tone: 'danger', ttlMs: 0 });
    const second = pushSystemTrayMessage({ text: 'Queue failed', tone: 'danger', ttlMs: 0 });
    assert.equal(getSystemTrayMessages().length, 1);
    assert.equal(getSystemTrayMessages()[0]!.id, second);
  });

  it('gives useSyncExternalStore a stable snapshot and notifies subscribers', () => {
    installWindow();
    let calls = 0;
    const unsubscribe = subscribeSystemTrayMessages(() => {
      calls += 1;
    });
    const empty = getSystemTrayMessagesSnapshot();
    assert.equal(getSystemTrayMessagesSnapshot(), empty);
    const id = pushSystemTrayMessage({ text: 'x', ttlMs: 0 })!;
    const after = getSystemTrayMessagesSnapshot();
    assert.notEqual(after, empty);
    assert.equal(getSystemTrayMessagesSnapshot(), after);
    dismissSystemTrayMessage('missing');
    assert.equal(calls, 1);
    dismissSystemTrayMessage(id);
    assert.equal(calls, 2);
    unsubscribe();
    pushSystemTrayMessage({ text: 'y' });
    assert.equal(calls, 2);
  });

  it('holds a notice on screen while the pointer or focus is on it, then fades it after a grace', () => {
    const win = installWindow();
    const id = pushSystemTrayMessage({ text: 'Deleted', action: { label: 'Undo', onClick: () => {} }, ttlMs: 10_000 })!;
    const release = holdSystemTrayMessages();
    const second = holdSystemTrayMessages();
    win.timers[0]!.fn(); // its time runs out while held
    assert.deepEqual(getSystemTrayMessages().map(m => m.id), [id]);
    release();
    release(); // twice is once
    assert.equal(win.timers.length, 1, 'still held by the other hold');
    second();
    assert.equal(win.timers.length, 2);
    assert.equal(win.timers[1]!.ms, SYSTEM_TRAY_RESUME_GRACE_MS);
    const third = holdSystemTrayMessages(); // held again before the grace ends
    win.timers[1]!.fn();
    assert.equal(getSystemTrayMessages().length, 1);
    third();
    win.timers[2]!.fn();
    assert.equal(getSystemTrayMessages().length, 0);
  });
});
