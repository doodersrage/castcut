import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsForGalleryEntry } from './findings';
import { CONTINUITY_RULE_LABELS } from './check-quality';
import { extendKeyframeMiss } from '../clip/extend';
import { mergeGalleryPlayChecks } from '../gallery/comfyui-gallery';
import { galleryNeedsLookReasons } from '../gallery/needs-look';

describe('continuity findings, one shape (M2 C1)', () => {
  it('reads every check a render carries as a finding with its evidence', () => {
    const findings = findingsForGalleryEntry(
      {
        promptId: 'p1',
        playChecks: {
          face: 0.412,
          faceMiss: true,
          pose: 0.3,
          poseMiss: true,
          marksMissing: 'rose tattoo on the left forearm',
          clipCutAt: 3.25,
          clipSilent: true,
          at: 1,
        },
        adultCheck: { state: 'withheld', cause: 'age', at: 1 },
        playerVerdict: { verdict: 'looks-wrong', at: 2 },
      },
      { imageUrl: '/api/gallery/media/p1' }
    );
    assert.deepEqual(
      findings.map(f => [f.id, f.severity]),
      [
        ['p1:adult-withheld', 'blocks'],
        ['p1:face-miss', 'warns'],
        ['p1:pose-miss', 'warns'],
        ['p1:marks-missing', 'warns'],
        ['p1:clip-cuts', 'warns'],
        ['p1:clip-silent', 'warns'],
        ['p1:looks-wrong', 'warns'],
      ]
    );
    const byRule = Object.fromEntries(findings.map(f => [f.rule, f]));
    assert.equal(byRule['face-miss']!.evidence, 'Face match 41%');
    assert.equal(byRule['pose-miss']!.evidence, 'Pose match 30%');
    assert.match(byRule['marks-missing']!.evidence, /rose tattoo/);
    assert.equal(byRule['clip-cuts']!.evidence, 'Cuts to another shot at 3.3 s');
    assert.equal(byRule['adult-withheld']!.evidence, 'Did not read as clearly adult');
    assert.ok(findings.every(f => f.evidenceUrl === '/api/gallery/media/p1' && f.suggestion));
  });

  it('says nothing about a render that passed, or one with no checks', () => {
    assert.deepEqual(
      findingsForGalleryEntry({
        promptId: 'ok',
        playChecks: { face: 0.8, pose: 0.9, at: 1 },
        adultCheck: { state: 'passed', at: 1 },
        playerVerdict: { verdict: 'kept', at: 1 },
      }),
      []
    );
    assert.deepEqual(findingsForGalleryEntry({ promptId: 'bare' }), []);
    assert.deepEqual(findingsForGalleryEntry({ promptId: '  ', playerVerdict: { verdict: 'looks-wrong', at: 1 } }), []);
  });

  it('keeps the same ids for the same render, so a decision can attach to them', () => {
    const entry = { promptId: 'p9', playChecks: { faceMiss: true, at: 1 } };
    assert.deepEqual(
      findingsForGalleryEntry(entry).map(f => f.id),
      findingsForGalleryEntry({ ...entry, playChecks: { faceMiss: true, face: 0.2, at: 5 } }).map(f => f.id)
    );
    // A bare-skin withhold says so.
    const bare = findingsForGalleryEntry({ promptId: 'p2', adultCheck: { state: 'withheld', cause: 'bare', at: 1 } });
    assert.equal(bare[0]!.evidence, 'Bare skin on a clothed still');
    assert.equal(findingsForGalleryEntry({ promptId: 'p3', playChecks: { faceMiss: true, at: 1 } })[0]!.evidence, 'Face match low');
  });

  // M6: an assembled film was clip-checked — a film of stills "cut midway" and "came out silent".
  it("an assembled film's own cuts and silence are not findings", () => {
    const checks = { clipCutAt: 8.9, clipSilent: true, at: 1 };
    assert.deepEqual(
      findingsForGalleryEntry({ promptId: 'film-1', derivedKind: 'film', playChecks: checks }),
      []
    );
    assert.equal(findingsForGalleryEntry({ promptId: 'clip-1', playChecks: checks }).length, 2);
  });

  // M7 T2: Auto-review's outfit, place and gesture verdicts, findings like the rest.
  it('reads the outfit, place and gesture verdicts as findings', () => {
    const findings = findingsForGalleryEntry({
      promptId: 'p2',
      playChecks: {
        pose: 0.31,
        poseMiss: true,
        gestureMiss: 'the cup is not at her mouth',
        outfitMiss: 'black top and jeans',
        placeMiss: 'a living room',
        at: 1,
      },
    });
    assert.deepEqual(
      findings.map(f => f.id),
      ['p2:pose-miss', 'p2:outfit-miss', 'p2:place-miss']
    );
    const byRule = Object.fromEntries(findings.map(f => [f.rule, f]));
    assert.equal(byRule['pose-miss']!.evidence, 'Pose match 31% · the cup is not at her mouth');
    assert.match(byRule['outfit-miss']!.evidence, /the still shows black top and jeans/);
    assert.match(byRule['place-miss']!.evidence, /the still shows a living room/);
    assert.ok(findings.every(f => f.severity === 'warns'));
    // A gesture word alone, with the pose passing, says nothing.
    assert.deepEqual(
      findingsForGalleryEntry({
        promptId: 'p3',
        playChecks: { pose: 0.8, gestureMiss: 'x', outfitMiss: '  ', at: 1 },
      }),
      []
    );
  });

  // M12 T3: a longer clip whose keyframe failed every draft — the least-bad one was used.
  it("reads a longer clip's failed keyframe as a finding, and a pass clears it", () => {
    const keyframeMiss = extendKeyframeMiss([
      'part 3: something put on or taken off',
      ' part 4: the place changed ',
      '',
    ]);
    assert.equal(keyframeMiss, 'part 3: something put on or taken off; part 4: the place changed');
    assert.equal(extendKeyframeMiss(undefined), '');
    const [finding] = findingsForGalleryEntry({
      promptId: 'extend-1',
      derivedKind: 'extend',
      playChecks: { keyframeMiss, at: 1 },
    });
    assert.equal(finding!.id, 'extend-1:keyframe-miss');
    assert.equal(finding!.severity, 'warns');
    assert.match(finding!.evidence, /part 3: something put on or taken off/);
    assert.equal(CONTINUITY_RULE_LABELS['keyframe-miss'], 'Longer clip: keyframe failed');
    assert.match(
      galleryNeedsLookReasons({ derivedKind: 'extend', playChecks: { keyframeMiss, at: 1 } })[0]!,
      /keyframe failed its checks/
    );
    const cleared = mergeGalleryPlayChecks({ keyframeMiss, at: 1 }, { keyframeMiss: '' });
    assert.equal(cleared.keyframeMiss, undefined);
  });
});

describe('a repeated line trimmed (#240, owner 2026-12-11)', () => {
  it('the take says so, with where Cut ends the clip', () => {
    const findings = findingsForGalleryEntry({
      promptId: 'p9',
      playChecks: { clipLineEnd: 2.25, at: 1 },
    } as never);
    const trimmed = findings.find(finding => finding.rule === 'clip-line-trimmed');
    assert.ok(trimmed, 'a finding for the trimmed line');
    assert.equal(trimmed!.severity, 'warns');
    assert.match(trimmed!.evidence, /^A repeated line was trimmed: Cut ends the clip at 2\.3 s$|^A repeated line was trimmed: Cut ends the clip at 2\.2 s$/);
    assert.equal(CONTINUITY_RULE_LABELS['clip-line-trimmed'], 'Repeated line trimmed');
  });
});
