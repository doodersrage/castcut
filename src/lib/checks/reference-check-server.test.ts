import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('checkReferenceOnServer (Phase 3)', () => {
  it('no picture: unknown, nothing asked', async () => {
    const { checkReferenceOnServer } = await import('./reference-check-server');
    const verdict = await checkReferenceOnServer({ role: 'face', filename: ' ', imageUrl: null });
    assert.equal(verdict.status, 'unknown');
  });

  it('a Cast plate as a face is refused by its name, without asking ComfyUI', async () => {
    const original = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    try {
      const { checkReferenceOnServer } = await import('./reference-check-server');
      const verdict = await checkReferenceOnServer({
        role: 'face',
        filename: 'cast-plate-abc123.png',
        subject: 'Mara',
        comfyUrl: 'http://127.0.0.1:9',
      });
      assert.equal(verdict.status, 'mismatch');
      assert.equal(fetched, 0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('ComfyUI unreachable: unknown (callers fail open, as the page’s do)', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;
    try {
      const { checkReferenceOnServer } = await import('./reference-check-server');
      const verdict = await checkReferenceOnServer({
        role: 'face',
        filename: 'day-nude-face-1.png',
        comfyUrl: 'http://127.0.0.1:9',
      });
      assert.equal(verdict.status, 'unknown');
    } finally {
      globalThis.fetch = original;
    }
  });
});

// Test film run 1 (2026-12-11): the Cast pictures were in output/castcut-testfilm, the face match
// asked for them as ComfyUI input files (HTTP 400, four times), and the partner's face passed.
describe('the partner face check reads the Cast pictures where they are', () => {
  const COMFY = 'http://127.0.0.1:9';
  // The stand-in is the ComfyUI this server is set up with (an address not set is refused).
  process.env.COMFYUI_API_URL = COMFY;
  const castPicture = (name: string) => ({
    filename: name,
    imageUrl: `/api/comfyui/view?filename=${name}&subfolder=castcut-testfilm&type=output`,
  });
  /** A stand-in ComfyUI with the Castcut pack: `outputs` are the files it has in output/. */
  const fakeComfy = async (outputs: Set<string>) => {
    const sharp = (await import('sharp')).default;
    const png = new Uint8Array(
      await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } })
        .png()
        .toBuffer()
    );
    const asked: Array<{ op: string; reference?: Record<string, string> }> = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = new URL(String(url));
      if (target.pathname === '/castcut/info') {
        return Response.json({
          version: '1.6.0',
          routes: ['analyze'],
          analyze: { faceAnalysis: true, ops: ['face-distance', 'face-boxes'] },
        });
      }
      if (target.pathname === '/view') {
        const type = target.searchParams.get('type');
        const where = `${target.searchParams.get('subfolder')}/${target.searchParams.get('filename')}`;
        const has = type === 'input' ? where === '/day-partner-face-1.png' : outputs.has(where);
        return has
          ? new Response(png, { headers: { 'content-type': 'image/png' } })
          : new Response('not found', { status: 404 });
      }
      if (target.pathname === '/castcut/analyze') {
        const body = JSON.parse(String(init?.body)) as {
          op: string;
          reference?: Record<string, string>;
        };
        asked.push(body);
        if (body.op === 'face-boxes') {
          return Response.json({
            results: [{ rotation: 'none', boxes: [{ x: 10, y: 8, width: 40, height: 48 }] }],
          });
        }
        const ref = body.reference ?? {};
        const where = `${ref.subfolder}/${ref.filename}`;
        if (ref.type !== 'output' || !outputs.has(where)) {
          return Response.json({ error: `No such file ${ref.type}/${where}` }, { status: 400 });
        }
        return Response.json({ distances: [ref.filename === 'Castcut_00003_.png' ? 0.25 : 0.9] });
      }
      // No face graph nodes: the queued fallback can't run either.
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    return { fake, asked };
  };

  const check = async (outputs: Set<string>) => {
    const { fake, asked } = await fakeComfy(outputs);
    const original = globalThis.fetch;
    globalThis.fetch = fake;
    try {
      const { checkReferenceOnServer, clearReferenceCheckServerCache } = await import(
        './reference-check-server'
      );
      const { forgetCastcutRoutes } = await import('@/lib/castcut/routes-server');
      const { referenceViewUrl } = await import('./reference-check-client');
      clearReferenceCheckServerCache();
      forgetCastcutRoutes();
      const verdict = await checkReferenceOnServer({
        role: 'partner-face',
        filename: 'day-partner-face-1.png',
        subject: 'Bram',
        partnerReferenceUrl: referenceViewUrl(castPicture('Castcut_00003_.png')),
        leadReferenceUrl: referenceViewUrl(castPicture('Castcut_00004_.png')),
        comfyUrl: COMFY,
      });
      return { verdict, asked };
    } finally {
      globalThis.fetch = original;
    }
  };

  it('compares with the Cast pictures in their output subfolder', async () => {
    const { verdict, asked } = await check(
      new Set(['castcut-testfilm/Castcut_00003_.png', 'castcut-testfilm/Castcut_00004_.png'])
    );
    assert.equal(verdict.status, 'ok');
    const refs = asked.filter(entry => entry.op === 'face-distance').map(entry => entry.reference);
    assert.deepEqual(
      refs.map(ref => `${ref?.type}/${ref?.subfolder}/${ref?.filename}`).sort(),
      ['output/castcut-testfilm/Castcut_00003_.png', 'output/castcut-testfilm/Castcut_00004_.png']
    );
  });

  it("can't read them: the face is not checked (never a pass), and the next check asks again", async () => {
    const missing = await check(new Set());
    assert.equal(missing.verdict.status, 'unknown');
    assert.match(missing.verdict.message ?? '', /^Bram's face not checked/);
    // Not kept for the hour: once ComfyUI has them, the next check measures.
    const { fake } = await fakeComfy(
      new Set(['castcut-testfilm/Castcut_00003_.png', 'castcut-testfilm/Castcut_00004_.png'])
    );
    const original = globalThis.fetch;
    globalThis.fetch = fake;
    try {
      const { checkReferenceOnServer } = await import('./reference-check-server');
      const { referenceViewUrl } = await import('./reference-check-client');
      const again = await checkReferenceOnServer({
        role: 'partner-face',
        filename: 'day-partner-face-1.png',
        subject: 'Bram',
        partnerReferenceUrl: referenceViewUrl(castPicture('Castcut_00003_.png')),
        leadReferenceUrl: referenceViewUrl(castPicture('Castcut_00004_.png')),
        comfyUrl: COMFY,
      });
      assert.equal(again.status, 'ok');
    } finally {
      globalThis.fetch = original;
    }
  });
});
