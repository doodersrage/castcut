import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsForGalleryEntry } from '../checks/findings';
import { takeCheckMisses } from '../day/episode-run';
import { mergeGalleryPlayChecks } from '../gallery/comfyui-gallery';
import { galleryNeedsLookReasons } from '../gallery/needs-look';
import { inSpokenLanguage } from '../day/dub';
import { conversationClipPrompt, talkingClipPrompt } from '../video/ltx25-renderer';
import { singleLineSaidTwice } from '../audio/line-fit';
import { clipLineToHear, clipSpeechMiss } from './speech-check';

const talking = (prompt: string, over = {}) => ({
  prompt,
  derivedKind: 'i2v' as const,
  queueParams: { videoSpeech: 'on' as const },
  ...over,
});

describe('the line a landed clip should say', () => {
  it("is the one in a talking clip's prompt, in every tone", () => {
    for (const tone of [undefined, 'whisper', 'angry', 'singsong'] as const) {
      const prompt = talkingClipPrompt({ line: 'Did you hear that?', tone });
      assert.equal(clipLineToHear(talking(prompt)), 'Did you hear that?');
    }
  });

  it('has a word spelled as it sounds put back', () => {
    const prompt = talkingClipPrompt({ line: "Where is Shiv-awn's coat?" });
    assert.equal(
      clipLineToHear(talking(prompt), [{ word: 'Siobhan', sayAs: 'Shiv-awn' }]),
      "Where is Siobhan's coat?"
    );
  });

  it('is none for what cannot be checked', () => {
    const prompt = talkingClipPrompt({ line: 'Hello there.' });
    for (const entry of [
      talking(prompt, { queueParams: {} }),
      talking(prompt, { queueParams: undefined }),
      talking(prompt, { derivedKind: 'extend' as const }),
      talking(prompt, { derivedKind: undefined }),
      talking('She walks to the window.'),
      talking(inSpokenLanguage(prompt, 'Spanish')),
      talking(talkingClipPrompt({ line: 'どこ？' })),
      talking(conversationClipPrompt({ line: 'Ready?', reply: 'Always.' })),
    ]) {
      assert.equal(clipLineToHear(entry), null, JSON.stringify(entry).slice(0, 120));
    }
  });
});

describe('what the hearing says', () => {
  it('a wrong clip says why; a right one clears it; an unheard one changes nothing', () => {
    assert.equal(clipSpeechMiss({ heard: true, wrong: false, transcript: 'What?' }), '');
    assert.equal(clipSpeechMiss({ heard: false, wrong: false }), undefined);
    assert.equal(clipSpeechMiss(null), undefined);
    assert.equal(clipSpeechMiss({ heard: true, wrong: true, transcript: ' ' }), 'may not say its line');
    assert.equal(
      clipSpeechMiss({ heard: true, wrong: true, transcript: "Hi, I'm Nora. What?" }),
      "may say “Hi, I'm Nora. What?” instead of its line alone"
    );
  });

  it('a one-word line said twice is told by its sound, not by the words Whisper loops on', () => {
    // Live 2026-12-01: "What?" at 1.8 s and 4.3 s; Whisper wrote "what" over 200 times.
    const bursts = [
      { startSec: 1.8, endSec: 2.1 },
      { startSec: 4.3, endSec: 4.6 },
    ];
    assert.equal(singleLineSaidTwice(bursts, 'What?'), true);
    assert.equal(
      clipSpeechMiss({ heard: true, wrong: true, transcript: 'What, '.repeat(200), lineEndSec: 2.1 }),
      'may say its line again, or something more after it'
    );
  });
});

describe('the speech warning', () => {
  const clipSpeechMissed = 'may say its line again, or something more after it';
  const checked = mergeGalleryPlayChecks({ clipSilent: false, at: 1 }, { clipSpeechMiss: clipSpeechMissed });

  it('shows in Needs a look and Findings, and goes when a later hearing is right', () => {
    assert.deepEqual(galleryNeedsLookReasons({ playChecks: checked }), [clipSpeechMissed]);
    assert.deepEqual(galleryNeedsLookReasons({ derivedKind: 'film', playChecks: checked }), []);
    const [finding] = findingsForGalleryEntry({ promptId: 'p1', playChecks: checked }, {});
    assert.equal(finding?.id, 'p1:clip-speech');
    assert.equal(finding?.severity, 'warns');
    // Other checks keep it; an empty one clears it.
    assert.equal(mergeGalleryPlayChecks(checked, { clipSilent: false }).clipSpeechMiss, clipSpeechMissed);
    assert.equal(mergeGalleryPlayChecks(checked, { clipSpeechMiss: '' }).clipSpeechMiss, undefined);
  });

  it('never makes a run try again, nor trims the clip in Cut', () => {
    assert.deepEqual(takeCheckMisses(checked), []);
    assert.equal(checked.clipLineEnd, undefined);
  });
});
