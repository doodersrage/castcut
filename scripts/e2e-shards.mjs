#!/usr/bin/env node
/**
 * The full e2e suite split across CI's parallel e2e shards (.github/workflows/ci.yml, jobs
 * e2e-shard-1 … e2e-shard-6). Each shard runs its own spec files below at one worker, on its own
 * runner with its own test server and data folder.
 *
 *   node scripts/e2e-shards.mjs check      # each spec file in e2e/ runs in exactly one shard
 *   node scripts/e2e-shards.mjs list 2     # shard 2's spec files, one per line (checks first)
 *
 * Balanced by measured time, not test count: each CI run prints every spec file's time
 * ("e2e spec time: …", e2e/helpers/spec-time-reporter.ts).
 *
 * A new spec file needs no change here: a file not listed below goes to a shard by its name
 * (shardForNewFile), the same one on every machine and in every branch. Lists are only edited to
 * rebalance the shards by those times.
 */
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'e2e');

/**
 * Spec files by shard (file names in e2e/). Split from the spec times of a CI run on 2026-12-22
 * (58 min of full-suite tests): six shards of about 10 minutes each. one-main-action.spec.ts and
 * scene.spec.ts take about 9.5 minutes each on their own, so no split goes below that. The sign-in
 * and Adult runs are on machines of their own (ci.yml, e2e-signin).
 */
export const SHARDS = {
  1: [
    'check-quality.spec.ts',
    'file-owner-rule.spec.ts',
    'gallery-zip-page.spec.ts',
    'one-main-action.spec.ts',
  ],
  2: [
    'gallery-by-film-desk.spec.ts',
    'pose-guide-parity.spec.ts',
    'queue-recovery.spec.ts',
    'run-choose-keepers.spec.ts',
    'scene.spec.ts',
  ],
  3: [
    'cast-layout.spec.ts',
    'clickables-colours.spec.ts',
    'cut-layout.spec.ts',
    'day-layout.spec.ts',
    'fast-final-offer.spec.ts',
    'gallery-lightbox.spec.ts',
    'gallery-queue-notes.spec.ts',
    'jobs-status-queue.spec.ts',
    'open-in-comfy.spec.ts',
    'outfit-layout.spec.ts',
    'phone-nav.spec.ts',
    'play-campaign.spec.ts',
    'pose-editor-3d.spec.ts',
    'production.spec.ts',
    'prompt-recipes.spec.ts',
    'push-before-pull.spec.ts',
    'qwen-edit-encoder-inputs.spec.ts',
    'release-2-5.spec.ts',
    'roadmap-2-6.spec.ts',
    'scene-layout.spec.ts',
    'short-mood-follow.spec.ts',
    'story-layout.spec.ts',
    'two-people-outfits.spec.ts',
    'update-check.spec.ts',
    'wardrobe-plan.spec.ts',
  ],
  4: [
    'automation.spec.ts',
    'cast-looks.spec.ts',
    'cast-leads-supporting.spec.ts',
    'short-scene-switches.spec.ts',
    'cast-reference-status.spec.ts',
    'cast-relationships.spec.ts',
    'collab.spec.ts',
    'cut-room.spec.ts',
    'day-camera.spec.ts',
    'fix-area.spec.ts',
    'gallery-by-film-phone.spec.ts',
    'gallery-exact-replay.spec.ts',
    'gallery-experiment-tools.spec.ts',
    'gallery-interaction.spec.ts',
    'gallery-stacks.spec.ts',
    'gallery-take-marks.spec.ts',
    'gallery-take-rating.spec.ts',
    'gallery-where-used.spec.ts',
    'guide-me.spec.ts',
    'jobs-status-poller.spec.ts',
    'jobs-status-tray.spec.ts',
    'jobs-status.spec.ts',
    'note-setting-links.spec.ts',
    'picture-arrival.spec.ts',
    'short-intimate-note.spec.ts',
    'sign-in-paths.spec.ts',
    'smoke.spec.ts',
    'talked-every-try.spec.ts',
    'upgrade.spec.ts',
  ],
  5: [
    'a11y-contrast.spec.ts',
    'accessibility.spec.ts',
    'address-not-configured.spec.ts',
    'auth-queue-inpaint.spec.ts',
    'cast-bible.spec.ts',
    'comfy-abandoned-request.spec.ts',
    'cut-picked-toolbar.spec.ts',
    'day-engine-pin.spec.ts',
    'day-media-tools.spec.ts',
    'face-crop-parity.spec.ts',
    'gallery-archive-purge.spec.ts',
    'gallery-compare-clips.spec.ts',
    'gallery-layout.spec.ts',
    'interaction.spec.ts',
    'ready-to-cut.spec.ts',
    'reference-check.spec.ts',
    'roleplay-video-extend.spec.ts',
    'scene-versions.spec.ts',
    'settings-reset-defaults.spec.ts',
    'short-clickables.spec.ts',
    'short-moments-first.spec.ts',
    'short-options.spec.ts',
    'stale-takes.spec.ts',
    'sw-cache-accounts.spec.ts',
    'talking-places.spec.ts',
    'unsaved-edits.spec.ts',
    'workflow-heal-auth.spec.ts',
  ],
  6: [
    'cast-many-looks.spec.ts',
    'cast-own-locations.spec.ts',
    'castcut-nodes.spec.ts',
    'clip-parity.spec.ts',
    'comfy-input-folder.spec.ts',
    'cut-upgrade.spec.ts',
    'director.spec.ts',
    'film-home.spec.ts',
    'film-steps-row.spec.ts',
    'film-what-next.spec.ts',
    'footwear-editor.spec.ts',
    'gallery-take-rating-quiet.spec.ts',
    'header-status-studio.spec.ts',
    'header-status.spec.ts',
    'identity-lock-look.spec.ts',
    'other-tab-notice.spec.ts',
    'partner-close-cut.spec.ts',
    'queue-interrupt-confirm.spec.ts',
    'reset-local-only.spec.ts',
    'scene-line-kept.spec.ts',
    'scene-run-engine-pin.spec.ts',
    'server-run-clip.spec.ts',
    'short-put-away.spec.ts',
    'starter-ask-first.spec.ts',
    'startup-resume-signin.spec.ts',
    'sticky-bars.spec.ts',
    'startup-old-copy.spec.ts',
    'storage-page.spec.ts',
    'unread-saved-work.spec.ts',
    'story-cast-bleed.spec.ts',
    'story-link-keeps-cast.spec.ts',
    'two-tabs.spec.ts',
    'ui-audit-fixes.spec.ts',
  ],
};

/**
 * Where files not listed above go. Shards 1 and 2 are left out: one spec file of about ten minutes
 * fills each of them (one-main-action.spec.ts, scene.spec.ts).
 */
export const NEW_FILE_SHARDS = ['3', '4', '5', '6'];

/**
 * The shard of a spec file not listed above: from its name alone (FNV-1a), so adding another file
 * never moves it, and two branches that each add one don't touch the same lines.
 */
export function shardForNewFile(file, among = NEW_FILE_SHARDS) {
  let hash = 0x811c9dc5;
  for (const char of file) hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193) >>> 0;
  return among[hash % among.length];
}

/** The split CI runs: the lists above, and each spec file in none of them added to its shard. */
export function assignedShards(shards, specs, among = NEW_FILE_SHARDS) {
  const listed = new Set(Object.values(shards).flat());
  const all = Object.fromEntries(
    Object.entries(shards).map(([shard, files]) => [shard, [...files]])
  );
  for (const file of specs) {
    if (!listed.has(file)) all[shardForNewFile(file, among)].push(file);
  }
  return all;
}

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
    if (!owner.has(file)) problems.push(`${file} is in no shard`);
  }
  return problems;
}

function main() {
  const [command, which] = process.argv.slice(2);
  const specs = specFiles();
  const shards = assignedShards(SHARDS, specs);
  const problems = shardProblems(shards, specs);
  for (const problem of problems) console.error(`::error title=e2e shards::${problem}`);
  if (problems.length > 0) process.exit(1);
  if (command === 'check') {
    console.log(`${specs.length} spec files, each in one of ${Object.keys(shards).length} shards.`);
    const listed = new Set(Object.values(SHARDS).flat());
    for (const file of specs.filter(spec => !listed.has(spec))) {
      console.log(`${file}: shard ${shardForNewFile(file)}, by its name`);
    }
    return;
  }
  if (command === 'list' && shards[which]) {
    for (const file of shards[which]) console.log(`e2e/${file}`);
    return;
  }
  console.error('usage: node scripts/e2e-shards.mjs check | list <shard>');
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
