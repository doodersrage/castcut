/**
 * For ui-labels.test.ts and ui-labels-rename.test.ts: the menus whose labels a note names, as
 * rendered, and the notes that give directions. Test-only.
 */

/** What a menu shows, as rendered (no effects run; no data needed for these labels). */
export async function renderedMenus() {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const render = async (module: string, props: Record<string, unknown>) => {
    const Component = (await import(module)).default as import('react').ComponentType<
      Record<string, unknown>
    >;
    return renderToString(createElement(Component, props));
  };
  const text = (html: string) => html.replace(/<!-- -->/g, '');
  return {
    planBar: text(
      await render('@/components/day-planner/DayPlanBar', {
        qualityPreset: 'balanced',
        advancedOpen: false,
        advancedId: 'advanced',
      })
    ),
    drawer: text(
      await render('@/components/day-planner/DayAdvancedDrawer', {
        id: 'advanced',
        slots: [],
        dayMood: 'everyday',
        bestEnginePerPose: true,
        notes: '',
        model: 'qwen-image-edit-2511',
      })
    ),
    checksList: text(
      await render('@/components/play/PlayChecksReadinessRows', {
        readiness: null,
        checking: false,
        onRecheck: () => {},
      })
    ),
    modelsPanel: text(
      await render('@/components/settings/panels/SettingsModelAssetsPanel', {
        setStatus: () => {},
        syncLoaderMapsFromComfyInventory: () => {},
      })
    ),
    castcutNodesPanel: text(
      await render('@/components/settings/panels/SettingsCastcutNodesPanel', {
        setStatus: () => {},
      })
    ),
  };
}

/**
 * The notes that give directions: the per-pose hand-off (2.1, and Fibo without Turbo), and a
 * longer clip whose detail wasn't restored because SeedVR2 isn't installed (#380), and a run whose
 * Castcut nodes failed (#606).
 */
export async function directionNotes() {
  const { qwenImage21HandOffNote } = await import('../comfyui/client');
  const { extendRestoreSkippedNote } = await import('../clip/extend');
  const { withRunPackFallbacks } = await import('../day/run-pack-fallbacks');
  const { convertQwenEditWorkflowToImage21 } = await import('../engine/qwen-image-21-renderer');
  const duo = {
    '4': {
      class_type: 'TextEncodeQwenImageEditPlus',
      inputs: {
        prompt: 'Side view, both nude. The man lies on top of her, his penis inside her.',
        image1: ['900', 0],
        image2: ['904', 0],
      },
    },
    '8': { class_type: 'KSampler', inputs: { positive: ['4', 0], latent_image: ['906', 0] } },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0] } },
    '10': { class_type: 'SaveImage', inputs: { images: ['9', 0] } },
    '900': { class_type: 'LoadImage', inputs: { image: 'day-nude-face-1.png' } },
    '904': {
      class_type: 'LoadImage',
      inputs: { image: 'day-pose-guide-missionary-d8c99b-x2-17.png' },
    },
    '906': { class_type: 'EmptySD3LatentImage', inputs: { width: 960, height: 1280 } },
  };
  const handedOff = convertQwenEditWorkflowToImage21(duo).workflow;
  const { COMFY_ASSET_CATALOG } = await import('../comfyui/comfy-asset-catalog');
  return {
    codeformer:
      COMFY_ASSET_CATALOG.find(asset => asset.id === 'codeformer-face-restore')?.notes ?? '',
    qwen21: qwenImage21HandOffNote(handedOff, {}) ?? '',
    fiboNoTurbo: qwenImage21HandOffNote(handedOff, { fibo2: true }, false) ?? '',
    extendRestore: extendRestoreSkippedNote({
      restoreSkipped: 'not-installed',
      restoreSkippedParts: 3,
      restoreJoins: 5,
    }),
    packFallbacks: withRunPackFallbacks([], new Map(), new Map([['pose', 1]]))?.[0] ?? '',
  };
}
