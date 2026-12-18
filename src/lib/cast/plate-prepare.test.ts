import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCastPlatePrepareNegative,
  buildCastPlatePreparePrompt,
  DEFAULT_CAST_PLATE_PREPARE_OPTIONS,
  hasCastPlatePrepareStep,
} from './plate-prepare';

const ALL = DEFAULT_CAST_PLATE_PREPARE_OPTIONS;
const NONE = { stand: false, baseLayer: false, whiteBackground: false };

describe('cast-plate-prepare prompt', () => {
  it('does all three by default: standing, base layer, white', () => {
    assert.deepEqual(ALL, { stand: true, baseLayer: true, whiteBackground: true });
    const prompt = buildCastPlatePreparePrompt({ options: ALL, noun: 'woman' });
    assert.match(prompt, /^Edit Image 1: the same person, now standing upright facing the camera/);
    assert.match(prompt, /full body head to feet in frame/);
    assert.match(prompt, /plain light-beige fitted underwear — a simple bra and briefs/);
    assert.match(prompt, /barefoot/);
    assert.match(prompt, /Plain pure white background, no props\./);
    assert.match(prompt, /Keep her face, hair, skin tone and body shape exactly\./);
    assert.match(prompt, /One person\./);
    // Distilled edit stacks drift on long briefs.
    assert.ok(prompt.length < 480, `prompt is ${prompt.length} chars`);
  });

  it('keeps the outfit and shoes when the base layer is unticked', () => {
    const prompt = buildCastPlatePreparePrompt({
      options: { ...ALL, baseLayer: false },
      noun: 'woman',
    });
    assert.match(prompt, /exactly the same clothes and shoes, now standing upright/);
    assert.doesNotMatch(prompt, /underwear|barefoot/);
    assert.match(prompt, /body shape and the outfit exactly/);
  });

  it('keeps the scene when white is unticked', () => {
    const prompt = buildCastPlatePreparePrompt({
      options: { ...ALL, whiteBackground: false },
      noun: 'woman',
    });
    assert.doesNotMatch(prompt, /white background/);
    assert.match(prompt, /Same place and light as Image 1\./);
    // An isolated plate stays on white either way.
    const onWhite = buildCastPlatePreparePrompt({
      options: { ...ALL, whiteBackground: false },
      noun: 'woman',
      onWhite: true,
    });
    assert.match(onWhite, /Plain pure white background/);
  });

  it('base layer alone is the old Remove clothing edit (pose kept)', () => {
    const prompt = buildCastPlatePreparePrompt({
      options: { ...NONE, baseLayer: true },
      noun: 'woman',
    });
    assert.match(prompt, /^Edit Image 1: change only the clothing\./);
    assert.match(prompt, /same person, face, hair, skin tone, body shape, pose, framing/);
    assert.match(prompt, /lighting and background\./);
    assert.doesNotMatch(prompt, /standing upright/);
  });

  it('dresses a man in a man’s base layer', () => {
    const prompt = buildCastPlatePreparePrompt({ options: ALL, noun: 'man' });
    assert.match(prompt, /boxer briefs and a plain white fitted tank top/);
    assert.doesNotMatch(prompt, /bra/);
    assert.match(prompt, /Keep his face/);
  });

  it('needs at least one step', () => {
    assert.equal(hasCastPlatePrepareStep(NONE), false);
    assert.equal(hasCastPlatePrepareStep({ ...NONE, whiteBackground: true }), true);
  });
});

describe('cast-plate-prepare negative', () => {
  it('keeps the base layer clothed (SFW) and blocks the old pose when standing', () => {
    const negative = buildCastPlatePrepareNegative(ALL);
    assert.match(negative, /\bnude\b/);
    assert.match(negative, /bare breasts/);
    assert.match(negative, /different person/);
    assert.match(negative, /sitting, kneeling, lying down/);
    assert.match(negative, /scenery/);
    assert.match(negative, /\btop\b/);
    // His base layer has a tank top in it.
    assert.doesNotMatch(buildCastPlatePrepareNegative(ALL, 'man'), /\btop\b/);
  });

  it('does not fight the kept outfit or pose', () => {
    const keepOutfit = buildCastPlatePrepareNegative({ ...ALL, baseLayer: false });
    assert.doesNotMatch(keepOutfit, /\bdress\b|shoes|heels/);
    assert.match(keepOutfit, /changed clothes/);
    const keepPose = buildCastPlatePrepareNegative({ ...NONE, baseLayer: true });
    assert.doesNotMatch(keepPose, /sitting/);
    assert.match(keepPose, /changed pose/);
  });
});

describe('clean-shaven prepare step', () => {
  it('shaves him and keeps everything else', async () => {
    const { buildCastPlatePreparePrompt, buildCastPlatePrepareNegative, hasCastPlatePrepareStep } =
      await import('./plate-prepare');
    const options = { stand: false, baseLayer: false, whiteBackground: false, shave: true };
    assert.equal(hasCastPlatePrepareStep(options), true);
    const prompt = buildCastPlatePreparePrompt({ options, noun: 'man' });
    assert.match(prompt, /^Edit Image 1: make him clean-shaven\. Shave off all his stubble and beard/);
    assert.match(prompt, /Shave only the face: keep his chest hair, body hair and body/);
    assert.match(prompt, /Keep the exact same person, face, hair, .*clothing and lighting and background/);
    assert.match(buildCastPlatePrepareNegative(options, 'man'), /stubble/);
  });
});

describe('look trait plate edit', () => {
  it('says only the changes and stops keeping the hair it changes', async () => {
    const { buildCastPlatePreparePrompt, buildCastPlatePrepareNegative, hasCastPlatePrepareStep } =
      await import('./plate-prepare');
    const options = {
      stand: false,
      baseLayer: false,
      whiteBackground: false,
      traits: { changes: ['Change her hair to long straight black hair.'], hair: true, body: false },
    };
    assert.equal(hasCastPlatePrepareStep(options), true);
    const prompt = buildCastPlatePreparePrompt({ options, noun: 'woman' });
    assert.equal(
      prompt,
      'Edit Image 1: change only these details. Change her hair to long straight black hair. Keep the exact same person, face, skin tone, body shape, pose, framing, clothing and lighting and background. One person. Photoreal.'
    );
    assert.doesNotMatch(buildCastPlatePrepareNegative(options), /changed hairstyle/);
    const body = buildCastPlatePreparePrompt({
      options: { ...options, traits: { changes: ['Make his body soft.'], hair: false, body: true } },
      noun: 'man',
    });
    assert.match(body, /face, hair, skin tone, build, pose/);
    assert.equal(hasCastPlatePrepareStep({ ...options, traits: { changes: [], hair: false, body: false } }), false);
  });
});

describe('resolveCastPlatePrepareModel', () => {
  it('Qwen-Image 2.1 Turbo when installed, else Edit 2511; a listed pick stays', async () => {
    const { resolveCastPlatePrepareModel } = await import('./plate-prepare');
    const TURBO = 'qwen-image-2.1-edit-turbo-8';
    const E2511 = 'qwen-image-edit-2511-lightning-8';
    assert.equal(resolveCastPlatePrepareModel(undefined, () => true), TURBO);
    assert.equal(resolveCastPlatePrepareModel(undefined, id => id !== TURBO), E2511);
    assert.equal(resolveCastPlatePrepareModel(undefined, null), E2511);
    assert.equal(resolveCastPlatePrepareModel(E2511, () => true), E2511);
    assert.equal(resolveCastPlatePrepareModel(TURBO, null), E2511);
  });
});

describe('Cast edits know Qwen-Image 2.1 Turbo is installed (2026-12-14)', () => {
  const TURBO = 'qwen-image-2.1-edit-turbo-8';
  const E2511 = 'qwen-image-edit-2511-lightning-8';
  const withTurbo = {
    checkpoints: [],
    unets: ['qwen_image_2.1_turbo_int8_convrot.safetensors', 'qwen_image_edit_2511_bf16.safetensors'],
    vaes: ['qwen_image_2.1_vae_bf16.safetensors', 'qwen_image_vae.safetensors'],
    upscaleModels: [],
    clips: ['qwen_2.5_vl_7b_fp8_scaled.safetensors', 'qwen_3_4b.safetensors'],
    dualClipTypes: [],
    clipLoaderTypes: ['qwen_image'],
    loras: ['Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors'],
    controlNets: [],
  };

  it('a server run counts Turbo from its own inventory', async () => {
    const { installedModelCheckFrom, resolveCastPlatePrepareModel } = await import('./plate-prepare');
    assert.equal(installedModelCheckFrom(null), null);
    const installed = installedModelCheckFrom(withTurbo);
    assert.ok(installed, 'an inventory gives an answer');
    assert.equal(installed!(TURBO), true);
    assert.equal(resolveCastPlatePrepareModel(TURBO, installed), TURBO);
    assert.equal(resolveCastPlatePrepareModel(undefined, installed), TURBO);
  });

  it('with no ComfyUI address in the browser, the fetched inventory picks Turbo (it was always "unknown")', async () => {
    const cache = await import('../comfyui/object-info-cache');
    const { resolveCastPlatePrepareModel, resolveCastPlatePrepareModelFetched } = await import(
      './plate-prepare'
    );
    cache.clearComfyObjectInfoCache();
    const realFetch = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => {
      asked += 1;
      return new Response(JSON.stringify({ models: withTurbo, nodeTypes: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      assert.equal(await resolveCastPlatePrepareModelFetched(TURBO), TURBO);
      assert.equal(asked, 1);
      // Cached under the server's default ComfyUI: the plain call now reads it too.
      assert.equal(resolveCastPlatePrepareModel(TURBO), TURBO);
      assert.equal(await resolveCastPlatePrepareModelFetched(TURBO), TURBO);
      assert.equal(asked, 1, 'a cached inventory is not asked for again');
    } finally {
      globalThis.fetch = realFetch;
      cache.clearComfyObjectInfoCache();
    }
  });

  it('ComfyUI unreachable: Edit 2511, as before', async () => {
    const cache = await import('../comfyui/object-info-cache');
    const { resolveCastPlatePrepareModelFetched } = await import('./plate-prepare');
    cache.clearComfyObjectInfoCache();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    try {
      assert.equal(await resolveCastPlatePrepareModelFetched(TURBO), E2511);
    } finally {
      globalThis.fetch = realFetch;
      cache.clearComfyObjectInfoCache();
    }
  });
});
