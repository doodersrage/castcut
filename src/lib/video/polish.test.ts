import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  captionAlphaExpr,
  captionOpacity,
  normalizeFilmTitleCard,
  sanitizeFilmCaption,
  stillMotionZoom,
  stillMotionZoomExpr,
  filmShotCaption,
} from './polish';
import { buildFilterComplex, filmSpeechStarts } from './server-encode';
import { posterTitleLayout } from '../film/poster';
import { nextDayFilmTitleCard, currentSeasonLabel, type PlaySeriesStore } from '../play/series';

describe('film polish helpers', () => {
  it('alternates push-in and pull-out on stills', () => {
    assert.equal(stillMotionZoom(0, 0), 1);
    assert.ok(Math.abs(stillMotionZoom(0, 1) - 1.1) < 1e-9);
    assert.ok(Math.abs(stillMotionZoom(1, 0) - 1.1) < 1e-9);
    assert.equal(stillMotionZoom(1, 1), 1);
    assert.equal(stillMotionZoomExpr(0, 90), '1+0.1*on/90');
    assert.equal(stillMotionZoomExpr(1, 90), '1.1-0.1*on/90');
  });

  it('fades captions in, holds, and fades out — even on short shots', () => {
    assert.equal(captionOpacity(0, 4), 0);
    assert.equal(captionOpacity(0.2, 4), 0.5);
    assert.equal(captionOpacity(1.5, 4), 1);
    assert.equal(captionOpacity(3.3, 4), 0);
    // A 1.5s shot still fades out before it ends.
    assert.equal(captionOpacity(1.35, 1.5), 0);
    assert.match(captionAlphaExpr(4), /^if\(lt\(t,0\.40\)/);
  });

  it('cleans caption text and title cards', () => {
    assert.equal(sanitizeFilmCaption('  Morning\n  · café\t'), 'Morning · café');
    assert.equal(sanitizeFilmCaption('x'.repeat(80)).length, 60);
    assert.equal(normalizeFilmTitleCard({ title: '  ' }), null);
    assert.deepEqual(normalizeFilmTitleCard({ title: 'Robin', subtitle: '' }), { title: 'Robin' });
  });
});

describe('ffmpeg cut graph', () => {
  const base = {
    width: 1280,
    height: 720,
    crossfadeSec: 0.5,
    hasAudioBed: false,
  };

  it('sets the music and the lines at their own levels', () => {
    const { filter } = buildFilterComplex({
      ...base,
      crossfadeSec: 0,
      hasAudioBed: true,
      shotCount: 1,
      kinds: ['clip'],
      holdSecs: [4],
      speech: [true],
      musicLevel: 0.6,
      voiceLevel: 1.5,
    });
    assert.match(filter, /\[0:a\][^;]*volume=1\.5,(?:afade=[^,;]*,)*adelay=/);
    assert.match(filter, /\[1:a\][^;]*asetpts=PTS-STARTPTS,volume=0\.6/);
    // As recorded: no volume filter at all.
    const { filter: plain } = buildFilterComplex({
      ...base,
      crossfadeSec: 0,
      hasAudioBed: true,
      shotCount: 1,
      kinds: ['clip'],
      holdSecs: [4],
      speech: [true],
    });
    assert.doesNotMatch(plain, /volume=/);
  });

  it('plays only the trimmed piece of a clip, its sound cut the same way', () => {
    const { filter } = buildFilterComplex({
      ...base,
      crossfadeSec: 0,
      shotCount: 2,
      kinds: ['still', 'clip'],
      holdSecs: [3, 2.5],
      speech: [false, true],
      trimStarts: [null, 1.5],
    });
    assert.match(filter, /\[1:v\]trim=start=1\.500000:end=4\.000,setpts=PTS-STARTPTS,format=gbrp16le,scale=/);
    assert.match(filter, /\[1:a\][^;]*atrim=1\.5:4,asetpts=PTS-STARTPTS,(?:afade=[^,;]*,)*adelay=3000/);
    // An untrimmed clip keeps its whole length.
    const { filter: whole } = buildFilterComplex({
      ...base,
      crossfadeSec: 0,
      shotCount: 1,
      kinds: ['clip'],
      holdSecs: [4],
    });
    assert.doesNotMatch(whole, /trim=start/);
  });

  it('ends every shot on a fixed frame rate so ffmpeg 7 xfade accepts it', () => {
    const { filter } = buildFilterComplex({
      ...base,
      shotCount: 2,
      kinds: ['still', 'clip'],
      holdSecs: [3, 4],
    });
    assert.match(filter, /setpts=PTS-STARTPTS,fps=24\[v0\]/);
    assert.match(filter, /setpts=PTS-STARTPTS,fps=24\[v1\]/);
    assert.match(filter, /xfade=transition=fade:duration=0\.5:offset=2\.5\[vout\]/);
  });

  it('zooms stills, captions shots, and renders a title card when asked', () => {
    const { filter, durationSec } = buildFilterComplex({
      ...base,
      shotCount: 2,
      kinds: ['title', 'still'],
      holdSecs: [2.4, 3],
      stillMotion: true,
      fontFile: '/fonts/Sans.ttf',
      text: [
        { titleFile: '/w/title.txt', subtitleFile: '/w/subtitle.txt' },
        { captionFile: '/w/caption-0.txt' },
      ],
    });
    assert.match(filter, /\[0:v\]format=gbrp,setsar=1,drawtext=fontfile='\/fonts\/Sans\.ttf':textfile='\/w\/title\.txt'/);
    assert.match(filter, /textfile='\/w\/subtitle\.txt'/);
    assert.match(filter, /zoompan=z='1\.1-0\.1\*on\/72'/);
    assert.match(filter, /textfile='\/w\/caption-0\.txt'.*:alpha='if\(lt\(t,0\.40\)/);
    assert.ok(Math.abs(durationSec - (2.4 + 3 - 0.5)) < 1e-9);
  });

  it('skips text without a font and holds stills without motion', () => {
    const { filter } = buildFilterComplex({
      ...base,
      crossfadeSec: 0,
      shotCount: 1,
      kinds: ['still'],
      holdSecs: [3],
      text: [{ captionFile: '/w/caption-0.txt' }],
      fontFile: null,
    });
    assert.doesNotMatch(filter, /drawtext|zoompan/);
    assert.match(filter, /trim=duration=3/);
  });
});

describe('titles for posters and Day cuts', () => {
  it('lays the poster title out bottom-left above its subtitle', () => {
    const layout = posterTitleLayout(1080, 1920, true);
    assert.ok(layout.titleBaseline < layout.subtitleBaseline);
    assert.equal(layout.subtitleBaseline, 1920 - layout.margin);
    assert.ok(layout.gradientTop > 1920 / 2);
  });

  it('numbers the next Day cut from the Seasons store', () => {
    const empty: PlaySeriesStore = { version: 1, series: [] };
    assert.deepEqual(nextDayFilmTitleCard(empty, 'c1', 'Robin'), {
      title: 'Robin',
      subtitle: 'Season 1 · Episode 1',
    });
    const open: PlaySeriesStore = {
      version: 1,
      series: [
        {
          id: 's1',
          characterId: 'c1',
          title: 'Robin · Season 1',
          createdAt: 1,
          updatedAt: 2,
          episodes: [
            { id: 'e1', cutAt: 1, filename: 'a.mp4' },
            { id: 'e2', cutAt: 2, filename: 'b.mp4' },
          ],
        },
      ],
    };
    assert.equal(nextDayFilmTitleCard(open, 'c1', 'Robin').subtitle, 'Season 1 · Episode 3');
    const closed: PlaySeriesStore = {
      version: 1,
      series: [{ ...open.series[0]!, closedAt: 3 }],
    };
    assert.equal(nextDayFilmTitleCard(closed, 'c1', 'Robin').subtitle, 'Season 2 · Episode 1');
    assert.equal(currentSeasonLabel(closed, 'c1'), 'Season 1');
  });
});

describe('filmShotCaption', () => {
  it('uses the caption edited in the Cut shot list, else the shot title', () => {
    assert.equal(filmShotCaption({ title: 'Morning run', caption: '  Coffee first  ' }), 'Coffee first');
    assert.equal(filmShotCaption({ title: 'Morning run', caption: '   ' }), 'Morning run');
    assert.equal(filmShotCaption({ title: 'Morning run' }), 'Morning run');
  });
});

describe('talking clips in the cut', () => {
  it('places each line at its shot start, with crossfades overlapping shots', () => {
    assert.deepEqual(
      filmSpeechStarts({
        kinds: ['title', 'still', 'clip', 'clip'],
        holdSecs: [2.4, 3, 5, 4],
        crossfadeSec: 0.5,
        speech: [false, false, true, false],
      }),
      [{ index: 2, startSec: 4.4, holdSec: 5 }]
    );
    assert.deepEqual(
      filmSpeechStarts({
        kinds: ['clip', 'clip'],
        holdSecs: [5, 5],
        crossfadeSec: 0,
        speech: [true, true],
      }).map(entry => entry.startSec),
      [0, 5]
    );
    assert.deepEqual(filmSpeechStarts({ kinds: ['clip'], holdSecs: [4], crossfadeSec: 0 }), []);
  });

  it('ducks the music under the lines and mixes them on top', () => {
    const { filter, audioLabel } = buildFilterComplex({
      width: 1280,
      height: 720,
      crossfadeSec: 0.5,
      hasAudioBed: true,
      shotCount: 3,
      kinds: ['still', 'clip', 'clip'],
      holdSecs: [3, 5, 5],
      speech: [false, true, true],
    });
    assert.equal(audioLabel, 'aout');
    assert.match(filter, /\[1:a\].*adelay=2500:all=1,asetpts=N\/SR\/TB\[s1\]/);
    assert.match(filter, /\[2:a\].*adelay=7000:all=1,asetpts=N\/SR\/TB\[s2\]/);
    assert.match(filter, /\[s1\]\[s2\]amix=inputs=2/);
    assert.match(filter, /\[3:a\].*\[bed\]/);
    assert.match(filter, /\[bed\]\[sp1\]amerge=inputs=2,.*sidechaincompress/);
    assert.match(filter, /\[ducked\]\[sp2\]amix=inputs=2:duration=first/);
  });

  it('a cut with lines but no music still has sound', () => {
    const { filter, audioLabel } = buildFilterComplex({
      width: 1280,
      height: 720,
      crossfadeSec: 0,
      hasAudioBed: false,
      shotCount: 2,
      kinds: ['clip', 'still'],
      holdSecs: [5, 3],
      speech: [true, false],
    });
    assert.equal(audioLabel, 'aout');
    assert.match(filter, /\[s0\]anull,aresample=async=1:first_pts=0,asetpts=N\/SR\/TB,apad=whole_dur=8\[speech\]/);
    assert.doesNotMatch(filter, /sidechaincompress/);
  });
});

describe('title card after a recap', () => {
  it('keeps a whole positive afterShots and drops the rest', () => {
    assert.deepEqual(normalizeFilmTitleCard({ title: 'Ep 2', afterShots: 3 }), {
      title: 'Ep 2',
      afterShots: 3,
    });
    assert.deepEqual(normalizeFilmTitleCard({ title: 'Ep 2', afterShots: -1 }), { title: 'Ep 2' });
  });
});
