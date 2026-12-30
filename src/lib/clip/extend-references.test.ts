import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  EXTEND_OTHER_VOICE,
  extendClipGalleryChecks,
  extendDoneNoticeBody,
  extendLinesHeardWrongNote,
  extendWithoutFaceNote,
  extendReferenceDropNote,
  extendReferenceMiss,
  extendReferenceReport,
  gatherH3References,
  referenceDropDetail,
} from './extend-references';
import { mergeGalleryPlayChecks, takeCheckKindsRan } from '../gallery/play-checks';
import { galleryNeedsLookReasons } from '../gallery/needs-look';

const FACE = { url: '/face.png', shows: 'her face' };
const PLATE = {
  url: '/plate.png',
  shows: 'her face, hair, build and the clothes she is wearing',
};
const LOOK = 'Her face as in <Picture 2>. Her clothes are exactly as in <Picture 3>.';

function deps(over: {
  state?: 'ready' | 'missing' | Error;
  fetchFails?: Record<string, Error>;
  uploadFails?: Record<string, Error>;
}) {
  const uploads: Array<{ name: string; mimeType: string }> = [];
  let lastUrl = '';
  return {
    uploads,
    deps: {
      modelState: async () => {
        if (over.state instanceof Error) throw over.state;
        return over.state ?? 'ready';
      },
      fetchBytes: async (url: string) => {
        const failure = over.fetchFails?.[url];
        if (failure) throw failure;
        lastUrl = url;
        return { buffer: new TextEncoder().encode(url), contentType: 'image/webp', readFrom: null };
      },
      upload: async ({ bytes }: { bytes: Uint8Array }, mimeType: string) => {
        const failure = over.uploadFails?.[lastUrl];
        if (failure) throw failure;
        const name = `uploaded${new TextDecoder().decode(bytes)}`;
        uploads.push({ name, mimeType });
        return { name };
      },
    },
  };
}

describe('gatherH3References', () => {
  it('sends every picture as before and drops none when all goes well', async () => {
    const { deps: d, uploads } = deps({});
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.deepEqual(got.pictures, [
      { image: 'uploaded/face.png', shows: 'her face' },
      { image: 'uploaded/plate.png', shows: PLATE.shows },
    ]);
    // Every picture kept: the look is word for word what it was.
    assert.equal(got.look, LOOK);
    assert.deepEqual(got.dropped, []);
    assert.equal(got.modelMissing, undefined);
    assert.deepEqual(uploads, [
      { name: 'uploaded/face.png', mimeType: 'image/webp' },
      { name: 'uploaded/plate.png', mimeType: 'image/webp' },
    ]);
    assert.deepEqual(extendReferenceReport(got), {});
  });

  it('names a picture that could not be fetched, keeps the others and renumbers the look', async () => {
    const { deps: d } = deps({
      fetchFails: { '/face.png': new Error('ComfyUI view returned HTTP 404') },
    });
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.deepEqual(got.pictures, [{ image: 'uploaded/plate.png', shows: PLATE.shows }]);
    assert.deepEqual(got.dropped, [{ shows: 'her face', why: 'fetch', detail: 'HTTP 404' }]);
    assert.equal(got.look, 'Her face as in <Picture 1>. Her clothes are exactly as in <Picture 2>.');
    assert.deepEqual(extendReferenceReport(got), {
      referenceDrops: ['the picture of her face couldn’t be fetched (HTTP 404)'],
    });
  });

  it('names a picture ComfyUI would not take', async () => {
    const { deps: d } = deps({
      uploadFails: { '/plate.png': new Error('ComfyUI upload did not return a filename.') },
    });
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.deepEqual(got.pictures, [{ image: 'uploaded/face.png', shows: 'her face' }]);
    assert.deepEqual(got.dropped, [
      { shows: PLATE.shows, why: 'upload', detail: 'ComfyUI upload did not return a filename' },
    ]);
  });

  it('names every picture, all dropped, when ComfyUI could not be asked for the model', async () => {
    const { deps: d, uploads } = deps({ state: new Error('fetch failed') });
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.deepEqual(got.pictures, []);
    assert.equal(got.modelMissing, undefined);
    assert.deepEqual(got.dropped, [
      { shows: 'her face', why: 'unasked', detail: 'fetch failed' },
      { shows: PLATE.shows, why: 'unasked', detail: 'fetch failed' },
    ]);
    assert.deepEqual(uploads, []);
    const report = extendReferenceReport(got);
    assert.equal(report.referenceDropsAll, true);
    assert.match(report.referenceDrops![0]!, /ComfyUI couldn’t be asked for the reference model/);
  });

  it('every picture failing reads as all dropped', async () => {
    const { deps: d } = deps({
      fetchFails: { '/face.png': new Error('HTTP 500'), '/plate.png': new Error('HTTP 500') },
    });
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.equal(extendReferenceReport(got).referenceDropsAll, true);
  });

  it('only notes a missing reference model, and tries no picture', async () => {
    const { deps: d, uploads } = deps({ state: 'missing' });
    const got = await gatherH3References({ references: [FACE, PLATE], look: LOOK }, d);
    assert.deepEqual(got, { pictures: [], dropped: [], modelMissing: true });
    assert.deepEqual(uploads, []);
    assert.deepEqual(extendReferenceReport(got), {});
  });

  it('sends at most four pictures', async () => {
    const { deps: d } = deps({});
    const many = [1, 2, 3, 4, 5].map(n => ({ url: `/p${n}.png`, shows: `picture ${n}` }));
    const got = await gatherH3References({ references: many }, d);
    assert.equal(got.pictures.length, 4);
    assert.deepEqual(got.dropped, []);
  });
});

describe('referenceDropDetail', () => {
  it('keeps an HTTP status, or a few words with no URL or path', () => {
    assert.equal(
      referenceDropDetail(new Error('GET http://127.0.0.1:8188/view?x=1 returned HTTP 502 oops')),
      'HTTP 502'
    );
    assert.equal(
      referenceDropDetail(new Error('ENOENT: no such file /home/someone/castcut/plate.png')),
      'ENOENT: no such file'
    );
    assert.equal(referenceDropDetail(new Error('x'.repeat(200)))!.length, 60);
    assert.equal(referenceDropDetail(null), undefined);
  });
});

describe('the notes a longer clip gives', () => {
  const some = { referenceDrops: ['the picture of her face couldn’t be fetched (HTTP 404)'] };
  const all = { ...some, referenceDropsAll: true };

  it('says nothing when every picture was sent, or on an old job', () => {
    assert.equal(extendReferenceDropNote({}), '');
    assert.equal(extendReferenceMiss({}), '');
    assert.equal(extendDoneNoticeBody({}), '');
    assert.equal(extendClipGalleryChecks({}), undefined);
    assert.equal(extendReferenceDropNote({ referenceDrops: 'junk' as never }), '');
  });

  it('toasts and notes some pictures dropped', () => {
    assert.equal(
      extendReferenceDropNote(some),
      'The longer clip’s parts were made without some of the Cast’s pictures — the picture of her face couldn’t be fetched (HTTP 404). They may not look like the Cast: make it again.'
    );
    assert.equal(extendDoneNoticeBody(some), extendReferenceDropNote(some));
    assert.deepEqual(extendClipGalleryChecks(some), {
      referenceMiss:
        'made without some of the Cast’s pictures — the picture of her face couldn’t be fetched (HTTP 404)',
    });
  });

  it('says what the parts fell back to when every picture was dropped', () => {
    assert.match(extendReferenceDropNote(all), /made from its own frames alone/);
    assert.match(extendReferenceMiss(all), /^made without the Cast’s pictures — /);
  });

  it('a missing reference model is one quiet line in the done notice, never a toast', () => {
    const job: { referenceDrops?: string[]; referenceModelMissing?: boolean } = {
      referenceModelMissing: true,
    };
    assert.equal(extendReferenceDropNote(job), '');
    assert.equal(extendClipGalleryChecks(job), undefined);
    assert.match(extendDoneNoticeBody(job), /no MiniMax-H3 reference model/);
  });

  it('keeps the keyframe checks beside the picture note', () => {
    const checks = extendClipGalleryChecks({ ...some, keyframeMisses: ['part 3: a new lamp'] });
    assert.equal(checks?.keyframeMiss, 'part 3: a new lamp');
    assert.match(checks?.referenceMiss ?? '', /her face/);
  });
});

describe('referenceMiss on a Gallery entry', () => {
  const miss = 'made without the Cast’s pictures — the picture of her face couldn’t be fetched';

  it('is kept, needs a look, and is not a check that ran', () => {
    const merged = mergeGalleryPlayChecks(undefined, { referenceMiss: miss }, 5);
    assert.equal(merged.referenceMiss, miss);
    assert.deepEqual(galleryNeedsLookReasons({ playChecks: merged }), [`its parts were ${miss}`]);
    assert.deepEqual(takeCheckKindsRan({ referenceMiss: miss }), []);
  });

  it('a later check, or an empty note, never clears it', () => {
    const merged = mergeGalleryPlayChecks({ at: 1, referenceMiss: miss }, { keyframeMiss: '' }, 5);
    assert.equal(merged.referenceMiss, miss);
    const empty = mergeGalleryPlayChecks({ at: 1, referenceMiss: miss }, { referenceMiss: '' }, 5);
    assert.equal(empty.referenceMiss, miss);
  });

  it('an entry saved before it reads as before', () => {
    const old = { at: 1, keyframeMiss: 'part 2: x' };
    assert.deepEqual(galleryNeedsLookReasons({ playChecks: old }), [
      "a part's keyframe failed its checks (part 2: x)",
    ]);
    assert.equal('referenceMiss' in mergeGalleryPlayChecks(old, { face: 0.6 }, 5), false);
  });
});

describe('a Make it 30 s part that never said its line (#240)', () => {
  it('a part in the other person’s voice is said as that, not by its words (#531 review)', () => {
    const lines = ['part 1: “hello”', `part 2: ${EXTEND_OTHER_VOICE}`];
    assert.equal(
      extendLinesHeardWrongNote(lines),
      'Part 1 still says something else: “hello” Part 2 may be in the other person’s voice. Check it before you use the clip.'
    );
    assert.equal(
      extendClipGalleryChecks({ linesHeardWrong: lines }, 5)?.clipSpeechMiss,
      'may say something else (part 1: “hello”); part 2 may be in the other person’s voice'
    );
  });
  it('is said in the notice and on the clip’s Gallery checks, never as a pass', async () => {
    const { extendLinesHeardWrongNote, extendClipGalleryChecks } = await import('./extend-references');
    assert.equal(extendLinesHeardWrongNote(undefined), '');
    assert.equal(extendLinesHeardWrongNote([]), '');
    assert.equal(
      extendLinesHeardWrongNote(['part 2: “is her face, hair. Sit with me.”']),
      'Part 2 still says something else: “is her face, hair. Sit with me.” Check it before you use the clip.'
    );
    const checks = extendClipGalleryChecks({ linesHeardWrong: ['part 2: “hello”'] }, 5);
    assert.equal(checks?.clipSpeechMiss, 'may say something else (part 2: “hello”)');
    // Nothing heard wrong: no speech check added.
    assert.equal(extendClipGalleryChecks({}, 5)?.clipSpeechMiss, undefined);
  });
});

describe('a Make it 30 s part that couldn’t be heard (#240 review)', () => {
  it('is said in the notice and on the clip’s Gallery checks, never as a pass', async () => {
    const { extendLinesHeardWrongNote, extendClipGalleryChecks } = await import('./extend-references');
    const unheard = ['part 3: couldn’t be heard — ComfyUI has no Whisper (transcribe) node'];
    assert.equal(
      extendLinesHeardWrongNote(undefined, unheard),
      'Part 3 couldn’t be heard — ComfyUI has no Whisper (transcribe) node. Check it before you use the clip.'
    );
    assert.equal(
      extendLinesHeardWrongNote(['part 2: “hello”'], unheard),
      'Part 2 still says something else: “hello” Part 3 couldn’t be heard — ComfyUI has no Whisper (transcribe) node. Check it before you use the clip.'
    );
    assert.equal(
      extendClipGalleryChecks({ linesUnheard: unheard }, 5)?.clipSpeechMiss,
      'couldn’t be heard in part 3 — ComfyUI has no Whisper (transcribe) node'
    );
    assert.equal(
      extendClipGalleryChecks({ linesHeardWrong: ['part 2: “hello”'], linesUnheard: unheard }, 5)
        ?.clipSpeechMiss,
      'may say something else (part 2: “hello”); couldn’t be heard in part 3 — ComfyUI has no Whisper (transcribe) node'
    );
  });
});

describe('the talking parts not in the kept voice, said (#418)', () => {
  it('names the missing nodes (update ComfyUI), the files (Get models), or both', async () => {
    const { extendVoiceFallbackNote } = await import('./extend-references');
    const said = 'The added parts speak in a voice MiniMax-H3 made up, not the kept voice: ';
    assert.equal(
      extendVoiceFallbackNote({ nodes: ['MiniMaxH3AddGuide'], files: [] }),
      `${said}this ComfyUI doesn’t have MiniMax-H3’s voice-reference node (MiniMaxH3AddGuide). Update ComfyUI, then make it longer again.`
    );
    assert.equal(
      extendVoiceFallbackNote({ nodes: [], files: ['a.safetensors', 'b.safetensors'] }),
      `${said}this ComfyUI doesn’t have MiniMax-H3’s reference model files (a.safetensors, b.safetensors). Get them under Settings → ComfyUI → Models → Get models, then make it longer again.`
    );
    assert.equal(
      extendVoiceFallbackNote({
        nodes: ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3AddGuide'],
        files: ['a.safetensors'],
      }),
      `${said}this ComfyUI doesn’t have MiniMax-H3’s voice-reference nodes (MiniMaxH3ReferenceToVideo, MiniMaxH3AddGuide) or its reference model files (a.safetensors). Update ComfyUI and get the files under Settings → ComfyUI → Models → Get models, then make it longer again.`
    );
    assert.equal(extendVoiceFallbackNote({ nodes: [], files: [] }), '');
  });

  it('the kept clip’s Gallery notes say it too, beside the engine its parts fell back to', async () => {
    const { extendGalleryQueueNotes } = await import('./extend-references');
    assert.deepEqual(extendGalleryQueueNotes({ voiceFallback: ' Made-up voice. ' }), [
      'Made-up voice.',
    ]);
    assert.deepEqual(
      extendGalleryQueueNotes({ engineFallback: 'On LTX-2.5.', voiceFallback: 'Made-up voice.' }),
      ['On LTX-2.5.', 'Made-up voice.']
    );
    assert.deepEqual(extendGalleryQueueNotes({ engineFallback: 'On LTX-2.5.' }), ['On LTX-2.5.']);
    assert.equal(extendGalleryQueueNotes({ voiceFallback: ' ' }), undefined);
  });

  it('both people speak: both voices made up', async () => {
    const { extendVoiceFallbackNote } = await import('./extend-references');
    assert.equal(
      extendVoiceFallbackNote({ nodes: ['MiniMaxH3AddGuide'], files: [] }, { partner: true }),
      'The added parts speak in voices MiniMax-H3 made up, not their kept voices: this ComfyUI doesn’t have MiniMax-H3’s voice-reference node (MiniMaxH3AddGuide). Update ComfyUI, then make it longer again.'
    );
  });
});

describe('extendWithoutFaceNote (#443)', () => {
  it('says which parts were made again without the face picture, and how many', () => {
    assert.equal(extendWithoutFaceNote([]), '');
    assert.equal(
      extendWithoutFaceNote([{ part: 2, lineRight: true }]),
      'Part 2 was made again without the face picture, so it says only its line. Check that the face still looks right.'
    );
    assert.equal(
      extendWithoutFaceNote([
        { part: 1, lineRight: true },
        { part: 3, lineRight: true },
        { part: 4, lineRight: true },
        { part: 5, lineRight: false },
      ]),
      '3 parts (1, 3 and 4) were made again without the face picture, so they say only their lines. Part 5 was made again without the face picture. Check that the face still looks right.'
    );
  });
});
