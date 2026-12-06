# Moving work off the page

Long jobs that used to need the page open now run on the server, as server jobs
(`server_jobs`, `src/lib/sqlite/server-jobs.ts`): a page can close and a restart carries on. This
page records what has moved, what still needs the browser and why, and the larger design kept for
later.

## What has moved

| Work                 | Server job                                          | Still on the page                                                          |
| -------------------- | --------------------------------------------------- | -------------------------------------------------------------------------- |
| The episode writer   | `writer` (`src/lib/day/writer-job-server.ts`)       | Starting it; keeping the draft (unless the autopilot keeps it)             |
| Narration line reads | `lines` (`src/lib/film/line-read-job-server.ts`)    | Base-voice auditions and delivery notes; the rest of the cut               |
| Autopilot steps      | `autopilot` (`src/lib/day/autopilot-job-server.ts`) | Making Cast (plates) and starting the run: one click if the page is closed |

The autopilot job keeps the script, confirms Who's who, runs the notes pass and drafts every
scene's shots. It then stops at a **review point**: if a page is watching, the page goes on by
itself; if not, a notice links to the script with its running time and notes, and one click makes
the Cast and starts the run. Scenes edited at the review point are drafted again on the page
(`scenesToRedraft`). It never archives a script to make room: over the script limit it waits and
asks.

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
| Making Cast plates (autopilot)                           | The page's ComfyUI queue                | The same server graph path as widening                                         |

## "Then the cut": the design kept for later (option A)

Today a run that finishes with "cut when done" is cut by the page (option B: ready to cut, cut when
the app is next open, with the line reads done ahead on the server). Option A cuts on the server
with nobody at the page. It is kept here in case "the film is ready in the morning without opening
Castcut" turns out to matter.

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
