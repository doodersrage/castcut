import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * docs/glossary.md: on the Cast page the bible is the "Character bible"; the "Story bible" is a
 * script's (Script page). The Clear description dialog said "The Story bible stays." (Cast item 1,
 * Fix B, 2026-12-15).
 */
describe('Cast page wording', () => {
  it('calls the Cast bible the Character bible, never the Story bible, in what it shows', () => {
    // The Cast page's files: its sections, its folder of parts, the page and its roster.
    const files = [
      ...['src/components/character', 'src/components/cast'].flatMap(dir =>
        fs
          .readdirSync(path.join(process.cwd(), dir))
          .filter(name => name.endsWith('.tsx'))
          .map(name => path.join(dir, name))
      ),
      'src/components/CharacterTool.tsx',
      'src/components/CharacterCastRoster.tsx',
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const text = fs
        .readFileSync(path.join(process.cwd(), file), 'utf8')
        // Comments are not shown.
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (/story bible/i.test(text)) offenders.push(file);
    }
    assert.ok(files.length > 10, `read ${files.length} files`);
    assert.deepEqual(offenders, []);
  });
});
