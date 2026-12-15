/**
 * A queue note names a picture by what it is (picture-roles.ts) the same way on the page and in a
 * server run: the take's roles ride with the job, keyed by the name each route uploaded the
 * picture under — the page's `day-…`, a server run's `castcut-run-…`. An old Gallery entry (its
 * params saved before roles) still says "Image N".
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const MODEL = 'qwen-image-edit-2511';

async function serverSettings() {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
    '../settings/cache'
  );
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const { loadQueueParamsSettings } = await import('./params-settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, model: MODEL };
  normalizeSharedSettingsInPlace(shared);
  return {
    shared,
    comfyUi: loadComfyUiSettings(),
    workflowFiles: [],
    queueParams: loadQueueParamsSettings(),
    samplerMemory: {},
  };
}

/** An Edit 2511 still whose encoder links four pictures, Image N loading `files[N-1]`. */
function stillLoading(files: readonly string[]): Record<string, unknown> {
  const graph: Record<string, unknown> = {
    '4': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { prompt: 'A still.' } },
  };
  files.forEach((file, index) => {
    graph[`90${index}`] = { class_type: 'LoadImage', inputs: { image: file } };
    (graph['4'] as { inputs: Record<string, unknown> }).inputs[`image${index + 1}`] = [
      `90${index}`,
      0,
    ];
  });
  return graph;
}

/** The note the queue gives for a job's params (as the /api/comfyui route resolves them). */
async function noteFor(params: Record<string, unknown> | undefined, files: readonly string[]) {
  const { resolveQueueParams } = await import('../comfyui/config');
  const { readQueuePictureRoles } = await import('../workflow/picture-roles');
  const { capQwenEditEncoderForEngine } = await import('../workflow/lightning-qwen-edit-queue');
  const resolved = resolveQueueParams(undefined, params ?? {});
  return capQwenEditEncoderForEngine(
    stillLoading(files),
    'comfyui',
    { TextEncodeQwenImageEditPlus: 3 },
    readQueuePictureRoles(resolved.inputImageRoles)
  ).notes;
}

describe('a queue note names the picture the same on the page and in a server run', () => {
  // As runDayTake sends a group still: the room photo as Image 4, by its picture URL.
  const take = {
    inputImageFilename: 'day-dress-plate-1797.png',
    inputImageFilenames: ['', 'day-partner-vl-1797.png', 'day-group-face-1797.png'],
    inputImageUrls: [undefined, undefined, undefined, 'http://castcut.test/places/room.png'],
    inputImageRoles: ['lead-plate', 'partner-face', 'third-face', 'room'] as const,
  };

  it('the room photo, uploaded as day-… on the page and castcut-run-… on the server', async () => {
    const settings = await serverSettings();
    // The page: its upload step put the room photo in ComfyUI as day-room-…, then the shared
    // params builder.
    const { buildQueueSingleParams } = await import('../../hooks/prompt-result/queue-single-params');
    const pageFiles = [
      'day-dress-plate-1797.png',
      'day-partner-vl-1797.png',
      'day-group-face-1797.png',
      'day-room-1797.png',
    ];
    const pageParams = await buildQueueSingleParams({
      config: { tool: 'image-prompt' },
      options: { ...take, inputImageRoles: [...take.inputImageRoles] },
      queueModel: MODEL,
      effectiveTool: 'image-prompt',
      effectiveQualityProfile: 'followSettings',
      inputImageFilename: pageFiles[0],
      inputImageFilenames: pageFiles,
      controlImageFilenames: [],
      settings,
    });
    // A server run: its own request builder, every URL uploaded as castcut-run-….
    const { buildServerQueueRequest } = await import('./queue-request-server');
    let uploads = 0;
    const serverRequest = await buildServerQueueRequest(
      'A still.',
      { ...take, inputImageRoles: [...take.inputImageRoles] },
      { model: MODEL, tool: 'image-prompt' },
      {
        settings,
        inventory: null,
        upload: async () => ({ filename: `castcut-run-1797-${++uploads}-ab.png` }),
      }
    );
    const serverParams = serverRequest.params as Record<string, unknown> | undefined;
    const serverFiles = [
      'day-dress-plate-1797.png',
      'day-partner-vl-1797.png',
      'day-group-face-1797.png',
      'castcut-run-1797-1-ab.png',
    ];
    assert.deepEqual(serverParams?.inputImageRoles, {
      'day-dress-plate-1797.png': 'lead-plate',
      'day-partner-vl-1797.png': 'partner-face',
      'day-group-face-1797.png': 'third-face',
      'castcut-run-1797-1-ab.png': 'room',
    });

    const page = await noteFor(pageParams as Record<string, unknown>, pageFiles);
    const server = await noteFor(serverParams, serverFiles);
    assert.deepEqual(page, ['The room photo was left out: the edit model here reads 3 pictures.']);
    assert.deepEqual(server, page);
  });

  it('an old Gallery entry (params saved before roles) still says "Image N"', async () => {
    // As a Gallery entry kept them: the pictures, no inputImageRoles.
    const saved = {
      inputImageFilename: 'day-dress-plate-1797.png',
      inputImageFilenames: [
        'day-dress-plate-1797.png',
        'day-partner-vl-1797.png',
        'day-group-face-1797.png',
        'day-room-1797.png',
      ],
      seed: 7,
    };
    assert.deepEqual(await noteFor(saved, saved.inputImageFilenames), [
      'Image 4 was left out: the edit model here reads 3 pictures.',
    ]);
  });
});
