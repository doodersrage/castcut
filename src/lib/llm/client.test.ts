import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  chatCompletion,
  chatCompletionStream,
  getLlmConfig,
  getVisionModel,
  llmIdleTtlBody,
  LlmProviderKeyMissingError,
  visionCompletion,
} from "./client";
import { resolveRequestLlmEndpoint } from "./request-options";

describe("llm-client config resolution", () => {
  const originalBaseUrl = process.env.LLM_API_BASE_URL;
  const originalApiKey = process.env.LLM_API_KEY;
  const originalModel = process.env.LLM_MODEL;
  const originalVisionModel = process.env.LLM_VISION_MODEL;

  function restore(key: string, original: string | undefined) {
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }

  afterEach(() => {
    restore("LLM_API_BASE_URL", originalBaseUrl);
    restore("LLM_API_KEY", originalApiKey);
    restore("LLM_MODEL", originalModel);
    restore("LLM_VISION_MODEL", originalVisionModel);
  });

  describe("getLlmConfig", () => {
    it("falls back to Ollama-compatible defaults when nothing is configured", () => {
      delete process.env.LLM_API_BASE_URL;
      delete process.env.LLM_API_KEY;
      delete process.env.LLM_MODEL;
      delete process.env.LLM_VISION_MODEL;

      const config = getLlmConfig();
      assert.equal(config.baseUrl, "http://localhost:11434/v1");
      assert.equal(config.apiKey, "");
      assert.equal(config.model, "dolphin-llama3");
      // With no vision model configured, it falls back to the text model.
      assert.equal(config.visionModel, config.model);
    });

    it("reads base URL, key, and model from environment variables and strips a trailing slash", () => {
      process.env.LLM_API_BASE_URL = "https://llm.example.com/v1/";
      process.env.LLM_API_KEY = "env-key";
      process.env.LLM_MODEL = "qwen3:latest";
      delete process.env.LLM_VISION_MODEL;

      const config = getLlmConfig();
      assert.equal(config.baseUrl, "https://llm.example.com/v1");
      assert.equal(config.apiKey, "env-key");
      assert.equal(config.model, "qwen3:latest");
      // Vision model falls back to the text model when unset.
      assert.equal(config.visionModel, "qwen3:latest");
    });

    it("prefers an explicit vision model over the text model fallback", () => {
      process.env.LLM_MODEL = "qwen3:latest";
      process.env.LLM_VISION_MODEL = "qwen3-vl:latest";

      const config = getLlmConfig();
      assert.equal(config.visionModel, "qwen3-vl:latest");
    });

    it("lets a request-scoped override take precedence over environment variables", () => {
      process.env.LLM_API_BASE_URL = "https://env.example.com/v1";
      process.env.LLM_API_KEY = "env-key";

      const config = getLlmConfig({
        baseUrl: "https://override.example.com/v1/",
        apiKey: "override-key",
      });
      assert.equal(config.baseUrl, "https://override.example.com/v1");
      assert.equal(config.apiKey, "override-key");
    });

    it("falls back to the environment key when the override key is blank", () => {
      process.env.LLM_API_KEY = "env-key";
      const config = getLlmConfig({ apiKey: "   " });
      assert.equal(config.apiKey, "env-key");
    });

    it("a hosted provider needs its own key", () => {
      process.env.LLM_API_BASE_URL = "https://env.example.com/v1";
      process.env.LLM_API_KEY = "env-key";
      assert.throws(
        () => getLlmConfig({ baseUrl: "https://override.example.com/v1" }),
        LlmProviderKeyMissingError
      );
      assert.throws(
        () => getLlmConfig({ baseUrl: "https://override.example.com/v1", apiKey: "  " }),
        /No key for this provider/
      );
    });

    for (const provider of ["openrouter", "groq"] as const) {
      it(`asks for a key before calling ${provider}`, async () => {
        process.env.LLM_API_BASE_URL = "https://env.example.com/v1";
        process.env.LLM_API_KEY = "env-key";
        process.env.LLM_MODEL = "m";
        const endpoint = resolveRequestLlmEndpoint({ llmProvider: provider });
        assert.ok(endpoint?.baseUrl);
        assert.equal(endpoint?.apiKey, undefined);
        const originalFetch = globalThis.fetch;
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return new Response("{}", { status: 500 });
        }) as typeof fetch;
        try {
          await assert.rejects(
            chatCompletion({
              messages: [{ role: "user", content: "hi" }],
              maxTokens: 8,
              model: "m",
              endpoint,
            }),
            LlmProviderKeyMissingError
          );
          await assert.rejects(
            visionCompletion({
              systemPrompt: "s",
              textPrompt: "t",
              imageDataUrl: "data:image/png;base64,AAAA",
              maxTokens: 8,
              model: "m",
              endpoint,
            }),
            LlmProviderKeyMissingError
          );
          await assert.rejects(async () => {
            for await (const chunk of chatCompletionStream({
              messages: [{ role: "user", content: "hi" }],
              maxTokens: 8,
              model: "m",
              endpoint,
            })) {
              void chunk;
            }
          }, LlmProviderKeyMissingError);
        } finally {
          globalThis.fetch = originalFetch;
        }
        assert.equal(calls, 0);
      });
    }

    it("uses the page's own key for a hosted provider", () => {
      process.env.LLM_API_KEY = "env-key";
      const config = getLlmConfig(
        resolveRequestLlmEndpoint({ llmProvider: "groq", llmApiKey: "page-key" })
      );
      assert.equal(config.baseUrl, "https://api.groq.com/openai/v1");
      assert.equal(config.apiKey, "page-key");
    });
  });

  describe("getVisionModel", () => {
    it("returns a trimmed request-scoped override when provided", () => {
      assert.equal(getVisionModel("  qwen3-vl:latest  "), "qwen3-vl:latest");
    });

    it("falls back to the LLM_VISION_MODEL environment variable", () => {
      process.env.LLM_VISION_MODEL = "qwen3-vl:latest";
      assert.equal(getVisionModel(), "qwen3-vl:latest");
    });

    it("ignores a blank override and falls back to the environment variable", () => {
      process.env.LLM_VISION_MODEL = "qwen3-vl:latest";
      assert.equal(getVisionModel("   "), "qwen3-vl:latest");
    });

    it("throws a descriptive error when no vision model is configured anywhere, even if LLM_MODEL is set", () => {
      delete process.env.LLM_VISION_MODEL;
      process.env.LLM_MODEL = "dolphin-llama3";
      assert.throws(() => getVisionModel(), /LLM_VISION_MODEL is not set/);
    });
  });
});

describe('llmErrorDetail', () => {
  it('digs the reason out of provider JSON nested in strings', async () => {
    const { llmErrorDetail } = await import('./client');
    const lmStudio = JSON.stringify({
      error:
        'Engine protocol predict request returned 400: ' +
        JSON.stringify({ error: { code: 400, message: 'Failed to load image or audio file' } }),
    });
    assert.equal(llmErrorDetail(lmStudio), 'Failed to load image or audio file');
    assert.equal(
      llmErrorDetail(JSON.stringify({ error: { message: 'model not found' } })),
      'model not found'
    );
    assert.equal(llmErrorDetail('Bad Gateway'), 'Bad Gateway');
  });
});

describe('transient LLM failures', () => {
  async function withFetch(
    replies: () => Response,
    run: () => Promise<void>
  ): Promise<void> {
    const originalFetch = globalThis.fetch;
    const originalBase = process.env.LLM_API_BASE_URL;
    process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1234/v1';
    globalThis.fetch = (async () => replies()) as typeof fetch;
    try {
      await run();
    } finally {
      globalThis.fetch = originalFetch;
      if (originalBase === undefined) delete process.env.LLM_API_BASE_URL;
      else process.env.LLM_API_BASE_URL = originalBase;
    }
  }

  it('treats a busy server and llama.cpp decode failures as transient, not bad requests', async () => {
    const { isTransientLlmFailure } = await import('./client');
    assert.equal(isTransientLlmFailure(400, '{"error":"failed to decode, ret = 1"}'), true);
    assert.equal(isTransientLlmFailure(503, 'Service Unavailable'), true);
    assert.equal(isTransientLlmFailure(429, 'busy'), true);
    // LM Studio while its model crashes or reloads.
    assert.equal(isTransientLlmFailure(400, '{"error":"terminated"}'), true);
    assert.equal(
      isTransientLlmFailure(400, 'Failed to load model "m". Error: Engine protocol runtime llama-server for x exited before becoming healthy.'),
      true
    );
    assert.equal(isTransientLlmFailure(400, 'Context size has been exceeded.'), false);
    assert.equal(isTransientLlmFailure(400, '{"error":"model not found"}'), false);
    assert.equal(isTransientLlmFailure(401, 'unauthorized'), false);
  });

  it('chatCompletion tries a transient failure once more before giving up', async () => {
    const { chatCompletion } = await import('./client');
    let calls = 0;
    await withFetch(
      () =>
        calls++ === 0
          ? new Response('{"error":"failed to decode, ret = 1"}', { status: 400 })
          : new Response(JSON.stringify({ choices: [{ message: { content: 'four scenes' } }] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
      async () => {
        const text = await chatCompletion({
          messages: [{ role: 'user', content: 'hi' }],
          maxTokens: 10,
          model: 'test-model',
        });
        assert.equal(text, 'four scenes');
        assert.equal(calls, 2);
      }
    );
  });

  it('does not retry a request the server rejected', async () => {
    const { chatCompletion } = await import('./client');
    let calls = 0;
    await withFetch(
      () => {
        calls += 1;
        return new Response('{"error":"model not found"}', { status: 400 });
      },
      async () => {
        await assert.rejects(
          chatCompletion({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10, model: 'm' }),
          /model not found/
        );
        assert.equal(calls, 1);
      }
    );
  });
});

describe('llmIdleTtlBody', () => {
  it('sends LM Studio a ttl, 10 s unless set (0 turns it off), only to a server on this machine', () => {
    const on = { LLM_IDLE_TTL_SECONDS: '10' };
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', on), { ttl: 10 });
    assert.deepEqual(llmIdleTtlBody('http://localhost:1234/v1', on), { ttl: 10 });
    assert.deepEqual(llmIdleTtlBody('https://api.example.com/v1', on), {});
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', {}), { ttl: 10 });
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', { LLM_IDLE_TTL_SECONDS: ' ' }), { ttl: 10 });
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', { LLM_IDLE_TTL_SECONDS: '60' }), { ttl: 60 });
    assert.deepEqual(llmIdleTtlBody('http://localhost:1234/v1', {}), { ttl: 10 });
    assert.deepEqual(llmIdleTtlBody('https://api.example.com/v1', {}), {});
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', { LLM_IDLE_TTL_SECONDS: '0' }), {});
    assert.deepEqual(llmIdleTtlBody('http://127.0.0.1:1234/v1', { LLM_IDLE_TTL_SECONDS: 'x' }), {});
  });
});
