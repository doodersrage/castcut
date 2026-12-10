import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StartFilmAssembleInput } from './assemble-jobs';
import { parseFilmAssembleRequest } from './assemble-request';
import {
  FILM_JOB_VERSION,
  filmJobRecord,
  filmJobText,
  filmJobToRebuild,
  normalizeFilmJobRecord,
} from './film-job';

/** An encode request as Cut sends it for an episode-sized cut, read the way the route reads it. */
function episodeJob(shotCount: number): StartFilmAssembleInput {
  const shots = Array.from({ length: shotCount }, (_, i) => ({
    url:
      i % 3 === 0
        ? `/api/comfyui/view?filename=clip_${String(i).padStart(5, '0')}_.mp4&subfolder=castcut&type=output`
        : `/api/gallery/media/11111111-2222-4333-8444-${String(i).padStart(12, '0')}?variant=original`,
    title: `Scene ${Math.floor(i / 4) + 1}, shot ${(i % 4) + 1}`,
    kind: i % 3 === 0 ? 'clip' : 'still',
    entryId: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`,
    holdSec: 3.2,
    caption: i % 5 === 0 ? 'Later that night.' : '',
    trimStartSec: i % 3 === 0 ? 0.4 : undefined,
    trimEndSec: i % 3 === 0 ? 4.1 : undefined,
    spoken: i % 2 === 0 ? 'I came back for you, and you weren’t here.' : '',
    narrationUrl:
      i % 4 === 0 ? `/api/comfyui/view?filename=line_${String(i).padStart(5, '0')}_.wav&type=output` : undefined,
    sceneGroup: `scene-${Math.floor(i / 4) + 1}`,
  }));
  const input = parseFilmAssembleRequest(
    {
      shots,
      resolution: '1080p',
      crossfadeSec: 0.3,
      audioBedUrl: '/api/comfyui/view?filename=score_00001_.flac&type=output',
      stillMotion: true,
      subtitles: true,
      titleCard: { title: 'The Tide', subtitle: 'Episode 1' },
      musicLevel: 0.6,
      voiceLevel: 1,
      look: 'warm',
      lookStrength: 0.5,
      matchShots: true,
      sound: { musicStartSec: 1, musicFadeInSec: 1, musicFadeOutSec: 2 },
      chapters: [{ title: 'Cold open', startSec: 0 }],
      loudness: { lufs: -14, peakDbtp: -1 },
      credits: ['Written by Castcut', 'Rae as herself'],
      keepAs: {
        entryId: 'aaaaaaaa-2222-4333-8444-555555555555',
        filename: 'The-Tide.mp4',
        prompt: 'Assembled film · The Tide',
        tool: 'cut',
        characterId: 'cast-1',
        comfyUrl: 'http://127.0.0.1:8188',
        cutRecipe: { version: 1, shots },
      },
    },
    { requestOrigin: 'http://192.168.1.20:47832', userId: 'user-7' }
  );
  assert.ok(input);
  return input;
}

describe('the job that made a film (stage 1, item 5)', () => {
  it('keeps the encode request as received, without whose it is, the app’s address or the recipe', () => {
    const input = episodeJob(12);
    const record = filmJobRecord(input, 1234);
    assert.equal(record.version, FILM_JOB_VERSION);
    assert.equal(record.at, 1234);
    const text = JSON.stringify(record);
    assert.doesNotMatch(text, /192\.168\.1\.20|user-7|requestOrigin|userId|cutRecipe/);
    const { requestOrigin: _o, userId: _u, keepAs, ...encode } = input;
    const { keepAs: storedKeep, ...storedEncode } = record.job;
    // Every encode field, as the encode got it.
    assert.deepEqual(storedEncode, JSON.parse(JSON.stringify(encode)));
    const { cutRecipe: _r, ...keep } = keepAs!;
    assert.deepEqual(storedKeep, keep);
  });

  it('reads back as written (normalised through the request’s own checks)', () => {
    const record = filmJobRecord(episodeJob(30), 99);
    assert.deepEqual(normalizeFilmJobRecord(JSON.parse(JSON.stringify(record))), record);
  });

  it('reads nothing from what isn’t a job: another version, no shots, not an object', () => {
    for (const raw of [
      null,
      'job',
      [],
      { version: 2, at: 1, job: { shots: [{ url: '/a.png', kind: 'still' }] } },
      { version: 1, at: 1, job: { shots: [] } },
      { version: 1, at: 1 },
      { version: 1, at: 1, job: [] },
    ]) {
      assert.equal(normalizeFilmJobRecord(raw), null, JSON.stringify(raw));
    }
    // A shot it can't read is dropped; a missing time reads as 0.
    const odd = normalizeFilmJobRecord({
      version: 1,
      job: { shots: [{ url: '/a.png', kind: 'still', title: 'A' }, { kind: 'still' }] },
    });
    assert.equal(odd?.at, 0);
    assert.equal(odd?.job.shots.length, 1);
  });

  it('rebuilds as made, for the asker, and is not kept on the Cast a second time', () => {
    const record = filmJobRecord(episodeJob(8), 5);
    const again = filmJobToRebuild(record, { requestOrigin: 'http://127.0.0.1:47933', userId: null });
    assert.equal(again.keepAs, null);
    assert.equal(again.requestOrigin, 'http://127.0.0.1:47933');
    assert.equal(again.userId, null);
    assert.deepEqual(again.shots, record.job.shots);
    assert.equal(again.resolution, '1080p');
    assert.deepEqual(again.credits, record.job.credits);
  });

  it('sizes: a few kB for a short cut, well under a megabyte for a long episode', () => {
    const short = Buffer.byteLength(filmJobText(episodeJob(12), 1)!);
    const episode = Buffer.byteLength(filmJobText(episodeJob(342), 1)!);
    // Measured 2026-12-08: 4,254 B and 95,212 B.
    assert.ok(short < 16_000, String(short));
    assert.ok(episode < 400_000, String(episode));
  });
});
