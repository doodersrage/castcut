# Shot

One shot, exactly as you want it. Open **Shot** (`/scene`, on the phone `/m/scene`) from the
Film bar (between Story and Cut, on desk and phone), Play (**One shot**) or the Cast page
(**Shot**). It is optional — not a step of the film.

A shot is a [Short](guide-day.md) moment on its own: the same moment controls and the same still
engine, without Short's planning (no moments across the day, no Suggest moments, no auto beats). Every
fix to Short's stills — the pose check and its redos, the close-shot crop, duo placement, the
keeper stand-in plate, the Camera row — applies to a shot too.

## The page

On a desk the shot and its takes sit side by side — edit on the left, the takes (and Make it move)
on the right, kept in view while the form scrolls.

| Part             | What's in it                                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shots**        | The Cast's saved shots, each with a dot: green when a take is kept, amber when it still needs one; **New shot** starts one                                                                                                                                     |
| **The shot**     | Name · Time of day · Mood, People, Weather, Quality, Advanced (the clip engine is in there) · the moment editor (Setting, **Location**, Beat, **Story state**, line, narration, pose with the 3D editor and Camera row, look, engine, clothing, setting presets) |
| **Takes**        | The take on the card (with its ⋯ tools) · every take as a card — **★ Kept** on the one Cut uses; hover a take for **Keep** and **Reject**; **Compare takes** for two side by side                                                                              |
| **Make it move** | From the kept take: **Animate**, **Copy moves…**, **Direct a move…** (the Director), **Continue shot** · **Cut →**                                                                                                                                             |
| **Action bar**   | Kept at the bottom of the screen: **Another take** · **Redo · same seed** · **Animate** · **Send to a Short moment** · **Cut →**                                                                                                                                     |
| **Run**          | A run's panel and controls, once one is prepared (on [Script](guide-script.md)) · **Script →** opens the Script page, on the script this Shot came from                                                                                                                |

Keys (not while typing): **← →** the take before / after onto the card, **K** keeps it, **X**
rejects it, **N** another take, **[ ]** the shot before / after — in its script's order for a shot
of a script or a short (the order Cut plays it in), in the order they were made for one made here.

**The shots either side.** A shot of a script or a short shows, at the top of **Takes**, the kept
still of the shot before it and the shot after (its newest take, dimmed, when none is kept yet), so
a take is chosen beside what it cuts from and to. Tap one to open that shot. A shot made here, with
no script, shows nothing extra. On a phone they sit in a short row above the card.

## On a phone

**Shot** is in the phone's bottom bar (between Short and Cut), and `/m/scene` has its own layout
for one thumb:

| Part                     | What's in it                                                                                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shots**                | The Cast's shots as a swipeable row of tiles, **New** beside it                                                                                                                                                                          |
| **Name · Time**          | The shot's name (and **Delete**, with a confirm), the time of day as four buttons                                                                                                                                                        |
| **The card**             | The take on the card (live preview while it renders, its ⋯ tools)                                                                                                                                                                        |
| **Takes**                | One swipeable strip: tap a take to put it on the card (_On card_), **☆ Keep** / **×** under each                                                                                                                                         |
| **Shot · Mood · Engine** | A short summary; each row opens a bottom sheet — the moment editor (setting, beat, pose with the 3D editor and Camera row, look, engine, clothing), Mood & people (mood, Playful, People, partner, weather, quality, Advanced), the engine |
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
back where it stood, kept again if it was the kept take and nothing else is kept since. The list shares its 200 places
with the Gallery's deleted renders; when it is full, removing a take asks first, because an older item
can no longer be restored.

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
day, that drops it. Script's **Wardrobe** lists a script shot whose story day isn't the one its
scene falls on there ([Outfit](guide-outfit.md#a-scripts-wardrobe)); nothing is changed. Carried things come through in the picture far more often than small changes
on a full-body shot (see the [consistency report](consistency-report.md)).

A new shot of a script — **Make it a shot**, **Prepare a run**, Short's **Render the short** —
starts with what the shot before it carries over, for the same Cast, story day and time of day:
the items marked **carries over** (still marked) and its story day. Take an item off a shot and
the carry ends there; the shots made after it start without it. A take of a shot that is missing
something the shots before it carry over gets a note in its checks — *carried over and not on this
shot: the red umbrella (from 1A)* — the same rule Cut flags it by, so the two agree. It is a note
for review, never a reason to render it again.

## Make it move

From the kept take: **Animate** (a clip from it; the moment's line makes it a talking clip), **Copy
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

## Script and runs

Scripts — importing or writing one, casting its parts, planning its shots — and the **runs** that
render them have their own page and guide: [Script](guide-script.md). A shot of a script opens
here, with **Script →** back to it; a shot in a run shows its place in the run (see
[Runs](guide-script.md#runs)).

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
