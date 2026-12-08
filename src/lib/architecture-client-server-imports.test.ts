import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';

// The checker is plain .mjs outside the TypeScript project (scripts/check-client-server-imports.mjs,
// run by `npm run lint`): loaded by path, typed here. This test runs its core on fixture trees.
const SCRIPT = '../../scripts/check-client-server-imports.mjs';
type Violation = { from: string; line: number; to: string; names: string[]; chain: string[] };
type BaselineEntry = { from: string; to: string; reason: string };
type Script = {
  findServerToClientImports: (root: string) => Violation[];
  findClientImportsOfServerCode: (root: string) => string[];
  applyBaseline: (
    violations: Violation[],
    baseline: BaselineEntry[]
  ) => { fresh: Violation[]; baselined: Violation[]; stale: BaselineEntry[] };
  isClientModule: (source: string) => boolean;
  parseImports: (source: string) => { spec: string; typeOnly: boolean }[];
};
let script: Script;
before(async () => {
  script = (await import(SCRIPT)) as Script;
});

const roots: string[] = [];

/** A throwaway repo with `files` (paths relative to it) and the checker's findings. */
function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'castcut-client-server-'));
  roots.push(root);
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return {
    serverToClient: script.findServerToClientImports(root),
    clientToServer: script.findClientImportsOfServerCode(root),
  };
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const CLIENT_HELPER = `'use client';\n\nexport function helper(): string {\n  return 'x';\n}\nexport const LIMIT = 3;\nexport type Shape = { a: number };\n`;

describe("architecture: server code never value-imports a 'use client' module", () => {
  it('a server file calling a client helper fails', () => {
    const { serverToClient } = fixture({
      'src/lib/a/helper-client.ts': CLIENT_HELPER,
      'src/lib/a/run-server.ts': `import { helper } from './helper-client';\nexport const go = () => helper();\n`,
    });
    assert.deepEqual(
      serverToClient.map(v => [v.from, v.line, v.to, v.names]),
      [['src/lib/a/run-server.ts', 1, 'src/lib/a/helper-client.ts', ['helper']]]
    );
  });

  it('a constant counts too; type-only imports do not', () => {
    const { serverToClient } = fixture({
      'src/lib/a/helper-client.ts': CLIENT_HELPER,
      'src/app/api/x/route.ts':
        `import type { Shape } from '@/lib/a/helper-client';\n` +
        `import { type Shape as S2 } from '@/lib/a/helper-client';\n` +
        `import {\n  LIMIT,\n  type Shape as S3,\n} from '@/lib/a/helper-client';\n` +
        `export function GET(): Shape | S2 | S3 | number { return LIMIT; }\n`,
    });
    assert.deepEqual(
      serverToClient.map(v => [v.from, v.line, v.names]),
      [['src/app/api/x/route.ts', 3, ['LIMIT']]]
    );
  });

  it('follows plain modules a server file imports, and says how it got there', () => {
    const { serverToClient } = fixture({
      'src/lib/a/helper-client.ts': CLIENT_HELPER,
      'src/hooks/run-step.ts': `export { helper as step } from '../lib/a/helper-client';\n`,
      'src/lib/a/middle.ts': `import { step } from '@/hooks/run-step';\nexport const m = step;\n`,
      'src/lib/a/run-server.ts': `import { m } from './middle';\nexport const go = m;\n`,
    });
    assert.equal(serverToClient.length, 1);
    assert.equal(serverToClient[0].from, 'src/hooks/run-step.ts');
    assert.deepEqual(serverToClient[0].names, ['re-export helper']);
    assert.deepEqual(serverToClient[0].chain, [
      'src/lib/a/run-server.ts',
      'src/lib/a/middle.ts',
      'src/hooks/run-step.ts',
    ]);
  });

  it('dynamic imports and node: / server-only importers are server code too', () => {
    const { serverToClient } = fixture({
      'src/lib/a/helper-client.ts': CLIENT_HELPER,
      'src/lib/a/disk.ts':
        `import { readFileSync } from 'node:fs';\n` +
        `export async function f() {\n  const { helper } = await import('./helper-client');\n  return helper() + readFileSync('x');\n}\n`,
    });
    assert.deepEqual(
      serverToClient.map(v => [v.from, v.names]),
      [['src/lib/a/disk.ts', ['helper']]]
    );
  });

  it('client importing client, tests and unreached plain modules are fine', () => {
    const { serverToClient } = fixture({
      'src/lib/a/helper-client.ts': CLIENT_HELPER,
      'src/components/Panel.tsx': `'use client';\nimport { helper } from '@/lib/a/helper-client';\nexport const P = helper;\n`,
      'src/lib/a/plain.ts': `import { helper } from './helper-client';\nexport const p = helper;\n`,
      'src/lib/a/run-server.test.ts': `import { helper } from './helper-client';\nhelper();\n`,
      'src/lib/a/run-server.ts': `// import { helper } from './helper-client';\nexport const x = 1;\n`,
    });
    assert.deepEqual(serverToClient, []);
  });

  it('a page rendering a client component (JSX or next/dynamic) is a client boundary', () => {
    const { serverToClient } = fixture({
      'src/components/Tool.tsx': `'use client';\nexport default function Tool() { return null; }\nexport function useTool() {}\n`,
      'src/app/a/page.tsx': `import Tool from '@/components/Tool';\nexport default function Page() {\n  return <Tool />;\n}\n`,
      'src/app/b/page.tsx': `import dynamic from 'next/dynamic';\nconst Tool = dynamic(() => import('@/components/Tool'));\nexport default function Page() { return <Tool />; }\n`,
      'src/app/c/page.tsx': `import Tool, { useTool } from '@/components/Tool';\nexport default function Page() {\n  useTool();\n  return <Tool />;\n}\n`,
    });
    assert.deepEqual(
      serverToClient.map(v => [v.from, v.names]),
      [['src/app/c/page.tsx', ['useTool']]]
    );
  });

  it("a 'use client' file importing node:fs still fails (check 1)", () => {
    const { clientToServer } = fixture({
      'src/components/Bad.tsx': `'use client';\nimport { readFileSync } from 'node:fs';\nexport const b = readFileSync;\n`,
    });
    assert.equal(clientToServer.length, 1);
    assert.match(clientToServer[0], /src\/components\/Bad\.tsx: matches/);
  });

  it('the baseline lets known edges through and reports stale ones', () => {
    const edge = { from: 'src/a-server.ts', to: 'src/b.ts', line: 1, names: ['x'], chain: [] };
    const result = script.applyBaseline(
      [edge],
      [
        { from: 'src/a-server.ts', to: 'src/b.ts', reason: 'known' },
        { from: 'src/gone-server.ts', to: 'src/b.ts', reason: 'fixed since' },
      ]
    );
    assert.deepEqual(result.fresh, []);
    assert.deepEqual(result.baselined, [edge]);
    assert.deepEqual(
      result.stale.map(b => b.from),
      ['src/gone-server.ts']
    );
  });
});

describe('the import parser', () => {
  it("reads the 'use client' directive only as the first statement", () => {
    assert.equal(script.isClientModule(`/** doc */\n'use client';\nimport x from 'y';`), true);
    assert.equal(script.isClientModule(`"use strict";\n"use client"\n`), true);
    assert.equal(script.isClientModule(`import x from 'y';\n'use client';\n`), false);
    assert.equal(script.isClientModule(`// 'use client'\nexport {};\n`), false);
  });

  it('skips imports in comments and type positions, keeps re-exports and side effects', () => {
    const specs = script
      .parseImports(
      `/* import { a } from './in-comment'; */\n` +
        `const re = /'/; const s = "// not a comment";\n` +
        `import './side-effect';\n` +
        `export * from './all';\n` +
        `type T = typeof import('./type-a');\n` +
        `type U = import('./type-b').Thing;\n` +
        `import Def, * as NS from './both';\n`
    )
      .map(i => [i.spec, i.typeOnly]);
    assert.deepEqual(specs, [
      ['./side-effect', false],
      ['./all', false],
      ['./both', false],
    ]);
  });
});
