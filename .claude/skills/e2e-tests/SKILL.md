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
- **A failure seen only under `next dev` is not a finding until it fails on `E2E_PROD=1`.** CI
  only runs a build. On 2026-12-10 (#135), with the machine busy (load 40–130), `next dev`'s
  first request to a page took 17–106 s (`curl`: `/queue` 29–66 s, `/day` 103–106 s, `/cut`
  17–40 s), and global setup's 30 s `/queue` load failed twice before a test ran. Simple API
  requests took 0.4–2 s. "Day and Story hand off to Cut" took about 50 s on its first run in a
  server, against 3–4 s on a build. "Make the episode: the autopilot keeps…" failed on its first
  run: the server's writer job finished in about 50 ms, but the page's requests to it (the start
  request in two runs, the status poll in one) got no answer inside the check's 5 s. All four
  tests passed on a build with the LLM at the dead `127.0.0.1:1` address. The autopilot specs
  never ask an LLM: the server's jobs ask the spec's stand-in (`CASTCUT_WRITER_STEPS_URL`,
  `e2e/helpers/fake-writer.ts`), as in CI. To use `next dev` anyway, start it yourself with the
  config's env, request each page the spec visits once (`curl` it), then run Playwright, which
  reuses the server on that port. Expect it to stay less reliable than a build.
- A worktree inside the main checkout (`.claude/worktrees/…`) can fail the build's type check
  on a package that the worktree's own `node_modules` installs without reachable types
  (`onnxruntime-web` in `nudity-classifier-server.ts`). TypeScript then looks in the main
  checkout's `node_modules`, which may hold another version. CI does not see this. Use a worktree
  outside the main checkout, or skip the type check for that local run only, and never commit
  that change.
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

  Leave `COMFYUI_API_URL` and `COMFYUI_POOL` unset for a run, so the config uses the stand-in (only under
  Playwright; a hand-started server needs a dead address).
  Still give the LLM a dead port (`LLM_API_BASE_URL=http://127.0.0.1:1/v1`): process env wins over
  `.env.local`, and the guard does not cover the LLM. On 2026-11-13 a run without dead ports sent
  cut-out jobs to the ComfyUI an overnight render was using, and "adult writing" hung on the real
  LLM.

- Heap: about 10 GB. With 6 GB, `next dev` restarts itself under the run.
- Keep runs small (a spec, or `-g` a few tests). Stop the test server when done. RAM is shared
  with ComfyUI, LM Studio and any long render server: running out has killed those.
- `.env.local` in the copy decides features such as adult content (`PROMPT_NSFW_GENERATOR_ENABLED`).
  Specs must pass with it on and off.

## Dropped connections (#75): reads, the retry count and the connection log

- Playwright sends every API request in a worker (`page.request`, `request.newContext()`, any
  context) through **one** shared keep-alive pool. A new context is not a new connection. The test
  server closes a connection after about 6 s idle, and a request sent on it at that moment fails
  with `read ECONNRESET`.
- A test **read** goes through `apiGet` / `apiHead` (`e2e/helpers/read-retry.ts`): sent again
  once, only on a connection reset (`ECONNRESET`, `socket hang up`), never on a timeout or an HTTP
  error. Each retry prints `[e2e-retry] GET /api/... after ECONNRESET`, and the run ends with
  `e2e read retries: N` (`e2e/helpers/read-retry-reporter.ts`). A count that rises from run to run
  is worth a look. **Writes are never retried.** A test write goes through `apiPost` / `apiPut` /
  `apiDelete`: when no helper request finished in the last 2 s, it first sends one retried read
  (`GET /manifest.json`), so the write goes out on a connection that was just used (if the read
  hit a reset, the one its retry used); the write itself is sent exactly once. Reads inside
  `expect.poll` need it less (the poll tries again), one-off reads after a wait need it.
  `E2E_READ_RETRY=off` turns the retry off, to see the resets.
- **Connection log:** `E2E_CONNECTION_LOG=<file>` plus `NODE_OPTIONS="--import <repo>/e2e/helpers/connection-log.mjs"`
  (on the test runner, which passes both on to the server it starts) writes one line per
  connection close and per failed request, on both sides. `node e2e/helpers/connection-log-report.mjs <file>`
  matches each failed request with its connection: who closed it, and how long it was idle.
  `closedBy` is `peer` (a FIN from the other side), `peer-reset` (no FIN, then EPIPE/ECONNRESET:
  the other side reset it, as Chromium does when a page closes) or `self` (this side: on the
  server, the idle keep-alive timeout at about 6 s). `opener` says who opened it where that can be
  told: `test-runner`, `server-internal` (the server fetching from itself; Node's fetch retires
  those after 3 s idle with `UND_ERR_INFO: socket idle timeout`, which is normal) or
  `browser/other`. The report lists any close by the server that is not an idle timeout.
  In CI it is on by default while #75 is open, and switchable without a code change: set the
  repository variable `E2E_CONNECTION_LOG` to `0` to turn it off (delete the variable, or set
  anything else, to turn it back on). A run started by hand (Actions → CI → Run workflow) with
  **connection_log** ticked has it on even while the variable is `0`. CI's e2e tests run on
  eight machines (jobs `e2e-shard-1` … `e2e-shard-6`, the full suite split in
  `scripts/e2e-shards.mjs`, where a new spec file gets its machine by its name, so don't add it to
  the lists; and `e2e-shard-signin` and `e2e-shard-signin-token`); each
  prints its own report at its end and uploads its log as `e2e-connection-log-shard-N`.
  With `E2E_PAGE_LOG=1` as well (off in CI), the test workers add each page's navigation start
  and commit, page and context closes, and the browser's failed requests (`net::ERR_ABORTED`)
  to the same file (`e2e/helpers/page-event-log.mjs`), and the report lines each browser reset
  up with the nearest one. On 2026-12-08 two runs had 13 of 22 and 21 of 31 resets within 50 ms
  of one (about 15 % by chance): the browser drops a page's unanswered requests as it navigates
  away or its context closes.

## Gotchas

- Buttons and inputs exist before hydration. Early clicks are lost and typed text is wiped.
  Retry until the URL or state changes (`clickUntilAt` in `e2e/scene.spec.ts`), or refill and re-check.
- `seedSettingsCacheOnNextLoad` reseeds on **every** load unless given `{ once: true }`, which
  undoes what a test saved before a reload.
- Next 16 `router.push` writes the URL after child effects run: a `history.replaceState`
  cleanup may need repeating.
- Report failures with their output. Don't call a flaky failure a pass.
