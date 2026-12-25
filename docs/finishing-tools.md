# Finishing tools

On any finished moment in Short or Story scene, open the card's **⋯** menu. Each result goes in the
Gallery next to the original (nothing is lost) and replaces what the card shows. The clip tools
are in the [Gallery](#gallery) too.

| Tool                                   | Works on | Takes about*      | You give it                  |
| -------------------------------------- | -------- | ----------------- | ---------------------------- |
| [Sharpen & smooth](#sharpen-smooth)    | A clip   | 3 min             | —                            |
| [Make more realistic](#realism)        | A clip   | A few min per 5 s | —                            |
| [Restyle](#restyle)                    | A clip   | 6 min for 5 s     | A style                      |
| [Remove or replace](#remove)           | A clip   | 6 min for 5 s     | What goes, painted           |
| [Change the background](#background)   | A clip   | 6 min for 5 s     | The new place, in words      |
| [Copy moves from a video](#copy-moves) | A still  | 5 min for 5 s     | A video of one person        |
| [Direct a move](#director)             | A still  | 3 min for 5 s     | A few beats, posed or picked |
| [Motion brush](#motion-brush)          | A still  | A few min for 5 s | Paths drawn on it            |
| [Dance to music](#dance)               | A still  | 10 min for 6 s    | A song                       |
| [Lip-sync to a recording](#lip-sync)   | A still  | 7 min for 5 s     | Your voice or an audio file  |
| [Relight](#relight)                    | A still  | 1 min             | A light                      |
| [Sketch over this still](#sketch)      | A still  | 1 min per render  | Strokes and a few words      |
| [Upscale to 4K](#upscale)              | A still  | 20 s              | —                            |

<small>*On a 24 GB card, once the model is loaded. The models are listed in [Models](models.md).</small>

## Where they are in the ⋯ menu

**Short** groups its card menu in the order a shot is worked on. A group with nothing to offer
yet is left out.

| Group                  | What's in it                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| _(top)_                | Edit moment · Open full size                                                                       |
| **Redo**               | Requeue · new seed · Looks wrong · redo · Retry · Queue this moment only · Reroll plan             |
| **Touch up the still** | Fix an area… · Sketch over this still… · Relight… · Upscale to 4K                                |
| **Make it move**       | Animate · Copy moves from a video… · Direct a move… · Dance to music… · Lip-sync to a recording… |
| **The clip**           | Sharpen & smooth clip · Make more realistic · Make it 30 s · Add sound · Use this voice          |
| _(bottom)_             | Open in ComfyUI                                                                                  |

The phone's Short board (`/m/day`) has the same menu, _Make it move_ included: Copy moves and
Direct a move open full-width there.

**Story**'s scene menu is one list: the same still and clip tools sit after Edit scene,
Queue, Animate and Play another.

## In the Gallery { #gallery }

Open a finished clip's **⋯** menu in the Gallery → **Clip**: **Sharpen & smooth**,
**Make more realistic**, [**Restyle…**](#restyle), [**Remove or replace…**](#remove) and
[**Change the background…**](#background).
Short, Shot and Story's card menus have **Restyle…** too. A finished still's **⋯** → **Make it move** has
[**Direct a move…**](#director). The new clip is kept next to the original. One clip job runs
at a time.

These two — and Copy moves, Dance to music, Lip-sync and Upscale to 4K — run in the background. The **jobs tray** shows how far along a job is (Make more realistic
counts its parts and gives the time left) with a **Cancel** button, which also stops the work in
ComfyUI. Reloading or leaving the page doesn't lose the clip: the tray carries on, keeps the clip
in the Gallery when it's done and puts it on the moment in Short or Story scene next time that's open.
A failed job stays in the tray with **Retry**, or **Install** when model files are missing.

---

## Sharpen & smooth { #sharpen-smooth }

Brings a clip up to **1280** on the long side and gives a 16 fps clip **twice the frames**.
The sound is kept.

!!! example "Live"
A WAN clip, 672×880 at 16 fps → 978×1280 at 32 fps in under 3 minutes.

- Longer clips are finished a few seconds at a time and joined, so a 30 s clip doesn't run
  ComfyUI out of memory. A 30 s Make it 30 s clip (768×1024 → 960×1280) took about 15 minutes in
  10 parts, with ComfyUI using about 2.5 GB more than before it started.
- Each part is sized to ComfyUI's free memory. If not even a second fits, it stops and says so —
  close other apps on that machine, or restart ComfyUI.

---

## Make more realistic { #realism }

Re-renders a finished clip at low strength on WAN 2.2 so waxy skin, CGI water and over-smooth
detail turn into real texture. Motion, framing and faces stay. The clip's own sound is kept.

- The menus run **medium** strength (0.3). `POST /api/clip/realism` also takes
  `"strength": "light"` (0.2) or `"strong"` (0.4) — more real, but further from the original.
  It answers `{ job }` at once; follow it with `GET /api/clip/jobs?jobId=` (its `note`, `done`
  of `total`, `etaSec`, and `url` when completed) and cancel with `DELETE` on the same URL.
  `/api/clip/finish` works the same way.
- Clips longer than 81 frames (about 5 s at 16 fps) render in overlapping parts that are
  crossfaded back together. Each part takes a few minutes.
- Clips bigger than 720p are re-rendered at 720p.
- Run **Sharpen & smooth** after it for the full size and frame rate.

---

## Restyle { #restyle }

Repaints a clip in a style — **Anime**, **Film noir**, **Claymation**, **Watercolour**,
**Vintage film**, **3D animated**, or **your own style** in a few words ("1980s VHS", "oil
painting") — keeping its scene, framing and motion. The clip's depth
guides the new picture, and the vision model names what's in it and its colours first, so a red
dress stays red. The sound is kept.

!!! example "Live"
A 5 s clip (768×1024, two parts) in about 6 minutes: the pose, the steps, the counter and the mug
followed the original; the dress, shoes and walls kept their colours.

- Without a vision model (Settings → LLM) it still restyles, but colours can change: depth
  carries none.
- Needs WAN 2.2 Fun VACE (both experts, 17 GB each) and both WAN 2.2 Lightning LoRAs — the job
  offers **Install** when they're missing. When ComfyUI has under 40 GB of RAM free it runs on
  the low-noise expert alone — one model instead of two, a little faster; the person keeps the
  look, the place stays closer to the clip and a little less stylised.

## Remove or replace { #remove }

Paint over something in the clip's first frame — a sign, a cup, a passer-by — and it's followed
through the clip and filled from the scene around it. Name something in **What goes there
instead?** and it becomes that ("a small glass of orange juice"). The rest of the clip and its
sound are unchanged.

!!! example "Live"
A mug in a moving hand, replaced with a glass of orange juice: the glass stayed in her hand on
every frame of a 5 s clip, in about 6 minutes.

- **Follow it as it moves** uses SAM 3.1 (1.75 GB). Off, or without it, the painted area is the
  same on every frame — fine for something that stays put.
- Same models as [Restyle](#restyle). ComfyUI's models are unloaded when it's done, if
  nothing else is running or waiting there, so the memory comes back.

## Change the background { #background }

Say where they are now — pick one of the places offered (a beach, a rainy street at night, a café,
a snowy forest, a rooftop at sunset) or write your own — and the place behind the people is
redrawn as it, all through the clip. The people are found in every frame by SAM 3 and kept as
they are: faces, clothes, movement and sound unchanged.

- Needs someone in the shot: with nobody found it stops and says so, rather than guessing.
- The light on the people stays as it was — a daylight shot on a night street can look pasted on;
  a place in similar light sits best. On a longer clip the new place can shift a little where its
  parts join.

!!! example "Live"
    The staircase clip as "a rainy city street at night, neon signs reflected on the wet
    pavement": she, her dress and the mug untouched, a wet neon street behind her, about 6 minutes
    for 5 s.
- Same models as [Restyle](#restyle), plus SAM 3.1 (1.75 GB).

## Copy moves from a video { #copy-moves }

Film yourself (or pick any video of one person) and the still's person does the same moves —
body, hands and face.

- Frame it like the still: full body to full body, head and shoulders to head and shoulders.
- Up to **30 s**, 80 MB. Tick **Keep the video's sound** for talking or music.
- The background comes from the still.

---

## Direct a move { #director }

No video to copy? Direct one. **Direct a move…** opens the Director on the still: line up a few
**beats** for the Cast member, check them on the 3D body, then **Render**. The Director films the
3D body doing it and sends that through [Copy moves](#copy-moves), so the clip keeps her face,
hair and clothes and lands where Copy moves' clips do.

**Continue with a directed move…** (a finished clip's ⋯ → The clip) carries the clip on with
moves you direct: the Director opens on the clip's last frame, and the move is joined onto the
clip, which it then replaces (the original stays in the Gallery). It keeps the clip's framing —
she stays the size she is, a raised hand may leave the picture — adds nothing to the room (sit
only where the clip shows a seat), is filmed at the clip's 24 fps so no frames are made up, eases
in from the last frame and has quiet room tone under it where the clip had sound. Mix it with
**Make it 30 s**: written parts and directed parts, in any order.

- **Start from** her pose in the picture (read from the still) or Stand, Sit, Kneel, Lie down,
  Walk. **Pose…** on a beat opens the [3D pose editor](guide-day.md#the-pose-editor).
- **Add a pose…** adds a pose she moves into: it opens where the last beat left her, pose it and
  **Use this pose**. **Move in** is how long she takes to get there; **Hold** how long she stays.
- **Ready-made moves**: Walk forward (small steps), Turn around, Sit down, Stand up, Wave, Reach
  up, Look over shoulder, Nod, Shrug, Bow. Every one but the nod is a real person's movement —
  motion capture from the [CMU database](pose-reference-credits.md#cmu-graphics-lab-motion-capture-database)
  on the 3D body — so her weight shifts, her shoulders and wrists move and the timing is a
  person's, not an even ease. Moves in place keep both feet planted. **Length** stretches or
  squeezes a move. Or pick a ready-made direction (_Wave, then turn away_, _Walk up and wave_, …)
  after the start pose.
- **From a video…** takes the moves from your own video (up to 10 s): one person, whole in the
  frame. ComfyUI reads her body in every frame (about 20 s for 5 s of video), the 3D body follows
  it, and it becomes the next beat — stretch it, put moves or poses before and after it, and it
  is framed like the still. Only the movement is kept, not the person in the video, so less of
  their look reaches your Cast member than with [Copy moves](#copy-moves) straight from the
  video. Feet are not pinned the way the ready-made moves' are; a video shot from one place reads
  best.
- **The timeline** under the preview: tap to jump, drag a beat's right edge to make it longer.
  **Play** loops it; the slider scrubs. Each beat starts where the one before left her, so
  moving a walk earlier carries the rest along.
- **Feet stay planted** between beats: a foot on the floor before and after a beat stays where
  it is (her hips travel instead of the foot sliding), and a foot that has further to go takes a
  step while the other holds her weight. Sitting down from standing keeps both feet put.
- **Camera**: _Like the still_ frames her as the still does — her neck and hips at the same
  height in the picture, the same size — or pick a shot. Height, direction, lens, and an
  optional slow push in, pull out or pan. When the move needs more room than the still has (a
  walk toward the camera), the clip still starts framed like the still and the camera eases back
  before she would come too close to the edge (it says so under the timeline). Copy moves sizes
  her to the still at the first frame and then follows the video, so the first frame always
  matches the still, and the whole move keeps a little room under her feet (her shoes and the
  model's own drift reach a bit past the 3D body's). A picked shot steps back from the start
  instead.
- **Her pose in the picture** starts her as the still shows her, standing straight with her head
  level (a photo can't show a lean toward or away from the camera, so none is guessed).
- **A seat to sit on**: Copy moves draws the room from the still, not from words — a chair
  only named in Place was not drawn and she sat on air. So when a beat sits down (and she
  isn't already sitting in the still), **Put a wooden chair behind her in the still first** is
  on: a quick edit (the Qwen Rapid AIO checkpoint, a few seconds) puts the chair — a sofa when
  she sits back, or the seat Place names — behind her in the still the clip starts from, and
  she sits on it. When the still already shows a chair, sofa, bench, stool or bed behind or
  under her, the vision model says so (one quick question per still, asked once a beat sits)
  and the box starts **off**, so a second seat isn't added; with no vision model it stays on —
  untick it yourself then. The edit frees ComfyUI's memory before and after it when nothing
  else is running or waiting there; if it still runs out of memory the clip goes ahead on the
  still as it is and the job says _Done, without the seat_. Copy moves itself, out of memory,
  frees what it can and tries once more straight away (next in the queue, without stopping anyone's running job).
- **Place** starts as the moment's place. She leans on whatever the still shows: a beat that
  leans well over (or sits, with the seat edit off) warns you, and one tap — **Add a wall to
  Place** (or a chair) — writes it into Place.
- **Saved directions** keeps directions by name for this Cast member. A name already used gets a
  number (_Wave 2_) and the older one stays as it is; delete the one you don't want. Saving the
  same direction again under its name adds nothing. They sync like My poses,
  so the phone and the desk see the same list (directions an earlier version kept in one browser
  join it the first time the Director opens there).
- About **5 seconds** renders in one part (about 3 minutes on a 24 GB card). Longer, up to
  **30 s**, renders in parts, one after the other. **Save driving video** downloads the 3D body
  clip (a Motion-JPEG AVI) instead.

!!! tip
Keep the camera close to how the still was shot: the background and the camera come from the
still, the Director only gives the moves. A full-body still suits walks and turns; a waist-up
still suits waves, shrugs and nods.

---

## Motion brush { #motion-brush }

Gallery ⋯ on a still → **Make it move** → **Motion brush…**. Drag from something to where it
goes — a hand up to the face, a car down the road — and click to pin what should stay put; the
still moves along your strokes for about 5 s (WAN-Move). **What happens** adds a few words.

- Each path is walked at an even pace over the whole clip; draw it as far as it should go.
- Needs WAN-Move (16.4 GB) with the LightX2V I2V LoRA and CLIP vision H — **Install** offers the
  missing ones.

## Dance to music { #dance }

Pick a song, a **style** (Street, K-pop, Latin, Chinese classical, Tap) and **how big the
moves are**. She dances to it on the beat.

!!! tip
Use a **full-body** still **with its room**. A white studio plate barely moves and grows a
room halfway through. The moves are modest even at _All out_.

---

## Lip-sync to a recording { #lip-sync }

Record a line in the browser or pick an audio file — your voice, a TTS file, a song — and the
still's person says it.

- **Two people in the still?** Give the person on the right a recording too. They answer
  after the person on the left.
- Talking clips (Short's **Line**) make their own voice; this one keeps yours.

---

## Relight { #relight }

The same picture in a different light: **Golden hour**, **Window daylight**, **Lamp at night**,
**Overcast**, **Neon night** or **Candlelight**. Faces, pose and room are kept.

---

## Sketch over this still { #sketch }

Draw rough shapes and colours over the still, say what they are (_a red umbrella in her
hand_), and pause — it re-renders as a photo each time you stop drawing. **Use this** keeps it.

!!! example "Live"
A red half-circle and a stick became an open red umbrella in her hand; nothing else changed.

---

## Upscale to 4K { #upscale }

The still restored and enlarged to 3840 pixels on the long side — for a poster, a print or a
wallpaper. Uses SeedVR2, the same model as Sharpen & smooth. The face stays the same; skin, hair
and fabric get real detail instead of blur.

!!! example "Live"
880×1184 → 2854×3840 in 19 s.

---

## Out of GPU memory?

A video model and a loaded vision LLM don't both fit on 24 GB. These tools free a
same-machine LLM (it reloads on its next call) and, when nothing else is running or waiting in
ComfyUI, its cache, then try once more.
