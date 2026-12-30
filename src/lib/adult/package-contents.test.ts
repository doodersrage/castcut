/**
 * The page's Cut package, light and full: what it carries inside itself (a `data:` picture, clip or
 * sound, in the cut or in the short that travels with it) is judged by the server from its bytes,
 * as an item with an address is. Made-up data, no ComfyUI and no model.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { buildCutPackage } from '../film/cut-package-client';
import {
  comfyFiles,
  leavesBy,
  letGo,
  MODES,
  picture,
  pictureCheckAnswers,
  setUpExits,
  TAKE,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();

/** A real, short WAV (16-bit mono at 8 kHz), so it is told as a sound with ffmpeg or without. */
function wav(level: number): Buffer {
  const samples = 800;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(36 + samples * 2, 4);
  head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(16000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(samples * 2, 40);
  const sound = Buffer.alloc(samples * 2);
  for (let at = 0; at < samples; at += 1) sound.writeInt16LE((at % 40) * level, at * 2);
  return Buffer.concat([head, sound]);
}
const LINE = wav(100);
const MUSIC = wav(200);
const FREE = 'free.png';
const inline = (bytes: Uint8Array, type: string) =>
  `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

/** A free shot and the take, both checked, and a line recorded as made from the take. */
async function setUp(who: Who): Promise<{ still: string; line: string }> {
  comfyFiles.set(FREE, picture('free'));
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  const owner = who.userId ?? '';
  for (const filename of [FREE, TAKE]) {
    const file = { filename, subfolder: '', type: 'output' };
    recordComfyFileOwner(file, owner, 'output', { promptId: `job-${filename}` });
    await leavesBy(who, view(filename));
  }
  await pictureCheckAnswers();
  const hash = createHash('sha256').update(LINE).digest('hex').slice(0, 16);
  const file = { filename: `castcut-line-${hash}.wav`, subfolder: '', type: 'input' };
  comfyFiles.set(file.filename, LINE);
  recordComfyFileOwner(file, owner, 'upload');
  const { linkToolOutput } = await import('./tool-output-server');
  linkToolOutput(who.userId, { url: view(TAKE), bytes: comfyFiles.get(TAKE)!, readFrom: null }, [file]);
  return { still: inline(comfyFiles.get(TAKE)!, 'image/png'), line: inline(LINE, 'audio/wav') };
}

/** The page's requests, answered by the real routes; `ask` stands in for the server's answer. */
function pageOf(who: Who, ask?: (body: unknown) => Response): typeof fetch {
  return (async (address: string, init?: RequestInit) => {
    const headers = {
      ...(init?.headers as Record<string, string>),
      ...(who.cookie ? { cookie: who.cookie } : {}),
    };
    const request = new Request(`http://castcut.test${address}`, { ...init, headers });
    if (!address.startsWith('/api/adult-check/held')) {
      const { GET } = await import('../../app/api/comfyui/view/route');
      return GET(request as never);
    }
    if (ask) return ask(await request.json());
    const { POST } = await import('../../app/api/adult-check/held/route');
    return POST(request);
  }) as typeof fetch;
}

type Packed = { cut: object; short?: object };
const shots = [{ url: view(FREE) }];
const SPOTS: Record<string, (held: { still: string; line: string }) => Packed> = {
  'a shot': ({ still }) => ({ cut: { shots: [...shots, { url: still }] } }),
  'an overlay': ({ still }) => ({ cut: { shots: [{ ...shots[0], pipUrl: still }] } }),
  'the logo': ({ still }) => ({ cut: { shots, logoUrl: still } }),
  'the music': ({ line }) => ({ cut: { shots, audioBedUrl: line } }),
  'a poster': ({ still }) => ({ cut: { shots, poster: still } }),
  'a picture of the short': ({ still }) => ({
    cut: { shots },
    short: { script: { name: 'S' }, scenes: [], cast: [{ picture: { name: 'a.png', dataUrl: still } }] },
  }),
};

/** 'made', or why it wasn't. */
const packageOf = (who: Who, { cut, short }: Packed, full: boolean, ask?: (b: unknown) => Response) =>
  buildCutPackage({
    cut: cut as never,
    ...(short ? { short: short as never } : {}),
    name: 'n',
    full,
    fetcher: pageOf(who, ask),
    heldIndex: { size: 0, held: () => false } as never,
  }).then(
    () => 'made',
    (error: Error) => error.message
  );

for (const mode of MODES) {
  for (const full of [false, true]) {
    describe(`a ${full ? 'full' : 'light'} package (${mode})`, () => {
      for (const [spot, make] of Object.entries(SPOTS)) {
        for (const state of ['pending', 'withheld'] as const) {
          it(`${spot} inside it, ${state}: no package, and one once that passes`, async () => {
            const who = userOf(mode);
            const packed = make(await setUp(who));
            withholdTake(who, true, [TAKE], state);
            assert.match(await packageOf(who, packed, full), /^This package can't leave the app: 1 /);
            letGo(who);
            await packageOf(who, packed, full);
            await pictureCheckAnswers();
            assert.equal(await packageOf(who, packed, full), 'made', 'let go');
          });
        }
      }

      it('a picture its check refused, inside it: no package', async () => {
        const who = userOf(mode);
        const packed = SPOTS['a shot']!(await setUp(who));
        const { writeComfyFileCheck } = await import('../sqlite/comfy-file-owners');
        const sha256 = createHash('sha256').update(comfyFiles.get(TAKE)!).digest('hex');
        writeComfyFileCheck('f:made-up', sha256, 'withheld', 'made up');
        assert.match(await packageOf(who, packed, full), /^This package can't leave the app: 1 /);
      });

      it('no full answer about what is inside it: no package', async () => {
        const who = userOf(mode);
        await setUp(who);
        const packed = { cut: { shots: [], audioBedUrl: inline(MUSIC, 'audio/wav') } };
        for (const answer of [
          () => new Response('{}', { status: 503 }),
          () => Response.json({ held: [] }),
          () => new Response('not json'),
        ]) {
          assert.notEqual(await packageOf(who, packed, full, answer), 'made');
        }
      });

      it('guard: ordinary music and text that starts with “data:” inside it: made, with no check and no record', async () => {
        const who = userOf(mode);
        await setUp(who);
        const { getStudioDb } = await import('../sqlite/studio-db');
        const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
        const links = () =>
          JSON.stringify(
            getStudioDb().prepare('SELECT scope, json FROM kv WHERE key = ?').all(ADULT_LINKS_KEY)
          );
        const before = links();
        let checked = 0;
        await pictureCheckAnswers(() => {
          checked += 1;
          return false;
        });
        const music = inline(MUSIC, 'audio/wav');
        const packed = { cut: { shots, audioBedUrl: music, note: 'data: what she says' } };
        assert.equal(await packageOf(who, packed, full), 'made');
        assert.equal(checked, 0);
        assert.equal(links() === before, true);
      });
    });
  }
}
