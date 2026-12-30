/**
 * The adult check's two long lists, past the size where they warn: what a picture was made from
 * (links) and what the server read of it (seals). Neither drops its oldest entry.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { servicesAbsent } from '../server/absent-services-test-helper';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
servicesAbsent();

import {
  ADULT_LINKS_KEY,
  adultHeldIndexForUser,
  recordAdultHeldPush,
  recordAdultKeptCopy,
  resetAdultHeldRegisterCache,
} from '../sqlite/adult-held';
import { writeKv } from '../sqlite/kv';
import { closeStudioDb } from '../sqlite/studio-db';
import { ADULT_DERIVED_LINKS_MAX, adultFileKey } from './adult-check';
import { SEALS_KEY, readAdultSeals, recordAdultSeals, resetAdultSealCaches } from './adult-seal-server';

const LIMIT = 50_000;
const file = (filename: string) => ({ filename, subfolder: '', type: 'output' });
const saved = process.env.PROMPT_DATA_DIR;
let dir = '';
let warned: string[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-lists-'));
  process.env.PROMPT_DATA_DIR = dir;
  closeStudioDb();
  resetAdultHeldRegisterCache();
  resetAdultSealCaches();
  warned = [];
  mock.method(console, 'warn', (line: unknown) => void warned.push(String(line)));
});
afterEach(() => {
  mock.restoreAll();
  closeStudioDb();
  if (saved === undefined) delete process.env.PROMPT_DATA_DIR;
  else process.env.PROMPT_DATA_DIR = saved;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A full list: `kept:oldest` was made from the held take, the rest from nothing held. */
function fullLinks(count: number) {
  const links: Record<string, { k: string[]; src: string[]; t: number }> = {
    'kept:oldest': { k: ['e:oldest'], src: [adultFileKey(file('held.png'))!], t: 1 },
  };
  for (let at = 1; at < count; at += 1)
    links[`kept:c${at}`] = { k: [`e:c${at}`], src: [`e:s${at}`], t: 1 + at };
  writeKv('global', ADULT_LINKS_KEY, { v: 1, links });
}
const holdTake = () =>
  recordAdultHeldPush(null, [
    {
      id: 'held',
      promptId: 'job',
      images: [file('held.png')],
      adultCheck: { state: 'pending', at: 1 },
    } as never,
  ]);

describe('the links past 50,000', () => {
  it('the oldest stays with its source, and the newest is there too', () => {
    assert.equal(ADULT_DERIVED_LINKS_MAX, LIMIT);
    fullLinks(LIMIT);
    holdTake();
    recordAdultKeptCopy(null, 'newest', { file: file('held.png') });
    const index = adultHeldIndexForUser(null);
    assert.equal(index.held({ entryId: 'newest' }), true);
    assert.equal(index.held({ entryId: 'oldest' }), true);
    assert.equal(index.held({ entryId: 'c1' }), false);
  });

  it('it is said in the log, and only past the limit', () => {
    fullLinks(LIMIT - 1);
    recordAdultKeptCopy(null, 'a', { file: file('held.png') });
    assert.deepEqual(warned, []);
    recordAdultKeptCopy(null, 'b', { file: file('held.png') });
    assert.equal(warned.length, 1);
    assert.match(warned[0]!, /50001 links \(past 50000\); none is dropped/);
  });
});

describe('the seal results past 50,000', () => {
  it('the oldest result stays', () => {
    const entries = Object.fromEntries(
      Array.from({ length: LIMIT }, (_, at) => [`e${at}`, { c: 'missing', t: at + 1 }])
    );
    writeKv('global', SEALS_KEY, { v: 1, entries, missing: {} });
    recordAdultSeals(null, { newest: { c: 'missing', t: LIMIT + 1 } });
    const kept = readAdultSeals(null).entries;
    assert.ok(kept.newest);
    assert.ok(kept.e0);
    assert.equal(Object.keys(kept).length, LIMIT + 1);
    assert.match(warned[0] ?? '', /50001 seal results \(past 50000\); none is dropped/);
  });
});
