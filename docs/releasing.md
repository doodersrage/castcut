# Releases

Castcut ships from **GitHub Releases** on `vX.Y.Z` tags. Each release publishes a container image to [GHCR](https://github.com/doodersrage/castcut/pkgs/container/castcut) and desktop installers (`.dmg`, `.exe`, `.deb`, `.AppImage`). See [Desktop app](desktop.md).

Linux day-to-day: recommend the **`.deb`** (links system WebKitGTK). Ship the AppImage as the portable option; it embeds Ubuntu WebKit and is a better match on Ubuntu/Debian than on Arch/Fedora.

The first tagged GitHub Release was [`Initial-Release`](https://github.com/doodersrage/castcut/releases/tag/Initial-Release) (July 2026). Later cuts use semver tags (`v0.2.0`, …) so notes and images stay comparable.

## When to release

At most one release a day, gathering what has merged since the last one. Three kinds of fix don't wait for it: a fix for a serious gap in the adult gate, a security fix outside the gate, and a fix for lost work.

A release carries at most one data change: a change that moves, rewrites or adds stored fields. The owner agrees to such a release first, with the result of a dry run on a copy and the way back. Every other daily release starts without asking.

## Cut a release (preferred)

Clone from [github.com/doodersrage/castcut](https://github.com/doodersrage/castcut) (former `llm-prompt-studio` / `comfyui-prompt-studio` URLs redirect here).

1. Merge whatever should ship to `main`.
2. Actions → **Release** → **Run workflow**.
3. Choose **patch** / **minor** / **major** (from `package.json`).
4. Run. The workflow:
   - refuses to start unless CI passed on the commit it releases (it waits up to 45 minutes
     while CI is still running; see below)
   - runs lint, unit tests, and `next build`
   - bumps `package.json` / `package-lock.json` and pushes `Release vX.Y.Z` plus tag `vX.Y.Z`
   - writes the `CHANGELOG.md` section: the notes in [`changelog.d/`](https://github.com/doodersrage/castcut/blob/main/changelog.d/README.md) first, then the commits; the note files are deleted in the same commit
   - creates the GitHub Release with those notes, followed by GitHub's generated list
   - builds and pushes `ghcr.io/doodersrage/castcut:X.Y.Z` and `:latest` (`:latest` only for the newest tag)
   - runs the image upgrade check (below) on the pushed image
   - builds desktop installers and attaches them to the GitHub Release

Use **dry run** to print the next version without tagging.

After the release, run the script for this release and merge the changed file with a pull request:

```bash
git fetch --tags
node scripts/saved-by-older-releases.mjs vX.Y.Z
```

It saves made-up lists with the new release's own code and adds them to
`src/lib/__fixtures__/saved-by-older-releases.json`, so a test keeps checking that later versions
still read them. It prints the lists the release doesn't name. If a list was there in the release
before, its storage key has changed: add the new key to `scripts/save-as-release.mts`. If it prints
an error, the file is left as it was.

If the GitHub Release was created but Docker/desktop did not run (for example `gh release create` hit a GitHub 503), re-run Actions → Release with **existing_tag** set to `vX.Y.Z`. That skips the version bump and publishes installers and the container image for the tag that already exists.

To rebuild only the desktop installers of a tag (for example a missing `.dmg`), also set **only** to `desktop`. That skips the checks, the release notes and the container image, and rebuilds every installer (`.dmg`, `.deb`, `.AppImage`, `.exe`), replacing the ones already on the GitHub Release. The container image's `:latest` only moves when the tag being published is the newest `vX.Y.Z` tag, and its `X.Y` tag only when the tag is the newest patch of that minor line, so republishing an older tag never points either back at it.

The macOS `.dmg` is made with `hdiutil` in the workflow (Tauri builds only `Castcut.app`); Tauri's own `bundle_dmg.sh` failed on the macOS 26.7.3 runner image without saying why.

### Desktop .deb smoke test

Once the desktop installers are attached, the **Desktop .deb smoke** job
(`.github/workflows/deb-smoke.yml`, `scripts/deb-smoke.sh`) downloads the release's `.deb` and, in a
clean `ubuntu:24.04` container:

- installs it with `apt-get install ./Castcut_*.deb`, so a package it forgot to depend on fails, and
  checks every library the app and its bundled Node need resolves;
- starts it under Xvfb as a plain user with an empty HOME and waits for its server on the
  container's own 127.0.0.1:47832, then checks `/api/health` and `/` answer 200;
- checks the app-data folder, `desktop.log` (with its "Server ready" line) and `server.log` exist
  with no fatal lines;
- checks a `/usr/bin/node` that isn't Castcut's, put there by hand or by Ubuntu's `nodejs` package, is
  the same file after the install and after the remove (#468);
- upgrades from v4.70.2, whose `.deb` still owned `/usr/bin/node` (on a pull request the package under
  test can be one of those: that is printed as `KNOWN`, and these two checks are skipped);
- keeps a screenshot of the window, the logs and apt's output as the `deb-smoke` artifact, then
  uninstalls and checks the files are gone.

Run it by hand from Actions → **Desktop .deb smoke** (empty tag: the newest release), or locally:

```bash
gh release download v4.44.0 -p '*_amd64.deb' -D /tmp/deb
bash scripts/deb-smoke.sh /tmp/deb/Castcut_4.44.0_amd64.deb
```

The container keeps Docker's own network (apt needs it) and publishes no port. Never run it with
`--network host`: on a machine running Castcut, 47832 is that app. The AppImage, `.dmg` and `.exe` are
not covered: the AppImage leaves Wayland and GL libraries to the desktop it runs on, which a bare
container does not have.

### Image upgrade check

After the image is pushed, the **Image upgrade check** job (`.github/workflows/image-upgrade.yml`,
`scripts/image-upgrade-check.sh`) starts the previous release's image on a fresh volume, seeds it
with a made-up project through the API (`scripts/upgrade-seed.mjs`: Casts with looks, Scenes with
takes and kept takes, a script, Cut versions, Gallery rows, history), and records
`scripts/upgrade-check.mjs` counts. It then stops that container, starts the new image on the same
volume and counts again. A count that went down, a 5xx from a page or data route, or an error line
in either server's log fails the job; the reports and logs are kept as the run's
`image-upgrade-check` artifact. Sign-in is on with throwaway values, and ComfyUI and the LLM point
at dead ports.

**A red check means the release is not done.** The image is already published when the
`upgrade` job runs, and the installers when the `deb-smoke` job (Desktop .deb smoke) runs. If
either is red:

- don't announce the release, and don't publish any security advisory that points to it;
- fix forward with a new release, or, for the image, move `:latest` back to the previous version.

A release is "confirmed" only when the release session has seen both jobs green on its run.

Run it by hand from Actions → **Image upgrade** (empty `new_tag` builds the branch's image), or
locally against images you have:

```bash
bash scripts/image-upgrade-check.sh ghcr.io/doodersrage/castcut:4.43.0 ghcr.io/doodersrage/castcut:4.44.0
```

It publishes on `127.0.0.1:47991` (`UPGRADE_CHECK_PORT`; 47832 is refused) and removes its
container and volume when done.

Releases must be cut from **`main`**. `GITHUB_TOKEN` cannot start a second workflow, so the same run both tags and publishes.

## Test film (before a release, or on demand)

A small fixed film rendered end to end on a real ComfyUI, twice: once with sign-in off, once
with it on. It checks the code on real models the way CI's stand-ins can't. **It is a report,
never a pass or a fail: nothing waits on it, and a release never does.** Run it when you want to
see what a release changed in real renders, and attach the report when it is ready.

- **The film** (`scripts/testfilm`): four scenes — a solo shot, two people with coverage (a master
  and a single of each), a talking clip, a continuous take — 9 stills and 5 clips, made-up Cast
  members (Juno Vale, Bram Castell). Its shots are drafted by the rules, never the LLM, and
  `src/lib/film/test-film.test.ts` fails when the rules would draft them differently.
- **Fixed seeds:** `CASTCUT_TEST_SEED` (see [Configuration](configuration.md)) on the test server
  and in the runner's shell. Seeds follow the order of renders, so each pass needs a fresh server.
  While it is set, the stills and clips queued through the app's queue save to their own folder,
  `castcut-testfilm/` in ComfyUI's output, so they never mix with your files there. Fix area,
  the utility graphs, warm-up and Phantom save as usual (not covered yet).
- **Flagged takes:** a take the stills' run flags is kept anyway, so the shot still gets its clip.
  The report marks it "kept by the runner, flagged", with the reason, and never counts it as a pass.
- **Time:** an estimate, not measured: about 30–35 minutes of GPU a pass (9 stills, 5 clips, the
  cut; the first pass also renders two plates), a little over an hour for both. The first run
  measures it.
- **Plates:** the Cast files ship without pictures, so the first pass renders both plates, then
  exports the two Cast members, plates and all, to `SCENE_OUT/cast`. Point the second pass's
  `TESTFILM_CASTS` at that folder, so both passes film the same faces; an accepted run keeps its
  `cast` folder, and later runs start from it. These files stay outside the repo.
- **Bram's single** renders as a two-shot: a Shot always has the lead in it, so of the brief's
  "two singles" only Juno's is a true single.
- **Idle rule:** a pass starts only when ComfyUI has nothing running or waiting, and refuses
  otherwise. Run it when the machine's ComfyUI has been idle for 10 minutes, and never clear jobs
  that aren't the run's.

### Run a pass

Each pass on its own **fresh** server and data folder (a production build, as the
real-render skill (`.claude/skills/real-render/SKILL.md`) says), never the app you use:

```bash
# the server: its own port and an empty data folder, same seed every time
PROMPT_DATA_DIR=<empty folder> PORT=<free port> CASTCUT_TEST_SEED=release \
  PROMPT_AUTH_ENABLED=false COMFYUI_API_URL=http://127.0.0.1:8188 node server.js
```

```bash
# the pass: SCENE_OUT is the pass's own folder, named testfilm-<date>-<pass>
SCENE_BASE=http://127.0.0.1:<port> SCENE_OUT=<root>/testfilm-2026-12-10-signin-off \
  TESTFILM_SIGNIN=off CASTCUT_TEST_SEED=release \
  npx tsx scripts/scene-real-render.mts testfilm tfreport
```

Then the same again on another fresh server with `PROMPT_AUTH_ENABLED=true` (and its admin
password set, `PROMPT_ADMIN_PASSWORD`), `TESTFILM_SIGNIN=on` and
`SCENE_OUT=<root>/testfilm-<date>-signin-on`. The runner signs in with `SCENE_PASSWORD`, else
`PROMPT_ADMIN_PASSWORD`, and refuses a pass whose server does the other thing (sign-in on when
the pass says off, or the reverse).

The script exits 0 even when a step fails: read `testfilm.json` (each step's time, and an error
if one stopped the pass) and the log's `PROBLEMS`.

### Read the report

`tfreport` saves each shot's still and clip and the cut film into the run folder, measures them
and writes `report.html`: the film's length, loudness and true peak, then a row per shot with its
still beside the accepted run's still and six columns: face score, outfit and place (Auto-review's
answers), room (the same-room check), mean colour (Y/U/V) and clip length. A measure it could
not take (no Gallery entry for the take, a download or ffmpeg failing, a film with no sound) is
listed with its shot, and counted above the table. Each cell is one of three states:

| State                  | Means                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **same**               | Within its limit of the accepted run, or the same answer.                                                                                                                                                                |
| **look at this**       | Past its limit (face 0.05, colour 4 of 255 on Y, U or V, clip 0.25 s, film 0.5 s, loudness 1 LU, true peak 1 dB), an answer that changed (a pass that is now a miss), or a value the accepted run had and this run lost. |
| **nothing to compare** | No accepted run of this pass yet, or no value in the accepted run (a still with no clip, a check that didn't run then).                                                                                                  |

The limits are a first guess: the first two runs measure the run-to-run noise, and they are set
from it. A GPU, driver or ComfyUI update moves pixels too, so expect a few "look at this" cells
after one. The LLM's answers (outfit, room) can flip on the same picture: read them as answers,
not scores. Each pass is compared only with the accepted run of the same pass.

Above the table, **How far to trust each check** gives each check's flags that were right on the reviewed sets in `docs/consistency`, labelled by eye. On a set that judges every take (the pose set), it also gives the wrong takes the check caught and the right takes it flagged. Each set is shown on its own, because the sets measured the check at different times. A check with no labelled flags says "not measured yet". Pose isn't a column: it is advice only, and its line quotes the held-out test that made it so (see [Consistency checks](consistency-report.md)).

### Accept a run

Only the owner accepts a run, after reading its report:

```bash
npx tsx scripts/testfilm-accept.mts <root>/testfilm-2026-12-10-signin-off
```

It copies the pass's measures, stills and Cast files to `<root>/testfilm-accepted-signin-off`, where the
next run of that pass finds them (or point `TESTFILM_ACCEPTED` at another accepted folder). The
script refuses a folder whose measures are of the other pass. The previous accepted run is kept,
renamed `…-until-<time>` with the measuring time of the run that replaced it; nothing is deleted. Every folder the test film writes starts with `testfilm-`, so its
output never mixes with other real-render runs.

## Tag from a checkout

If you already bumped the version locally:

```bash
npm version minor --no-git-tag-version   # or patch / major
git add package.json package-lock.json
git commit -m "Release v$(node -p "require('./package.json').version")"
git tag "v$(node -p "require('./package.json').version")"
git push origin main --tags
```

Pushing `v*.*.*` runs the same publish path (tests, GitHub Release, image) without a second version bump.

## Install a release

```bash
docker pull ghcr.io/doodersrage/castcut:latest
docker run -d --name castcut --restart=always -p 47832:47832 -v castcut_data:/data \
  -e PROMPT_AUTH_ENABLED=true -e COMFYUI_API_URL=http://<comfyui-host>:8188 \
  ghcr.io/doodersrage/castcut:latest
docker logs castcut   # the one-time setup code for the admin account
```

Open `http://<host>:47832`, create the admin with that code. The session secret is generated into the `castcut_data` volume.

With Compose, use the [`docker/`](https://github.com/doodersrage/castcut/tree/main/docker) folder. For a Docker-host-only install (`-p 127.0.0.1:…`, sign-in off), see [Configuration — Docker](configuration.md#docker): it also needs `-e PROMPT_BIND_HOST=127.0.0.1`.

Images from before the rename (`ghcr.io/doodersrage/llm-prompt-studio`) were removed on 2026-10-18; use `ghcr.io/doodersrage/castcut`. Pin a version with the `vX.Y.Z` tag instead of `latest`. Env vars and Compose: [Configuration & deployment](configuration.md).

## Docker Hub (optional)

The workflow also pushes `doodersrage/castcut` when these repository secrets exist:

| Secret               | Value                                   |
| -------------------- | --------------------------------------- |
| `DOCKERHUB_USERNAME` | Docker Hub user                         |
| `DOCKERHUB_TOKEN`    | Access token (not the account password) |

If login fails, GHCR still publishes and the GitHub Release still goes out.

The first GHCR package is **private** until you open **Packages → castcut → Package settings → Change visibility → Public**.

`write_package` on `ghcr.io/doodersrage/castcut` is an account setting, not an app-code fix. If the Release workflow logs `denied: permission_denied: write_package`, grant this repo's Actions token write access on that package (**Packages → castcut → Package settings → Manage Actions access**) and re-run the failed publish job. GitHub Release assets can still succeed when the image push is denied.

Optional fallback: repo secret `GHCR_TOKEN` (classic PAT with `write:packages`). The Release workflow uses it for GHCR login when set.

## README screenshots

`docs/screenshots/*.png` (`film`, `day`, `phone-day`, `cast`, `story`, `phone-scene`, `cut`, `pose-editor`) are retaken by a script rather than by hand. Start the app, then run:

```bash
npm run screenshots -- --url http://127.0.0.1:47961   # required (or SCREENSHOTS_URL / PROMPT_API_URL); 47832 only with --allow-live-app
npm run screenshots -- --url … --only day,phone-day   # just some of them
npm run screenshots -- --url … --out /tmp/shots       # somewhere other than docs/screenshots
```

The script (`scripts/screenshots.mts`, Playwright) seeds a demo install into the browser the way the e2e specs do: the Cast "Nora" (and Mateo, Sam, Nova), a finished four-moment short, and a three-scene Story. The stills are the bundled samples in `public/samples/`, so you need no demo install and no renders. It shoots in light theme and the Film workspace, at 1440×900 for desktop and 390×844 @2x for the phone. Every API write is stubbed, so nothing is queued or uploaded to the ComfyUI behind the app. With sign-in on, it logs in with `PROMPT_E2E_USERNAME` / `PROMPT_E2E_PASSWORD` (or `PROMPT_ADMIN_*` from `.env.local`). Look at the PNGs before committing them: banners that depend on the server (missing model files, engine health) can still show.

## Notes

- GitHub generates the list under "What's Changed" from the pull requests since the previous published release. The notes above it come from `changelog.d/`. A dry run prints the section without changing anything.
- Source zip/tarball attachments are added by GitHub; there is no npm publish (`private`: true).
- Playwright e2e is not part of the release job: CI runs it on `main`, and the release's first
  step (`scripts/ci-status.mjs`) refuses a commit whose CI run failed, was cancelled, or never
  ran. A `Release vX.Y.Z` commit with no CI run of its own (the workflow's) is judged by its
  parent. Check any commit yourself with `npm run ci:status` (HEAD) or
  `node scripts/ci-status.mjs --sha <sha> [--wait <minutes>]` — exit 0 passed, 1 failed or no run,
  2 still running. Fix `main` before cutting if CI is red.
- If a push to `main` got no CI run at all (GitHub dropped it, for example during an Actions
  outage), start one by hand: Actions → CI → **Run workflow** on `main`, or
  `gh workflow run ci.yml --ref main`. It runs on `main`'s latest commit, and the gate counts it.
  Docs and Release can be started by hand the same way.
