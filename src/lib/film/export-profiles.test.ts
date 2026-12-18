import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_FILM_CUT_OPTIONS } from '@/components/FilmCutOptionsControls';
import { parseFilmOutputProbe } from '../video/output-probe';
import {
  applyExportProfile,
  cutHasSound,
  cutLoudnessTarget,
  cutPreflight,
  exportProfileInUse,
  exportSettingsLabel,
  verifyFilmOutput,
} from './export-profiles';

// ffmpeg 9 on e2e/fixtures/talk-2s.mp4 with ebur128 (2026-10-26), header and summary.
const STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'talk-2s.mp4':
  Duration: 00:00:02.00, start: 0.000000, bitrate: 50 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 64x64 [SAR 1:1 DAR 1:1], 5 kb/s, 25 fps, 25 tbr, 12800 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp, 32 kb/s (default)
Stream mapping:
  Stream #0:1 -> #0:0 (aac (native) -> pcm_s16le (native))
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -21.7 LUFS
    Threshold: -31.7 LUFS

  Loudness range:
    LRA:         0.0 LU

  True peak:
    Peak:      -14.5 dBFS`;

const options = { ...DEFAULT_FILM_CUT_OPTIONS };

describe('export profiles, preflight and the finished film (M4 F6)', () => {
  it('reads a finished file: size, length, frame rate, sound, loudness', () => {
    assert.deepEqual(parseFilmOutputProbe(STDERR), {
      durationSec: 2,
      width: 64,
      height: 64,
      fps: 25,
      hasAudio: true,
      loudness: { integratedLufs: -21.7, rangeLu: 0, truePeakDbtp: -14.5 },
    });
    const silent = parseFilmOutputProbe(
      `Input #0, lavfi, from 'color':\n  Duration: N/A, start: 0.000000, bitrate: N/A\n  Stream #0:0: Video: wrapped_avframe, yuv420p, 1280x720 [SAR 1:1 DAR 16:9], 25 fps, 25 tbr`
    );
    assert.deepEqual(silent, { width: 1280, height: 720, fps: 25, hasAudio: false });
  });

  it('a profile sets shape, size, subtitles and the loudness target', () => {
    const vertical = applyExportProfile(options, 'vertical');
    assert.equal(vertical.shape, 'vertical');
    assert.equal(vertical.vertical, true);
    assert.equal(vertical.quality, '1080p');
    assert.equal(vertical.subtitles, true);
    assert.equal(vertical.followFaces, true);
    const review = applyExportProfile({ ...options, shape: 'square' }, 'review');
    assert.equal(review.shape, 'square', 'a review copy keeps the cut’s shape');
    assert.equal(review.quality, '720p');
    assert.equal(cutLoudnessTarget(review).lufs, -14);
  });

  it('the preflight says what blocks, what to look at, and what is left for the cut', () => {
    const result = cutPreflight({
      options: applyExportProfile(options, 'master'),
      shotCount: 3,
      durationSec: 60,
      missing: [{ blocks: true }],
      subtitleCount: 0,
      subtitleIssueCount: 0,
      hasSound: false,
      server: { available: true, freeBytes: 20e6 },
    });
    assert.deepEqual(
      result.checks.map(check => `${check.id}:${check.status}`),
      ['shots:ok', 'media:fail', 'sound:warn', 'size:ok', 'space:fail']
    );
    assert.equal(result.blocks, true);
    assert.match(result.checks.find(check => check.id === 'space')!.detail, /needs about 162 MB/);
    assert.equal(result.remains.length, 2);
    const browser = cutPreflight({
      options: { ...options, subtitles: true },
      shotCount: 1,
      durationSec: 5,
      missing: [],
      subtitleCount: 2,
      subtitleIssueCount: 1,
      hasSound: true,
      server: { available: false, freeBytes: null },
    });
    assert.deepEqual(
      browser.checks.map(check => `${check.id}:${check.status}`),
      ['shots:ok', 'media:ok', 'subtitles:warn', 'sound:ok', 'size:ok', 'encoder:warn']
    );
  });

  // App-wide item 3: below 10 GB free, or twice the encode's size, the preflight warns — with the
  // numbers — and never blocks; with no room for the encode itself it still blocks, as before.
  it('warns, without blocking, when the server is low on space', () => {
    const base = {
      options: applyExportProfile(options, 'master'),
      shotCount: 3,
      durationSec: 60,
      missing: [],
      subtitleCount: 0,
      subtitleIssueCount: 0,
      hasSound: true,
    };
    const low = cutPreflight({ ...base, server: { available: true, freeBytes: 5e9 } });
    const space = low.checks.find(check => check.id === 'space')!;
    assert.equal(space.status, 'warn');
    assert.match(space.detail, /5\.0 GB free on the server/);
    assert.match(space.detail, /needs about 162 MB/);
    assert.match(space.detail, /under 10\.0 GB/);
    assert.equal(low.blocks, false);
    const roomy = cutPreflight({ ...base, server: { available: true, freeBytes: 50e9 } });
    assert.equal(roomy.checks.find(check => check.id === 'space')!.status, 'ok');
  });

  // M6 D5: the browser encode burns in no subtitles — the preflight and the read-back say so.
  it('says a browser encode leaves the subtitles out, before and after the cut', () => {
    const options = { ...DEFAULT_FILM_CUT_OPTIONS, subtitles: true };
    const input = {
      options,
      shotCount: 2,
      durationSec: 8,
      missing: [],
      subtitleCount: 3,
      subtitleIssueCount: 0,
      hasSound: true,
    };
    for (const server of [{ available: false, freeBytes: null }, null]) {
      const subtitles = cutPreflight({ ...input, server }).checks.find(check => check.id === 'subtitles')!;
      assert.equal(subtitles.status, 'warn');
      assert.match(subtitles.detail, /browser.*can’t burn/i);
    }
    // On a server with ffmpeg they are burned in as timed.
    const served = cutPreflight({ ...input, server: { available: true, freeBytes: 1e12 } });
    assert.equal(served.checks.find(check => check.id === 'subtitles')!.status, 'ok');
    // Read back: a browser encode's film says its subtitles are not in it.
    const back = verifyFilmOutput({ probe: null, options, wantsSound: true });
    assert.match(back.find(check => check.id === 'subtitles')?.detail ?? '', /not burned in/i);
    assert.equal(
      verifyFilmOutput({ probe: null, options: { ...options, subtitles: false }, wantsSound: true }).some(
        check => check.id === 'subtitles'
      ),
      false
    );
  });

  it('checks the finished file against what the cut asked for', () => {
    const probe = parseFilmOutputProbe(STDERR);
    const checks = verifyFilmOutput({ probe, options, wantsSound: true });
    assert.deepEqual(
      checks.map(check => `${check.id}:${check.status}`),
      ['size:fail', 'length:ok', 'fps:ok', 'sound:ok', 'loudness:warn']
    );
    assert.match(checks[0]!.detail, /asked for 1280×720/);
    assert.deepEqual(
      verifyFilmOutput({ probe: { ...probe, hasAudio: false, loudness: undefined }, options, wantsSound: true })
        .find(check => check.id === 'sound')!.status,
      'fail'
    );
    assert.equal(verifyFilmOutput({ probe: null, options, wantsSound: false })[0]!.status, 'warn');
  });

  it('knows when a cut has anything to hear', () => {
    const clip = [{ kind: 'clip' }];
    assert.equal(cutHasSound(options, [{ kind: 'still' }]), false);
    assert.equal(cutHasSound(options, clip), true);
    assert.equal(cutHasSound({ ...options, sound: { mutedTracks: ['clips'] } }, clip), false);
    assert.equal(cutHasSound({ ...options, audioBedUrl: '/m.mp3' }, []), true);
  });

  it('counts a script’s shots not made yet: left out of the film unless an animatic is asked for', () => {
    const base = {
      options,
      shotCount: 26,
      durationSec: 90,
      missing: [],
      subtitleCount: 0,
      subtitleIssueCount: 0,
      hasSound: true,
      server: { available: true, freeBytes: 20e9 },
    };
    const out = cutPreflight({ ...base, unmade: { count: 7, rendered: false } });
    const line = out.checks.find(check => check.id === 'unmade');
    assert.equal(line?.status, 'warn');
    assert.match(line!.detail, /^7 shots not made yet — in the timeline, left out of the film/);
    const animatic = cutPreflight({ ...base, unmade: { count: 1, rendered: true } });
    assert.match(animatic.checks.find(check => check.id === 'unmade')!.detail, /^1 shot not made yet — rendered as cards/);
    assert.equal(cutPreflight(base).checks.some(check => check.id === 'unmade'), false);
  });
});

describe('the profile in use is the one shown (V5 walkthrough, #481)', () => {
  it('a picked profile is in use while its settings are', () => {
    for (const id of ['review', 'master', 'vertical', 'square'] as const) {
      const options = applyExportProfile(DEFAULT_FILM_CUT_OPTIONS, id);
      assert.equal(exportProfileInUse(options)?.id, id, id);
    }
    // Picked, then its size changed by hand: no longer that profile.
    const master = applyExportProfile(DEFAULT_FILM_CUT_OPTIONS, 'master');
    assert.equal(exportProfileInUse({ ...master, quality: '720p' }), null);
  });

  it('settings a profile has count as it, picked or not', () => {
    assert.equal(
      exportProfileInUse({ shape: 'wide', quality: '1080p', subtitles: false })?.id,
      'master'
    );
    assert.equal(
      exportProfileInUse({ shape: 'square', quality: '1080p', subtitles: true })?.id,
      'square'
    );
  });

  it('the burn-in decides a review copy (reviewer, #495)', () => {
    const review = applyExportProfile(DEFAULT_FILM_CUT_OPTIONS, 'review');
    assert.equal(exportProfileInUse({ ...review, reviewBurnIn: undefined }), null);
    assert.equal(
      exportProfileInUse({ ...DEFAULT_FILM_CUT_OPTIONS, reviewBurnIn: true })?.id,
      'review'
    );
    assert.equal(
      exportProfileInUse({ ...DEFAULT_FILM_CUT_OPTIONS, quality: '1080p', subtitles: false })?.id,
      'master'
    );
  });

  it('says its own settings: shape, size, subtitles and burn-in', () => {
    assert.equal(
      exportSettingsLabel({ shape: 'vertical', subtitles: false }),
      'its own settings (720p vertical, no subtitles)'
    );
    assert.equal(
      exportSettingsLabel({ quality: '1080p', reviewBurnIn: true }),
      'its own settings (1080p widescreen, subtitles on, REVIEW burned in)'
    );
  });

  it('the defaults are no profile: the cut’s own settings, said', () => {
    assert.equal(exportProfileInUse(DEFAULT_FILM_CUT_OPTIONS), null);
    assert.equal(
      exportSettingsLabel(DEFAULT_FILM_CUT_OPTIONS),
      'its own settings (720p widescreen, subtitles on)'
    );
    assert.equal(
      exportSettingsLabel(applyExportProfile(DEFAULT_FILM_CUT_OPTIONS, 'vertical')),
      'Vertical social'
    );
  });
});
