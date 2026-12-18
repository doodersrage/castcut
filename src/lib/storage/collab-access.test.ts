/**
 * Collab scope (2026-12-10), through the route itself (GET/POST /api/collab):
 *
 * - off by default: every request refused;
 * - sign-in on: an account's own room is its own (a second account can't read or write it), and
 *   the same account in two browsers shares it; a shared project's room is open only to accounts
 *   in its groups;
 * - the presence name and id come from the session, not the page;
 * - a draft naming a held or pending picture is never kept or sent.
 *
 * Only the route and helpers that exist on main before the fix are imported, so this file runs
 * (and fails) against the old route too.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

type Modules = {
  route: typeof import('../../app/api/collab/route');
  db: typeof import('../sqlite/studio-db');
  store: typeof import('../auth/store');
  session: typeof import('../auth/session');
  held: typeof import('../sqlite/adult-held');
  seal: typeof import('../gallery/adult-seal-server');
  gallery: typeof import('../sqlite/gallery');
  projects: typeof import('./shared-projects-store');
  collab: typeof import('./collab-store');
};
let m: Modules;
let tempDir = '';
const previous = {
  data: process.env.PROMPT_DATA_DIR,
  auth: process.env.PROMPT_AUTH_ENABLED,
  collab: process.env.COLLAB_ENABLED,
  redis: process.env.COLLAB_REDIS_URL,
};

before(async () => {
  mock.module('server-only', { defaultExport: {}, namedExports: {} });
  m = {
    route: await import('../../app/api/collab/route'),
    db: await import('../sqlite/studio-db'),
    store: await import('../auth/store'),
    session: await import('../auth/session'),
    held: await import('../sqlite/adult-held'),
    seal: await import('../gallery/adult-seal-server'),
    gallery: await import('../sqlite/gallery'),
    projects: await import('./shared-projects-store'),
    collab: await import('./collab-store'),
  };
});

after(() => {
  for (const [key, name] of [
    ['data', 'PROMPT_DATA_DIR'],
    ['auth', 'PROMPT_AUTH_ENABLED'],
    ['collab', 'COLLAB_ENABLED'],
    ['redis', 'COLLAB_REDIS_URL'],
  ] as const) {
    if (previous[key] === undefined) delete process.env[name];
    else process.env[name] = previous[key];
  }
});

beforeEach(() => {
  m.db.closeStudioDb();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-collab-access-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.COLLAB_REDIS_URL;
  delete process.env.COLLAB_ENABLED;
  process.env.PROMPT_AUTH_ENABLED = 'false';
  m.store.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  // Not on main: rooms were module state there too, so a fresh room per test needs this.
  (m.collab as { resetCollabRoomsForTests?: () => void }).resetCollabRoomsForTests?.();
});

afterEach(() => {
  m.db.closeStudioDb();
  m.store.invalidateAuthStoreCache();
  m.held.resetAdultHeldRegisterCache();
  m.seal.resetAdultSealCaches();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

type Browser = { cookie?: string };
type SseEvent = { event: string; data: unknown };

function request(url: string, browser: Browser, init: RequestInit = {}): Request {
  return new Request(`http://castcut.test${url}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(browser.cookie ? { cookie: browser.cookie } : {}),
    },
  });
}

/** Opens the room's stream, reads what it sends on joining, then closes it. */
async function join(
  browser: Browser,
  projectId?: string
): Promise<{ status: number; events: SseEvent[]; hello?: { peerId: string; displayName: string } }> {
  const controller = new AbortController();
  const query = projectId === undefined ? '' : `?projectId=${encodeURIComponent(projectId)}`;
  const response = await m.route.GET(
    request(`/api/collab${query}`, browser, { signal: controller.signal })
  );
  if (response.status !== 200 || !response.body) {
    controller.abort();
    return { status: response.status, events: [] };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 300;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>(resolve => setTimeout(() => resolve(null), deadline - Date.now())),
    ]);
    if (!chunk || chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  controller.abort();
  await reader.cancel().catch(() => undefined);
  const events = text
    .split('\n\n')
    .filter(Boolean)
    .map(block => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? '';
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { event, data: data ? (JSON.parse(data) as unknown) : null };
    });
  const hello = events.find(entry => entry.event === 'hello')?.data as
    | { peerId: string; displayName: string }
    | undefined;
  return { status: 200, events, hello };
}

function drafts(events: SseEvent[]): Array<{ draft: string; peerId: string }> {
  return events
    .filter(entry => entry.event === 'draft')
    .map(entry => entry.data as { draft: string; peerId: string });
}

async function post(browser: Browser, body: unknown) {
  const response = await m.route.POST(
    request('/api/collab', browser, { method: 'POST', body: JSON.stringify(body) })
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

/** A presence id the page may send: the server's (hello), or one the page made up (old route). */
async function peerIdFor(browser: Browser, projectId?: string): Promise<string> {
  const joined = await join(browser, projectId);
  return joined.hello?.peerId ?? `page-made-${Math.random().toString(36).slice(2)}`;
}

function signInOn(): void {
  process.env.PROMPT_AUTH_ENABLED = 'true';
  m.store.invalidateAuthStoreCache();
}

function account(username: string, groupIds: string[] = []): { id: string; username: string } {
  const user = m.store.upsertUser({
    username,
    password: 'a-long-test-password-1',
    role: 'user',
    groupIds,
    blockedFeatures: [],
    enabled: true,
  });
  return { id: user.id, username: user.username };
}

/** A signed-in browser for an account (its own session). */
function browserFor(user: { id: string; username: string }): Browser {
  const token = m.session.createSessionToken({
    userId: user.id,
    username: user.username,
    role: 'user',
    sessionId: `s-${Math.random().toString(36).slice(2)}`,
  });
  return { cookie: `${m.session.SESSION_COOKIE_NAME}=${token}` };
}

describe('collab is off by default', () => {
  it('refuses every connection and request with COLLAB_ENABLED unset (sign-in off)', async () => {
    const local: Browser = {};
    assert.equal((await join(local)).status, 403);
    assert.equal((await join(local, 'default')).status, 403);
    const presence = await post(local, {
      type: 'presence',
      projectId: 'default',
      peer: { peerId: 'p1', displayName: 'You', projectId: 'default', lastSeenAt: 1 },
    });
    assert.equal(presence.status, 403);
    const draft = await post(local, { type: 'draft', peerId: 'p1', draft: 'hello' });
    assert.equal(draft.status, 403);
    assert.equal((await post(local, 'not an object')).status, 403);
  });

  it('refuses with sign-in on too, signed in or not', async () => {
    signInOn();
    const alice = browserFor(account('alice'));
    assert.equal((await join(alice)).status, 403);
    assert.equal((await join({})).status, 403);
    assert.equal((await post(alice, { type: 'draft', peerId: 'p', draft: 'x' })).status, 403);
  });

  it('only 1 / true / yes / on turn it on', async () => {
    for (const value of ['0', 'false', 'off', '', 'enabled']) {
      process.env.COLLAB_ENABLED = value;
      assert.equal((await join({})).status, 403, `COLLAB_ENABLED=${value}`);
    }
    process.env.COLLAB_ENABLED = 'true';
    assert.equal((await join({})).status, 200);
  });
});

describe('collab on, sign-in on: rooms follow accounts and project sharing', () => {
  beforeEach(() => {
    process.env.COLLAB_ENABLED = '1';
    signInOn();
  });

  it('a second account can neither read nor write another account’s room', async () => {
    const aliceAccount = account('alice');
    const alice = browserFor(aliceAccount);
    const bob = browserFor(account('bob'));
    const alicePeer = await peerIdFor(alice);
    const wrote = await post(alice, {
      type: 'draft',
      projectId: 'default',
      peerId: alicePeer,
      draft: 'alice private draft',
      fields: { hints: 'alice private draft' },
    });
    assert.equal(wrote.status, 200);

    // Bob joins "his" room, the old shared default room, and Alice's by id: nothing of hers.
    for (const projectId of [undefined, 'default', `user:${aliceAccount.id}`, 'alice']) {
      const joined = await join(bob, projectId);
      assert.ok(
        drafts(joined.events).every(entry => !entry.draft.includes('alice')),
        `bob read alice's draft via ${String(projectId)}`
      );
    }
    // Bob writes with Alice's presence id: refused, and Alice's room keeps her draft.
    const intruded = await post(bob, {
      type: 'draft',
      projectId: 'default',
      peerId: alicePeer,
      draft: 'bob was here',
    });
    assert.equal(intruded.status, 403);
    const bobPeer = await peerIdFor(bob);
    await post(bob, { type: 'draft', projectId: 'default', peerId: bobPeer, draft: 'bob own draft' });
    const aliceRoom = await join(alice);
    assert.deepEqual(
      drafts(aliceRoom.events).map(entry => entry.draft),
      ['alice private draft']
    );
  });

  it('the same account in two browsers shares its room (drafts and presence)', async () => {
    const alice = account('alice');
    const laptop = browserFor(alice);
    const phone = browserFor(alice);
    const laptopPeer = await peerIdFor(laptop);
    assert.equal(
      (await post(laptop, { type: 'presence', projectId: 'default', peer: { peerId: laptopPeer, displayName: 'page name', tool: 'compose' } })).status,
      200
    );
    assert.equal(
      (await post(laptop, { type: 'draft', projectId: 'default', peerId: laptopPeer, draft: 'from the laptop' })).status,
      200
    );
    const onPhone = await join(phone);
    assert.deepEqual(
      drafts(onPhone.events).map(entry => entry.draft),
      ['from the laptop']
    );
    const presence = onPhone.events.find(entry => entry.event === 'presence')?.data as {
      peers: Array<{ peerId: string; displayName: string }>;
    };
    assert.ok(presence.peers.some(peer => peer.peerId === laptopPeer));
    // Each browser has its own presence id.
    assert.notEqual(onPhone.hello?.peerId, laptopPeer);
  });

  it('a project’s room is open only to accounts in its groups; ids can’t be guessed into', async () => {
    const team = m.store.upsertGroup({ name: 'team', blockedFeatures: [] });
    const carol = browserFor(account('carol', [team.id]));
    const dave = browserFor(account('dave', [team.id]));
    const outsider = browserFor(account('erin'));
    const project = m.projects.upsertSharedProject({ name: 'Film', groupIds: [team.id] });

    const carolJoin = await join(carol, project.id);
    assert.equal(carolJoin.status, 200);
    const carolPeer = carolJoin.hello?.peerId ?? 'page-made';
    assert.equal(
      (await post(carol, { type: 'draft', projectId: project.id, peerId: carolPeer, draft: 'team draft' })).status,
      200
    );
    const daveJoin = await join(dave, project.id);
    assert.deepEqual(
      drafts(daveJoin.events).map(entry => entry.draft),
      ['team draft']
    );

    // Not a member: refused, read and write.
    assert.equal((await join(outsider, project.id)).status, 403);
    assert.equal(
      (await post(outsider, { type: 'draft', projectId: project.id, peerId: carolPeer, draft: 'x' })).status,
      403
    );
    assert.equal(
      (
        await post(outsider, {
          type: 'presence',
          projectId: project.id,
          peer: { peerId: carolPeer, displayName: 'carol' },
        })
      ).status,
      403
    );
    // An id that isn't a shared project (a guess, a local project, a room key): refused the same.
    for (const guess of ['local-project-1', `project:${project.id}`, `user:x`, project.id.slice(0, 8)]) {
      assert.equal((await join(carol, guess)).status, 403, guess);
    }
  });

  it('the presence name and id come from the session, never from the page', async () => {
    const alice = browserFor(account('alice'));
    const joined = await join(alice);
    assert.equal(joined.hello?.displayName, 'alice');
    const peerId = joined.hello?.peerId ?? 'page-made';
    // A made-up id is refused.
    const madeUp = await post(alice, {
      type: 'presence',
      projectId: 'default',
      peer: { peerId: 'i-made-this-up', displayName: 'alice', projectId: 'default', lastSeenAt: 1 },
    });
    assert.equal(madeUp.status, 403);
    // The issued id with another name: the account's own name is shown.
    const spoofed = await post(alice, {
      type: 'presence',
      projectId: 'default',
      peer: { peerId, displayName: 'The Admin', projectId: 'elsewhere', lastSeenAt: 1 },
    });
    assert.equal(spoofed.status, 200);
    const peers = spoofed.json.peers as Array<{ peerId: string; displayName: string; projectId: string }>;
    assert.deepEqual(
      peers.map(peer => [peer.displayName, peer.projectId]),
      [['alice', 'default']]
    );
    // An id issued for one room is refused in another, and to another account.
    const team = m.store.upsertGroup({ name: 'team', blockedFeatures: [] });
    const project = m.projects.upsertSharedProject({ name: 'Film', groupIds: [team.id] });
    const carol = browserFor(account('carol', [team.id]));
    const carolPeer = (await join(carol, project.id)).hello?.peerId ?? 'x';
    assert.equal(
      (await post(carol, { type: 'draft', projectId: 'default', peerId: carolPeer, draft: 'x' })).status,
      403
    );
    assert.equal(
      (await post(carol, { type: 'draft', projectId: 'default', peerId, draft: 'x' })).status,
      403
    );
  });
});

describe('collab on, sign-in off: one room for the install', () => {
  beforeEach(() => {
    process.env.COLLAB_ENABLED = '1';
  });

  it('every browser shares the local room; project rooms are refused', async () => {
    const one: Browser = {};
    const two: Browser = {};
    const joined = await join(one);
    assert.equal(joined.status, 200);
    assert.equal(joined.hello?.displayName, 'This install');
    await post(one, { type: 'draft', projectId: 'default', peerId: joined.hello!.peerId, draft: 'local draft' });
    assert.deepEqual(
      drafts((await join(two)).events).map(entry => entry.draft),
      ['local draft']
    );
    assert.equal((await join(one, 'some-project')).status, 403);
  });

  /** Streams listening to the install's room (the helper isn't on main before #357). */
  function listeners(): number {
    const count = (m.collab as { collabSubscriberCountForTests?: (key: string) => number })
      .collabSubscriberCountForTests;
    assert.ok(count, 'collabSubscriberCountForTests is exported');
    return count('user:local');
  }

  it('a page gone before its room is read leaves no listener behind', async () => {
    const controller = new AbortController();
    controller.abort();
    const response = await m.route.GET(request('/api/collab', {}, { signal: controller.signal }));
    assert.equal(response.status, 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(listeners(), 0);
  });

  it('a room that cannot be read closes the stream and leaves no listener behind', async () => {
    // A damaged room (as a foreign Redis record could be): reading it throws.
    await m.collab.updateCollabRoom('user:local', () => ({
      peers: null as unknown as [],
    }));
    const controller = new AbortController();
    const response = await m.route.GET(request('/api/collab', {}, { signal: controller.signal }));
    assert.equal(response.status, 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(listeners(), 0);
    const reader = response.body!.getReader();
    let done = false;
    while (!done) done = (await reader.read()).done;
    controller.abort();
  });

  it('the stream’s 4 s presence beat: an unreadable room is logged once, then the stream closes, with no unhandled rejection (#358)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const warned: string[] = [];
    mock.method(console, 'warn', (...args: unknown[]) => warned.push(String(args[0])));
    mock.timers.enable({ apis: ['setInterval'] });
    const controller = new AbortController();
    const settle = () => new Promise(resolve => setTimeout(resolve, 30));
    try {
      const response = await m.route.GET(
        request('/api/collab', {}, { signal: controller.signal })
      );
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('event: presence')) {
        text += decoder.decode((await reader.read()).value);
      }
      // Damaged after the stream opened: the next presence beat's read throws.
      await m.collab.updateCollabRoom('user:local', () => ({ peers: null as unknown as [] }));
      mock.timers.tick(4000);
      await settle();
      assert.deepEqual(unhandled, []);
      // The beat goes on: its ping still goes.
      text += decoder.decode((await reader.read()).value);
      assert.match(text, /event: ping/);
      mock.timers.tick(4000);
      await settle();
      mock.timers.tick(4000);
      await settle();
      // Still unreadable after three beats: the stream closes, and no listener is left behind.
      let done = false;
      const deadline = Date.now() + 2000;
      while (!done && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 500)),
        ]);
        done = next === null ? false : next.done;
      }
      assert.ok(done, 'the stream closed');
      assert.equal(listeners(), 0);
      assert.deepEqual(unhandled, []);
      // Logged once for the stream, with the reason.
      assert.equal(warned.length, 1);
      assert.match(warned[0]!, /^\[collab\] a room couldn’t be read for the presence beat: /);
    } finally {
      controller.abort();
      mock.timers.reset();
      mock.restoreAll();
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('a draft never carries anything from a held or pending picture', () => {
  const HELD_VIEW = '/api/comfyui/view?filename=held_00001_.png&subfolder=&type=output';
  const PLAIN_VIEW = '/api/comfyui/view?filename=plain_00001_.png&subfolder=&type=output';

  beforeEach(() => {
    process.env.COLLAB_ENABLED = '1';
  });

  function withhold(owner: string | null, id: string, filename: string, state: 'pending' | 'withheld') {
    m.held.recordAdultHeldFile(owner, id, { file: { filename, subfolder: '', type: 'output' }, promptId: `job-${id}` }, state);
    m.held.resetAdultHeldRegisterCache();
    m.seal.resetAdultSealCaches();
  }

  async function sendDraft(browser: Browser, extra: Record<string, unknown>) {
    const peerId = await peerIdFor(browser);
    return post(browser, { type: 'draft', projectId: 'default', peerId, ...extra });
  }

  for (const state of ['pending', 'withheld'] as const) {
    it(`a ${state} picture's address in the text: the whole draft is dropped (sign-in off)`, async () => {
      withhold(null, 'e-held', 'held_00001_.png', state);
      const sent = await sendDraft({}, {
        draft: `a woman at a window ${HELD_VIEW}`,
        fields: { positive: `a woman at a window`, hints: `see ${HELD_VIEW}` },
      });
      assert.equal(sent.status, 200);
      assert.equal(sent.json.withheld, true);
      assert.equal(JSON.stringify(sent.json).includes('a woman at a window'), false);
      const other = await join({});
      assert.deepEqual(drafts(other.events), []);
    });
  }

  it('a source the page names (a Gallery handoff) that is held: dropped; by entry, job or address', async () => {
    signInOn();
    const alice = account('alice');
    const browser = browserFor(alice);
    withhold(alice.id, 'e-held', 'held_00001_.png', 'pending');
    for (const source of [{ entryId: 'e-held' }, { promptId: 'job-e-held' }, { url: HELD_VIEW }]) {
      const sent = await sendDraft(browser, {
        draft: 'the prompt of that picture',
        fields: { positive: 'the prompt of that picture' },
        sources: [source],
      });
      assert.equal(sent.json.withheld, true, JSON.stringify(source));
    }
    // A Gallery row held on the server (an upload waiting for its check).
    m.gallery.holdGalleryEntryOnServer(alice.id, 'upload-1');
    const upload = await sendDraft(browser, {
      draft: 'from the upload',
      sources: [{ entryId: 'upload-1' }],
    });
    assert.equal(upload.json.withheld, true);
    assert.deepEqual(drafts((await join(browserFor(alice))).events), []);
  });

  it('a picture that may go is sent as before, and the sources never reach the room', async () => {
    const sent = await sendDraft({}, {
      draft: `a lighthouse ${PLAIN_VIEW}`,
      fields: { positive: 'a lighthouse' },
      sources: [{ url: PLAIN_VIEW }],
    });
    assert.equal(sent.json.withheld, undefined);
    const seen = drafts((await join({})).events);
    assert.deepEqual(
      seen.map(entry => entry.draft),
      [`a lighthouse ${PLAIN_VIEW}`]
    );
    assert.equal(JSON.stringify(seen).includes('sources'), false);
  });

  it('a draft kept with a source picture held later is no longer sent', async () => {
    const PLAIN_SOURCE = '/api/comfyui/view?filename=later_00001_.png&subfolder=&type=output';
    // Named only as a source: no picture address in the text.
    const sent = await sendDraft({}, {
      draft: 'the prompt of that picture',
      fields: { positive: 'the prompt of that picture' },
      sources: [{ entryId: 'e-later' }, { url: PLAIN_SOURCE }],
    });
    assert.equal(sent.json.withheld, undefined);
    const before = drafts((await join({})).events);
    assert.equal(before.length, 1);
    assert.equal(JSON.stringify(before).includes('e-later'), false);
    withhold(null, 'e-later', 'later_00001_.png', 'pending');
    assert.deepEqual(drafts((await join({})).events), []);
  });

  it('a draft kept before its picture was held is no longer sent', async () => {
    await sendDraft({}, { draft: `kept earlier ${HELD_VIEW}` });
    assert.equal(drafts((await join({})).events).length, 1);
    withhold(null, 'e-held', 'held_00001_.png', 'withheld');
    assert.deepEqual(drafts((await join({})).events), []);
  });
});
