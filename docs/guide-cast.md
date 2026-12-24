# Cast

A **Cast** member is a character that stays the same person in every picture.
Open one from **Cast** (`/characters`) or the Film page.

**Cast** shows everyone as portrait cards — the plate fills the card, with a ▶ badge for their
films and **On Film** on the one your film follows. Click a card to open their page; **Start a
film** and **⋯** (try on outfits, open Short, details, remove) are under it. **Start a film with…**,
**New character** and **Import** sit in the header, and the last card is **+ New character**.
Past four people, search by name and sort by name or recently changed.

## Leads and supporting parts

A part made a Cast member from a script's **Who's who** (**Make … Cast**, see the
[Script guide](guide-script.md)) is a **supporting** part. It keeps the script it came from. Everyone
else in the Cast is a **lead**, including every Cast member made before supporting parts existed,
so nobody leaves your Cast.

- Tabs above the grid pick who it shows. The **Leads** tab on the Cast page shows the leads, and
  opens first. **Supporting** shows the supporting parts, each card saying the script it came from
  (_Supporting · from Cafe_; a long script name wraps to a second line). **In this film** shows the
  people in the film of the Cast on Film: the lead, the Cast members its scripts' Who's who gives
  parts to, and the supporting parts made from its scripts. With no Cast open on Film it is greyed
  (_Open a film on the Film page first._). Each tab shows how many people it holds
  (_Supporting · 2_), and so does the search (_Search 3 leads_, _Search 2 people in this film_).
- **⋯ → Make a lead** on a supporting card makes them a lead. They keep the script they came from.
- The Cast pickers (Outfit, Short, Story, Film and the rest) list the leads first, then the
  supporting parts of the film you are on. A Who's who picker lists the leads, then that script's
  supporting parts, marked _(supporting)_. The person picked now is always listed.

A Cast's page starts with their profile: the plate large (with none, the frame is **Add a plate**),
a line of facts (_no plate · 1 look · 0 films_), their looks to switch between, their voice
(**Add a voice** / **Change** opens Character bible → Voice), what's next (_2 of 7 done · Next: Plate ready_,
with that step's button; click the line for all seven), and **Start a film** · **or open in Outfit ·
Short · Shot · Story** · **More**. The tabs stay in reach as you scroll; **Character bible** has a row to jump to
each of its sections; **Film & media** opens on the newest film, playing, with the others as
posters to pick.

## Film style and mood board

In the **Character bible** tab, beside the Story rating:

- **Film style** — the look of every still this Cast's films render, on Short, Shot and Story: a
  ready style (35 mm film, muted teal and amber, soft pastel, moody, vivid summer, black and white)
  and / or your own words ("a 90s camcorder"). Off by default; it adds a style line after the ones
  that keep her face and clothes.
- **Mood board** — pictures pinned from this Cast's Gallery, each with a note: the light, places
  and colours the films aim for. **Mood** beside Short's, Shot's and Story's header shows it while you
  plan. Reference only — it changes no render.

## Character sheet

**Character sheet** (beside the Cast's actions) opens every look's plate with its outfit and
description, the voice, and her props (how each of her things looks), on one page to print or save
as PDF.

**Expression sheet** renders the plate as six feelings — neutral, smiling, laughing, sad, angry,
surprised — on Qwen-Image 2.1 Turbo (about three minutes for all six, kept in the Gallery), then
opens them on one page, to print or keep: a look at whether the face holds as it moves. No render
uses these pictures yet: stills start from the plate, and clips from the still.

## What a Cast keeps

| Part                     | What it does                                                                                                                    | Where                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Plate**                | The full-body picture every still starts from — the face comes from here                                                        | Cast page → Looks                      |
| **Looks**                | Several plates for one person (hair, era, style); each has its own outfit                                                       | Cast page → Looks                      |
| **Traits**               | Sex, age, ethnicity, height, body, hair — said in Short stills and new plates                                                   | Character bible → Appearance           |
| **Marks**                | Tattoos, freckles, glasses… kept wherever they would show                                                                       | Character bible → Marks                |
| **Props**                | Her phone, bag, car, dog — described once, the same every time                                                                  | Character bible → Props                |
| **Voice**                | How she sounds in talking clips                                                                                                 | Character bible → Voice                |
| **Places**               | Her home and workplace, the same rooms in every still                                                                           | Character bible → Places               |
| **People in their life** | Who the rest of the Cast are to her (sister, partner, rival…), with an optional one-line note; set on either page, both show it | Character bible → People in their life |

!!! tip "Marks need the plate"
A tattoo or pair of glasses in words alone rarely shows. Put it on the plate
(**Edit plate**) and it carries into every still.

Removing a Cast member removes their relationships from the rest of the Cast too. The
question counts them first (_… and 2 relationships with the rest of the cast?_), and **Undo**
puts them back with the Cast member.

## Describing how they look

**Character bible → Appearance** reads as one sentence beside the plate: _A woman in her 30s, tall,
with green eyes and long auburn hair._

- **Click a word** to change it. A trait that isn't set is a **+** chip after the sentence
  (**+ Height**). One picker is open at a time; **Done** or Esc closes it.
- A hair colour or style that a shaved head hides leaves the sentence and shows as a chip:
  **Hair colour: Red (not used)**. Pick another hair length to use it again.
- A set trait that can't apply, such as facial hair on a woman, is named in a **Not used** line under
  the chips, with the reason and whether the next save removes it.
- **Not set** leaves the trait to the picture. A Cast with no picture yet gets whatever isn't set
  picked once at random when you save.
- Nothing changes until **Save appearance**. For a Cast with a plate, saving a new hair, facial
  hair, makeup, muscle or body-hair trait also edits the plate to match (about a minute).
- Once a first plate was made from the traits, who the person is (age, build, face, eyes…) is plain
  text: the plate shows it. **Start over from scratch** clears the plates and unlocks it.

Under the sentence is the stored description, which Short stills and new plates use. With unsaved
changes, a second line shows what it will be after you save. Each still adds words of its own, such
as the place, pose and marks, and a few shorten the description or leave it out. An Outfit try-on
goes by the plate, and Story writes most of its stills from the Character bible.

## Photos you upload

A photo you upload — a plate, a room, clothing, a picture in Gallery or a Cast file — reaches the
engines **upright and in sRGB**, the way your photo viewer shows it:

- A phone stores a portrait photo sideways with a tag saying which way is up. The engines get it
  turned upright.
- A photo with a wide colour profile (an iPhone's **Display P3**, **Adobe RGB**) is converted to
  sRGB from that profile. Engines read every picture's numbers as sRGB, so without this its
  colours came out duller.
- A cloud engine also never gets the photo's location or other personal details (EXIF, XMP).
- Your **original is kept as it was**, beside the copy the engines get.
- A photo with no profile and nothing to turn reaches the engines byte for byte as it was.

A plate that was corrected says so under it: _Colour corrected from its Display P3 profile on 4
Dec 2026; new stills may look slightly more saturated than earlier takes._ That date helps when
earlier and later stills of the same plate don't quite match in a film. A profile that can't be
converted is never guessed at: the photo is used exactly as stored, and the note says so.

1. **Audition voices** — four short clips of her saying hello in different voices.
2. Keep one, or **Use my own recording** (about 5 s of one person talking).
3. Nudge it **Deeper** or **Higher**.

Talking clips are then steered toward that voice.

Someone in an episode who speaks and has no voice is given one when the episode's run starts (the
guide to episodes, _Voices before the run_). If they had talking clips made before that, without a
voice, Voice says so: _Voice given on 7 Dec 2026 for The Spare Key. Clips made before this may
sound different._

**Accent** sets how they speak — American, Southern American, New York, Canadian, British, London,
Scottish, Irish, Welsh, Australian, New Zealand, South African, Indian, Jamaican, French, Spanish,
Mexican, Italian, German, Russian or Brazilian. Auditions are asked for it ("…in a warm, low voice,
with a Scottish accent"), so **Hear other voices** after picking one to keep a voice that has it;
Short and Story talking clips are told it too. A dubbed line keeps the language's own accent.

## Places

Every Cast has one **home** and one **workplace**. Any still set in one of their rooms
(bedroom, kitchen, living room, bathroom, hallway, balcony; desk, meeting room, office
kitchen) uses that place's look, so the rooms match from moment to moment.

- Pick another **design**, write **your own words**, or turn it **off**.
- **Photos of their rooms** — upload a real photo of a living room, kitchen, bedroom,
  bathroom or office. Stills set there are built around it:

| Still                                                                       | Uses the photo?                                                                                                                  |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Clothed, one person, Edit 2511                                              | Yes — furniture, colours, walls, windows                                                                                         |
| Clothed, one person, Rapid                                                  | On its short scene recipe, yes; with an Outfit Keep plate's long brief, the place words instead                                  |
| Clothed, two people (a Cast partner), Edit 2511                             | Yes — the photo takes the pose map's place                                                                                       |
| Clothed, three people (a partner and a friend), Edit 2511 or Qwen-Image 2.1 | Yes — as a fourth picture, after the three faces                                                                                 |
| Intimate, one person or two, Rapid                                          | Yes (one person: the sofa and plants more than the whole room; two people with the long two-skeleton brief: as a fourth picture) |
| Clothed, one person, Qwen-Image 2.1                                         | Yes — furniture, colours, walls, windows                                                                                         |
| Clothed two people on Rapid or Qwen-Image 2.1, Klein                        | No — the place words instead                                                                                                     |

## Move a Cast

**Export Cast file** keeps every look, outfit, wardrobe still and reference sheet.
**Import** it on another machine.

## Films and seasons

Each film you cut is an **episode** of the Cast's current season. On the Cast page's **Film & media** tab:

- **Film & media → Films** — watch, see what went into it, and under each film **Re-cut**, **Export for an editor** and **Share for review**.
- **Seasons** — **Stitch season** joins the episodes; **Open this short again** brings a short back.
