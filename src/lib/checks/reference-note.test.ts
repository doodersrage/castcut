/**
 * A still's reference note (settings-parity C3): built the same from the page's check and from
 * the server's own, so a run's take carries the note the page's would.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { ReferenceVerdict } from './reference-check';
import { stillReferenceNote, type StillReferenceCheck } from './reference-note';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const verdict = (status: ReferenceVerdict['status'], message: string): ReferenceVerdict => ({
  status,
  issues: [],
  message,
});

describe('a still’s reference note', () => {
  it('mismatches joined for the card; a pass or an unknown says nothing', async () => {
    const asked: string[] = [];
    const check: StillReferenceCheck = async input => {
      asked.push(input.role);
      return input.role === 'face'
        ? verdict('mismatch', 'Image 1 is not a face crop.')
        : verdict('mismatch', 'The clothing picture shows a face.');
    };
    assert.equal(
      await stillReferenceNote(
        { face: { filename: 'a.png' }, clothing: { filename: 'b.png' }, subject: 'Mara' },
        check
      ),
      'Image 1 is not a face crop. The clothing picture shows a face.'
    );
    assert.deepEqual(asked, ['face', 'clothing']);
    assert.equal(
      await stillReferenceNote({ face: { filename: 'a.png' } }, async () => verdict('ok', 'fine')),
      undefined
    );
    assert.equal(
      await stillReferenceNote({ face: { filename: 'a.png' } }, async () =>
        verdict('unknown', 'The picture could not be checked.')
      ),
      undefined
    );
  });

  it('nothing to check: no check asked, no note', async () => {
    let asked = 0;
    const check: StillReferenceCheck = async () => {
      asked += 1;
      return verdict('mismatch', 'never');
    };
    assert.equal(await stillReferenceNote({ face: null, clothing: { filename: ' ' } }, check), undefined);
    assert.equal(asked, 0);
  });

  it('the page and a server run give the same note for the same pictures', async () => {
    const { checkStillReferences } = await import('./reference-check-client');
    const { checkReferenceOnServer } = await import('./reference-check-server');
    // A Cast plate sent as the face crop and as the clothing image: judged by its name on both
    // sides, before any request (no ComfyUI here).
    const input = {
      face: { filename: 'cast-plate-mara-1.png' },
      clothing: { filename: 'cast-plate-mara-2.png' },
      subject: 'Mara',
      comfyUrl: 'http://127.0.0.1:1',
    };
    const page = await checkStillReferences(input);
    const server = await stillReferenceNote(input, checkReferenceOnServer);
    assert.ok(page, 'the page notes it');
    assert.equal(server, page);
  });
});
