/**
 * POST /api/film/clip-sound reads only Castcut's own media routes (#477 review): no remote
 * address, no data: URL, no other host, no traversal, no ComfyUI address of the caller's choosing.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('clip-sound addresses', () => {
  it('reads the app’s own media routes', async () => {
    const { clipSoundAddressOk } = await import('./clip-sound-address');
    for (const url of [
      '/api/comfyui/view?filename=clip_00001.mp4&subfolder=castcut&type=output',
      '/api/gallery/media/abc-123?variant=original',
      '/api/fal/view?id=x',
      '/api/diffusers/view?file=a.mp4',
    ]) {
      assert.equal(clipSoundAddressOk(url), true, url);
    }
  });

  it('refuses anything else', async () => {
    const { clipSoundAddressOk, clipSoundEntryIdOk } = await import('./clip-sound-address');
    for (const url of [
      'https://example.com/a.mp4',
      'http://127.0.0.1:8188/view?filename=a.mp4',
      'data:video/mp4;base64,AAAA',
      '//example.com/api/comfyui/view',
      '/\\example.com/api/comfyui/view',
      '/api/comfyui/view/../../settings',
      '/api/gallery/media/%2e%2e/x',
      '/api/comfyui/view?filename=a.mp4&comfyUrl=http://10.0.0.5:8188',
      '/api/settings',
      '/api/media/arrival',
      '/e2e-media/talk-2s.mp4',
      'file:///etc/passwd',
      `/api/comfyui/view?filename=${'a'.repeat(2100)}`,
      '/api/comfyui/view\u0000',
      // The security review's cases (2026-12-17).
      '/api/diffusers/view?filename=a.mp4&engineUrl=http://10.0.0.5:7860',
      '/api/fal/view?id=x&SOURCEURL=http://10.0.0.5/',
      '/api/comfyui/view/x',
      '/%2F%2Fexample.com/api/comfyui/view',
      '/api/gallery/media/a%2Fb',
      '/api/gallery/media/%2e%2e%2fx',
      '/API/comfyui/view',
      '/api/comfyui/view?filename=a.mp4\tb',
      '/api/comfyui/\nview?filename=a.mp4',
      '/api/comfyui/view\r\n?filename=a.mp4',
    ]) {
      assert.equal(clipSoundAddressOk(url), false, url);
    }
    assert.equal(clipSoundEntryIdOk('1765900000-abc_def'), true);
    for (const id of ['../x', 'a/b', 'a\\b', '', 'x'.repeat(201)]) {
      assert.equal(clipSoundEntryIdOk(id), false, id);
    }
  });
});
