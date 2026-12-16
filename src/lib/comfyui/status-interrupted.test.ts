/**
 * A prompt stopped with Interrupt queue (or ComfyUI's own page), as the run's status read sees it:
 * ComfyUI keeps it in its history with `status_str: "error"` and an `execution_interrupted`
 * message, and its jobs API says "cancelled". Either way it reads as failed — never as the lost
 * message, which would queue it again (run-loop-server.ts waitForJob's requeueLost).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('an interrupted prompt’s status', () => {
  let server: http.Server;
  let comfyUrl = '';
  let jobsApi: 'none' | 'cancelled' = 'none';
  const saved: Record<string, string | undefined> = {};
  const KEYS = ['PROMPT_DATA_DIR', 'COMFYUI_API_URL'];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-status-interrupted-'));

  before(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? '';
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.startsWith('/api/jobs/p-stopped')) {
        return jobsApi === 'cancelled'
          ? json(200, { id: 'p-stopped', status: 'cancelled', outputs: {} })
          : json(404, {});
      }
      if (url.startsWith('/history/p-stopped')) {
        return json(200, {
          'p-stopped': {
            outputs: {},
            status: {
              status_str: 'error',
              completed: false,
              messages: [
                ['execution_start', { prompt_id: 'p-stopped', timestamp: 1 }],
                ['execution_interrupted', { prompt_id: 'p-stopped', node_id: '3', timestamp: 2 }],
              ],
            },
          },
        });
      }
      if (url.startsWith('/queue')) return json(200, { queue_running: [], queue_pending: [] });
      if (url.startsWith('/api/jobs')) return json(200, { jobs: [] });
      return json(404, {});
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    comfyUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.PROMPT_DATA_DIR = tempDir;
    process.env.COMFYUI_API_URL = comfyUrl;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    const db = await import('../sqlite/studio-db');
    db.closeStudioDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('from its history (status_str "error", execution_interrupted): an error, not lost', async () => {
    const { getComfyUiPromptStatus, COMFY_PROMPT_LOST_MESSAGE } = await import('./status');
    jobsApi = 'none';
    const status = await getComfyUiPromptStatus('p-stopped');
    assert.equal(status.status, 'error');
    assert.notEqual(status.statusMessage, COMFY_PROMPT_LOST_MESSAGE);
    assert.equal(status.statusMessage, 'error');
  });

  it('from the jobs API ("cancelled"): an error, not lost', async () => {
    const { getComfyUiPromptStatus, COMFY_PROMPT_LOST_MESSAGE } = await import('./status');
    jobsApi = 'cancelled';
    const status = await getComfyUiPromptStatus('p-stopped');
    assert.equal(status.status, 'error');
    assert.notEqual(status.statusMessage, COMFY_PROMPT_LOST_MESSAGE);
  });
});
