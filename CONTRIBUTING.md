# Contributing to Castcut

Thanks for taking a look at Castcut. This is a fast-moving, mostly solo-maintained
project, so the bar for contributions is less about process and more about not breaking
the things CI already checks for you.

## Getting set up

Requires **Node.js 22+** (see `.nvmrc`).

```bash
npm install
cp .env.example .env.local
npm run dev
```

App runs at [http://localhost:47832](http://localhost:47832). Most tools work without a
live ComfyUI/LLM backend for UI-only changes, but queuing anything real needs
`COMFYUI_API_URL` pointed at a running ComfyUI instance — see
[docs/configuration.md](docs/configuration.md).

## Before you open a PR

Run what CI runs, in this order, so you catch problems before pushing:

```bash
npm run lint     # eslint + the client/server import boundary check
npm test         # node's built-in test runner over scripts/run-unit-tests.mjs
npm run build    # next build
npm run size      # size-limit budget check
```

One test file: `node scripts/run-unit-tests.mjs src/lib/day/scenes.test.ts`. Unit tests never reach a
real service: the runner refuses every connection except to servers the test started itself.

If you touched anything in `e2e/`, or a flow those specs cover (gallery, Play/Roleplay,
auth/heal/workflow-editor), also run the relevant Playwright suite:

```bash
npm run test:e2e:gallery
npm run test:e2e:play
npm run test:e2e:ops
```

CI runs these against a production build. Locally, run them with `E2E_PROD=1` as well
(`next build --webpack` + `next start` on the `PROMPT_API_URL` port). Under `next dev`, pages
compile on their first visit and every request is slower, so tests can time out where CI passes.
Check a failure seen only under `next dev` on a build before treating it as real (#135). Never
point a run at port 47832 or at your own data: `.claude/skills/e2e-tests/SKILL.md` has the setup.

There's also `npm run test:e2e:a11y` — an axe-core smoke pass over Generate, Gallery,
Compose, Inpaint, and the Workflow editor, failing only on `critical`/`serious` impact
violations (`moderate`/`minor` findings are logged, not failed, to avoid drowning in
pre-existing noise). It runs on every push and PR too — the catch-all `npm run test:e2e`
step at the end of the CI `e2e` job scans all of `e2e/` with no path filter, so
`accessibility.spec.ts` rides along with it — but it's not a named, isolated step, so a
failure there surfaces mixed in with whatever else that last step covers. Run it locally
with the narrower command above against any page you touch that has non-standard
interaction (canvas, drag-and-drop, custom widgets) for a clearer signal before pushing.

Every CI e2e step runs with sign-in off, then `npm run test:e2e:signin` runs the main paths
(`e2e/sign-in-paths.spec.ts`: render a still, a run on Script, Render the short, animate, cut a
film, export) again with sign-in **on**, from pictures kept on the server. Server code that reads
the app's own media (`/api/gallery/media/…`) must read it from the store as the request's user
(`fetchFilmShotBytes` / `serverPictureIo` with `userId`), never over HTTP to the app: that request
has no session, and with sign-in on it is refused. CI runs the sign-in specs a second time with
`PROMPT_API_TOKEN` set too, which refuses such requests in the same way. To run it locally, give the server
`PROMPT_AUTH_ENABLED=true` with `PROMPT_ADMIN_USERNAME` / `PROMPT_ADMIN_PASSWORD`, and the same
two to Playwright.

A pre-commit hook (husky + lint-staged) already runs `eslint --fix` and `prettier --write`
on staged `.ts`/`.tsx` files, so most formatting nits are handled for you automatically.

A pre-push hook runs `npm run check:private-names`: no real Cast name from a user's data in
tracked files or in the commit messages being pushed. The names are listed in `.private-names`
(git-ignored, one per line) on the machine that has them, and never committed or uploaded.
Without that file (and in CI) the check says it skipped. To check a pull request's text before
posting it, pass it as `PR_TITLE` and `PR_BODY`.

### The client/server import boundary

`npm run lint` includes `scripts/check-client-server-imports.mjs`, which enforces that
server-only code (anything touching secrets, the filesystem, or `server-only`-marked
modules) never gets pulled into a client bundle. If lint fails here, it's almost always
an import that needs to move behind an API route rather than being called directly from
a client component.

## Commit style

History loosely follows [Conventional Commits](https://www.conventionalcommits.org/):
`feat(scope): ...`, `fix: ...`, `docs: ...`, `test: ...`. Scope is optional but helpful
when a change is localized (`compose`, `gallery`, `desktop`, etc.) — it's what
[CHANGELOG.md](CHANGELOG.md) generation keys off of. Squash-merge is fine; just keep the
final commit message descriptive, since it's what shows up in release notes.

## Where things live

- `src/app` — Next.js routes (one folder per tool page)
- `src/components`, `src/hooks`, `src/lib` — shared UI, hooks, and server/shared logic
- `docs/` — user-facing docs, published via [GitHub Pages](docs/README.md) (`npm run docs:serve` to preview locally)
- `e2e/` — Playwright specs
- `desktop/` — Tauri-based desktop packaging (macOS/Windows/Linux installers)
- The optional Diffusers engine (Python) lives in its own repo, [castcut-diffusers](https://github.com/doodersrage/castcut-diffusers)

[docs/architecture.md](docs/architecture.md) has the fuller map if you're navigating for
the first time.

## Reporting issues and asking questions

Use GitHub Issues with the **Bug report** or **Feature request** templates when
they fit. A plain description still works: what you expected, what happened, and
(if it's relevant) OS, install path (desktop / Docker / `npm run dev`), model/engine,
and a redacted Heal or queue log. Screenshots or a gallery/queue export help for
anything visual.

## License

Contributions are accepted under the project's [MIT license](./LICENSE).
