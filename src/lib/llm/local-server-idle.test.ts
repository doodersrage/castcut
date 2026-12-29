/**
 * #971: in a built Next.js app, different route bundles can hold separate copies of
 * local-server.ts. The idle timer and lastUsed timestamp must be shared across the whole server
 * (globalThis) so one bundle's old timer never stops the built-in LLM while another bundle is
 * using it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

describe('local-server idle timer across module copies (#971)', () => {
  let tmpDir: string;
  let server: http.Server;
  let port: number;
  const savedEnv: Record<string, string | undefined> = {};
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realDateNow = Date.now;
  const realKill = process.kill;
  const intervals: Array<() => void> = [];
  let fakeNow = 1_000_000;
  let killedPids: number[] = [];

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-llm-idle-'));
    // A tiny stand-in HTTP server (never a real language model).
    server = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;

    for (const key of ['PROMPT_DATA_DIR', 'LOCAL_LLM_PORT', 'LOCAL_LLM_IDLE_MINUTES']) {
      savedEnv[key] = process.env[key];
    }
    process.env.PROMPT_DATA_DIR = tmpDir;
    process.env.LOCAL_LLM_PORT = String(port);
    process.env.LOCAL_LLM_IDLE_MINUTES = '15';

    // Write fake installed files and state pointing to a dummy pid.
    const llmDir = path.join(tmpDir, 'llm');
    fs.mkdirSync(llmDir, { recursive: true });
    const fakeServer = path.join(llmDir, 'llama-server');
    const fakeModel = path.join(llmDir, 'model.gguf');
    fs.writeFileSync(fakeServer, '#!/bin/sh\nsleep 60\n');
    fs.chmodSync(fakeServer, 0o755);
    fs.writeFileSync(fakeModel, 'fake');
    fs.writeFileSync(
      path.join(llmDir, 'state.json'),
      JSON.stringify({
        enabled: true,
        serverPath: fakeServer,
        modelPath: fakeModel,
        pid: 999999,
      })
    );

    globalThis.setInterval = ((fn: () => void) => {
      intervals.push(fn);
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    globalThis.clearInterval = (() => {}) as typeof clearInterval;
    Date.now = () => fakeNow;
    process.kill = ((pid: number) => {
      killedPids.push(pid);
      return true;
    }) as typeof process.kill;
  });

  after(async () => {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    Date.now = realDateNow;
    process.kill = realKill;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('uses one shared idle timer and lastUsed across two copies of local-server.ts', async () => {
    const copyA = await import('./local-server.ts?copy=a' as string);
    const copyB = await import('./local-server.ts?copy=b' as string);

    // Simulate Castcut having started this child in the current run.
    const host = globalThis as Record<symbol, { child: unknown; starting: null; lastUsed: number; idleTimer: null }>;
    host[Symbol.for('castcut.localLlm.runtime')] = {
      child: { pid: 999999 },
      starting: null,
      lastUsed: 0,
      idleTimer: null,
    };

    // Copy A uses the server at t = 0.
    fakeNow = 1_000_000;
    killedPids = [];
    await copyA.ensureLocalLlm();
    assert.equal(intervals.length, 1, 'should start one idle timer');

    // Copy B uses the server 14 minutes later.
    fakeNow = 1_000_000 + 14 * 60_000;
    await copyB.ensureLocalLlm();
    assert.equal(intervals.length, 1, 'second copy must reuse the single idle timer');

    // At t = 16 min (past Copy A's 15 min, only 2 min after Copy B's use), it must NOT stop.
    fakeNow = 1_000_000 + 16 * 60_000;
    for (const tick of intervals) tick();
    assert.deepEqual(killedPids, [], 'must not stop while another copy used it 2 min ago');

    // At t = 30 min (16 min after Copy B's use), it SHOULD stop.
    fakeNow = 1_000_000 + 30 * 60_000;
    for (const tick of intervals) tick();
    assert.deepEqual(killedPids, [999999], 'should stop once idle past 15 min from last use');
  });

  it('never starts an idle timer or kills a stored pid belonging to another process', async () => {
    const stateFile = path.join(tmpDir, 'llm', 'state.json');
    const prev = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
    // Use our own live pid (guaranteed to be node, not the stored llama-server file).
    fs.writeFileSync(stateFile, JSON.stringify({ ...prev, pid: process.pid }));
    intervals.length = 0;
    killedPids = [];

    const mod = await import('./local-server.ts?copy=c' as string);
    // Reset shared runtime so this test starts with no child started by Castcut.
    const host = globalThis as Record<symbol, unknown>;
    delete host[Symbol.for('castcut.localLlm.runtime')];

    fakeNow = 2_000_000;
    await mod.ensureLocalLlm();
    assert.equal(intervals.length, 0, 'must not start idle timer for another process');

    const stopped = await mod.stopLocalLlm();
    assert.equal(stopped, false, 'must refuse to kill a stored pid running another program');
    assert.deepEqual(killedPids, [], 'nothing is killed');
  });
});
