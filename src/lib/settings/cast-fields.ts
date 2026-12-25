/**
 * Shared settings that belong to the open Cast. Opening another Cast clears them
 * (character/os.ts applyCharacterRecord), and with another Cast open in each of two copies of the
 * settings a merge takes them all from one side (storage/merge.ts).
 */
export const CAST_SETTINGS_FIELDS = [
  'activeCharacterDescriptor',
  'ipAdapterImageFilename',
  'ipAdapterImageFilenames',
  'ipAdapterImageUrl',
  'ipAdapterComfyUrl',
  'ipAdapterStrength',
  'ipAdapterModelFilename',
  'ipAdapterSource',
  'identityKind',
  'activeLookId',
  'lockedWardrobeId',
  'lockedLocation',
  'lockedVariationSeed',
  'alwaysIncludeClothing',
] as const satisfies readonly (keyof import('./cache').SharedToolSettings)[];
