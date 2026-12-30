# Known limitations

Facts that are each documented somewhere already (feature pages, `.env.example`
comments, changelog entries), collected here in one place because "what does this
_not_ do" tends to be exactly what a first-time visitor looks for before investing
setup time, and it's easy to miss when it's scattered across a dozen feature bullets.

## Product focus (near-term)

- **ComfyUI remains the core**; Diffusers stills and cloud engines (Fal / Replicate /
  Grok / Gemini / ChatGPT / Runway / Luma when configured) stay supported as optional
  paths. Prefer reliability and UX for Play first-run, character consistency, Heal &
  ready, and film assembly — but the cloud model matrix is actively maintained in
  Settings → Inference engine (new presets and providers land there).
- **2.0:** local Cast face lock + pinned Cast LoRAs across the full film loop (Look,
  Outfit, Short/Story desk + mobile, Video continue-reel, Prove-it), Heal seeds identity
  packs, Film chrome Identity ready, cinematic Cut options on Short/Story. Outfit/Short/Story
  share BYO clothing packshots (durable browser KV) and Image 3 pose stick-figures with a
  photoreal lock (anime when Settings says so). Short/Story pose uses Image 3 Edit only —
  pose guides never attach ControlNet (CN locked Cast clothes onto nude stills). Intimate
  Duo stills can still merge limbs or invent ghost hands on hard close-contact beats —
  queues bias toward clearer stances and HANDS locks, but Edit models are not perfect.
  Rapid AIO stills can look plastic — enable **Skin refine** on Short/Story (or Settings →
  Comfy → Auto-improve) for an automatic UltraReal/Klein soft-pass; the refine model must
  be installed/mapped like any other queue model.
  Diffusers video stays parked.
- **A short is 2, 3, 4, 6 or 8 stills.** Longer shorts add a second moment inside a daypart
  ("Late morning", "Late night") with its own later-hours activities on every mood; themed
  remixes script the four base moments only (late moments keep their own plan).
- **Auto-review stills** judges face coherence, hands, outfit, and head-count from a single
  image with a vision LLM, and a weak vision model will miss subtle defects. Identity is
  **measured** only when ComfyUI has **ComfyUI_FaceAnalysis** (InsightFace): solo stills are
  scored against the plate and rerolled below the face-match bar; without the pack the
  vision reviewer's identity pair stays a warning. The pose check likewise needs
  **comfyui_controlnet_aux** (DWPose). Both bars (50% pose, 30% face) are starting values.
  The gesture / posture questions, the adult check and the shoe check need a vision model and
  are skipped without one — except the adult check: without it, adult stills stay hidden and
  wait for it, never shown unchecked, and ordinary stills are shown but can't leave the app.
- **A clean read by the picture check isn't enough for a still to leave the app.** The stills
  Castcut makes, and ones whose job isn't known, are also asked about age and bare skin by the vision
  model, once. With no vision model they wait. A clip follows the still it was made from.
- **Work from before v4.88.0 is asked about once more.** Pictures, clips and films that the full
  adult check passed in an earlier version are asked again the first time they leave the app. The
  first export or backup of older work can take longer, or leave some out until they have been
  checked. Keep the vision model running for it.
- **The picture check is a second trigger, not a guarantee.** The local nudity classifier
  (Falconsai ViT, threshold 0.1) that sends a take to the adult check whatever its prompt said
  missed 0 of 34 nude stills and 0 of 13 nude clips on 160 labelled pictures from one real
  gallery — a small sample — and flags some clothed pictures (6 of 73 neither nude nor
  revealing). A clip is read on about one frame a second (at least 8), so a brief moment between
  frames can be missed. A cloud engine's clip is read on one frame the page can fetch. Takes made
  before it came in are read in the background while the app is idle, or when they are about to
  leave the app. With no model and no network, every take waits
  for the LLM's adult check.
- **A server run's clips** are checked on the server as they land, before their shot shows
  them. A still the adult check holds is not animated (the run says "clip failed: its still is
  held for the adult check; showing the still"). A clip is held while its still is held, now or
  later, and the picture check reads it as above. A flagged clip goes to the adult check on its
  highest-scoring frames whatever its still's mark: a pass lets it go, a fail withholds it (the
  shot shows the still), and a check that can't run (no model, no vision model) keeps it held. A
  held clip plays for its owner but can't leave the app: films, Cut renders, packages, editor
  projects, review links and cloud uploads refuse it, and ZIPs and backups leave it out.
- **A film's sounds are held with their source.** A line read in a kept voice, or another sound the
  app made, is held while the clip it was made from is. The film says which line it is. Your own
  music and recordings are left alone.
- **A kept film is held whenever one of its shots is**, including a shot held after the film
  was cut, on every route that sends it out. A film kept before this release follows its shots
  once the Gallery sends it to the server again; review links read its cut each time.
- **A finished film waits when a file in it was never checked and can't be read.** Its download and
  its review link say so. This happens when ComfyUI can't be reached, or no longer has the file and
  Castcut keeps no original. When the file can be read again, it is checked, and the
  film can leave once it passes.
- If you delete a picture before its check has been answered, a converted copy of it can keep waiting.
- **Save poster** is a center-crop of one existing still (optionally with the film title
  over it) — there is no separate poster render or frame grabbed from a motion clip.
  **Cut titles and captions** need an ffmpeg with drawtext and a font (Docker ships
  ffmpeg 9 and DejaVu; set `FILM_FONT_FILE` elsewhere); without them the server cut encodes without text,
  and the browser fallback always draws them.
- **The browser fallback** (no ffmpeg on the server) records the pictures only: no sound,
  subtitles, look, LUT or shot match. The cut says so when it finishes; install ffmpeg on the
  server (or set `FFMPEG_PATH`) for the full film.

## What a run does differently from the page

A run renders its takes on the server with the page's own settings, sent when the run
starts (settings parity, 2026-12-13). A few things stay on the page:

- **Kept seeds for a pose aren't reused.** The page sometimes reuses a seed you kept for a pose
  layout. Choosing one moves a saved rotation in this browser, which runs don't do, so a run's
  take draws a new seed. The design kept for later, not built: the page would choose the kept
  seed when the run starts and send it in the run's bundle. Nothing shows it's needed yet, and it
  would change which seeds a run uses, so it waits for before/after examples.
- **Browser plugins' queue hooks don't run.** Runtime plugins (More tools → Plugins) can change a
  take's prompt, negative, denoise or cfg, or stop it, when it is queued from the page. They don't
  apply to runs. Server plugins (installed under the server's data folder) run their queue
  hooks on both.
- **No waiting, and no installing, before a take.** The page can hold a Max-quality take until
  ComfyUI is idle; a run queues it straight away. The page's workflow check can install a missing
  custom node; a run doesn't install anything. A take that needs a node ComfyUI doesn't have isn't
  queued: the run pauses, and its status says which node is missing ("…’s take wasn’t queued:
  Workflow node type “…” is not installed in ComfyUI…"); What it did keeps the same reason. It
  tries that take again by itself after a while; the third miss in a row fails the Shot.
- **No moving the identity picture to another host.** When the ComfyUI holding the identity
  picture is down, the page uploads it again to a live host in the pool and tries once more. A run
  uses one ComfyUI (below): a picture that ComfyUI has lost is put back from the app's own copy,
  and if it can't be, the take isn't queued and the run pauses, naming the picture in its status
  and in What it did, and tries again the same way.
- **One ComfyUI per run.** On the page, a take can go to any host in the ComfyUI pool (and the
  preferred pool host). A run doesn't use the pool's load balancing or the preferred host: it
  renders on the ComfyUI its settings name, if this server is set up with that address, and on the
  server's own ComfyUI if not; then What it did says so once: "Rendered on a ComfyUI this server is
  set up with: an address in this run's settings isn't one of them."

## Generation engines

- **A run keeps the local LLM loaded, and ComfyUI has less room for it.** While a run
  renders, a same-machine LLM (LM Studio) stays loaded between its checks instead of unloading
  after 10 s idle; when the last run ends, the model the run loaded is unloaded (one already
  loaded by hand or by another app when the run started is left alone). Measured on 24 GB (9 jobs × 3 tries,
  with and without; LLM about 7 GB, ComfyUI peaking at about 24 GB either way, no
  out-of-memory): about 10 s more per H3 reference clip, a few seconds per LTX clip, stills
  unaffected. ComfyUI's peak was at the card's limit in nearly every job, so a take that runs
  out of memory is retried once with the run's own model unloaded (models loaded by hand or by
  another app are left loaded, and named if the retry runs out of memory again) and counted in the run's **What it did**.
  Only runs rendered on the server do this (every run starts there now); the hold is per server
  process, so a restart mid-run leaves the model to unload by itself after an hour idle.
- **Diffusers is an optional stills sidecar — not the product bet.** txt2img/img2img
  through Diffusers works for stills, but the film steps (Short, Story clips, Cast video)
  always routes through ComfyUI or a cloud engine. Further Diffusers parity beyond the
  documented stills surface is **parked**; hard non-goals (PuLID, FaceDetailer, Dynamic
  VRAM, Boogu/GGUF, video, etc.) stay on Comfy.
- **Cloud clip support varies by provider.** Fal, Replicate, Grok, Gemini, Runway,
  and Luma can queue clips (T2V/I2V/extend, provider-dependent); ChatGPT is stills
  only. Luma is **clips only** (Ray 3.2) — stills queue returns a clear error so you
  switch engines. Every cloud engine above is listed in Settings →
  Inference engine with model datalists — pick an engine, paste a key (or use the
  server env key), then choose stills / clip models from the suggestions. Check a
  provider's row before assuming clip or extend support.
- **Luma: built from its docs, not run against the live API.** The Luma adapter uses
  Luma's new Agents API (`agents.lumalabs.ai`, ray-3.2), written from Luma's published
  docs and tested only against a stand-in. If you use it, please report any problem, with
  Luma's error message.
  - **Key:** Luma's new API needs a key from platform.lumalabs.ai (new keys start
    `luma-api-`); an older Dream Machine key may not work.
  - **Start picture:** sent to Luma itself — inline, or through Luma's Files upload when
    large. Nothing links back into the app, so it works on a local install and with
    sign-in on.
  - **Extend** carries on only a clip Luma made; any other clip continues from its last
    frame.
  - **Lengths:** Luma's docs give 5 s or 10 s from text, and 5 s from a picture or an
    extend. The app shows that, but sends whatever length you pick; if Luma refuses, its own
    error is shown.
  - **Not offered:** Ray 2 and Ray 2 Flash (the new API doesn't take them), a seed, a
    negative prompt, or 4K (1080p at most).
  - **Checking it live:** anyone with a key can run `scripts/luma-live-check.mts`. Put
    `LUMA_NEW_KEY=` (and optionally `LUMA_OLD_KEY=`) in a file only you can read, then run
    `node --import tsx scripts/luma-live-check.mts <file>`. With no flag it makes only free
    checks, since Luma doesn't charge refused requests: does each key work, and does Luma
    refuse a 10 s clip from a picture? `--render` adds three small real renders
    (text-to-video, image-to-video, extend: about 90 credits). Keys are never printed.
- **Cloud identity lock is not the same feature as local identity lock.** Local
  ComfyUI uses IP-Adapter / InstantID / PuLID for face consistency. Cloud engines
  never get Comfy IP-Adapter — they use either a documented multi-ref face
  reference (when the endpoint supports it) or a weighted identity prompt, which
  is a real fidelity difference, not just a routing detail.
- **Cloud Compose transfer is single-reference by default.** Multi-image transfer
  (pose/scene/outfit donors from Images 2–4) works locally; on cloud it only works
  through a documented multi-ref edit model (Fal Kontext multi, FLUX.2 edit,
  nano-banana edit, or Replicate's multi-image Kontext) — otherwise transfer stays
  blocked rather than silently degrading to single-image behavior.

- **A job ComfyUI lost is queued again by hand.** When ComfyUI restarts or its queue is
  cleared mid-render, Castcut asks it about the job once more per session, then marks it
  **Lost** in the Queue (*Job not found — ComfyUI no longer has it… Queue it again*). Use
  **Retry** on the take, the moment in Short or the Queue row; there is no "retry every lost job"
  button. The real-engine runs of M6 (V2, V3: about 150 takes) lost none, so it stays a manual
  step for now.

## Specialty tools (parked)

- **Topics, Audio, Mesh, Logo, and legacy Pet/Fantasy/Background pages are parked.**
  They remain reachable via ⌘K / direct URL / Character page switcher, but live under
  the sidebar **Extras** group (collapsed by default in Studio). The flagship product
  surface is the Film loop plus Generate / Edit / Video / Gallery.

## Backup and data

- **Two backup mechanisms cover different scope — don't assume one implies the
  other.** The browser's one-click **Export backup** (Settings → Overview / Data)
  is the full picture: history, settings, gallery, ComfyUI config, presets, and
  the rest of `studio-extras`. The server-side automatic snapshots
  (`SERVER_USER_MAINTENANCE=true`) only capture prompt history and gallery per
  user — not settings, workflows, or LoRA jobs. Turning on scheduled maintenance
  is not a substitute for occasionally running the full browser export.
- **Server storage is opt-in.** Without `PROMPT_DATA_DIR` set, everything lives in
  browser storage on one machine/browser — no auth, no multi-device sync, no
  server-side backup snapshots are possible at all.

## Auth

- **No SSO/OAuth.** Accounts are username + password, optionally with TOTP 2FA.
  There's no external identity provider integration if that's a requirement for
  your deployment.
- **Auth-off is localhost-only.** Network-exposed signals (`PROMPT_EXPOSED`,
  all-interfaces bind, or a non-loopback `PROMPT_API_URL`) fail startup unless
  auth is enabled with real secrets (or `PROMPT_ALLOW_INSECURE_AUTH=1`).
- **Auth-on refuses insecure defaults.** With `PROMPT_AUTH_ENABLED=true` the
  session secret is generated into the data folder when none is set; if that
  folder can't be written, or `PROMPT_ADMIN_PASSWORD` is `admin`, the process
  exits at instrumentation time instead of signing cookies with a hardcoded
  secret or keeping the admin on `"admin"`. There is no built-in password: with
  none set, the first admin is made on the sign-in page (with a setup code from
  the server log when the server is network-exposed).

- **ComfyUI files belong to who made them.** With sign-in on, a picture, clip or upload in
  ComfyUI is served only to the account that queued or uploaded it (work from before sign-in, and
  scheduled batches, are everyone's). A file the app can't trace to anyone — made directly in
  ComfyUI, or by Castcut before this release and named by no one's saved data or Gallery — belongs to the
  administrator (on a one-account install, that account); anyone else gets "not found". The same
  goes for a job's history and workflow. Such a file is checked the first time it is opened (the
  picture check, then the adult check if it flags it or can't read it; ComfyUI's folders are never listed): the
  administrator sees it meanwhile, but it can't leave the app (films, exports, review links,
  backups) until it is cleared, and a file the check withholds goes to no one. With neither the
  picture check's model nor the vision model available, it stays held. Sound files are not read by the picture check.
  The rule is being extended to more routes (see #138).

## Testing and platform

- **The accessibility check covers the Film loop plus high-traffic tools, and only
  two severities.** `npm run test:e2e:a11y` (`e2e/accessibility.spec.ts`) checks
  Generate, Gallery, Compose, Inpaint, Workflow editor, Film, Outfit, Short,
  Story, Cast, and Phone view routes for `critical`/`serious` axe-core
  violations — it does ride along in CI (the catch-all `npm run test:e2e` step
  at the end of the `e2e` job scans all of `e2e/`), but not as its own named,
  isolated gate, and a clean run says nothing about `moderate`/`minor` findings,
  which are logged rather than failed.
- **Linux AppImage is slower than the `.deb` on non-Ubuntu distros.** The
  AppImage embeds Ubuntu's WebKit; on Arch/Fedora and similar rolling distros it
  can feel sluggish compared to the `.deb`, which uses the system WebKit. See
  [docs/desktop.md](desktop.md).

## Where to look for anything not listed here

This list isn't exhaustive — it's the set of gaps that seemed likely to surprise
someone, not a full changelog of missing features. [docs/features.md](features.md)
is the actual feature-by-feature source of truth; if something's ambiguous there,
that's more reliable than this page.
