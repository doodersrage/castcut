# Moving work off the page

Long jobs that used to need the page open now run on the server, as server jobs
(`server_jobs`, `src/lib/sqlite/server-jobs.ts`): a page can close and a restart carries on. This
page records what has moved, what still needs the browser and why, and the larger design kept for
later.

## What has moved

| Work                        | Server job                                          | Still on the page                                                                |
| --------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------- |
| The episode writer          | `writer` (`src/lib/day/writer-job-server.ts`)       | Starting it; keeping the draft (unless the autopilot keeps it)                   |
| Narration line reads        | `lines` (`src/lib/film/line-read-job-server.ts`)    | Base-voice auditions and delivery notes; the rest of the cut                     |
| Autopilot steps             | `autopilot` (`src/lib/day/autopilot-job-server.ts`) | Making Cast (plates) and starting the run: one click if the page is closed       |
| Reading a cut's lines ahead | `cut-ready` (`src/lib/film/cut-ready-server.ts`)    | The cut itself: music by scene, the encode request, lines it couldn't read ahead |

The autopilot job keeps the script, confirms Who's who, runs the notes pass and drafts every
scene's shots. It then stops at a **review point**: if a page is watching, the page goes on by
itself; if not, a notice links to the script with its running time and notes, and one click makes
the Cast and starts the run. Scenes edited at the review point are drafted again on the page
(`scenesToRedraft`). It never archives a script to make room: over the script limit it waits and
asks.

## "Then the cut": option B, as built (2026-12-07)

A server run that finishes **done** with "cut the film when it's done" (`run-service-server.ts`,
not paused, cancelled or stopped) is **marked ready to cut** and its lines are **read ahead**:

1. **The shared builder.** "The lines this cut reads, in whose voice" is one pure module,
   `src/lib/film/cut-lines.ts`: narration, a still's line in its speaker's voice (its key, its
   length's key, the narration route's fields), the delivery asks, audio description. Cut's page
   (`useCutRoom` cutNow) builds its lists with it; the server builds the lines it reads ahead with
   it. A test (`cut-lines.test.ts`) checks the page's lists are the same as before the move, and
   `cut-ready.test.ts` that every line the server reads has the key the page builds on the same
   fixture.
2. **What the server reads with** (`cut-ready.ts`): the run's own Scenes of its script with a kept
   take (the run's saved state), keyed as Cut keys them (`scenes:<id>`); the lead and the Cast
   members the run's lines name, **as they were at Start** (the run's bundle: `cast` and the new
   `lineCast`, captured with the bundle); each line's delivery as kept, else the script's note and
   the run's LLM (as the page asks), kept under the page's `delivery:` key so the page uses the same
   one. It does **not** read the synced copies of the settings or the Cast.
3. **Left to the page, and why** (the notice and the run's _What it did_ say how many):
   - _no voice yet_: the speaker has no kept voice; the cut gives them one, and the key names it;
   - _key couldn't be built_: the speaker isn't in the run's bundle (a bundle from before
     `lineCast`), or the line has no delivery (the LLM gave none and the script has no note: the
     key then depends on what the page's LLM says);
   - _not read_: the server tried and couldn't.

   Lines in Cut that the run didn't make (scenes added in Cut) aren't seen; lines edited since are
   simply read again by the page — a key holds the words, the voice, the seed and the delivery, so
   a read kept under an old key is never found under the new one.

4. **Reading:** the existing line-read job (`lines`), started quiet (the cut-ready job says the
   end). A line another job read since a job started is taken as it is, not read twice, so a page
   that cuts meanwhile waits for the same reads instead of making its own.
5. **Ready:** the notice "Your episode is ready to cut" says what was read ahead, what is left and
   why, and about how long the page's cut takes. **The estimate** counts only the page's remaining
   work: laying the cut out (30 s), music by scene (at most a cue a script scene, about 20 s each:
   ACE-Step's ten seconds and its queue), the lines left to the page (about a minute each) and the
   encode from the film's length (4.6× real time, measured 2026-12-02 on a 24-core machine). It is
   an estimate: the cues depend on the shots' feelings, the encode on the machine.
6. **Cut it now:** every page but Cut shows the offer (`ReadyToCutBanner`, the shell's
   `shell.banners` slot); one click opens Cut with `?autocut=1` and the page's own cut runs,
   unchanged. **Not now** hides it for the tab's session. When Cut keeps the film of that Cast's
   script, the mark is cleared. A page watching the run when it ends still goes to Cut by itself,
   as before.

**Voices before the run** (2026-12-07, every run). When the episode autopilot makes the Cast and
starts the run, a Cast member in the script who speaks and has no kept voice is given the base
voice Cut would give them (`giveBaseVoices`, `src/lib/film/base-voices-client.ts`, the function Cut
calls: the same line, sex and seed), kept on their Cast record (`voice: { sample, clip?, clipWords?,
fromClipUrl, base: true, at }`). Who gets one is `membersToVoice` (`src/lib/cast/voice-given.ts`):
anyone with a kept voice — auditioned, recorded, or a base voice already — is left as they are. So
a run's talking clips and its read lines speak in the same voice. The members given a voice are
listed (Script → the autopilot panel, `GivenVoicesList`), each to play, with **Hear other voices**
and **Use my own recording** from Cast → Voice (`CastVoiceChoices`, one copy). The run waits on
them only when someone was given a voice **and** its Animate is "the shots with a line" or "every
shot" (`voicesWaitBeforeRun`): **Start the run** accepts them. The wait reaches the server (the
autopilot job's `voices`, action `voices`): the page asks every 5 s while it waits; once nobody
has asked for 15 s, the notice reads _One click needed: choose voices for … before … renders_, and
the review point lists the same people again. Otherwise the run starts straight away and the list
stays on the panel until Done: a voice changed before the cut changes that speaker's line keys, so
the page reads those lines again and uses the rest as read ahead.

A member who had talking clips made before, without a voice, gets `voiceGivenNote: { at,
scriptName, scriptId? }` on their Cast record (`normalizeCastVoiceGivenNote`), and Cast → Voice says
"Voice given on <date> for <script>. Clips made before this may sound different." _Had clips_ is
read from the Scenes (all Casts'): a take with a clip made before the voice was given, in a Scene
whose line is theirs — the lead's line in their own Scene, or a line given to their name ("Rob
says: …") in anyone's, as Cut reads lines (`spokeInClipsBefore`).

**Stored:** a `cut-ready` job row per run (`server_jobs`): `id` (the run's), `status` (`running`,
`ready`, `cut`, `error`), `castId`, `scriptId`, `label`, `step`, `linesJobId`, `coverage`,
`estimate`, times; read through `normalizeCutReadyMark`. Rows go a week after their last change,
the mark with them. The run's bundle gains the optional `lineCast` (`normalizeRunLineCast`). A
read-ahead stopped by a restart carries on (resumed at start: `src/instrumentation-play.ts`).

## A film keeps the job that made it (2026-12-08)

A finished film keeps the encode request it was made from (`src/lib/video/film-job.ts`): the
same payload `CASTCUT_DEBUG_CUT=1` writes as `cut-debug-<id>.json` (that flag still works), less
`userId`, `requestOrigin` and the cut recipe inside `keepAs` (already on the Gallery entry).

- **Kept on the Cast** (server `keepAs`, or the page keeping it from the server's encode):
  `gallery-media/<owner>/<entry id>/cut-job.json`, beside the film, gone when the entry is
  deleted; the entry gains the optional `cutJobPath`.
- **Cut's render queue:** `cut-renders/<id>-job.json`, kept and removed with the render; the
  entry gains `hasJob`.
- **Rebuild:** `POST /api/cut/renders { rebuild: { entryId } | { renderId } }` lines the job up
  again in the render queue (not kept on the Cast a second time). 404 for a film without one.
- A file, not a row: a job holds every shot's address and can hold `data:` URLs (text cards, a
  logo). Measured: 4 kB for 12 shots, 95 kB for 342.
- Films made before have no job; an older version ignores the file and the new fields.

**Line reads:** every read Cut makes is kept on the server (`read_lines`), asked there first, then
in the browser's `film-read-lines`. A read found only in the browser is uploaded when Cut next uses
it; nothing is imported in bulk.

## Why starting the run needs the page

The run's settings bundle (`captureRunQueueSettings`: shared settings, ComfyUI, workflow files,
queue parameters, sampler memory, plus plates, locations, the pose library and the Scene tool) is
built from this browser's settings. A bundle built on the server could differ from the page's
while the browser holds its own copy of those settings.

**Revisit after the user-data move:** once the server holds the only copy of those settings, a
bundle built on the server can't differ from the page's, and starting the run (and, with a server
path for plates, making Cast) can move to the server too.

## What needs the browser for a real reason

| Part                                                     | Browser API today                       | Server way to do the same                                                      |
| -------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------ |
| Clip and music lengths (`cut-media.ts`, `useCutPreview`) | `<video>` / `<audio>` metadata          | ffprobe (already used by the encoder)                                          |
| Music tempo for beat snap                                | WebAudio `decodeAudioData`              | ffmpeg to PCM, then the same `estimateTempoBpm` (`cut-plan.ts`)                |
| Framing crop (`frameCutStills`)                          | `createImageBitmap` + canvas, JPEG 0.92 | sharp crop. **The JPEG differs slightly**                                      |
| "Is this still wide already" (`imageAspect`)             | `new Image()`                           | sharp metadata                                                                 |
| Widening stills to 16:9 (`widenStillForFilm`)            | The page's ComfyUI queue                | A server graph path, as the server run renders takes; the graph builder shared |
| Text cards (unmade-shot cards, scene cards)              | Canvas text (`cut-text-card.ts`)        | sharp SVG or ffmpeg `drawtext`. **Fonts render differently: a visible change** |
| Making plates (autopilot)                           | The page's ComfyUI queue                | The same server graph path as widening                                         |

## "Then the cut": the design kept for later (option A)

Today a run that finishes with "cut when done" is cut by the page (option B, above: ready to cut,
cut when the app is next open, with the line reads done ahead on the server). Option A cuts on the
server with nobody at the page. It is **kept for later**, in case "the film is ready in the morning
without opening Castcut" turns out to matter.

- **What moves into shared code:**
  - the shot list built from the sources (scenes, Short, Story);
  - the preview timeline the music cues are placed on (from `useCutPreview`);
  - all of `cutFilm`: widening, narration, read lines with voices and deliveries, tight lines
    (speech spans), the voice fit, audio description, the recap, and the encode input.
- **How:** the shared code calls an interface (lengths, tempo, crop, aspect, widen, read,
  deliveries, spans, fit, card, music cue, and the stores). The page and the server each provide
  one.
- **The identical-job test:** an identical job needs identical inputs from those calls. Where the
  browser and the server measure differently (a clip's length from `<video>` against ffprobe can
  differ by a frame), both have to use the server's way: the page also asks the server for lengths
  and tempo, and gets framing crops and text cards from the server. Crops and cards would then
  **change slightly for films cut on the page too** (sharp's JPEG; server-drawn fonts), which is a
  change to how films look and needs the owner's OK. The test runs the shared layout with the
  page's provider and the server's on the upgrade fixtures and on a script with read lines, and
  compares the encode request byte for byte.
- **Store writes:** the server's writes (pinned edits, kept wide stills, Day narration) go through
  a patch queue, as the run's do.
- **Cost:** 8 to 10 PRs: the largest refactor in the app (Cut's page hook), touching every Cut
  film.
- **Risks:** a slip changes every film cut on the page, not just autopilot ones; the small look
  change above; store writes clashing with a page open on Cut; GPU contention at night is
  unchanged.
