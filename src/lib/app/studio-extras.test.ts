import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extrasForEmptyStartup,
  foldLegacyNamespacesIntoExtras,
  localStudioExtrasLooksEmpty,
  mergeStudioExtras,
  type StudioExtrasPayload,
} from './studio-extras';
import type { PlayCampaignState } from '../play/campaign';
import type { PlayMetrics } from '../play/metrics';

describe('studio-extras merge', () => {
  it('prefers the newer updatedAt snapshot', () => {
    const older: StudioExtrasPayload = {
      updatedAt: 100,
      avoidedTokens: ['old'],
      navFavorites: ['/old'],
    };
    const newer: StudioExtrasPayload = {
      updatedAt: 200,
      avoidedTokens: ['new'],
      navFavorites: ['/new'],
    };
    assert.deepEqual(mergeStudioExtras(older, newer).avoidedTokens, ['new']);
    assert.deepEqual(mergeStudioExtras(newer, older).avoidedTokens, ['new']);
  });

  it('keeps local on equal timestamps', () => {
    const local: StudioExtrasPayload = {
      updatedAt: 50,
      avoidedTokens: ['local'],
    };
    const server: StudioExtrasPayload = {
      updatedAt: 50,
      avoidedTokens: ['server'],
    };
    assert.deepEqual(mergeStudioExtras(local, server).avoidedTokens, ['local']);
  });

  it('folds legacy namespaces into missing extras fields', () => {
    const folded = foldLegacyNamespacesIntoExtras(
      { updatedAt: 1, avoidedTokens: [] },
      {
        avoidedTokens: ['blurry'],
        scheduledBatch: { enabled: true } as never,
        webhookSettings: { enabled: false } as never,
        promptProjects: [{ id: 'p1' }],
      }
    );
    assert.deepEqual(folded.avoidedTokens, ['blurry']);
    assert.equal((folded.scheduledBatch as { enabled?: boolean })?.enabled, true);
    assert.equal((folded.webhookSettings as { enabled?: boolean })?.enabled, false);
    assert.equal(folded.promptProjects?.length, 1);
  });

  it('carries gallery ELO through merge when the newer snapshot has it', () => {
    const older: StudioExtrasPayload = { updatedAt: 1, galleryElo: {} };
    const newer: StudioExtrasPayload = {
      updatedAt: 2,
      galleryElo: {
        g1: { groupId: 'g1', entries: [], winnerId: 'w1', updatedAt: 2 },
      },
    };
    assert.equal(mergeStudioExtras(older, newer).galleryElo?.g1?.winnerId, 'w1');
  });

  it('does not let an empty new browser overwrite server looks', () => {
    const local: StudioExtrasPayload = {
      updatedAt: 9_999,
      sessionRecipes: [],
      comfyWorkflowFiles: [],
    };
    const server: StudioExtrasPayload = {
      updatedAt: 1,
      sessionRecipes: [{ id: 'look-1', label: 'Look · qwen', savedAt: 1, shared: {} }] as never,
      comfyWorkflowFiles: [{ id: 'wf', name: 'portrait.json' }] as never,
    };
    assert.equal(localStudioExtrasLooksEmpty(local), true);
    assert.equal(localStudioExtrasLooksEmpty(server), false);
    const merged = mergeStudioExtras(local, server);
    assert.equal(merged.sessionRecipes?.length, 1);
    assert.equal(merged.comfyWorkflowFiles?.length, 1);
  });

  it('a Cast member imported before a reload, not yet on the server, survives the startup pull', () => {
    const cast = (id: string, updatedAt: number) =>
      ({ id, name: id.slice(5), version: 1, updatedAt }) as never;
    const server: StudioExtrasPayload = {
      updatedAt: 200,
      navFavorites: ['/scene'],
      characters: [cast('cast-mara', 100)],
      characterRemovedIds: [],
      characterRemovedAt: {},
    };
    const local: StudioExtrasPayload = {
      updatedAt: 150,
      navFavorites: ['/day'],
      characters: [cast('cast-lena', 300), cast('cast-mara', 100)],
      characterRemovedIds: [],
      characterRemovedAt: {},
    };
    const { apply, ownRecords } = extrasForEmptyStartup(local, server);
    assert.equal(ownRecords, true);
    assert.deepEqual(
      apply.characters?.map(entry => entry.id),
      ['cast-lena', 'cast-mara']
    );
    // Everything but the record lists is the server's, as before.
    assert.deepEqual(apply.navFavorites, ['/scene']);

    // One deleted on another device after this copy was made stays deleted.
    const deleted = extrasForEmptyStartup(local, {
      ...server,
      characterRemovedIds: ['cast-lena'],
      characterRemovedAt: { 'cast-lena': 400 },
    });
    assert.deepEqual(
      deleted.apply.characters?.map(entry => entry.id),
      ['cast-mara']
    );

    // A browser with nothing of its own takes the server's copy as it is.
    const fresh = extrasForEmptyStartup({ updatedAt: 1 }, server);
    assert.equal(fresh.ownRecords, false);
    assert.equal(fresh.apply, server);
  });

  it("Short's templates kept only in this browser survive its first pull, merged with the server's", () => {
    const tpl = (id: string, savedAt: number) => ({
      id,
      name: id,
      savedAt,
      slots: [{ id: 'morning', label: 'Morning' }],
    });
    const server = {
      updatedAt: 200,
      navFavorites: ['/scene'],
      dayTemplates: [tpl('from-phone', 2)],
    } as StudioExtrasPayload;
    // Otherwise empty (no Cast, recipes or workflows), so it would have taken the server's whole.
    const local = { updatedAt: 1, dayTemplates: [tpl('kept-here', 1)] } as StudioExtrasPayload;
    assert.equal(localStudioExtrasLooksEmpty(local), true);
    const { apply, ownRecords } = extrasForEmptyStartup(local, server);
    assert.equal(ownRecords, true);
    assert.deepEqual(
      ((apply as Record<string, unknown>).dayTemplates as Array<{ id: string }>)
        .map(entry => entry.id)
        .sort(),
      ['from-phone', 'kept-here']
    );
    assert.deepEqual(apply.navFavorites, ['/scene']);
    // A server from before templates synced (no list): the browser's own are kept to push up.
    const older = extrasForEmptyStartup(local, { updatedAt: 200 });
    assert.deepEqual(
      ((older.apply as Record<string, unknown>).dayTemplates as Array<{ id: string }>).map(
        entry => entry.id
      ),
      ['kept-here']
    );
    // With no templates of its own, a browser still takes the server's copy as it is.
    const fresh = extrasForEmptyStartup({ updatedAt: 1, dayTemplates: [] } as StudioExtrasPayload, server);
    assert.equal(fresh.apply, server);
  });

  it('carries play metrics and campaign state through merge', () => {
    const playMetrics: PlayMetrics = {
      version: 1,
      firstPlayCampaignAt: 100,
      firstFilmCutAt: 200,
    };
    const playCampaignState: PlayCampaignState = {
      version: 1,
      characterId: 'char-1',
      lookPackId: 'lp-1',
      stepIndex: 2,
      updatedAt: 300,
    };
    const local: StudioExtrasPayload = { updatedAt: 1 };
    const server: StudioExtrasPayload = {
      updatedAt: 2,
      playMetrics,
      playCampaignState,
    };
    const merged = mergeStudioExtras(local, server);
    assert.equal((merged.playMetrics as PlayMetrics | undefined)?.firstPlayCampaignAt, 100);
    assert.equal(
      (merged.playCampaignState as PlayCampaignState | undefined)?.lookPackId,
      'lp-1'
    );
  });

  it('feature sections add their fields to collect and read them back in apply', async () => {
    const { collectStudioExtras, applyStudioExtras, registerStudioExtrasSection } = await import(
      './studio-extras'
    );
    const applied: unknown[] = [];
    registerStudioExtrasSection('test-feature', {
      collect: () => ({ testFeatureField: 42 }),
      apply: payload => applied.push(payload.testFeatureField),
    });
    assert.equal(collectStudioExtras().testFeatureField, 42);
    applyStudioExtras({ updatedAt: 1, testFeatureField: 7 });
    assert.deepEqual(applied, [7]);
  });
});

describe('saved stories in the server copy', () => {
  it('merge story by story, newest copy of each', async () => {
    const { mergeRoleplayLibraries } = await import('./studio-extras');
    const merged = mergeRoleplayLibraries(
      [
        { id: 'nora', updatedAt: 5, title: 'Nora (phone)' },
        { id: 'tomas', updatedAt: 1, title: 'Tomas (old)' },
      ],
      [
        { id: 'tomas', updatedAt: 9, title: 'Tomas (desk)' },
        { id: 'sam', updatedAt: 3, title: 'Sam' },
      ]
    );
    assert.deepEqual(
      merged?.map(entry => entry.title),
      ['Tomas (desk)', 'Nora (phone)', 'Sam']
    );
    assert.equal(mergeRoleplayLibraries([], undefined), null);
  });
});
