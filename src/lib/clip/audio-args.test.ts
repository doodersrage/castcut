/**
 * #756: every clip step that writes AAC asks for 48 kHz and two sides, written out here rather than
 * read from the shared constant, and after the last input, where ffmpeg takes them for the output.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { clipFinishInputArgs, clipFinishJoinArgs } from './finish';
import { clipRealismChunks, clipRealismJoinArgs } from './realism';
import { soundEffectAudioArgs } from './sound-effect';
import { nleMusicArgs } from '../film/nle-export';

// Some of these servers reach a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

function assertClipSound(args: string[], bitrate: string | null) {
  const at = args.indexOf('-ar');
  assert.deepEqual(args.slice(at, at + 4), ['-ar', '48000', '-ac', '2']);
  assert.ok(at > args.lastIndexOf('-i') + 1, 'after the last input');
  assert.ok(at + 4 < args.length, 'before the output file');
  assert.equal(args.filter(arg => arg === '-ar' || arg === '-ac').length, 2, 'said once');
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  const rate = args.indexOf('-b:a');
  assert.equal(rate < 0 ? null : args[rate + 1], bitrate);
}

describe('the sound format of a clip written as AAC (#756)', () => {
  it('Sharpen & smooth: the clip read, and the parts joined', () => {
    const input = clipFinishInputArgs('clip.bin', 'in.mp4');
    assertClipSound(input, '192k');
    assert.equal(input.at(-1), 'in.mp4');
    const join = clipFinishJoinArgs({ parts: ['a.mp4', 'b.mp4'], sound: 'in.mp4', fps: 32, out: 'out.mp4' });
    assertClipSound(join, '192k');
    assert.equal(join.at(-1), 'out.mp4');
    // A clip with no sound: its sound is mapped only if it's there.
    assert.ok(join.includes('2:a?'));
  });

  it('Make more realistic: the parts joined', () => {
    const join = clipRealismJoinArgs({
      parts: ['a.mp4'],
      chunks: clipRealismChunks(48),
      fps: 24,
      sound: 'clip.bin',
      out: 'out.mp4',
    });
    assertClipSound(join, '192k');
    assert.ok(join.includes('1:a?'));
    assert.equal(join.at(-1), 'out.mp4');
  });

  it('Make a sound: the sound kept', () => {
    const args = soundEffectAudioArgs('sound.mp4', 'sound.m4a');
    assertClipSound(args, '192k');
    assert.equal(args.at(-1), 'sound.m4a');
  });

  it('Project export: the music', () => {
    const args = nleMusicArgs('music.src', 'music.m4a');
    assertClipSound(args, '256k');
    assert.equal(args.at(-1), 'music.m4a');
  });

  it('the speech check: the clip up to a pause', async () => {
    const { clipUpToArgs } = await import('../audio/speech-spans-server');
    const args = clipUpToArgs('clip.mp4', 1.234, 'part.mp4');
    assertClipSound(args, null);
    assert.equal(args[args.indexOf('-t') + 1], '1.23');
    assert.equal(args.at(-1), 'part.mp4');
  });

  it('a kept voice clip', async () => {
    const { voiceAnchorCutArgs } = await import('../cast/voice-anchor-server');
    const args = voiceAnchorCutArgs('clip.mp4', 0.5, 'voice.mp4');
    assertClipSound(args, '256k');
    assert.equal(args[args.indexOf('-ss') + 1], '0.500');
    assert.equal(args[args.indexOf('-frames:v') + 1], '39');
    assert.equal(args.at(-1), 'voice.mp4');
  });

  it('Make longer: a wordless part turned down', async () => {
    const { wordlessQuietArgs } = await import('./extend-server');
    const args = wordlessQuietArgs('seg.bin', 'quiet.bin');
    assertClipSound(args, '256k');
    assert.equal(args[args.indexOf('-af') + 1], 'volume=-24dB');
    assert.equal(args.at(-1), 'quiet.bin');
  });

  it('Make longer: sound added to a first clip', async () => {
    const { firstClipSoundArgs } = await import('./extend-server');
    const args = firstClipSoundArgs({
      clip: 'clip.mp4',
      sound: 'room.mp4',
      tone: false,
      filter: '[1:a]anull[a]',
      out: 'out.mp4',
    });
    assertClipSound(args, '256k');
    assert.equal(args.at(-1), 'out.mp4');
  });

  it('a kept voice clip shifted in pitch', async () => {
    const { voiceAnchorPitchArgs } = await import('../cast/voice-anchor-server');
    const args = voiceAnchorPitchArgs('in.mp4', 1.12, 'out.mp4');
    assertClipSound(args, '256k');
    assert.equal(args.at(-1), 'out.mp4');
  });
});
