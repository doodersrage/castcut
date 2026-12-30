@AGENTS.md

# Castcut: instructions for every agent session

Castcut is a local-first AI filmmaking workbench: Cast, Story, Script, Shot, Short, Outfit, Cut, Film, Gallery. It drives ComfyUI and a local language model on the owner's own machine. The goal is a coherent filmmaking workflow, not a wrapper around image and video generation.

This repository is public. The owner's machine, data and pictures are private.

Read this file at the start of every session. Detail lives in `.claude/skills/`; this file is the short list of rules that never change. Machine-specific paths and names live in `CLAUDE.local.md`, which is git-ignored.

## How to work

1. Report first, then build. For anything beyond a small fix, say what exists today, what you propose and what could go wrong, before changing code.
2. Measure before building. A claim about speed, size, quality or a bug needs a number or a reproduction.
3. A test must fail without the fix. Say that you saw it fail. Test as much as the change needs: extra full runs and repeat runs are for changes to the gate, saved data or releases, or when something failed. CI is always green on the exact commit.
4. Treat the repository as the source of truth. Verify paths, scripts and features before relying on them.
5. Make the smallest complete change. No broad rewrites when a focused change solves the problem.
6. Say what you did not check. "Could not check" is a result, not a pass.

## Saved data and releases

- At most one data change per release, and that release needs the owner's OK first. Dry run on a copy first, old data stays readable, and the way back is stated. See the `saved-data-changes` skill.
- Small gate and security fixes that touch no saved data may ship together.
- Old cuts open exactly as before. A kept shot never leaves a film unless the owner removes it.
- The app never touches what it did not create.
- Never silently pick between versions of the owner's work. Same revision: keep the edit. Stale: keep the saved one. Both changed: ask.
- No list may silently drop its oldest entry.

## Nothing silent

- No silent fallbacks. If a step could not run, say so where the owner will see it.
- An unchecked result is never kept as the best one.
- A run started from the page and a run started by the server leave identical records.

## The server does not trust the page

Permissions, settings, check results, addresses, which program to run and where to write are all decided on the server. Only the server sets or lifts a hold.

## The adult gate (highest priority)

- Fail closed. Held, pending and unchecked items cannot leave the app by any route.
- Marks are tied to the content hash and inherited by clips and films made from a picture.
- The decision uses the request and the picture. A picture of unknown source always gets the full check.
- Nothing waits forever: the administrator has a review list with Release and Delete.
- Gate fixes are prepared privately and described in neutral words in public until the release is out. See the `release` skill.
- **Keep the work in proportion.** What is serious goes first: someone who reads as under the age limit, or whose age should have been asked about and wasn't, can leave in normal use; or a refused picture can. The reviewer decides when it isn't clear. Everything else is planned like other work and doesn't stop a release. Don't go looking for more, and don't widen a fix past what it was started for, unless the fix itself causes the problem. This changes the order of work, never what the gate holds.

## Film quality

- One frame rate, one colour standard, one timing plan. Holds are whole frames. Joins neither repeat nor skip time.
- The monitor is a close preview of the render. Say where they differ.

## The page

- One solid button per page, chosen by state in one tested function.
- A destructive action is never the solid button. It asks first, naming what is lost and how many, or it offers Undo.
- Follow `docs/ui-clickables.md`: disabled controls give a reason, focus is visible, targets are at least 44 px.
- Text contrast is at least 4.5:1. CI checks it.
- Narrow widths drop whole pieces of a status line. They never cut a word.

## The owner's machine and privacy

- GPU and language-model tests run only after ComfyUI has been idle for 10 minutes, and pause for the owner's jobs.
- Tests may ask ComfyUI to free memory under that idle rule. Unload only what you loaded. Never unload a model the owner loaded by hand.
- Work on copies of data. Read pictures in place. Report counts and ids only, never the pictures.
- Test outputs go in named folders outside the data folders and are removed afterwards.
- Do not run sudo or change firewall, ComfyUI or language-model settings. Give the owner the exact command.
- Nothing private goes in commits, pull requests, issues, release notes or test names: no Cast names from the owner's data, no local paths, no counts from the owner's data, no details of an unfixed security problem.

## Keeping pull requests from colliding

- Do not edit `CHANGELOG.md` or the version in `package.json` in a feature or fix branch. Add one note file under `changelog.d/` instead, if the change is something people notice. The release step gathers the notes and sets the version.
- Do not hand-edit generated files or shared baseline files that have a script. Regenerate them with it as the last step before merge.
- Rebase or merge from main once, when the change is ready, not after every other merge.
- Keep stacked branches to two deep. Land the base first.
- Docs-only and test-only changes say so in the pull request title.

## Releases

- One release a day at most, gathering what merged. It needs no question, unless it carries a data change.
- A fix for a serious gap in the gate, or a security fix outside the gate, releases at once. Any other gate fix goes with a daily release and is merged just before it. A fix for lost work can release the same day. If one carries a data change, it still needs the owner's OK first.
- Follow the `release` skill. A release is done when the image and installers are confirmed.

## Finding and fixing

- A session that is looking for problems files issues. It does not also fix them. If a bug loses work or is a serious gap in the gate, tell the coordinator at once: it goes to the top of the list. A weakness in the gate or in security goes into a private GitHub advisory, with a message to the coordinator at once. The public issue list gets nothing until the fix is released.
- The coordinator ranks and de-duplicates issues. Order: serious gaps in the adult gate, then data loss, then wrong films, then everything else.
- No more than three fix branches open per agent. Finish before starting.
- The reviewer reads every change to the gate, saved data, server trust or releases. Wording, contrast and docs changes merge on green checks.

## Git

- Commit, push branches and open pull requests as part of normal work.
- Never force-push to main, rewrite shared history, or discard changes you did not make.
- Avoid new dependencies when existing tools will do. A bundle-size limit rise needs a stated reason.

## Decisions that are the owner's

Ask, and record the question in the open-decisions file named in `CLAUDE.local.md`:

- anything that removes saved data, or cannot be undone
- a release that carries a data change, before it goes out
- anything that loosens the adult gate or what counts as explicit
- spending money or using outside accounts
- changes to the owner's machine settings
- a choice between two looks or two sounds

The reviewer decides what else is unclear, and when security details are published: never before the release image and installers are confirmed, and the owner is told when it happens. Everything else: decide, do it, and say what you decided and why in the pull request. When you do ask, give a recommendation and complete options. Never leave a blank for the owner to fill in. Gather questions into one message rather than one at a time.

## Done means

- The behaviour asked for is there, with a test that failed without it.
- The checks ran and their results are reported, failures included.
- Docs and screenshots are updated where the page changed.
- What remains, and what was not checked, is stated.
