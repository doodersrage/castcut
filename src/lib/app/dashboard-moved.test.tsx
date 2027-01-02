/**
 * Castcut's Dashboard is part of Film and Queue: its address and everything saved that points to it
 * open Film, or what the person may open. Prompt Studio keeps the page (prompt-studio-nav.test.tsx).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { NextRequest } from 'next/server';
import { ALL_FEATURE_IDS, type AppFeatureId } from '../auth/features';
import { resetBrowserStorageCache } from '../storage/browser-storage';
import { draftForFilm } from '@/components/play/PlayFilmDraft';
import { loadLastToolRoute, resolveLandingRoute, saveLastToolRoute } from './last-tool-route';
import { loadNavFavorites, saveNavFavorites } from './nav-favorites';
import { appHasRoute } from './profile';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const KEYS = ['PROMPT_DATA_DIR', 'PROMPT_AUTH_ENABLED', 'PROMPT_API_TOKEN', 'PROMPT_SESSION_SECRET'];
const SAVED = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));

describe('what is saved with the Dashboard in it', () => {
  const original = globalThis.window;
  beforeEach(() => {
    const kept = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => kept.get(key) ?? null,
          setItem: (key: string, value: string) => void kept.set(key, value),
          removeItem: (key: string) => void kept.delete(key),
        },
      },
    });
    resetBrowserStorageCache();
  });
  afterEach(() => {
    resetBrowserStorageCache();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: original });
  });

  it('a pin opens Film, once, in its place', () => {
    saveNavFavorites(['/queue', '/dashboard', '/gallery', '/play']);
    assert.deepEqual(loadNavFavorites(), ['/queue', '/play', '/gallery']);
  });

  it('the last page opens Film', () => {
    saveLastToolRoute('/dashboard');
    assert.equal(loadLastToolRoute(), '/play');
  });

  it('after sign-in: Film, or the first page the person may open', () => {
    assert.equal(appHasRoute('/dashboard'), false);
    assert.equal(resolveLandingRoute({ explicitNext: '/dashboard?x=1' }), '/play');
    assert.equal(resolveLandingRoute({ explicitNext: '/x/../dashboard#a' }), '/play');
    assert.equal(resolveLandingRoute({}), '/play');
    const viewer: AppFeatureId[] = ['dashboard', 'gallery', 'studio'];
    for (const asked of [{ explicitNext: '/dashboard' }, { remembered: '/dashboard' }, {}]) {
      assert.equal(resolveLandingRoute({ ...asked, allowedFeatures: viewer }), '/gallery');
    }
  });
});

describe('the draft Film offers', () => {
  const draft = (href: string) => ({ toolKey: 't', label: 'T', href, preview: 'words', updatedAt: 1 });
  it('is one from a tool outside the film, never a film step or a page Castcut lacks', () => {
    assert.equal(draftForFilm(draft('/refine?from=x'))?.href, '/refine?from=x');
    assert.equal(draftForFilm(draft('/video'))?.href, '/video');
    for (const href of ['/story', '/fitting?character=a', '/prompt', '/']) {
      assert.equal(draftForFilm(draft(href)), null, href);
    }
    assert.equal(draftForFilm(null), null);
  });
});

describe('proxy: /dashboard', async () => {
  const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
  const { createFirstAdmin, upsertUser, invalidateAuthStoreCache } = await import('../auth/store');
  const { createSessionToken } = await import('../auth/session');
  const { SESSION_COOKIE_NAME } = await import('../auth/config');
  const { proxy } = await import('@/proxy');
  let tempDir = '';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-dashboard-moved-'));
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.PROMPT_SESSION_SECRET = 'test-session-secret-0123456789abcdef';
    process.env.PROMPT_AUTH_ENABLED = 'false';
    delete process.env.PROMPT_API_TOKEN;
    closeStudioDb();
    invalidateAuthStoreCache();
  });
  afterEach(() => {
    closeStudioDb();
    invalidateAuthStoreCache();
    for (const key of KEYS) {
      if (SAVED[key] === undefined) delete process.env[key];
      else process.env[key] = SAVED[key];
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const open = (page: string, token?: string, userAgent?: string) => {
    const response = proxy(
      new NextRequest(`http://127.0.0.1:47966${page}`, {
        headers: {
          ...(token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {}),
          ...(userAgent ? { 'user-agent': userAgent } : {}),
        },
      })
    );
    const to = response.headers.get('location');
    return { status: response.status, to: to ? new URL(to).pathname + new URL(to).search : null };
  };

  it('leads to Film with sign-in off', () => {
    assert.deepEqual(open('/dashboard'), { status: 307, to: '/play' });
    assert.deepEqual(open('/dashboard?tab=1'), { status: 307, to: '/play' });
  });

  it('on a phone, goes on to the phone view’s Film', () => {
    const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1';
    assert.equal(open('/dashboard', undefined, phone).to, '/play');
    assert.equal(open('/play', undefined, phone).to, '/m/film');
  });

  it('with sign-in on, leads each person to a page they may open and opens nothing more', () => {
    process.env.PROMPT_AUTH_ENABLED = 'true';
    const admin = createFirstAdmin({ username: 'admin', password: 'StrongPassword123!' });
    const noFilm = upsertUser({
      username: 'nofilm',
      password: 'StrongPassword123!',
      role: 'user',
      blockedFeatures: ALL_FEATURE_IDS.filter(id => id !== 'dashboard' && id !== 'queue'),
    });
    const viewer = upsertUser({
      username: 'viewer',
      password: 'StrongPassword123!',
      role: 'viewer',
    });
    const token = (user: { id: string; username: string; role: 'admin' | 'user' | 'viewer' }) =>
      createSessionToken({ userId: user.id, username: user.username, role: user.role });
    assert.equal(open('/dashboard', token(admin)).to, '/play');
    assert.equal(open('/dashboard', token(noFilm)).to, '/queue');
    assert.equal(open('/dashboard', token(viewer)).to, '/gallery');
    assert.match(open('/play', token(noFilm)).to ?? '', /^\/forbidden/);
    // Nobody signed in: Film asks for the sign-in.
    assert.equal(open('/dashboard').to, '/play');
    assert.match(open('/play').to ?? '', /^\/login/);
  });
});
