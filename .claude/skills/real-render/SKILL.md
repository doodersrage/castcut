---
name: real-render
description: Drive Castcut against a real ComfyUI and LLM with scripts/scene-real-render.mts — scene, script-to-film, consistency and half-hour episode runs. Use for live render tests, overnight episode runs, or measuring render quality and timing.
---

# Real-render runs

`scripts/scene-real-render.mts` drives a real browser through Castcut against the real ComfyUI.
Its header comment lists every phase and setting. Renders take minutes and need the models, so
it's not CI.

```bash
SCENE_BASE=http://127.0.0.1:<port> SCENE_OUT=<dir> SCENE_CASTS=<dir with .castcut.json> \
  npx tsx scripts/scene-real-render.mts <phase> [<phase>…]
```

- **Isolated server only.** Point `SCENE_BASE` at a Castcut started from its own copy of the repo
  with its own empty `PROMPT_DATA_DIR`. Never the user's :47832.
- **Long runs:** serve a production build (`next build`, then `node server.js` in
  `.next/standalone` with `.next/static` and `public` copied in, as the Dockerfile does). A dev
  server grows to several GB overnight and recompiles under a running page. Build in its own
  worktree, since the build writes `.next`.
- **One install:** the browser profile lives in `SCENE_OUT/profile`, so phases run one after
  another on the same install. Each phase's time and problems are appended to `SCENE_OUT/report.json`,
  and screenshots go to `SCENE_OUT/shots`.
- Episode (Part 19): `setup episode epshots eprun epcut`. `eprun` resumes a run after a server
  restart, and `epcut` reuses widened stills and read lines remembered in the profile.
- **Shared machine:** ComfyUI may be running other people's jobs. Never interrupt or clear jobs
  that aren't yours, and never unload LM Studio's model. Watch RAM: an e2e dev server beside
  an episode run has exhausted it before.
- Run long phases in the background and log to a file. Report numbers (times, kept/flagged
  counts) with their source.
- The V2 `script` and `shots` phases are stale (they look for the script importer on Scene; scripts
  live on Script now). For a small script, use `setup episode epshots` with
  `EPISODE_SCRIPT_FILE=<a .fountain>`, `EPISODE_LEAD_NAME=<the Cast's name>` and `EPISODE_NEW_CAST=0`.
- Preview, then its clips: `srvrun` with `SRV_TIER=preview SRV_REBOOT=0`, then `animprev`
  (Animate the previews at Draft; `ANIMPREV_ENGINE=h3` by default), then `animcut` (the script's
  animatic in Cut: clips counted, played, the picture checked to move). The script exits 1 when a phase
  fails ("✗ phase" in its log) and stops there; a check a phase only notes (✗ without "phase") is
  listed under PROBLEMS and still exits 0, so read the log before running the next.
- **Release test film** (App-wide item 5): `testfilm`, on a fresh server and data folder per pass,
  `TESTFILM_SIGNIN=off` then `on` (matching the server's `PROMPT_AUTH_ENABLED`; the on pass signs
  in with `SCENE_PASSWORD`, else `PROMPT_ADMIN_PASSWORD`), `CASTCUT_TEST_SEED` set on the server
  and here. Fixtures in `scripts/testfilm` (made-up Cast, fixed script, the shot list the rules
  draft — `src/lib/film/test-film.test.ts` fails when the rules change it). Writes
  `SCENE_OUT/testfilm.json` and the Cast with their plates to `SCENE_OUT/cast` (the next pass's
  `TESTFILM_CASTS`). Each pass needs a new `SCENE_OUT`. `TESTFILM_STOP_AFTER=<step>` and
  `TESTFILM_SKIP=voice` are for dry runs on stand-ins. Its first real run needs the owner's OK
  (about an hour of GPU), and only on a ComfyUI idle for 10 minutes (the pass refuses a busy one).
