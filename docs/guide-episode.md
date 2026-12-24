# Make an episode

A whole episode — a half hour, 40 scenes, a few hundred shots — from one idea to a cut film. It is
the [Shot](guide-scene.md) page's Script and Runs and [Cut](guide-film.md), used in order; this
page is the order. **Make the whole episode for me** does all of it in one go (see
[Autopilot](#autopilot)); the steps below are what it does, and what to do by hand when you want a
say in each.

## Before you start

- **The LLM on** (Settings → LLM, e.g. LM Studio with a local 8B model or better): it writes the
  episode, casts the new parts and plans the shots.
- **ComfyUI** with the still engine (Qwen Image 2.1 is the default) — and, to animate, the clip
  engine; for music by scene, ACE-Step.
- **The lead** — the Cast member the episode is about — with a plate, and a **kept voice** (Cast →
  Voice) so their lines sound the same all the way through. A partner who is already in the Cast
  should have one too. A Cast member who speaks without one is given one the first time the film
  is cut, which you may want to audition first.
- **Time.** About a minute a still on a desktop GPU: a 480-shot episode is eight hours or so with a
  redo now and then — overnight. Animating every shot is many times that; **only the shots with a
  line** is the middle way.

## By hand

1. **Write it.** **Script** (`/script`) → **Write an episode…**: what it's about, about how many
   minutes (a scene for every 45 seconds: 40 for a half hour) — or **In scenes**, a count (2–40)
   for a short — and a tone. From [Short](guide-day.md), **Write it as a script →** opens it on the short's
   idea, its mood as the tone and a scene per moment. **Write the outline**, change
   what you like — its **story bible** too (who they are, how they talk, what is unresolved),
   which every scene is written with and grows as it goes — **Write the screenplay**, then
   **Put it in the script box** and **Keep this script**. The screenplay is written by the
   server: you can close the page while it writes. **Write an episode…** opens it again where it
   got to, and a notice says when it's written (its link opens it). A server restart carries on
   from the last scene written — unless the LLM is one whose key you gave in this browser's
   settings, which the server never keeps: then **Carry on writing** goes on from there. Kept, it is **read through**: its
   running time against the target, scene by scene, and an editor's notes on the whole (the
   story's turn, beats played twice, voices, the bible) — open each note's scene or dismiss it.
   (A Cast keeps 24 scripts on its list; **Archive** keeps older ones in the app, restorable.)
   **Table read** plays it as sound — the lines in the Cast's kept voices — before anything renders.
   **Edit this scene** changes a scene in place (or **Rewrite this scene** to an instruction)
   without losing its shots. **Write the next one…** starts the next episode from this one's
   bible. ([Script](guide-script.md))
2. **Who's who.** **Confirm** each part the page suggests. A part that comes back and isn't in the
   Cast is listed: **Make … Cast** casts them from their lines and renders their plate, one at a
   time, so their shots show them instead of the lead.
3. **Plan the shots.** Under each scene, **Draft with the LLM** (or **Draft shots**, by the rules).
   Change, split, merge or reorder what you want; the **Storyboard** shows the lot. **What it will
   cost** says how long the render takes, scene by scene; **Fit to a time budget** proposes the
   nice-to-have shots to leave out to fit a night.
4. **Prepare the run.** **Prepare a run…** makes every planned shot a shot and lists the run.
   Under the limits, **Episode**: **Keep the best take by its checks**, **Redo a failing take**
   (once is a good start), and **Animate** if you want clips. **Start the run**: it renders on
   the server, so the page can be closed, and its panel is on Script, under the script.
   ([Episode runs](guide-script.md#episode-runs))
5. **Look at _To check_.** When it's done, the run lists the shots whose best take still missed a
   check: open each, keep another take or make one. Everything else is kept already.
6. **Cut it.** Cut → Shots. Under Options: **Read the lines on stills** (a cut of stills then
   talks), **Widen stills to 16:9** for a wide film, **Music by scene**, and **Content
   Credentials** left on. **Cut film** — a film this long renders in pieces.
   ([Cut a film](guide-film.md))

## Autopilot

In **Write an episode…**, tick **Make the whole episode for me**: once the outline is written,
before **Write the screenplay**, or once the screenplay is written (then the button becomes
**Make the episode**). Ticked before writing, it starts by itself when the last scene is written,
and you can close the page as soon as writing starts: you get a notice when the episode is ready to
render (see below). Its choices:

| Choice                            | Default | What it does                                                                                    |
| --------------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| **Make the recurring parts Cast** | on      | Step 2's **Make … Cast** for every part listed (never a child, a numbered extra or a bare role) |
| **Redo a failing take**           | 1×      | 0–3 redos when even the best take missed a check                                                |
| **Animate**                       | nothing | Nothing (a talking animatic of stills), **the shots with a line**, or **every shot**            |
| **Cut the film when it's done**   | on      | Opens Cut when the run ends and cuts it (step 6)                                                |
| **16:9 stills**                   | on      | Shoots every still wide (nothing to widen in the cut); sets Shot's **Frame** to 16:9            |

**Make the episode** then:

1. keeps the script;
2. confirms Who's who where a name matches one Cast member (a part with two possible matches, or
   none, stays a stranger unless it's cast in the next step);
3. makes the recurring parts Cast — each plate is rendered and waited for in turn;
4. plans every scene's shots with the LLM, by the rules for a scene the LLM can't plan;
5. prepares the run as an episode run — the best take kept, your redos, your animation, its limits
   fitted to the script (a take per Shot and its redos, up to a day) — and starts it;
6. when the run is done, opens Cut and cuts the film: the lines read, the stills widened for a wide
   film, music by scene, then **Cut film**. Shots the pre-cut check would ask about are cut anyway:
   they are on the run's _To check_ list.

**When the run ends with no page open**, the server reads the episode's lines ahead and marks it
**ready to cut**: a notice says _Your episode is ready to cut_, how many lines were read ahead
(and how many are left to the cut, and why: no voice yet, a line it couldn't be sure of, a line it
couldn't read) and about how long the cut takes — music by scene and the encode, plus a minute for
each line left. The next time any page is open, **Cut it now** opens Cut and cuts it as above;
**Not now** hides it until the next visit. Once Cut keeps the film, the offer goes. The run's
_What it did_ says the same count.

**Voices before the run.** Anyone in the script who speaks and has no voice is given their base voice
before the run starts — the one Cut would give them — so their talking clips and their read lines
sound the same, and their lines are read ahead too. Anyone with a voice already is left as they
are. Each person given a voice is listed with a play button, **Hear other voices** and **Use my
own recording**, as on their Cast page.

- **When the run makes talking clips** (Animate: the shots with a line, or every shot), it waits
  for you before it starts: **Start the run** keeps the voices as they are then (**Don't render
  it** stops there). Close the page while it waits and the notice says so: _One click needed:
  choose voices for … before … renders_.
- **Otherwise** (nobody new needs a voice, or Animate is nothing) the run starts straight away and
  the list stays on the Script page until **Done**. Change a voice before the cut and that person's
  lines are read again in it; the others' reads are used as they are.

Someone whose talking clips were made before, without a voice, gets a note on their Cast page:
_Voice given on … for …. Clips made before this may sound different._

Steps 1, 2 and 4, and a read-through of the script (its notes, as **Read it through** gives
them), run on the server. Steps 3 and 5 need the page: the Cast's plates and the run's settings are
this browser's. So **keep the page open until the run starts**: the line above the scripts says
about how long that is, from the script's size: about half a minute a scene with the LLM, plus a
minute and a half for each part made Cast; a 12-scene short is about 7 minutes and a 40-scene
episode about 20 minutes plus its parts. Once it says _The run has started_, you can close the page;
the run and the cut go on without it.

**If the page is closed before the run starts**, the server finishes its steps and stops there,
with a notice: _One click needed: make … a Cast member_ (or _start rendering “…”_). Rendering
hasn't begun. The notice opens the script, with its shot count, running time and read-through
notes. Read it, change it if you like (a scene whose text you change is planned again when you start; planned shots you change stay), then
click **Make … and start the run** (or **Start the run**). **Don't render it** leaves the script as
it is. The same panel shows on Script for this Cast until you choose.

If keeping the new script would go over this Cast's script limit, the autopilot waits and asks.
It never archives a script by itself: choose one to archive, and it carries on. If the server
restarts during its steps, it carries on by itself; if your LLM needs a key, it stops and says so
instead (the key is never written down), and **Carry on** on Script picks up where it was.

**Where the LLM gives up, it says so.** A scene the LLM couldn't plan is planned by the rules, a
read-through it couldn't do is skipped, and a part it couldn't cast is left for you, but never
silently: the review point, its notice, the line above the scripts and the run's panel (pinned at
the top of **What it did**) say how many and why, for example _Shot plans: 3 of 40 scenes planned
by the rules, not the LLM — the LLM could not load (the GPU was full) (3)._

The line above the scripts says where it is (_Planning the shots: scene 12 of 40…_, _Running…_),
and on Cut the line above the status does. The film lands in **Your films** like any other.

### What it can't do for you

- **Go on after a pause.** The run renders on the server — close the page, it goes on — but a run
  that pauses, by itself (when a take fails) or by you, doesn't cut: Castcut says it stopped and
  why, on any page; resume it on Script and the cut follows when it's done.
- **Choose voices.** Give the lead (and anyone you care about) a kept voice first; the autopilot
  gives the others one the first time they speak.
- **Judge the takes.** It keeps the best by the checks. _To check_ is the list of shots worth a
  look; after fixing some, cut again by hand.
- The cut is the episode's script alone, in its order — its made shots and a card for any not
  made yet. Under **Scripts and shots**, tick other scripts to play after it, or **Shots with no
  script**.

If a step fails — the LLM is down, the run can't be prepared — it stops there and says so, with
what it did kept: carry on by hand from that step.
