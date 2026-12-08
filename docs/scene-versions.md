# When a shot is changed in two places

A shot (a Scene) can be open in several places at once: Shot, Script, the phone, a Short card,
and a run rendering on the server. Each place works on its own copy. This page describes what
happens when a copy is written back and the shot has changed since that copy was taken.

## The rule

Every save that changes a shot raises its **revision**. Each copy remembers which revision and
which shot content it started from: its **base**. When a copy is written back, its shot (slot,
mood and outfit) is compared with the saved shot and with the base:

- **Only the copy changed**: it is saved.
- **Only the saved shot changed**: the copy is out of date. The saved shot stays and goes back
  on the page.
- **Both changed**: nothing is overwritten. The copy waits on the shot, and Shot, Script and the
  phone show both versions side by side, with the differing fields marked: **Keep this page's**,
  **Keep the saved one** or **Keep both** (the second becomes a new shot beside it). A Short card
  says so too, and Film Director's **What next** lists it first.

Takes landing, checks and render jobs are never edits. They always land and never cause a
choice.

## During a server run

A run renders on the server from its own copy of the shots and sends each shot back after each
take. Each update carries the base the run last sent. The page applies the same rule to it, and
the run's takes, clips, checks and jobs always land.

Fields that are yours apart from the shot follow the same rule. These are the name, the kept
take, **continuous take**, the shot's links (its script shot, the shot it continues, its Short
moment) and, on each take, its note, stars and approved or rejected mark. Anything you changed
since the run last sent the shot stays yours. Anything only the run changed comes from the run.
When both changed, yours wins and there is no choice to make:

- If you keep a take by hand while the run keeps a different one, your take stays kept. The
  run's **What it did** says _Kept your take for Kitchen; the run would have kept take 3._ The
  line goes away once the run's take is the kept one.
- Before it animates a shot, the run reads which take is kept now (see _Shots not yet started_
  below) and animates that one. If your kept take already has a clip, it makes no other:
  **What it did** says _Kitchen: your kept take 5 has a clip — no other made_.
- If the run animated its own take before you chose yours (Make the short, an episode), that
  clip stays on its take and the run animates yours as well, while it is still going: **What it
  did** says _Kitchen: animated your kept take 5; the run's take 3 keeps its clip_. Until then
  it says _Kitchen: animated take 3; the run animates your kept take 5 next._
- If the run has stopped (done, paused or cancelled) when you choose, or it was started on a
  server older than this, it doesn't make that clip. **What it did** says _Animated take 3; your
  kept take 5 has no clip yet_, with an **Animate take 5** button. The button opens the shot on
  Shot with your kept take in the Animate sheet. While that clip renders, the button reads
  _Animating take 5…_. Once your take has a clip, the line goes back to _Kept your take…_.
- A take you removed stays removed. A take the run withheld (the adult check) stays out.
- If you reject the take the run kept, it is not kept, and **What it did** says so.

**Screen side** (her side in a two-shot, the side she looks to when alone) is the run's own field
when the run sets it from the scene's side. It lands like a take: it is not counted as an edit and
never shows the choice, so you can edit the line while the run sets the side. If you set the side
by hand, on the shot or with Short's swap (**set**), yours stays and the run doesn't replace it.

### Shots not yet started render from the current Scene

The run doesn't render from the copy it took at Start. Before each take, and before it animates
a shot, it reads the shot as last saved on the server and renders that:

- Your shot (line, beat, place, outfit…), name, kept take, notes, ratings and reviews since the
  run last sent the shot are taken. The run's takes, clips and checks stay, and so does a screen
  side the run set. A side you swapped on Short's card stays yours.
- The page saves to the server 5 to 20 seconds after each change. An edit made in that time
  before a take starts, or while it renders, is not in that take. The take records what it was
  made from, so it is marked _Made before the beat changed_ (or the line, the place…) once your
  edit reaches it. A run that renders the shot again (an episode's redo) renders your edit.
- A shot with a version waiting for your choice renders the saved version, and the run carries
  on. The take's note says _Rendered the saved version; another version is waiting for your
  choice_, and **What it did** says _Kitchen: a version is waiting for your choice; the run
  rendered the saved one_ until you choose.
- A shot deleted since Start is not rendered: **What it did** says _Kitchen: deleted, not
  rendered_. The run never sends it back.
- A line written since the run started has no delivery read ahead; its clip asks for one when it
  is made, as before.

Only what the page saved after the run started (or after **Resume**) is read: a copy saved
before is older than the run's own. When the page closes right after Start and never saves
again, the run renders from its own copy, as before. The saved copy may also lag behind the run:
a take the run made that the saved copy doesn't have yet means the page hasn't caught up, and the
saved copy is read against what the run sent before that take, so the run's own changes are
never taken for yours.

### Older data

- Runs that were going when the server was updated re-read their shots too, from the next shot
  on. A shot whose copy in the run differs from the saved one (an edit after Start) now renders
  the saved one. Clips such a run made before the update aren't known as the run's: a take you
  kept after them isn't animated by the run (the **Animate** button is there).
- Shots saved before revisions were kept are read as revision 0. They never show the choice:
  a page's copy is saved unless it was out of date when the page opened.
- Updates written before this release, and the first update for each shot from a run that was
  already going when the server was updated, carry no base for the name, kept take, notes or
  screen side. For those updates the run's values are taken, and a side the run set counts as a
  shot change (as in the first version of this rule). Every later update carries the full base.

## Takes made before the shot changed

Each new take records what it was made from: a short code for each part of the shot as it was
rendered (the beat, the place, the pose, who is in it, the outfit, the mood, the weather, the
light, the screen side and the rest). Its clip records the words it says (the line, the reply,
how it is said, the language). When the shot changes later, the take says so:

- **Made before the beat changed** (or the place, the pose, the outfit…; two parts are both named,
  three or more read _Made before the shot changed_), on the take in Shot (desk and phone).
- **Clip: made before the line changed**: the still never shows the line, so a line change marks
  only the clip, never the still. The kept take's clip in **Make it move** says so too.
- A Short card says _Kept take made before the beat changed_, and Film Director's **What next**
  lists it (_Kitchen: kept take's clip made before the line changed_).

The screen side marks a take only when it was made with one side and the shot now has the other.
A side filled in where there was none, or the engine, Day's earlier beat, a kit picked
automatically and the clip-only fields (narration, an event's move) never mark a take.

A run ranks a take made before the shot changed below every take that matches (or isn't known).
With only such takes left it renders the shot again while its take limit allows; with none left
it keeps the best of them and says _Kept by the run — made before the beat changed_. When it
skips kept shots, a shot whose kept take was made before its shot changed is not skipped. A kept
clip made before the line changed counts as a kept take with no clip: a run that animates makes
it again. You can still keep such a take by hand; the mark stays on it.

Takes made before this was recorded (every take before this release) are unknown and never
marked; nothing about them changes.

A shot with nobody in it (an empty place, such as _Rain streaks down the window_) records only
what its picture is made from: the place, its words, and that it is an empty place. Changing the
pose, the people, the outfit, the mood, the light or the weather doesn't mark it. Turning it into
a shot with people in it (or a shot with people into an empty place) marks its takes.

### A line the app cleared

On a shot that isn't from a script, a new take clears the line, how it is said and the reply
(they were written for the old picture). That clear is the app's, not yours: clips made before it
are **not** marked _made before the line changed_. The shot records the clear, and the record
lasts while the line stays as the app left it. Once you type a line (or type one and clear it
again), the line is yours, and clips made before it are marked.

Clips made before this was recorded, on a shot whose line is now empty with no record of who
cleared it, are unknown and never marked. A line you typed is still compared with them.

### A take you kept by hand

Each kept take now records who kept it: you (Keep on Shot or the phone, a Short card's pick, a
take put back from the trash) or a run (its keep-best, a shot cut from the master, or **Shoot
from the masters**). A take kept before this was recorded reads as yours, so a run never overrides
a choice it can't tell was its own. A shot cut from a master is the exception (below).

Your kept take stays kept even when it was made before the shot changed:

- When its still is stale, a run still renders the shot, but it adds the new take beside yours.
  It doesn't keep the new take or animate it. **What it did** says _Cafe: your kept take was
  made before the beat changed; take 6 is new_.
- When only its clip was made before you changed the line, a run that animates doesn't make the
  clip again. **What it did** says _Cafe: your kept take's clip was made before the line changed;
  not animated over your choice_.

The line stays while that take is the kept one. A take a run kept goes as described above: the
run's new take can replace it, and its clip is made again.

### A shot cut from a master

A shot cut from its master (**Shoot from the masters** on Shot, or a run cutting a covered
moment's shots from its wide) records what the shot was, as a rendered take does, and which
master take it was cut from. It is marked when either changes:

- **Made before the master take changed**: the master was rendered again and a new take kept,
  another of its takes was kept, its kept take's picture was replaced (a finish), its take was let
  go, or the master was deleted. A clip made on the master later doesn't mark it: the cut is made
  from the still.
- When the shot changed too, both are named: _Made before the beat and the master take changed_.

The mark shows where the other marks do (the take in Shot, Make it move, a Short card, Film's
**What next**, the run's list).

Cuts kept by **Shoot from the masters** or by a run (a Short run cutting a covered moment's shots)
are the run's keeps. When the master changes, **Shoot from the masters** offers to cut them again,
and a run that skips kept shots doesn't skip them: it cuts them again from the master as it is.

A cut you keep by hand (Keep on Shot or the phone, a Short card's pick) is yours and is left
alone. **Shoot from the masters** doesn't offer it again, and the mark stays on it. A run still
makes a new cut, but puts it beside yours: **What it did** says _7B: your kept take was made
before the master take changed; take 2 is new_. To keep a cut that is already kept by the run as
yours, let it go and keep it again.

Cuts kept before keepers were recorded count as the run's. If you have since kept a different take
on that shot (one that isn't a cut), that take is yours.

Shots cut before the master take was recorded are unknown and never marked. **Shoot from the
masters** treats them as before: it cuts them again when the master's kept take is newer than the
cut.

## Later, if choices still come up: merge field by field

This is not built. Today the base keeps only a fingerprint of the shot, so a write-back can tell
_whether_ a shot changed but not _which part_ changed. When both sides changed, the whole shot
becomes a choice.

A per-field merge would:

1. Store the base shot's content in the base record (`SceneWorkingBase`), not only its
   fingerprint.
2. Merge with a pure `mergeShots(base, mine, theirs)` over these groups of fields:
   - **line**: `line`, `lineTone`, `replyLine`, `partnerLine`, `lineFullFrame`, `lineLanguage`,
     `lineOriginal`, `replyOriginal`
   - **place heading**: `id`, `label`, `timeOfDay`, `location`, `locationId`
   - **beat**: `sceneHints`, `sceneHintsTyped`, `sceneHintsDay`
   - **pose**: `poseLayout`, `posePhoto`, `poseLook`, `poseVariant`, `poseCamera`
   - **outfit**: `lookId`, `wardrobeId`, `wardrobeAuto`, `outfitByHand`, and the outfit and plate
     fields
   - **mood**: `dayMood`, `intimatePlayful`, `intimateMix`
   - **weather**
   - **people**: `partnerCharacterId`, `allowCompanions`, `thirdCastId`, `fourthCastId`
   - **other**: everything else in the shot
3. For each group: if only one side changed it, take that side's version. If both made the same
   change, there is nothing to choose. If both changed it differently, show the choice for those
   groups only.

It wasn't built because the data didn't call for it. A read-only measurement of real runs found
that the only shot fields server runs changed were the screen side (`poseLead`, `poseLookSide`),
on 10 of 98 shots, and that is now the run's own field (above). Build the merge if choices still
come up in real use.
