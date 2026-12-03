/**
 * Unit tests for the Play step machine (graph, gates, derive, resume, stall).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildPlaySoftAdvance,
  canEnterPlayStep,
  deriveDayPhase,
  derivePlayProgress,
  PLAY_CAMPAIGN_STEPS,
  PLAY_DAY_PHASES,
  resolvePlayStall,
  resolvePlayStepHref,
  resumePlayAction,
} from './step-machine';

describe('play-step-machine day length', () => {
  it('treats a short Day as complete at its own slot count', () => {
    const base = { completedClips: 0, firstFilmDone: false, filmNeedsCast: false as const };
    // Two of four stills is still mid-queue...
    assert.equal(deriveDayPhase({ ...base, completedStills: 2 }), 'queue');
    // ...but a two-slot Day is ready to animate/cut at two.
    assert.equal(deriveDayPhase({ ...base, completedStills: 2, slotCount: 2 }), 'animate');
    assert.equal(
      deriveDayPhase({ ...base, completedStills: 2, completedClips: 2, slotCount: 2 }),
      'cut'
    );
    // A nonsense slot count falls back to at least one still.
    assert.equal(deriveDayPhase({ ...base, completedStills: 1, slotCount: 0 }), 'animate');
  });

  it('labels resume with the actual slot count', () => {
    const artifacts = {
      campaign: { characterId: 'c1', stepIndex: 3 },
      funnel: { firstPlayCampaign: 1 },
      completedClips: 0,
    };
    assert.equal(
      resumePlayAction({ ...artifacts, completedStills: 2 }).label,
      'Finish the short · 2 of 4'
    );
    assert.equal(
      resumePlayAction({ ...artifacts, completedStills: 2, slotCount: 3 }).label,
      'Finish the short · 2 of 3'
    );
    assert.equal(
      resumePlayAction({ ...artifacts, completedStills: 2, completedClips: 2, slotCount: 2 }).label,
      'Cut film · 2 of 2'
    );
  });
});

describe('play-step-machine', () => {
  it('defines a linear graph with Story optional', () => {
    assert.equal(PLAY_CAMPAIGN_STEPS.length, 5);
    assert.equal(PLAY_CAMPAIGN_STEPS[3]?.next, 'roleplay');
    assert.equal(PLAY_CAMPAIGN_STEPS[4]?.optional, true);
    assert.equal(PLAY_DAY_PHASES.length, 4);
  });

  it('resolves step hrefs through the campaign graph', () => {
    assert.equal(resolvePlayStepHref('day'), '/day');
    assert.equal(resolvePlayStepHref('day', 'c1'), '/day?character=c1');
    // Cut is its own page (cut-room.ts).
    assert.equal(resolvePlayStepHref('cut', 'c1'), '/cut?character=c1');
    assert.equal(resolvePlayStepHref('animate', 'c1'), '/day?character=c1');
    assert.equal(resolvePlayStepHref('character'), '/characters');
    assert.equal(resolvePlayStepHref('fitting', 'c1'), '/fitting?character=c1');
    const withPack = resolvePlayStepHref('fitting', 'c1', {
      version: 1,
      source: 'moodboard',
      characterId: 'c1',
      wardrobeId: 'kit-linen',
      vibePrompt: 'soft morning light',
      savedAt: 1,
    });
    assert.match(withPack, /from=look/);
    assert.match(withPack, /wardrobe=kit-linen/);
  });

  it('locks Story until first film cut', () => {
    assert.equal(canEnterPlayStep('roleplay', {}).ok, false);
    assert.equal(
      canEnterPlayStep('roleplay', { metrics: { version: 1, firstFilmCutAt: Date.now() } }).ok,
      true
    );
    assert.equal(canEnterPlayStep('day', { campaign: { characterId: 'c1', stepIndex: 2 } }).ok, true);
  });

  it('derives progress from look pack ahead of stale stepIndex', () => {
    const progress = derivePlayProgress({
      campaign: { characterId: 'c1', stepIndex: 1 },
      lookPack: {
        version: 1,
        source: 'moodboard',
        characterId: 'c1',
        vibePrompt: 'vibe',
        savedAt: 1,
      },
    });
    // Outfit is optional: a look goes straight to Day.
    assert.equal(progress.resumeStepId, 'day');
    assert.equal(progress.effectiveStepIndex, 3);
  });

  it('derives Day micro-phases from stills and clips', () => {
    assert.equal(
      deriveDayPhase({
        completedStills: 0,
        completedClips: 0,
        firstFilmDone: false,
      }),
      'queue'
    );
    assert.equal(
      deriveDayPhase({
        completedStills: 4,
        completedClips: 1,
        firstFilmDone: false,
      }),
      'animate'
    );
    assert.equal(
      deriveDayPhase({
        completedStills: 4,
        completedClips: 4,
        firstFilmDone: false,
      }),
      'cut'
    );
    assert.equal(
      deriveDayPhase({
        completedStills: 4,
        completedClips: 4,
        firstFilmDone: true,
        saves: 0,
        campaignCompleted: true,
      }),
      'save'
    );
  });

  it('resume action goes to Day when look pack exists on Look step', () => {
    const resume = resumePlayAction({
      campaign: { characterId: 'c1', stepIndex: 1 },
      lookPack: {
        version: 1,
        source: 'moodboard',
        characterId: 'c1',
        wardrobeId: 'kit-a',
        vibePrompt: 'vibe',
        savedAt: 1,
      },
      completedStills: 0,
      completedClips: 0,
    });
    assert.equal(resume.label, 'Continue to Short');
    assert.match(resume.href, /\/day\?.*wardrobe=kit-a/);
  });

  it('resume action surfaces Animate when stills beat clips', () => {
    const resume = resumePlayAction({
      campaign: { characterId: 'c1', stepIndex: 3 },
      completedStills: 4,
      completedClips: 1,
    });
    assert.match(resume.label, /Animate/i);
    assert.match(resume.href, /day/);
  });

  it('stalls on cut after Keep, else on derived step', () => {
    assert.equal(resolvePlayStall({}), null);
    const cutStall = resolvePlayStall({
      metrics: { version: 1, firstPlayCampaignAt: Date.now() - 60_000 },
      funnel: { keepTryOn: 2, firstFilmCut: 0 },
      completedStills: 0,
    });
    assert.equal(cutStall?.stepId, 'cut');

    const moodboardStall = resolvePlayStall({
      metrics: { version: 1, firstPlayCampaignAt: Date.now() - 60_000 },
      funnel: { firstPlayCampaign: 1, campaignMaxStep: 2 },
      completedStills: 0,
    });
    assert.equal(moodboardStall?.stepId, 'moodboard');
  });

  it('builds soft-advance specs for Outfit and Watch', () => {
    const outfit = buildPlaySoftAdvance('fitting', { characterId: 'c1' });
    assert.equal(outfit.label, 'Outfit');
    assert.match(outfit.href, /fitting/);
    const watch = buildPlaySoftAdvance('watch', { characterId: 'c1' });
    assert.equal(watch.label, 'Watch');
    assert.match(watch.href, /media=films/);
  });
});
