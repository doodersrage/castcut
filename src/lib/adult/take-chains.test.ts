/**
 * A take made from a take, sixty times over: each follows the first, for a backup, a ZIP, a film
 * and MCP. A chain that loops ends.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } });

import {
  adultEntryMayLeave,
  adultFileKey,
  adultParentLookup,
  withAdultDerivedLinks,
  type AdultDerivedLinks,
  type AdultHeldRegister,
  type GalleryAdultCheckState,
} from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { servicesAbsent } from '../server/absent-services-test-helper';
import { serverConfirmed } from './server-release-test-helper';

servicesAbsent();

const STEPS = 60;
const NEAR_THE_OLD_LIMIT = [1, 32, 33, 34, STEPS];
const view = (step: number) => `/api/comfyui/view?filename=t${step}.png&subfolder=&type=output`;
const take = (
  step: number,
  state: GalleryAdultCheckState | undefined = 'passed',
  parent = step - 1
) =>
  ({
    id: `t${step}`,
    promptId: `job-${step}`,
    prompt: 'a street',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    queuedAt: 1,
    completedAt: 2,
    images: [{ filename: `t${step}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...(parent >= 0 ? { parentGalleryEntryId: `t${parent}` } : {}),
  }) as ComfyGalleryEntry;
const chain = (first: GalleryAdultCheckState = 'passed') => [
  take(0, first),
  ...Array.from({ length: STEPS }, (_, index) => take(index + 1)),
];

let tempDir = '';
const saved = {
  PROMPT_DATA_DIR: process.env.PROMPT_DATA_DIR,
  PROMPT_AUTH_ENABLED: process.env.PROMPT_AUTH_ENABLED,
};
const load = async () => ({
  db: await import('../sqlite/studio-db'),
  gallery: await import('../sqlite/gallery'),
  held: await import('../sqlite/adult-held'),
  heldServer: await import('../gallery/adult-held-server'),
  tokens: await import('../auth/mcp-tokens-server'),
  zip: await import('../../app/api/gallery/archive/route'),
  mcp: await import('../../app/api/mcp/gallery/route'),
  mcpMedia: await import('../../app/api/mcp/gallery/[id]/media/route'),
});

beforeEach(async () => {
  const m = await load();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-chain-'));
  process.env.PROMPT_DATA_DIR = tempDir;
  delete process.env.PROMPT_AUTH_ENABLED;
});
afterEach(async () => {
  const m = await load();
  m.db.closeStudioDb();
  m.held.resetAdultHeldRegisterCache();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** The chain stored as passed and confirmed; then only its first take is pushed again. */
async function stored(first?: GalleryAdultCheckState) {
  const m = await load();
  const all = chain();
  m.gallery.upsertGalleryEntries('', all);
  serverConfirmed('', ...all.map(entry => entry.id));
  if (first) m.gallery.upsertGalleryEntries('', [take(0, first)]);
  return m;
}

async function zip(entries: ComfyGalleryEntry[]) {
  const { zip: route } = await load();
  const response = await route.POST(
    new Request('http://castcut.test/api/gallery/archive', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries }),
    })
  );
  const body = (await response.json()) as { total?: number; adultHeldLeftOut?: number };
  return { status: response.status, total: body.total ?? 0, leftOut: body.adultHeldLeftOut ?? 0 };
}

async function mcp() {
  const m = await load();
  const token = m.tokens.createMcpToken({
    userId: '',
    label: 'Pictures',
    scopes: ['read:gallery', 'read:media'],
  });
  assert.ok('plaintext' in token);
  const headers = { authorization: `Bearer ${token.plaintext}` };
  const listed = await m.mcp.GET(
    new Request('http://castcut.test/api/mcp/gallery?limit=100', { headers })
  );
  const { items } = (await listed.json()) as { items: Array<{ id: string }> };
  const served: string[] = [];
  for (const step of NEAR_THE_OLD_LIMIT) {
    const response = await m.mcpMedia.GET(
      new Request(`http://castcut.test/api/mcp/gallery/t${step}/media`, { headers }),
      { params: Promise.resolve({ id: `t${step}` }) }
    );
    if (response.status !== 404) served.push(`t${step}`);
  }
  return { listed: items.map(item => item.id), served };
}

describe('sixty takes, each made from the one before', () => {
  it('the first withheld: the others follow it', async () => {
    const m = await stored('withheld');
    const all = chain('withheld');
    const index = m.heldServer.adultHeldIndexFor(null);
    assert.deepEqual(m.heldServer.adultBackupGallery(all, index), [], 'backup');
    assert.deepEqual(await zip(all), { status: 409, total: 0, leftOut: STEPS + 1 }, 'ZIP');
    assert.deepEqual(await mcp(), { listed: [], served: [] }, 'MCP');
  });

  it('the first withheld: a film of any of them follows it, and what the server itself reads', async () => {
    const m = await stored('withheld');
    const assemble = await import('../../app/api/film/assemble/route');
    for (const step of NEAR_THE_OLD_LIMIT) {
      const refused = await assemble.POST(
        new Request('http://castcut.test/api/film/assemble', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ shots: [{ url: view(step), title: 'Kiss', kind: 'still' }] }),
        })
      );
      assert.equal(refused.status, 409, `film, step ${step}`);
      assert.equal((await zip([take(step)])).status, 409, `a ZIP asked for step ${step} alone`);
    }
    // The export route's own read of the Gallery, which leaves the withheld one out itself.
    const index = m.heldServer.adultHeldIndexFor(null);
    assert.deepEqual(m.heldServer.adultBackupGallery(m.gallery.readGalleryEntries(''), index), []);
    // The first let go again by the server's check: so are the others.
    // Its row says so (a page's own pass never takes a withheld mark off).
    m.db
      .getStudioDb()
      .prepare('UPDATE gallery_entries SET json = ? WHERE id = ?')
      .run(JSON.stringify(take(0)), take(0).id);
    m.held.noteGalleryRowsChanged();
    m.held.liftAdultHolds(null, [take(0).id], m.held.readAdultHeldRegister(null));
    serverConfirmed('', take(0).id);
    assert.equal(await m.heldServer.refuseHeldShotsFor(null, [{ url: view(STEPS) }]), null);
  });

  it('all passed: they all may leave', async () => {
    const m = await stored();
    const all = chain();
    const index = m.heldServer.adultHeldIndexFor(null);
    assert.equal(await m.heldServer.refuseHeldShotsFor(null, all.map((_, step) => ({ url: view(step) }))), null);
    assert.equal((m.heldServer.adultBackupGallery(all, index) as unknown[]).length, STEPS + 1);
    assert.equal((await zip(all)).total, STEPS + 1);
    assert.equal((await mcp()).listed.length, STEPS + 1);
  });

  it('the first waits for the server: all wait for it', async () => {
    const m = await load();
    const all = chain();
    m.gallery.upsertGalleryEntries('', all);
    serverConfirmed('', ...all.slice(1).map(entry => entry.id));
    const index = m.heldServer.adultHeldIndexFor(null);
    for (const step of NEAR_THE_OLD_LIMIT) {
      assert.equal(index.held({ entryId: `t${step}` }), true, `step ${step}`);
      assert.equal(await m.heldServer.refuseHeldShotsFor(null, [{ url: view(step) }]) !== null, true);
    }
  });

  it('a chain that loops ends: held when one in it is, free when none is', () => {
    const loop = (state: GalleryAdultCheckState) =>
      Array.from({ length: STEPS }, (_, step) =>
        take(step, step === 40 ? state : 'passed', (step + 1) % STEPS)
      );
    const mayLeave = (entries: ComfyGalleryEntry[]) =>
      entries.filter(entry => adultEntryMayLeave(entry, adultParentLookup(entries))).length;
    assert.equal(mayLeave(loop('withheld')), 0);
    assert.equal(mayLeave(loop('passed')), STEPS);
  });
});

describe('links, each made from the one before', () => {
  const key = (step: number) => adultFileKey({ filename: `l${step}.png` })!;
  const linked = (steps: number[], extra: Record<string, { k: string[]; src: string[] }> = {}) => {
    const links: AdultDerivedLinks = { v: 1, links: {} };
    for (const step of steps) {
      links.links[`l${step}`] = { k: [key(step)], src: [key(step - 1)], t: 1 };
    }
    for (const [id, link] of Object.entries(extra)) links.links[id] = { ...link, t: 1 };
    return links;
  };
  const register = (state: GalleryAdultCheckState): AdultHeldRegister => ({
    v: 1,
    entries: { first: { k: [key(0)], s: state, t: 1 } },
  });
  const forward = Array.from({ length: STEPS }, (_, index) => index + 1);
  const states = (held: AdultHeldRegister) =>
    Object.entries(held.entries)
      .filter(([id]) => id.startsWith('link:'))
      .map(([, record]) => record.s);

  it('held to the end in any stored order, and let go with the first', () => {
    for (const order of [forward, forward.toReversed()]) {
      const held = withAdultDerivedLinks(register('withheld'), linked(order));
      assert.deepEqual(states(held), Array(STEPS).fill('withheld'));
      assert.equal(withAdultDerivedLinks(held, linked(order)), held, 'unchanged: the same object');
      assert.deepEqual(states(withAdultDerivedLinks({ v: 1, entries: {} }, linked(order))), []);
    }
  });

  it('a loop ends, and a stricter source met later is followed too', () => {
    const loop = { l1: { k: [key(1)], src: [key(0), key(STEPS)] } };
    assert.equal(states(withAdultDerivedLinks(register('withheld'), linked(forward, loop))).length, STEPS);
    // The chain waits; its first link is also made from one stored last, which is withheld.
    const both = register('pending');
    both.entries.other = { k: [key(900)], s: 'withheld', t: 1 };
    const late = {
      l1: { k: [key(1)], src: [key(0), key(901)] },
      late: { k: [key(901)], src: [key(900)] },
    };
    assert.deepEqual(
      states(withAdultDerivedLinks(both, linked(forward, late))),
      Array(STEPS + 1).fill('withheld')
    );
  });
});
