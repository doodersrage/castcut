/**
 * Both POST /api/film/assemble and POST /api/cut/renders refuse more than 60 heard sound effects
 * with 400, and accept 60 without returning that 400 (#838). No real network port is opened.
 */
import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';
import { CUT_EFFECTS_MAX } from './cut-sound';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

let assemblePost: typeof import('../../app/api/film/assemble/route').POST;
let rendersPost: typeof import('../../app/api/cut/renders/route').POST;

before(async () => {
  mock.module('@/lib/auth/store', {
    namedExports: {
      ...(await import('../auth/store')),
      isAuthEnabled: () => false,
    },
  });
  mock.module('@/lib/adult/untraced-egress-server', {
    namedExports: {
      refuseUntracedWaitingShots: async () => null,
    },
  });
  mock.module('@/lib/comfyui/file-read-server', {
    namedExports: {
      comfyReaderOf: () => ({ userId: null, isAdmin: true }),
      refuseUnreadableComfyUrls: async () => null,
    },
  });
  mock.module('@/lib/video/server-encode', {
    namedExports: {
      ...(await import('./server-encode')),
      isServerFilmEncodeAvailable: async () => true,
    },
  });
  mock.module('@/lib/video/assemble-jobs', {
    namedExports: {
      ...(await import('./assemble-jobs')),
      startFilmAssembleJob: async () => ({
        id: 'job-test',
        status: 'queued',
        ratio: 0,
        label: 'Queued',
      }),
    },
  });
  mock.module('@/lib/film/cut-render-queue-server', {
    namedExports: {
      cutRenderQueue: () => ({
        add: async (input: { label?: string }) => ({
          id: 'r-test',
          label: input.label ?? 'Film',
          status: 'queued',
          createdAt: Date.now(),
        }),
      }),
    },
  });

  ({ POST: assemblePost } = await import('../../app/api/film/assemble/route'));
  ({ POST: rendersPost } = await import('../../app/api/cut/renders/route'));
});

function bodyWith(count: number) {
  return {
    label: 'Test Film',
    shots: [
      {
        title: 'Shot 1',
        kind: 'still',
        url: 'http://127.0.0.1/api/comfyui/view?filename=a.png&subfolder=&type=output',
        holdSec: 3,
      },
    ],
    sound: {
      effects: Array.from({ length: count }, (_, i) => ({
        id: `e-${i}`,
        url: `/s${i}.wav`,
        name: `Sound ${i}`,
        atSec: i * 0.5,
        level: 0.5,
      })),
    },
  };
}

function req(url: string, body: unknown) {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/film/assemble and POST /api/cut/renders enforce heard sound limit (#838)', () => {
  it('refuses 61 heard sounds with 400 on both routes', async () => {
    const r1 = await assemblePost(
      req('http://127.0.0.1/api/film/assemble', bodyWith(CUT_EFFECTS_MAX + 1))
    );
    assert.equal(r1.status, 400);
    const j1 = (await r1.json()) as { error?: string };
    assert.match(j1.error ?? '', /61/);

    const r2 = await rendersPost(
      req('http://127.0.0.1/api/cut/renders', {
        label: 'Test Film',
        request: bodyWith(CUT_EFFECTS_MAX + 1),
      })
    );
    assert.equal(r2.status, 400);
    const j2 = (await r2.json()) as { error?: string };
    assert.match(j2.error ?? '', /61/);
  });

  it('accepts 60 heard sounds on both routes', async () => {
    const r1 = await assemblePost(
      req('http://127.0.0.1/api/film/assemble', bodyWith(CUT_EFFECTS_MAX))
    );
    assert.notEqual(r1.status, 400);

    const r2 = await rendersPost(
      req('http://127.0.0.1/api/cut/renders', {
        label: 'Test Film',
        request: bodyWith(CUT_EFFECTS_MAX),
      })
    );
    assert.notEqual(r2.status, 400);
  });
});
