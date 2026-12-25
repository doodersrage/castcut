import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildVideoLlmSystemPrompt,
  buildVideoPrompt,
  generateVideoPrompt,
  parseVideoInitScan,
} from "./prompt";

describe("video prompt", () => {
  it("composes a template prompt", () => {
    const prompt = buildVideoPrompt({
      subject: "a fox running",
      motion: "bounding through snow",
      camera: "tracking shot",
      durationSec: 4,
    });
    assert.match(prompt, /4s clip/);
    assert.match(prompt, /fox running/);
    assert.match(prompt, /tracking shot/);
  });

  it("falls back to template when preferTemplate is set", async () => {
    const result = await generateVideoPrompt({
      subject: "drone flyover",
      preferTemplate: true,
    });
    assert.equal(result.method, "template");
    assert.match(result.prompt, /drone flyover/);
  });

  it("parses a vision I2V scan into subject and motion", () => {
    const scanned = parseVideoInitScan(
      '```json\n{"subject":"A fox on a snowbank, coat fluffed.","motion":"It bounds downhill, camera tracking left."}\n```'
    );
    assert.equal(scanned.subject, "A fox on a snowbank, coat fluffed.");
    assert.match(scanned.motion, /bounds downhill/i);
  });

  it("falls back to prose when the vision scan is not JSON", () => {
    const scanned = parseVideoInitScan(
      "A cyclist crests a foggy hill. Wheels spin as the camera dollies in."
    );
    assert.match(scanned.subject, /cyclist/i);
    assert.match(scanned.motion, /Wheels spin|dollies/i);
  });
  it("names H3 and LTX-2.5 to the writer without the picker's notes (#588)", () => {
    for (const [model, name] of [
      ["minimax-h3", "MiniMax-H3"],
      ["ltx-video-2.5", "LTX-2.5"],
    ] as const) {
      for (const fromStill of [true, false]) {
        const system = buildVideoLlmSystemPrompt(model, fromStill);
        assert.ok(system.startsWith(`You write concise prompts for ${name} text-to-video`), system);
        assert.doesNotMatch(system, /\(fast\)|best motion|\bsound\b/);
      }
    }
  });

  it("a clip from a still asks for one continuous shot with moving arms (live 2026-12-17)", () => {
    const fromStill = buildVideoLlmSystemPrompt("minimax-h3", true);
    assert.match(fromStill, /first frame/);
    assert.match(fromStill, /Never write a cut/);
    assert.match(fromStill, /arms, hands, head and body/);
    assert.doesNotMatch(fromStill, /Keep anatomy stable/);
    assert.match(fromStill, /never zoom, push in/);
    const plain = buildVideoLlmSystemPrompt("minimax-h3");
    assert.doesNotMatch(plain, /first frame/);
    assert.match(plain, /Keep anatomy stable/);
  });
});
