#!/usr/bin/env node
/**
 * The full e2e suite split across CI's parallel e2e shards (.github/workflows/ci.yml, jobs
 * e2e-shard-1 … e2e-shard-4). Each shard runs its own spec files below at one worker, on its own
 * runner with its own test server and data folder, beside the extra steps that shard carries
 * (gallery, play, ops, the sign-in runs).
 *
 *   node scripts/e2e-shards.mjs check      # every spec file in e2e/ is in exactly one shard
 *   node scripts/e2e-shards.mjs list 2     # shard 2's spec files, one per line (checks first)
 *
 * Balanced by measured time, not test count: each CI run prints every spec file's time
 * ("e2e spec time: …", e2e/helpers/spec-time-reporter.ts). A new spec file must be added to one
 * shard here (the lightest by those times); until it is, every shard and the unit tests fail.
 */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'e2e');

/**
 * Spec files by shard (file names in e2e/). Split from the spec times of a CI run on 2026-12-14
 * (53 min of full-suite tests): shards 1–3 carry about 13–16 minutes of extra runs and set-up
 * each (shard 1 the sign-in runs, shard 2 the Adult Short and the token runs, shard 3 gallery,
 * play and ops), so they take 9, 11 and 11.5 minutes of the full suite, shard 4 the other 22.
 */
export const SHARDS = {
  1: [
    'reset-local-only.spec.ts',
    'push-before-pull.spec.ts',
    'settings-reset-defaults.spec.ts',
    'automation.spec.ts',
    'cast-layout.spec.ts',
    'cast-bible.spec.ts',
    'clickables-colours.spec.ts',
    'clip-parity.spec.ts',
    'comfy-abandoned-request.spec.ts',
    'cut-layout.spec.ts',
    'day-engine-pin.spec.ts',
    'day-media-tools.spec.ts',
    'director.spec.ts',
    'face-crop-parity.spec.ts',
    'file-owner-rule.spec.ts',
    'film-home.spec.ts',
    'gallery-by-film-phone.spec.ts',
    'gallery-stacks.spec.ts',
    'gallery-take-rating.spec.ts',
    'identity-lock-look.spec.ts',
    'jobs-status.spec.ts',
    'queue-recovery.spec.ts',
    'roadmap-2-6.spec.ts',
    'run-choose-keepers.spec.ts',
    'scene-line-kept.spec.ts',
    'scene-run-engine-pin.spec.ts',
    'scene-versions.spec.ts',
    'smoke.spec.ts',
    'starter-ask-first.spec.ts',
    'talked-every-try.spec.ts',
    'wardrobe-plan.spec.ts',
    'workflow-heal-auth.spec.ts',
  ],
  2: [
    'a11y-contrast.spec.ts',
    'address-not-configured.spec.ts',
    'cast-reference-status.spec.ts',
    'collab.spec.ts',
    'cut-picked-toolbar.spec.ts',
    'cut-room.spec.ts',
    'cut-upgrade.spec.ts',
    'fast-final-offer.spec.ts',
    'film-steps-row.spec.ts',
    'gallery-lightbox.spec.ts',
    'gallery-queue-notes.spec.ts',
    'gallery-take-marks.spec.ts',
    'gallery-where-used.spec.ts',
    'guide-me.spec.ts',
    'jobs-status-poller.spec.ts',
    'jobs-status-queue.spec.ts',
    'jobs-status-tray.spec.ts',
    'note-setting-links.spec.ts',
    'pose-guide-parity.spec.ts',
    'queue-interrupt-confirm.spec.ts',
    'release-2-5.spec.ts',
    'scene-layout.spec.ts',
    'short-moments-first.spec.ts',
    'story-layout.spec.ts',
    'sw-cache-accounts.spec.ts',
    'upgrade.spec.ts',
  ],
  3: [
    'accessibility.spec.ts',
    'auth-queue-inpaint.spec.ts',
    'castcut-nodes.spec.ts',
    'day-camera.spec.ts',
    'fix-area.spec.ts',
    'gallery-archive-purge.spec.ts',
    'gallery-zip-page.spec.ts',
    'gallery-compare-clips.spec.ts',
    'gallery-exact-replay.spec.ts',
    'gallery-experiment-tools.spec.ts',
    'header-status.spec.ts',
    'update-check.spec.ts',
    'interaction.spec.ts',
    'outfit-layout.spec.ts',
    'partner-close-cut.spec.ts',
    'play-campaign.spec.ts',
    'pose-editor-3d.spec.ts',
    'prompt-recipes.spec.ts',
    'qwen-edit-encoder-inputs.spec.ts',
    'ready-to-cut.spec.ts',
    'reference-check.spec.ts',
    'short-mood-follow.spec.ts',
    'short-intimate-note.spec.ts',
    'short-options.spec.ts',
    'sticky-bars.spec.ts',
    'story-cast-bleed.spec.ts',
    'talking-places.spec.ts',
    'cast-own-locations.spec.ts',
    'two-people-outfits.spec.ts',
  ],
  4: [
    'cast-looks.spec.ts',
    'check-quality.spec.ts',
    'comfy-input-folder.spec.ts',
    'day-layout.spec.ts',
    'film-what-next.spec.ts',
    'footwear-editor.spec.ts',
    'gallery-by-film-desk.spec.ts',
    'gallery-interaction.spec.ts',
    'gallery-layout.spec.ts',
    'gallery-take-rating-quiet.spec.ts',
    'header-status-studio.spec.ts',
    'one-main-action.spec.ts',
    'open-in-comfy.spec.ts',
    'phone-nav.spec.ts',
    'picture-arrival.spec.ts',
    'production.spec.ts',
    'roleplay-video-extend.spec.ts',
    'scene.spec.ts',
    'server-run-clip.spec.ts',
    'short-clickables.spec.ts',
    'sign-in-paths.spec.ts',
    'stale-takes.spec.ts',
    'storage-page.spec.ts',
    'story-to-script.spec.ts',
    'story-stills.spec.ts',
    'ui-audit-fixes.spec.ts',
  ],
};

/** Playwright's default testMatch: *.spec / *.test with a .js/.ts (c/m, x) ending. */
const SPEC = /\.(spec|test)\.[cm]?[jt]sx?$/;

/** Every spec file Playwright would run from e2e/ (testDir), as paths relative to it. */
export function specFiles(dir = E2E_DIR, prefix = '') {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...specFiles(join(dir, entry.name), rel));
    else if (SPEC.test(entry.name)) found.push(rel);
  }
  return found.sort();
}

/** What's wrong with a split: a spec in no shard, in two, or a listed file that doesn't exist. */
export function shardProblems(shards, specs) {
  const problems = [];
  const owner = new Map();
  for (const [shard, files] of Object.entries(shards)) {
    for (const file of files) {
      if (owner.has(file))
        problems.push(`${file} is in shard ${owner.get(file)} and shard ${shard}`);
      else owner.set(file, shard);
    }
  }
  const present = new Set(specs);
  for (const file of owner.keys()) {
    if (!present.has(file)) problems.push(`${file} is in shard ${owner.get(file)} but not in e2e/`);
  }
  for (const file of specs) {
    if (!owner.has(file)) {
      problems.push(`${file} is in no shard: add it to one in scripts/e2e-shards.mjs`);
    }
  }
  return problems;
}

function main() {
  const [command, which] = process.argv.slice(2);
  const problems = shardProblems(SHARDS, specFiles());
  for (const problem of problems) console.error(`::error title=e2e shards::${problem}`);
  if (problems.length > 0) process.exit(1);
  if (command === 'check') {
    const count = Object.values(SHARDS).reduce((n, files) => n + files.length, 0);
    console.log(`${count} spec files, each in one of ${Object.keys(SHARDS).length} shards.`);
    return;
  }
  if (command === 'list' && SHARDS[which]) {
    for (const file of SHARDS[which]) console.log(`e2e/${file}`);
    return;
  }
  console.error('usage: node scripts/e2e-shards.mjs check | list <shard>');
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
