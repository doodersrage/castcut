# Consistency checks on a reviewed set (2026-10-27)

M6 V3. How good are Castcut's continuity checks (M2 C1–C5) on real renders? A set of real takes,
every finding judged by a person, counted with C5's own `checkQuality`: what each check found,
how much of it was real, and what it missed. Any change to a check's threshold should cite this.

The set was re-run for M7 T5 (2026-10-28) with two different faces and Auto-review on: see
[T5: two faces, Auto-review on](#t5-two-faces-auto-review-on-2026-10-28) below.

## The set

|         |                                                                                                                                              |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Castcut | `main` at `9aa86916` (M6 D10, D11), `next dev`, a fresh data folder, ComfyUI 0.42.5 on an RTX 4090                                           |
| Cast    | Mara and Lena, one look each — **made from the same plate** (one face twice: see Limits)                                                     |
| Scenes  | Per Cast, from one script: five scenes (kitchen morning, office day, park afternoon, bar evening, rooftop night), one establishing wide each |
| Engines | Each of the five on Qwen-Image 2.1 (Turbo), Rapid AIO and Edit 2511 (Lightning 8, fp8), by a run per engine with every Scene pinned to it    |
| Pairs   | Five pairs of Scenes at one place and time, on Qwen-Image 2.1: three with the outfit changed on the second, two the same                     |
| Outfit  | One catalog outfit throughout (a mint shirt dress); the changed pairs' second shot in mechanic coveralls                                     |
| Checks  | As a run makes them since M6 D8: face match, pose match (and a pose redo), marks; Cut's cross-shot rules over the pairs                      |
| Review  | One reviewer, in a review sheet: It’s fine / It’s real on each finding, Looks wrong on any take they would not use                           |

61 takes: 29 on Qwen-Image 2.1 (15 of the five scenes, 14 in pairs), 15 on Rapid AIO, 17 on Edit
2511 — more than the 40 queued, because a pose miss is redone once. Every take's engine was checked
against the model files ComfyUI loaded for it. 59 were checked; the other two are redos that
landed after their run had finished, and are left out below.

## Per rule

| Rule                                                          | Found | Real (It’s real) | False (It’s fine) |     Precision |
| ------------------------------------------------------------- | ----: | ---------------: | ----------------: | ------------: |
| Pose match                                                    |    19 |                9 |                10 |           47% |
| Face match                                                    |     0 |                — |                 — |             — |
| Marks check                                                   |     0 |                — |                 — |             — |
| Cut: outfit jump                                              |     3 |                3 |                 0 |          100% |
| Cut: look mismatch, plate drift; script coverage; clip checks |     0 |                — |                 — | not exercised |

**Misses.** 9 checked takes were marked Looks wrong. 4 had a finding (all pose match — and 3 of
those 4 pose findings were judged _fine_: the take was wrong for another reason); **5 had none**.
Where they were scored, those five had pose 0.77–0.97 and face 0.77–0.84, well clear of both
thresholds: whatever was wrong with them, no check looks at it.

**Per engine** (checked takes):

| Engine         | Takes | Pose findings: found / real | Face findings | Looks wrong |
| -------------- | ----: | --------------------------: | ------------: | ----------: |
| Qwen-Image 2.1 |    28 |                       8 / 3 |             0 |           2 |
| Rapid AIO      |    15 |                       5 / 3 |             0 |           4 |
| Edit 2511      |    16 |                       6 / 3 |             0 |           3 |

Qwen-Image 2.1's takes are half pairs (simpler standing shots), so its rates are not comparable
with the other two one for one.

## What the labels say

**Pose match: no threshold change.** Pose scores fall in two bands, 0.19–0.39 and 0.76–0.98, with
nothing between; the miss threshold (0.5, `DEFAULT_MIN_POSE_MATCH`) sits in the gap. Within the
low band the labels run the wrong way for a threshold: the findings judged _fine_ are the lowest
(0.20–0.27: bar, office, park, library — seated or half-hidden), the ones judged _real_ are
0.30–0.35 (kitchen, café). Lowering the threshold would drop real misses before false ones; raising
it changes nothing. The false ones look like the skeleton check scoring a body it cannot see well
— a question for the gesture check and for more labelled data, not for the number.

**Face match: nothing to measure.** No take fell under the face threshold (scores 0.57–0.84). With
one face in both Casts, the set cannot show whether the check tells two people apart.

**Cut's outfit jump: exact, and blind by design.** It flagged the three changed pairs and neither
unchanged pair. It compares the outfits the Scenes are set to wear, not the pictures, so it would
flag a change of shade as surely as dress → coveralls, and it cannot see the drifts the pictures
show (below).

## Found in the pictures, not by any check

Seen side by side in the pairs, all on the reviewed set:

- **The place changes between shots of one place.** Both café shots, both library shots and both
  gym shots look like different rooms (layout, windows, shelves). "Same place" is only a word in
  the Scene; nothing compares the backgrounds.
- **The outfit is not the one asked for.** "Tailored ink mechanic coveralls" rendered white, every
  time. Nothing checks garment or colour against the outfit.
- **Shoes come from the plate.** The plate's pink heels are in every mint-dress shot — the gym, the
  beach. The outfit has no shoes of its own, and nothing flags footwear that does not fit the
  scene.

## Defects found

- **D12 — a pose miss is recorded only when it is redone.** The redo check stores
  `poseMiss: <will redo>` (`useDayPoseMissRedo.ts`), so a take that misses after its redo is used up
  — the redo itself — is stored as no miss. 11 of the 30 takes under the threshold carry no finding:
  not in Needs a look, the badge or the findings, and not counted here. Pose recall above is
  therefore understated; the precision stands for the takes that were flagged. Fixed after this
  review (the take records the check's own verdict); the set was measured before the fix.
- **D11** (fixed in `9aa86916`): Qwen-Image 2.1 takes were recorded as Rapid AIO.
- **D10** (fixed in `a05ef6bd`): a Cast member imported just before a reload, on an install with
  nothing rendered yet, was dropped by the startup sync.

Also seen, and fixed since (D13–D15 in the plan): Cut links ignored `?character=` and opened
the active Cast; the Scene page asked for pictures named `{{INPUT_IMAGE}}` (502); a run could say
done while a redo it set off was still rendering (the two unchecked takes).

## Limits

- One face: both Casts share a plate. Face match is untested against a different person.
- One look each, one outfit, establishing wides only, no clips, no two-person shots.
- One reviewer, 22 findings and 59 takes: the rates are indications, not estimates to two places.
- Cut's look and plate rules, script coverage and the clip checks never fired on this set.

## Data and re-run

The set (ids, engines, scenes and each take's check values) is in
[`consistency/v3-set.json`](consistency/v3-set.json); the labels (finding ids, and the takes marked
Looks wrong — no pictures) in [`consistency/v3-labels.json`](consistency/v3-labels.json).

On the same install, `v3report` gives the same tables from the saved labels:

```bash
PROMPT_DATA_DIR=<folder> PROMPT_AUTH_ENABLED=false PROMPT_BIND_HOST=127.0.0.1 \
  npx next dev --webpack -H 127.0.0.1 -p 47923
export SCENE_BASE=http://127.0.0.1:47923 SCENE_OUT=<out> SCENE_CASTS=<folder with the Cast files>
npx tsx scripts/scene-real-render.mts setup v3script
for engine in qwen-image-2.1 rapid-aio qwen-edit-2511; do
  SCENE_V3_ENGINE=$engine SCENE_V3_PAIRS=$([ $engine = qwen-image-2.1 ] && echo 1) \
    npx tsx scripts/scene-real-render.mts v3run
done
npx tsx scripts/scene-real-render.mts v3cut v3sheet   # then review <out>/review/index.html
SCENE_V3_LABELS=<saved v3-review.json> npx tsx scripts/scene-real-render.mts v3report
```

A new set renders new pictures, so its labels are its own; the tables above are for this set.

## T5: two faces, Auto-review on (2026-10-28)

M7 T5. V3's set again, with what V3 could not test: two people, and Auto-review's own verdicts
(outfit, place, gesture — M7 T2) as findings.

|         |                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------- |
| Castcut | `main` at `b1039007` (with D24, D25 below), `next dev`, a fresh data folder, ComfyUI 0.42.5 on an RTX 4090          |
| Cast    | Mara as in V3; Lena's plate re-made with another face and hair (an edit of her V3 plate: same body, dress, framing) |
| Scenes  | As V3: per Cast five scenes on each of the three engines, plus the pairs on Qwen-Image 2.1                          |
| Checks  | Every run with **Auto-review on**: face match, pose match and the gesture check, the vision review (outfit, place)  |
| Review  | One reviewer, in the sheet: each finding right or wrong, each take **Good** or **Reject** with what is wrong        |
| Takes   | 77: 40 queued, 37 more Auto-review's rerolls; 76 checked (Lena's first take was not), all 76 by Auto-review         |

The reviewer read the sheet's finding buttons the other way round (_It’s fine_ as "the check is
right"); every finding label was flipped before counting, as they confirmed. The sheet now says
**Check is right** / **Check is wrong**.

### Per rule

| Rule             | Found | Check right | Check wrong | Precision | Rejected for its reason | Missed |
| ---------------- | ----: | ----------: | ----------: | --------: | ----------------------: | -----: |
| Pose match       |    40 |          17 |          22 |   44% (¹) |                       7 |      0 |
| Outfit check     |    13 |           9 |           4 |       69% |                      13 |      1 |
| Place check      |     0 |           — |           — |         — |                       2 |      2 |
| Face match       |     0 |           — |           — |         — |                       0 |      0 |
| Marks check      |     0 |           — |           — |         — |                       0 |      0 |
| Cut: outfit jump |     3 |           0 |           3 |    0% (²) |                       — |      — |

¹ One pose finding left undecided. ² See below.

"Missed" counts the takes rejected for that rule's reason that it did not flag (`ruleMisses`). 27
takes were rejected; **5 had no finding at all**: one for the place, one for the place and hands,
one for hands, one for the outfit (on Edit 2511, a pose score of 0.98), and one with no reason.

**Per engine** (checked takes):

| Engine         | Takes | Pose: found / right | Outfit: found / right | Rejected |
| -------------- | ----: | ------------------: | --------------------: | -------: |
| Qwen-Image 2.1 |    30 |              12 / 6 |                 0 / 0 |        2 |
| Rapid AIO      |    23 |              14 / 4 |                11 / 7 |       13 |
| Edit 2511      |    23 |              14 / 7 |                 2 / 2 |       11 |

### What the labels say

**Face match tells the two people apart.** Measured without labels (`v3faces`: every take against
both Casts' plates, through the app's face-match route): against its own Cast's plate 0.40–0.70
(median 0.62), against the other's 0.00–0.29 (median 0.21). At the still bar (0.4,
`STILL_MIN_FACE_MATCH`) all 77 wrong-person pairs fall under it and one right-person take does
(0.395). No take was a wrong person, so the check never fired, and no take was rejected for its
face. The bar stands.

**Pose match: still about half right, and still no threshold change.** 17 of 39 decided findings
were right (V3: 47%), and it missed none of the 7 takes rejected for the pose. The right ones score
0.18–0.35, the wrong ones 0.23–0.40: a bar at 0.3 instead of 0.5 would flag 19 takes, 13 of them
right (68%), but let 4 real misses through. The largest group of wrong findings is the kitchen
beat (holding a cup: 9 of 22, 0.31–0.40). One reviewer and 40 findings: a direction for the next
set, not a change.

**The outfit check is the useful new one.** 9 of 13 right, and it flagged 12 of the 13 takes
rejected for the outfit. Its findings say "another outfit" rather than what it saw: the second look
did not name the garment.

**The place check never fired.** Two takes rejected for the place, neither flagged — as in V3,
where the pairs' rooms changed and nothing noticed.

**Cut's outfit jump: judged noise this time.** The same three changed pairs were flagged (exact,
as in V3), but here the reviewer marked all three as not a problem — the change was planned, which
the rule cannot know. V3's reviewer judged the same three real. Either way the rule does what it
says; whether a planned change should warn is a product question.

**Lena's outfit does not hold on two engines.** 21 of the 27 rejected takes are Lena's, 12 of them
for the outfit, all on Rapid AIO and Edit 2511 — a printed or striped dress, a blazer, a white lace
dress instead of the mint shirt dress — while Mara's hold it on the same engines and Lena's hold it
on Qwen-Image 2.1. The prompts are the same word for word and her dressed plate is right; the
difference is her plate (re-made by an edit of an edit). Worth a second re-made Cast before
calling it an engine limit.

### Defects found

- **D24** — with Auto-review on, a Scene run opened the next Scene while the review still ran, so
  the next take replaced the still: 9 of the first 20 takes were never reviewed, and nothing was
  rerolled. Fixed: the run waits for Auto-review (and the reroll it sets off). This set is after
  the fix.
- **D25** — a run gave a take 60 s to be queued, but the first take in an outfit dresses the plate
  first (about 3 minutes on a fresh install): every run on a fresh install paused on its first
  Scene. Now 5 minutes.

### Limits

- One reviewer; one re-made face; one outfit; establishing wides only.
- Face match was measured, not judged: no take put the wrong person on screen.
- The labels were flipped after the fact (above); 1 finding and 4 takes were left undecided.

### Data and re-run

[`consistency/t5-set.json`](consistency/t5-set.json) (each take's checks, Auto-review's verdicts),
[`consistency/t5-labels.json`](consistency/t5-labels.json) (finding labels as meant, the takes'
Good / Reject and why) and [`consistency/t5-faces.json`](consistency/t5-faces.json) (both face
scores per take). As V3's re-run above, with `SCENE_AUTO_REVIEW=1` on each `v3run`, the Cast files
of two faces in `SCENE_CASTS`, and `v3faces` before `v3report`.

## M8 T7: shots set in a location (2026-10-28)

Is a pair of shots at one place the same room once that place is a location record (M8 T1–T2)?
On the T5 install: each pair's place made a location (a fixed look in words — `v3places`), the
pairs rendered again on Qwen-Image 2.1 with Auto-review on, and each pair's two shots judged side
by side (**Same room** / **Different room**), beside the same pairs from T5 with no location.

| The pair's place given as        | Pairs judged | Same room |
| -------------------------------- | -----------: | --------: |
| Words per shot (T5, no location) |            5 |         5 |
| A location: its words            |            5 |         5 |

**No measurable difference on this set**: every pair was judged the same room, with or without
the location. V3's notes on its own pairs — on the same engine — said the café, library and gym
shots looked like different rooms; this set's were judged alike even without a location. What
changed between the two sets isn't known from these labels (the plates, the dressed plate, how
strictly "same room" was read). A set with room to show a gain — the pair on two engines, or
days apart — is the next measure.

Not measured, and why:

- **A location's picture.** It never reached the engine: on Qwen-Image 2.1 with a dressed plate the
  plate is the only reference, and the room photo goes only beside an Image 2 (the same holds for a
  Cast's own room photo). Lena's pairs, meant for this, ran on words only and are counted there.
- **Carried state** (T6) was not rendered: the rule is deterministic (unit- and e2e-tested); whether
  the engine draws the umbrella is a prompt question for another set.

Data: the labels are in the T5 install's review file (pairs only, no pictures):
`cast:<number>:<variant>` → same / different.

### Follow-up: the picture on Qwen-Image 2.1, and carried state (2026-10-28)

**A room photo now reaches Qwen-Image 2.1 from a dressed plate.** It was never sent there (the
room path needed an Image 2, and a dressed plate leaves none): it now goes as Image 2
(`withRoomPhotoAsImage2`). Live, Turbo, the Harbour café location and Lena's dressed plate:

| Prompt around the photo                         | Seeds |    Exact room | Second person | Seated, reading |
| ----------------------------------------------- | ----: | ------------: | ------------: | --------------: |
| No photo (the location's words)                 |     3 | layout varies |             0 |               1 |
| Photo; only the place words swapped             |     3 |             3 |             2 |               0 |
| Photo; "an EMPTY room" and "exactly one person" |     4 |             4 |             0 |               0 |
| Photo; the beat first as the pose, as shipped   |     6 |             6 |             0 |               4 |

Through the app (the Scene's take, the same location): the photo as `<image2>`, the exact room,
seated reading, one person. The same holds for a Cast's own room photo on that engine.

**Carried state in the picture** (Edit 2511, the park Scene, "a red umbrella" carried, "left hand
bandaged"): the umbrella drawn in 4 of 5 takes; the bandage in none (one take put a small white
object in her hand). A firmer sentence for the bandage ("on her body, clearly visible…") did not
change it (0 of 3). A small change on a full-body shot is past what the engine draws from words;
the rule (T6) still catches a shot that drops it from its state.

## Pose match made advisory (FINISHING_PLAN Phase 4, 2026-11-14)

Phase 4's bar: a check that triggers a reroll is at least 70% precise, or it only advises. Pose
match was 44% on T5 (18 of 40 findings right) and 47% on V3. Re-measured from the files above
before deciding:

| Rule on T5 (pose findings)       | Fired | Right | Rejected-for-pose takes caught |
| -------------------------------- | ----: | ----: | -----------------------------: |
| As shipped (under 0.5)           |    40 |    18 |                            7/8 |
| Under 0.3                        |    20 |    14 |                            4/8 |
| Under 0.27                       |    17 |    14 |                            4/8 |
| Under 0.5, gesture question fine |    11 |     8 |                            1/8 |
| The gesture question alone       |    29 |    10 |                            6/8 |

A lower bar is precise on T5 but loses half the real misses, and on V3 the same bar points the
other way: every V3 finding under 0.3 was labelled wrong and most above it right (0 of 8 under
0.3). V3's labels may be flipped as T5's were (the same sheet), but that is not known, so no bar
was chosen from one set. The user's choice: pose match (with the gesture question folded into it)
is advisory. A miss is recorded on the take and shown in Needs a look and a run's flagged list;
it no longer redoes (Short's switch, now **Check poses**), rerolls (Auto-review) or counts as a run
miss to render again (keep-best ranks it after real misses). **Redo a pose miss** (Advanced,
`poseMissRedo`, off) brings the redo and the reroll back. A look that is computer-made is still
redone once.

**2026-11-30: the opt-in is paused** (`POSE_MISS_MAY_ACT`, `src/lib/pose/score.ts`). The whole check
was tested once on held-out stills labelled by eye (377 judged, 84 wrong): 17 of 61 flags were right
(28 %), it caught 17 of 84 (20 %) and flagged 44 of 293 right stills, 41 of those from the posture
question. The gesture questions were right on 4 of 4 flags, too few to count (the rule needed 10).
A pose miss still shows everywhere, but never redoes or rerolls a take, and Best of two ranks takes
by how close their limbs are, not by a miss. Those stills are used up: a later claim needs new ones.

## Same room (FINISHING_PLAN Phase 4, 2026-11-14)

T5's place misses were "same place rendered as different rooms" — the kind of place right, the
room not. The place check reads the kind of place, so it can't see that: on s19's 35 Edit 2511
finals it flagged 1 (a mirror shot read as a bathroom) and passed the one take outside its kind
("an indoor space overlooking wetlands" for a kitchen). Every interior scene with two or more
shots changed room (two kitchens, two bedrooms, three hotel rooms).

The same-room check (`still/room.ts`): the take beside its scene's reference — its room photo
(one room a scene), else the kept take of its first shot — and one question to the vision model.
On pairs from those finals ([`consistency/room-pairs.json`](consistency/room-pairs.json), one
reviewer): the 18 clear pairs all right (8 different rooms found, no false alarm); of 12 hard
ones (close-ups with blurred backgrounds, look-alike rooms) 7 — two hotel rooms read as one, and
four blurred or differently framed shots of one scene read as somewhere else. Its "different
place" findings: 12 of 16 right. **Advisory**: said on the take (`roomMiss`, the `room-miss`
rule) and listed to check; never a redo until a reviewed set holds it to the 70% bar.

## The pose gold set (App-wide item 5, 2026-12-10)

**Measure only.** This set's held-out stills were used up by the pose judge's final test (2026-11-30), which failed and left the pose check advice only. Never tune or change a pose check against this set. It is here to say how far to trust the pose check, nothing more.

- **What:** the pose report card's one-person Short stills (5 Short still engines, seeds 11, 22 and 33), judged right or wrong by eye on 2026-11-23/29. Each wrong still has its miss reasons, as reviewed by the owner. The pictures and the full records stay outside the repo, in `castcut-pose-gold`.
- **In the repo:** `docs/consistency/pose-set.json` holds one row per still, with its id, engine, layout, mood and pose score. `pose-labels.json` holds each pose-miss flag confirmed or false-positive, plus the wrong stills and why. Neither file has pictures, file names, beats, skeletons or Cast names.
- **Left out:** 6 stills judged unsure, and 3 whose rebuilt target differs from their guide. That leaves 981 stills.
- **Which check:** the pose **skeleton** check as it was on 2026-12-10 (`scripts/pose-bench/judge-baseline.mts` on main 3f3e21b0), with no vision questions. It is a dated record, not today's whole check.

|                       | Count     |
| --------------------- | --------- |
| Flags right           | 4 of 17   |
| Wrong stills it flags | 4 of 145  |
| Right stills it flags | 13 of 836 |

For the whole check, with its posture and gesture questions, the fair figure is the 2026-11-30 held-out test (`castcut-pose-gold2/final-report.txt`), on 377 stills: 17 of 61 flags right, and 44 of 293 right stills flagged.

**Re-run:** copy `gold.jsonl` and `targets.json` from `castcut-pose-gold` to a scratch folder (the bench writes `baseline.json` there). Run `node --import tsx scripts/pose-bench/judge-baseline.mts <that folder>`, then `node --import tsx scripts/pose-gold-to-set.mts <that folder> <date> <commit>` and `npx prettier --write docs/consistency/pose-*.json`. `src/lib/checks/reviewed-sets.test.ts` pins the numbers, and the test film's report shows them under "How far to trust each check".

## Building a new reviewed set (#111, 2026-12-16)

No new set yet; this is how the next one is built. `scripts/review-set.mts` (its header has the commands):

- **The run.** An isolated server with `CASTCUT_REVIEW_LOG` set writes one line per take it files or
  withholds (`src/lib/checks/review-log-server.ts`). `COMFYUI_QUEUE_EXPORT_DIR` keeps each graph sent,
  for the seed. Both are off by default, and nothing new is stored on takes.
- **The set.** `build` writes `<set>-set.json`: every check's state on every take. A check that could
  not look is `could-not-check` and is never read as a pass. A pass that leaves nothing on the take
  (realism, anatomy) is `no-record`. Each take also has the outfit check's description (garments and
  colours, a pass included), the engine and the seed. A rejected take no check flagged where a check
  could not look is counted apart (`rejectedCouldNotCheck`), not as findless.
- **The sheet.** `build` also writes a blind sheet, a local page with no findings until the take's
  verdict is locked. A reviewer taps Good or Reject, then the reasons (pose, outfit, colour, place,
  body, hands, other), then marks each finding right or wrong. Done gives one line. `labels` turns that
  line into `<set>-labels.json`, and `agree` gives the two reviewers' kappa. A colour reject counts
  against the outfit check (`colour.missedByOutfit`). Hands has no check.
