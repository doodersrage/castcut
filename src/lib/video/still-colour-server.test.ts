/**
 * A film's inputs read once (still-colour-server.ts): which stills skip the colour read, a
 * profiled picture converted to sRGB first, and a read remembered by the file's bytes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const dir = mkdtempSync(path.join(tmpdir(), 'castcut-still-colour-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const patch = (rgb: [number, number, number]) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } });

describe('a film’s inputs, read once', () => {
  it('a PNG with no profile or colour chunks (an app render) is sRGB: no read', async () => {
    const { isPlainSrgbPng, pngColourChunks, prepareInput } = await import('./still-colour-server');
    const plain = await patch([200, 60, 40]).png().toBuffer();
    assert.deepEqual([...pngColourChunks(plain)!], []);
    assert.equal(isPlainSrgbPng(plain), true);
    const prepared = await prepareInput({ file: path.join(dir, 'a.png'), bytes: plain, kind: 'still', workDir: dir });
    assert.deepEqual(prepared.colour, { matrix: 'rgb', range: 'pc' });
    assert.equal(prepared.file, path.join(dir, 'a.png'));
  });

  it('a picture carrying a profile is not plain: it is converted to sRGB from its profile', async () => {
    const { isPlainSrgbPng, pngColourChunks, prepareInput } = await import('./still-colour-server');
    const p3 = await patch([200, 60, 40]).withIccProfile('p3').png().toBuffer();
    assert.ok(pngColourChunks(p3)!.has('iCCP'));
    assert.equal(isPlainSrgbPng(p3), false);
    // Its stored numbers are P3's, not the colour it shows.
    const stored = await sharp(p3).keepIccProfile().raw().toBuffer();
    assert.notDeepEqual([...stored.subarray(0, 3)], [200, 60, 40]);
    const prepared = await prepareInput({ file: path.join(dir, 'p3.png'), bytes: p3, kind: 'still', workDir: dir });
    assert.notEqual(prepared.file, path.join(dir, 'p3.png'));
    assert.deepEqual(prepared.colour, { matrix: 'rgb', range: 'pc' });
    const copy = readFileSync(prepared.file);
    const meta = await sharp(copy).metadata();
    assert.equal(meta.icc, undefined, 'the copy is plain sRGB');
    assert.equal(meta.depth, 'ushort', 'kept at 16 bits');
    assert.deepEqual([...(await sharp(copy).toColourspace('srgb').raw().toBuffer()).subarray(0, 3)], [200, 60, 40]);
  });

  it('a JPEG with no profile, and any clip, are read (nothing assumed); a read is remembered', async () => {
    const { prepareInput, rememberColour } = await import('./still-colour-server');
    const jpeg = await patch([10, 20, 30]).jpeg().toBuffer();
    const first = await prepareInput({ file: path.join(dir, 'b.jpg'), bytes: jpeg, kind: 'still', workDir: dir });
    assert.equal(first.colour, null);
    rememberColour(first.key, { matrix: 'bt601', range: 'pc' });
    // The same bytes again (the Match-shots pass, a long film's next piece): no second read.
    const again = await prepareInput({ file: path.join(dir, 'b2.jpg'), bytes: jpeg, kind: 'still', workDir: dir });
    assert.deepEqual(again.colour, { matrix: 'bt601', range: 'pc' });
    const clip = await prepareInput({ file: path.join(dir, 'c.mp4'), bytes: Buffer.from('not-yet-read'), kind: 'clip', workDir: dir });
    assert.equal(clip.colour, null);
  });

  it('a file that is not a PNG has no PNG chunks', async () => {
    const { pngColourChunks } = await import('./still-colour-server');
    assert.equal(pngColourChunks(Buffer.from('GIF89a')), null);
  });
});
