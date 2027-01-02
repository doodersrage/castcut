/**
 * Round 111: PlayCampaignShareLookPackSection "Copy share link" sets shareCopyStatus when
 * copyPortableLookPackShareLink rejects instead of failing silently.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { isValidElement, type ReactNode } from 'react';

let copyError: Error | null = null;
mock.module('@/lib/look/pack', {
  namedExports: {
    copyPortableLookPackShareLink: async () => {
      if (copyError) throw copyError;
      return { ok: true, tooLarge: false };
    },
    downloadLookPackFile: () => undefined,
    parseLookPackFile: async () => null,
    saveLookPack: () => undefined,
  },
});

mock.module('@/lib/play/cast', {
  namedExports: {
    addCharacterLookPack: () => undefined,
    lookPacksOf: () => [],
    getCharacterLookPack: () => undefined,
  },
});

mock.module('@/lib/look/pack-new-cast', {
  namedExports: {
    lookPackCastName: () => 'Bea',
    newCastForLookPack: () => ({}),
  },
});

type AnyProps = {
  children?: ReactNode;
  onClick?: () => void;
  'data-testid'?: string;
};

function findByTestId(node: ReactNode, testId: string): AnyProps | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<AnyProps>(node)) return null;
  if (node.props['data-testid'] === testId) return node.props;
  return findByTestId(node.props.children, testId);
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  copyError = null;
});

describe('PlayCampaignShareLookPackSection copy share link rejection', () => {
  it('calls setShareCopyStatus with the error when copyPortableLookPackShareLink rejects', async () => {
    const { default: PlayCampaignShareLookPackSection } =
      await import('./PlayCampaignShareLookPackSection');
    const messages: Array<string | null> = [];
    const tree = PlayCampaignShareLookPackSection({
      lookPackFileRef: { current: null },
      character: { id: 'c1', name: 'Bea' },
      characterId: 'c1',
      activeLookPack: { id: 'lp1', name: 'Pack' },
      effectiveLookPackId: 'lp1',
      portableShareLink: { url: 'https://example.test/#x', tooLarge: false, tokenChars: 10 },
      shareCopyStatus: null,
      setShareCopyStatus: (msg: string | null) => messages.push(msg),
      setStatus: () => undefined,
      persistCharacter: () => undefined,
      replacePlay: () => undefined,
    } as never);
    const btn = findByTestId(tree, 'play-campaign-share-copy');
    assert.ok(btn?.onClick, 'play-campaign-share-copy should be rendered');

    copyError = new Error('clipboard boom');
    btn.onClick();
    await flush();

    assert.deepEqual(messages, ['clipboard boom']);
  });
});
