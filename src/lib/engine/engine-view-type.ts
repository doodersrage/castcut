/**
 * The cloud engines keep one kind of file, their outputs: their view routes don't read `type`. So
 * neither may anything that recognises such a file by its address: whatever `type` an address
 * says, the file is an output. ComfyUI and Diffusers have inputs too, and keep the type given.
 */

const ENGINE_VIEW = /^\/api\/(fal|replicate|runway|luma|diffusers|grok|gemini|openai)\/view\/?$/;
const CLOUD_ENGINES = new Set(['fal', 'replicate', 'runway', 'luma', 'grok', 'gemini', 'openai']);

/** The engine whose view a path is (Diffusers or a cloud engine), or null. */
export function engineOfViewPath(pathname: string): string | null {
  return ENGINE_VIEW.exec(pathname)?.[1] ?? null;
}

/** The type a file of this engine has: always 'output' for a cloud engine, else the one given. */
export function engineFileType<T extends string | undefined>(
  engine: string | null | undefined,
  type: T
): T | 'output' {
  return engine && CLOUD_ENGINES.has(engine) ? 'output' : type;
}
