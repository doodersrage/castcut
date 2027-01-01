import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGREED_LIMITS,
  answerCounts,
  boundMemory,
  decideShort,
  heldAfterSend,
  heldNow,
  memoryAfterEdit,
  withPartMemory,
  type HeldPart,
  type PartMemory,
} from './shorts-agreed';
import { World, type Browser, type Guards, type Page } from './shorts-agreed-test-world';

type Options = Partial<Browser>;
/** A browser agreed with the server on F0, its page gone. */
function agreed(w: World, options: Options = {}): Browser {
  const a = w.browser('A', options);
  const page = w.start(a);
  type(w, page, 'F0');
  w.answer(w.save(page));
  w.crash(page);
  return a;
}
function another(w: World): Browser {
  const b = w.browser('B');
  w.crash(w.start(b));
  return b;
}
/** Typed and stored in this browser. */
function type(w: World, page: Page, content: string, part = 'short') {
  w.edit(page, part, content);
  w.persist(page);
}
/** Typed, stored, sent, and the answer read. */
function save(w: World, page: Page, content: string, part = 'short') {
  type(w, page, content, part);
  w.answer(w.save(page));
}
/** One key after another, each stored and a change of its own, with a save now and then. */
function keys(w: World, page: Page, count: number) {
  for (let key = 1; key <= count; key += 1) {
    type(w, page, `F0+${key}`);
    if (key % 100 === 0) w.answer(w.save(page));
  }
}
/** Every page closes and every browser opens twice more; then what there is to find. */
function end(w: World, browser: Browser, part = 'short') {
  w.settle();
  const { live, kept, here } = w.finds(browser, part);
  const last = (list: string[]) => list.map(entry => entry.split(': ').pop()).join(', ');
  return [
    `server ${live}`,
    here === live ? '' : `browser ${here}`,
    kept.length ? `kept ${kept.join(', ')}` : '',
    `asked ${w.asks.length}${w.asks.some(ask => ask.needless) ? ' for nothing' : ''}`,
    w.lost.length ? `LOST ${last(w.lost)}` : '',
    w.outside.length ? `gone before it ${last(w.outside)}` : '',
    w.returnsUndone.length ? `return undone` : '',
  ]
    .filter(Boolean)
    .join('; ');
}

type Row = (w: World, options?: Options) => string;
const ROWS: Array<[name: string, result: string, row: Row]> = [
  ['two tabs, both type', 'server one; kept two; asked 1', (w, o) => {
    const a = agreed(w, o);
    const [one, two] = [w.start(a), w.start(a)];
    save(w, one, 'one');
    save(w, two, 'two');
    return end(w, a);
  }],
  ['two tabs, the other only saves a setting with its old copy', 'server one; asked 0', (w, o) => {
    const a = agreed(w, o);
    const [one, two] = [w.start(a), w.start(a)];
    save(w, one, 'one');
    w.otherSetting(two);
    w.persist(two);
    w.answer(w.save(two));
    return end(w, a);
  }],
  ['exit send arrived, its answer never read, then another edit', 'server F2; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.answer(w.close(page));
    const next = w.open(a);
    w.edit(next, 'short', 'F2');
    w.pull(next);
    return end(w, a);
  }],
  ['typed while the start is still asking, the server newer', 'server theirs; kept mine; asked 1', (w, o) => {
    const a = agreed(w, o);
    save(w, w.start(another(w)), 'theirs');
    const page = w.open(a);
    const pull = w.pull(page);
    w.deliver(pull);
    w.edit(page, 'short', 'mine');
    w.read(pull);
    return end(w, a);
  }],
  ['25 keys typed after a send whose answer never came', 'server F1+25; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    const sent = w.save(page)!;
    w.deliver(sent);
    w.drop(sent);
    for (let key = 1; key <= 25; key += 1) type(w, page, `F1+${key}`);
    w.crash(page);
    return end(w, a);
  }],
  ['sends arrive the wrong way round', 'server F3; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    const first = w.save(page);
    type(w, page, 'F2');
    w.answer(w.save(page));
    w.answer(first);
    type(w, page, 'F3');
    return end(w, a);
  }],
  ['answers read the wrong way round, then another edit', 'server F3; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    const first = w.save(page)!;
    type(w, page, 'F2');
    const second = w.save(page)!;
    w.deliver(first);
    w.deliver(second);
    w.read(second);
    w.read(first);
    type(w, page, 'F3');
    return end(w, a);
  }],
  ['a second send leaves before the first answer, then the page dies', 'server F3; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    const first = w.save(page)!;
    w.deliver(first);
    type(w, page, 'F2');
    w.deliver(w.save(page)!);
    type(w, page, 'F3');
    w.read(first);
    w.crash(page);
    return end(w, a);
  }],
  ['the second save’s answer is read before the first save’s answer', 'server F3; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    const first = w.save(page)!;
    type(w, page, 'F2');
    const second = w.save(page)!;
    w.deliver(first);
    w.deliver(second);
    type(w, page, 'F3');
    w.read(second);
    w.read(first);
    w.crash(page);
    return end(w, a);
  }],
  ['a shot added elsewhere while Short is open here', 'server F1; asked 0 | shot: server new shot; asked 0', (w, o) => {
    const a = agreed(w, o);
    const b = another(w);
    const [mine, theirs] = [w.start(a), w.start(b)];
    save(w, theirs, 'new shot', 'scene');
    save(w, mine, 'F1');
    return `${end(w, a)} | shot: ${end(w, a, 'scene')}`;
  }],
  ['a shot made here, its first answer lost, then edited', 'server longer shot; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'new shot', 'scene');
    const sent = w.save(page)!;
    w.deliver(sent);
    w.drop(sent);
    w.crash(page);
    const next = w.open(a);
    type(w, next, 'longer shot', 'scene');
    return end(w, a, 'scene');
  }],
  ['server folder restored, one browser', 'server F0; kept F1; asked 1 for nothing', (w, o) => {
    const a = agreed(w, o);
    w.takeBackup();
    const page = w.start(a);
    save(w, page, 'F1');
    w.restore();
    w.crash(page);
    return end(w, a);
  }],
  ['the server joined something in, the page saves on', 'server F1+joined; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    w.joinNext = 'short';
    save(w, page, 'F1');
    w.answer(w.save(page));
    return end(w, a);
  }],
  ['the page dies after the send, before its write', 'server F2; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.edit(page, 'short', 'F2');
    w.save(page);
    w.crash(page);
    return end(w, a);
  }],
  ['dies after the send, before its write, and typed on before the start has its answer', 'server F2; kept F3; asked 1', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.edit(page, 'short', 'F2');
    w.deliver(w.save(page)!);
    w.crash(page);
    w.edit(w.open(a), 'short', 'F3');
    return end(w, a);
  }],
  ['an old tab writes its old copy into the shared store', 'server F1; asked 0; old tab: refused: reload', (w, o) => {
    const a = agreed(w, o);
    const old = w.open(a, { old: true });
    const page = w.start(a);
    save(w, page, 'F1');
    w.otherSetting(old);
    w.persist(old);
    w.answer(w.save(old));
    w.crash(old);
    w.crash(page);
    return `${end(w, a)}; old tab: ${old.told.join()}`;
  }],
  ['the page dies between the write and the answer', 'server F2; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.deliver(w.save(page)!);
    w.crash(page);
    w.edit(w.open(a), 'short', 'F2');
    return end(w, a);
  }],
  ['closed with an unsaved edit, the journal brings it back', 'server F2; asked 0 | back: F2, base F0, sent F1', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.deliver(w.save(page)!);
    w.edit(page, 'short', 'F2');
    w.drop(w.close(page)!);
    const { record, memory } = w.open(a);
    const { base, sent } = memory!.short!;
    const back = `back: ${w.content(record.tools.short)}, base ${base}, sent ${sent.join()}`;
    return `${end(w, a)} | ${back}`;
  }],
  ['an old tab puts F0 back', 'server F1; asked 0', (w, o) => {
    const a = agreed(w, o);
    const old = w.open(a, { old: true });
    const page = w.start(a);
    save(w, page, 'F1');
    w.crash(page);
    w.otherSetting(old);
    w.persist(old);
    w.crash(old);
    return end(w, a);
  }],
  ['an old tab edits F0, then a new tab saves a setting', 'server F1; kept old tab; asked 1 | no memory', (w, o) => {
    const a = agreed(w, o);
    const old = w.open(a, { old: true });
    const page = w.start(a);
    save(w, page, 'F1');
    type(w, old, 'old tab');
    w.tabSync(page);
    w.otherSetting(page);
    w.persist(page);
    const memory = w.storedMemory(a) ? 'memory put back' : 'no memory';
    w.crash(old);
    w.crash(page);
    return `${end(w, a)} | ${memory}`;
  }],
  ['an old tab edits F0, and the new tab’s own answer comes after it', 'server F1; kept old tab; asked 1 | no memory', (w, o) => {
    const a = agreed(w, o);
    const old = w.open(a, { old: true });
    const page = w.start(a);
    type(w, page, 'F1');
    const sent = w.save(page)!;
    w.deliver(sent);
    type(w, old, 'old tab');
    w.tabSync(page);
    w.read(sent);
    const memory = w.storedMemory(a) ? 'memory put back' : 'no memory';
    w.crash(old);
    w.crash(page);
    return `${end(w, a)} | ${memory}`;
  }],
  ['joined, nothing typed since', 'server F1+joined; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    w.joinNext = 'short';
    save(w, page, 'F1');
    return end(w, a);
  }],
  ['joined, typed on in the same moment', 'server F1+joined; kept F2; asked 1', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    w.joinNext = 'short';
    save(w, page, 'F1');
    type(w, page, 'F2');
    return end(w, a);
  }],
  ['joined, typed on in another moment', 'server F1+joined; asked 0 | other: server other; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    w.joinNext = 'short';
    save(w, page, 'F1');
    type(w, page, 'other', 'scene');
    return `${end(w, a)} | other: ${end(w, a, 'scene')}`;
  }],
  ['one tab’s answer comes just after another tab saved', 'server F2; asked 0 | store: F2, base F0, sent F1', (w, o) => {
    const a = agreed(w, o);
    const [one, two] = [w.start(a), w.start(a)];
    type(w, one, 'F1');
    const sent = w.save(one)!;
    w.deliver(sent);
    w.tabSync(two);
    type(w, two, 'F2');
    w.read(sent);
    const { base, sent: list } = w.storedMemory(a)!.short!;
    const store = `${w.content(a.stored!.tools.short)}, base ${base}, sent ${list.join()}`;
    w.crash(one);
    return `${end(w, a)} | store: ${store}`;
  }],
  ['restored, and moved on by another browser', 'server theirs; kept F1; asked 1', (w, o) => {
    const a = agreed(w, o);
    const b = another(w);
    w.takeBackup();
    const page = w.start(a);
    save(w, page, 'F1');
    w.crash(page);
    w.restore();
    save(w, w.start(b), 'theirs');
    return end(w, a);
  }],
  ['restored and moved on, two browsers with the same newer copy', 'server theirs; kept F1; asked 1 | F1 chosen: server F1; asked 1', (w, o) => {
    const a = agreed(w, o);
    const [b, c] = [another(w), w.browser('C')];
    w.takeBackup();
    const page = w.start(a);
    save(w, page, 'F1');
    w.crash(page);
    w.crash(w.start(c));
    w.restore();
    save(w, w.start(b), 'theirs');
    const before = end(w, a);
    if (w.server.kept.length) w.choose(w.server.kept[0]!, 'kept');
    return `${before} | F1 chosen: ${end(w, a)}`;
  }],
  ['only the stored content went back, to before a shot was made', 'server shot of B; kept shot of A; asked 1', (w, o) => {
    const a = agreed(w, o);
    const b = another(w);
    w.takeBackup();
    const page = w.start(a);
    save(w, page, 'shot of A', 'scene');
    w.crash(page);
    const theirs = w.start(w.browser('C'));
    w.restore('content');
    w.crash(theirs);
    save(w, w.start(b), 'shot of B', 'scene');
    return end(w, a, 'scene');
  }],
  ['a late send arrives after a newer one', 'server F3; asked 0 | the late one: server', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    save(w, page, 'F1');
    type(w, page, 'F2');
    const late = w.save(page)!;
    save(w, page, 'F3');
    w.deliver(late);
    const { verdict } = late.answers!.short!;
    return `${end(w, a)} | the late one: ${verdict}`;
  }],
  ['localStorage full: the edit can’t be stored here', 'server F2; asked 0; page says: not saved in this browser', (w, o) => {
    const a = agreed(w, { ...o, localStorageOnly: true });
    a.full = true;
    const page = w.start(a);
    save(w, page, 'F1');
    type(w, page, 'F2');
    w.answer(w.close(page));
    return `${end(w, a)}; page says: ${page.told[0]}`;
  }],
  ['localStorage full, and the exit send never arrives', 'server F0; asked 0; gone before it F1; page says: not saved in this browser', (w, o) => {
    const a = agreed(w, { ...o, localStorageOnly: true });
    a.full = true;
    const page = w.start(a);
    type(w, page, 'F1');
    w.drop(w.close(page)!);
    return `${end(w, a)}; page says: ${page.told[0]}`;
  }],
  ['an older version for a while: it writes the record and no memory', 'server in an older version; asked 0 | memory gone', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    save(w, page, 'F1');
    w.crash(page);
    const old = w.open(a, { old: true });
    type(w, old, 'in an older version');
    w.oldServerTakes(old);
    const memory = w.storedMemory(a) ? 'memory kept' : 'memory gone';
    w.crash(old);
    return `${end(w, a)} | ${memory}`;
  }],
  ['an older version for a while, its last edit never reached the server', 'server sent; kept not sent; asked 1 for nothing', (w, o) => {
    const a = agreed(w, o);
    const old = w.open(a, { old: true });
    type(w, old, 'sent');
    w.oldServerTakes(old);
    type(w, old, 'not sent');
    w.crash(old);
    return end(w, a);
  }],
  ['put back by hand to F0 while a send is unanswered', 'server F0; asked 0', (w, o) => {
    const a = agreed(w, o);
    const page = w.start(a);
    type(w, page, 'F1');
    w.deliver(w.save(page)!);
    type(w, page, 'F0');
    w.crash(page);
    return end(w, a);
  }],
  [
    'the server’s copy taken, then the answer to an earlier send is read',
    'server mine; asked 1',
    (w, o) => {
      const a = agreed(w, o);
      save(w, w.start(another(w)), 'theirs');
      const page = w.open(a);
      w.edit(page, 'short', 'mine');
      w.answer(w.pull(page));
      const copy = w.messages[0]!;
      w.deliver(copy);
      w.choose(w.server.kept[0]!, 'kept');
      const later = w.save(page)!;
      w.deliver(later);
      w.read(copy);
      w.read(later);
      return end(w, a);
    },
  ],
  [
    'emptied here, the server unchanged',
    'server ; asked 0 | the other browser: ',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      save(w, w.start(a), '');
      return `${end(w, a)} | the other browser: ${w.finds(b).here}`;
    },
  ],
  [
    'emptied here, changed there',
    'server theirs; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      const page = w.start(a);
      save(w, w.start(b), 'theirs');
      save(w, page, '');
      return end(w, a);
    },
  ],
  [
    'emptied there, changed here',
    'server mine; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      const page = w.start(a);
      save(w, w.start(b), '');
      save(w, page, 'mine');
      return end(w, a);
    },
  ],
  [
    'came out empty, and nobody emptied it',
    'server F0; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      const page = w.start(a);
      w.edit(page, 'short', '', 'app');
      w.persist(page);
      w.answer(w.save(page));
      return end(w, a);
    },
  ],
  [
    'another browser idle while 1,100 keys are typed here',
    'server F0+1100; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      keys(w, w.start(a), 1100);
      w.start(b);
      return end(w, b);
    },
  ],
  [
    'something joined, then 1,100 keys typed elsewhere, nothing more typed here',
    'server F0+1100; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      const page = w.start(a);
      w.joinNext = 'short';
      save(w, page, 'F1');
      w.crash(page);
      keys(w, w.start(b), 1100);
      return end(w, a);
    },
  ],
  [
    'only the stored content put back, 1,100 keys earlier',
    'server F0; kept F0+1100; asked 1 for nothing',
    (w, o) => {
      const a = agreed(w, o);
      w.takeBackup();
      const page = w.start(a);
      keys(w, page, 1100);
      w.crash(page);
      w.restore('content');
      return end(w, a);
    },
  ],
  [
    'put back twice, the second time to what the first took away',
    'server one; kept two; asked 1',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      w.takeBackup();
      save(w, w.start(a), 'one');
      const before = w.backup!;
      w.takeBackup();
      const later = w.backup!;
      w.backup = before;
      w.restore('content');
      for (const page of w.pages) w.crash(page);
      save(w, w.start(b), 'two');
      w.backup = later;
      w.restore('content');
      // Only the browser with the work made in between comes back.
      w.browsers.splice(w.browsers.indexOf(a), 1);
      return end(w, b);
    },
  ],
  [
    'a third browser holds the copy that waits for an answer',
    'server theirs; kept mine; asked 1 | here: theirs',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      const page = w.start(a);
      type(w, page, 'mine');
      const c = w.browser('C', { stored: structuredClone(a.stored!) });
      save(w, w.start(b), 'theirs');
      w.answer(w.save(page));
      w.start(c);
      return `${end(w, a)} | here: ${w.finds(c).here}`;
    },
  ],
  [
    'the server’s list is new, this browser up to date',
    'server F0; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      w.server.rows = {};
      delete a.memory;
      return end(w, a);
    },
  ],
  [
    'the server’s list is new, this browser behind',
    'server theirs; kept F0; asked 1 for nothing',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      save(w, w.start(b), 'theirs');
      w.server.rows = {};
      delete a.memory;
      delete b.memory;
      return end(w, a);
    },
  ],
  [
    '100 edits stored, one save answered: nothing is left to remember',
    '0 remembered; server F0+100; asked 0',
    (w, o) => {
      const a = agreed(w, o);
      keys(w, w.start(a), 100);
      return `${w.storedMemory(a)!.short!.sent.length} remembered; ${end(w, a)}`;
    },
  ],
  [
    'an answer lost, the next one read, then the server put back to the first',
    'server F1; kept F2; asked 1 for nothing',
    (w, o) => {
      const a = agreed(w, o);
      const page = w.start(a);
      type(w, page, 'F1');
      const sent = w.save(page)!;
      w.deliver(sent);
      w.takeBackup();
      save(w, page, 'F2');
      w.drop(sent);
      w.crash(page);
      w.restore();
      return end(w, a);
    },
  ],
  [
    // Random order 6753. No loss: a person took F1 back by hand, and later the last browser with F1
    // moved on. The return itself was gone by then, and the test world has to remember it.
    'put back by hand in one tab, a new edit in the other, and a third browser still on the first',
    'server F2; asked 0; return undone',
    (w, o) => {
      const a = agreed(w, o);
      const b = another(w);
      const first = w.start(a);
      w.edit(first, 'short', 'F1');
      const exit = w.close(first)!;
      const [one, two] = [w.open(a), w.open(a)];
      w.edit(one, 'short', 'F0');
      w.persist(one);
      w.deliver(exit);
      w.crash(w.start(b));
      w.pull(one);
      w.finishStart(one);
      w.answer(w.save(one));
      w.crash(one);
      w.edit(two, 'short', 'F2');
      w.persist(two);
      w.pull(two);
      w.finishStart(two);
      w.answer(w.save(two));
      return end(w, a);
    },
  ],
];

const found = (row: Row, guards: Partial<Guards> = {}, options?: Options) =>
  row(new World({ guards }), options);

describe('two browsers, one Short: what is there at the end', () => {
  for (const [name, result, row] of ROWS)
    it(name, () => {
      assert.equal(found(row), result);
      // Without IndexedDB, the record in localStorage: the same.
      assert.equal(found(row, {}, { localStorageOnly: true }), result);
    });
});

describe('what each guard holds: the rows that go wrong without it', () => {
  const wrong = (guards: Partial<Guards>) =>
    ROWS.flatMap(([name, result, row]) => {
      const without = found(row, guards);
      return without === result ? [] : [`${name}: ${without}`];
    });
  it('a memory counts only for the content it was written for', () =>
    assert.deepEqual(wrong({ boundMemory: memory => memory }), ['an old tab writes its old copy into the shared store: server F0; asked 0; LOST F1; old tab: refused: reload','an old tab puts F0 back: server F0; asked 0; LOST F1','an old tab edits F0, then a new tab saves a setting: server old tab; asked 0; LOST F1 | memory put back','an old tab edits F0, and the new tab’s own answer comes after it: server F1; kept old tab; asked 1 | memory put back','an older version for a while: it writes the record and no memory: server in an older version; asked 0 | memory kept']));
  it('an answer to a send made before the server’s copy was taken says nothing', () =>
    assert.deepEqual(
      wrong({
        answerCounts: (log, send, part) => answerCounts({ ...log, partTaken: {} }, send, part),
      }),
      ['the server’s copy taken, then the answer to an earlier send is read: server theirs; asked 1; LOST mine']
    ));
  it('nor one to a send made before another tab’s record was taken over', () =>
    assert.deepEqual(
      wrong({ answerCounts: (log, send, part) => answerCounts({ ...log, recordTaken: 0 }, send, part) }),
      ['an old tab edits F0, and the new tab’s own answer comes after it: server old tab; asked 0; LOST F1 | memory put back']
    ));
});

describe('the lists', () => {
  const limits = { sentPerPart: 3, sentInAll: 5, heldPerKind: 2 };
  const names = (part: HeldPart) => part.held.map(({ print, stored }) => print + (stored ? '' : '?'));
  const typed = (memory: PartMemory, ...prints: string[]) =>
    prints.reduce((at, print) => memoryAfterEdit(at, print, { limits })!, memory);

  it('what was typed past goes into `sent`, each once, the newest few; never what was agreed', () => {
    const memory = { here: 'a', base: 'a', sent: [] };
    assert.deepEqual(typed(memory, 'b', 'c', 'b', 'd'), { here: 'd', base: 'a', sent: ['c', 'b'] });
    assert.deepEqual(typed(memory, 'b', 'c', 'd', 'e', 'f').sent, ['c', 'd', 'e']);
  });

  it('over all parts, the part changed longest ago loses its oldest', () => {
    let parts: Record<string, PartMemory> = {};
    for (const [id, sent] of [['one', ['a', 'b', 'c']], ['two', ['d']], ['one', ['a', 'b']], ['three', ['e', 'f', 'g']]] as const)
      parts = withPartMemory(parts, id, { here: 'x', sent: [...sent] }, limits);
    assert.deepEqual(
      Object.entries(parts).map(([id, part]) => `${id} ${part.sent.join('')}`),
      ['two ', 'one ab', 'three efg']
    );
    assert.equal(AGREED_LIMITS.sentPerPart, 200);
    assert.equal(AGREED_LIMITS.sentInAll, 1000);
    assert.equal(AGREED_LIMITS.heldPerKind, 1000);
  });

  it('typing never pushes out what the server had', () => {
    const before = heldNow(undefined, 'a', limits);
    const part = heldAfterSend(before, { here: 'e', sent: ['b', 'c', 'd'], live: 'e+joined' }, limits);
    assert.deepEqual(names(part), ['c?', 'd?', 'e', 'e+joined']);
    assert.equal(part.forgot, true);
    // Named, then stored: it counts as stored. Stored, then named: still.
    assert.deepEqual(names(heldAfterSend(part, { here: 'd', sent: ['e'], live: 'd' }, limits)), ['c?', 'e', 'd']);
  });

  it('stored by something else: a new content is added, unless it may be one forgotten', () => {
    const part: HeldPart = { live: 'b', held: [{ print: 'a', stored: true }, { print: 'b', stored: true }], forgot: false };
    assert.deepEqual(names(heldNow(part, 'new')), ['a', 'b', 'new']);
    assert.deepEqual(names(heldNow({ ...part, forgot: true }, 'new')), ['new']);
    assert.deepEqual(heldNow(part, 'a'), { live: 'a', held: [{ print: 'a', stored: true }], forgot: true });
    assert.deepEqual(heldNow(part, ''), { live: '', held: [], forgot: true });
    assert.equal(heldNow(part, 'b'), part);
  });

  it('an emptied part: kept as emptied until the server has it so', () => {
    const memory = memoryAfterEdit({ here: 'a', base: 'a', sent: [] }, '', { emptied: true })!;
    assert.equal(decideShort({ here: '', memory }, heldNow(undefined, 'a')), 'ours');
    assert.equal(decideShort({ here: '', memory }, heldNow(undefined, 'b')), 'server');
    assert.equal(memoryAfterEdit(memory, 'c')!.emptied, undefined);
    assert.equal(boundMemory(memory, 'a'), undefined);
  });
});
