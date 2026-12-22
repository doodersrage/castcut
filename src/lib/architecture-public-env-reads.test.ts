import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

// The checker is plain .mjs outside the TypeScript project (scripts/check-public-env-reads.mjs,
// run by `npm run lint`): loaded by path, typed here.
const SCRIPT = '../../scripts/check-public-env-reads.mjs';
type Finding = { line: number; text: string; reason: string };
type Script = {
  findComputedPublicEnvReads: (
    fileName: string,
    source: string,
    publicConstants?: Map<string, string>
  ) => Finding[];
  collectPublicConstants: (sources: string[]) => Map<string, string>;
  findPublicEnvViolations: (root: string) => (Finding & { file: string })[];
};
const load = async () => (await import(SCRIPT)) as Script;

const reads = async (source: string, constants?: Map<string, string>) =>
  (await load()).findComputedPublicEnvReads('src/x.ts', source, constants).map(f => f.text);

describe('architecture: NEXT_PUBLIC_ variables are read literally (#296, #297)', () => {
  it('the repository has no computed NEXT_PUBLIC_ reads', async () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    assert.deepEqual((await load()).findPublicEnvViolations(root), []);
  });

  it('a literal read passes', async () => {
    assert.deepEqual(await reads(`export const on = process.env.NEXT_PUBLIC_PROMPT_DESKTOP;`), []);
  });

  it('a computed read through a same-file constant fails (the #297 form)', async () => {
    const source = `export const KEY = 'NEXT_PUBLIC_PROMPT_DESKTOP';\nexport const on = () => process.env[KEY];\n`;
    assert.deepEqual(await reads(source), ['process.env[KEY]']);
  });

  it('a computed read through an imported constant fails', async () => {
    const script = await load();
    const constants = script.collectPublicConstants([
      `export const NSFW_GENERATOR_ENV_CLIENT = 'NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED';`,
    ]);
    const source = `import { NSFW_GENERATOR_ENV_CLIENT } from './env';\nexport const on = () => process.env[NSFW_GENERATOR_ENV_CLIENT];\n`;
    assert.deepEqual(await reads(source, constants), ['process.env[NSFW_GENERATOR_ENV_CLIENT]']);
  });

  it('string, template and optional-chained keys fail', async () => {
    const source = [
      `const a = process.env['NEXT_PUBLIC_A'];`,
      'const b = process.env[`NEXT_PUBLIC_${name}_MODEL`];',
      `const c = process.env?.['NEXT_PUBLIC_C'];`,
    ].join('\n');
    assert.equal((await reads(source)).length, 3);
  });

  it('an unresolved key fails only when the file names a NEXT_PUBLIC_ variable', async () => {
    const lookup = `function envOr(keys: string[]) { for (const key of keys) { const v = process.env[key]; if (v) return v; } return ''; }\n`;
    assert.deepEqual(await reads(lookup + `export const m = envOr(['FAL_MODEL']);`), []);
    assert.deepEqual(await reads(lookup + `export const m = envOr(['NEXT_PUBLIC_FAL_MODEL', 'FAL_MODEL']);`), [
      'process.env[key]',
    ]);
  });

  it('a server-only key read through a constant passes beside a public name', async () => {
    const source = `export const SERVER = 'PROMPT_DESKTOP';\nexport const PUBLIC = 'NEXT_PUBLIC_PROMPT_DESKTOP';\nexport const s = () => process.env[SERVER];\nexport const c = () => process.env.NEXT_PUBLIC_PROMPT_DESKTOP;\n`;
    assert.deepEqual(await reads(source), []);
  });

  it('a parameter defaulting to process.env is an alias', async () => {
    const source = [
      `export function a(env = process.env) { return env.NEXT_PUBLIC_A; }`,
      `export function b(env: NodeJS.ProcessEnv = process.env) { return env['NEXT_PUBLIC_B']; }`,
      `export function c(env = process.env) { return env.PROMPT_C; }`,
    ].join('\n');
    assert.deepEqual(await reads(source), ['env.NEXT_PUBLIC_A', "env['NEXT_PUBLIC_B']"]);
  });

  it('aliasing or destructuring process.env for a public name fails', async () => {
    const source = [
      `const env = process.env;`,
      `export const a = env.NEXT_PUBLIC_A;`,
      `export const b = env.PROMPT_B;`,
      `const { NEXT_PUBLIC_C, PROMPT_D } = process.env;`,
    ].join('\n');
    assert.deepEqual(await reads(source), [
      'env.NEXT_PUBLIC_A',
      '{ NEXT_PUBLIC_C, PROMPT_D } = process.env',
    ]);
  });
});
