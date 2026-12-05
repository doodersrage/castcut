/**
 * Small ICC profiles built in code for tests (arrival-server.test.ts, e2e/picture-arrival.spec.ts):
 * sharp ships sRGB and Display P3 but not Adobe RGB. A v2 matrix/TRC profile: its colorants
 * (D50-adapted, as ICC wants), the D50 white point, one gamma curve, a description.
 */
const s15 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32BE(Math.round(value * 65536));
  return out;
};

function xyzTag(x: number, y: number, z: number): Buffer {
  return Buffer.concat([Buffer.from('XYZ \0\0\0\0', 'latin1'), s15(x), s15(y), s15(z)]);
}

function curveTag(gamma: number): Buffer {
  const out = Buffer.alloc(14);
  out.write('curv', 0, 'latin1');
  out.writeUInt32BE(1, 8);
  out.writeUInt16BE(Math.round(gamma * 256), 12);
  return out;
}

function descTag(text: string): Buffer {
  const ascii = Buffer.from(`${text}\0`, 'latin1');
  const head = Buffer.alloc(12);
  head.write('desc', 0, 'latin1');
  head.writeUInt32BE(ascii.length, 8);
  // Unicode and ScriptCode parts, empty (v2 textDescriptionType).
  return Buffer.concat([head, ascii, Buffer.alloc(4 + 4 + 2 + 1 + 67)]);
}

const pad4 = (b: Buffer) =>
  b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b;

/** A matrix/TRC RGB display profile. */
export function matrixProfile(input: {
  description: string;
  red: [number, number, number];
  green: [number, number, number];
  blue: [number, number, number];
  gamma: number;
}): Buffer {
  const tags: Array<[string, Buffer]> = [
    ['desc', descTag(input.description)],
    ['wtpt', xyzTag(0.9642, 1, 0.8249)],
    ['rXYZ', xyzTag(...input.red)],
    ['gXYZ', xyzTag(...input.green)],
    ['bXYZ', xyzTag(...input.blue)],
    ['rTRC', curveTag(input.gamma)],
    ['gTRC', curveTag(input.gamma)],
    ['bTRC', curveTag(input.gamma)],
    [
      'cprt',
      Buffer.concat([Buffer.from('text\0\0\0\0', 'latin1'), Buffer.from('test\0', 'latin1')]),
    ],
  ];
  const table = Buffer.alloc(4 + tags.length * 12);
  table.writeUInt32BE(tags.length, 0);
  let offset = 128 + table.length;
  const bodies: Buffer[] = [];
  tags.forEach(([sig, body], i) => {
    const padded = pad4(body);
    table.write(sig, 4 + i * 12, 'latin1');
    table.writeUInt32BE(offset, 8 + i * 12);
    table.writeUInt32BE(body.length, 12 + i * 12);
    bodies.push(padded);
    offset += padded.length;
  });
  const header = Buffer.alloc(128);
  header.writeUInt32BE(offset, 0);
  header.writeUInt32BE(0x02100000, 8); // version 2.1
  header.write('mntr', 12, 'latin1');
  header.write('RGB ', 16, 'latin1');
  header.write('XYZ ', 20, 'latin1');
  header.write('acsp', 36, 'latin1');
  // Rendering illuminant: D50.
  s15(0.9642).copy(header, 68);
  s15(1).copy(header, 72);
  s15(0.8249).copy(header, 76);
  return Buffer.concat([header, table, ...bodies]);
}

/** Adobe RGB (1998): its D50-adapted colorants and 563/256 gamma. */
export function adobeRgbProfile(): Buffer {
  return matrixProfile({
    description: 'Adobe RGB (1998)',
    red: [0.6097, 0.3111, 0.0195],
    green: [0.2053, 0.6257, 0.0609],
    blue: [0.1492, 0.0632, 0.7446],
    gamma: 563 / 256,
  });
}
