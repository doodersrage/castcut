/**
 * Profile, drawn, its own fields filled and its own buttons pressed, against the real routes: the
 * authenticator and the email address. Every name is made up; no mail is sent.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement, type ComponentType } from 'react';
import type { Root } from 'react-dom/client';

type Props = Record<string, unknown> & { [key: `on${string}`]: ((event: unknown) => void) | undefined };
/** As much of an element as the page draws on. */
class Node extends EventTarget {
  nodeType = 1;
  childNodes: Node[] = [];
  parentNode: Node | null = null;
  attributes: Record<string, unknown> = {};
  style = { setProperty() {} };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeValue = '';
  open = false;
  constructor(
    public nodeName: string,
    public ownerDocument: unknown
  ) {
    super();
  }
  get tagName() {
    return this.nodeName;
  }
  get textContent(): string {
    return this.nodeValue + this.childNodes.map(child => child.textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    this.nodeValue = text;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name: string) {
    return name in this.attributes;
  }
  insertBefore(child: Node, next: Node | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child: Node) {
    return this.insertBefore(child, null);
  }
  removeChild(child: Node) {
    this.childNodes = this.childNodes.filter(one => one !== child);
    child.parentNode = null;
    return child;
  }
  get firstChild(): Node | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): Node | null {
    return this.childNodes.at(-1) ?? null;
  }
  contains() {
    return false;
  }
  focus() {}
  scrollIntoView() {}
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  get options() {
    return all(this).filter(node => node.nodeName === 'OPTION');
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  }
}

/** Who the page says is signed in. */
let auth: unknown = null;
const nothing = { defaultExport: () => null };
mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/dynamic', { defaultExport: () => () => null });
mock.module('@/hooks/useAuth', {
  namedExports: { useAuth: () => auth, useAuthLoading: () => false },
});
mock.module('@/components/profile/ProfileAppearancePanel', nothing);
mock.module('@/components/profile/ProfileNotificationsPanel', nothing);
mock.module('@/components/profile/ProfileBackupPanel', nothing);
mock.module('@/lib/email/notifications', {
  namedExports: { notifyPasswordChanged: async () => undefined },
});

const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_ADMIN_PASSWORD',
] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);
const load = async () => ({
  db: await import('@/lib/sqlite/studio-db'),
  auth: await import('@/lib/auth/store'),
  session: await import('@/lib/auth/session'),
  totp: await import('@/lib/auth/totp'),
  totpRoute: await import('@/app/api/auth/totp/route'),
  profileRoute: await import('@/app/api/auth/profile/route'),
  usersRoute: await import('@/app/api/auth/users/route'),
  impersonateRoute: await import('@/app/api/auth/impersonate/route'),
  Security: (await import('@/components/profile/ProfileSecurityPanel')).default,
  Profile: (await import('@/components/profile/ProfilePanel')).default,
});
let m: Awaited<ReturnType<typeof load>>;
let page: Node;
let root: Root;
let createRoot: typeof import('react-dom/client').createRoot;
let folder = '';
let cookie = '';
let id = '';
/** What the page sent to be saved. */
let sent: Record<string, unknown>[] = [];
const FIRST = 'Hal-first-password';

const all = (node: Node): Node[] => [node, ...node.childNodes.flatMap(all)];
const props = (node: Node) =>
  (node as unknown as Record<string, Props>)[
    Object.keys(node).find(key => key.startsWith('__reactProps$')) ?? ''
  ] ?? ({} as Props);
const button = (label: string) =>
  all(page).find(node => node.nodeName === 'BUTTON' && node.textContent === label);
/** The field under these words, or with this placeholder. */
const field = (label: string) => {
  const place = all(page).find(
    node => node.nodeName === 'LABEL' && node.textContent.startsWith(label)
  );
  const found = all(place ?? page).find(
    node => node.nodeName === 'INPUT' && (place || props(node).placeholder === label)
  );
  assert.ok(found, `the field ${label} is on the page`);
  return found;
};
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 30))));
const press = async (label: string) => {
  const found = button(label);
  assert.ok(found, `the button ${label} is on the page`);
  await act(async () => props(found).onClick!({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const type = (label: string, value: string) =>
  act(async () => props(field(label)).onChange!({ target: { value } }));
const alerts = () =>
  all(page)
    .filter(node => props(node).role === 'alert')
    .map(node => node.textContent);
const has = (text: string) => page.textContent.includes(text);
async function open(panel: ComponentType) {
  await act(async () => root.render(createElement(panel)));
  await settle();
}
const user = () => m.auth.findUserById(id)!;
const cookieOf = (account: { id: string; username: string; role: 'admin' | 'user' }) =>
  `prompt-studio-session=${m.session.createSessionToken({
    userId: account.id,
    username: account.username,
    role: account.role,
  })}`;
const send = (name: string, method: string, body: unknown, as: string) =>
  new Request(`http://castcut.test/api/auth/${name}`, {
    method,
    headers: { 'content-type': 'application/json', cookie: as },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
/** The code an authenticator app shows now. */
function codeFor(secret: string) {
  const bits = [...secret]
    .map(char => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const at = digest[19]! & 15;
  return String((digest.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const realFetch = globalThis.fetch;
before(async () => {
  const document = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    activeElement: null as unknown,
    visibilityState: 'visible',
    documentElement: { style: {}, dataset: {} },
    createElement: (name: string): Node => new Node(name.toUpperCase(), document),
    createElementNS: (_: string, name: string): Node => new Node(name, document),
    createTextNode: (text: string): Node =>
      Object.assign(new Node('#text', document), { nodeType: 3, nodeValue: text }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  });
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const window = Object.assign(new EventTarget(), {
    document,
    localStorage: storage,
    sessionStorage: { ...storage, getItem: () => null, setItem: () => {} },
    location: { href: 'http://castcut.test/profile', pathname: '/profile', search: '' },
    history: { replaceState() {} },
    HTMLIFrameElement: class {},
    navigator,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
    cancelAnimationFrame: clearTimeout,
  });
  Object.assign(document, { defaultView: window, body: new Node('BODY', document) });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, self: globalThis });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const name = url.replace('/api/auth/', '');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const method = init?.method ?? 'GET';
    if (body) sent.push(body);
    const request = send(name, method, body, cookie);
    if (name === 'totp') return method === 'POST' ? m.totpRoute.POST(request) : m.totpRoute.GET(request);
    if (name === 'profile') {
      return method === 'PATCH' ? m.profileRoute.PATCH(request) : m.profileRoute.GET(request);
    }
    return Response.json({});
  }) as typeof fetch;
  ({ createRoot } = await import('react-dom/client'));
  m = await load();
});
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-profile-'));
  process.env.PROMPT_DATA_DIR = folder;
  process.env.PROMPT_AUTH_ENABLED = 'true';
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  delete process.env.PROMPT_ADMIN_PASSWORD;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  m.auth.upsertUser({ id: 'boss', username: 'boss', password: 'boss-first-password', role: 'admin' });
  const hal = m.auth.upsertUser({ username: 'Hal', password: FIRST });
  id = hal.id;
  cookie = cookieOf({ ...hal, role: 'user' });
  auth = { user: hal, authEnabled: true, refresh: async () => undefined };
  sent = [];
  page = document.createElement('div') as unknown as Node;
  root = createRoot(page as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  fs.rmSync(folder, { recursive: true, force: true });
});
after(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const PASSWORD = 'Your current password';
const OFF = 'Disable TOTP';

describe('two-factor authentication on Profile', () => {
  const turnOn = () =>
    m.auth.updateUserProfile(id, { totpSecret: m.totp.generateTotpSecret(), totpEnabled: true });

  it('the current password switches it off', async () => {
    turnOn();
    await open(m.Security);
    await type(PASSWORD, FIRST);
    await press(OFF);
    assert.equal(user().totpEnabled, false);
    assert.deepEqual([alerts(), has('TOTP status: disabled')], [[], true]);
  });

  it('a wrong password is refused beside the button, and it stays on', async () => {
    turnOn();
    await open(m.Security);
    await type(PASSWORD, 'not-the-password');
    await press(OFF);
    assert.equal(user().totpEnabled, true);
    assert.deepEqual(alerts(), ['Current password is incorrect.']);
    assert.equal(has('TOTP status: enabled'), true);
  });

  it('an empty password: the button says why, and nothing is sent', async () => {
    turnOn();
    await open(m.Security);
    await press(OFF);
    assert.deepEqual([sent, user().totpEnabled], [[], true]);
    assert.equal(props(button(OFF)!)['aria-disabled'], true);
    assert.equal(has('Type your current password first.'), true);
  });

  it('after a wrong code the setup stays open; the right one says enabled', async () => {
    await open(m.Security);
    await press('Begin setup');
    const right = codeFor(user().totpSecret!);
    await type('6-digit code', right === '000000' ? '000001' : '000000');
    await press('Confirm TOTP');
    assert.deepEqual([alerts(), has('TOTP enabled.')], [['Invalid authenticator code.'], false]);
    await type('6-digit code', codeFor(user().totpSecret!));
    await press('Confirm TOTP');
    assert.deepEqual([alerts(), has('TOTP enabled.'), user().totpEnabled], [[], true, true]);
  });

  it('an administrator sets a new password, and switches it off as that user', async () => {
    turnOn();
    const boss = cookieOf({ id: 'boss', username: 'boss', role: 'admin' });
    const password = 'a-new-password';
    await m.usersRoute.POST(send('users', 'POST', { id, username: 'Hal', password }, boss));
    const asHal = await m.impersonateRoute.POST(send('impersonate', 'POST', { userId: id }, boss));
    cookie = (asHal!.headers.get('set-cookie') ?? '').split(';')[0]!;
    await open(m.Security);
    await type(PASSWORD, password);
    await press(OFF);
    assert.deepEqual([alerts(), user().totpEnabled], [[], false]);
  });
});

describe('the email address on Profile', () => {
  const SAVE = 'Save profile';
  const start = async (email?: string) => {
    if (email) m.auth.upsertUser({ id, username: 'Hal', email });
    await open(m.Profile);
  };

  it('is sent only when it was edited', async () => {
    await start('hal@example.com');
    m.auth.upsertUser({ id, username: 'Hal', email: 'newer@example.com' });
    await act(async () =>
      props(field('Batch & campaign completion')).onChange!({ target: { checked: false } })
    );
    await press(SAVE);
    assert.equal('email' in sent[0]!, false);
    assert.deepEqual([user().email, user().emailNotifyBatch], ['newer@example.com', false]);
    assert.equal(has('Profile saved.'), true);
  });

  it('says beside the field that a change needs the current password', async () => {
    await start();
    const [hint] = all(page).filter(
      node => node.nodeName === 'P' && props(node).id === props(field('Email'))['aria-describedby']
    );
    assert.match(hint?.textContent ?? '', /current password/);
  });

  it('a change goes with the current password', async () => {
    await start('hal@example.com');
    await type('Email', 'other@example.com');
    await press(SAVE);
    assert.equal(user().email, 'hal@example.com');
    assert.equal(has('Current password is required to change your email address.'), true);
    const saveParent = button(SAVE)!.parentNode!;
    const refusal = all(saveParent).find(node => props(node)['data-testid'] === 'profile-save-status');
    assert.ok(refusal, 'refusal appears beside Save profile');
    assert.equal(props(refusal).role, 'alert');
    assert.equal(refusal.textContent, 'Current password is required to change your email address.');
    await type('Current password', FIRST);
    await press(SAVE);
    assert.deepEqual([user().email, has('Profile saved.')], ['other@example.com', true]);
    const savedMsg = all(button(SAVE)!.parentNode!).find(
      node => props(node)['data-testid'] === 'profile-save-status'
    );
    assert.ok(savedMsg, 'success message appears beside Save profile');
    assert.equal(props(savedMsg).role, 'status');
    assert.equal(savedMsg.textContent, 'Profile saved.');
  });
});
