/**
 * Saving an account from Settings → Users: on the store, on the real routes, and on the page's own
 * state against those routes. Every name is made up; no mail is sent.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { useUsersAdminState as UseUsersAdminState } from '@/hooks/useUsersAdminState';
import type { AuthGroup, AuthUser } from './types';

/** The invites that would have gone out. */
let mails: { to: string }[] = [];
let mailFails = false;
mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('@/lib/email/mailer', { namedExports: { isEmailConfigured: () => true } });
mock.module('@/lib/email/notifications', {
  namedExports: {
    notifyPasswordChanged: async () => undefined,
    notifyUserInvite: async (mail: { to: string }) => {
      if (mailFails) return { ok: false, error: 'The mail server did not answer.' };
      mails.push(mail);
      return { ok: true };
    },
  },
});

const KEYS = [
  'PROMPT_DATA_DIR',
  'PROMPT_AUTH_ENABLED',
  'PROMPT_SESSION_SECRET',
  'PROMPT_ADMIN_PASSWORD',
  'PROMPT_API_URL',
] as const;
const saved = KEYS.map(key => [key, process.env[key]] as const);
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  tables: await import('../sqlite/tables'),
  auth: await import('./store'),
  session: await import('./session'),
  audit: await import('./audit-log'),
  users: await import('../../app/api/auth/users/route'),
  invite: await import('../../app/api/auth/invite/route'),
  reset: await import('./password-reset-store'),
  groups: await import('../../app/api/auth/groups/route'),
  totp: await import('../../app/api/auth/totp/route'),
  profile: await import('../../app/api/auth/profile/route'),
  impersonate: await import('../../app/api/auth/impersonate/route'),
});
let m: Awaited<ReturnType<typeof load>>;
let folder = '';
let cookie = '';

before(async () => {
  m = await load();
});
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-accounts-'));
  process.env.PROMPT_DATA_DIR = folder;
  process.env.PROMPT_AUTH_ENABLED = 'true';
  process.env.PROMPT_SESSION_SECRET = 'a-test-secret-that-is-long-enough-0123456789';
  process.env.PROMPT_API_URL = 'http://castcut.test';
  delete process.env.PROMPT_ADMIN_PASSWORD;
  mails = [];
  mailFails = false;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  const boss = add('boss', { role: 'admin' });
  cookie = `prompt-studio-session=${m.session.createSessionToken({ userId: boss.id, username: boss.username, role: 'admin' })}`;
});
afterEach(() => {
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  fs.rmSync(folder, { recursive: true, force: true });
});
after(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const NEW = { role: 'user' as const, groupIds: [], blockedFeatures: [], enabled: true };
const add = (username: string, more: Partial<Parameters<typeof m.auth.upsertUser>[0]> = {}) =>
  m.auth.upsertUser({ ...NEW, username, password: `${username.trim()}-first-password`, ...more });
/** The accounts as they are stored. */
const stored = () => m.tables.loadUsers().sort((a, b) => a.username.localeCompare(b.username));
const storedAs = (id: string) => stored().find(user => user.id === id) as AuthUser;

type Route = 'users' | 'invite' | 'groups';
const request = (route: Route, body: unknown) =>
  new Request(`http://castcut.test/api/auth/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
async function post(route: Route, body: unknown) {
  const response = await m[route].POST(request(route, body));
  const said = (await response.json()) as { error?: string; code?: string };
  return { status: response.status, ...said };
}

/** The page's own state, its requests answered by the real routes. */
async function openPage() {
  const { createRoot } = await import('react-dom/client');
  const { useUsersAdminState } = await import('@/hooks/useUsersAdminState');
  const { default: Form } = await import('@/components/settings/panels/UsersAdminUserFormPanel');
  const before = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document };
  const view = Object.assign(new EventTarget(), {
    location: { pathname: '/settings', search: '', hash: '', href: 'http://castcut.test/settings' },
    HTMLIFrameElement: class {},
    navigator,
  });
  const page = Object.assign(new EventTarget(), {
    nodeType: 9,
    nodeName: '#document',
    defaultView: view,
    activeElement: null,
    documentElement: { style: {}, dataset: {} },
  });
  Object.assign(view, { window: view, document: page });
  const place = (key: 'window' | 'document', value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  place('window', view);
  place('document', page);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const route = input.replace('/api/auth/', '') as Route;
    if (!['users', 'invite', 'groups'].includes(route)) return Response.json({});
    if (init?.method === 'POST') return m[route].POST(request(route, init.body));
    return m[route as 'users' | 'groups'].GET(
      new Request(`http://castcut.test${input}`, { headers: { cookie } })
    );
  }) as typeof fetch;

  let state!: ReturnType<typeof UseUsersAdminState>;
  function Page() {
    state = useUsersAdminState();
    return null;
  }
  const container = Object.assign(new EventTarget(), {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: page,
  });
  const root = createRoot(container as never);
  const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 30))));
  await act(async () => root.render(createElement(Page)));
  await settle();
  return {
    state: () => state,
    async run(step: (now: typeof state) => unknown) {
      await act(async () => void (await step(state)));
      await settle();
    },
    /** What the open form says beside its buttons. */
    said: () =>
      /role="alert"[^>]*>([^<]*)</.exec(renderToStaticMarkup(
        createElement(Form, {
          ...state,
          onSaveUser: state.saveUser,
          onInviteUser: state.inviteUser,
          onDeleteUser: state.deleteUser,
        })
      ))?.[1] ?? '',
    async close() {
      await act(async () => root.unmount());
      globalThis.fetch = before.fetch;
      place('window', before.window);
      place('document', before.document);
    },
  };
}

const TAKEN = /The username “Ann” already exists\./;

describe('a new account with a username that exists', () => {
  for (const username of ['Ann', 'ann', '  ANN ']) {
    it(`the store refuses “${username}” and keeps the account`, () => {
      add('Ann');
      const kept = stored();
      assert.throws(() => add(username, { password: 'another-password' }), TAKEN);
      assert.deepEqual(stored(), kept);
    });
  }

  it('an account made a moment ago somewhere else counts too', () => {
    add('Ann');
    m.auth.listUsers();
    // (Another part of the server wrote it: this one still has its short-lived copy.)
    const late = { ...storedAs(m.auth.findUserByUsername('Ann')!.id), id: 'late', username: 'Bea' };
    m.tables.saveUsers([...m.tables.loadUsers(), late]);
    assert.throws(() => add('bea'), /The username “Bea” already exists\./);
    add('Cal');
    assert.deepEqual(
      stored().map(user => user.username),
      ['Ann', 'Bea', 'boss', 'Cal']
    );
  });

  it('the users route answers 409 and keeps the account, its password and its id', async () => {
    const ann = add('Ann');
    const kept = stored();
    const log = m.audit.listAuditLog().length;
    const answer = await post('users', { username: 'ann', password: 'another-password', role: 'user' });
    assert.deepEqual([answer.status, answer.code], [409, 'name_taken']);
    assert.match(answer.error ?? '', TAKEN);
    assert.deepEqual(stored(), kept);
    assert.equal(m.auth.verifyUserCredentials('ann', 'Ann-first-password')?.id, ann.id);
    assert.equal(m.audit.listAuditLog().length, log);
  });

  it('the invite route answers 409: nothing is saved, no link is made and no mail is sent', async () => {
    add('Ann');
    const kept = stored();
    const answer = await post('invite', { username: 'ANN', email: 'other@example.com' });
    assert.deepEqual([answer.status, answer.code], [409, 'name_taken']);
    assert.match(answer.error ?? '', TAKEN);
    assert.deepEqual(stored(), kept);
    assert.deepEqual([m.tables.loadPasswordResetTokens().length, mails.length], [0, 0]);
  });

  it('a rename to a username that exists is refused in the same words', async () => {
    add('Ann');
    const bea = add('Bea');
    const kept = stored();
    const answer = await post('users', { ...NEW, id: bea.id, username: 'ann' });
    assert.equal(answer.status, 409);
    assert.match(answer.error ?? '', TAKEN);
    assert.deepEqual(stored(), kept);
  });

  it('a new name, the same name in other capitals and a second invite still go', async () => {
    const ann = add('Ann', { email: 'ann@example.com' });
    assert.equal((await post('users', { ...NEW, username: 'Bea', password: 'x'.repeat(9) })).status, 200);
    assert.equal((await post('users', { ...NEW, id: ann.id, username: 'ANN' })).status, 200);
    assert.equal(storedAs(ann.id).username, 'ANN');
    assert.equal((await post('invite', { id: ann.id, username: 'ANN' })).status, 200);
    assert.equal((await post('invite', { username: 'Cal', email: 'cal@example.com' })).status, 200);
    assert.deepEqual([stored().length, mails.length], [4, 2]);
  });

  it('the page can send an invite again after the mail failed, to the same account', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedUserId('__new__'));
      await page.run(now =>
        now.setUserForm(form => ({ ...form, username: 'Dee', email: 'dee@example.com' }))
      );
      mailFails = true;
      await page.run(now => now.inviteUser());
      const { id } = m.auth.findUserByUsername('Dee')!;
      assert.deepEqual(
        [page.said(), page.state().selectedUser?.id],
        ['The mail server did not answer.', id]
      );
      mailFails = false;
      await page.run(now => now.inviteUser());
      await page.run(now => now.inviteUser());
      assert.deepEqual([page.said(), page.state().selectedUser?.id], ['', id]);
      assert.deepEqual([mails.length, stored().length, storedAs(id).username], [2, 2, 'Dee']);
    } finally {
      await page.close();
    }
  });

  for (const press of ['saveUser', 'inviteUser'] as const) {
    it(`the page says so beside its buttons and keeps what was typed (${press})`, async () => {
      add('Ann');
      const kept = stored();
      const page = await openPage();
      try {
        await page.run(now => now.setSelectedUserId('__new__'));
        await page.run(now =>
          now.setUserForm(form => ({
            ...form,
            username: 'ann',
            password: 'another-password',
            email: 'other@example.com',
          }))
        );
        await page.run(now => now[press]());
        assert.match(page.said(), TAKEN);
        assert.equal(page.state().userForm.username, 'ann');
        assert.deepEqual(stored(), kept);
        // It goes with the form it was about.
        const ann = page.state().users.find(user => user.username === 'Ann')!;
        await page.run(now => now.setSelectedUserId(ann.id));
        assert.equal(page.said(), '');
      } finally {
        await page.close();
      }
    });
  }
});

/**
 * An account and a group with every field of their types set: a new field doesn't compile until it
 * is added here, and then the rows below look at it too.
 */
const FULL_USER: Required<AuthUser> = {
  id: 'full',
  username: 'Fay',
  passwordHash: 'a-made-up-hash',
  envPasswordHash: 'another-made-up-hash',
  role: 'viewer',
  groupIds: ['team'],
  blockedFeatures: ['video'],
  enabled: false,
  createdAt: 5,
  updatedAt: 6,
  comfyUiUrl: 'http://127.0.0.1:8188',
  quotaMaxPerMinute: 7,
  scheduledCampaign: {
    enabled: true,
    target: 'topics',
    count: 2,
    intervalMin: 30,
    autoQueueComfyUi: false,
  },
  exportEnabled: true,
  totpSecret: 'MADEUPSECRET',
  totpEnabled: true,
  email: 'fay@example.com',
  emailNotifyBatch: false,
  emailNotifySecurity: false,
};
const FULL_GROUP: Required<AuthGroup> = {
  id: 'team',
  name: 'Team',
  description: 'Made up',
  blockedFeatures: ['video'],
  quotaMaxPerMinute: 9,
  createdAt: 5,
  updatedAt: 6,
};
const putFull = () => {
  m.auth.saveUsers([...m.tables.loadUsers(), FULL_USER]);
  m.auth.saveGroups([FULL_GROUP]);
};
const without = <T extends { updatedAt: number }>({ updatedAt: _at, ...rest }: T) => rest;
/** What a save changed on the full account: field by field. */
const changed = (now: object, was: object) =>
  Object.fromEntries(
    [...new Set([...Object.keys(now), ...Object.keys(was)])]
      .filter(key => key !== 'updatedAt')
      .map(key => [key, (now as never)[key], (was as never)[key]] as const)
      .filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b))
      .map(([key, a]) => [key, a])
  );
const userChange = () => changed(storedAs('full'), FULL_USER);
const groupChange = () => changed(m.tables.loadGroups().find(({ id }) => id === 'team')!, FULL_GROUP);

describe('saving an account, with every field set', () => {
  beforeEach(putFull);

  it('the store: every field', () => {
    m.auth.upsertUser({ id: 'full', username: 'Fay' });
    assert.deepEqual(without(storedAs('full')), without(FULL_USER));
  });

  it('the users route: every field', async () => {
    assert.equal((await post('users', { id: 'full', username: 'Fay' })).status, 200);
    assert.deepEqual(userChange(), {});
    await post('users', { id: 'full', username: 'Fay', role: 'user', enabled: true });
    assert.deepEqual(userChange(), { role: 'user', enabled: true });
  });

  it('the invite route: every field', async () => {
    assert.equal((await post('invite', { id: 'full' })).status, 200);
    assert.deepEqual([userChange(), mails.length], [{}, 1]);
  });

  it('the page: Save user and the invite, nothing edited', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedUserId('full'));
      await page.run(now => now.inviteUser());
      assert.deepEqual([page.said(), userChange()], ['', {}]);
      await page.run(now => now.saveUser());
      assert.deepEqual([page.state().status, userChange()], ['User saved.', {}]);
    } finally {
      await page.close();
    }
  });

  it('a new account still starts from the usual settings', async () => {
    assert.equal((await post('users', { username: 'Gus', password: 'x'.repeat(9) })).status, 200);
    const { role, groupIds, blockedFeatures, enabled } = m.auth.findUserByUsername('Gus')!;
    assert.deepEqual([role, groupIds, blockedFeatures, enabled], ['user', [], [], true]);
  });
});

/** An account with an authenticator on. */
function withAuthenticator() {
  const { id } = add('Hal');
  m.auth.updateUserProfile(id, { totpSecret: 'MADEUPSECRET', totpEnabled: true });
  return id;
}
/** The account's own Profile page switches it off. */
const switchOff = (own: string, currentPassword: string) =>
  m.totp.POST(
    new Request('http://castcut.test/api/auth/totp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: own },
      body: JSON.stringify({ action: 'disable', currentPassword }),
    })
  );

describe('what an administrator takes away goes', () => {
  beforeEach(putFull);

  it('an emptied address and quota, on the page', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedUserId('full'));
      await page.run(now =>
        now.setUserForm(form => ({ ...form, email: '', quotaMaxPerMinute: '' }))
      );
      await page.run(now => now.saveUser());
      assert.deepEqual(userChange(), { email: undefined, quotaMaxPerMinute: undefined });
    } finally {
      await page.close();
    }
  });

  it('an emptied quota with an invite', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedUserId('full'));
      await page.run(now => now.setUserForm(form => ({ ...form, quotaMaxPerMinute: '' })));
      await page.run(now => now.inviteUser());
      assert.deepEqual(userChange(), { quotaMaxPerMinute: undefined });
    } finally {
      await page.close();
    }
  });

  it('an empty ComfyUI address, groups and blocks, and a quota of 0, on the route', async () => {
    const gone = { comfyUiUrl: '', groupIds: [], blockedFeatures: [], quotaMaxPerMinute: 0 };
    await post('users', { id: 'full', username: 'Fay', ...gone });
    assert.deepEqual(userChange(), {
      comfyUiUrl: undefined,
      groupIds: [],
      blockedFeatures: [],
      quotaMaxPerMinute: undefined,
    });
  });

  it('an authenticator is as its owner left it', async () => {
    const id = withAuthenticator();
    const own = m.session.createSessionToken({ userId: id, username: 'Hal', role: 'user' });
    const off = await switchOff(`prompt-studio-session=${own}`, 'Hal-first-password');
    assert.equal(off.status, 200);
    await post('users', { ...NEW, id, username: 'Hal' });
    assert.equal(Boolean(storedAs(id).totpEnabled), false);
  });

  it('an administrator sets a new password, then switches it off as that user', async () => {
    const id = withAuthenticator();
    await post('users', { ...NEW, id, username: 'Hal', password: 'a-new-password' });
    assert.equal(storedAs(id).totpEnabled, true);
    const asHal = await m.impersonate.POST(
      new Request('http://castcut.test/api/auth/impersonate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ userId: id }),
      })
    );
    const own = (asHal!.headers.get('set-cookie') ?? '').split(';')[0]!;
    assert.equal((await switchOff(own, 'a-new-password')).status, 200);
    assert.equal(storedAs(id).totpEnabled, false);
  });
});

describe('saving a group', () => {
  beforeEach(putFull);
  const GROUP_TAKEN = /The group “Team” already exists\./;

  for (const name of ['Team', '  TEAM ']) {
    it(`a new group named “${name}” is refused, and the group and its members stay`, async () => {
      assert.throws(() => m.auth.upsertGroup({ name, blockedFeatures: [] }), GROUP_TAKEN);
      const answer = await post('groups', { name, blockedFeatures: [] });
      assert.deepEqual([answer.status, answer.code], [409, 'name_taken']);
      assert.match(answer.error ?? '', GROUP_TAKEN);
      assert.deepEqual([m.tables.loadGroups().length, groupChange()], [1, {}]);
      const member = { ...FULL_USER, role: 'user' as const, blockedFeatures: [] };
      assert.equal(m.auth.resolveBlockedFeatures(member).has('video'), true);
    });
  }

  it('a rename to a name that exists is refused; two that share one already can be saved', async () => {
    const other = m.auth.upsertGroup({ name: 'Other', blockedFeatures: [] });
    assert.equal((await post('groups', { id: other.id, name: 'team' })).status, 409);
    m.auth.saveGroups([FULL_GROUP, { ...FULL_GROUP, id: 'twin' }]);
    assert.equal((await post('groups', { id: 'twin', name: 'Team', description: 'B' })).status, 200);
  });

  it('a group made a moment ago somewhere else counts too', () => {
    m.auth.listGroups();
    m.tables.saveGroups([FULL_GROUP, { ...FULL_GROUP, id: 'late', name: 'Late' }]);
    assert.throws(() => m.auth.upsertGroup({ name: 'late' }), /The group “Late” already exists\./);
  });

  it('every field, in the store and on the route', async () => {
    m.auth.upsertGroup({ id: 'team', name: 'Team' });
    assert.deepEqual(without(m.tables.loadGroups()[0]!), without(FULL_GROUP));
    assert.equal((await post('groups', { id: 'team', name: 'Crew' })).status, 200);
    assert.deepEqual(groupChange(), { name: 'Crew' });
  });

  it('the page: says that the name exists; an emptied quota and description go', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedGroupId('__new__'));
      await page.run(now => now.setGroupForm(form => ({ ...form, name: 'team' })));
      await page.run(now => now.saveGroup());
      assert.match(page.state().status ?? '', GROUP_TAKEN);
      assert.deepEqual([m.tables.loadGroups().length, groupChange()], [1, {}]);
      await page.run(now => now.setSelectedGroupId('team'));
      await page.run(now =>
        now.setGroupForm(form => ({ ...form, quotaMaxPerMinute: '', description: '' }))
      );
      await page.run(now => now.saveGroup());
      assert.deepEqual(groupChange(), { description: undefined, quotaMaxPerMinute: undefined });
    } finally {
      await page.close();
    }
  });
});

describe('saving your own Profile', () => {
  let id = '';
  const FIRST = 'Hal-first-password';
  const save = async (body: unknown) => {
    const own = m.session.createSessionToken({ userId: id, username: 'Hal', role: 'user' });
    const answer = await m.profile.PATCH(
      new Request('http://castcut.test/api/auth/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: `prompt-studio-session=${own}` },
        body: JSON.stringify(body),
      })
    );
    const { error } = (await answer!.json()) as { error?: string };
    return { status: answer!.status, error };
  };
  beforeEach(() => {
    id = withAuthenticator();
  });

  it('takes the fields of the Profile form', async () => {
    const was = storedAs(id);
    const extra = {
      totpEnabled: false,
      totpSecret: '',
      role: 'admin',
      enabled: false,
      blockedFeatures: ['video'],
      quotaMaxPerMinute: 1,
    };
    assert.equal((await save(extra)).status, 200);
    assert.deepEqual(changed(storedAs(id), was), {});
    await save({ ...extra, email: 'hal@example.com', currentPassword: FIRST });
    assert.deepEqual(changed(storedAs(id), was), { email: 'hal@example.com' });
  });

  for (const [name, currentPassword] of [
    ['none', undefined],
    ['an empty one', ''],
    ['a wrong one', 'not-the-password'],
  ] as const) {
    it(`a new password needs the current one: ${name}`, async () => {
      const was = storedAs(id);
      const answer = await save({
        password: 'a-new-password',
        currentPassword,
        email: 'hal@example.com',
      });
      assert.equal(answer.status, 400);
      assert.match(answer.error ?? '', /current password/i);
      assert.deepEqual(changed(storedAs(id), was), {});
      assert.equal(m.audit.listAuditLog().length, 0);
    });
  }

  for (const [what, was, email] of [
    ['a first address', undefined, 'hal@example.com'],
    ['a change of address', 'old@example.com', 'hal@example.com'],
    ['a removal', 'old@example.com', ''],
  ] as const) {
    it(`${what} goes with the current password`, async () => {
      m.auth.upsertUser({ id, username: 'Hal', email: was });
      const before = storedAs(id);
      for (const currentPassword of [undefined, '', 'not-the-password']) {
        const answer = await save({ email, currentPassword, exportEnabled: true });
        assert.equal(answer.status, 400);
        assert.match(answer.error ?? '', /current password/i);
        assert.deepEqual(changed(storedAs(id), before), {});
      }
      assert.equal((await save({ email, currentPassword: FIRST })).status, 200);
      assert.equal(storedAs(id).email, email || undefined);
    });
  }

  it('an address that stays the same needs none, nor does an administrator’s change', async () => {
    assert.equal((await save({ email: '', exportEnabled: true })).status, 200);
    assert.equal((await post('users', { id, username: 'Hal', email: 'a@example.com' })).status, 200);
    assert.equal((await save({ email: ' a@example.com ', exportEnabled: false })).status, 200);
    assert.deepEqual([storedAs(id).email, storedAs(id).exportEnabled], ['a@example.com', false]);
  });

  it('the page’s own save: every field, and a new password with the current one', async () => {
    const form = {
      comfyUiUrl: '',
      exportEnabled: true,
      emailNotifyBatch: false,
      emailNotifySecurity: false,
    };
    const { scheduledCampaign } = FULL_USER;
    const was = storedAs(id);
    assert.equal((await save(form)).status, 200);
    assert.equal((await save({ scheduledCampaign })).status, 200);
    const { comfyUiUrl: _none, ...set } = form;
    assert.deepEqual(changed(storedAs(id), was), { ...set, scheduledCampaign });
    const answer = await save({ ...form, password: 'a-new-password', currentPassword: FIRST });
    assert.equal(answer.status, 200);
    assert.equal(m.auth.verifyUserCredentials('Hal', 'a-new-password')?.id, id);
    assert.equal(m.auth.verifyUserCredentials('Hal', FIRST), null);
    assert.equal(storedAs(id).totpEnabled, true);
  });
});

describe('a page that was opened earlier', () => {
  beforeEach(putFull);
  /** What happened to the account and the group since: by its owner and by another administrator. */
  const SINCE = {
    email: 'new@example.com',
    enabled: false,
    blockedFeatures: ['gallery' as const],
    groupIds: [],
  };
  const THEN = { ...FULL_USER, email: undefined, enabled: true, blockedFeatures: [] };
  const quota = (form: { quotaMaxPerMinute: string }) => ({ ...form, quotaMaxPerMinute: '3' });

  for (const press of ['saveUser', 'inviteUser'] as const) {
    it(`sends only what was edited in it (${press})`, async () => {
      m.auth.saveUsers([...m.tables.loadUsers().filter(({ id }) => id !== 'full'), THEN]);
      const page = await openPage();
      try {
        await page.run(now => now.setSelectedUserId('full'));
        m.auth.upsertUser({ id: 'full', username: 'Fay', ...SINCE });
        await page.run(now => now.setUserForm(form => ({ ...form, ...quota(form) })));
        await page.run(now => now[press]());
        assert.equal(page.said(), '');
        assert.deepEqual(changed(storedAs('full'), THEN), { ...SINCE, quotaMaxPerMinute: 3 });
      } finally {
        await page.close();
      }
    });
  }

  it('sends only what was edited in a group', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedGroupId('team'));
      const since = { description: 'Newer', blockedFeatures: ['video' as const, 'gallery' as const] };
      m.auth.upsertGroup({ id: 'team', name: 'Team', ...since });
      await page.run(now => now.setGroupForm(form => ({ ...form, ...quota(form) })));
      await page.run(now => now.saveGroup());
      assert.deepEqual(groupChange(), { ...since, quotaMaxPerMinute: 3 });
    } finally {
      await page.close();
    }
  });

  it('a list that ends up as it was is not an edit', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedGroupId('team'));
      await page.run(now => now.setGroupForm(form => ({ ...form, blockedFeatures: [] })));
      await page.run(now => now.setGroupForm(form => ({ ...form, blockedFeatures: ['video'] })));
      m.auth.upsertGroup({ id: 'team', name: 'Team', blockedFeatures: ['gallery'] });
      await page.run(now => now.saveGroup());
      assert.deepEqual(groupChange(), { blockedFeatures: ['gallery'] });
    } finally {
      await page.close();
    }
  });

  it('says that an account or a group no longer exists', async () => {
    const page = await openPage();
    try {
      await page.run(now => now.setSelectedUserId('full'));
      await page.run(now => now.setSelectedGroupId('team'));
      m.auth.deleteUser('full');
      m.auth.deleteGroup('team');
      const typed = { password: 'a-new-password', email: 'new@example.com' };
      await page.run(now => now.setUserForm(form => ({ ...form, ...typed })));
      for (const press of ['saveUser', 'inviteUser'] as const) {
        await page.run(now => now[press]());
        assert.match(page.said(), /This user no longer exists\./);
      }
      await page.run(now => now.saveGroup());
      assert.match(page.state().status ?? '', /This group no longer exists\./);
      assert.deepEqual([stored().length, m.tables.loadGroups().length, mails.length], [1, 0, 0]);
    } finally {
      await page.close();
    }
  });
});

describe('a save starts from the accounts as they are now', () => {
  /** This part of the server has just read them; then another part writes. */
  const meanwhile = () => {
    m.auth.listUsers();
    m.tables.saveUsers([
      ...m.tables.loadUsers().filter(({ username }) => username !== 'Gone'),
      { ...FULL_USER, id: 'late', username: 'Late' },
    ]);
    m.tables.saveGroups([FULL_GROUP, { ...FULL_GROUP, id: 'late', name: 'Late' }]);
  };
  let ann = '';
  beforeEach(() => {
    putFull();
    ann = add('Ann', { groupIds: ['team'] }).id;
    add('Gone');
  });
  const names = () => stored().map(user => user.username);

  it('a Profile save', () => {
    meanwhile();
    m.auth.updateUserProfile(ann, { exportEnabled: true });
    assert.deepEqual(names(), ['Ann', 'boss', 'Fay', 'Late']);
    assert.equal(storedAs(ann).exportEnabled, true);
  });

  it('deleting a user', () => {
    meanwhile();
    m.auth.deleteUser(ann);
    assert.deepEqual(names(), ['boss', 'Fay', 'Late']);
  });

  it('deleting a group', () => {
    meanwhile();
    m.auth.deleteGroup('team');
    assert.deepEqual(names(), ['Ann', 'boss', 'Fay', 'Late']);
    assert.deepEqual(storedAs(ann).groupIds, []);
    assert.deepEqual(
      m.tables.loadGroups().map(group => group.id),
      ['late']
    );
  });

  for (const route of ['users', 'invite'] as const) {
    it(`the ${route} route: an account deleted a moment ago`, async () => {
      const { id } = m.auth.findUserByUsername('Gone')!;
      meanwhile();
      const typed = { password: 'a-new-password', email: 'gone@example.com' };
      assert.equal((await post(route, { id, username: 'Gone', ...typed })).status, 404);
      assert.deepEqual([names(), mails.length], [['Ann', 'boss', 'Fay', 'Late'], 0]);
    });
  }

  it('the groups route: the same, and a group made a moment ago is found', async () => {
    meanwhile();
    assert.equal((await post('groups', { id: 'late', name: 'Later' })).status, 200);
    m.auth.listGroups();
    m.tables.saveGroups([FULL_GROUP]);
    assert.equal((await post('groups', { id: 'late', name: 'Later' })).status, 404);
    assert.equal(m.tables.loadGroups().length, 1);
  });

  it('a password reset', () => {
    const token = m.reset.createPasswordResetToken(ann);
    meanwhile();
    assert.equal(m.reset.consumePasswordResetToken(token, 'a-new-password').ok, true);
    assert.deepEqual(names(), ['Ann', 'boss', 'Fay', 'Late']);
    assert.equal(m.auth.verifyUserCredentials('Ann', 'a-new-password')?.id, ann);
  });
});

describe('the role in an invite', () => {
  beforeEach(putFull);
  const invite = (id: string, role?: string) =>
    post('invite', { id, role, email: 'someone@example.com' });

  for (const was of ['admin', 'viewer'] as const) {
    it(`a change from ${was} to user is saved`, async () => {
      const { id } = add('Ivy', { role: was });
      assert.equal((await invite(id, 'user')).status, 200);
      assert.equal(storedAs(id).role, 'user');
    });
    it(`none sent: ${was} stays`, async () => {
      const { id } = add('Ivy', { role: was });
      assert.equal((await invite(id)).status, 200);
      assert.equal(storedAs(id).role, was);
    });
  }

  it('the last administrator stays one, and no mail goes', async () => {
    const boss = m.auth.findUserByUsername('boss')!;
    assert.equal((await invite(boss.id, 'user')).status, 400);
    assert.deepEqual([storedAs(boss.id).role, mails.length], ['admin', 0]);
  });
});

describe('scheduled campaign lastRunAt belongs to the server', () => {
  beforeEach(putFull);

  it('campaignWithStoredLastRun keeps stored time, omits when none stored, and passes through undefined', () => {
    const base = {
      enabled: true,
      target: 'topics' as const,
      count: 2,
      intervalMin: 30,
      autoQueueComfyUi: false,
    };
    assert.equal(m.auth.campaignWithStoredLastRun(undefined, { ...base, lastRunAt: 9999 }), undefined);
    assert.deepEqual(
      m.auth.campaignWithStoredLastRun({ ...base, count: 3, lastRunAt: 100 }, { ...base, lastRunAt: 9999 }),
      { ...base, count: 3, lastRunAt: 9999 }
    );
    const withoutStored = m.auth.campaignWithStoredLastRun({ ...base, count: 4, lastRunAt: 100 }, base);
    assert.deepEqual(withoutStored, { ...base, count: 4 });
    assert.equal('lastRunAt' in withoutStored!, false);
  });

  it('profile, users, and invite keep the stored lastRunAt when a page sends an older one', async () => {
    const base = {
      enabled: true,
      target: 'topics' as const,
      count: 2,
      intervalMin: 30,
      autoQueueComfyUi: false,
    };
    const { id } = add('Cam', {
      email: 'cam@example.com',
      scheduledCampaign: { ...base, lastRunAt: 100 },
    });

    // Simulate the server running the campaign after the page was opened.
    const storedAfterRun = () => {
      const users = m.tables.loadUsers();
      m.auth.saveUsers(
        users.map(u =>
          u.id === id ? { ...u, scheduledCampaign: { ...base, lastRunAt: 9999 } } : u
        )
      );
    };

    // 1. Profile route
    storedAfterRun();
    const own = m.session.createSessionToken({ userId: id, username: 'Cam', role: 'user' });
    const profileRes = await m.profile.PATCH(
      new Request('http://castcut.test/api/auth/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: `prompt-studio-session=${own}` },
        body: JSON.stringify({ scheduledCampaign: { ...base, count: 3, lastRunAt: 100 } }),
      })
    );
    assert.equal(profileRes!.status, 200);
    assert.equal(storedAs(id).scheduledCampaign?.lastRunAt, 9999);
    assert.equal(storedAs(id).scheduledCampaign?.count, 3);

    // 2. Users route
    storedAfterRun();
    const usersRes = await post('users', {
      id,
      username: 'Cam',
      scheduledCampaign: { ...base, count: 4, lastRunAt: 100 },
    });
    assert.equal(usersRes.status, 200);
    assert.equal(storedAs(id).scheduledCampaign?.lastRunAt, 9999);
    assert.equal(storedAs(id).scheduledCampaign?.count, 4);

    // 3. Invite route
    storedAfterRun();
    const inviteRes = await post('invite', {
      id,
      username: 'Cam',
      email: 'cam@example.com',
      scheduledCampaign: { ...base, count: 5, lastRunAt: 100 },
    });
    assert.equal(inviteRes.status, 200);
    assert.equal(storedAs(id).scheduledCampaign?.lastRunAt, 9999);
    assert.equal(storedAs(id).scheduledCampaign?.count, 5);
  });
});
