/**
 * Which scheduled campaigns the maintenance run starts: those with a type the app offers, of an
 * account that may use what they need. The others are skipped and said. The account store and the
 * notices are the app's own; made-up accounts, and nothing is sent.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const written: string[] = [];
const queued: unknown[] = [];
let duringRun: (() => void) | null = null;
mock.module('./own-call', {
  namedExports: {
    postOwnRoute: async (route: string) => {
      written.push(route);
      if (duringRun) {
        const fn = duringRun;
        duringRun = null;
        fn();
      }
      const prompt = 'A woman by the window.';
      return Response.json({ prompt, results: [{ prompt }] });
    },
  },
});
mock.module('../comfyui/client', {
  namedExports: {
    getComfyUiBaseUrl: () => 'http://127.0.0.1:8188',
    queueBatchToComfyUi: async (jobs: unknown[]) => {
      queued.push(...jobs);
      return { queued: jobs.length, results: [], comfyUrl: '' };
    },
  },
});

const TYPE = 'A scheduled campaign was skipped: its type isn’t allowed';
const FEATURE = 'A scheduled campaign was skipped: its user may not use this feature';
const before = process.env.PROMPT_DATA_DIR;
const warn = console.warn;
let folder = '';
let logged: string[] = [];
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  auth: await import('../auth/store'),
  tables: await import('../sqlite/tables'),
  notices: await import('../sqlite/server-notices'),
  storage: await import('../storage/user-server-storage'),
  maintenance: await import('./server-user-maintenance'),
});
let m: Awaited<ReturnType<typeof load>>;
/** The server starts again. */
const restart = () =>
  delete (globalThis as { __castcutCampaignSkipsSaid?: Set<string> }).__castcutCampaignSkipsSaid;

beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-campaigns-'));
  process.env.PROMPT_DATA_DIR = folder;
  m = await load();
  m.auth.invalidateAuthStoreCache();
  written.length = 0;
  queued.length = 0;
  duringRun = null;
  logged = [];
  console.warn = (...said: unknown[]) => void logged.push(said.map(String).join(' '));
  restart();
});
afterEach(() => {
  console.warn = warn;
  m.db.closeStudioDb();
  m.auth.invalidateAuthStoreCache();
  fs.rmSync(folder, { recursive: true, force: true });
  if (before === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = before;
});

type Saved = { target?: unknown; send?: boolean; blocked?: string[] };
function account(id: string, { target, send = true, blocked = [] }: Saved) {
  m.auth.upsertUser({
    id,
    username: id,
    password: `${id}-password-long-enough`,
    role: 'user',
    groupIds: [],
    blockedFeatures: blocked,
    enabled: true,
    exportEnabled: true,
    scheduledCampaign: {
      enabled: true,
      ...(target === undefined ? {} : { target }),
      count: 2,
      intervalMin: 5,
      autoQueueComfyUi: send,
      lastRunAt: 7,
    },
  } as never);
}
const stored = (id: string) => {
  m.auth.invalidateAuthStoreCache();
  return m.auth.findUserById(id)!;
};
const told = () =>
  m.notices
    .readServerNotices({ owner: 'the-admin', admin: true })
    .notices.map(({ title, body }) => `${title}. ${body}`);
const inLog = (what: string) => logged.filter(line => line.includes(what)).length;

const SKIPPED: [string, Saved, string][] = [
  ['a type the settings do not offer', { target: 'nsfw-generator' }, TYPE],
  ['no type', {}, TYPE],
  ['a type the app does not know', { target: 'something-else' }, TYPE],
  ['a type that is no text', { target: ['topics'] }, TYPE],
  ['no use of the language model', { target: 'random-scene', blocked: ['llm-api'] }, FEATURE],
  ['no use of ComfyUI, and it sends', { target: 'topics', blocked: ['comfyui-api'] }, FEATURE],
];

describe('a scheduled campaign that is skipped', () => {
  for (const [what, saved, why] of SKIPPED) {
    it(`${what}: nothing is written or sent, it stays as saved, and that is said once`, async () => {
      account('ann', saved);
      const before = JSON.stringify(stored('ann'));
      const result = await m.maintenance.runServerUserMaintenance();
      assert.deepEqual([written, queued, result.campaignsRun], [[], [], 0]);
      assert.equal(JSON.stringify(stored('ann')), before);
      await m.maintenance.runServerUserMaintenance();
      const said = `${why}. Nothing was deleted. Account: ann.`;
      assert.deepEqual([told(), inLog(why)], [[said], 1]);
      assert.equal(m.notices.readServerNotices({ owner: 'ann' }).notices.length, 0);
      restart();
      await m.maintenance.runServerUserMaintenance();
      assert.deepEqual([told(), inLog(why)], [[said], 2]);
    });
  }
  it('the next account’s campaign runs, and the exports are written', async () => {
    // One on each side of the skipped one, whichever way the accounts are listed.
    account('abe', { target: 'topics' });
    account('ann', { target: 'nsfw-generator' });
    account('ben', { target: 'topics' });
    m.storage.writeUserServerStorage('ann', 'prompt-history', { entries: [1] });
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 2);
    const kinds = (id: string) =>
      m.storage
        .listUserExportFiles(id)
        .map(file => {
          const at = path.join(folder, 'users', id, 'exports', path.basename(file));
          return JSON.parse(fs.readFileSync(at, 'utf8')) as { type?: string; history?: unknown };
        })
        .map(made => made.type ?? (made.history ? 'with history' : 'without history'))
        .sort();
    // The skipped one gets its export, and no campaign file.
    assert.deepEqual(kinds('ann'), ['with history']);
    assert.deepEqual(written, ['/api/topics/batch', '/api/topics/batch']);
    for (const id of ['abe', 'ben']) {
      assert.equal(stored(id).scheduledCampaign!.lastRunAt! > 7, true);
    }
    assert.equal(stored('ann').scheduledCampaign!.lastRunAt, 7);
  });
  it('two accounts and two reasons: each is said', async () => {
    account('ann', { target: 'nsfw-generator' });
    account('ben', { target: 'nsfw-generator' });
    await m.maintenance.runServerUserMaintenance();
    account('ann', { target: 'topics', blocked: ['llm-api'] });
    await m.maintenance.runServerUserMaintenance();
    assert.deepEqual(
      [told().length, inLog(TYPE), inLog(FEATURE)],
      [3, 2, 1]
    );
  });
});

describe('a scheduled campaign that runs', () => {
  for (const [what, saved, sent] of [
    ['random-scene', { target: 'random-scene' }, 2],
    ['topics', { target: 'topics' }, 1],
    [
      'no use of ComfyUI, and it only writes prompts',
      { target: 'random-scene', send: false, blocked: ['comfyui-api'] },
      0,
    ],
    ['no use of the Adult generator', { target: 'topics', blocked: ['nsfw-generator'] }, 1],
  ] as [string, Saved, number][]) {
    it(`${what}: as before, and nothing is said`, async () => {
      account('ann', saved);
      const result = await m.maintenance.runServerUserMaintenance();
      assert.deepEqual([result.campaignsRun, queued.length, told()], [1, sent, []]);
      assert.equal(written.length > 0, true);
      assert.equal(stored('ann').scheduledCampaign!.lastRunAt! > 7, true);
    });
  }

  it('keeps an edit saved while the campaign is running (#990, #998)', async () => {
    account('ann', { target: 'topics' });
    duringRun = () => {
      const current = stored('ann').scheduledCampaign!;
      m.auth.updateUserProfile('ann', {
        scheduledCampaign: { ...current, count: 5, intervalMin: 30 },
      });
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 1);
    const saved = stored('ann').scheduledCampaign!;
    assert.equal(saved.count, 5);
    assert.equal(saved.intervalMin, 30);
    assert.equal(saved.lastRunAt! > 7, true);
  });

  it('keeps an edit written straight to the table while the auth cache is warm (#990, #998)', async () => {
    account('ann', { target: 'topics' });
    duringRun = () => {
      m.auth.listUsers();
      m.tables.saveUsers(
        m.tables.loadUsers().map(u =>
          u.id === 'ann'
            ? {
                ...u,
                scheduledCampaign: { ...u.scheduledCampaign!, count: 5, intervalMin: 30 },
              }
            : u
        )
      );
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 1);
    const saved = stored('ann').scheduledCampaign!;
    assert.equal(saved.count, 5);
    assert.equal(saved.intervalMin, 30);
    assert.equal(saved.lastRunAt! > 7, true);
  });

  it('skips a deleted or disabled account and still runs a third account’s campaign (#990, #998)', async () => {
    account('ann', { target: 'topics' });
    account('bea', { target: 'topics' });
    account('cy', { target: 'topics' });
    const [first, second, third] = m.auth.listUsersWithCampaigns().map(u => u.id);
    duringRun = () => {
      m.auth.listUsers();
      m.tables.saveUsers(
        m.tables
          .loadUsers()
          .filter(u => u.id !== first)
          .map(u => (u.id === second ? { ...u, enabled: false } : u))
      );
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 2);
    assert.equal(
      m.tables.loadUsers().some(u => u.id === first),
      false
    );
    assert.equal(stored(second!).enabled, false);
    assert.equal(stored(second!).scheduledCampaign!.lastRunAt, 7);
    assert.equal(stored(third!).scheduledCampaign!.lastRunAt! > 7, true);
  });

  it('re-checks rights from the fresh account when a feature is revoked during another run (#990, #998)', async () => {
    account('ann', { target: 'topics' });
    account('bea', { target: 'topics' });
    const [, second] = m.auth.listUsersWithCampaigns().map(u => u.id);
    duringRun = () => {
      m.auth.listUsers();
      m.tables.saveUsers(
        m.tables.loadUsers().map(u =>
          u.id === second ? { ...u, blockedFeatures: ['comfyui-api'] } : u
        )
      );
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 1);
    assert.equal(stored(second!).scheduledCampaign!.lastRunAt, 7);
    assert.equal(told().some(n => n === FEATURE || (typeof n === 'string' && n.includes(FEATURE))), true);
  });

  it('keeps the campaign switched off when disabled while running (#990, #998)', async () => {
    account('ann', { target: 'topics' });
    duringRun = () => {
      const current = stored('ann').scheduledCampaign!;
      m.auth.updateUserProfile('ann', {
        scheduledCampaign: { ...current, enabled: false },
      });
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 1);
    const saved = stored('ann').scheduledCampaign!;
    assert.equal(saved.enabled, false);
    assert.equal(saved.lastRunAt! > 7, true);
  });

  it('guard: skips a campaign switched off while another account’s campaign is running (#1062)', async () => {
    account('ann', { target: 'topics' });
    account('bea', { target: 'topics' });
    const [, second] = m.auth.listUsersWithCampaigns().map(u => u.id);
    duringRun = () => {
      m.auth.listUsers();
      m.tables.saveUsers(
        m.tables.loadUsers().map(u =>
          u.id === second && u.scheduledCampaign
            ? { ...u, scheduledCampaign: { ...u.scheduledCampaign, enabled: false } }
            : u
        )
      );
    };
    const result = await m.maintenance.runServerUserMaintenance();
    assert.equal(result.campaignsRun, 1);
    assert.equal(stored(second!).scheduledCampaign!.enabled, false);
    assert.equal(stored(second!).scheduledCampaign!.lastRunAt, 7);
  });
});
