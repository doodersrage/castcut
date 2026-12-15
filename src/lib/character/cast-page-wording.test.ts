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
    const dir = path.join(process.cwd(), 'src/components/character');
    const offenders: string[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.tsx')) continue;
      const text = fs
        .readFileSync(path.join(dir, name), 'utf8')
        // Comments are not shown.
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (/Story bible/.test(text)) offenders.push(name);
    }
    assert.deepEqual(offenders, []);
  });
});
