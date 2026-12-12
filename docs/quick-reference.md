# Quick reference

Routes, workspace modes, keyboard shortcuts, and common npm commands. For narrative guides see [operator](operator.md) and [Film guide](play-guide.md).

---

## Workspace modes

Castcut has three levels:

| Level | What it is for | Where |
| --- | --- | --- |
| **Film** (default) | Everyday filmmaking — Cast, Outfit, Short, Script, Story, Shot, Cut and Gallery | Film dock: Film · Short · Outfit · Story · Script · Shot · Cut, then Cast · Gallery; the rest under More (on a phone: Film · Short · Shot · Cut · Gallery · More, with Outfit and Story under More; on a tablet: Film · Short · Outfit · Story · Shot · Cut · More) |
| **Studio** | More control — prompts, references, model settings, every tool | Sidebar groups; the film in progress stays at the top of the sidebar with its next step and **Back to Film** |
| **More tools** (inside Studio) | Specialist tools, workflow graphs, integrations | Studio's *More tools* group, ⌘K, Settings → All settings |

Switch in **Profile → Appearance**. Older saved modes map over: Simple → Film, Full → Studio.

---

## Film pages

| Page | Route | What it's for |
| --- | --- | --- |
| Film | `/play` | Start or resume a film on a Cast lead (`?character=`) |
| Cast | `/characters` | Characters: looks, plates, voice, places, films (`/characters/<id>?media=films`) |
| Outfit | `/fitting` | Clothing, shoes, try-ons, the dressed plate (`?character=&wardrobe=`) |
| Short | `/day` | A short's moments, stills and clips (`?character=`) |
| Script | `/script` | Import or write a script, plan its shots, run them |
| Story | `/story` | Scene by scene: pick what happens next (`?character=`) |
| Shot | `/scene` | One shot: takes, keep the best, make it move |
| Cut | `/cut` | Put the film together: order, trim, colour, sound, titles, export |
| Film Director | `/production` | The whole production at a glance; runs and their logs |
| Phone view | `/m` | The same film workflow on a phone (`/m/film` is the Film page) |

Legacy: `/moodboard` opens the Cast's looks on its Cast page.

---

## Core tool routes

| Tool | Route |
| --- | --- |
| Dashboard | `/dashboard` |
| Generate | `/` |
| Gallery | `/gallery` |
| Queue | `/queue` |
| Video | `/video` |
| Studio | `/studio` |
| Settings | `/settings` |
| Workflow editor | `/workflow-editor` |
| Mobile companion | `/m` |

Legacy: `/duo` → Character · `/random-scene` → Generate.

The classic prompt and image tools (Format, Variations, ControlNet and others) are in
[Prompt Studio](https://github.com/doodersrage/prompt-studio).

---

## Keyboard & palette

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` / `⌘K` | Command palette — tools, heal, recent gallery, continue |
| Gallery review | `1`–`5` rate (review mode) |
| Gallery Compare (clips) | `Space`/`K` play · `←`/`→` one frame · `I`/`O` loop in/out · `X` clear loop · `1`–`4` hear that clip · `0` mute all |
| Escape | Close modals / lightbox |
| `Alt+Shift+Z` (`⌥⇧Z`) | While an **Undo** notice shows: undo it, unless the cursor is in a text field (Tab also reaches its button; the notice doesn't fade while the pointer or focus is on it) |

Command palette sections: **Continue**, **Tools**, **Settings**, **Heal & ready**.

---

## npm scripts (local dev)

```bash
npm ci && cp .env.example .env.local
npm run dev              # http://localhost:47832
npm run build && npm start
npm test                 # unit + compose exposed validate
npm run test:e2e:ops     # auth, queue recovery, workflow, Play glue
npm run docs:serve       # this site at http://127.0.0.1:8000
npm run prompt:cli -- --help
```

CI runs lint, test, build, Playwright on push — see [performance guide](performance/guide.md).

Running Playwright against your own production server? Build and start with the **same**
`NEXT_PUBLIC_*` values (e.g. `NEXT_PUBLIC_PLAYWRIGHT=1` for both `npm run build` and `npm start`).
They're baked into the browser bundle at build time, so a mismatch renders differently on server
and client and shows up as React hydration error #418 on every page.

---

## Docker (production)

```bash
cd docker && cp .env.example .env   # edit: ComfyUI, LLM, sign-in password + secret
docker compose up -d --build
```

Opens on your network at `http://<docker host>:47832` with sign-in. Plain `docker run`, a Docker-host-only setup, and moving an install in: [configuration — Docker](configuration.md#docker).

---

## Releases & desktop

| Channel | Link |
| --- | --- |
| Latest release | [GitHub Releases](https://github.com/doodersrage/castcut/releases/latest) |
| Container | `ghcr.io/doodersrage/castcut:latest` |
| Desktop | `.dmg` / `.exe` / `.deb` — [desktop.md](desktop.md) |

Cut a release: [releasing.md](releasing.md).
