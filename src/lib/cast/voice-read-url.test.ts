import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { comfyInputFileOfViewUrl } from './voice-read-url';

describe('a read line as a ComfyUI input file', () => {
  it('the input file (with its subfolder); an output or no file is none', () => {
    assert.equal(comfyInputFileOfViewUrl('/api/comfyui/view?filename=castcut-line_1.wav&subfolder=&type=input'), 'castcut-line_1.wav');
    assert.equal(comfyInputFileOfViewUrl('/api/comfyui/view?filename=a.wav&subfolder=castcut&type=input'), 'castcut/a.wav');
    assert.equal(comfyInputFileOfViewUrl('/api/comfyui/view?filename=a.flac&subfolder=audio&type=output'), null);
    assert.equal(comfyInputFileOfViewUrl(undefined), null);
  });
});

describe('what came of a talking clip’s read (#281)', () => {
  it('its file; or why not — the engine failing, or giving back nothing', async () => {
    const { voiceReadOutcome } = await import('./voice-read-url');
    assert.equal(voiceReadOutcome({ url: '/api/comfyui/view?filename=a.wav&subfolder=&type=input' }), 'a.wav');
    assert.deepEqual(voiceReadOutcome({ url: undefined }), { notRead: 'the voice engine gave back nothing' });
    assert.deepEqual(voiceReadOutcome({ error: 'odd' }), { notRead: 'the voice engine failed' });
  });

  it('why, in plain words; never the error’s own words, which can hold paths', async () => {
    const { voiceReadOutcome } = await import('./voice-read-url');
    const whys: [string, string][] = [
      ["The voice engine couldn't read that line: OutOfMemoryError: CUDA out of memory.", 'the graphics card was full'],
      ['The voice engine is not running.', 'the voice engine isn’t running'],
      ['The voice engine is not installed.', 'the voice engine isn’t installed'],
      [
        'The voice engine’s install didn’t finish. Install it again in Settings.',
        'the voice engine’s install didn’t finish (install it again in Settings)',
      ],
      ['That voice sample is gone from ComfyUI — keep a voice again.', 'the voice sample is gone from ComfyUI'],
      ['The voice engine failed: The operation was aborted due to timeout.', 'the voice engine took too long'],
      ['The voice engine failed: fetch failed.', 'the voice engine stopped answering'],
      ["The voice engine couldn't read that line: FileNotFoundError: /home/me/models/x", 'the voice engine failed'],
    ];
    for (const [said, why] of whys) {
      assert.deepEqual(voiceReadOutcome({ error: new Error(said) }), { notRead: why }, said);
    }
  });
});
