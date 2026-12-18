/**
 * Make one test film pass the accepted run (docs/releasing.md, "Test film"). Only when the owner
 * has read its report and says so: nothing runs this on its own.
 *
 *   npx tsx scripts/testfilm-accept.mts <run folder>
 *
 * The run folder is a pass's SCENE_OUT (testfilm-<date>-signin-off or -signin-on) after
 * `testfilm tfreport`. Its measures.json, stills and Cast files (plates and all) are copied to testfilm-accepted-<pass> beside
 * it. An accepted run already there is kept, renamed testfilm-accepted-<pass>-until-<date>: nothing
 * is deleted. The old one's new name carries the measuring time of the run that replaced it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { TestFilmMeasures } from '../src/lib/film/test-film-report';
import { acceptedFolderName, isTestFilmRunFolder } from '../src/lib/film/test-film-report';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const run = process.argv[2] ? resolve(process.argv[2]) : '';
if (!run) fail('usage: npx tsx scripts/testfilm-accept.mts <run folder>');
if (!isTestFilmRunFolder(basename(run))) {
  fail(`${basename(run)} is not a test film run folder (testfilm-<date>-signin-off|on)`);
}
const file = join(run, 'measures.json');
if (!existsSync(file)) fail(`no measures.json in ${run}: run the tfreport phase first`);
const measures = JSON.parse(readFileSync(file, 'utf8')) as TestFilmMeasures;
// The pass comes from the file: it must be the pass the folder is named for.
if (!basename(run).includes(measures.pass)) {
  fail(`${basename(run)} holds a ${measures.pass} run: not accepted`);
}
const target = join(dirname(run), acceptedFolderName(measures.pass));
if (existsSync(target)) {
  const was = JSON.parse(readFileSync(join(target, 'measures.json'), 'utf8')) as TestFilmMeasures;
  const kept = `${target}-until-${measures.measuredAt.replace(/[:.]/g, '-')}`;
  renameSync(target, kept);
  console.log(`the accepted run of ${was.measuredAt} kept as ${basename(kept)}`);
}
mkdirSync(target, { recursive: true });
cpSync(file, join(target, 'measures.json'));
for (const folder of ['stills', 'cast']) {
  if (existsSync(join(run, folder))) {
    cpSync(join(run, folder), join(target, folder), { recursive: true });
  }
}
writeFileSync(
  join(target, 'accepted.json'),
  `${JSON.stringify({ from: basename(run), acceptedAt: new Date().toISOString() }, null, 2)}\n`
);
console.log(`${basename(run)} is now ${basename(target)}`);
