import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chapterListText,
  chaptersFfmetadata,
  chaptersForFile,
  longFormChunks,
  loudnessNeedsLimit,
  loudnessPassFilter,
  loudnormFilters,
  nextLoudnessPass,
  mergeSrt,
  shiftSrt,
  normalizeFilmChapters,
  normalizeFilmLoudnessTarget,
  parseLoudnormMeasure,
  normalizeFilmRange,
  srtForRange,
  srtToVtt,
} from './film-finish';

describe('film finish', () => {
  it('reads a range, refusing reversed or tiny ones', () => {
    assert.deepEqual(normalizeFilmRange({ fromSec: 2, toSec: 7.5 }), { fromSec: 2, toSec: 7.5 });
    assert.equal(normalizeFilmRange({ fromSec: 5, toSec: 3 }), null);
    assert.equal(normalizeFilmRange({ fromSec: 1, toSec: 1.2 }), null);
    assert.equal(normalizeFilmRange({ fromSec: -1, toSec: 4 }), null);
    assert.equal(normalizeFilmRange(null), null);
  });

  it('keeps titled chapters, sorted, one per moment', () => {
    assert.deepEqual(
      normalizeFilmChapters([
        { atSec: 10, title: ' The beach ' },
        { atSec: 0, title: 'Morning' },
        { atSec: 10.2, title: 'Too close' },
        { atSec: 4, title: '' },
      ]),
      [
        { atSec: 0, title: 'Morning' },
        { atSec: 10, title: 'The beach' },
      ]
    );
  });

  it('places chapters in the file: an opening at 0, the recap first, the range cut', () => {
    const chapters = [
      { atSec: 5, title: 'Beach' },
      { atSec: 20, title: 'Night' },
    ];
    assert.deepEqual(chaptersForFile({ chapters }), [
      { atSec: 0, title: 'Opening' },
      { atSec: 5, title: 'Beach' },
      { atSec: 20, title: 'Night' },
    ]);
    assert.deepEqual(chaptersForFile({ chapters, offsetSec: 8 }), [
      { atSec: 0, title: 'Previously' },
      { atSec: 13, title: 'Beach' },
      { atSec: 28, title: 'Night' },
    ]);
    assert.deepEqual(chaptersForFile({ chapters, range: { fromSec: 10, toSec: 30 } }), [
      { atSec: 0, title: 'Beach' },
      { atSec: 10, title: 'Night' },
    ]);
    assert.deepEqual(chaptersForFile({ chapters: [] }), []);
  });

  it('writes ffmetadata and a description list', () => {
    const list = [
      { atSec: 0, title: 'Opening' },
      { atSec: 65, title: 'A=B; #1' },
    ];
    const meta = chaptersFfmetadata(list, 90);
    assert.match(meta, /^;FFMETADATA1\n\[CHAPTER\]\nTIMEBASE=1\/1000\nSTART=0\nEND=65000\ntitle=Opening/);
    assert.ok(meta.includes('START=65000\nEND=90000\ntitle=A\\=B\\; \\#1'));
    assert.equal(chapterListText(list), '0:00 Opening\n1:05 A=B; #1');
    assert.equal(chapterListText([{ atSec: 3725, title: 'Late' }]), '1:02:05 Late');
  });

  it('cuts an .srt to the range', () => {
    const srt = '1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:00:09,500 --> 00:00:12,000\nThere\n\n3\n00:00:20,000 --> 00:00:21,000\nGone\n';
    assert.equal(
      srtForRange(srt, { fromSec: 2, toSec: 11 }),
      '1\n00:00:00,000 --> 00:00:01,000\nHello\n\n2\n00:00:07,500 --> 00:00:09,000\nThere\n'
    );
  });

  it('reads a loudnorm measure and plans the loudness passes', () => {
    const stderr = `[Parsed_loudnorm_0 @ 0x1]\n{\n\t"input_i" : "-27.61",\n\t"input_tp" : "-9.80",\n\t"input_lra" : "3.10",\n\t"input_thresh" : "-37.95",\n\t"output_i" : "-14.2",\n\t"target_offset" : "0.21"\n}\n`;
    const measured = parseLoudnormMeasure(stderr);
    assert.deepEqual(measured, {
      inputI: -27.61,
      inputTp: -9.8,
      inputLra: 3.1,
      inputThresh: -37.95,
      targetOffset: 0.21,
    });
    assert.equal(parseLoudnormMeasure('{"input_i":"-inf","input_tp":"-inf","input_lra":"0","input_thresh":"-70","target_offset":"0"}'), null);
    assert.equal(parseLoudnormMeasure('no json'), null);
    const target = { lufs: -14, peakDbtp: -1 };
    assert.equal(loudnormFilters(target), 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json');
    // A pass: the gain alone, or the gain and a true-peak limiter at 4× the rate, in step.
    assert.equal(loudnessPassFilter(1.24, null), 'volume=1.24dB');
    assert.equal(
      loudnessPassFilter(1.24, -2),
      'volume=1.24dB,aresample=192000,alimiter=limit=0.7943:attack=1:release=60:level=disabled:latency=1,aresample=48000'
    );
    assert.equal(loudnessNeedsLimit(-0.64, 1.24, -2), true);
    assert.equal(loudnessNeedsLimit(-9.8, 1.24, -2), false);
    // Landed (within 0.3 LU, under the peak): done. Short: the gain goes up by the shortfall.
    // Peaks over: the limit comes down by as much and a tenth.
    assert.equal(
      nextLoudnessPass({ target, gainDb: 1.9, limitDbtp: -2, measured: { lufs: -14.2, truePeakDbtp: -1.5 } }),
      null
    );
    assert.deepEqual(
      nextLoudnessPass({ target, gainDb: 1.24, limitDbtp: -2, measured: { lufs: -14.67, truePeakDbtp: -1.65 } }),
      { gainDb: 1.91, limitDbtp: -2 }
    );
    const over = nextLoudnessPass({ target, gainDb: 1.24, limitDbtp: -1.5, measured: { lufs: -14.1, truePeakDbtp: -0.8 } });
    assert.ok(over && Math.abs(over.limitDbtp - -1.8) < 1e-9 && Math.abs(over.gainDb - 1.34) < 1e-9);
    assert.deepEqual(normalizeFilmLoudnessTarget({ lufs: -23, peakDbtp: -1 }), { lufs: -23, peakDbtp: -1 });
    assert.equal(normalizeFilmLoudnessTarget({ lufs: 3, peakDbtp: -1 }), null);
  });

  it('turns an .srt into WebVTT', () => {
    assert.equal(
      srtToVtt('1\n00:00:01,000 --> 00:00:03,250\nHello\nthere\n\n2\n00:01:02,500 --> 00:01:04,000\nBye\n'),
      'WEBVTT\n\n00:00:01.000 --> 00:00:03.250\nHello\nthere\n\n00:01:02.500 --> 00:01:04.000\nBye\n'
    );
  });

  it('cuts a long film into pieces, the first long enough for its title card', () => {
    assert.deepEqual(longFormChunks(70), [[0, 30], [30, 60], [60, 70]]);
    assert.deepEqual(longFormChunks(62), [[0, 30], [30, 62]], 'a tail of two folds in');
    assert.deepEqual(longFormChunks(70, 34)[0], [0, 35]);
    assert.deepEqual(longFormChunks(10), [[0, 10]]);
  });

  it('moves and merges .srt pieces into film time', () => {
    const a = '1\n00:00:01,000 --> 00:00:02,000\nHi\n';
    const b = '1\n00:00:00,500 --> 00:00:01,500\nBye\n';
    assert.equal(shiftSrt(b, 60), '1\n00:01:00,500 --> 00:01:01,500\nBye\n');
    assert.equal(
      mergeSrt([a, shiftSrt(b, 60)]),
      '1\n00:00:01,000 --> 00:00:02,000\nHi\n\n2\n00:01:00,500 --> 00:01:01,500\nBye\n'
    );
  });
});
