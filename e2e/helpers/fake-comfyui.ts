/**
 * A stand-in ComfyUI on a free local port, for e2e specs where the app's server talks to ComfyUI
 * itself (a run the server renders): jobs queued are kept and finish after `renderMs` with a
 * 1×1 picture; uploads are accepted; /object_info has no models (the queue skips its model check,
 * as it does when ComfyUI's list can't be read). Never the user's ComfyUI.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { apiPost } from './read-retry';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

export type FakeComfyJob = { id: string; prompt: unknown; at: number; text: string };

export async function startFakeComfyUi(
  options: {
    renderMs?: number;
    /** Listen here (the test server's own ComfyUI address, FAKE_COMFY_URL); else any free port. */
    port?: number;
    /**
     * What /object_info answers (its nodes and their model lists); unset: no inventory. Every node
     * type Castcut's graphs name (src/lib's class_type literals) is added, so a graph's node check
     * passes as on a full ComfyUI.
     */
    objectInfo?: Record<string, unknown>;
    /** What /view answers for these file names (null: not found); any other gets the 1×1 picture. */
    files?: Record<string, Buffer | null>;
  } = {}
) {
  let objectInfo = options.objectInfo ? { ...repoNodeTypes(), ...options.objectInfo } : null;
  const renderMs = options.renderMs ?? 500;
  const jobs: FakeComfyJob[] = [];
  // Ids no other stand-in used, as ComfyUI's are: a retry starts a new one on the same server, and a
  // repeated id is a repeated file name that another account may already own.
  const started = Date.now().toString(36);
  let uploads = 0;
  /** Each `/interrupt` ComfyUI received (its JSON body; `{}` for none). */
  const interrupts: unknown[] = [];
  /** What each /upload/image carried (multipart, as sent): a test can find a picture's bytes in it. */
  const uploaded: Buffer[] = [];
  /**
   * Each uploaded picture, as ComfyUI received it (the multipart's file part), and `savedAs`, the
   * name this stand-in answered with (what the app's upload route returns as `name`). Background
   * server work uploads here too: find a test's own picture by `savedAs` or by its content, not
   * by its position in the list.
   */
  const uploadedImages: Array<{ name: string; bytes: Buffer; savedAs: string }> = [];
  /**
   * Test controls: `hold` keeps every take running until it is released (a take in flight, for
   * Pause and Cancel; dress plates still finish); `fail` ends each job with that error (an engine that lost the job);
   * `failClips` ends only clip jobs (a graph that saves a video) with that error.
   */
  const inventory = { fails: false };
  const control: { hold: boolean; fail: string | null; failClips: string | null } = {
    hold: false,
    fail: null,
    failClips: null,
  };
  // A dress plate (an outfit try-on, rendered before a take) is never held: the take waits on it.
  // Only a still is held — a job that loads a model and isn't a dress plate (the server's own
  // utility graphs, finding a face or checking a take, go through).
  const held = (job: FakeComfyJob) => control.hold && isStillJob(job);
  const done = (job: FakeComfyJob) => !held(job) && Date.now() - job.at >= renderMs;
  const failed = (id: string) => {
    const job = jobs.find(entry => entry.id === id);
    const why =
      control.fail ??
      (job ? undeclaredLinkedInput(job.prompt, objectInfo) : null) ??
      (job && isClipJob(job) ? control.failClips : null);
    return why
      ? {
          [id]: {
            status: {
              status_str: 'error',
              completed: false,
              messages: [['execution_error', { exception_message: why }]],
            },
            outputs: {},
          },
        }
      : null;
  };
  /** A clip job's output is an MP4 (its name; the bytes are the 1×1 picture). */
  const outputOf = (job: FakeComfyJob) => `${job.id}.${isClipJob(job) ? 'mp4' : 'png'}`;
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'POST' && url.pathname === '/prompt') {
        const parsed = JSON.parse(body.toString('utf8') || '{}') as {
          prompt?: unknown;
          prompt_id?: unknown;
        };
        // As ComfyUI 0.3.45 and later: the id the app sent is the job's. (The stand-in in
        // comfy-abandoned-request.spec.ts answers with its own id, as older ComfyUI does.)
        const sent = typeof parsed.prompt_id === 'string' ? parsed.prompt_id : '';
        const id = /^[0-9a-f-]{36}$/.test(sent) ? sent : `fake-${started}-${jobs.length + 1}`;
        jobs.push({
          id,
          prompt: parsed.prompt,
          at: Date.now(),
          text: JSON.stringify(parsed.prompt),
        });
        return json(res, 200, { prompt_id: id, number: jobs.length, node_errors: {} });
      }
      if (url.pathname.startsWith('/history/')) {
        const id = decodeURIComponent(url.pathname.slice('/history/'.length));
        const job = jobs.find(entry => entry.id === id);
        if (job && failed(id) && Date.now() - job.at >= renderMs) return json(res, 200, failed(id));
        if (!job || !done(job)) return json(res, 200, {});
        return json(res, 200, {
          [id]: {
            status: { status_str: 'success', completed: true, messages: [] },
            outputs: {
              '9': { images: [{ filename: outputOf(job), subfolder: '', type: 'output' }] },
            },
          },
        });
      }
      if (url.pathname === '/history') {
        const out: Record<string, unknown> = {};
        for (const job of jobs.filter(done)) {
          // (Only a failed clip is listed as failed here, as before `failClips`.)
          const clipFailed = control.failClips && isClipJob(job) ? failed(job.id) : null;
          out[job.id] = clipFailed?.[job.id] ?? {
            status: { status_str: 'success', completed: true, messages: [] },
            outputs: {
              '9': { images: [{ filename: outputOf(job), subfolder: '', type: 'output' }] },
            },
          };
        }
        return json(res, 200, out);
      }
      if (req.method === 'POST' && url.pathname === '/interrupt') {
        // Recorded only: which job a real ComfyUI stops is not modelled here.
        let parsed: unknown = {};
        try {
          parsed = JSON.parse(body.toString('utf8') || '{}');
        } catch {
          parsed = {};
        }
        interrupts.push(parsed);
        return json(res, 200, {});
      }
      if (url.pathname === '/queue') {
        const pending = jobs
          .filter(job => !done(job))
          .map((job, i) => [i, job.id, job.prompt, {}, []]);
        return json(res, 200, {
          queue_running: pending.slice(0, 1),
          queue_pending: pending.slice(1),
        });
      }
      if (url.pathname === '/view') {
        const name = url.searchParams.get('filename') ?? '';
        const own = options.files?.[name];
        if (own === null) return json(res, 404, { error: 'not here' });
        if (own) {
          res.writeHead(200, {
            'content-type': 'image/png',
            'content-length': String(own.byteLength),
          });
          return res.end(req.method === 'HEAD' ? undefined : own);
        }
        // A picture uploaded here comes back as it was received, as ComfyUI does. Any other name
        // answers with the stand-in PNG, as before: specs name inputs they never uploaded.
        // HEAD gives the size of what GET would send, but finds an upload only by the name this
        // stand-in saved it under (`fake-upload-N.png`): specs find their pictures by `savedAs`,
        // so an upload reused under its content name would never reach them (#572).
        const out =
          req.method === 'HEAD'
            ? (uploadedImages.find(image => image.savedAs === name)?.bytes ?? PNG)
            : (uploadedImages.find(image => image.name === name)?.bytes ??
              uploadedImages.find(image => image.savedAs === name)?.bytes ??
              PNG);
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': String(out.byteLength),
        });
        return res.end(req.method === 'HEAD' ? undefined : out);
      }
      if (req.method === 'POST' && url.pathname === '/upload/image') {
        uploads += 1;
        uploaded.push(body);
        const savedAs = `fake-upload-${uploads}.png`;
        const image = multipartFile(body, String(req.headers['content-type'] ?? ''), 'image');
        if (image) uploadedImages.push({ ...image, savedAs });
        return json(res, 200, { name: savedAs, subfolder: '', type: 'input' });
      }
      if (url.pathname === '/system_stats') {
        return json(res, 200, {
          system: {},
          devices: [{ name: 'fake', vram_total: 24e9, vram_free: 20e9 }],
        });
      }
      // `objectInfoFails`: ComfyUI answering its inventory with an error (still loading, restarting).
      if (inventory.fails && url.pathname.startsWith('/object_info')) {
        return json(res, 500, { error: 'object_info failed' });
      }
      if (objectInfo && url.pathname === '/object_info') {
        return json(res, 200, objectInfo);
      }
      if (objectInfo && url.pathname.startsWith('/object_info/')) {
        const node = decodeURIComponent(url.pathname.slice('/object_info/'.length));
        const info = (objectInfo as Record<string, unknown>)[node];
        return info ? json(res, 200, { [node]: info }) : json(res, 404, { error: 'no such node' });
      }
      // No jobs API, no model lists: the app falls back as it does for an older ComfyUI.
      return json(res, 404, { error: 'not here' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    jobs,
    control,
    interrupts,
    uploaded,
    uploadedImages,
    /**
     * What /object_info answers from now on (the repo's node types added, as at start), or that it
     * fails (HTTP 500): ComfyUI's inventory changing under a page, without a reload.
     */
    setObjectInfo: (next: Record<string, unknown> | null) => {
      objectInfo = next ? { ...repoNodeTypes(), ...next } : null;
    },
    setObjectInfoFails: (fails: boolean) => {
      inventory.fails = fails;
    },
    // The app keeps its connections to "ComfyUI" alive: closed first, or close() waits forever.
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Inputs real ComfyUI nodes declare, for the classes whose extra inputs have failed a job. ComfyUI
 * hands every *linked* input to the node's execute(), declared or not (execution.py
 * get_input_data), so a link on an input the node lacks ends the job with Python's TypeError.
 * ComfyUI 0.48.2, comfy_extras/nodes_qwen.py.
 */
const DECLARED_INPUTS: Record<string, readonly string[]> = {
  TextEncodeQwenImageEditPlus: ['clip', 'prompt', 'vae', 'image1', 'image2', 'image3'],
};

/** A node's input names as an /object_info entry declares them (required and optional). */
function declaredInputNames(info: unknown): string[] | null {
  const input = (info as { input?: Record<string, unknown> } | undefined)?.input;
  if (!input) return null;
  return [input.required, input.optional].flatMap(group =>
    group && typeof group === 'object' ? Object.keys(group) : []
  );
}

/**
 * The execution error ComfyUI ends this graph with for a linked undeclared input, or null. A
 * node's inputs are what this stand-in's /object_info declares for it, when it declares any
 * (a test's install with a wider encoder); else the real node's (DECLARED_INPUTS).
 */
export function undeclaredLinkedInput(
  prompt: unknown,
  objectInfo?: Record<string, unknown> | null
): string | null {
  if (!prompt || typeof prompt !== 'object') return null;
  for (const node of Object.values(prompt as Record<string, unknown>)) {
    const { class_type: type, inputs } = (node ?? {}) as {
      class_type?: string;
      inputs?: Record<string, unknown>;
    };
    const fromInfo = type && objectInfo ? declaredInputNames(objectInfo[type]) : null;
    const declared = fromInfo?.length ? fromInfo : type ? DECLARED_INPUTS[type] : undefined;
    if (!declared || !inputs) continue;
    for (const [name, value] of Object.entries(inputs)) {
      if (Array.isArray(value) && typeof value[0] === 'string' && !declared.includes(name)) {
        return `${type}.execute() got an unexpected keyword argument '${name}'`;
      }
    }
  }
  return null;
}

/** Every name in src/lib that could be a node type, as an empty node: a full ComfyUI's list. */
function repoNodeTypes(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        for (const match of fs
          .readFileSync(full, 'utf8')
          // Any quoted name that could be a node type (extra names are harmless: unused nodes).
          .matchAll(/['"]([A-Z][A-Za-z0-9_+]{2,})['"]/g)) {
          out[match[1]!] = { input: { required: {} }, output: [] };
        }
      }
    }
  };
  walk(path.join(process.cwd(), 'src', 'lib'));
  // The nodes whose inputs a job is checked against answer with those inputs, as ComfyUI does.
  for (const [type, names] of Object.entries(DECLARED_INPUTS)) {
    out[type] = {
      input: { required: {}, optional: Object.fromEntries(names.map(name => [name, ['*']])) },
      output: [],
    };
  }
  return out;
}

/** A clip: a graph that saves a video (MiniMax-H3, LTX, WAN's SaveVideo / VHS_VideoCombine). */
export function isClipJob(job: Pick<FakeComfyJob, 'text'>): boolean {
  return /"class_type":"(?:SaveVideo|VHS_VideoCombine|SaveAnimatedWEBP)"/.test(job.text);
}

/** A still: a job that loads a model (a UNet or a checkpoint) and isn't a dress plate. */
export function isStillJob(job: Pick<FakeComfyJob, 'text'>): boolean {
  return /"(?:unet_name|ckpt_name)":"[^"]+"/.test(job.text) && !/outfit try-on/i.test(job.text);
}

/** The file part named `field` of a multipart body: its filename and bytes. */
function multipartFile(
  body: Buffer,
  contentType: string,
  field: string
): { name: string; bytes: Buffer } | null {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const mark = Buffer.from(`--${(boundary?.[1] ?? boundary?.[2] ?? '').trim()}`);
  if (mark.length <= 2) return null;
  let at = body.indexOf(mark);
  while (at >= 0) {
    const next = body.indexOf(mark, at + mark.length);
    if (next < 0) break;
    const part = body.subarray(at + mark.length + 2, next - 2);
    const split = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, split).toString('utf8');
    if (new RegExp(`name="${field}"`).test(head)) {
      const name = /filename="([^"]*)"/.exec(head)?.[1] ?? '';
      return { name, bytes: Buffer.from(part.subarray(split + 4)) };
    }
    at = next;
  }
  return null;
}

/** The test server's ComfyUI (playwright.config.ts): nothing answers there unless a spec starts one. */
export const FAKE_COMFY_URL = process.env.COMFYUI_API_URL?.trim() || 'http://127.0.0.1:27942';

/**
 * The test server talks only to ComfyUI addresses it is configured with (server/engine-addresses.ts):
 * a stand-in on a port of its own is saved there as Settings → ComfyUI would (same-origin, as the
 * signed-in admin), before the page names it. FAKE_COMFY_URL is the server's own and needs none.
 */
export async function allowOnTestServer(page: Page, url: string): Promise<void> {
  const origin = process.env.PROMPT_API_URL ?? 'http://127.0.0.1:47832';
  const response = await apiPost(page.request, '/api/engine-addresses', {
    // auth.ts's e2eApiHeaders, inline: importing auth.ts here closes an import cycle through
    // gallery.ts, which reads FAKE_COMFY_URL as it loads.
    headers: {
      ...(process.env.PROMPT_API_TOKEN?.trim()
        ? { Authorization: `Bearer ${process.env.PROMPT_API_TOKEN.trim()}` }
        : {}),
      Origin: new URL(origin).origin,
    },
    data: { kind: 'comfyui', url },
  });
  if (!response.ok()) {
    throw new Error(
      `The test server refused the stand-in ComfyUI ${url} (${response.status()}): ${await response.text()}`
    );
  }
}
