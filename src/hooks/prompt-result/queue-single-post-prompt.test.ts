import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { postQueueSinglePrompt } from './queue-single-post-prompt';

type Input = Parameters<typeof postQueueSinglePrompt>[0];
/** What is posted, and what the caller gets, for a job sent with these options. */
const post = async (options: Input['options']) => {
  const posted: string[] = [];
  const statuses: unknown[] = [];
  const id = await postQueueSinglePrompt({
    engineAdapter: {
      id: 'comfyui',
      postPrompt: async ({ prompt }: { prompt: string }) => {
        posted.push(prompt);
        return { ok: true, promptId: 'job-1', releaseLiveSocket: () => undefined };
      },
    },
    preparedPrompt: 'a kitchen',
    queueModel: 'qwen-image-edit-2511',
    configModel: 'qwen-image-edit-2511',
    effectiveTool: 'day',
    queueParams: {},
    effectiveQualityProfile: 'final',
    inputImageFilenames: [],
    options,
    vramGuard: { downgraded: false },
    tracker: {
      setComfyUiStatus: (status: unknown) => statuses.push(status),
      setComfyUiJob: () => undefined,
      trackComfyUiJob: () => undefined,
    },
    identityRelocateAttemptRef: { current: false },
  } as unknown as Input);
  return { id, posted, status: statuses.at(-1) };
};

describe('a job nobody wants any more', () => {
  it('is not posted, and has no job id', async () => {
    assert.deepEqual(await post({ stillWanted: () => false }), {
      id: undefined,
      posted: [],
      status: null,
    });
  });

  it('is posted while it is wanted, and by every caller that doesn’t ask', async () => {
    for (const options of [undefined, {}, { stillWanted: () => true }]) {
      const { id, posted } = await post(options);
      assert.deepEqual([id, posted], ['job-1', ['a kitchen']]);
    }
  });
});
