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

type Listener = (event: KeyboardEvent) => void;
type FakeWindow = {
  dispatchEvent: (event: unknown) => void;
  setTimeout: (fn: () => void, ms: number) => number;
  addEventListener: (type: string, fn: Listener, options?: unknown) => void;
  timers: { fn: () => void; ms: number }[];
  listeners: { type: string; fn: Listener; options?: unknown }[];
};

function installWindow(): FakeWindow {
  const fake: FakeWindow = {
    timers: [],
    listeners: [],
    dispatchEvent: () => {},
    setTimeout: (fn, ms) => {
      fake.timers.push({ fn, ms });
      return fake.timers.length;
    },
    addEventListener: (type, fn, options) => {
      fake.listeners.push({ type, fn, options });
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fake });
  return fake;
}

function press(over: Partial<KeyboardEvent> = {}) {
  const event = {
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    key: '¸',
    code: 'KeyZ',
    repeat: false,
    defaultPrevented: false,
    prevented: 0,
    stopped: 0,
    preventDefault() {
      event.prevented += 1;
    },
    stopPropagation() {
      event.stopped += 1;
    },
    ...over,
  };
  return event;
}

describe('undoNotice (the delete rule: act at once, Undo while the notice shows)', async () => {
  const { clearSystemTrayMessages, getSystemTrayMessages, pushSystemTrayMessage } = await import(
    './system-tray-messages'
  );
  const {
    UNDO_NOTICE_TTL_MS,
    isEditableTarget,
    isUndoNoticeKey,
    installUndoNoticeKey,
    runNewestUndoNotice,
    undoNotice,
  } = await import('./undo-notice');

  afterEach(() => {
    clearSystemTrayMessages();
    toastPreference = null;
    delete (globalThis as { window?: unknown }).window;
  });

  it('shows the notice with an Undo button for 10 s, and its Undo runs once', () => {
    const win = installWindow();
    let undone = 0;
    assert.equal(undoNotice({ text: 'Deleted "Shot 4" (6 takes)', undo: () => (undone += 1) }), true);
    const [notice] = getSystemTrayMessages();
    assert.equal(notice!.text, 'Deleted "Shot 4" (6 takes)');
    assert.equal(notice!.actionLabel, 'Undo');
    assert.equal(win.timers[0]!.ms, UNDO_NOTICE_TTL_MS);
    notice!.onAction!();
    notice!.onAction!();
    assert.equal(undone, 1);
  });

  it('the Undo is there exactly as long as the notice: it fades with it', () => {
    const win = installWindow();
    undoNotice({ text: 'Deleted', undo: () => {} });
    win.timers[0]!.fn();
    assert.equal(getSystemTrayMessages().length, 0);
    assert.equal(runNewestUndoNotice(), false);
  });

  it('returns false when notices are off, so the caller asks first', () => {
    installWindow();
    toastPreference = '0';
    let undone = 0;
    assert.equal(undoNotice({ text: 'Deleted', undo: () => (undone += 1) }), false);
    assert.equal(getSystemTrayMessages().length, 0);
    assert.equal(undone, 0);
  });

  it('returns false outside a browser', () => {
    assert.equal(undoNotice({ text: 'Deleted', undo: () => {} }), false);
  });

  it('Alt+Shift+Z (by the key, so Option+Shift+Z on a Mac) and nothing else', () => {
    assert.equal(isUndoNoticeKey(press()), true);
    assert.equal(isUndoNoticeKey(press({ code: '', key: 'Z' })), true);
    assert.equal(isUndoNoticeKey(press({ shiftKey: false })), false);
    assert.equal(isUndoNoticeKey(press({ altKey: false })), false);
    assert.equal(isUndoNoticeKey(press({ ctrlKey: true })), false);
    assert.equal(isUndoNoticeKey(press({ metaKey: true })), false);
    assert.equal(isUndoNoticeKey(press({ code: 'KeyY', key: 'y' })), false);
  });

  it('the key runs the newest Undo notice and closes it, before the page’s own keys', () => {
    const win = installWindow();
    const undone: string[] = [];
    undoNotice({ text: 'Deleted A', undo: () => undone.push('A') });
    pushSystemTrayMessage({ text: 'Saved' }); // a plain notice on top doesn't block it
    undoNotice({ text: 'Deleted B', undo: () => undone.push('B') });
    installUndoNoticeKey(win as unknown as Window); // twice is once
    const keydowns = win.listeners.filter(listener => listener.type === 'keydown');
    assert.equal(keydowns.length, 1);
    assert.deepEqual(keydowns[0]!.options, { capture: true });
    const handle = keydowns[0]!.fn;

    const other = press({ code: 'KeyX', key: 'x' });
    handle(other as unknown as KeyboardEvent);
    assert.deepEqual(undone, []);
    assert.equal(other.prevented, 0);

    const first = press();
    handle(first as unknown as KeyboardEvent);
    assert.deepEqual(undone, ['B']);
    assert.equal(first.prevented, 1);
    assert.equal(first.stopped, 1);
    assert.deepEqual(
      getSystemTrayMessages().map(message => message.text),
      ['Saved', 'Deleted A']
    );

    handle(press({ repeat: true }) as unknown as KeyboardEvent); // held down: once
    assert.deepEqual(undone, ['B']);
    handle(press() as unknown as KeyboardEvent);
    assert.deepEqual(undone, ['B', 'A']);

    const none = press();
    handle(none as unknown as KeyboardEvent); // no Undo notice left: the key is left alone
    assert.equal(none.prevented, 0);
    assert.deepEqual(undone, ['B', 'A']);
  });

  it('leaves the key to a text field, select or contenteditable (Option+Shift+Z types there)', () => {
    const win = installWindow();
    const undone: string[] = [];
    undoNotice({ text: 'Deleted A', undo: () => undone.push('A') });
    installUndoNoticeKey(win as unknown as Window);
    const handle = win.listeners.filter(listener => listener.type === 'keydown').at(-1)!.fn;
    const fields = [
      { tagName: 'INPUT' },
      { tagName: 'textarea' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
      { tagName: 'SPAN', closest: (sel: string) => (sel.includes('contenteditable') ? {} : null) },
    ];
    for (const target of fields) {
      assert.equal(isEditableTarget(target as unknown as EventTarget), true);
      const event = press({ target: target as unknown as EventTarget });
      handle(event as unknown as KeyboardEvent);
      assert.equal(event.prevented, 0);
    }
    assert.deepEqual(undone, []);
    assert.equal(getSystemTrayMessages().length, 1);
    for (const target of [null, { tagName: 'BUTTON', closest: () => null }, { tagName: 'BODY' }]) {
      assert.equal(isEditableTarget(target as unknown as EventTarget), false);
    }
    const onButton = press({ target: { tagName: 'BUTTON', closest: () => null } as unknown as EventTarget });
    handle(onButton as unknown as KeyboardEvent);
    assert.deepEqual(undone, ['A']);
    assert.equal(onButton.prevented, 1);
  });
});
