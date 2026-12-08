---
name: e2e-tests
description: Run Castcut's Playwright e2e specs safely — on their own server and data folder, never the user's running app. Use before running any `playwright test` or `npm run test:e2e*` locally.
---

# Running e2e specs locally

`playwright.config.ts` uses `PROMPT_API_URL` (default `http://127.0.0.1:47832`) and, outside CI,
**reuses a server already on that port**. Port 47832 is the user's own app with their real
`PROMPT_DATA_DIR`. A spec run against it writes demo Casts, scenes and settings into their data.

## Rules

- Never run e2e against :47832, and never start a second `next dev` in the main checkout (both
  share `.next`).
- Use a separate copy of the repo (`git worktree add <dir> HEAD`, or `git archive HEAD | tar -x -C <dir>`
  plus the working diff) and a free port, e.g. 47933:
  ```bash
  cd <copy> && PROMPT_API_URL=http://127.0.0.1:47933 \
    NODE_OPTIONS=--max-old-space-size=10240 npx playwright test e2e/scene.spec.ts -g "<name>"
  ```
  The config then starts `npm run dev` there with its own empty data folder (`e2e/helpers/data-dir.ts`).
  `npm run dev` says `-p 47832` itself: in the copy, change the `dev` script's port to the free
  one first (`sed -i 's/-p 47832/-p 47933/' package.json`), or the test server fails to start
  beside the user's app.
- `E2E_PROD=1` runs the specs against a production build (`next build --webpack` + `next start` on
  the `PROMPT_API_URL` port, as CI does) instead of `next dev`. Use it to tell a real failure from
  dev-server noise: on 2026-11-13 "This Day as a script" failed 4 of 4 under `next dev` (cold
  route compiles, lost clicks) and passed 3 of 3 on a build. The build takes a few minutes, and
  `rm -rf .next` first if a dev server used the folder.
- **A local run could reach a real ComfyUI until 2026-12-08.** An earlier version of this note said
  that dead ports kept specs away from the real ComfyUI. That was wrong. Specs put
  `comfyUrl=http://127.0.0.1:8188` in picture links and seeded gallery entries with it, and
  `/api/comfyui/view` (like every route) used the address a request named. So a run on a machine
  whose ComfyUI listens on 8188 read files from it, whatever `COMFYUI_API_URL` the test server had.
  The copy's `.env.local` could also name the real ComfyUI: `playwright.config.ts` reads it, and it
  wins over the config's stand-in default. Since then:
  - the server uses only ComfyUI and Diffusers addresses it is configured with
    (`src/lib/server/engine-addresses.ts`: env, `COMFYUI_POOL`, or saved through Settings by an
    admin) and refuses any other address with a 400;
  - specs use the stand-in's address (`FAKE_COMFY_URL`, `http://127.0.0.1:27942`). A stand-in on a
    port of its own is saved on the test server first (`allowOnTestServer`);
  - **the guard:** `playwright.config.ts` runs `scripts/e2e-comfyui-guard.mjs` before it starts
    the test server, and `e2e/global-setup.ts` runs it again for a reused server. The run refuses
    to start when the test server's ComfyUI address (`COMFYUI_API_URL` after `.env.local`, and the
    `COMFYUI_POOL` members) is not a stand-in's (loopback on 27941–27944) and accepts a TCP
    connection within 1 s. The check only connects. It sends nothing. CI is not checked.

  Leave `COMFYUI_API_URL` and `COMFYUI_POOL` unset for a run, so the config uses the stand-in.
  Still give the LLM a dead port (`LLM_API_BASE_URL=http://127.0.0.1:1/v1`): process env wins over
  `.env.local`, and the guard does not cover the LLM. On 2026-11-13 a run without dead ports sent
  cut-out jobs to the ComfyUI an overnight render was using, and "adult writing" hung on the real
  LLM.

- Heap: about 10 GB. With 6 GB, `next dev` restarts itself under the run.
- Keep runs small (a spec, or `-g` a few tests). Stop the test server when done. RAM is shared
  with ComfyUI, LM Studio and any long render server: running out has killed those.
- `.env.local` in the copy decides features such as adult content (`PROMPT_NSFW_GENERATOR_ENABLED`).
  Specs must pass with it on and off.

## Gotchas

- Buttons and inputs exist before hydration. Early clicks are lost and typed text is wiped.
  Retry until the URL or state changes (`clickUntilAt` in `e2e/scene.spec.ts`), or refill and re-check.
- `seedSettingsCacheOnNextLoad` reseeds on **every** load unless given `{ once: true }`, which
  undoes what a test saved before a reload.
- Next 16 `router.push` writes the URL after child effects run: a `history.replaceState`
  cleanup may need repeating.
- Report failures with their output. Don't call a flaky failure a pass.
