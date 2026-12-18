import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

const getComfyUiBaseUrl = mock.fn((_runtime?: unknown) => "http://mock-comfy:8188");
mock.module("./client", { namedExports: { getComfyUiBaseUrl } });

const stripEmptyComfyUiRuntime = mock.fn((runtime?: { apiUrl?: string }) => runtime);
mock.module("./config", { namedExports: { stripEmptyComfyUiRuntime } });

const realFetch = globalThis.fetch;
const JOB = [0, "someone-else", {}, {}, []];
const IDLE = { queue_running: [], queue_pending: [] };

/** Every request, as "METHOD url". */
let calls: string[] = [];
/** ComfyUI's answer to GET /queue, and to POST /free. */
let queue: () => Response;
let free: () => Response;

beforeEach(() => {
  calls = [];
  queue = () => Response.json(IDLE);
  free = () => new Response(null, { status: 200 });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    return url.endsWith("/queue") ? queue() : free();
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("freeComfyUiMemoryServer", async () => {
  const { freeComfyUiMemoryServer, freeIdleComfyUiAt } = await import("./free-server");

  it("frees an idle ComfyUI: its queue read first, then /free", async () => {
    assert.equal(await freeComfyUiMemoryServer(), true);
    assert.deepEqual(calls, [
      "GET http://mock-comfy:8188/queue",
      "POST http://mock-comfy:8188/free",
    ]);
  });

  it("reads the queue again for each free", async () => {
    assert.equal(await freeComfyUiMemoryServer(), true);
    queue = () => Response.json({ ...IDLE, queue_running: [JOB] });
    assert.equal(await freeComfyUiMemoryServer(), false);
    assert.equal(calls.filter(call => call.startsWith("POST")).length, 1);
  });

  for (const [what, answer] of [
    ["a job is running", { ...IDLE, queue_running: [JOB] }],
    ["a job is waiting", { ...IDLE, queue_pending: [JOB] }],
  ] as const) {
    it(`frees nothing while ${what}`, async () => {
      queue = () => Response.json(answer);
      assert.equal(await freeComfyUiMemoryServer(), false);
      assert.deepEqual(calls, ["GET http://mock-comfy:8188/queue"]);
      assert.equal(await freeIdleComfyUiAt("http://mock-comfy:8188"), "busy");
    });
  }

  for (const [what, answer] of [
    ["fails", () => new Response(null, { status: 500 })],
    ["is not JSON", () => new Response("not json")],
    ["has no queue in it", () => Response.json({})],
    ["has only one of its lists", () => Response.json({ queue_running: [] })],
    [
      "never comes",
      () => {
        throw new Error("network down");
      },
    ],
  ] as const) {
    it(`frees nothing when the queue's answer ${what}`, async () => {
      queue = answer;
      assert.equal(await freeComfyUiMemoryServer(), false);
      assert.deepEqual(calls, ["GET http://mock-comfy:8188/queue"]);
      assert.equal(await freeIdleComfyUiAt("http://mock-comfy:8188"), "unreadable");
    });
  }

  it("returns false (never throws) when /free is not ok or throws", async () => {
    free = () => new Response(null, { status: 500 });
    assert.equal(await freeComfyUiMemoryServer(), false);
    free = () => {
      throw new Error("network down");
    };
    assert.equal(await freeComfyUiMemoryServer(), false);
    assert.equal(await freeIdleComfyUiAt("http://mock-comfy:8188"), "failed");
  });

  it("passes a trailing-slash-stripped comfyUrl through to the base URL resolver", async () => {
    getComfyUiBaseUrl.mock.mockImplementationOnce(() => "http://custom-host:1234///");
    await freeComfyUiMemoryServer("http://custom-host:1234");
    assert.deepEqual(calls, [
      "GET http://custom-host:1234/queue",
      "POST http://custom-host:1234/free",
    ]);
  });
});
