/**
 * Fails when the docs use a retired name (src/lib/app/retired-words.ts; the names are in
 * docs/glossary.md). Reads the tracked Markdown under docs/ and the README; history files keep
 * their words. CI runs it (`npm run check:docs-words`).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { findRetiredWords, retiredWordsChecksFile } from '../src/lib/app/retired-words';

const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
  // The list passed 1 MB, Node's limit unless it's given, on 2027-01-01.
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(file => file && retiredWordsChecksFile(file));

const hits: string[] = [];
for (const file of files) {
  for (const hit of findRetiredWords(readFileSync(file, 'utf8'))) {
    hits.push(`${file}:${hit.line}: "${hit.found}" — use ${hit.use}`);
  }
}

if (hits.length) {
  console.error(
    `check-docs-words: ${hits.length} retired name(s) in the docs (see docs/glossary.md):`
  );
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log(`check-docs-words: ok (${files.length} files)`);
