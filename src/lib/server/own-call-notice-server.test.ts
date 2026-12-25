import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { OwnRouteError } from './own-call';
import {
  noticeOwnCallFailed,
  noticeOwnRouteFailed,
  resetOwnRouteNoticesForTest,
  type OwnCallNoticeDeps,
} from './own-call-notice-server';

type Added = Parameters<OwnCallNoticeDeps['add']>[0];

function deps(input: { auth: boolean; admin: string | null }) {
  const added: Added[] = [];
  const use: OwnCallNoticeDeps = {
    authEnabled: () => input.auth,
    administratorId: () => input.admin,
    add: notice => void added.push(notice),
    boot: () => 'boot-1',
  };
  return { use, added };
}

const said = { key: 'startup-resume:writer', title: "The episode writer didn't resume", reason: 'x' };

describe('noticeOwnCallFailed', () => {
  let warnings: string[] = [];
  beforeEach(() => {
    warnings = [];
    mock.method(console, 'warn', (...args: unknown[]) => void warnings.push(args.join(' ')));
  });
  afterEach(() => mock.restoreAll());

  it('sign-in on: a danger notice to the administrator, keyed per start', async () => {
    const { use, added } = deps({ auth: true, admin: 'admin-1' });
    assert.equal(await noticeOwnCallFailed(said, use), 'admin');
    assert.deepEqual(added, [
      {
        key: 'own-call:startup-resume:writer:boot-1',
        owner: 'admin-1',
        tone: 'danger',
        title: said.title,
        body: 'x',
      },
    ]);
  });

  it('sign-in off: to the local user (no owner)', async () => {
    const { use, added } = deps({ auth: false, admin: null });
    assert.equal(await noticeOwnCallFailed(said, use), 'local');
    assert.equal(added[0]?.owner, '');
    assert.equal(added[0]?.tone, 'danger');
  });

  it('sign-in on with no administrator: a log line only', async () => {
    const { use, added } = deps({ auth: true, admin: null });
    assert.equal(await noticeOwnCallFailed(said, use), 'none');
    assert.equal(added.length, 0);
    assert.ok(warnings.some(line => line.includes('No administrator account to tell')));
  });

  it('never throws', async () => {
    const { use } = deps({ auth: true, admin: 'admin-1' });
    use.add = () => {
      throw new Error('db locked');
    };
    assert.equal(await noticeOwnCallFailed(said, use), 'none');
  });

  it('a failed call to an own route is said once per job per start, naming the job and why', async () => {
    const savedToken = process.env.PROMPT_API_TOKEN;
    delete process.env.PROMPT_API_TOKEN;
    try {
      resetOwnRouteNoticesForTest();
      const { use, added } = deps({ auth: true, admin: 'admin-1' });
      const refused = new OwnRouteError({
        path: '/api/scheduled-batch/run',
        status: 401,
        origin: 'http://127.0.0.1:47832',
        detail: 'Sign in required.',
      });
      assert.equal(await noticeOwnRouteFailed('scheduled-batch', refused, use), true);
      assert.equal(await noticeOwnRouteFailed('scheduled-batch', refused, use), false, 'once');
      const unreached = new OwnRouteError({
        path: '/api/maintenance/run',
        status: null,
        origin: 'http://127.0.0.1:47832',
        detail: 'fetch failed',
      });
      assert.equal(await noticeOwnRouteFailed('maintenance', unreached, use), true);
      assert.deepEqual(
        added.map(notice => [notice.key, notice.owner, notice.tone, notice.title]),
        [
          ['own-call:own-route:scheduled-batch:boot-1', 'admin-1', 'danger', "The scheduled batch didn't run"],
          ['own-call:own-route:maintenance:boot-1', 'admin-1', 'danger', "The server's user maintenance didn't run"],
        ]
      );
      assert.match(added[0]!.body, /Sign-in is on and no server token \(PROMPT_API_TOKEN\) is set/);
      assert.match(added[1]!.body, /127\.0\.0\.1 at its PORT, so a server bound only to a LAN address/);
      // A new start says them again.
      resetOwnRouteNoticesForTest();
      assert.equal(await noticeOwnRouteFailed('scheduled-batch', refused, use), true);
    } finally {
      if (savedToken === undefined) delete process.env.PROMPT_API_TOKEN;
      else process.env.PROMPT_API_TOKEN = savedToken;
      resetOwnRouteNoticesForTest();
    }
  });
});
