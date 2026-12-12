import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  IDENTITY,
  colourMatrixSvgValues,
  colourStatsFromPixels,
  composeMatrices,
  filmPieceGradeMatrices,
  filmReferenceStats,
  isIdentityMatrix,
  lookMatrix,
  shotGradeMatrices,
  normalizeShotGrade,
  shotCorrectionMatrix,
  shotMatchMatrix,
  type ShotColourStats,
} from './cut-look';
import { longFormChunks } from './film-finish';

const apply = (m: readonly number[], rgb: [number, number, number]) =>
  [0, 1, 2].map(r => m[r * 4]! * rgb[0] + m[r * 4 + 1]! * rgb[1] + m[r * 4 + 2]! * rgb[2] + m[r * 4 + 3]!);

describe('cut look', () => {
  it('composes inner then outer', () => {
    const gain = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const lift = [1, 0, 0, 0.1, 0, 1, 0, 0, 0, 0, 1, 0];
    // gain first, then lift: 0.3 → 0.6 → 0.7
    assert.ok(Math.abs(apply(composeMatrices(lift, gain), [0.3, 0, 0])[0]! - 0.7) < 1e-9);
  });

  it('scales a look by strength; zero is as shot', () => {
    assert.ok(isIdentityMatrix(lookMatrix('warm', 0)));
    assert.ok(!isIdentityMatrix(lookMatrix('warm', 1)));
    const mono = lookMatrix('mono', 1);
    const out = apply(mono, [0.8, 0.2, 0.1]);
    assert.ok(Math.abs(out[0]! - out[1]!) < 1e-9 && Math.abs(out[1]! - out[2]!) < 1e-9);
  });

  it('measures a picture, ignoring the border and black / white pixels', () => {
    const w = 20;
    const h = 20;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) px.set([128, 64, 32, 255], i * 4);
    const stats = colourStatsFromPixels(px, w, h);
    assert.ok(stats);
    assert.ok(Math.abs(stats.mean[0] - 128 / 255) < 1e-6);
    assert.ok(stats.std[0] < 1e-6);
    assert.equal(colourStatsFromPixels(new Uint8ClampedArray(w * h * 4), w, h), null);
  });

  it('moves a shot most of the way toward the film, clamped', () => {
    const shot: ShotColourStats = { mean: [0.3, 0.3, 0.3], std: [0.1, 0.1, 0.1] };
    const ref: ShotColourStats = { mean: [0.5, 0.5, 0.5], std: [0.12, 0.12, 0.12] };
    const m = shotMatchMatrix(shot, ref);
    const moved = apply(m, [0.3, 0.3, 0.3])[0]!;
    assert.ok(moved > 0.3 && moved < 0.5, String(moved));
    assert.ok(isIdentityMatrix(shotMatchMatrix(null, ref)));
    // A huge spread gap is clamped, a huge mean gap capped at ±0.1.
    const wild = shotMatchMatrix({ mean: [0.05, 0.05, 0.05], std: [0.01, 0.01, 0.01] }, ref);
    assert.ok(wild[0]! <= 1.2 && wild[3]! <= 0.1);
  });

  it('takes the median shot as the film reference', () => {
    const s = (v: number): ShotColourStats => ({ mean: [v, v, v], std: [0.1, 0.1, 0.1] });
    assert.deepEqual(filmReferenceStats([s(0.2), s(0.5), s(0.9)])?.mean, [0.5, 0.5, 0.5]);
    assert.equal(filmReferenceStats([s(0.2), null]), null);
  });

  it('writes the matrix for the SVG preview', () => {
    assert.equal(colourMatrixSvgValues(IDENTITY), '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0');
  });

  it('grades each shot: match first, then the look', () => {
    const s = (v: number): ShotColourStats => ({ mean: [v, v, v], std: [0.1, 0.1, 0.1] });
    const grades = shotGradeMatrices({ stats: [s(0.3), s(0.5), s(0.7)], look: 'none', matchShots: true });
    assert.ok(isIdentityMatrix(grades[1]!));
    assert.ok(apply(grades[0]!, [0.3, 0.3, 0.3])[0]! > 0.3);
    assert.ok(apply(grades[2]!, [0.7, 0.7, 0.7])[0]! < 0.7);
    const off = shotGradeMatrices({ stats: [s(0.3), s(0.5)], look: 'none', matchShots: false });
    assert.ok(off.every(isIdentityMatrix));
  });

  it('a shot’s own correction: exposure, contrast, saturation, warmth', () => {
    assert.equal(normalizeShotGrade({ exposure: 0, contrast: 1 }), null);
    assert.deepEqual(normalizeShotGrade({ exposure: 3, saturation: -1, warmth: 'x' }), {
      exposure: 1,
      saturation: 0,
    });
    assert.ok(isIdentityMatrix(shotCorrectionMatrix(undefined)));
    const brighter = apply(shotCorrectionMatrix({ exposure: 1 }), [0.2, 0.2, 0.2]);
    assert.ok(Math.abs(brighter[0]! - 0.4) < 1e-6);
    const grey = apply(shotCorrectionMatrix({ saturation: 0 }), [0.8, 0.2, 0.2]);
    assert.ok(Math.abs(grey[0]! - grey[2]!) < 1e-6);
    const warm = apply(shotCorrectionMatrix({ warmth: 1 }), [0.5, 0.5, 0.5]);
    assert.ok(warm[0]! > 0.5 && warm[2]! < 0.5);
    const flat = apply(shotCorrectionMatrix({ contrast: 0.5 }), [0.9, 0.9, 0.9]);
    assert.ok(flat[0]! < 0.9 && flat[0]! > 0.5);
  });

  it('the hand grade sits between the shot match and the film look', () => {
    const s = (v: number) => ({ mean: [v, v, v] as [number, number, number], std: [0.2, 0.2, 0.2] as [number, number, number] });
    const [graded, plain] = shotGradeMatrices({
      stats: [s(0.5), s(0.5)],
      look: 'none',
      matchShots: false,
      grades: [{ exposure: 0.5 }, null],
    });
    assert.ok(!isIdentityMatrix(graded!));
    assert.ok(isIdentityMatrix(plain!));
  });

  it('matches every shot to a chosen one, which stays as shot', () => {
    const s = (v: number) => ({ mean: [v, v, v] as [number, number, number], std: [0.2, 0.2, 0.2] as [number, number, number] });
    const [dark, mid, bright] = shotGradeMatrices({
      stats: [s(0.3), s(0.5), s(0.7)],
      look: 'none',
      matchShots: true,
      matchTo: 2,
    });
    assert.ok(isIdentityMatrix(bright!));
    // Both others move up toward the bright one (not toward the middle).
    assert.ok(apply(dark!, [0.3, 0.3, 0.3])[0]! > 0.3);
    assert.ok(apply(mid!, [0.5, 0.5, 0.5])[0]! > 0.5);
  });

  it('matches a shot toward its own scene, not the film (the flagship, 2026-11-18)', () => {
    const s = (v: number) => ({ mean: [v, v, v] as [number, number, number], std: [0.2, 0.2, 0.2] as [number, number, number] });
    // A night scene (0.20, 0.24) among day scenes (0.6…): the film's middle would lift it.
    const stats = [s(0.6), s(0.62), s(0.58), s(0.2), s(0.24)];
    const byFilm = shotGradeMatrices({ stats, look: 'none', matchShots: true });
    const byScene = shotGradeMatrices({
      stats,
      look: 'none',
      matchShots: true,
      groups: ['day', 'day', 'day', 'night', 'night'],
    });
    const night = (m: number[][], i: number) => apply(m[i]!, [stats[i]!.mean[0], stats[i]!.mean[0], stats[i]!.mean[0]])[0]!;
    assert.ok(night(byFilm, 3) > 0.25, 'the film lifts the night shot');
    // Its own scene: the two night shots meet near their own middle, and stay night.
    assert.ok(night(byScene, 3) < 0.25 && night(byScene, 4) < 0.25);
    assert.ok(Math.abs(night(byScene, 3) - night(byScene, 4)) < Math.abs(0.2 - 0.24));
    // A shot with no scene still matches the film.
    const loose = shotGradeMatrices({ stats, look: 'none', matchShots: true, groups: ['day', 'day', 'day', undefined, 'night'] });
    assert.ok(night(loose, 3) > 0.25);
  });
});

describe('match shots in a long film', () => {
  // 70 shots: the first 30 warm and bright, the rest cool and dark; one script scene runs across
  // the first join (shots 25–34), and every shot is matched to shot 45.
  const stats: ShotColourStats[] = Array.from({ length: 70 }, (_, i) => {
    const warm = i < 30;
    const v = (i % 7) / 100;
    return warm
      ? { mean: [0.62 + v, 0.5, 0.38], std: [0.2, 0.18, 0.16 + v] }
      : { mean: [0.3, 0.36 + v, 0.48], std: [0.12 + v, 0.14, 0.17] };
  });
  const groups = stats.map((_, i) => (i >= 25 && i < 35 ? 'scene-3' : null));
  const film = { stats, groups, look: 'none' as const, matchShots: true };
  const chunks = longFormChunks(70);

  for (const matchTo of [null, 45]) {
    it(`each piece is graded as the monitor grades the whole film (matchTo ${matchTo})`, () => {
      const monitor = shotGradeMatrices({ ...film, matchTo });
      const pieces = chunks.flatMap(([start, end]) =>
        filmPieceGradeMatrices({ ...film, matchTo }, start, end)
      );
      assert.equal(pieces.length, 70);
      assert.deepEqual(pieces, monitor);
      // Both sides of every join, as the monitor has them.
      for (const [start] of chunks.slice(1)) {
        assert.deepEqual(pieces[start - 1], monitor[start - 1]);
        assert.deepEqual(pieces[start], monitor[start]);
      }
    });
  }

  it('grading each piece on its own shots (as before) moved the reference at the joins', () => {
    const monitor = shotGradeMatrices({ ...film, matchTo: 45 });
    const [start, end] = chunks[1]!;
    const alone = shotGradeMatrices({
      ...film,
      stats: stats.slice(start, end),
      groups: groups.slice(start, end),
      matchTo: 45, // a whole-film index, read inside the piece
    });
    assert.notDeepEqual(alone[0], monitor[start]);
  });

  // The piece cache (film-piece-cache.ts) keys a piece on its grade, so this is what decides
  // whether a recut can take an earlier piece from the cache.
  it("a later shot's new colour regrades an earlier piece only when it moves the film's reference", () => {
    // Every shot a different colour, so the reference (the median of each) is two shots' values.
    const spread: ShotColourStats[] = Array.from({ length: 70 }, (_, i) => ({
      mean: [0.2 + i / 200, 0.3 + i / 250, 0.25 + i / 300],
      std: [0.1 + i / 1000, 0.12 + i / 1000, 0.14 + i / 1000],
    }));
    const [firstStart, firstEnd] = chunks[0]!;
    const lastShot = chunks[chunks.length - 1]![0];
    const firstPiece = (all: ShotColourStats[]) =>
      filmPieceGradeMatrices({ ...film, stats: all }, firstStart, firstEnd);
    const withShot = (shot: ShotColourStats) => spread.map((s, i) => (i === lastShot ? shot : s));
    const own = spread[lastShot]!;

    // A small change that keeps the shot above every median: the first piece is graded as it was.
    const nudged = withShot({
      mean: [own.mean[0]! + 0.001, own.mean[1]! - 0.001, own.mean[2]!],
      std: [own.std[0]!, own.std[1]!, own.std[2]! + 0.001],
    });
    assert.deepEqual(filmReferenceStats(nudged), filmReferenceStats(spread));
    assert.deepEqual(firstPiece(nudged), firstPiece(spread));

    // The same shot made darker and flatter than the middle of the film: the reference moves, and
    // so does the first piece's grade, so its cached piece is rightly not used.
    const moved = withShot({ mean: [0.1, 0.1, 0.1], std: [0.05, 0.05, 0.05] });
    assert.notDeepEqual(filmReferenceStats(moved), filmReferenceStats(spread));
    assert.notDeepEqual(firstPiece(moved), firstPiece(spread));
  });
});
