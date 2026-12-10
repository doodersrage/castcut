# Server clips filed later

Until 2026-12-08, a Scene run rendered on the server made clips that never reached the Gallery.
The clip played on its shot, but it had no Gallery entry. As a result:

- It did not follow its still's adult mark.
- The storage page could not see it.
- The checks the run made on it (its hearing and its drift) were not kept.

Server runs now file their own clips. The next time you open the app after updating, Castcut files
those older clips once.

## What happens

About eight seconds after the app opens, Castcut lists the clips your server runs made that have
no Gallery entry. A clip in a run's starting snapshot was made on the page, so it doesn't count.
Each clip is filed in the Gallery:

- **As a clip of its still.** The still's entry is the clip's parent, so the clip takes the
  still's adult mark and follows it. If the still is held or withheld later, the clip is too.
- **Read before it can leave.** Each clip is held until the picture check reads it, even when
  its still has passed. A clean read takes the hold off. A flagged or failed read sends it to the
  Gallery's adult re-check.
- **Films made from it wait for it.** A film cut from such a clip before it was filed is held
  too, by its link to its shots, until the clip's read passes. It still opens and plays in the
  app.
- **Linked to its still on the server.** The server's adult list links each filed clip to its
  still, as it does for clips server runs make now. The clip is held on every route out of the
  app (its file, its job id and its Gallery entry) exactly while its still is held, even when no
  page that has the still is open. When the still passes, the clip is released.
- **When it was made**, not when it was filed. There are no words (they were not kept) and no
  workflow.
- **With the checks the run kept on it**, if any. For example, a clip heard talking keeps
  `clipTalks`. Every check that wasn't kept is marked **not checked**: its drift, and what it says
  (**hearing**, a new kind of check). The Gallery card shows "unchecked: drift, hearing".
- **Replaced** when its take now holds a newer clip (the shot was animated again). It is filed so
  it follows its still and storage can see it. The card shows "replaced". A replaced clip is no
  take's clip. Shot, Make it move and Cut read a take's clip from the Scene, so they never show or
  pick it. You can still add it to a film yourself from Cut's Add from Gallery.

The clips are then put in the re-check queue of the run that made them. When no run is rendering
and the model is free, each clip is heard (Whisper on ComfyUI) and checked for drift (the vision
model). What the checks find replaces the "not checked" marks. A clip that says something other
than its line gets "may say …" (shown as "speech"). A clip with no line that talks is marked so,
and Cut plays it quiet or ends it before it talks, as it does for a run's own clips. Nothing is
rendered again. The run's What it did records each check.

Until a clip is heard, Cut plays it as it is and lists a reminder in its checks: "what its clip
says not checked (filed later from a server run — its checks were not kept) — it plays as it is".
This is a warning, never a block. It is not counted in Check quality.

One notice says how many clips were filed, for example: "Filed 38 clips from server runs in the
Gallery (29 on a take, 9 replaced by a newer clip); their checks will run when the model is free."
If there is nothing to file, there is no notice.

A clip waits when its still's Gallery entry is on the server but hasn't reached this browser yet.
It is filed on a later open, once the still has arrived, so it always gets its still's adult
mark. While clips wait, a notice says how many, for example: "Filed 35 clips from server runs in
the Gallery; 3 more wait for their still to reach this browser and are filed on a later open." It
is said again only when the count changes. When the last one is filed, the usual notice follows.

## Who can open the clips

The back-fill doesn't change who can open a ComfyUI file (the file owner rule, v4.28.0). It adds
no file or job owner records. A clip whose file is already traced to your account (a take's clip
named by your Scenes) opens for you as before. A replaced clip is usually named nowhere, so its
file has no owner record. It is treated as untraced: only the install's administrator can open
it. With sign-in off there is one user, who can open it.

## The record

Each account has a record of what was filed, kept in the server store (`kv` row
`server-clip-backfill`). It lists the clips' job ids and their Gallery entry ids, which of them
were replaced, and which were queued for their checks.

A job id in the record is never filed again, even if you delete its entry later. If the app is
closed partway, the next open carries on from the record. A clip that was filed but not yet
recorded is recorded without being filed a second time. Once every clip is filed, the record is
marked done and the runs are not read again.

## The way back

To remove exactly what the back-fill added:

1. Stop the app and close its tabs. Keep a copy of `studio.sqlite` from the data folder.
2. Do a dry run. It changes nothing. It lists the entries it would remove, and counts what it
   would take off the adult list, kind by kind:

   ```bash
   node --import tsx scripts/clip-backfill-undo.mts <data folder>
   ```

   Add `--owner <user id>` to limit it to one account.

3. Remove them:

   ```bash
   node --import tsx scripts/clip-backfill-undo.mts <data folder> --apply
   ```

The script removes only the entry ids in the record whose entry is that filing (the clip's job id
or the filed-later mark). It deletes them the way a Gallery delete does, so a browser drops its
copy at its next sync. It does not touch ComfyUI's files, your Scenes, the runs, or any other
Gallery entry. The record stays, marked undone, so the clips are not filed again. Kept copies of
the removed entries stay on disk until **Settings → Data → Find old copies** removes them.

On the server's adult list, it takes off what filing those clips added, and nothing else. That
puts the held list back as it was before the back-fill:

- **The clips' own records**, held for their picture read.
- **The links to their stills** (kv `adult-derived-links`). The record lists each link the
  back-fill wrote, with its time. A link that was there already is put back as it was. A link
  written again since (another time) is left.
- **The records of films cut from these clips** that only they held. Without them the films can
  go out again, as before the back-fill.

What the script leaves as it is:

- **A clip read since it was filed, with a result of its own**: read clean, passed, withheld,
  or flagged as adult by its picture read. Its entry, its result on the adult list and its links
  stay, and so do the holds on films cut from it. The dry run counts these clips. A clip whose read
  hasn't run yet, or couldn't run (the picture check off or failing), has no result: it is taken
  off with the rest.
- **An entry already gone.** Its record on the adult list stays, because a later read may have
  written it.
- **The checks already queued** on the runs that made the clips. They still run and are kept on
  the runs, but no Gallery entry receives them, and nothing is filed again.

## Older versions

An older version shows these entries as ordinary clips of their stills. It ignores the record. It
also drops the "hearing" mark when it reads a clip's checks (it keeps only the kinds it knows), and
the "replaced" mark has no effect there.
