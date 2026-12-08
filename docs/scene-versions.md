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
- If the run then animates its own take (Make the short, an episode), your kept take has no clip.
  **What it did** says _Animated take 3; your kept take 5 has no clip yet_, with an **Animate
  take 5** button. The button opens the shot on Shot with your kept take in the Animate sheet.
  While that clip renders, the button reads _Animating take 5…_. Once your take has a clip, the
  line goes back to _Kept your take…_. This stays until the run checks the kept take again
  before it animates.
- A take you removed stays removed. A take the run withheld (the adult check) stays out.
- If you reject the take the run kept, it is not kept, and **What it did** says so.

**Screen side** (her side in a two-shot, the side she looks to when alone) is the run's own field
when the run sets it from the scene's side. It lands like a take: it is not counted as an edit and
never shows the choice, so you can edit the line while the run sets the side. If you set the side
by hand, on the shot or with Short's swap (**set**), yours stays and the run doesn't replace it.

### Older data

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
take put back from the trash) or a run (its keep-best, or a shot cut from the master). A take
kept before this was recorded reads as yours, so a run never overrides a choice it can't tell was
its own.

Your kept take stays kept even when it was made before the shot changed:

- When its still is stale, a run still renders the shot, but it adds the new take beside yours.
  It doesn't keep the new take or animate it. **What it did** says _Cafe: your kept take was
  made before the beat changed; take 6 is new_.
- When only its clip was made before you changed the line, a run that animates doesn't make the
  clip again. **What it did** says _Cafe: your kept take's clip was made before the line changed;
  not animated over your choice_.

The line stays while that take is the kept one. A take a run kept goes as described above: the
run's new take can replace it, and its clip is made again.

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
