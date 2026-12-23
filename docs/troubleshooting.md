# Troubleshooting

Common failures, where to click, and what to check in Settings or `.env.local`. Queue failure playbooks in the app mirror many of these routes automatically.

## Common questions {#common-questions}

??? question "A still has an extra hand, a third leg, or bodies melted together"
    Usually the pose words gave a limb two jobs (on a knee *and* on her breast), so the model drew
    both. Castcut's recipes now give every hand and leg one job; if one still slips, **⋯ → Requeue
    · new seed**, or **Fix an area…** and paint over the stray limb.

??? question "She doesn't look like the Cast"
    Turn on **Quality → Balanced** (Face finish) or **Best** (Auto-review). Check the plate on the
    Cast page — a small or turned face on the plate weakens every still.

??? question "\"ComfyUI is offline\" but it's running"
    The banner shows the address it tried and why. Fix the address in **Settings → ComfyUI →
    Connection** (ComfyUI must listen beyond localhost if Castcut runs in Docker).

??? question "Out of GPU memory"
    A video model and a loaded vision LLM don't both fit on 24 GB. The video tools free the LLM
    and retry once, and so does a run for its takes and clips (its **What it did** counts
    them); for other jobs, unload LM Studio's model or use **Retry as Draft**.

??? question "Renders are slow to start"
    ComfyUI runs one job at a time. **Queue** shows what's ahead; quick checks jump ahead of renders.

??? question "Suggest moments / Suggest a line does nothing"
    These need an LLM — **Settings → LLM → Built-in LLM** is the quickest fix.

??? question "Built-in LLM: \"This server's system (musl …) can't run llama.cpp's builds\""
    You're on the Docker image, which can't run llama.cpp itself. Run llama.cpp's server
    container next to it and point Castcut at it — step by step in
    [Built-in LLM in Docker](configuration.md#llm-in-docker).

---

Jump to: [Common questions](#common-questions) · [Heal & ComfyUI](#heal-comfyui) · [Queue & VRAM](#queue-vram) · [LLM & vision](#llm-vision) · [Auth & email](#auth-email) · [Play funnel](#play-funnel) · [Storage](#storage)

---

## Heal & ComfyUI {#heal-comfyui}

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Tools show “ComfyUI unreachable” | Wrong URL, Comfy down, firewall | Settings → ComfyUI → **Connection**; run **Heal & ready** on Overview |
| `object_info` / missing node errors | Custom nodes not installed | Heal installs via ComfyUI-Manager; or Settings → **Workflow map** → install pack |
| Jobs stuck “waiting for output” | Slow GPU, orphan queue | Open **Queue** — claim orphans, import history, retry |
| Half-healed / restart timeout | Host still booting | Overview heal again; check Comfy logs |
| Wrong host picked in pool | Pool order / sticky host | Settings → ComfyUI → cluster hosts; use **Retry on another host** on failed jobs |
| Castcut nodes *Missing* / *Outdated* | The optional Castcut node pack isn't in ComfyUI (or is older than the app's). Best of two runs as two jobs either way for now | Settings → ComfyUI → **Castcut nodes** — see [Castcut nodes](castcut-nodes.md) |
| ComfyUI-Manager refuses an install (“security error”, `allow_git_url_install`) | Manager security settings | Git-URL installs need `allow_git_url_install = true` in `user/__manager/config.ini` and `--listen 127.0.0.1`; restart ComfyUI — or copy the file ([Castcut nodes](castcut-nodes.md#when-comfyui-manager-says-no)) |

!!! note "SSRF hardening"
    Production: set `COMFYUI_ALLOW_CLIENT_URL=false` and pin `COMFYUI_API_URL` or pool — see [configuration](configuration.md).

---

## Queue & VRAM {#queue-vram}

| Symptom | In-app playbook | Settings / action |
| --- | --- | --- |
| CUDA OOM / out of memory | Gallery or Queue **Retry as Draft/Final**; VRAM guide link | Settings → ComfyUI → **VRAM guard**; lower quality profile |
| LoRA / checkpoint not found | **Remap loaders**, **Retry without LoRAs** | Settings → **Model assets** / **LoRA library** |
| Inpaint mask missing | **Open Inpaint** guide | Draw or upload mask before queue |
| Batch partial failure | **Open Queue** | Retry failed rows; check status message clusters in Gallery (error filter) |
| Identity / LoadImage missing | Connection guide | Re-upload refs; check pinned host paths |

Failed job recovery banner on Gallery (`?status=error`) groups errors and offers one-click fixes.

---

## LLM & vision {#llm-vision}

| Symptom | Fix |
| --- | --- |
| Generate returns rules fallback only | Settings → LLM → **Built-in LLM** (installs llama.cpp and a model, no LM Studio), or set `LLM_API_BASE_URL` + `LLM_MODEL` in `.env.local`; Settings → LLM session override |
| Image → Prompt / Refine vision fails | Set `LLM_VISION_MODEL` (must support vision); not text-only |
| Scan with vision errors | Same as above; uploads use JSON data URLs by default |
| Slow or rate-limited | Check LLM provider; enable backpressure settings if configured |

---

## Auth & email {#auth-email}

| Symptom | Fix |
| --- | --- |
| Login 404 / disabled | `PROMPT_AUTH_ENABLED=true`; create users under `PROMPT_DATA_DIR/auth/` |
| Invite link points at localhost | Set `PROMPT_API_URL` to public origin |
| SMTP test fails | Settings → Users → SMTP or `PROMPT_SMTP_*` + `PROMPT_EMAIL_FROM` |
| API 401 from Comfy nodes | Set `PROMPT_API_TOKEN`; nodes send `Authorization: Bearer` |

See [configuration — production checklist](configuration.md#production-checklist).

---

## Posing looks wrong (stance ignored, wireframe bleed) {#pose-guide}

Short and Story stills get their stance from an **Image 3 pose guide** — an OpenPose keypoint map
(optionally with hand keypoints: **Settings → Prompt quality → Pose guide style**) drawn on a
canvas in your browser, uploaded to ComfyUI, and attached as the third
image. Open **Show pose guides** under the status line to see exactly what each moment sent. With
more than one person, the prompt names the Cast lead by position ("the lower (underneath)
skeleton") because OpenPose colors mark limbs, not people. When that guide does not
arrive, the still keeps the pose of the Image 1 plate, which looks like "the beat was ignored"
and like "every moment has the same pose".

The Short status strip (under the moment board, desk and phone) now says what happened after each
queue:

| Line | Meaning | What to do |
| --- | --- | --- |
| `Pose guide (OpenPose) attached on 4 of 4 moments.` | Image 3 reached the queue for every moment | Posing problems are prompt/model quality, not plumbing. If the map itself looks wrong in **Show pose guides**, the beat text picked the wrong layout |
| `Pose guide failed on … — <reason>` | The canvas render or the ComfyUI upload threw | Check the reason; most are ComfyUI upload failures (offline, auth, wrong URL). Full error is in the browser console |
| `Pose guide attached on a non-Edit model (…)` | The guide went to a text-to-image model | Switch the engine in Short to an Edit model — a T2I model copies the wireframe into the still instead of reading it as a pose |
| `Pose guide off on … — no plate` | No plate is set, so there is nothing to pose | Set a Short plate (Look or Outfit Keep) |

Story logs the same failures to the browser console (`Story pose guide could not be attached: …`),
and each Story scene card has a **Pose guide** drawer showing the guide its latest still used.

### Did the still follow its guide? (pose check)

**Settings → ComfyUI → Heal & ready** shows a **Checks** list — pose check (DWPose), face
check (FaceAnalysis) and Cut titles (server ffmpeg + font) — with the pack to install for any
that are off and a **Re-check** button. Short shows the same summary under the plan bar while
Auto-review (or another pose check) is on. After installing a pack, restart ComfyUI, Re-check, then reload Short / Story.

- **"ComfyUI_FaceAnalysis is installed but does not load"** — the pack is there (ComfyUI-Manager
  lists it) but its nodes never appeared: its InsightFace Python package is missing. The row shows
  the `pip install insightface onnxruntime` command for the Python ComfyUI runs on (portable
  Windows: `python_embeded\python.exe`), with what else it may need (a C++ compiler, or a prebuilt
  wheel on Windows). Run it, restart ComfyUI, Re-check.
- **"comfyui_controlnet_aux is installed but its nodes did not load"** — the ComfyUI log names the
  error (usually a missing Python package).
- **Prepare checks** runs the face and pose checks once on a sample picture. InsightFace and DWPose
  download their models on first use (several hundred MB); this does it during setup instead of
  in the first check of a short, and proves both checks work.
- **No vision model in LM Studio** — when the LLM server is LM Studio, the still-review row offers
  **Download NSFWVision Qwen3-VL 8B** (what the checks were tuned on; reads adult stills) or
  **Qwen3-VL 8B Instruct** (general; may refuse adult stills), ~6 GB each at Q4_K_M with the vision
  projector, with progress. LM Studio loads it on the first check.

With a pose check on — **Auto-review stills**, **Check poses** (on with the Balanced
preset) or **Best of two** — and the **comfyui_controlnet_aux** node pack installed in ComfyUI
(it provides `DWPreprocessor`), Short reads the body pose back out of every finished still and
compares it with the guide it was sent: `pose match 82%` in the review line. The check compares
the direction each limb points and the body's posture (standing, sitting, kneeling, crouching,
lying, bending), so a smaller or differently framed figure still matches; a still in another
posture than its guide (sitting where the guide lies down) reads `pose match 20% · sitting,
guide lying on the back` and is under the 50% gate — flagged for a look (*Needs a look*, the
take's findings, a run's flagged list), not redone: in review the check was right on fewer than
half the misses it found. **Redo a pose miss** (Advanced ▾) is paused: in the check's last test on
held-out stills 17 of its 61 flags were right, and it must reach 70 % to redo a take. Your choice is
kept for when it comes back. **Best of two** keeps the take whose limbs read closer to the guide; a
pose miss doesn't count against a take. A still that looks computer-made is still redone once. When the keypoints can't tell (a seat reclined on cushions, legs out of
frame), the vision model is asked one yes / no question from the guide's posture. A missed hand
gesture with the right posture (an arm left down where the guide points) is caught by the gesture
questions the beat is turned into ("Is she holding a mug?") — in the same vision call; the miss
panel then says *Missed: holding the mug*. Both need a vision model. If the pack is missing, the review
line says `Pose check off: DWPose not installed…` and everything else keeps working.

A crouch, a squat or a body leaning off its feet (the carving skier *sport_ski-5*) draws the same
flat joints as a seat on the ground, so for those guides the vision model is asked whether her
knees are bent with her feet under her hips. A clear "no" means she sat on the ground. That miss
alone is redone **without the pose map**: on Qwen-Image 2.1 the map itself sat her down, and crouch
words that keep her weight on her feet stood her up. The card reads *Redone without the pose map —
she sat on the ground*. The redo is judged posture first: on her feet (the same question) passes it,
and since the words don't draw the guide's exact joints, a custom pose's limbs need only 40% there
instead of 75%. On Story the miss line says so, and **Retry** goes out the same way.

Each score is also logged per guide style, and **Film loop → Pose match by guide** shows the
average and miss rate for OpenPose and OpenPose + hands. Run a few shorts in each style and switch
to the one with the higher match. Scores from takes made with the retired legacy guide art keep
their own Legacy row. A prompt saved with the old legacy guide wording and queued again is handled
as before.

Story runs the same check on every still that was queued with a guide and shows `Pose match …%`
on the beat card; under 50% it suggests **Retry**, which draws a reseeded / mirrored variant.
You can also seed the library yourself: **Settings → Prompt quality → Import pose as … from
photo** reads the pose from any picture and files it under the layout you pick.

Two starting values are only roughly calibrated: the 50% gate, and the 80% bar at which a kept still's
detected pose is saved to the **pose library** (Settings → Prompt quality shows the count and
can clear it). Library poses are real rendered bodies; later guides for the same layout
sometimes draw one instead of the hand-placed mannequin, and every other reroll does.

### Stance ignored on Qwen Image Edit 2511 (incl. Lightning)

Edit-2511 anchors the body pose from **Image 1**, and everyday Short stills keep the whole standing
Outfit Keep plate as Image 1 — so the plate's catalog stance could win even with a pose guide
attached, intermittently. Everyday prompts now lead with the moment's **Beat** (the baseline pose is
only the fallback for a vague beat) and add an explicit instruction to discard the plate's standing
stance on Edit-2511 models. If a moment still freezes, give the beat a concrete stance
("leaning on the rail, hip cocked") rather than a mood ("relaxed morning").

### Three of four stills come back standing

Beat selection used to de-duplicate beat *text* without looking at posture, and the everyday
pools were mostly upright actions — four different beats could all be "standing near something".
Beats are now spread across postures (seated, crouching, kneeling, lying, leaning, walking,
dancing, upright) so a four-moment day gets at least three distinct stances, and the pools carry
enough non-upright options to spread into. If a moment still freezes, write the beat with a
concrete posture verb the pose guide recognises — sit, crouch, kneel, lie, lean, stride — rather
than a mood.

### The Cast keeps the plate's pose

Qwen Image Edit 2511 (including Lightning) takes body pose from **Image 1**, and everyday Short
stills put the whole standing Outfit Keep plate there. Prompt wording alone does not beat that;
the identity lock does, because a high IP-Adapter strength carries composition as well as the
face. When a beat needs a posture the plate cannot supply (seated, crouching, kneeling, lying,
leaning, walking), Short now drops the identity lock to 0.22 and raises denoise — the same trick
Vacation and Suggestive already used. Standing gestures (waving, sipping, pockets) are left
alone, since they cost identity for nothing.

The **Pose over plate** switch (plan bar → **Advanced ▾**; it is not part of the Quality preset) turns this off. Do that if faces drift more
than the posing is worth; the trade is real, which is why it is a chip and not a constant.

### A posture beat still renders standing

The Image 3 guide matches a hand-gesture layout (phone, reading, drinking, waving) before it
matches a body posture. A stated posture now wins the body while the gesture keeps the arms, so
"lying across the bed scrolling a phone" draws a lying figure. If a beat still renders upright,
check it names a posture the guide knows — sit, seated, perched, crouch, bend down, kneel, lie,
sprawl, recline, lean against, foot up on, climbing the stairs.

### Background drops out to white

A white pose guide (Image 3) or clothing packshot (Image 2) can be copied as the scene background.
The ban that prevents this was previously applied only on Suggestive / Vacation / Sport / adult
moods; it now applies to every mood whenever a white reference image is attached. If it still
happens, check that the moment has a **Setting** — an empty Setting leaves nothing to put behind the
subject.

## Play funnel {#play-funnel}

| Symptom | Fix |
| --- | --- |
| Dashboard stall at **Outfit** | Open Outfit from stall CTA; Keep a try-on plate |
| Stall at **Cut** | Complete Short stills or Story scenes; open the **Cut** tab |
| **Cut film** disabled | Every shot is left out, or none has finished — tick a source under *What's in it* |
| Metrics empty | Start Film (`/play`); metrics update on Film start / first cut |
| Resume wrong character | **Switch to resume character** on Play or re-import look pack |
| Share link too long | **Export JSON** instead of hash link |

Full walkthrough: [Film guide](play-guide.md).

---

## Storage {#storage}

| Symptom | Fix |
| --- | --- |
| Settings lost after refresh | IndexedDB quota — Settings → **Data** tab; export backup |
| Gallery out of sync | Browser storage health; export gallery snapshot |
| “Castcut couldn’t read the work saved in this browser” | Castcut hasn't deleted anything: the browser didn't open its database. Reload the page. If it stays, close the other Castcut tabs, restart the browser and open Castcut again; then check that it isn't a private window and that no browser setting blocks storage for the site. Meanwhile nothing is saved from that page, no new render starts, and it takes no backup and no copy from the server: they could replace work that is still there. **Settings → Data → Reset local data** is the last way out, and clears this browser |
| Move to new machine | Settings → Overview → **Export backup**; restore on new install |

Studio backup v5 includes characters, campaigns, tool settings, and gallery pointers — see [operator — new machine](operator.md#new-machine).

---

## Still stuck?

1. **System tray** toasts often include a playbook link (VRAM, Workflow map, Queue, Inpaint).
2. **Command palette** (`Ctrl+K` / `⌘K`) → Heal & ready, open failed queue, jump to tool.
3. Open a [GitHub issue](https://github.com/doodersrage/castcut/issues) with the failed job `statusMessage` and ComfyUI version.
