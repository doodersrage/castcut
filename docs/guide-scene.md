# Shot

One shot, exactly as you want it. Open **Shot** (`/scene`, on the phone `/m/scene`) from the
Film bar (between Story and Cut, on desk and phone), Play (**One shot**) or the Cast page
(**Shot**). It is optional — not a step of the film.

A shot is a [Short](guide-day.md) slot on its own: the same slot controls and the same still
engine, without Short's planning (no moments across the day, no Suggest moments, no auto beats). Every
fix to Short's stills — the pose check and its redos, the close-shot crop, duo placement, the
keeper stand-in plate, the Camera row — applies to a shot too.

## The page

On a desk the shot and its takes sit side by side — edit on the left, the takes (and Make it move)
on the right, kept in view while the form scrolls.

| Part             | What's in it                                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shots**        | The Cast's saved shots, each with a dot: green when a take is kept, amber when it still needs one; **New shot** starts one                                                                                                                                     |
| **The shot**     | Name · Time of day · Mood, People, Weather, Quality, Advanced (the clip engine is in there) · the slot editor (Setting, **Location**, Beat, **Story state**, line, narration, pose with the 3D editor and Camera row, look, engine, clothing, setting presets) |
| **Takes**        | The take on the card (with its ⋯ tools) · every take as a card — **★ Kept** on the one Cut uses; hover a take for **Keep** and **Reject**; **Compare takes** for two side by side                                                                              |
| **Make it move** | From the kept take: **Animate**, **Copy moves…**, **Direct a move…** (the Director), **Continue shot** · **Cut →**                                                                                                                                             |
| **Action bar**   | Kept at the bottom of the screen: **Another take** · **Redo · same seed** · **Animate** · **Send to a Short moment** · **Cut →**                                                                                                                                     |
| **Run**          | A run's panel and controls, once one is prepared (on [Script](#script)) · **Script →** opens the Script page, on the script this Shot came from                                                                                                                |

Keys (not while typing): **← →** the take before / after onto the card, **K** keeps it, **X**
rejects it, **N** another take, **[ ]** the shot before / after — in its script's order for a shot
of a script or a short (the order Cut plays it in), in the order they were made for one made here.

**The shots either side.** A shot of a script or a short shows, at the top of **Takes**, the kept
still of the shot before it and the shot after (its newest take, dimmed, when none is kept yet), so
a take is chosen beside what it cuts from and to. Tap one to open that shot. A shot made here, with
no script, shows nothing extra. On a phone they sit in a short row above the card.

## On a phone

**Shot** is in the phone's bottom bar (between Story and Cut), and `/m/scene` has its own layout
for one thumb:

| Part                     | What's in it                                                                                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shots**                | The Cast's shots as a swipeable row of tiles, **New** beside it                                                                                                                                                                          |
| **Name · Time**          | The shot's name (and **Delete**, with a confirm), the time of day as four buttons                                                                                                                                                        |
| **The card**             | The take on the card (live preview while it renders, its ⋯ tools)                                                                                                                                                                        |
| **Takes**                | One swipeable strip: tap a take to put it on the card (_On card_), **☆ Keep** / **×** under each                                                                                                                                         |
| **Shot · Mood · Engine** | A short summary; each row opens a bottom sheet — the slot editor (setting, beat, pose with the 3D editor and Camera row, look, engine, clothing), Mood & people (mood, Playful, People, partner, weather, quality, Advanced), the engine |
| **Make it move**         | The kept take and its clip; **Animate**, **Copy moves**, **Direct**; **Send to Short…** (a sheet listing the moments of the Cast's short) and **Cut →**                                                                                               |
| **Action bar**           | **Edit shot** and **Queue a take** / **Another take**, pinned above the bottom bar while the page scrolls                                                                                                                                |

Every control is at least 44 px; the sheets are bottom sheets that fit the screen (on a phone
held sideways they open as a drawer on the right). The 3D pose editor and the Director take touch:
drag a joint or empty space to orbit, two fingers to pinch. Nothing on the page needs hover.

## Takes

Render the shot as often as you like; each finished take is listed under it. Tap a take to put it
on the card; tap **☆ Keep** to keep it (tap again to let it go). Cut uses the kept take, and Make
it move starts from it. **×** drops a take from the shot — it stays in the Gallery. Clicking the
take on the card (or the kept take under Make it move) opens it full size: its clip when it has
one, playing, else the picture.

A dropped take waits under the takes in **Recently deleted takes** for 14 days: **Restore** puts it
back where it stood, kept again if it was the kept take and nothing else is kept since.

**Good** and **Reject** judge a take without rendering it again. A rejected take leaves the strip
(**Show n rejected** brings them back, **Restore** puts one back); the kept take can't be rejected.
**Compare takes** shows two side by side with how each was made.

The **i** on a take says how it was made: the engine and model, the seed, the prompt, the
references and the time it took — read from its Gallery entry, with **Open in ComfyUI** when its
graph is stored. **×** on the kept take asks first, and says what Cut loses with it (a shot that
plays it, unless that shot is pinned — see [Film](guide-film.md#when-a-shot-gets-a-new-take)). Deleting a shot says the
same.

### Rating and notes

Under each take: **stars** (1–5; the same star again clears) and a **note** ("hands wrong", "best
face"). **1–5** on the keyboard rates the take on the card. **Compare** shows each take's stars and
note beside it.

## Locations

Locations are on the Script page, under the scripts.

**Locations sheet** (above the list) opens every location's photo, setting, look and the shots set
there on one page to print or save as PDF.

A place the film goes back to — the corner café, her sister's flat — described once, so every
shot set there shows the same room instead of a new one each time. The **Locations** section
lists them for the whole film (not one Cast):

- **Add location**, then its look in words: what every shot of it shares (walls, floor, windows,
  the pieces that make it this place), inside or outdoors, and the script places that mean it.
- **A picture** — a photo of the empty place, or **Make its picture** (rendered from its words on
  Qwen-Image 2.1 Turbo, about 40 s; **Make another** renders it again). Shots set there are built
  around it.
- **Delete** asks first, and is refused while a shot is set there (it names them).

In the shot, **Location** sets the shot there: its look goes into the still's prompt in place of
her home's design, its picture as the room, and Auto-review's place check asks about it. A
script's place whose name matches a location's name or script places is read as that location.
Her home and workplace stay on the Cast page (Places).

## Story state

What a shot needs to keep from the story, set under the Beat: **She carries** (the red umbrella),
**What has changed** (left hand bandaged, wet hair), **How she feels** and the **Story day**. It
goes into the still's prompt after the beat and onto the shot's card in Cut. Mark an item
**carries over** and Cut flags a later shot of the same Cast, on the same story day and time of
day, that drops it. Carried things come through in the picture far more often than small changes
on a full-body shot (see the [consistency report](consistency-report.md)).

A new shot of a script — **Make it a shot**, **Prepare a run**, Short's **Render the short** —
starts with what the shot before it carries over, for the same Cast, story day and time of day:
the items marked **carries over** (still marked) and its story day. Take an item off a shot and
the carry ends there; the shots made after it start without it. A take of a shot that is missing
something the shots before it carry over gets a note in its checks — *carried over and not on this
shot: the red umbrella (from 1A)* — the same rule Cut flags it by, so the two agree. It is a note
for review, never a reason to render it again.

## Make it move

From the kept take: **Animate** (a clip from it; the slot's line makes it a talking clip), **Copy
moves…** (film yourself or pick a video) and **Direct a move…** (pose beats on the 3D body).
**Animate clips on** picks Animate's engine — LTX-2.5, WAN or MiniMax-H3 — with Short's switches
for faster clothed one-person clips (and two-person adult clips, when the mood is Intimate and
People isn't Solo). It is the same choice as Short's. Copy moves and Direct render on Wan Animate.
The **Animate** card lists files ComfyUI is missing for it, and **End pose** (when this ComfyUI
can pin a clip's last frame) re-poses the kept take for the clip to land on.

### Continuous take

A shot in a script scene can carry on from the shot before it: tick **Continuous take from 3B**
(under Make it move). Its clip then starts on the sharpest of the shot before's last frames and
ends on this shot's own kept still — one unbroken moment across the cut, still landing on the
picture you approved. Cut ends the shot before on that frame, so the join doesn't jump.

- It suits shots where the camera keeps going (the same two-shot, the action carrying on). A shot
  framed differently — a close-up after a two-shot — starts in the shot before's framing.
- Animate the shot before first: until it has a clip, this one starts from its own still.
- When the shot before gets another clip, this one says so (its clip no longer starts where that
  one ends) and **Animate the kept takes** animates it again.
- After three continuous shots in a row, the next starts again from its own still.

Off by default: every shot starts from its own kept still.

## Script

A screenplay for the Cast, from text to shots, on its own page: **Script** (`/script`, in the Film
menu beside Story; on a phone, the Script section on Shot). **Make it a shot** on a shot opens
that Shot here, and a run prepared or started on Script is set and rendered on Shot. For a
whole episode — and **Make the whole episode for me**, which does every step below — see
[Make an episode](guide-episode.md).

- **Import a script** — paste it, or upload a `.fountain`, `.txt` or `.md` file. Before you keep
  it, it reads as a screenplay, scene by scene (heading, place, time of day, who speaks, each
  line), and anything it couldn't understand is listed first. Fountain and plain text both work;
  text with no scene headings reads as an outline, one beat per paragraph.
- **Write an episode…** (with the LLM on) — no script yet? Say what it's about, about how many
  minutes (a scene for every 45 seconds — what a scene comes to as Castcut cuts it: 40 for a
  half hour, the most it writes; longer, write two) — or **In scenes**, a count of 2–40 for a
  short (Short's **Write it as a script →** opens it this way) — and a tone. Where the server allows
  adult content, **Adult** lets the writer write explicit scenes between consenting adults —
  told that every character is over 21 and that nothing is non-consensual; the server refuses it
  otherwise. **Write the
  outline** gives a title, a logline and each scene's heading and what happens: change any of
  them, or take one out. **Write the screenplay** writes the scenes one at a time, each told how
  the one before ended (on a local 8B model, a few seconds to a quarter of a minute a scene) and
  given the script's **story bible** (below).
  **Stop after this scene** keeps what's written and **Carry on writing** goes on from there; a
  scene the model fails twice stops it there, saying so. **Put it in the script box** — then it
  reads like any script, and **Keep this script**. Changing a scene in the outline writes it, and
  those after it, again.
- **Who's who** — each speaking part gets a Cast picker. A name that matches one Cast member is
  only _suggested_ until you **Confirm** it; two possible matches give no guess; **Not in the
  Cast** is a choice too. Nothing is created unless you ask: a part that isn't in the Cast and
  comes back (lines in two scenes, or three lines) is listed, and **Make … Cast** (with the LLM
  on) casts each one from their lines — sex, age, build, hair; the rest is rolled as on Cast's
  create — makes them a Cast member, renders their plate (one at a time) and gives them the part,
  so their shots show them instead of the lead. Never a child (a little girl, a teenager), a
  numbered extra (Customer #2) or a bare role (Woman): they stay strangers.
- **Where** — each place shows how Castcut reads it (a kitchen as her home's kitchen, an office
  as her workplace) and can be set to her home, her workplace or somewhere else.
- **Where** — or one of your [Locations](#locations).
- **Shots** — under each scene: **Draft shots** proposes a list (an establishing wide, each line
  of dialogue, a reaction when an exchange ends, or the action when nobody speaks); with the LLM
  on, **Draft with the LLM** plans the coverage as a director would — a wide, an insert or a
  reaction where it tells the scene best — every line the script's own, word for word. Change each
  shot's purpose, framing, what happens, length and priority (must have, nice to have); **↑ ↓**
  to reorder; **Split** (the beat or line shared at a sentence break) and **Merge up** (refused
  when both are Shots, or two people speak); **Add a shot**; **Remove** (it asks when the shot
  already has a shot, which stays). A shot keeps its id through all of it and through a new
  version of the script.
- **Storyboard** — the script's planned shots as a board, scene by scene: each with its kept take,
  else a take, else a card saying what it is. A card opens its shot, or makes it. **Cut it as an
  animatic →** opens Cut on the script (see below).
- **Table read** (under the open script's name) — hear the script before anything is planned or
  rendered: a plain card with each scene's heading, its action shown as text for as long as it
  takes to read, and each line said in its Cast member's kept voice (by Who's who). A part with
  no kept voice — not in the Cast, or in it without one — is read in a **stand-in voice**, said
  on the card and under it, and never kept as theirs. **From scene** starts it anywhere; **Play**,
  **Pause** / **Go on** and **Stop**; the time so far and the whole beside them. The lines are read
  by the **voice engine** only (never queued in ComfyUI): without it the read goes on as text,
  each line up for its length, and says so.
- **What it will cost** (under the open script's name, once shots are planned) — how long the
  script still takes to render, scene by scene and in all: a still each (at the time a still
  takes on this machine, from its queue history), a shot cut from its scene's master with its
  detail pass (about 90 s), and the clips you choose under **Animate** (nothing, the shots with a
  line, every shot — at the clip engine's typical time). A shot with a kept take is
  done and costs nothing. In the shot list, a covered scene's master says **Master** and the
  shots cut from it **Cut from the master** — only a covered moment (Short's **Cover this moment**)
  has a master today; a scene written here renders each shot on its own. **Fit to a time
  budget**: give the minutes, **Fit to it**, and it proposes the **Nice to have** shots to leave
  out, scene by scene (the costliest scene first), saying whether that fits; **Leave them out**
  removes those planned shots and **Undo** puts them back. It never proposes a must-have, a shot
  with no priority said, a master, or a shot already made — mark the shots it could do
  without (each shot's priority) for it to have something to leave out.
- **Animatic with the lines read →** (once shots are planned) — the same as a film: Cut opens on
  the script's animatic with **Read the lines on stills** on, and **Cut film** reads every
  planned shot's line over its kept take or, for a shot not made yet, its card.
- **Make it a shot** — the shot becomes a shot, opened: the place, the time of day, the framing
  on the camera row, the lead's line said on camera (anyone else's in the beat) and a confirmed
  partner. A shot that shows the partner — the scene's wide, their line, their reaction — renders
  the two of them (People: Duo · companions on for that Shot, the partner's face from their Cast);
  the lead's own lines and reactions stay on her alone. Its outfit matches the script: an
  automatic outfit is the one the script's other shots already wear at that time of day (one
  for morning and afternoon, one for evening and night, as on Short). The shot shows what it became — _Shot made_, _n takes_, _Kept take_ — and **Open
  shot** goes to it.
- **Coverage** — for the script and each scene: planned, made, kept, in the Cut. A scene with no
  establishing shot, an exchange with no reaction, or shots made with none kept is flagged; **It's
  fine** or **It's real** decides each, as in Cut's Continuity list.
- **Import a new version** — paste or upload the new text: every scene is listed as same,
  changed, new or removed (matched by its id, else by its heading) with what happens to its
  shots, and nothing changes until **Replace with this version**. A shot that became a shot is
  never dropped: shots of removed scenes are kept under **Shots from scenes no longer in the
  script** and come back if the scene does. Right after, **Undo — back to the version before**
  puts the old text and every shot back (until the script is changed again).
- **Edit this scene** — in an open scene: change a line, an action or its heading right there and
  **Save the scene**. It goes in as a new version does — the scene's shots and their takes stay
  with it — and **Undo** is offered the same way. A shot whose line
  you changed says **Its line changed in the script** (with _its takes say the old one_ when
  it was made): draft the shots again, or keep it. With the LLM on, **Rewrite this scene**
  takes an instruction (_Jonah lies about where he has been_) and asks the writer for a new
  version, told the story bible as it stood before this scene and the scenes either side — so the
  people sound like themselves, the facts hold, and nothing a later scene reveals slips in. The
  old and the new are shown side by side; change the new one if you like, then **Save the
  scene**, or **Cancel**. **Import a new version** stays for a whole new draft.

**Write the next one…** on an open script opens the writer going on from it — the premise says what
it follows and how its last scene ended (write what happens next), with as many scenes and its
mood: a series, one episode after another. It starts from that script's story bible: the same
people, the threads it left open, and what happened in it in one line.

**Story bible.** Every script the writer writes keeps a short bible: **the people** (who each is to
the others, what they want, how they talk), **what has happened** (a line for each scene) and
**what is unresolved**. It is drafted from the outline (with the LLM off, the people come from the
Cast's own lines), shown under the outline to read and change before the scenes are written, and
grown after each scene — what it made true is added, the open threads updated. Every scene is
written with it, so a fact stated early (a job, a name, a sum of money) stays true and the threads
get paid off. A scene has room for about 2,400 characters of it (some 600 tokens, sized for a
local writer loaded with an 8k context): past that, the oldest of what has happened is left out
first, then the end of what is unresolved; the people last — the panel says how much it holds.
On Script, **Story bible** under the open script's name reads it and **Save the bible** keeps
your changes. It travels with the script: Archive and Import keep it.

**Read it through** (under the open script's name) reads the whole script. Its **running time**
is always there: each scene's time as planned (its shots' seconds, or the shots **Draft shots**
would plan), against about 45 seconds a scene, and the whole against the target — a scene well
over or under its share says _long_ or _short_; its name opens it. With the LLM on, **Notes on
the whole script** asks for an editor's notes on the story: does it **turn** (something changes,
the ending is earned), does a scene play **a beat again**, does each person keep **their voice**,
does a fact go **against the bible** (or an earlier scene). Each note names its scene — **Open
the scene** opens it — and **Dismiss** puts it away (kept, counted). A script the writer just
wrote is read through as soon as it is kept. The notes are advice: on a local 12B model they
vary from one read to the next, and a note's kind is sometimes mislabelled — **Read it again**
for a second opinion. With the LLM off you get the running time only.

Scripts are kept with the Cast and sync like the shots: up to 24 on its list, besides the scripts
its shots use (a short's never counts). **Archive** takes the open script off the list and keeps
it in the app — on the server, with its shots still linked — under **Archived scripts** (how many
scenes and planned shots each has, and how many were made); **Restore** brings one
back as it was. Archived scripts don't count, and there is no limit on them. Keeping a 25th asks
first, naming the one it would archive (the one changed longest ago that no shot uses) — nothing
is deleted. **Save as a file** downloads the whole script (`.castcut-script.json`: its text,
shots, Who's who, places, mood and bible) and changes nothing; **Import a script** with that file
brings it back, linked to its shots again.

Why a list at all: every script on it is in the browser, read in at the start and fetched from
the server on each page load (a feature-length script with its shots is about 146 KB). Until
scripts had their own store they rode in the tool settings, which sync whole — 12 feature
scripts were 1.7 MB of a 2 MB budget, and that was the 12. Archived scripts stay on the server
only, so they cost a page load nothing.

## Runs

A run renders a script's shots one take at a time, on the server — the page can be closed. It
lives on Script: its panel (limits, tier, progress, _To check_, **What it did**, **Start**,
**Pause**, **Cancel**) is under the open script's name. Another script open while a run is going
says so (_A run is going on “…”_, **Open it →**); with no script open, the line is on the list.
On a phone, Script is a section of Shot and the panel is in it, the same way.

**On Shot**, a shot in the run shows only its own place in it — _Rendering now_, _Waiting its
turn_, _Done_, _Failed_, _To check — why_ — and **The run is on Script →** (on a phone, **See the
run ↓** jumps to it). A shot opened from _To check_ shows **Next to check →**, the next one the run
left to check, and **Back to the run**. Short's **Render the short** controls are the same run:
the same state and the same **Start**, **Pause** and **Cancel**, with **The whole run on Script →**.

1. **Prepare a run…** on an open script makes its planned shots into shots (not opened — the one
   you have open stays) and lists what a run would render: each shot, its engine and about how
   long. Nothing renders yet. Under a scene's shots, **Prepare a run for this scene** does the same
   for that scene alone.
2. Set the limits — at most so many takes, about so many minutes — leave Shots with a kept take
   out (the default), and switch any shot in or out.
3. **Start the run.** Every run renders **on the server**: close the page and come back to the
   takes. Each Shot's take is queued, and the run waits for it to land and for its checks — the
   outfit, face and marks (repaired when one is missing), Face finish, Auto-review and the pose
   redo — on every take, before the next. The limits (takes, minutes), **Pause** and **Cancel**
   (after the take rendering now), the tiers (Preview, Final, as set) and episode runs work as
   before. Open the page again and it catches up on what the server did.

   **When the app is updated** while a run renders, the server stops with it; as it starts again
   it picks the run up where it was. A take ComfyUI was rendering is waited for, not queued twice
   (one ComfyUI lost while it was down is queued again once). A run you paused stays paused.

   No run renders in a page any more. When the server can't take one (no server storage, or its
   inputs didn't reach it), **Start** leaves it as it was and says why; **Start** tries again. A
   run prepared before every run went to the server (Castcut 4.4 and earlier) starts or resumes
   on the server too. One that was already rendering in a browser tab when you updated finishes
   there — Script shows one line pointing to it on Shot. **Animate the kept takes** and **Animate
   the previews at Draft** render on the server too.

### Shoot from the masters

Beside a run (or on its own, once a script scene's wide shot is kept), **Shoot from the masters**
cuts each scene's other shots from its wide establishing shot — the master — instead of rendering
them one by one: the two-shot, closer on her, closer on him, each given its detail back. The room,
the light and where each person stands are the master's in every shot. A master asks for the two
of them side by side, faces at one height; one that drew someone else in her place is caught by
the face check and rendered again. **Animate the kept takes** then makes their clips.

A master that has no detail-pass settings to work from isn't cut quietly soft: those shots are
named, and **Cut them plain** cuts them without it when you choose to.

### Preview, then Final

**Tier** on the run, for a short you want to see before spending the night on it:

- **Preview** renders every shot once on **Qwen-Image 2.1 Turbo** (about 11 s a still), on the
  server, with no checks and no redos. Each take is marked _Preview_ and is never kept, so Cut
  plays it in the shot's place (the script's card) until a final is kept — a 12-scene short is
  watchable in a quarter of an hour. A shot you want changed: **Reject** its preview on the shot.
- **Final** renders on **Qwen-Image Edit 2511**, on the server, keeping the best take by its
  checks (one redo unless you set more), overnight. It renders every shot except the ones whose
  newest preview you rejected; preview those again (or restore the take) to send them to finals.
  A preview is never kept as a shot's take.
- **As set** is the run as before: each take on its own engine.

The summary line before Start is the budget: how many takes, about how long, on which engine.

A run never keeps a take — choosing stays yours — unless you make it an **episode run**:

### Episode runs

For a whole script — a half-hour episode is 200–350 shots — without clicking Keep on every one.
Under the limits, **Episode**:

- **Keep the best take by its checks** — after each take and its checks (Auto-review, face match,
  the outfit, the place), the run keeps the shot's best take: one with no check missed, then
  the fewest room or anatomy warnings, then the best face score, then the newest. A pose or action
  miss is advisory: said on the kept take and listed to check, never a reason to render it again
  or to keep another take (the pose check was right on fewer than half the misses it found in
  review). Turn **Auto-review** on for
  it to judge more than the face and the pose; with no checks at all it keeps the newest take.
  Switching it on with the limits at their defaults fits them to the script: a take per Shot and
  its redos, up to a day.
- **Redo a failing take** 0–3 times — when even the best take missed a check, the shot is
  rendered again (each redo counts toward the take limit).
- **Animate each kept take** — the kept take is animated with the page's own Animate (a talking
  clip when the shot has a line), and the run waits for the clip before the next Shot. A clip
  that fails leaves the still in place.
- **To check** — a shot whose best take still missed a check once the redos ran out is kept
  anyway, with a note on the take ("Kept by the run — check it: the pose missed"), and listed
  here with **Open**. That list is the review pass: everything else is in the cut already.
- **One room a scene** (on when you choose **Final**) — the first shot of each script scene renders its empty place once, at the
  scene's time of day, and the scene's other shots are set in that picture, so a café stays one
  café. Close-ups go out on their words alone (a room photo beside a head-and-shoulders shot was
  dropped for a plain backdrop), and a shot whose place isn't its scene's — one still linked from
  an earlier draft of the script — isn't sent it. Each take is also asked whether it shows the
  same place as the scene's room (not close-ups: too little of the place shows); a "maybe not the
  scene's room" note is advice, never a redo.

An episode run renders one Shot at a time on the server, its checks on every take — the page
can be closed. A script's shots don't count toward the Cast's 60-Shot limit,
so an episode never pushes out a shot you made by hand. Then open **Cut**: Shots is a source, in
the order the shots were made (a script prepared in one go is in its own order), and a film this long is rendered in pieces ([Cut → Long films](guide-film.md#long-films)).

It stops by itself, saying why, when a take
fails, isn't queued or a shot can't be opened. It goes on with the page closed, and through a
restart of the app. When a run is done, or stops by itself, Castcut says so on whatever page
you are on — a note that stays until you close it, with **The run on Script** — and so does your
desktop when Settings → ComfyUI → _Notify when ComfyUI jobs complete_ is on. **What it did** lists every step, and
[Film Director](guide-director.md) shows the same.

**The LLM stays loaded while a run renders.** Between runs a local LLM (LM Studio) unloads its
model 10 s after its last request (`LLM_IDLE_TTL_SECONDS`); during a run it stays loaded from one
check to the next, so no check waits for it to load again. When the last run ends — done, paused,
cancelled or stopped by an error — Castcut unloads the model the run loaded and goes back to the
normal setting (a restart mid-run can't leave it loaded: it unloads by itself after an hour idle).
Only that model: one already loaded when the run started — loaded by hand, or by another app — is
left alone, as is any model the run never asked for. If Castcut can't tell what was loaded before
(the LLM server didn't answer), it unloads nothing and the model unloads by itself after an hour idle. Measured on a
24 GB card (9 jobs, 3 tries each, with and without; the LLM about 7 GB, ComfyUI peaking at about
24 GB either way, no out-of-memory): **about 10 s more per H3 reference clip, a few seconds per
LTX clip, stills unaffected**. If ComfyUI runs out of memory on a take or a clip anyway, the run
unloads the model the run loaded (again never one loaded by hand or by another app) and tries that take once more, and **What it did** counts it: _Out of memory:
2 takes — the LLM was unloaded and each retried once (2 recovered)._ A retry that runs out of
memory again stops the run as any failed take does; if other models are loaded on that LLM server,
the take and **What it did** name them — _out of memory; my-chat-model is also loaded and is taking
room_ — and Castcut leaves them loaded: unload them yourself in LM Studio if the run needs the room.

**Render on the server (the page can be closed)** — on a run, and always for Preview and Final —
hands the run to the server: close the page and come back to the takes. Each take gets the same
checks there as on the page: her outfit, face and marks (a missing tattoo or pair of glasses is
repaired with up to two edit passes, each kept only when it's no worse than before), **Face
finish** and **Auto-review** when they're on, and a redo carries Auto-review's note on what to
fix. An episode run that animates makes its clips there too — each heard and checked for drift,
and animated again when it says the wrong thing or wanders, as on the page; a continuous take
starts on the shot before's last frame. Two things still wait for the page: a voice kept before
voice clips existed gets its clip the next time a page animates with it, and **Longer** clips are
continued on the page. **Preview** and **Final** render stills only.

## Mood

The same moods as Short. **Intimate** (and its **Playful** toggle) needs the server's adult setting,
exactly as on Short — without it the mood list has no Intimate. People (Solo / Mixed / Duo) and the
partner work as on Short.

## With Short and Cut

- **Open as Shot** — in a moment's sheet in Short: the moment opens as **its own shot** — the one
  its short keeps for it. It is the same shot in both places: one set of takes, one kept take, an
  edit in either shows in the other. (A board with no short — its short deleted on Script — still
  gets a copy as a new shot.)
- **Send to a Short moment** — for a shot made here, with no script: its shot goes onto a moment of
  the Cast's short as a copy; its kept take becomes the moment's still (the one it replaces stays as
  the previous take, **Keep the old take** brings it back). A short's own moments don't need it.
- **Cut** — **Scripts and shots** is a source next to Story: the scripts you tick, each in its own
  order (a short is one), then the shots made here with no script. A script's made shots play
  their kept takes (their clips when they have one); a shot not made yet plays a card for its
  planned length, so an unfinished script plays whole and the pacing holds as takes come in. A
  shot is in a film once: it belongs to one script or none.
- **Queue** — a shot's takes and clips are listed as _Shot · its name_ (with **Open in Shot**),
  not as Short's, even after the take is dropped from the shot.

A shot changed in two places at once (two pages, a Short card, a run on the server) is never
overwritten without asking: see [When a shot changes in two places](scene-versions.md).

## Where shots are kept

With the Cast: each Cast has its own list, and switching Cast opens the shot that Cast had open
last (else their newest). Shots sync with your settings, and a Cast file carries its shots (not the takes — those are
renders on this install; they are made again after an import).
