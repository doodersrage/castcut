/**
 * The sound format of a clip written as AAC: 48 kHz, two sides. ffmpeg 9.1's AAC encoder can go
 * round forever on one frame when a frame has room for many bits (a mono clip at 192 kb/s, a
 * 16 kHz one, a 32 kHz one at 256 kb/s) and the sound starts after silence (issue #756). At this
 * format each frame has far less room, and none of the sounds that hung it do. Output options:
 * they go after the inputs.
 */
export const CLIP_AUDIO_FORMAT_ARGS: readonly string[] = ['-ar', '48000', '-ac', '2'];
