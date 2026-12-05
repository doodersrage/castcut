/**
 * A picture arriving for an engine (arrival-server.ts): upright, sRGB from its profile, personal
 * metadata out for a cloud engine, never silently — and untouched when there is nothing to do.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { adobeRgbProfile } from './icc-test-profiles';
import {
  arrivePicture,
  iccLooksUsable,
  profileName,
  stillPictureKind,
  uprightStill,
} from './arrival-server';
import { arrivalNote, readArrival, recordArrival } from './arrival-record-server';

const RED: [number, number, number] = [200, 60, 40];
const patch = (rgb = RED, width = 30, height = 10) =>
  sharp({ create: { width, height, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } });
const pixel = async (bytes: Buffer) => [...(await sharp(bytes).toColourspace('srgb').raw().toBuffer()).subarray(0, 3)];
const near = (a: number[], b: number[], within: number) =>
  a.every((v, i) => Math.abs(v - b[i]!) <= within);

/** A picture whose top-left quarter is marked, so a turn can be checked by where the mark is. */
async function marked(orientation: number): Promise<Buffer> {
  const raw = Buffer.alloc(40 * 20 * 3, 120);
  for (let y = 0; y < 10; y += 1) for (let x = 0; x < 20; x += 1) raw.set([250, 10, 10], (y * 40 + x) * 3);
  return sharp(raw, { raw: { width: 40, height: 20, channels: 3 } })
    .withMetadata({ orientation })
    .png()
    .toBuffer();
}

describe('pictures arriving for an engine', () => {
  for (const [name, profile, format] of [
    ['Display P3 JPEG', 'p3', 'jpeg'],
    ['Display P3 PNG', 'p3', 'png'],
  ] as const) {
    it(`a ${name} comes out in sRGB, converted from its profile`, async () => {
      const made = patch().withIccProfile(profile);
      const bytes = format === 'jpeg' ? await made.jpeg({ quality: 100 }).toBuffer() : await made.png().toBuffer();
      // Its stored numbers are not the colour it shows.
      assert.ok(!near([...(await sharp(bytes).keepIccProfile().raw().toBuffer()).subarray(0, 3)], RED, 3));
      const arrived = await arrivePicture(bytes);
      assert.equal(arrived.report.colourFrom, 'Display P3');
      assert.equal((await sharp(arrived.bytes).metadata()).icc, undefined, 'the copy is plain sRGB');
      assert.ok(near(await pixel(arrived.bytes), RED, 2), `${await pixel(arrived.bytes)}`);
    });
  }

  it('an Adobe RGB picture comes out in sRGB, converted from its profile', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'castcut-icc-')), 'adobe-rgb.icc');
    writeFileSync(file, adobeRgbProfile());
    const adobe = await patch().withIccProfile(file).jpeg({ quality: 100 }).toBuffer();
    assert.ok(!near([...(await sharp(adobe).keepIccProfile().raw().toBuffer()).subarray(0, 3)], RED, 3));
    const arrived = await arrivePicture(adobe);
    assert.equal(arrived.report.colourFrom, 'Adobe RGB (1998)');
    assert.ok(near(await pixel(arrived.bytes), RED, 2), `${await pixel(arrived.bytes)}`);
  });

  for (let orientation = 1; orientation <= 8; orientation += 1) {
    it(`orientation tag ${orientation}: upright, as a viewer shows it`, async () => {
      const bytes = await marked(orientation);
      const arrived = await arrivePicture(bytes);
      const want = await sharp(bytes).rotate().raw().toBuffer({ resolveWithObject: true });
      const got = await sharp(arrived.bytes).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([got.info.width, got.info.height], [want.info.width, want.info.height]);
      assert.ok(got.data.equals(want.data), 'same pixels as the picture turned by its tag');
      // No tag left to turn it again (an upright picture may keep its tag of 1).
      assert.ok([undefined, 1].includes((await sharp(arrived.bytes).metadata()).orientation));
      if (orientation === 1) {
        assert.equal(arrived.changed, false);
        assert.ok(arrived.bytes.equals(bytes));
      } else assert.equal(arrived.report.turnedUpright, orientation);
    });
  }

  it('a picture with no profile and nothing to turn passes through byte-identical (PNG, JPEG, WebP)', async () => {
    for (const bytes of [
      await patch().png().toBuffer(),
      await patch().jpeg().toBuffer(),
      await patch().webp().toBuffer(),
      // An sRGB profile changes nothing either.
      await patch().withIccProfile('srgb').jpeg().toBuffer(),
    ]) {
      for (const forCloud of [false, true]) {
        const arrived = await arrivePicture(bytes, { forCloud });
        assert.equal(arrived.changed, false);
        assert.ok(arrived.bytes.equals(bytes));
      }
    }
  });

  it('a cloud engine gets no location or other personal metadata; the pixels are untouched', async () => {
    const tagged = await patch()
      .withExifMerge({ IFD0: { Artist: 'Someone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
      .jpeg()
      .toBuffer();
    const local = await arrivePicture(tagged);
    assert.ok(local.bytes.equals(tagged), 'kept for a local engine');
    const cloud = await arrivePicture(tagged, { forCloud: true });
    assert.equal(cloud.report.metadataRemoved, true);
    assert.equal((await sharp(cloud.bytes).metadata()).exif, undefined);
    assert.ok(cloud.bytes.indexOf(Buffer.from('Someone')) < 0);
    assert.ok((await sharp(cloud.bytes).raw().toBuffer()).equals(await sharp(tagged).raw().toBuffer()));
  });

  it('a profile that can’t be converted: the picture as it came, and said', async () => {
    const good = await patch().withIccProfile('p3').jpeg().toBuffer();
    const at = good.indexOf(Buffer.from('ICC_PROFILE')) + 14;
    const broken = Buffer.from(good);
    for (let i = at + 132; i < at + 200; i += 1) broken[i] = 0xff;
    const arrived = await arrivePicture(broken);
    assert.ok(arrived.report.unconvertedProfile);
    assert.equal(arrived.changed, false);
    assert.ok(arrived.bytes.equals(broken));
    assert.equal(iccLooksUsable((await sharp(good).metadata()).icc!), true);
  });

  it('a HEIF / AVIF photo is saved as JPEG for the engines, and said', async () => {
    const avif = await patch().avif().toBuffer();
    assert.equal(stillPictureKind(avif), 'heif');
    const arrived = await arrivePicture(avif);
    assert.equal(arrived.report.formatFrom, 'HEIF');
    assert.equal(arrived.mimeType, 'image/jpeg');
    assert.equal((await sharp(arrived.bytes).metadata()).format, 'jpeg');
  });

  it('anything that is not a still picture (a clip, audio, a mask’s source) passes through', async () => {
    const notAPicture = Buffer.from('RIFF....WAVEfmt not a picture at all');
    const arrived = await arrivePicture(notAPicture);
    assert.equal(arrived.changed, false);
    assert.ok(arrived.bytes.equals(notAPicture));
  });

  it('upright only, for the server’s readers: turned, its profile left for the gate', async () => {
    const bytes = await patch(RED, 30, 10).withIccProfile('p3').withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const upright = await uprightStill(bytes);
    const meta = await sharp(upright).metadata();
    assert.deepEqual([meta.width, meta.height], [10, 30]);
    assert.ok(meta.icc, 'the profile kept');
    const plain = await patch().png().toBuffer();
    assert.equal(await uprightStill(plain), plain);
  });

  it('names profiles as people know them', async () => {
    const p3 = (await sharp(await patch().withIccProfile('p3').png().toBuffer()).metadata()).icc!;
    assert.equal(profileName(p3), 'Display P3');
  });

  it('a record keeps its first date, under both keys; the note says what was done and when', async () => {
    // Midday, so the day is the same in any time zone.
    const at = Date.UTC(2026, 11, 4, 12);
    await recordArrival(['original-key', 'working-key'], { colourFrom: 'Display P3' }, at);
    await recordArrival(['original-key'], { colourFrom: 'Display P3' }, at + 86_400_000);
    const record = await readArrival('working-key');
    assert.equal(record?.at, at);
    assert.match(arrivalNote(record), /Colour corrected from its Display P3 profile on 4 Dec 2026; new stills may look slightly more saturated than earlier takes\./);
    assert.equal(await recordArrival(['x'], { metadataRemoved: true }), null, 'metadata removal alone is not kept');
    assert.match(arrivalNote({ unconvertedProfile: 'Odd', at }), /couldn’t be converted/);
  });
});
