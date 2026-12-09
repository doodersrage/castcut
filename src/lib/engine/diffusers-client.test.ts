import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_DIFFUSERS_API_URL,
  getDiffusersBaseUrl,
} from "./diffusers-client";

describe("diffusers-client", () => {
  it("defaults to local Diffusers port", () => {
    assert.equal(DEFAULT_DIFFUSERS_API_URL, "http://127.0.0.1:8190");
    assert.equal(getDiffusersBaseUrl(), "http://127.0.0.1:8190");
  });

  it("accepts the configured address from a request, refuses any other", () => {
    assert.equal(getDiffusersBaseUrl("http://localhost:8190/"), "http://localhost:8190");
    assert.throws(
      () => getDiffusersBaseUrl("http://127.0.0.1:8191/"),
      /Diffusers address http:\/\/127\.0\.0\.1:8191\/ is not one this server is configured with/,
    );
    const saved = process.env.DIFFUSERS_API_URL;
    process.env.DIFFUSERS_API_URL = "http://127.0.0.1:8191";
    try {
      assert.equal(getDiffusersBaseUrl("http://127.0.0.1:8191/"), "http://127.0.0.1:8191");
    } finally {
      if (saved === undefined) delete process.env.DIFFUSERS_API_URL;
      else process.env.DIFFUSERS_API_URL = saved;
    }
  });
});
