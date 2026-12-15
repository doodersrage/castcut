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
  it('its file; or why not — the error’s words, the engine giving back nothing', async () => {
    const { voiceReadOutcome } = await import('./voice-read-url');
    assert.equal(voiceReadOutcome({ url: '/api/comfyui/view?filename=a.wav&subfolder=&type=input' }), 'a.wav');
    assert.deepEqual(voiceReadOutcome({ url: undefined }), { notRead: 'the voice engine gave back nothing' });
    assert.deepEqual(voiceReadOutcome({ error: new Error('The voice engine is not running.') }), {
      notRead: 'the voice engine is not running',
    });
    assert.deepEqual(voiceReadOutcome({ error: new Error('ComfyUI refused it') }), { notRead: 'ComfyUI refused it' });
    assert.deepEqual(voiceReadOutcome({ error: 'odd' }), { notRead: 'the read failed' });
  });
});
