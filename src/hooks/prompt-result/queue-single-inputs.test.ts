/**
 * The page's cloud face-ref route puts the session face first and keeps only what the cloud model
 * takes: the take's picture roles follow the pictures to their new places (picture-roles.ts), so
 * the queue params never name the wrong picture.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveQueueSingleInputs } from './queue-single-inputs';
import { buildQueueSingleParams } from './queue-single-params';
import { loadSettingsCache } from '@/lib/settings/cache';

describe('cloud face-ref: the roles follow the reordered pictures', () => {
  it('the session face first has no role; each kept picture keeps its own', async () => {
    const shared = loadSettingsCache().shared;
    const saved = { ...shared };
    Object.assign(shared, {
      ipAdapterImageFilename: 'session-face.png',
      ipAdapterImageUrl: '',
      falImg2ImgModel: 'fal-ai/nano-banana/edit',
    });
    try {
      const options = {
        identityLock: true,
        inputImageFilename: 'plate.png',
        inputImageFilenames: ['', 'outfit.png', 'pose.png'],
        inputImageRoles: ['lead-plate', 'clothing', 'pose-map'] as const,
      };
      const inputs = await resolveQueueSingleInputs({
        options: { ...options, inputImageRoles: [...options.inputImageRoles] },
        queueModel: 'qwen-image-edit-2511' as never,
        effectiveTool: 'image-prompt',
        cloudEngine: true,
        engineAdapter: { id: 'fal' } as never,
        setComfyUiStatus: () => {},
      });
      // The route did reorder: the session face is first now.
      assert.equal(inputs.inputImageFilename, 'session-face.png');
      const params = await buildQueueSingleParams({
        config: { tool: 'image-prompt' },
        options: { ...options, inputImageRoles: inputs.inputImageRoles },
        queueModel: 'qwen-image-edit-2511' as never,
        effectiveTool: 'image-prompt',
        effectiveQualityProfile: 'good' as never,
        inputImageFilename: inputs.inputImageFilename,
        inputImageFilenames: inputs.inputImageFilenames,
        controlImageFilenames: [],
      });
      const roles = params.inputImageRoles ?? {};
      assert.equal(roles['session-face.png'], undefined);
      assert.equal(roles['plate.png'], 'lead-plate');
      for (const [file, role] of Object.entries(roles)) {
        assert.equal(
          role,
          { 'plate.png': 'lead-plate', 'outfit.png': 'clothing', 'pose.png': 'pose-map' }[file],
          file
        );
      }
    } finally {
      Object.assign(shared, saved);
    }
  });
});
