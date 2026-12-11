import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeStoryScriptLink, storyScriptLinkFor } from './script-link';
import {
  applyRoleplayLibrarySession,
  branchRoleplayStory,
  normalizeRoleplayLibrarySnapshot,
  startNewRoleplaySession,
} from './roleplay-library';
import type { RoleplayToolCache } from '../play/settings';

const link = { castId: 'cast-a', scriptId: 'script-1', beats: ['b1@1', 'b2@2'], takenAt: 5 };

describe('normalizeStoryScriptLink', () => {
  it('reads a link back', () => {
    assert.deepEqual(normalizeStoryScriptLink(link), link);
  });

  it('drops what it can’t read, and reads nothing as none', () => {
    assert.equal(normalizeStoryScriptLink(undefined), undefined);
    assert.equal(normalizeStoryScriptLink('script-1'), undefined);
    assert.equal(normalizeStoryScriptLink([link]), undefined);
    assert.equal(normalizeStoryScriptLink({ castId: 'cast-a' }), undefined);
    assert.equal(normalizeStoryScriptLink({ scriptId: 'script-1', castId: '  ' }), undefined);
    assert.deepEqual(
      normalizeStoryScriptLink({
        castId: ' cast-a ',
        scriptId: 'script-1',
        beats: ['b1@1', 7, '', 'b1@1', 'b2@2'],
        takenAt: 'yesterday',
      }),
      { castId: 'cast-a', scriptId: 'script-1', beats: ['b1@1', 'b2@2'], takenAt: 0 }
    );
  });
});

describe('storyScriptLinkFor', () => {
  it('is the reel’s link while a scene it took is still in the reel', () => {
    assert.deepEqual(
      storyScriptLinkFor(link, [
        { id: 'b2', at: 2 },
        { id: 'b3', at: 3 },
      ]),
      link
    );
  });

  it('is none for a reel started over or another story', () => {
    assert.equal(storyScriptLinkFor(link, []), undefined);
    assert.equal(storyScriptLinkFor(link, [{ id: 'b1', at: 99 }]), undefined);
    assert.equal(storyScriptLinkFor(undefined, [{ id: 'b1', at: 1 }]), undefined);
  });
});

const oldSave = {
  personaId: 'raccoon-pirate',
  characterName: 'Alex Quill',
  tone: 'noir',
  content: 'pg13',
  bio: { name: 'Alex Quill', look: 'a raccoon in a rain coat', personality: 'dry and loyal' },
  story: [{ id: 'b1', at: 1, title: 'First look', blurb: 'Portrait.' }],
  activeSessionId: 'roleplay-a',
};

describe('a saved story and its link', () => {
  it('an old save, with no link, reads as it did: no link added, nothing else changed', () => {
    const read = normalizeRoleplayLibrarySnapshot(oldSave);
    assert.ok(read);
    assert.equal('scriptLink' in read, false);
    // The same save with a link reads the same, but for the link.
    const withLink = normalizeRoleplayLibrarySnapshot({ ...oldSave, scriptLink: link });
    assert.ok(withLink);
    const { scriptLink, ...rest } = withLink;
    assert.deepEqual(rest, read);
    assert.deepEqual(scriptLink, link);
  });

  it('a link it can’t read is dropped, the story kept', () => {
    const read = normalizeRoleplayLibrarySnapshot({ ...oldSave, scriptLink: { castId: 3 } });
    assert.ok(read);
    assert.equal('scriptLink' in read, false);
    assert.equal(read.story?.length, 1);
  });

  it('opening a story from the library takes its own link, or none', () => {
    const opened = applyRoleplayLibrarySession({
      id: 'roleplay-a',
      createdAt: 1,
      updatedAt: 1,
      title: 'Alex Quill',
      beatCount: 1,
      snapshot: oldSave as RoleplayToolCache,
    });
    // Present and unset, so the settings' shallow merge clears a link the story open had.
    assert.equal('scriptLink' in opened, true);
    assert.equal(opened.scriptLink, undefined);
    const linked = applyRoleplayLibrarySession({
      id: 'roleplay-a',
      createdAt: 1,
      updatedAt: 1,
      title: 'Alex Quill',
      beatCount: 1,
      snapshot: { ...(oldSave as RoleplayToolCache), scriptLink: link },
    });
    assert.deepEqual(linked.scriptLink, link);
  });

  it('a new story leaves the link behind', () => {
    const current = { ...(oldSave as RoleplayToolCache), scriptLink: link };
    const fresh = startNewRoleplaySession(current);
    assert.equal('scriptLink' in fresh, true);
    assert.equal(fresh.scriptLink, undefined);
  });
});

describe('branching a linked story', () => {
  it('the branch is a new story, with no link', () => {
    const storage = new Map<string, string>();
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
          removeItem: (key: string) => storage.delete(key),
        },
        dispatchEvent: () => true,
      },
    });
    try {
      const branched = branchRoleplayStory(
        { ...(oldSave as RoleplayToolCache), scriptLink: link },
        0
      );
      assert.ok(branched);
      assert.equal('scriptLink' in branched.next, true);
      assert.equal(branched.next.scriptLink, undefined);
    } finally {
      if (originalWindow === undefined) {
        // @ts-expect-error test cleanup
        delete globalThis.window;
      } else {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      }
    }
  });
});
