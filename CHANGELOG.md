# Changelog

All notable changes to Castcut, one section per release. Generated from git history
(release boundaries are the repo's own `Release vX.Y.Z` commits, since not every tag is
mirrored to every clone). Full release notes with installer/image links are on
[GitHub Releases](https://github.com/doodersrage/castcut/releases).

Format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [v4.93.0] - 2027-01-02

- Settings → Automation and the settings search no longer mention a scheduled batch: Castcut has no place to set one up.
- Compose: a transfer with two or more pictures on Qwen-Image 2.1 no longer comes back as a copy of Image 1. When you queue, Castcut reads the pictures and adds to your words what goes and what comes ("Replace the red sweater with the clothes from Image 2: the green rain jacket"). The page shows what was queued, and says so when the pictures couldn't be read.
- Compose: **Scan all images → instruction** now names the clothes, people and places it swaps, and says who is no longer in the photo. If it replaces your own instruction, you can put your words back.
- Compose: on Qwen-Image 2.1, Edit strength no longer asks to keep Image 1's face or framing when the person, pose or place comes from another picture.
- Reading a picture right after a render works again when ComfyUI still holds the graphics memory: Castcut asks an idle ComfyUI to let go of it and tries once more.
- Cut: a longer copy, new take or bridge that finishes after you went on editing no longer undoes what you changed meanwhile, also when you left Cut and came back. If it isn't in the cut that is open, a notice says where its clip is.
- Cut: when its pictures are from another Short than the one that is open, the page says so, and making, queueing or exporting the film asks first. You can use the open Short's pictures instead, or go to the other Short. The autopilot makes no such film and says why.
- Script: a shot you add, or the second half of one you split, no longer takes over the place, length or hidden mark that a removed shot had in Cut. Drafting a scene's shots again can still do that.
- Gallery: a finished take whose copy has waited for more than a week gets one last try, and a notice if it fails. It was dropped without a word.
- Short: "Make the short", "Open as Shot" and "Write its dialogue" no longer make a second script when the Short's own isn't in this browser yet. They fetch it first, and make nothing if it can't be loaded. Only when it is gone or archived is a new one made.
- Voice engine: installing it again over an older install works. Before, it stopped at the first step where `uv` is used, and the engine stayed off until the folder was removed.
- Runs on the server: when the graphics card is too full to read a line in the kept voice, the run waits up to 2 minutes for ComfyUI's jobs, frees its models and reads the line again.
- What it did says why a kept voice wasn't used: the graphics card was full, the engine isn't installed, its install didn't finish, it took too long. Before, it only said "the voice engine failed".
- After signing in, Castcut opens the page you asked for, or the first one you may open.
- **Cut: narration and widened stills stay with the Short they were made for.** If you opened another Cast, or started a new Short, while a film was being prepared in Cut, they landed on the Short that was open by then, and one Short could take another's place. The film still has them, its episode under Seasons has its own pictures, and Cut says which narration isn't on its Short (#856).
- The Adult generator's links are gone from the sidebar and the command palette; its page had already been removed, so they led nowhere. Story's adult ratings, the adult moods and the adult check work as before, and your saved presets are kept.
- A scheduled batch on the server that was set to the Adult generator no longer runs. A notice says so, and Settings → Automation lets you turn it off.
- Short: editing one card no longer puts the framing, length or purpose you set for another card's shot back.
- Short: a title you were typing when you changed Cast stays with the moment it was typed for.
- Short: after a quick Cast change, the last words reach the first Cast's script within seconds, also when you leave Short right away.
- Short: when a Cast has no Short of their own, the page says whose moments are on the board.
- Script: following a link or closing the page with unsaved words in an open scene asks first. Links offer to save and go, leave without saving, or stay. The browser's Back and Forward buttons don't ask yet.
- Short: what you type while Dub is running, or while a clothing photo is being added, stays. If another Cast is open when the photo is ready, a notice says it wasn't used.
- Short: a dubbed line you emptied stays empty at the next Dub, and gets no clip. Before you dub again the page says that changes to dubbed lines are replaced. Undo brings them back.
- Short: Queue day, Suggest, a new scene for one card, leaving an event, and a change of mood, people or mix no longer add moments you didn't ask for.
- Short: a picture uploaded for a Cast no longer brings that Cast back when you opened another one meanwhile.
- Story: a scene still being written is no longer called interrupted when you leave the page and come back.
- Story: a scene's picture and clip buttons say why they're off while another tool is working.
- Story on a phone: a Cast's own picture is no longer marked as another Cast's.
- Cut: a trim you just typed no longer goes away when you move, drop or change a shot right after it.
- Six server addresses that only Prompt Studio uses (ControlNet, Logo, Image → Prompt, Background, Pet, Fantasy) are off in Castcut. A script that calls one gets "not in Castcut".
- Short: two browsers with different Casts open no longer lose each other's Shorts. The open one and all that were put away are kept, here and on the server. Opening a Cast shows their own Short.
- A put-away Short that is older here than in the other browser takes the newer one, whichever browser saves. Which is newer goes by when its words last went into its script.
- If two browsers made different Shorts of the same Cast, the one that went into its script last is shown. The other one's shots and their pictures stay on Shot, and its script stays on Script. A picture that was never on a shot stays in the Gallery only.
- A new picture alone doesn't make a Short the newer one: until that Short is opened, its put-away copy can show the picture from before. A picture that arrives just before you open another Cast, in a browser with an older copy of that Short, can drop off the Short. It stays in the Gallery.
- Restoring a backup still brings back the file's Shorts, also where the server has newer ones. Another browser that still has the newer one can bring it back at its next save.
- If the same Cast's Short is open and changed in both browsers, the one saved last still replaces the other, as before. A Short with only words, no pictures and no script yet, can also still be lost when another browser has a different Cast open. So can a Short waiting under "Bring back the short you had" in the browser that saved first.
- A Short you emptied before it had a script can come back at the next start.
- Restoring a backup no longer removes Shorts, Shots and scripts the server still has: Shorts that aren't in the file are put away beside the restored ones. The page now reloads by itself once the backup is saved here and on the server. If the page hasn't loaded the server's data yet, or the server can't be reached, nothing is restored and the page says what to do.
- When a Shot was deleted in one browser and saved before the other browser's open Short came in, that Short's card for it can arrive empty.
- Going back to an older version needs no conversion. Two things to do first: open each Short that came from another browser once. Otherwise an older version can show its moments empty in a Cast file, or after one Shot is sent to it, until it is opened and saved. And export a backup: versions before v4.71.4 keep only six put-away Shorts, and opening another Cast there drops the oldest beyond six. In the older version, look at a Short's words before you write on it if the other browser changed it: the page can show the older ones for a while.
- Short: Undo pressed right after typing takes back what you just typed.
- Short and Shot: a suggested line, reply or narration, a place photo, or a pose read from a photo no longer replaces what you changed while it was on its way. The field says it wasn't used.
- Short: a still that finished while another Cast was open no longer stays on "rendering" when you come back.
- Cast: a look pack with a name already in use gets a number instead of replacing the other one. At 16 look packs the next one is refused, and the page says so; before, the oldest one went without a word.
- Shot: before you remove a take, the page says when Recently deleted is full and its oldest file will go.
- Inpaint: adding a pose keeps your negative prompt. In some workflows the other prompt took its place.

### Commits

- docs(changelog): what to look at after going back to an older version
- fix(app): the page after sign-in is read as the browser reads it
- fix(ci): the docs and private-names checks read a file list over 1 MB
- fix(short): a place's photo isn't lost when its card is closed
- fix(voice): a run waits for a full card, says why, and the engine installs again
- docs(changelog): one plain note for the six small fixes
- fix(shot): warn before removing a take when Recently deleted is full (#446)
- test(play): cover PlayCampaignShareLookPackSection look pack importer (#641)
- fix(cast): catch look pack limit error and show numbered name in all importers (#641)
- test(day): prove #876 fails RED without stillsOwner and update changelog note
- fix(cast): number duplicate look packs and refuse past 16 (#641)
- fix(day): include stillsOwner in Gallery sync effect deps (#876)
- fix(workflow): update second ControlNet apply site to use positiveLink/negativeLink (#711)
- chore(changelog): add notes for #984, #829 and #711
- test(pose): add late-upload rows for PosePreview.readPhoto (#829)
- test(story): a page opened anew remembers no job the last one was running (#922)
- fix(day): Suggest, a new scene for one card and leaving an event add no moment (#841)
- fix(workflow): preserve conditioning output index when inserting ControlNet (#711)
- fix(pose): ignore late pose-from-photo result after pose changes (#829)
- test(day): add component tests for #829 stale suggestion and place-photo guards
- fix(day): a clothing photo leaves a Short's hidden moments as they are (#841)
- fix(day): flush same-tick slot edits before undoing (#984)
- fix(day): announce late clothing photo and keep hand-picked garments (#862)
- fix(day): ignore stale line, narration and place-photo answers (#829)
- fix(day): keep active Cast when late plate upload finishes (#936)
- fix(day): skip edited lines when re-queueing dub clips and preserve edits on clothing photo (#849, #862)
- test(day): prove setIntimateMix and queueAll keep hidden moments (#841)
- test(story): mount SceneFlow and BioFlow for #922 still-written tracking
- fix(day): keep emptied dubbed lines empty and warn before replacing edits (#849)
- fix(day): preserve edits typed while Dub runs (Part of #862)
- fix(story): note opening and picked-card stills while written in this tab (#922)
- fix(story): replace stale referenceCharacterId when picture matches current Cast (#708)
- fix(day): clear kept original lines and dub language when clearing a moment line (Part of #849)
- fix(llm): a model that stopped loading for want of GPU memory gets room too
- test(server): the abandoned-call checks ask Prompt Studio's addresses as it runs them; docs
- fix(server): addresses only Prompt Studio uses are off in Castcut
- fix(settings): Automation no longer offers a scheduled batch in Castcut
- fix(compose): a picture changed during a reading keeps its own names; word and size limits
- fix(app): the Dashboard and sign-in no longer offer the removed page
- feat(day): a fixed area counts as a picture of its own, and less is remembered
- Castcut no longer offers the Adult generator
- fix(story): do not mark a first still being written in this tab as interrupted (#922)
- fix(compose): a person swap names Image 1's pose; a picture read makes room on the GPU
- test(story): collapse duplicate width loop into one honest notice row (#956)
- test(short): assert real state changes and setDayLength removal (#841)
- fix(compose): an empty place is a place, and a beard is not a whole face
- test(cut): autopilot's stand-in knows whose pictures a cut shows
- feat(day): which of two copies of a Short is newer, or ask
- fix(compose): a transfer names what goes and what comes from each picture
- test(story): prove unsaved clip notice and Save to the Gallery retry on desktop and phone (#956)
- test(gallery): check star contrast over light and dark pictures (#1084)
- test(short): prove real orchestration hook keeps hidden moments (#841)
- feat(day): a fingerprint for each part of a Cast's Short
- refactor(day): a Short's stored board read without the settings
- fix(story): unify storyBeatKey to id@at and say why other cards' tool buttons are disabled (#947)
- fix(short): keep hidden moments on mood, people, mix, look and queue writes (#841)
- docs(changelog): no second script for a Short (#962)
- fix(short): handle active run, post-wait board change, and real caller tests (#962)
- fix(short): wire keptOutfitSlots and withStoredHiddenSlots to keep hidden moments (#841)
- fix(cut): late results, another Short's pictures and names kept in a cut
- Late results, waiting copies, new shot names and Cut's question: the reviewer's corrections
- docs(changelog): five small fixes on Short and Script
- fix(short): find parked plan owner after Cast change (#778)
- fix(short): check server for missing linked script before refusing (#962)
- fix(script): use body in leave dialog and guard beforeunload on leave (Part of #950)
- fix(day): let parked-board write finish after leaving Short early (#1031)
- fix(cut): a change in the shot list leaves a trim made just before it (#851)
- fix(day): keep typed title when blur fires after Cast change before redraw
- test(day): stub fetch so other-cards-shots-stay exits cleanly
- fix(cut): a film's episode keeps its own Short's pictures (#856)
- docs(changelog): where a Short's pictures stay, and a restore with another browser open
- Cut's question says whose pictures the film would show, and asks when needed
- A restored backup's put-away Shorts go over newer ones on the server
- Cut: use the open Short's pictures, or go to the Short they are from
- Cut says when its pictures are from another Short, and asks before a film
- fix(script): reserve planned-shot keys used by saved cuts (#981)
- An older put-away copy of a Short never replaces the newer one
- fix(short): fill only shown moments and keep hidden moments from stored Short (Part of #841)
- fix(gallery): try week-old waiting copies once more and report failures (#1030)
- fix(cut): apply late bridge and extend results to stored edit (#828)
- fix(short): say whose moments are on the board when Cast has no Short of its own (Part of #778)
- fix(short): refuse to make a second script when linked script is not here yet (#962)
- fix(short): drop cardBase check so edits without inStep update own shot (Part of #946)
- fix(cut): late narration and widened stills stay on their own Short (#856)
- fix(day): keep moment Title input scoped to its Cast across Back navigation
- test(short): add Cast-change-only and early-leave rows (#1031)
- fix(script): use location.assign and add 5 unsaved-leave test rows (#950)
- fix(short): start parked-board script write once after Cast change (#1031)
- fix(short): preserve unchanged card's shot framing, seconds, and purpose (#946)
- fix(script): warn on unload and ask before leaving an unsaved scene editor (#950)
- A start that finds no difference leaves the open cut that is here
- A restore asks first when signed out, and says what it replaces
- A start that finds no difference leaves the Shots that are here as they are
- A put-away Short keeps a card whose Shot was deleted here
- A Short another browser had open reads whole once it is put away here
- A restored backup is saved and sent before the page reloads by itself
- Two browsers with different Casts keep each other's Shorts

## [v4.92.0] - 2027-01-01

- **Gallery: the star on a picture is easy to see on any picture.** It now has a solid background (#1084).
- **Cut no longer looks empty while it waits for media.** The old "No shots in the cut." goes away when shots arrive, and the monitor counts the clips, pictures and narration lines still loading. A still or line that hasn't loaded after 60 seconds is named in a notice (#1086).
- **Cast: when a pasted or rewritten bible changes the name, the page says so** and offers to put the old name back. The rest of the bible is kept (#730, #743).
- **A take that was queued again after ComfyUI restarted gets its picture in the Gallery.** Its entry could stay on "Job not found", though the take was on its Shot (#750).
- **Story: a clip left at "writing" can be made again.** Castcut asks first, because another tab may still be making it (#754).
- **Cut says when a film is made without its logo or overlay pictures.** That happens to the logo in a film of more than 40 shots, and to both in a film recorded in the browser (#772, #773).
- **Make Cast on Script leaves the Cast you have open as it is.** A Cast you switch to meanwhile stays too, its message goes to the script it is about, and it names who has no picture yet (#818).
- **Removing a take cut from its master says where it goes.** It stays in Recently deleted and in ComfyUI's output folder. The text used to say that it stays in the Gallery (#820).
- **Cut never removes a sound to make room for another.** A film can have 60 sounds. Cut says so from the 55th, doesn't add a 61st, and the autopilot says how much music didn't fit (#838).
- **Cut's monitor plays a room tone to the end of its scene**, as the film does (#848).
- **A film says which moments have no narration because a line couldn't be read.** Cut it again and only the missing lines are read (#858).
- **"Start tomorrow in Short" works on a phone** (#881).
- A link to a Cast on Short, Shot, Outfit or Cut opens that Cast, also in a new browser or before the Cast has loaded (#899).
- **Script and Short say when the open script is only in this browser**, and whether the server refused it or couldn't be reached (#926).
- **A link to another Cast's Short opens that Short, also when Short is already open.** What you typed just before stays with the first Cast (#951).
- **Story says when a finished clip or an upscaled still couldn't be saved to the Gallery**, and offers to save it again while the page is open (#956, #966).
- **A notice with buttons stays until you use or close it**, however many are open. A long list of notices scrolls (#963).
- **A clip is no longer given up because its still was being checked at that moment.** A Scene run goes on with the other shots and makes the clip once the adult check has let the still go. When the check hasn't answered a few minutes after the last shot, the run ends as before and says why. A still the check holds or refuses is never animated.
- **A Scene run uses a Cast's kept voice again.** A voice kept before Castcut recorded whose files are whose was refused for as long as anything was rendering, and in a run something always is. The clip was then made without it and could say other words or gibberish. The run's log said "this account can't use the voice sample".
- **A pause after a line's short first word no longer ends the clip there.** This covers a first word too short to be the whole line. "Well, … here we go again." was taken for a line said twice, made again, and then ended after "Well,". A clip that already ends too early keeps its end: make the clip again, or move its end in Cut.
- **A shot without a line no longer keeps a clip that talks when the next try can't start.** The film shows the still instead, and the run says why.
- Fixed solo Story beats (`pose.people === 1`) being turned into two-person sex pose guides (`bent:2`, `lift:2`, `straddle:2`) when the writer used `pose.act` words like `bent`, `lift`, or `straddle` for furniture or solo movement — which caused duplicated Cast members or missing second-person artifacts.
- Fixed solo Story beats getting contorting `kneeling upright on both knees` `POSE DETAIL` cues when the text describes straddling a bed edge, arching her back, or digging her heels into sheets.
- Added a solo-aware pose action lock (`POSE_GUIDE_SOLO_ACTION_LOCK`) so one-person stills do not say "never invent a third person from the schematic".
- Added a `solo` override to `buildIntimateClipPrompt` and passed it from Story clip queueing when the still is solo, preventing `"she rocks her hips slowly on him"` and `"Both stay completely nude"` on solo beats that mention `"straddles"`.
- **A talking clip's kept voice has a better second chance when the graphics card is full.** ComfyUI can keep the last picture's model loaded. The voice engine then ran out of memory on both tries, and the clip was made without the line read in that voice. ComfyUI's models are now freed before the second try, if it has no jobs. While it has one, the line is tried again without that.

### Commits

- fix(gallery): a file time rounded up to the second is still the job's (#750)
- docs(changelog): note for Make Cast (#818)
- fix(story): sending a clip never waits for another on its scene
- test(gallery): ids of their own, and a release note (#750)
- fix(gallery): a take found again starts like a new one and stays found
- test(cut): the finished film has its real shape, and plain notes
- test(script): add 3 rows for #818 makeCast and sync openIdRef on setOpenId
- test(e2e): a longer clip is a real file, and an unsaved one is said
- fix(clips): a clip on its moment is done, also when the Gallery copy failed
- fix(day): cancel linked Cast wait when visiting plain /day (Part of #951)
- fix(cut): keep skipped-music note in autopilot final lines and add route limit tests (#838)
- fix(settings): show unsent scripts through a slot, and plain release notes
- fix(script): keep active Cast, scope note to script, and report failed plates in makeCast (#818)
- fix(cast): say when a pasted or rewritten bible changes the name, with Put back (#730, #743)
- test(film): add Cut page tests for unread narration lines (#858)
- fix(voice): free an idle ComfyUI before the second read on a full card
- fix(day): skip ?tomorrow=1 on Shot (sceneMode) to match previous behavior (#881)
- test(day): verify words typed for A right before link to B stay in A (#951)
- fix(story): hold Web Lock while writing clip, release in finally, use confirmAction (#754)
- feat(cut): show long-film logo and browser-recording left-out warnings on page (#772, #773)
- fix(day): use moment label instead of internal slotId in unsaved clip notice (#956)
- fix(script): mount script-not-on-server notice on Script and Short filtered by open scriptId (#926)
- fix(run): a clip made after its still's check is recorded like any other
- fix(run): a clip whose still is only waiting for its check is made afterwards
- feat(film): add left-out warnings for long-film logo and browser recording (#772, #773)
- fix(story): offer Retry for clips stuck at writing using in-tab tracking and Web Locks (#754)
- e2e: import a Cast file once in the campaign spec too (#745)
- e2e: import the Cast once in the picture arrival test (#745)
- fix(scene): distinguish ordinary vs cut takes, fix Reject hint, and omit empty shot note (#820)
- fix(script): name unsent scripts and give removals their own wording (#926)
- test(audio): the clip's measured bursts, and a first word with a pause read off the sound
- fix(day): offer Save to Gallery when Short/Shot clip save fails (#956)
- fix(story): keep unsaved clip on scene while still offering Save to Gallery (#956)
- fix(cut): check cutOptions, report autopilot skips, keep foley errors (#838)
- fix(run): kept voice used while jobs render, no cut after a first word, no babble kept
- fix(scene): say takes stay in Recently deleted and ComfyUI output (#820)
- fix(script): show notice when a script is only in this browser (#926)
- fix(gallery): make favorite star button opaque with high contrast (#1084)
- fix(day): read ?tomorrow=1 in shared Short hook so phones start tomorrow (#881)
- fix(story): say when a finished clip or upscaled still couldn't be saved (#956, #966)
- fix(day): cancel old cast wait, clear link id without query, and skip Shot (#951)
- fix(film): report failed Story, still-line, and describe narration in Cut (#858)
- fix(tray): only count plain notices toward cap and treat action/actionEvent as buttons (#963)
- fix(cut): refuse >60 heard sounds on server and check room before making sounds (#838)
- fix(cut): slot-limit stills/voices, retry failed narration, clear count on rebuild (#1086)
- fix(day): follow ?character= link changes while Short stays open (#951)
- fix(film): say which moments have no narration when a line fails (#858)
- fix(tray): keep notices with buttons past cap and scroll expanded list (#963)
- fix(cut): never drop stored sounds and refuse additions past 60 (#838)
- fix(cut): loop room tones in monitor for full set length (#848)
- fix(cut): clear stale empty error, show load count, and time out stills/voices (#1086)
- fix(pose): prevent solo kneel cue and duo wording on solo beats (#1091)
- docs(links): say only what the rows show (#899)
- fix(links): Outfit waits for the linked Cast; Cut keeps the one that is open (#899)
- test(e2e): use beatKept in first unsaved-edits poll after reload
- fix(links): a link to a Cast's page keeps that Cast; a reload doesn't switch it (#899)
- Gallery: a file older than the job isn’t its picture either (#750)
- Gallery: only a lost job’s own picture goes on its old entry (#750)
- Gallery: a lost job’s entry isn’t finished when its picture is gone
- Gallery entries left on "Job not found" get their landed take's picture (#750)
- A take queued again: its kept result is found under its first id too (#750)
- A take queued again after ComfyUI restarted gets its picture in the Gallery (#750)

## [v4.91.0] - 2026-12-31

- Short: an outfit, line or pose you change just before Next short or Same look replaces the Short is kept in the old Short's script (#1074).
- Short: when you leave the page while the next short is being written, a notice tells you that its stills aren't made yet (#1074).
- Short: if that last change can't be saved in the old Short's script, Next short and Same look leave the Short as it is and tell you (#1074).
- Short: a line, action or place you change on Shot in another tab is no longer put back by the save of another change that was waiting on a Short card (#1074).
- Prompts: in two-person prompts, "you" before a verb now becomes "he" or "she" with the right verb and capital letter, two-women prompts use "she/her/hers", and prompts where the partner can't be told are left as written (#1076).
- Gallery: when a list of used pictures can't be read, Purge rest, Archive & purge, and the size limit stop without deleting anything and name the list. The size-limit warning is shown once instead of on every render (#1079).
- Story: when the Cast lead is a man, Qwen-Image 2.1 duo scenes no longer add the "one woman ... and one distinct adult man" partner description (#1085).
- Story: a link to a Cast's story also opens that Cast in a browser that has no pictures or history yet, when another Cast was open last on another device. That Cast keeps their own face picture, look and outfit.
- Settings: a change made just before you close or reload a tab is kept also when your settings are very large. If one can’t be kept, the app says so the next time it opens (#693).
- Gallery: clean-ups (the size limit, Purge rest, Archive & purge) now keep the pictures a Cast uses on its mood board, bible, looks, earlier plates and film cut, and the shots of kept films that can still be cut again. Removing one by hand names where it is used. At the size limit these and finished films stay ahead of newer renders that nothing uses; a tenth of the limit stays free for those (#697).
- Start-up: automatic saves and upgrades when opening Castcut keep the settings' existing timestamp instead of making an older copy look newer than the server's (#716).
- Storage: when Castcut can't read the work saved in the browser, it tries once more after a second, stops saving over it (including start-up sync, deletes and page-close journals), refuses restore/import/new ComfyUI renders until reloaded, and shows a notice with Reload (and troubleshooting help if reloading didn't fix it) (#715, #722).
- Cast and Outfit: a look plate that is still being made stays with its own Cast. Clearing one Cast's plate no longer cancels another's, and a finished plate goes to the Cast it was made for, not to the one that happens to be open. If that isn't known, or you start a second plate meanwhile, the picture stays in the Gallery and a notice says so (#747).
- Start-up: in a browser that has no Cast yet, poses, pose packs, directions and locations that weren't sent yet are kept together with the server's, instead of being replaced by them. What you removed in that browser, a Cast member included, is now sent too and stays removed (#805).
- Cut: making a longer copy or a new take of a copy, duplicate or split clip keeps it playing in the film where the previous clip was, with its settings intact, instead of leaving the shot out (#837).
- Short: a short from an idea, one event, the next short and dialogue no longer land on another Short when you open one while they are being written. You're told instead, and the words of a new short can be copied (#861).
- Short: when you change a moment's place, action, title or time while a new short or event is being written, your change stays if the new words would replace it. You're told, and the new words can be copied (#861).
- Short: a scene you change on Script while its dialogue is being written stays as you wrote it, and a note says so (#1073).
- Script: a scene given another heading keeps its cards, shots, room picture and screen side, also when another scene has the same heading or gets the old one. A new version that adds, removes or swaps one of several scenes with the same heading is refused, with the scenes named, instead of being guessed at. New planned shots never take the name of another scene's shot, so a line typed on a card keeps its shot (#934).
- Script: a script you change in one tab is now up to date in Castcut's other open tabs of the same browser, so a change made there next no longer puts the old words back (#939).
- Script: text you typed in a scene is no longer lost when its editor closes by itself, for example after Undo or when another tab deletes the script. It stays at the top of the page to copy or discard (#942).
- Queue: waiting upscale, clean, or refine jobs whose Gallery entry is gone now show a notice saying how many were removed and why instead of disappearing silently. Re-queueing several jobs at once and bulk variations now count waiting jobs separately from queued ones (#959).
- Story: pressing Undo after Clear bible now also restores the saved story summary (`storyFacts`) on both the open and saved Story (#976).

### Commits

- test(settings): two closed tabs, also on a slow page (#693)
- Two tabs keep each other's changes, unread saved work is never overwritten

## [v4.90.0] - 2026-12-31

- Scheduled campaigns: saving from a page opened earlier no longer makes a campaign run again too soon (#1062).
- Story and Short: in scenes for two on Qwen-Image 2.1, a man in your Cast, two men and two women are no longer described as "one woman and one man", and a close-up you ask for stays a close-up (#1085).
- Cut: Preview the mix now plays volume changes, speed changes without shifting pitch, reversed clips and overlapping audio cuts the same way as the finished film, and tells you when a clip's sound couldn't be checked or played (#509).
- Gallery: when many takes finish together, Castcut now checks the server once instead of once per take, so saves are no longer rejected for asking too often (#512).
- Story: opening it for one Cast can no longer give that Cast the bible of the one that was open before.
- Story: opening a Cast's story by a link shows that Cast, not the one that was open before, and a scene written there goes into the right story.
- Story: a photo whose background is still being removed no longer lands in another Cast's story when you open that one meanwhile. You're told, and which photo to pick again if you had just chosen it (#741).
- Clip tools: no longer hang on ffmpeg 9.1; a clip step where nothing moves for 20 minutes is ended and you're told why; Cancel ends the encode in Lip-sync, Dance to music and Copy moves; mono clips play about 3 dB quieter in the app after Sharpen & smooth or Make more realistic, films sound the same (#756, #788).
- Clear bible on the Cast page now clears only the bible. The scenes and their summary stay in Story, and Undo puts back only the bible.
- Undo after Clear bible puts the old bible back, also when Story was opened in between (#912).
- Story: a scene, still or clip that finishes after you opened another Cast's story no longer replaces that story.
- Story: leaving Story and opening it again while a still, clip or scene is being made no longer loses the result or what you changed meanwhile. The result goes onto its scene, and everything else stays as you left it. That also holds for Upscale, Relight, Sketch, Add voice, close-ups, the pose check and the cut to a picked shot.
- Story: if that scene was taken out meanwhile, or its text was changed while its words were being written, a notice says so.
- Story: in a story that isn't open, a clip is noted by its job; its card fills in when Story opens.
- A bible, name, setting, tone or rating you change while a scene, still or clip is being made stays. (#920)
- Cast: Undo after Clear bible puts the old bible back, also when Story was opened or a scene was being written in between. (#912)
- Story: the page stays where you are. A still, clip or scene of another Cast's story that is ready late no longer switches Story to that Cast; it goes onto its own scene.
- Story: stills and clips that were not sent because another Cast was open are named in a notice, with what to do.
- Story: a scene that was still being written when the page closed can be written again, also when another Cast's story was open first.
- Story: a scene's card says "Working on it…" again while Upscale, Relight or a clip tool works on it.
- Story: making another still or clip on a scene that has eight no longer drops the oldest one. The scene says that it is full, and nothing is made.
- Story: "Remove this still" and "Remove this clip" in a scene's ⋯ menu, with Undo. They stay in the Gallery.
- Story: a still or clip sent while another tab changes the same scene no longer pushes out a finished one. If the scene is full by then, Story says so.
- Story: an upscaled, relit or sketched still is no longer lost when a new still for the same scene is made at the same time, and the new one isn't lost either.
- Story: if a scene gets its eighth still while another one is being made from it, that other one isn't added, and the page says so.
- Story: when several stills or clips are made at the same time, each scene keeps its own. What you change in that moment stays too.
- Queue: when the waiting list is full, batch actions say how many jobs are waiting and how many couldn't be added instead of reporting unadded jobs as held, even with Activity notifications off. Scheduled batch notifications now report the number actually sent to ComfyUI (#959).
- A take you chose in one browser stays chosen, and stays in the film, when the same Shot is changed in another browser that doesn't have that take yet. Before, the choice was gone without a word. A choice that is already lost doesn't come back (#961).
- Cut: if the render queue can't be saved, for example because the disk is full, Castcut says so and tries again at the next save; until now every later save was skipped without a word. A render added just after a restart is no longer lost (#969).
- Scene runs: when takes of a run are on a ComfyUI address that is no longer set in Settings, a notice in the app says that they aren't followed, once per run, for finished takes as well as lost ones; each take is also noted in the run's record on the server. They are followed again once the address is added. If the saved addresses can't be read, the notice says that instead (#970).
- Settings: if the saved ComfyUI, Diffusers and trainer addresses can't be read, saving another one is refused with a reason instead of replacing them all (#970).
- Gallery: a bulk upscale or Flux polish to Max with "Hold Best until idle" on no longer counts jobs that wait for ComfyUI to be idle as queued. It says how many were queued and how many wait (#979).
- Story: a new bible that is ready after you opened another Cast's story is saved on the Cast it was written for, and you're told. It no longer disappears without a word. If that Cast's bible was changed meanwhile, or you changed the bible in Story, your change stays and the new one isn't used (#980).
- Talking clips: when the face framing or pose check fails, the app now says so with the reason instead of treating it as a still with no face or pose (#993).
- Cut: when a line read is refused, the message says "Not read" before the first line and "The rest were not read" partway through. Brief sign-in check glitches are retried before giving up, and background line reads send one clear error notice when they fail (#997).
- “Use the clip anyway” and “Make another” are no longer undone when another browser saves an older copy of the Shot.
- Cast, Queue, Gallery and Settings: buttons that can't be used right now say why.
- Fixed freeform Qwen-Image 2.1 duo prompts cloning the Cast member (`<image1>`) or dropping the undescribed second person when no partner face photo is attached: `withFreeformDuoBodyAnchor` now explicitly describes both distinct people (`one woman (using <image1>'s face) and one distinct adult man ... never a copy of <image1>`).
- Fixed freeform Qwen-Image 2.1 duo prompts (those that miss the explicit recipe keyword table) cropping the second person off-screen, omitting him, or dropping limbs: `withFreeformDuoBodyAnchor` prepends a wide-shot full-body framing anchor (`two complete arms and two complete legs on each person, all limbs fully in frame`) and strips any leftover `"touching where the skeletons touch"` phrasing when no pose map is present.
- Story with Qwen-Image 2.1: scenes are described for the model that really makes the still, and words about a pose drawing are left out when none is sent.
- Fixed second-person POV (`"you"` / `"your"` / `"yours"`) in duo Story prompts causing missing partners, duplicated Cast members, or disembodied hands: rewrite POV pronouns to third-person partner wording in `buildRapidDuoRecipe` and `toQwenImage21Prompt`, and strip `"touching where the skeletons touch"` in `toQwenImage21Prompt` when no `OpenPose`/`pose map` reference is present.
- Short: switching Wide stills (16:9) or Pick the best engine per pose now takes effect on the very next take instead of reusing the previous setting until something else changed.
- Story: you can now leave Story while a new bible is being written: it is saved on the Cast it was asked for, unless that Cast has another bible by then. Keep Castcut open until it is done.
- Removed the `beat.stillBrief` fallback from Story `setting` in `useRoleplayBeatQueueCore.ts` so `Room:` never receives a truncated copy of the beat prose when no Story setting is configured.
- Softened mid-clip pose-flip transitions (`flips her/him over`, `rolls her/him over`, `turns her/him around`) in `buildIntimateClipPrompt` so 4s I2V clips stay anchored to frame 1 instead of morphing bodies or clothing.
- Story: left open on the desktop, it no longer saves the settings about once a second, which could put old settings over newer ones from another browser (#734).
- Story: opening a Cast's story before its saved one has arrived no longer saves an empty one in its place.
- Cast: Clear bible keeps the scenes in Story. Its Undo brings only the bible back.
- Story: words typed just before leaving Story reach the Cast too, and a Cast removed while its story is open stays removed.
- Story: in a story that has no scene yet, extra hints, a described outfit, rejected scenes and a picked photo are not kept when another Cast's story is opened. The mood and the place are.

### Commits

- Prompts for two: name the right people, and keep a close-up close (#1085)
- fix(qwen21): describe distinct adult male partner in freeform duo anchor (#1083)
- fix(story): drop stillBrief setting fallback and soften clip pose-flip transitions (#1082)
- fix(qwen21): add wide full-body and limb anchor for freeform duo prompts (#1081)
- test(story): give the Story link rows time for a second visit
- test(story): the last step goes to Queue again when the start took the first visit
- fix(duo): rewrite second-person POV pronouns and strip phantom skeleton wording (#1075)
- Tests only: a story that was only opened isn't on the server any more (#643)
- docs: say what the adult check needs before an export or backup
- docs: rewrite #959 and #997 changelog notes in plainer wording
- test(e2e): unrouteAll on teardown in specs using routeFetchRead
- docs: say two changelog notes in plainer words
- Tests only: two Story rows for a missed change from another tab are no longer "to do" (#803)
- docs: add changelog note for Preview the mix parity (#509)
- docs: add changelog note for shared health poll on Gallery pushes (#512)
- Story: a photo still to be cut out is not sent again for the story opened next (#741)
- docs: add changelog note for ffmpeg 9.1 fix and cancel (#756, #788)
- fix(clip): force 48 kHz stereo AAC on first-clip sound and voice pitch shift (#756)
- docs: say the Qwen-Image 2.1 Story fix in plain words
- test: pass clipSource in vace-server.test.ts ChunkedRerenderContext mock
- test(story): cover Qwen-Image 2.1 target model and one-skeleton guide rules
- docs: remove (#none) placeholders from changelog notes
- docs: add changelog note for disabled button reasons
- test(story): the still made again by itself has an answer from the check
- fix: keep Gallery selection menu items as buttons for accessibility and tests
- test: shorten polling waits in extend-sources, extend-own-recording, and comfy-abandoned-request
- fix(qwen21): strip skeleton wording without pose map and pass target model to Story recipes
- docs: add changelog note for stale queueSlot settings fix
- test(story): the scene card is drawn with the Gallery read
- chore: remove 28 unused imports in gallery and extend-server
- fix: include bestEnginePerPose and wideStills in queueSlot deps
- ui: keep Compare and Stitch clips in place with reasons; restore CharacterBibleSection
- fix(story): a late cut-out doesn't go into another Cast's story (#741)
- docs: fix Node 24 requirement in operator guide and two capitalization typos
- ui: convert remaining disabled buttons to clickables with reasons
- fix(story): a late bible goes to its own Cast, and an edit made meanwhile stays (#980)
- test: shorten polling wait in extend-best-try.test.ts
- Docs: restore Voice heading in Cast guide and merge duplicate Where bullet
- Restore GalleryClipCompare.tsx to main so phone controls stay 44px
- Re-check queue removal and encoder busy state after async account lookup (#997)
- Preserve data-testid on clickables when testId prop is omitted
- Ask before clearing webhook log and add disabledReason to more Settings buttons
- Ask before removing a ComfyUI pool host in ComfyClusterSettingsPanel
- Add plain-word disabledReason to Settings model and admin buttons
- Use DangerAction for destructive buttons and CardAction for quiet disabled looks
- Tell refused line jobs apart from technical failures by value (#997)
- Add plain-word disabledReason to Gallery, Cast, and Settings buttons
- Add changelog note for talking-clip check reporting (#993)
- Add guard test for campaign disabled during another run and changelog note (#1062)
- Add changelog note for #997
- Pass refused line-job error into cut-ready notice so one danger notice is sent (Part of #997)
- Move transient account-lookup retries (500ms, 1000ms) into async job runners (Part of #997)
- Say 'Not read' when refused before first line, 'The rest were not read' partway (Part of #997)
- Honor job.quiet when a line job is refused (Part of #997)
- Retry jobOwnerRefusal up to 3 times only when lookup throws (Part of #997)
- Say 'The rest were not read' when a line job is refused partway (Part of #997)
- Extract campaignWithStoredLastRun helper for auth save routes
- Wire stillCheckNote through page and server clip runs (Part of #993)
- Report failed talking-clip face and pose checks with reason (Part of #993)
- Keep stored scheduledCampaign.lastRunAt on profile, users, and invite saves
- Story: sending a scene or clip keeps the Cast as it is now (#920)
- Story: two stories without a scene are one only with the same bible
- docs: name the limit of Undo after Clear bible (#912)
- Story: a story left right after its first scene keeps one id
- Story: leaving a page whose story is not set yet does not fail (#919)
- Story: a job of a page that was left keeps the story as it is now (#919)
- Story: say it when a new bible's Cast was removed
- Story: a new bible ready after you left reaches its Cast
- Story note: what a story with no scene doesn't keep
- Story: words typed just before leaving reach the Cast
- fix(gallery): a bulk upscale counts waiting jobs apart from queued ones (#979)
- fix(settings): an unreadable address list no longer advises a backup (#970)
- Story tests: left open, it saves nothing in three more situations
- fix(queue): a recipe says once that the waiting list is full (#959)
- fix(run-watch): say in the app that a run's takes aren't followed (#970)
- fix(queue): a job refused by the full waiting list is never called held (#959)
- fix(server): a run says when a take's ComfyUI address is no longer set (#970)
- fix(shot): that time is never earlier than the Shot had
- fix(shot): your choice on a clip set aside gets its own time
- test(shot): a removed take stays removed, and one put back stays chosen
- fix(cut): the render queue keeps both of two changes made at once (#969)
- fix(shot): a chosen take stays chosen when two copies of its Shot meet
- test(story): a scene left unwritten is freed when its story follows another one
- fix(story): a scene changed in another tab keeps its stills and clips
- docs(changelog): Clear bible and its Undo
- fix(story): the page stays where you are when an earlier story's job ends
- fix(story): opening Story for one Cast keeps the other Cast's bible
- docs(story): the scene menu's Remove entries and the limit of eight
- fix(story): a scene with eight stills or clips no longer drops the oldest
- fix(story): scenes changed in the same moment no longer undo each other
- fix(story): a scene's card says again that a tool works on it
- fix(story): a scene isn't left locked after another Cast's story was opened
- fix(story): two stills of one scene no longer overwrite each other
- test(story): many Casts opened by link one after another keep their own story
- docs(changelog): a link to a Cast's story opens that Cast
- docs(changelog): a late result keeps the story opened since
- Story: a job that ends late no longer replaces another Cast's open story
- Undo of "Clear bible" puts the old bible back when Story was opened since
- Story tests: the rows at real speed take under 25 seconds
- Story: left open, it no longer saves the settings every second
- Story tests: another browser's scene is lost at Story's own save (#883)
- Story: a link to a Cast opens that Cast
- Clear bible: the question closes when its Cast is no longer shown
- Clear bible: a refused answer says so
- Story: Undo keeps every scene it cleared, and a refused answer says so
- Clear bible: the question is about the bible it was asked for
- Story: a question clears only the story it was opened for
- Clear bible: Undo puts the old bible back over the one Story makes up
- Clear bible: Story's save never takes a new bible away, and Undo leaves it
- Clear bible on the Cast page keeps the scenes in Story
- Story: the message keeps the words of a typed scene, and Undo leaves the saved story
- Tests: an edited scene is kept in both states it can be left in
- Story: a story not seen yet is shown, never cleared or replaced by an unwritten scene
- Story: a first scene that couldn't be written stays away
- Stories: skip unreadable entries when two lists are joined
- Tests: a story that is only opened is not saved
- Opening Story saves nothing until a scene or a new bible is written
- Stories: an empty copy never replaces scenes it was not begun with
- Story: desk and phone share the buttons that take scenes out
- test(clip): give healthy ffmpeg runs time on a busy machine; hang the second recording too (#788)
- fix(clips): end the ffmpeg of a cancelled Lip-sync, Dance or Copy moves (#788)
- fix(encode): end a cancelled or stuck ffmpeg for sure (#756)
- fix(clips): write clip sound as 48 kHz stereo so ffmpeg 9.1 doesn't hang
- Preview the mix names the sounds it leaves out (#509)
- Preview the mix: make every sound before reading the start time (#509)
- Gallery sends: one at a time, and one more for what changed meanwhile (#512)
- Takes landing together ask the server's health once (#512)
- Preview the mix: level points, kept pitch, reversed clips and J/L sound as in the film (#509)

## [v4.89.0] - 2026-12-30

- Starter short: the starter's own note now stays saved and shown instead of being overwritten by the starter Look's text (#1007).
- Cast bundle import: the message now uses the bundle's own counts (including files left out when it was made) instead of counting only the 200-name list, and notes when an older bundle's list may be higher (#1013).
- Alerts: the list now opens inside the screen instead of being cut off past the left edge (#1034).
- Shot: a saved Shot now uses the cut-out that belongs to its photo even when the page's cut-out switch isn't saved with it (#1036).
- Server runs: when a run's data is too large to start, the message now says so and names the biggest parts instead of blaming the connection (Part of #823).
- Export for an editor: the button text note, tooltip, and README.txt in both exports now say which sounds are not included (Effects-track sounds, room tones, music cues, ambience, and recorded narration) (Part of #843).
- Script: very long words in a scene now wrap inside the scene instead of making the whole page wider (#958).
- Built-in LLM: the server now shares one idle timer across all routes so it is no longer stopped while another request is writing (#971).
- Scheduled campaigns: edits or switching a campaign off while it is running are no longer overwritten when the run finishes (#990, #998).
- Profile: the save result (saved or refused) now appears beside the Save profile button and is announced to screen readers (#991).
- Make it longer: a keyframe whose face and hand count failed is now reported as not checked instead of clean, without changing the number of redraws (Part of #993).
- Shot: the desktop page no longer scrolls sideways in windows of 900 px and narrower; the action bar wraps and the Light menu shrinks to fit (#995).
- Settings → ComfyUI: the suggested `LLM_API_BASE_URL` line now wraps on narrow screens instead of making the page scroll sideways.
- Disabled controls on Episode cut, Film studio, Film review, Inpaint mask editor, and Queue orchestration now show why they are unavailable on hover, focus, or tap.
- A film no longer keeps waiting for a shot that has already passed its check, and it is tried again sooner when the vision model didn't answer (#1043).
- A film saved to a Cast now keeps how it was cut.
- Language model and ComfyUI offline banners: buttons and URLs now wrap on narrow screens (320 px and up) with 44 px tap targets.
- Fixed nude H3/intimate clip prompts keeping inline suit/outerwear references (e.g. `"The man in the dark suit leans in …"` alongside `"Both stay completely nude"`): `stripClipWardrobeMentions` now strips inline `"in a/the … <garment>"` phrases and recognizes `suit`, `tuxedo`, `blazer`, `jacket`, `coat`, `vest`, `sweater`, `hoodie`, and `tie`.

### Commits

- Keep verb uses of tie, suit, and coat in nude clip prompts
- fix(maintenance): re-read whole account afresh before each campaign (#990, #998)
- fix(maintenance): read scheduled campaign with freshAuthStore() (#990, #998)
- fix(clip): report detector reason in extendKeyframeChecks note (Part of #993)
- fix(run): import isOversizedRunBundleMessage in useSceneRun
- docs: remove optimizeCss from performance guide and config
- test(export): cover Cut README and button notes, move import to top (#843)
- fix(ui): convert Save a poster and Poll pending jobs, render real panel test
- fix(run): drop trailing full stop, disable startRetries, remove unused sendRunBundle (Part of #823)
- fix(clip): pass real detector reason and handle partial counts (Part of #993)
- fix(day): ignore starter Look notes by content, not URL param (#1007)
- "Save film to Cast" remembers the film's shots
- A film stops waiting for a shot that has passed its check
- fix(clip): strip inline suit/outerwear phrases from nude intimate clips
- fix(ui): wrap RenderOfflineBanner at 320px with 44px targets
- test(cast): add missingCountAtExport to importWith type
- test(ui): cover disabledReason and drop unused Button imports
- fix(cast): keep missing names when manifest lacks comfyMissing (#1013)
- fix(ui): give disabled buttons reasons in 5 components
- fix(cast): use bundle manifest counts in import message (#1013)
- fix(ui): wrap LLM offline banner at 320px with 44px targets
- fix(day): keep starter note when opening Starter short (#1007)
- test(maintenance): add findUserById to stand-in store and assert mid-run edits stay
- fix(export): define NLE_MISSING_SOUNDS_LINE in shared video module
- fix(settings): wrap LLM_API_BASE_URL code line on narrow screens
- docs: align two button labels with UI (guide-cast, guide-film)
- chore(deps): remove unused critters and optimizeCss (fixes domutils alerts)
- fix(run): explain when run bundle is too large and what takes the room (Part of #823)
- test(day): hold first job in checked variant and assert take is in flight (#960)
- fix(llm): verify stored pid runs llama-server before idle-watch or kill (#971)
- fix(export): say which sounds are missing from Export for an editor (Part of #843)
- fix(shot): use saved cut-out matching photo even without referenceIsolated flag (#1036)
- fix(clip): report failed keyframe face and hand count as unchecked (Part of #993)
- fix(maintenance): save only lastRunAt after scheduled campaign runs (#990, #998)
- ci: print what holds port 47832 when e2e fails (#988)
- test(day): hold take in flight on stand-in ComfyUI before snapshot (#960)
- fix(llm): share one idle timer across server bundles (#971)
- fix(profile): show save status beside Save profile button (#991)
- test(alerts): fail instead of skipping when Alerts button is missing (#1034)
- fix(release): retry .deb smoke base image pull and fall back to second registry (#1004)
- test(e2e): reset cached node list before Edit 2511 fourth-picture test (#1008)
- fix(alerts): open Alerts panel inside the viewport (#1034)
- fix(shot): prevent sideways overflow at 900px and narrower (#995)
- fix(script): wrap very long words inside scenes (#958)
- Rules: say what is serious, and when a smaller gate fix is merged
- Rules: adult-check work in proportion, and tests that fit the change

## [v4.88.0] - 2026-12-30

- Pictures, clips and films that the full adult check passed in an earlier version are asked about once more, the first time they leave the app. The first export or backup of older work can take longer, or leave some out until they have been checked.

### Commits

- Earlier passes of the adult check are asked about once more

## [v4.87.0] - 2026-12-29

- A copy that Castcut knows is the same picture now follows the same rule as the picture itself about what it was made from, whichever of the two is checked first.
- When a picture waits for a decision, an exact copy of it under another name waits too.
- Fixed `reinforceIntimateStillPrompt` stamping `Two adults: Cast lead …` and `Cross-person touch only … no self-grab, no role-reversed hands` onto solo Story stills that don't mention a partner (and leaking those phrases into downstream H3 clip prompts): duo locks now require an affirmative partner cue in the prompt.
- Fixed Qwen-Image 2.1 prompts keeping leftover skeleton instructions (`"Never draw the skeleton lines, colored dots, or black background into the photo."` and `"touching where the skeletons touch"`) after dropping a two-person pose map in `withoutDroppedReferences`.

### Commits

- fix(adult): require partner cue before stamping duo/contact locks (#1050)
- Changelog wording
- A copy of a picture follows the picture
- fix(qwen21): strip leftover skeleton instructions when duo pose map is dropped (#1047)

## [v4.86.0] - 2026-12-28

- Mask editor: painting a mask over an older take that still waits for the picture check now starts that check. Once the take passes, try the mask again and it works (#1035).
- A film goes by its own check and by everything Castcut knows is in it, whichever way it was saved to the Gallery and also when its entry was removed.
- A finished Gallery ZIP and an editor package are now checked again in full each time they are downloaded, by what is really in them. When something in one may no longer leave the app, the message names it and says why, and a new one is made without it. A new ZIP names what it left out. A ZIP that can't be checked just now, or whose takes were already removed from the Gallery, is kept for about an hour.
- Editor package: when the music couldn't be fetched or used, the page and the README now say that it was left out.
- A film download and an editor project are checked once more just before they are sent.
- An answer that keeps a picture in the app now also counts for the copy Castcut converts from it.
- Fixed Qwen-Image 2.1 two-person Story renders falling back to the legacy brief (with phantom skeleton-line instructions and CFG-1 negative wording): enabled the compact Story recipe builders (`buildStoryRapidDuoRecipe`, `buildStoryRapidSoloRecipe`, `buildStoryClothedDuoRecipe`) for `qwen-image-2.1-*` models as well, skipping dropped Rapid pose-map references and guide-layout overrides on Qwen-Image 2.1 duo recipes.

### Commits

- Test only, and one changelog line
- Films, ZIPs and editor packages are checked by what is in them, and a picture and its converted copy count as one
- fix(story): use compact Story recipes for Qwen-Image 2.1 models (#1044)

## [v4.85.0] - 2026-12-28

- Before the ordinary stills Castcut makes can leave it, they now get the adult check, which needs a vision model. Without one, your stills stay in Castcut: you can use them there, but not download, share or export them, and backups leave them out and say how many. Set up a vision model before you update if you don't have one. There is no way yet to release them by hand.
- The answer is kept, so the same picture isn't asked about again.
- Older pictures are asked about ahead of time, while ComfyUI has been idle for 10 minutes. The Gallery shows how far it has got.
- Your first backup after this update leaves out older stills that haven't been asked about yet, and says how many. Before you update, close Castcut and copy its whole data folder to another disk. Don't use a Pictures backup for this. Castcut asks about the rest while ComfyUI is idle, so make another one later and look at how many it still leaves out.
- A picture you changed with Fix an area or Fix the face is also checked before it leaves. It may look ready in the app and then be refused when you download, share or export it; you can still see and use it in Castcut. The picture it was made from is treated as before.
- The saved face picture follows the same rule as your stills: until it has been checked, you can use it in Castcut, but it isn't downloaded, shared or backed up.

### Commits

- Ask about ordinary stills before they leave

## [v4.84.0] - 2026-12-28

- Story, Shot and Outfit: each cut-out photo is now kept by itself. Before, the newest one took the place of the one before, and a photo that waited for its check could keep another Cast's takes waiting too. One saved before is read from its own file in ComfyUI. If that file is no longer there, the render stops and asks you to pick the picture again.

### Commits

- Test: a plate kept by its content and a film's kept copy don't get in each other's way
- A server run names the adult check only when it refused the picture
- Old plates: the last readers go by the plate's own file
- Cast pictures, scans and sizes go by the plate's own file too
- An older run's take checked again is compared with its own plate
- Read a plate saved with a shared address from its own file
- Tests: plates are found by the name the server gives them
- Keep each Story, Shot and Outfit plate by its content

## [v4.83.0] - 2026-12-28

- Gallery: saving a film no longer replaces its kept copy with another film whose file has the same name. The copy stays, and a notice says so. A film with no copy yet isn't kept with another film's file either (#1022).
- Gallery: a take's kept copy stays when ComfyUI has used its file name again, for example after its output folder was emptied. Before, saving the take again could replace the copy with the new file. One notice says how many takes this was.
- Adult check: a picture that passes when only age is asked about, and doesn't pass when age and bare skin are asked about together, now waits. Before, it was withheld with everything made from it. You still see it and what is made from it, and can use both, with the limits below. For now neither can leave Castcut: no film, download, backup, review link or cloud upload. A picture that is read as under 20, or that doesn't pass either time, is withheld as before.
- Castcut may say that it can leave once it passes the check. For these pictures, trying again doesn't help for now.
- A new picture of this kind may stay hidden on its card for now. It isn't refused or deleted.
- A mask can't be painted over such a take for now. Over your own upload it can.
- Fix area may show a new result of this kind as withheld for now. It isn't deleted.
- This doesn't bring back pictures that were withheld before this version.
- If you go back to an earlier version, this wait is lost: the picture is asked about again, and the new answer counts, also after you return to this version. It and what is made from it may be withheld again. Stay on this version or a later one.

### Commits

- Read the answers that aren't clear once for a whole list of rows
- Changelog note: going back to an earlier version
- Tests: a sound taken from a clip of a picture that waits
- Note and guide: the limits of a picture that waits for now
- Changelog note: a mask over a take that waits
- Tests: masks, notices and a source that is gone, for two answers about age
- Adult check: a picture with two different answers about age waits
- A take whose new file the server doesn't know yet is said, and asked for again
- Row follows the new rule: the first copy stays
- Gallery: a take's kept copy stays when ComfyUI used its file name again
- Film copy rows: one film with no row, one held, one known by the server's record alone
- Gallery: a film's kept copy stays when another film's file has its name

## [v4.82.0] - 2026-12-28

- Starter film: starting one for a Cast whose own Short is put away now opens that Short as it was, and says so. Before, the app could replace its words and pictures by itself. If you made something with no Cast open, it asks first.
- Short: the last words you type before opening another Cast are kept. Changed on the card and on its Shot, both changes stay. If it's the same thing, "Two versions" on Shot lets you choose, which you may see more often than before.
- Short: a moment you removed on Script isn't written back because you changed another one.
- Short: a moment written anew on a Short lets go of the take kept for the old moment, now also after another Cast was opened. The take stays on its Shot. Keep a take on that Shot after you opened the other Cast, and it stays kept: the new words wait there under "Two versions".
- Short: a new Short that has no pictures yet no longer disappears when you open another Cast. That holds from the first words, pose or clothes on, and while your saved work is still loading.
- Short: opening another Cast no longer undoes what was saved meanwhile in a Short that isn't open.
- Short: opening a Cast with a clothing photo of their own no longer takes the automatic outfits off the last Cast's cards.
- Short: opening it in a new or reset browser before your saved work has loaded no longer replaces your saved Shorts with an empty one. This also holds when the first try to load fails, and when you are still typing as it arrives.
- Short: what you write before your saved work has loaded stays. If the same Cast already has a different saved Short, that one is kept aside, and Short says so. If another Short is already kept aside, the saved one stays open and your words are shown in a notice to copy.
- Short: the first change to a saved Short in a new browser goes into its own script. It no longer makes a second one.
- Short: "Bring back the short you had" and "Open this Day again" also keep a Short that has only words.
- Short: when a Short's script can't be loaded, Short says so and tries again by itself. What you change stays on the cards until then.

### Commits

- Short: a picture landing on a put-away card doesn't replace a take kept since
- Short: a take kept on the Shot after its Short was put away stays kept
- Size limit: 3,580 KB, so the next page changes have room
- Short start: the shared core package type-checks on its own again
- chore: raise size-limit ceiling from 3550 KB to 3560 KB
- Short: the app's write into a script no longer brings the dialogue writer
- Tests: the Cast pick helper goes where test files are
- fix(starter): asks before what was made with no Cast open is replaced (#777)
- fix(starter): a Cast's own put-away Short opens untouched, and it says so (#777)
- fix(short): what a Cast has before a script is put away as theirs
- docs(changelog): the last words before another Cast is opened, and new Shorts
- test(short): a Cast's first Short is put away whole and comes back
- fix(short): a board linked to another Cast's Short is never written into it
- fix(short): a card typed on right after a Cast is picked keeps that Cast's pictures
- test(short): the app's start is over before these rows begin
- fix(short): a reset during or after a failed load forgets what was here before
- fix(short): cleared browser data isn't taken for a Short emptied on purpose
- test(short): types of two rows about a second load
- fix(short): a second load of the saved work no longer undoes the first
- fix(short): say when a Short's script can't be loaded, and try again by itself
- test(short): wait long enough for the new script of a Short whose own is gone
- fix(short): keep a line typed as the saved work arrives, and one script per Short
- test(short): the saved work arriving after the one-minute wait keeps both Shorts
- fix(short): opening Short before the saved work has loaded keeps the saved Shorts
- test(short): every row always runs, and saving ends, counted by every write
- test(short): waits draw the page in short steps, and saving ends
- fix(short): a link's status line is true for moments with no clothes of their own
- test(short): the notice and the status line of a link are checked apart
- fix(short): a link with an outfit says what it did to the Cast it opened
- docs(changelog): notes on putting Shorts away
- test(short): a moment removed on Script while another Cast is open stays removed
- fix(short): a link that opens another Cast leaves their cards as they are
- fix(short): a Cast picked with clothes of their own leaves the last Cast's cards alone
- fix(short): right after another Cast is picked, Undo and new pictures keep to one Cast
- fix(short): picking a Cast leaves every other put-away Short as it was last saved
- fix(short): an equal Shot elsewhere doesn't stand in for the waiting version
- fix(short): an edit on the open Shot, or one waiting there, is never replaced
- fix(short): a put-away Short and its Shots keep what was changed on each
- fix(short): the last words typed before another Cast is opened are kept

## [v4.81.0] - 2026-12-27

- If deleting a take can't be saved on the server, Settings says so and it is tried again.
- The Pictures backup says how many pictures wait for their check, and how many files of takes that are no longer in the Gallery were left out. Those stay on your computer.
- Some older takes are checked once more before they leave the app.
- Restoring a Pictures backup or importing a Cast bundle keeps the pictures you have and says how many differ.
- A Cast bundle no longer brings a face lock, and a Pictures backup brings one only where you have none.
- The Pictures backup and the Gallery ZIP say when a file is too large to go in (over 2 GB). It stays in the app.

### Commits

- Backups, restore and Gallery files: keep what is there, and say what was left out

## [v4.80.0] - 2026-12-27

- Pictures backup and Cast bundle: once the file is written, the page says how many ComfyUI pictures and Gallery files are really in it. Pictures not found in ComfyUI, files that couldn't be read or changed while being read, and what was left out are each said apart, and a download that stopped halfway is called not complete. Restoring a Pictures backup also says how many pictures the backup lacked.
- With sign-in on, a picture or clip that is on record as one account's alone goes by its own check. Files already on hold for what they show stay on hold.

### Commits

- With sign-in on, an account's own file goes by its own check
- Backups: ask the adult check's lists again as each file is written
- Pictures backup: the restore says "not found", as the backup does
- Pictures backup: count only what is whole, by the final numbers
- Pictures backup: say how many files are really in it

## [v4.79.0] - 2026-12-27

- Film: a framed still, a text card or a logo in a film is part of its check when the film, a Cut render or an editor package is downloaded, also after a restart. If one of them is held, the message says so.
- Some films made by an earlier version have to be cut again before they can be downloaded or kept. The message says so.
- When a finished film waits for the adult check, downloading it or making its review link now has that check tried again. It is tried at most every 10 minutes, and once an hour after three tries with no answer.
- A film that can't be sent out because it can't be checked from its clips now says just that: some of its clips are no longer in the Gallery, it was kept without a list of them, or a clip in it has no check of its own. It no longer tells you to cut or stitch it again, which didn't always help.
- Film: a film whose clips are no longer in the Gallery can be checked by itself. Ask for its link, ZIP or backup once and the check starts; it goes once the film and every file in it have passed. The message says whether it is being checked, has no answer yet, or is too large to be checked.
- Preparing a large backup takes somewhat longer than before.
- Rapid AIO couples: when the pose guide and the scene's words disagree, only the position is left out of the prompt. Everything else the scene says stays, clothes and accessories included, and each person keeps their own clothes. When they agree, the scene's own sentence is no longer left out.
- When a picture or clip waits for the adult check and what it was made from waits too, the message says so. The checks for both now start at the same time.
- Some older pictures and clips made from other pictures get one more check before they leave the app.

### Commits

- fix(film): films whose clips are gone can be checked by themselves, and waiting checks are tried again
- Rapid AIO couples: keep the scene's own words beside a pose guide

## [v4.78.0] - 2026-12-27

- Cut: a package with a picture or clip that hasn't been checked yet waits for its check and says so. Try again once the check has run.
- Cut: a line read in a kept voice, and other sounds the app made, wait with the clip they were made from. The film says which line it is. Your own music and recordings leave as before.
- Gallery: a ZIP is made without the takes that are held, still waiting for their check, or can't be checked just then, and says how many. They stay in the Gallery and aren't deleted by Archive & purge.
- A picture or clip made before v4.28.0 gets its own check before it leaves the app, unless the server has checked it already. It stays visible, and your cuts open as before. A film, project, ZIP or backup that uses one says how many wait. A film or project also says how many couldn't be read. Most are checked in the background while the app is idle.
- Heal & ready says apart how many pictures the background check couldn't read. They are tried again without a restart.
- A film made without an overlay or the logo now says so, when the picture couldn't be read or the film is too long for a logo. A finished film with a file in it that was never checked and can't be read now says so instead of downloading. Its review link pauses too, and works again once the file is read and passes.
- Rapid AIO couples: the prompt no longer asks for two different poses at once, and an outfit no longer reads "She wears still in …".
- A run leaves out a take that the adult check withheld, gave no answer on, or couldn't be asked about, and says so in What it did. A take you kept by hand stays kept.
- Script, Shot and Short: when a step of a run can't be added to the page, the page says so and tries again every few seconds.
- Short and Shot: a take the adult check could not look at (no answer, or no vision model) stays hidden and is looked at again while Castcut is open. The scene isn't made again for it, and its card can be used meanwhile. Once it has passed, Castcut offers it; it never replaces your kept take by itself. A run on the server does the same.
- Story: a clip the adult check holds is not played on its scene; the scene says why, and the clip is back once it passes.
- Story: a still the adult check could not look at (no answer, or no vision model) stays hidden and is looked at again while Castcut is open. The scene isn't made again for it, and the card says "Not shown yet" and why.

### Commits

- Notes: the Rapid AIO couples change in plain words
- Docs: what to do when a film's file is gone
- Docs and notes: what waits for its check, and what a ZIP leaves out
- A take the adult check gave no answer on waits, in Story, Short, Shot and runs
- Older files get their own check; films, packages and ZIPs are asked about as a whole
- Sounds the app makes are recorded with the clip they were made from
- The rest of the Gallery is read again after a failure, and it is said
- fix(rapid-duo): drop conflicting Moment clauses and strip leading outfit prepositions (#1006)

## [v4.77.0] - 2026-12-27

- Cut: a clip whose picture check was still open when the app stopped during a render no longer keeps waiting. The check is asked again when the clip is next used, and the render can be lined up again once it has passed.
- Added optional `qwen-image-2.1-nsfw-edit-lora` installer entry (`Qwen-Image-2.1 NSFW Image Edit.safetensors`, HuggingFace URL, SHA-256) to the ComfyUI asset catalog and automatically apply it at strength `0.7` on nude/NSFW Qwen-Image 2.1 renders when installed (skipped on Noct-Q and never duplicated if already active in the user's LoRA stack).
- Improved Qwen-Image 2.1 explicit duo prompts in `withDuoPlacementFirst`: strips conflicting `Moment:` clauses that fight `POSE FIRST:` placement (e.g. `bent`), and upgrades `spooning` to the live-verified horizontal side-view placement with separated legs.
- Qwen-Image 2.1: a spooning pose with two women, with two men, or on something other than a bed keeps its own description.

### Commits

- Qwen-Image 2.1: a spooning pose keeps the pair and the place the scene names
- Qwen-Image 2.1: NSFW Image Edit LoRA default, installer entry, and duo prompt cleanup (#1003)
- A copy's picture check is asked again when the clip is used

## [v4.76.0] - 2026-12-26

- The adult check is more consistent across exports, backups and downloads.
- A held take is let go only after every picture it was held for has been checked.
- Make longer and Add voice: every file made on the way is recorded with the clip, the pictures and the voice clips it was made from.
- Cut: a queued render asks about its shots again when it starts. When Smooth motion can’t be used on a clip, the clip plays as it was made and the render says so.
- Fixed Story solo/duo contradictions: prevent sending a solo recipe with a two-person pose guide, detect non-pronoun partner wording (such as "shadowed figure"), rewrite `Explicit solo photo:` when repairing two-person prompts, match the braced hand surface in solo recipes instead of hardcoding `bed`, and avoid doubled or broken trailing punctuation in H3 clip `Scene:` lines.
- A talking clip that speaks in a plain voice sample is recorded with that sample, as one that speaks in a voice clip is.
- Cast → Voice: a voice clip, one made deeper or higher, and an audition are recorded as made from their clip or picture. When that can't be recorded, nothing new is kept and the page says so. A clip made with a voice clip waits, or is held, with the clip the voice came from.
- When a film, a package, a review link or a ZIP is refused only because of the clip a voice was taken from, the message says so, and what to do.
- A plain voice sample is recorded with the clip it was cut from, as a voice clip is. Your own recordings are not.

### Commits

- Operator guide: what a damaged record does not change
- Docs and notes: what a file was made from, and a damaged record
- Uploads, tools, Smooth motion and Scene runs record what a file was made from
- Voice clips, Make longer and Add voice are recorded with what they were made from
- The adult check is more consistent across exports, backups and downloads
- fix(story): prevent solo/duo contradictions, hardcoded bed surface, and clip punctuation (#996)

## [v4.75.0] - 2026-12-26

- Settings → Users: a new user needs a username of its own. Castcut says when a name exists (#987).
- Settings → Users: emptying a user's email address or quota and saving now removes it.
- Saving accounts and groups is more reliable.
- Profile: switching off two-factor authentication asks for your current password and says when something is wrong.
- Profile: changing your email address asks for your current password.
- The adult check keeps a fuller record of where a picture file came from.
- Adult check: an age in the answer always counts.
- Scheduled campaigns of an account run only with the types the settings offer (Random scene, Topics), and only when that account may use what they need. A skipped campaign stays as saved, and the administrator gets one notice.
- Cut: each render and each line read runs for the account that lined it up.
- Face finish: the finished picture is recorded with every picture it was made from.
- Pictures backup: a restore asks ComfyUI first which pictures it has, and leaves a picture alone when it can't tell that it is yours. If ComfyUI doesn't say, nothing is written for that picture. The message afterwards counts both, also when you import a Cast bundle. Putting the app’s own pictures back into ComfyUI works the same way when ComfyUI can’t say.
- Pictures sent to ComfyUI always get their name from the app.
- Scene runs: a clip is recorded with every picture it was made from.
- Scene runs: a shot cut from its wide is recorded with its wide.
- Story: a clip follows the Story's rating when it is made from a scene's text or from the Story's own picture, when you retry it, and when it continues another clip. On Suggestive and above, clips and stills wait for the adult check before they can leave the app.

### Commits

- Adult check: an age in the answer always counts
- Face finish: the finished picture is recorded with every picture it was made from
- Scene runs: a clip is recorded with every picture it was made from
- Words only: two changelog notes
- Scene runs: a shot cut from its wide is recorded with its wide
- Words only: a comment in the TOTP route
- Cut: each render and each line read runs for the account that lined it up
- Disable TOTP: a wrong password is answered as incorrect
- Saving accounts and groups is more reliable (#987)
- Scheduled campaigns: check the type and the account's features before a run
- Story clips follow the Story's rating
- A fuller record of picture files, and restores that check first

## [v4.74.0] - 2026-12-26

- The adult check looks more closely at some results before it lets them go. A take of several pictures goes once every picture of it has been checked.
- An older picture that a Gallery entry starts to list only now gets its own check. Some older pictures and clips wait once for the adult check when you next export or share them.
- The adult check on a still follows the scene as it was sent. A still made again after you change its scene's rating is checked by the new rating.
- A picture or clip made from another one gets its own full check.
- When a film can't leave the app because a scene meant to stay clothed shows bare skin, the message says so and names the shot. When a picture waits only for another picture of its take, the message says that too.
- A picture that read as adult, but in which the adult check saw nobody, stays held, and the administrator gets one notice about it.
- Never run two versions of Castcut on one data folder.
- A picture made from another one follows it: a repaired or changed version, a crop, a longer clip, the seat step of Copy moves. If that picture can't be used, the step stops and says why.
- Video and Story: when a clip can't be sent to Fal to be extended, the step stops and says why.
- **Fix an area:** when a withheld take already has a kept answer, the page says that checking it again changes nothing, instead of showing it as ready.
- Shoes drawn under the clothes are kept for the run that drew them.

### Commits

- Docs only: one line less in the notes for the next version
- A picture made from another one gets its own full check
- The adult check looks more closely at what was made from other pictures

## [v4.73.0] - 2026-12-26

- Gallery: an older copy of a picture, from another browser or a restored backup, no longer replaces the check result the server has for it. New pictures are still saved while the picture check records can't be read, and the save is tried again.
- Backups and Cast bundles: a picture whose id is a name the app keeps for its own records stays in this browser, and the import says how many there are.
- Queue: a job waiting for ComfyUI to be idle keeps its scene's rating and the take it was made from. Jobs already waiting when you update are checked in full once, when they are sent.
- Story: the card of a still on an adult rating says "Checking…" until the adult check has passed it, and an automatic clip waits for that. Some stills on an adult rating can stay held after the check.
- Never run two versions of Castcut on one data folder.

### Commits

- Gallery saves and waiting jobs keep their check results

## [v4.72.0] - 2026-12-26

- Story: opening a Story link no longer changes another Cast (#643). Casts that were already overwritten aren't repaired. After typing or asking for a new bible in Story, wait until it is shown, and a second more, before you leave Story. Otherwise it can be lost.
- Story: updating or clearing a Cast's bible no longer replaces Story scenes you added in another browser (#671). Known limit: if you clear a bible while another browser has newer Story scenes, "Continue in Story" can bring the bible back. Clear it once more.
- Story: restarting a story or clearing a Cast's bible now clears the saved story summary (`storyFacts`), and stale summaries from an earlier story are ignored when writing stills.
- Cut: adding renders at the same moment or while another render finishes no longer drops a queued render or resets a finished render to rendering.
- Scene runs: ComfyUI addresses added or removed in Settings now take effect immediately for background run watching as well.
- Queue: when all 40 waiting-for-idle slots are full, new jobs are refused instead of silently dropping the oldest waiting job. Synced lists with more than 40 jobs are kept whole.
- Picture checks stay up to date after a restart. Never run two versions of Castcut on one data folder.

### Commits

- Picture checks stay up to date after a restart
- Take best of two on server runs (#483) out again until its comparison is done
- test(day): drop removed activeSessionId option from StoryPage stub (#643)
- Take the new Story recipes (#917, #930) out again until they are finished
- test(queue): narrow nullable holdMax results in held-max-queue.test.ts (#959)
- fix(queue): refuse 41st waiting-for-idle job instead of dropping oldest (#959)
- fix(cut): keep latest render queue list in add() and sweep() (#969)
- fix(server): read engine addresses fresh from store and note unconfigured run watcher jobs (#970)
- fix(story): clear stale storyFacts on restart and cast bible clear
- fix(story): round-2 recipe, clothes, dialogue, waiting, partner, and clip fixes
- fix(story): address second-review text, clothes, partner, room and clip checks
- feat(story): add Batch-3 classic poses and narrow recipeRoom detail cues
- feat(story): add Batch-2 duo and solo intimate pose variants
- feat(story): add 6 duo and 2 solo intimate pose variants
- fix(recipe): narrow recipeRoom detail cues to preserve office parity
- fix(story): strip dialogue and normalize 2nd-person on adult fallback blurbs
- feat(story): polish duo recipes, dialogue stripping, off-bed rooms, and partner consistency
- fix(story): the linked Cast's picture stays in the stored story
- fix(story): a Cast with no bible still takes the one its own story holds
- Update bible keeps the Story's newer scenes from another browser (#671)
- fix(story): a link does not bring the active Cast's picture into the linked Cast's story
- e2e: the Story link spec waits for the page's own push, with the startup sync on
- Story: a link to one Cast no longer writes the active Cast onto it (#643)
- Best of two on runs: say when the card changed; DWPose off once per run (#483 review)
- Best of two for hard poses runs on server runs (settings-parity B4)

## [v4.71.6] - 2026-12-25

- Without sign-in, a script change that didn't reach the server is sent again with the next save after the page is opened anew, also when only Short is used (#925). With sign-in, open Script or Shot once, as before.
- A change to a script is kept when this computer's clock is behind. Before, the old words could come back from the server a moment later.
- Script: saving a scene you have open for editing no longer writes over words that changed in the meantime, or over another scene with the same heading. It says why, and what you typed stays in the box. Opening another script while a scene was being edited could save the text into that script's scene with the same heading; it no longer does (#945).
- Cast, Outfit, Story, Short and Film: when a picture can't be used or loaded, a new plate, cut-out or close-up stops and says why, and your current picture stays. Films and review links also say why a shot can't go.
- Film: "Stop link" says a review link is stopped only when it is. If it could not be stopped, or the links could not be checked, the page says so.

### Commits

- Pictures made from another picture name where they came from
- fix(script): an open scene editor stays with its script, and with its scene (#945)
- fix(script): a scene of a script that is gone isn't reported as saved (#945)
- test(script): the server's copy is read with its type (#939)
- test(script): the sign-in row passes the full type check
- fix(script): a script brought back from its file stays after a deletion at the same time (#939)
- fix(script): saving a scene never writes over words changed while it was open
- fix(script): a change to a script is never older than the copy it was made from (#939)
- fix(script): send a script change again after the page is opened anew

## [v4.71.5] - 2026-12-25

- After you update, reload every open Castcut tab: a tab still on the older version can undo changes.
- Starting up: what you change while the page is still loading from the server is kept.
- Two tabs: a change made in the other tab is no longer missed, and Castcut says when it's open in another tab (#803, #723).
- Shot: words typed on one Shot no longer end up on the next one (#834). Damaged saved values no longer crash the page (#752, #782).
- Script: Make Cast and the autopilot keep the edits you make while they work (#807).
- Places: a place keeps your edits while its picture is made (#808).
- Cut: a trim you type is no longer replaced by the clip's length, and a score or file that arrives later keeps the options you changed meanwhile.
- Cast: Re-cut says what it leaves out before it starts (#780), and pasting a bible says what it left out (#650).
- Story: the built-in still prompt is never empty when the draft has words (#651).
- Gallery: a picture deleted in one tab stays deleted in the others (#677), clean-ups keep what your seasons use (#691), and a take's kept copy is made even when the server refuses it at first (#635).
- Make it 30 s: it says when a part with no line speaks or wasn't checked (#391), and a kept clip keeps its engine (#383).
- Runs: Castcut says how many of a run's notes had no room (#618). An unreadable batch schedule is reported, and a long batch is no longer started a second time while it runs (#668). With several ComfyUIs, a take's pose is read from the one that has its picture.
- Saving: work with many accented or non-Latin letters is no longer refused by the browser.
- Phone: a notice no longer covers the bar at the bottom of Shot.
- Linux .deb: the installer leaves the system's own Node.js alone (#468).
- Narration: an old "no speech" result is no longer pushed out by lines read since (#511).
- Short: saved again without a change, it no longer counts as newer than an edit made in another browser (#716).
- Shot: Shoot from the masters, removing a take, its Undo and Restore keep the edits you make meanwhile (#809).
- Short: words you type on another moment while "Write it" is running are kept (#911).
- Short: when "Write it" finishes a moment just as you type on a card, its new line now stays, and so does what you typed. Two quick edits on two cards are both kept too.

### Commits

- test(short): type on one card while the others are being written
- fix(script): send a script again when it did not reach the server
- Revert "Polish Story duo recipes" (#915): it comes back once its text changes are fixed
- Polish Story duo recipes: strip dialogue, keep off-bed rooms, accessory-only clothes, partner consistency (#915)
- docs: link the notes' README where the docs site can follow it
- fix(short): keep the written line when a key lands before the redraw
- ci: release notes keep lines that start with an issue number; the missing notes
- ci: notes for a release come from one small file per pull request
- test(short): the made-up page of the "Write it" rows can be searched
- fix(short): count a landed line as written, not as your change
- fix(short): keep what you type while "Write it" is writing
- test: clickables: give the git helper's environment its full type
- docs: standing rules: where a gate or security finding goes, and when its details are published
- docs: standing rules: gate and security fixes at once, lost work can go the same day
- docs: the owner's standing rules for every agent session
- ci: clickables: find main in a run started by hand, and count files moved out of tests as new
- ci: count hand-made clickables against main instead of a list kept by hand
- test: give the stand-in pages a querySelector
- Short: a write into its script gives a new time only to what it changed (#716)
- CI: a new browser test file gets its machine by itself
- Start: a LoRA strength cleared before storage was read stays cleared
- Docs: one release a day at most, gathering what merged
- Phone: a notice is clear of the Shot bar as soon as the bar comes up (#751)
- Start: LoRA strengths in the older flat field, and before storage is ready
- Start: LoRA strengths only one side has are kept
- Start: another Cast's face, look and place no longer fill in
- Start: the server's face picture only for the same Cast
- Start: leave the settings merge as it was
- Start: keep what is changed while it waits for the server (part of #716)
- Cut: a trim field being edited follows Undo and other changes of that trim
- Cut: the trim test's page takes either form of a list change
- Cut: a clip's trim field keeps what is typed when the clip's length comes in late
- fix(cut): a score, music, ambience, logo, LUT or shot picture keeps the options changed meanwhile
- fix(shot): words typed on one Shot stay off the next one at the same time of day
- Shot saves: older effects and unreadable settings don't lose a cut
- fix(script): an LLM draft, a removed shot and its Undo use the stored script
- fix(script): name the scenes an autopilot run leaves out, and count honestly
- Remove a take works on the Shot as it is after the question
- fix(script): Make Cast keeps what you change on Script while it waits
- Shoot from the masters adds its cuts to the Shots as they are now
- Remove picture: a new picture that arrives while it asks stays (#808)
- Two tabs: a Story scene's form holds the late refresh until it is saved (#803)
- Two tabs open: typed text React holds also makes a waiting change wait
- fix(locations): a place's picture keeps edits made while it was made
- Two tabs open: a change from the other tab is no longer missed
- fix(shot): damaged Shots no longer crash Queue labels or a Cast change (#782)
- Re-cut says what it leaves out before it starts, and offers Open Cut
- fix(shot): a saved Shot with no list of takes reads as one with none (#752)
- Older releases' lists: name the ones a release doesn't know, write nothing after an error (#736)
- Other tab notice: the shared Button, and its test opens Film view after signing in (#723)
- Tests: lists saved by every older release still load whole (#736)
- Other tab notice: one "Still not saved" message, and no guard the app doesn't need (#723)
- Ask for a reload once the other tab is gone (#723)
- Say when Castcut is open in another tab (#723)
- Make it 30 s: a part with no line that speaks, or wasn't checked, is said (#391)
- Gallery: a 404 is tried again and said, and a held take keeps its place in the list (#635)
- Gallery: a picture deleted in one tab stays deleted in the others (#677)
- Film build: test the closing fade of a film with no raise (#375)
- Gallery: a take's kept copy is made even when the server refuses it at first (#635)
- Gallery: where a file is used waits for this browser's saved work
- Linux .deb: leave the system's /usr/bin/node alone (#468)
- Gallery: the short kept aside by "Open this short again" counts as in use
- Gallery: what a Short's season uses counts as in use
- A save with many accented or non-Latin letters is no longer refused by the browser
- fix(runs): read a take's pose on the ComfyUI that has its picture
- A pasted name that was cut is listed whole, not by its last letters (#650)
- Scheduled batch: say an unreadable schedule, and never start a second one
- Use the clip anyway: a kept copy gets its render job back, so Make it 30 s keeps its engine
- The built-in still prompt is never empty for a short look (#651)
- The left-out note goes with its Cast and its save (#650)
- A pasted bible keeps its lines, or says which it left out (#650)
- Runs: say how many notes had no room (#618)
- A talking clip's speech span is no longer pushed out by lines read since (#511)

## [v4.71.4] - 2026-12-24

- fix(short): opening another Cast keeps every Short put away

## [v4.71.3] - 2026-12-24

- test(short): press only once the page has its Cast
- test(short): wait for the page's own sign, not for silence
- fix(short): a new Short in a theme's mood is cut once its stills are done
- test(short): the new board's Cast is always a woman
- fix(short): a link's stills are only asked for on the Short it opened
- fix(short): Same look, new short leaves the last short's script alone
- fix(short): a film asked for isn't cut from the Short opened after it
- fix(short): a new Short's film is cut only while that Short is open
- fix(short): a link that starts something does it once
- fix(short): Next short queues its new moments' stills
- Story: a clip follows its story's rating

## [v4.71.2] - 2026-12-24

- Fix Story solo/duo locks and pose-guide mismatches (#872)
- Two tabs open: a change put back as the page starts isn't undone by an older read (#846)
- Two tabs open: an emptied database, or one unread settings row, keeps this tab's settings (#846)
- Two tabs test: its Shots as the app saves them
- Two tabs open: of two messages at once, the later one counts
- Two tabs open: keep this tab's settings until the new ones are read

## [v4.71.1] - 2026-12-24

- fix(short): a take goes through when its Short's script was deleted
- fix(short,shot): moments a take redraws are saved; a refused take is said
- fix(short,shot): a late take or clip stays with its own Cast and Shot

## [v4.71.0] - 2026-12-24

- Release: the unit tests get the same ffmpeg as CI
- Kept pictures get the picture check on first use
- The refused-Gallery test starts no server pushes
- The save notice counts a refused Gallery change, and another tab can't drop a refused one
- e2e: find the look box by its role; a label lookup also reads the text in it
- Keep the run's note out of the shared test helpers
- A save the browser refuses says so once, with Retry and Export backup
- Pasted bible: two labels for one field keep both texts, whichever comes first
- Update bible keeps every line (#646)
- A loopback ComfyUI in the pool is used when asked for (#633)
- Runs: read the pool's health before picking a member (#633)
- Runs: a take's address is the ComfyUI its job ran on (#633)
- Notes: the Castcut nodes path is a link (#619)
- Count a pose read the Castcut nodes answer with nothing usable (#620)
- Scheduled batch: look at the schedule before calling the route

## [v4.70.3] - 2026-12-23

- e2e: set the pack file again if the page was not ready
- A look pack imported with no Cast picked goes onto the Cast made for it
- Start the background picture check inside the server, and say when it fails
- Keep the name line with the bible's code, outside the shared core
- Say when a Cast keeps its name because another Cast has the bible's
- Runs: upload, send and wait on one ComfyUI (#558)
- Sync: test that a held page sends nothing before a pull succeeds (#411)

## [v4.70.2] - 2026-12-23

- Import: say what a taken name does now
- e2e: an import and its original both stay after Story and Update bible
- Saving a Cast never removes another Cast with its name
- Page load: the sign-in answer no longer rebuilds a page still loading (#613)
- The run's Castcut nodes line counts the failed calls, and is updated in place (#606)
- Story clips on WAN keep today's writing guide; H3 and LTX-2.5 are named plainly (#588)
- e2e: the Make longer notice goes to the page under test (#583)
- Sections: a toggle just before a reload is saved (#561)
- A run says which Castcut nodes calls failed (#606)
- Story clips: the prompt's writer is told the engine the clip renders on (#588)

## [v4.70.1] - 2026-12-23

- Adult stills: a collarbone alone is not a second person (#616)

## [v4.70.0] - 2026-12-23

- e2e: read the stored settings again when the page was navigating
- e2e: compare Scene's switches as a run reads them
- Short notes: compare them trimmed, show them as typed
- Short notes: typing keeps every space and the caret's place
- e2e: the starter's question is seeded with notes on Short only
- e2e: what Short saves by itself leaves Scene's switches alone
- Pick the best engine per pose: re-queues read what Short shows
- Outfit's Keep: fill Short's notes only when none are in use
- Short: only your own changes write Scene's settings
- Starter film: ask by the note in use, and end a Look's wait
- Short notes: never ask about the app's own text, ask again about a Look's
- e2e: the best-engine switch is saved in Scene's settings
- e2e: short-scene-switches.spec.ts in shard 2
- Short's ask: the notes in full, each side on its own wrapping line; rows wrap (#424 review)
- e2e: both seeders give a one-sided switch the same value; the ask spec's checks steadied (#424 review)
- Short asks when the values each side uses differ; CardAction; wording (#424 review)
- Short's quality switches live in Scene's settings; set differently, Short asks (audit B2)

## [v4.69.0] - 2026-12-22

- e2e: drop the In this film placeholder check (no search box with 4 Cast)
- Cast leads: supporting label wraps, film search says people, guide wording
- e2e: force the click on the greyed In this film tab
- Tabs: keep the space before a tab's count
- Cast grid: the Leads / Supporting / In this film row is the shared Tabs
- Cast: leads and supporting parts (Cast brief item 5)

## [v4.68.0] - 2026-12-22

- Story stills: the second person, groups and the place (#542)

## [v4.67.0] - 2026-12-22

- Cast relationships: "with the rest of the cast", lower-case like the title
- Cast relationships: drop the unused delete-notice helpers
- e2e cast-relationships: open People in their life from the jump row
- Cast relationships: a pasted line break in the note reads as a space
- Cast relationships: the note wraps and grows, so a whole note shows on a phone
- Cast relationships: the section description's refined wording
- e2e: open the Cast page's More row by its own test id
- Cast relationships: a one-line note per pair, and deletes remove links

## [v4.66.0] - 2026-12-22

- Story clips: one continuous shot from the still, arms moving (#541)
- CI: really split the unit tests: call the runner, not npm test
- CI: every e2e test once, on more machines, and older runs of a pull request stopped

## [v4.65.0] - 2026-12-22

- Castcut nodes docs: keep the 31-stills parity line (measured in the PR)
- Castcut nodes: face reference cache gets its own lock; tests for no-face, changed-while-read and health; drop unmeasured parity line
- Castcut nodes: pose fallback note logged once; docs say keypoints can differ by a few px under OpenCV
- Castcut nodes 1.12.0: face reads cache reference embeddings, load two models
- Read the hint's pack status from the page's ComfyUI; ask again after a failed read
- Castcut nodes docs: measured pose-read time, 1.12.0 notes, health fields
- Tidy Castcut nodes calls: timings gate, duo-counts order, outdated hint
- Guard the run's face-match wiring to its checks and review
- Castcut nodes 1.12.0: pose reads on their own CPU onnxruntime sessions
- Read a take's face match once for its checks and Auto-review
- Read both sides of a duo still from one face probe
- Pin the voice model to a fixed revision
- Update css-what, protobufjs and semver to patched versions
- Use lap-a side-view wording and drop lotus position from On his lap fork
- Use fingers instead of toy on All fours solo fork
- Match standalone toy word in Story solo recipe and place hands on lap
- Pass Story setting and Cast descriptor into Rapid recipes
- Refine prone and side_lying Rapid recipe wording from A/B renders
- Add missing existing layouts to Story adult continuation forks
- Match gender-neutral vaginal opening wording in planner test
- Remove negated woman/man wording from SOLO TOY LOCK
- Use buildIntimateClipPrompt for explicit Story clips
- Align Story non-explicit posing safeguards with Short/Day
- Fix Story explicit and solo-toy posing and model hand-offs

## [v4.64.1] - 2026-12-22

- The desktop installers ship onnxruntime's library beside every binding

## [v4.64.0] - 2026-12-22

- The picture check loads its model with no network requests
- Collaboration status is asked again after a dropped request
- Keep the picture check's rendering hook on globalThis

## [v4.63.0] - 2026-12-21

- Check poses: say how to use it when a run's settings don't have it
- Check poses runs on server runs (settings-parity B3)

## [v4.62.0] - 2026-12-21

- A background picture check after updating, and clearer waiting counts on the way out

## [v4.61.0] - 2026-12-21

- Server runs record outfits and pose takes as page runs do (settings-parity C9)

## [v4.60.0] - 2026-12-21

- Server runs stop when their account can no longer run them

## [v4.59.0] - 2026-12-20

- Docs: say runs, as the glossary does
- Resume the server's own work after a restart with sign-in on (#186)

## [v4.58.0] - 2026-12-20

- docs(outfit): only voiced talking parts of a longer clip are shown the dressed plate
- fix(scene): keep the job that rendered a take's clip for Make it 30 s
- docs(outfit): say plainly what older takes' longer clips get
- fix(scene): keep a take's dressed plate so H3 Make it 30 s shows her clothes

## [v4.57.0] - 2026-12-20

- The own-recording Make longer test skips without ffmpeg, like the other clip tests (the release job has none)
- Cite the final #443 run in the face-free redo comments
- Make longer: comments no longer quote the earlier prompt's numbers (#443 review)
- Make longer: a face-only Cast keeps its redo as before (#443 review)
- Make longer: a redo after other words goes without the face picture (#443)
- Make longer in a recorded voice: the comments say what was measured (#443)
- Make longer in a recorded voice: the first clip's form of prompt (#443)

## [v4.56.0] - 2026-12-20

- Model copy: fix the time of the copy's own folder too
- Ship the picture check model with the app (our own conversion)

## [v4.55.0] - 2026-12-20

- Clickables: add disabledReason to DirectorSheet and FixAreaDialog (UI2 item 3)
- Clickables: make ClipExtendSheet strict (UI2 item 3)
- Make longer: note parts that still have a hard cut after every retry (#532)

## [v4.54.0] - 2026-12-20

- Uploads, imports and cloud sends get the picture check before they leave
- test(e2e): fake ComfyUI HEAD answers names specs never uploaded
- test(e2e): match fake-comfyui HEAD /view against savedAs name (#471)
- Make longer: include kept partner voice when only partner speaks (#529)
- tests: fake ComfyUI HEAD /view returns 404 when missing and Content-Length when present (#471)
- fix: MCP media route exports only route handlers
- ci(release): promote :latest and X.Y only after upgrade check passes (#469)
- Script writer: instruct model not to copy speaker names from worked examples (#448)
- Make it 30 s: never fall back to another node when saveNode is empty (#478)
- Tight lines: omit multi-pause spans when transcription cannot run (#508)
- Storage push: keep stored studio-extras keys omitted by a partial push (#563)
- test(adult): widen own-saves timing bound to avoid CI flakiness (#559)
- Gallery vision review: return 200 unavailable for optional LLM refusals (#499)
- ComfyUI upload: reuse content-addressed input when HEAD omits Content-Length (#471)
- Short: DayTemplatesMenu uses shared loseWithUndo helper (D0)
- Clickables: NarrationField, SpokenLineField, and StillReferenceTray actions (UI2 item 3)

## [v4.53.0] - 2026-12-19

- e2e: a jump lands its section below the stuck jump row at every width
- e2e: Cast bible spec scrolls past the tabs, waits for the saved fold state
- Settings: wildcard-list Undo re-adds only that list; pose-library Undo says when it can't restore
- e2e: Cast bible sections, jump links, remembered state and the sticky row
- Cast bible: the sticky jump row and jump stops measured from the Cast tabs
- Cast bible: an empty section says "None yet" everywhere; Places keeps "Off"
- Each heading once: a ToolSection inside a same-titled CollapsibleSection leaves its title out
- Cast bible: one-line collapsible summaries and sticky section nav (UI2 item 4)
- Clickables: final SegmentedControl conversions to Tabs and Choice (UI2 item 3)
- Settings/Profile: Undo notices, T11 Undo, user delete body, and API key revoke confirm (UI2 item 2)

## [v4.52.0] - 2026-12-19

- Every picture is checked by the server before MCP serves it; the first request for one not yet checked answers 409 with Retry-After.
- MCP pictures: refuse one whose own file is held by name; refusal tests by job, file and bytes
- MCP run control: starting needs Play and the ComfyUI API; start tests; plainer approval wording
- MCP gallery search: an entry whose own file is held is left out
- MCP actions: run control only for now
- MCP pictures: keep the intent to hold in the server's store
- MCP pictures: hold at the verdict; no Gallery save lifts the hold
- MCP pictures: a withheld result holds the entry on every way out
- MCP pictures: leave other exits as they were; parents in the shared rows
- MCP pictures: passed only; an older picture is checked when first asked for
- MCP tokens panel: load it on its own, once
- MCP gallery search: format
- MCP gallery search: use the shared exit rule; docs on PROMPT_API_TOKEN
- MCP: passed-only Gallery media endpoint and tool (Phase 3)
- MCP: Phase 2 confirmed write actions (queue still, run control, re-check)
- MCP: read-only /api/mcp/* endpoints, stdio server, and docs
- MCP: scoped revocable tokens, default-deny gate, and UI

## [v4.51.0] - 2026-12-19

- Tool results follow the picture they were made from
- Shot: LoRA stack and beat Undo re-insert into the current list; restoreDirection refuses when full
- Queue: Clear held Undo merges the cleared jobs into the current list
- Queue: Undo notices and DangerAction for Clear held and snapshot delete (UI2 item 2)
- Shot: counted delete/discard, unkept take Undo, Director and LoRA stack Undo (UI2 item 2)

## [v4.50.0] - 2026-12-19

- chore: raise size-limit ceiling from 3500 KB to 3550 KB
- Story still writer: write again when it copies the previous still (#543)
- Test that export saves fail closed when the ask can't load
- Export check code is bundled once; size limit back to 3,500 KB
- Prompt-word check: more common words, a two-person test (#554)
- Make longer: a part saying words from its own prompt is heard wrong (#554)
- docs: kept-seed reason that holds once runs record pose stats; status vs What it did
- docs: what a run does differently from the page, checked against v4.48.0
- Gallery: both Delete group questions count with the delete's own match (review)
- Story start-over Undo refuses when the cleared story had no id (review)
- Cast undo restore tests: read story as optional
- Outfit: My poses full message drops the retry hint
- Story: start-over Undo also checks the stored session
- Gallery: Delete group counts with the delete's own matcher
- Cast: remove-one Undo re-inserts into the current list; Clear bible Undo only on success and names the Story reel
- Cut: a thin scrollbar on the panel Tabs row too
- Cut: version delete question names the version without a shot count
- Outfit: Undo refuses with a message when the saved list is full
- Story: start-over Undo restores only into the story that was cleared
- Script: re-import Undo note says it lasts until the script changes again or the page reloads
- Clickables: Gallery Grid/By film to Tabs and phone views to TabLinks (UI2 item 3)
- Clickables: convert jump rows to JumpRow and JumpLink (UI2 item 3)
- fix(css): wrap .cast-tabs .ui-tabs on phones
- Clickables: Cast section and media Tabs (UI2 item 3)
- Clickables: Cut room Tabs and timeline drag-mode Choice (UI2 item 3)
- Clickables: Gallery mode Tabs and size/stacks/type Choice pickers (UI2 item 3)
- Clickables: Settings Models tabs, Theme Choice, and PoolQueueCount CardAction (UI2 item 3)
- Story: danger start-over choices with Undo, danger undo-scene, drop confirmRoleplayRestart (UI2 item 2)
- Gallery: Trash-cap warning, counted purge/group deletes, and saved-view Undo (UI2 item 2)
- test(e2e): match cast-remove-question testId on Cast picker confirm dialog
- Outfit: Undo notices for removing saved garments, shoes, and My poses (UI2 item 2)
- Cast: counted remove with Story Undo, Undo notices, and danger placement (UI2 item 2)
- Script: counted delete, danger re-import, and Undo for planned shots (UI2 item 2)
- Cut: counted version delete and Undo notice for Take out (UI2 item 2)

## [v4.49.0] - 2026-12-18

- Size limit 3,510 KB until the shared export code is bundled once (#565)
- Exports built in the page ask the server first

## [v4.48.0] - 2026-12-18

- Server runs use the configured ComfyUI, and free its memory only when it is idle

## [v4.47.0] - 2026-12-18

- Tests that make clips with ffmpeg skip where it isn't installed
- Keep a record of where made pictures came from; clearer backup and ZIP reports
- test: unit tests never reach a real service
- Make longer: rank and say a part in the other person's voice (#531 review)
- Make longer: keep a part's best try, and list the ones that went unsaid (#443)

## [v4.46.0] - 2026-12-17

- Archive & purge: an e2e spec for the download, the question and the removal
- Make longer: the kept clip's Gallery notes say the made-up voice too (#426 review)
- Archive & purge waits for the whole ZIP and asks before removing
- Browser tests: a run that starts under the click no longer times the test out
- Archive & purge keeps takes that aren't fully in the ZIP
- Leftover slot and beat words: a Short card is a moment, Story's choices are scenes
- Locations: her own home and workplace are hers, not listed or matched (Cast item 4, PR 1b, no data)
- test: golden Intimate take: refused with Adult off, page and server alike with Adult on
- An invented friend comes from the take's own draws: page and server alike
- Runs spell out the pose cue the page's play record asks for (settings-parity C1)
- Runs: the redo line says when no model of the run's was loaded to unload (#435 review)
- Runs: unload first; Retry at lower quality only when the unload freed nothing; the take says Best → Good (#435 round 2)
- Runs: Retry at lower quality decides a still's one retry, as the page decides it (#435 review)
- Runs: Auto-retry on out of memory off means no retry (audit B8)
- Make longer: the guide node only where a graph pins frames; name both gaps (#426 review)
- Make longer: check H3's reference model before a talking part uses it (#418)
- Story: Scene picker in the play guide; glossary's "Not yet" list goes (#416 review)
- Story: its choices are scenes, not beats (glossary name)
- Short: the empty kit note says moment (#408 review)
- Short: a card is a moment, not a slot (glossary name)

## [v4.45.0] - 2026-12-17

- Cut "no speech" count: counts only from the server, Cut's precedence, the reviewer's wording (#514 review)
- Cut: a read-only count of the clips Tight lines keeps as "no speech"
- Preview the mix follows the export's join plan; say when a clip's sound can't be checked (#491)
- Tight lines: a failed speech-span request keeps nothing (#505)
- Cut film test: the sound's length to one audio frame again (#497 fixed by #503)
- Cut film: a missing shot's line is heard only when its voice-over says those words (#504 review)
- Cut film: the #504 review — a missing clip's line goes in both, stills checked first
- Ducking graph test: every sample through when the lines arrive late (#497)
- Film encode: the music ducking no longer ends the sound early on a busy machine (#497)
- docs: the kept-seed design kept for later (settings-parity C2)
- CI: drop the Microsoft apt source before installing browser deps
- test: type the A6b fixture's spoken line as the slot holds it
- Cut: every finished-cut line ends "Made with {profile}." (#481 review)
- Cut film test: the sound's length within 0.25 s (busy-machine encode, #497)
- Upscale tile size reaches the graph: sent with the job's runtime (#496)
- Cut: press the export profile in use, and say it after a cut (#481)
- File and folder names use the local date, not the UTC one (#480)
- docs: say "run", as the glossary does (check:docs-words)
- Cut preview and timeline follow the export's join plan (#477)
- Script notes: finding or handling something isn't "only atmosphere" (#479)
- Face finish skips a shot of the empty place on the page too, and says so
- e2e: the kept cut is compared with its schema stamp, after the import's version saves
- A paused server run says changes made while paused apply when it starts again (settings-parity C8)
- docs: what a Scene run does differently from the page (settings-parity C2, C4, C5, C6)
- Runs pick the upscaler from their own ComfyUI's list, as the page does (settings-parity C7)
- Runs' reference note: a take test through the run's own step (#487 review)
- Runs note a still's mismatched references as the page does (settings-parity C3)
- test: a run's take of a Shot that isn't the open one sends the golden requests
- Server Gallery words: a row that can't be read closes the lookup (#484 review)
- Run clips read a hand-made kept take's words from the server Gallery (settings-parity A6b)
- Run: "Choose the keepers" is a StepButton, busy while the page works
- Cut film: Leave out says the exact loss, new joins counted; unknown sound stays unknown
- Cut: a restored short takes over the cut only when the cut is empty
- Short follow: one-Shot button and "not known who set it" wording; e2e in a shard
- e2e: put short-intimate-note.spec.ts in a shard
- Short: its Shots follow the Short's mood (mood plan step 3b)
- Cut: a package restored with no Cast picked makes its lead the Cast
- Cut film: a missing shot renders its planned length from its still
- Still notice wording: Relink first (#472 review)
- What next: a Cast with no shots isn't told every shot has a kept take
- Cut preview: a still that won't load holds black for its planned length
- Script run: Choose the keepers once a run that never keeps is over
- Cut preview: a clip that won't load plays as its still, the rest carries on
- Docs: a red upgrade or deb-smoke job means the release is not done (#108)
- Short note: Intimate itself only, not Intimate · Playful
- Short: say the Intimate mood applies to every moment
- Image upgrade: clear the runner's Docker Hub login before the build (#108)
- Deb smoke: ubuntu:24.04 from the public ECR mirror in CI (#108)
- Image upgrade: build the branch image with plain docker build (#108)
- Review-set harness for #111: every check's state, outfit words, engine, seed, blind sheet
- Undo names Recently deleted and counts errors apart (#446 review)
- Release: image-to-image upgrade check on made-up data (#108)
- Release: .deb smoke test in a clean ubuntu:24.04 container (#108)
- Gallery Undo says when Trash couldn't bring every render back (#446)
- Server runs say when a written line delivery goes unused (#281)
- Phone Shot bar: room for the notice's height too; a tall-tray test (#456 review)
- Server storage: the replaced line uses the app's names (#457 review)
- Server storage: say what a pull-first start replaced (#411 part 2)
- Settings: the reset confirm names what goes back and what stays (#453 review)
- Phone Shot bar: a notice never covers it at the page's end (#445)
- CI: the node pack tests need Pillow too (#376)
- Check poses note: the reviewer's wording, the Checks path as a link in What it did; switch labels tested (#455 review)
- Runs say once that Check poses doesn't run on them yet (Auto-review off); switch names from UI_LABELS (settings-parity B3 interim)
- Short pilot: a typed → sits outside the underline; Short options looks like Advanced (#403 review)
- e2e: the episode tests start without a leftover writer job (#399)
- Rapid AIO adult duo: the room photo goes as Image 4 without the "Image 4" words (#322)
- Settings: Reset to server defaults keeps the LoRA library, stacks, tokens and profiles
- Runs: a two-person still's partner wears their Outfit Keep, read from the bundle's keepers (settings-parity B10)
- Runs: the system pack pick reads the run's edit source and Video init image, not empty browser stores (settings-parity B6)
- Hearing: the loop-length comment cites the test, not a measurement (#376 review)
- Hearing: a clip over 30 s is heard in 30 s windows (#376)
- Hearing: Whisper on the CPU in float32; a garbled answer is flagged, never silence (#376)
- Voice clip words: blank is known (heard, says nothing); the page's refusal shown on screen, tested (#442 review)
- Clickables: a greyed chip that is on keeps its on colours on hover (#440 review)
- Release builds must not carry the e2e flag
- Runs cut a Cast voice clip for themselves, in memory, never the sample; words unknown make no talking clip (settings-parity B11)
- e2e: the test server never asks GitHub for the newest release (#438)
- e2e: the episode tests start without a leftover writer job (#399)
- Clickables: DangerAction is red, a greyed control keeps its look on hover
- WIP B11: the run cuts a voice clip for itself, in memory
- Missing workflow: named from Recently deleted (frozen in the run bundle at Start), never by id; the bundle keeps the library's workflow files (#437 review round 2)
- Lint: baseline the Queue pool count's toggle so main passes check:clickables
- WIP B11: the words-unknown rule and the animate step's refusal
- Runs and page: a missing user workflow is said on the take and counted in What it did; run clip tests (#437 review)
- Gallery redos record the engine they were sent to; their pictures upload there (#436 review)
- Play tools on ComfyUI: the Gallery records and polls on the tool's engine; Refine too; the decided notes (#436 review)
- Runs: a custom workflow is read from the run's own settings and files (audit B5)
- Film, Short, Outfit and Story render on ComfyUI on the page as on the server: one rule (audit B12)
- Run checks: the run's first look at a clip (drift) asks through the helper too (#433 review)
- Run checks with a hosted LLM picked ask the server's LLM (audit B7)
- Sync retry: keep what the page wrote since the first failed try (#432 review)
- Sync: retry a failed startup pull, backing off (#411 part 1)
- Locations read first by every reader: take labels, the lock, Story, the Cast page (#431 review)
- Locations: an owner, kind, rooms and room photos, read first (Cast item 4, no data)
- Diffusers: a page gone during the add-on start-up queues nothing (#356)
- Collab: the stream's presence beat handles an unreadable room (#358)
- Places parity: pin today's output of every place path (Cast item 4, tests only)
- Make it 30 s: a last frame the vision model couldn't look at is said, with why (#417)
- Cast list: show the second of two writes in the same millisecond
- Make it 30 s: plain reasons, and the fallback line says only the added parts are LTX-2.5 (#420 review)
- Make it 30 s: keyframeUncheckedLine keeps its own comment (#421 review)
- Make it 30 s: a voice clip's own words heard outside the line are wrong (#275)
- Make it 30 s e2e: the LTX-2.5 fallback is said (#389)
- Free VRAM after Max on runs: one resolved host; "not the configured ComfyUI" (#415 review 2)
- Cast: Character bible status lines; the tabs wrap on a phone (#407 review)
- Free VRAM after Max on runs: only an idle ComfyUI, only for whole-queue accounts; counted (#415 review)
- Make it 30 s: every note numbers the parts one way, the first new part as part 1 (#392)
- Make it 30 s: a missing first-clip graph says it used LTX-2.5; an unreadable history fails with why (#389)
- Script: a scene with no heading is "Scene N", not "Beat N"
- VRAM guard on runs: read through checkComfyUiHealth; say the drop on the take (#414 review)
- Short pilot review: Open Outfit is a link, Render is a picker, no sticky hover on phones (#403 review)
- Short plan bar: − and + wrap together
- Short plan bar: the Stills count wraps, so − / + stay on screen on a phone
- e2e: the phone Playful toggle is a switch too (aria-checked)
- e2e (Short pilot): Playful is a switch (aria-checked); pickers checked in the open setup; the greyed tap is forced
- e2e: Back to the beat asks first now; the Animate sheet test answers it (#399)
- Tray: focus back into an open modal through a listener, not a clickable div (#399)
- Tray off an open sheet's footer; command palette portalled above it (#399 review)
- System tray above open sheets, so a notice's Undo can be clicked (#399)
- Short: your saved pose pack wins a tie with a built-in, so Remove pack shows; end-pose Undo by its keys (#399)
- Clickable rule, Short pilot: every Short control on its rule line; Short is strict
- Short loss steps: say when Undo puts nothing back; set-aside guard as a tested helper (#399)
- Short loss steps: review changes (#399)
- Short: steps that lose work ask first, or act with Undo
- H3 voice note: settled wording; no note for a sound-only line; conversation parsed as config.ts does (#413 review)
- Plate and look: review changes (#409)
- Runs: Free VRAM after Max frees ComfyUI after a Max take or clip (audit B9)
- Runs: the VRAM guard reads the run's card (audit B1)
- Sync: a page has pulled only once its deletion-list pull succeeded (#410 review)
- Sync: tests for a page whose deletion-list pull failed (#410 review)
- Runs: another start keeps the earlier start's still prompts (audit A6)
- Talking clips: say when the kept voice was dropped for want of H3's reference nodes (#393)
- Plate and look: the glossary names on screen
- Cast: the Bible tab is the Character bible (glossary name)
- Sync: a page pushes nothing until it has pulled (#402)
- Sync: tests for pushes made before a page has pulled (#402)
- Interrupt pool: an old ComfyUI's untargeted stop is the admin's; breakdown in the strip's flow; own legend (#406 review)
- Interrupt queue with several ComfyUIs: stop the job where it renders; pick when two render (Fixes #369)
- e2e: find the template's × by its name, so the run on main fails at the missing notice (#404)
- e2e: Back to the beat asks first now; the Animate sheet test answers it (#399)
- Tray: focus back into an open modal through a listener, not a clickable div (#399)
- Tray off an open sheet's footer; command palette portalled above it (#399 review)
- System tray above open sheets, so a notice's Undo can be clicked (#399)
- Short: your saved pose pack wins a tie with a built-in, so Remove pack shows; end-pose Undo by its keys (#399)
- Short templates: Undo stamps the template after its deletion, so sync keeps it (#404 review)
- Short templates: × deletes with an Undo that names the template (asks with notices off)
- Extend restore note: one skipped join is "That start frame", "the join" (#380 review)
- Short loss steps: say when Undo puts nothing back; set-aside guard as a tested helper (#399)
- Short loss steps: review changes (#399)
- Film: Plan the short is outlined while the first plate is made (#398 review)
- Short: steps that lose work ask first, or act with Undo
- Extend restore note: the owner's next steps, with Get models as a link (#380)
- Film: one solid main action (UI brief item 4, Film page)
- Extend restore note: size first, count the joins, own keys only (#380 review)
- Extend: say when a start frame between parts isn't restored, and why (#373)

## [v4.44.0] - 2026-12-16

- Delivery label: only when ComfyUI has H3's reference model (#388 review)
- Gallery: the server doesn't bring back an entry it has deleted
- Clickables: Escape closes a reason tip however it opened; failure fallback uses the app's wording (#397)
- Clickable rule piece 1: review changes (#397)
- Reset fix: list the two device keys; check the pull-first mark clears (#400 review)
- Unit tests: each run's temp folders go in one folder, removed when the run ends
- Interrupt queue: the owner's wording — progress lost, what a run does, what carries on (refs #368)
- Clickable rule, piece 1: one shared look per rule line, and a drift check
- Reset local data: the next start takes the server's copy first
- Print: a picture made in the page (data:, blob:) is held, not trusted (#395 review)
- Wardrobe e2e: two kitchen Shots, so Day 1 keeps its kit by today's rule
- Script: a read-only Wardrobe panel; scripts keep a stored wardrobe plan through
- Glossary: settle the owner-accepted names; Play checks is Checks (App-wide 6)
- Reset local data clears only this browser
- CI: every browser-storage key is listed with its class
- Day clips: the line's delivery as a label in the H3 prompt when the voice engine is off (#281)
- Cast page wording guard: the whole Cast page, any case (#385 review)
- Cast line pronoun: the picked sex first; non-binary is "their" (#384 review)
- Cast: the Clear description dialog says Character bible
- Cast line: the lead's own pronoun for the relationship
- Scene run: a pair with a failed take and a withheld one pauses there (#382 review)
- Scene run: a take or cut stopped in ComfyUI is never rendered again at once (2026-12-15)
- Starter film resets the mood to Everyday (#379 review)
- Starter film keeps the board's switches (#365 follow-up)

## [v4.43.0] - 2026-12-16

- Voice-read notes: owner's wording B (#281)
- Hearing: tests for transcribeInComfy and a Make longer part with a stuck Whisper; chant pinned (#376 review)
- Hearing: a Whisper stuck on one word is 'couldn't hear', not the clip's words (#376)
- Keep the closing fade; raise only the sigh, never over its own line (#328)
- review(#311): decide the sound-only part in its Make longer caller, not the shared anchor
- fix(clip): no voice recording for a sound-only line in a one-speaker Make longer part (#302)
- Raise a sound-only line that shares its clip with a spoken line (#307)

## [v4.42.0] - 2026-12-15

- Cast description: narrower fixed-look rule; Clear only with a picture (#374 review)
- Cast: Clear description for one no trait made; rewrites take only a traits-built look as fixed
- Voice read: pass the engine's own reason through once, wrap only bare errors (#366 review)
- Voice read: say the engine failed when it ran and failed, not 'not running' (#366)
- Extend: the SeedVR2 restore check reads ComfyUI with a time limit (#367)
- Cast bible: no repeated built-in bible, no copy left in Short after Clear, last mood-board pin unpins
- Queue: Interrupt queue asks first, naming what runs
- Fix an area, pool, Phantom: an unanswered read is never "missing" or idle (#294 review)
- Starter film: edited moments ask too; plainer wording; one question at a time
- Talking clips: the voice note's comment says whose voice as voiceOf picks it (#281 review)
- Talking clips: a voice read that fails or returns nothing is said, not dropped (#281)
- ComfyUI reads: run paths wait 15 s; a read that fails is "couldn't check" (#294)
- Starter film: ask before it replaces a Short or a mood board
- e2e: route.fetch reads in page.route handlers retry once on a reset (#75)

## [v4.41.0] - 2026-12-15

- Shots: record which mood fields were set by hand on the Shot page (mood step 3a)

## [v4.40.0] - 2026-12-15

- Gallery notes: wrap long tokens; phone Checks link and held-picture e2e
- Collab stream: clean up when the page is gone or the room can't be read
- Gallery: show a picture's queue notes in the lightbox and on the phone (#336)
- Stop the last two page waits when the page goes (#142)
- Collab: a page re-rendering isn't a local draft edit (#350)
- Unit tests: say so when tests are collected by walking folders, not from git
- Unit tests: run every test file in the repository, and fail on one left out
- Tests record the owners the app now records; a review link asks the held list first
- Review links: a held film is refused before the kept-copy check, as before; Luma extend test records its job
- Refuse a film that can't be read before sharing it; keep a review link's answer a minute
- test: files no one could be traced to, on each way out of the app
- Holds on files no one could be traced to reach what was made from them
- Files no one could be traced to wait for their picture check before they leave

## [v4.39.0] - 2026-12-15

- test: Gallery copies of Diffusers outputs use Diffusers' own file names
- Engine files: Luma extend, same-name files and Gallery copies
- Engine files are served to the account that made them
- Voice files: plain names only; a server Short run's voices too
- Voice files: used only by the account that made them

## [v4.38.0] - 2026-12-15

- object-info cache: say what the any-address read is used for
- Cast edits: count Qwen-Image 2.1 Turbo as installed when it is
- Move the object-info fix to its own PR (#349); the notices guard is only a guard
- ComfyUI: a failed forced refresh no longer keeps the old model lists
- Retry last failed: a retry that throws says so
- Retry last failed: say when a held press expired; overlapping presses retry once
- Retry last failed: a press before the tray listens is kept, not lost
- Shot page: an adult Shot's row says "still checking" until Adult's answer is in
- e2e(short): the moments-first layout test leaves the files check unanswered
- Shot page: an adult Shot with Adult off says it won't render; one People rule
- Shot page: each Shot's own mood in the run list, none with no Shot open
- e2e(short): the moments-first layout test reads no server notices
- ci: balance the e2e shards by measured spec times; a failed forced inventory read keeps nothing stale
- ci: split the e2e job across four parallel shards

## [v4.37.0] - 2026-12-15

- Header status e2e: send the tray notice again until the tray listens
- A new Shot's Mood is its script's alone, not its Short's (review)
- New Shots take their mood from the script or Short, never the open Shot
- File reader: compare ComfyUI addresses as the app does; settle only jobs recorded there
- File reader: only jobs on the same ComfyUI count as rendering; gone ones settle
- Scene runs: a take the run stopped waiting for isn't settled
- Scene runs: settle failed jobs for the file reader; withheld card state
- Scene runs: every take is held and filed only after its checks
- Status: a held press is dropped on a new page; the panel tests can't skip
- Status: the jobs panel opens only where it can show (one rule)
- Compact status: the Queue when the jobs panel has nothing to show
- Film header at phone width: the compact form, no ▾ (owner C); names
- Phone view: Desk stays on screen while the status is the dot alone
- Status line: phone problems in words, names never one word and "…"
- e2e: the Film header at 390 in all 12 states, checked up and down too
- Status line: whole pieces drop in the owner's order, never a word cut (#286 1B 2B 3B)
- Status line: owner's 4C at 1024 and 3A in Studio and the phone view (WIP, not pushed)
- Header status: Castcut's server not answering stays whole beside a render
- Header status e2e: a problem is whole when its text fits its box (scrollWidth rounds up)
- Header status e2e: nothing in the header overlaps, a problem shows whole (1280, 1440; 1024 pending)
- Header status e2e: ask for the app's offline notice (e2e builds hide it unless a test does)
- Header status: a count is never cut at 1024 and 1280; offline opens the Queue's offline notice
- Header status: keep where the film is (Film item 3) under the name, beside the line
- Header status: full width at 1440 (xl), shorter phone words when the server doesn't answer
- Header status: the tab row stays still while the line's words change
- Header status: tighter phone padding so "2 waiting" shows whole beside Continue and More
- Header status: review changes
- Header status: one spoken line at every width; phone parts drop whole
- Header: one status line (ComfyUI, what runs, how many wait) that opens the Queue

## [v4.36.0] - 2026-12-14

- test: a pair's take that can't be let go is said in What it did
- Two takes on Scene runs: hold, redo line and take limit details
- Scene runs make and check both takes (Two takes)

## [v4.35.0] - 2026-12-14

- fix(notes): the Checks link never goes dead, keeps the page's params, and spares a run in this tab
- feat(notes): a note's setting paths are links that open the setting
- fix(notes): build setting paths from the labels the menus show
- fix(queue): Fibo per-pose note checks the still as Fibo does; plainer wording; hooks test runs
- fix(queue): Fibo's per-pose note says what turning the switch off does; roles capped and kept through a reorder
- fix(queue): notes name the picture by what it is, in the owner's words, with the next step
- test(queue): a handed-off still that Diffusers turns down: notes are the hand-off once, then ComfyUI's limit
- fix(queue): #321 review — no-sampler reason first, page leg of the parity test through the page's own runtime path
- fix(queue): #321 review — test from the stored setting, real reason in the Rapid note
- fix(queue): a take's own "Pick the best engine per pose" reaches the queue on page and server

## [v4.34.0] - 2026-12-14

- Scene runs make one take per still for now (Two takes)
- LLM: a hosted provider uses only its own settings
- fix(queue): Diffusers left-out notes, ComfyUI fallback recaps, pictures named by number
- fix(queue): edit encoder notes reach every route, say where the limit came from, in plain words
- fix(recipes): a queue step also needs comfyui-api (#134)
- fix(recipes): queue step runs on the server (#134)
- test film: time the pose read per take, look past 2 s (#121)
- e2e: the sign-in set's remaining writes go through apiPost (#75)
- Eight more routes stop their work when the page goes away (#142)
- search: skip hidden Gallery entries
- fix(adult-check): one background try at a time; an answer handed out once
- fix(server-run): a withheld still is filed with its prompt and model (#326)
- fix(adult-check): the server retries a vision check that couldn't run (#276)
- e2e: a write after a pause goes out on a fresh connection (#75, option A)
- test(e2e): read the run's Gallery entries from IndexedDB (#318)
- fix(server-run): a failed still is filed with its prompt and model (#318)
- fix(cut-queue): show the sound-only raise note on finished queued renders (#313)
- test(e2e): 2.1 room-photo check accepts the pack's cfg-1 encode (image_5)
- fix(queue): read the edit encoder's picture limit from ComfyUI; say what the cap took off
- fix(queue): send an edit encoder only the picture inputs it declares (#317)
- Storage clear: test that the operator token alone may not clear (owner: admin only)
- Settings → Storage: clear rebuildable caches (App-wide 3, PR 2)
- e2e: the Storage spec's second account gets a random throwaway sign-in
- Settings → Storage: a read-only page of where the disk went

## [v4.33.0] - 2026-12-13

- e2e(play): reset from the static manifest, not /api/health
- e2e(play): the first-film funnel's "not saved" reset holds (main flake)
- Short: stills first — Quick stills for the rest stays solid until every shot has a still
- fix(sound-line): cap the raise at +10 dB; guide says the monitor is a close preview
- fix(cut): say when the server has no ffmpeg to raise sound-only lines
- e2e(play): the first-film funnel checks Cut counts its kept film (#289)
- fix(film): a step card with no picture shows its icon, not an empty grey box (#295)
- fix(cut): monitor raise matches the film's gain; say when it can't raise
- chore(lint): public-env check treats a parameter defaulting to process.env as an alias; header names what it misses (#297 review)
- fix(env): read NEXT_PUBLIC_ variables literally so Next builds them into the page (#297)
- Sound-only lines sit just under the spoken lines, in the film and Cut's monitor
- fix(cut): a film Cut keeps on the Cast counts as Save to Cast (#289)
- ci(release): latest=false flavor, X.Y tag per minor line, verify counts as a try
- ci(release): make the macOS .dmg with hdiutil; desktop-only reruns; :latest only for the newest tag
- Story: remove "Same look, new short"
- Short row: title reads "Script: <name> · the board and its shots stay in step"
- Jobs chip: test two presses before the tray loads (opens once, from the last press)
- Jobs chip: a press before the tray has loaded opens the panel, not nothing
- e2e: at the end of a story, check Story options is closed before the end line
- Story: Escape closes the menu from its button; matching end-line actions
- Story: Story options as a compact menu; an end line instead of opening it
- Short row A: phone menu text at the content edge; play-campaign waits on the title
- Short row A: a title line, one split Render button, and "Short options"
- Story: keep the picture's size with Story options open; one Start over
- Story: slim the pinned panel; Story options; picture whole above it

## [v4.32.1] - 2026-12-13

- fix(sound-line): a sigh heard as "Uh..." is a sigh; "Ugh." is not
- Story: remove the unreachable Save to Cast, Open on Cast and Open in Gallery
- Test: a sound-only clip made longer replays as the plain H3 graph, no voice (#280)
- H3 sound-only lines: second voice measured, 0 of 12 leaked (#280)
- H3: a line made only of sounds goes with no voice recording (#280, owner's choice A)
- Adult Short: raise-only live update, a 'checking' line while Start waits, the e2e in CI
- Duo still count throws on an unanswered node lookup; "couldn't check …: why"
- ComfyUI node lookups: never cache a timeout as "no node" (#294, part 1)
- Adult Short: never refused because the page hadn't read Adult yet
- docs: retake the Short, Film and phone screenshots from main
- Two or more "ha"s are a laugh, not a sigh
- Story: remove the dead Share cut button
- A hum heard as "Um", a sigh heard as "Ha!" are the line's sound
- Test film runner: retry only timeouts, not a dropped connection to the app
- Test film runner: retry a timed-out ComfyUI idle read up to 3 times, 30 s apart
- Sound line review: say why on the flag; room tone only under -30 dB
- Story: remove its dead first-cut card and its own cut path
- A sound-only line is heard by its level, then by Whisper (owner "B")
- Silence is not said for any sound line; "Huh?" is a spoken line
- A sound line heard as its sound is right (#114)
- Delete rule review: "as it is now" wording, Undo key leaves text fields alone
- Delete rule, first page: Cut's render queue asks before deleting files
- Test film: the export waits for the adult check; "Cut anyway" is recorded
- Avoided tokens: closing the import question no longer replaces your list
- one-main-action spec: don't let the files check decide Short's pick
- One main action on Short (desk and phone), plus browser tests for busy states
- e2e: steps row — count the cards by their ids; read the film line beside the page
- Film steps row: narrow the step id for the Steps section's click handler
- Film steps row: re-read the film's script once the browser's store has loaded
- Film: the steps are a list on the phone (Film item 3, PR 3)
- Film: the steps row's cards say what they made (Film item 3, PR 2)
- Film steps row: keep the Short's readers typed for the new step ids
- wip: PR 2 cards (to be squashed)
- Film: the steps row follows the film — step machine (Film item 3, PR 1)

## [v4.32.0] - 2026-12-12

- Server file reads, job controls and Collab follow the access rule
- H3: short picture labels (owner's choice B); a clip or part not heard is never passed (#240)
- A take that has landed is never marked rendering again
- Face check: read Cast pictures where they are; a match that didn't run says "face not checked"
- docs: retake the README screenshots with the caption colours (#260)
- H3: no picture descriptions in the prompt; a line never said, or a clip not heard, is never passed
- One main action per screen: Cut; retake README pictures
- Short: the moments come first — fold the setup into one line
- scene-real-render dock phase: reach Story through More on a phone
- Phone nav: five tabs with icons + More; tablets keep all seven
- A plate at Day's shared address isn't taken for the same picture by its address alone
- One main action per screen: Shot, Story, Outfit
- A plate is cut out only when its picture isn't the original; a Shot on the same picture keeps the real cut-out (#264)
- Test: a Shot with no plate records the page's cut-out on its next save, without a clash
- A Shot with no plate of its own keeps the page's plate; the runner fails when nothing rendered
- e2e: Story next-hand test's stand-in answers the facts request
- fix(css): warning text uses the real warning colour
- fix(css): two tokens to 4.5:1 now that type-* utilities take effect
- By film: one data hook and shared tile components for phone and desk
- Cut: the monitor's default height keeps a floor of about 220 px
- fix(ui): error captions use --tint-danger-text, the colour that exists
- Contrast: darker greys, solid notices in dark, keyboard phase strip, CI check
- Cut: one Sound lane by default, a divider for the monitor's height, ~300 px monitor at 1440x900
- fix(css): put the .type-* classes in @layer components so utilities win
- Take the size limit from main (the raise is its own PR, #259)
- Size budget: 3520 → 3560 KB
- Build: keep more small shared chunks shared (bundle size back under limit)
- Cut: fit the filmstrip and its first lanes on a 1440x900 screen
- By film (desk): read the filtered list with stacks not applied
- e2e: the phone stacks test counts tiles, not the Not used anywhere toggle
- Cut: picked-shot actions as one toolbar, greyed actions say why
- Cut: monitor on a dark surround, full-width scrub bar with shot marks
- Cut: tabs on one row, a shorter timeline, and a Filmstrip | List toggle
- Bars at the bottom: measured room for focus and notices; Story's picture fits above its picker
- Size budget: 3500 → 3520 KB for the By film desk view
- Story: the hand says so when the story facts couldn't be updated
- Gallery stacks: compare-clips e2e shows its two Shot takes in Flat
- Story: a facts section kept with the story, written once per pick
- Story: word checks, an extra try for short hands, two built-in cards replaced
- Story: directions stay in the writer's instructions, no card label; five rules
- Start on a Scene run: the stopped-cut-out message says where Cut out background is (Setup on Scene or Script)
- Start on a Scene run: a cut-out that stopped says to turn Cut out background off and on
- Start on a Scene run: failing tests — a cut-out that stopped says what works, not "Start tries again"
- Start on a Scene run: a run cancelled, paused or replaced while Start waits for the cut-out is not sent
- Story: the card label uses the shared near-the-end rule
- Cut-out source: the subfolder rule for ComfyUI views only; another engine's picture gets no ComfyUI fallback
- Start on a Scene run waits for the plate's cut-out (2 min), else sends nothing
- Start on a Scene run: failing tests — it sends the run while the plate's cut-out is pending
- Make it 30 s: polls see the live job; each part's hearing is logged (#240)
- Cut-out source: test that a gone subfolder file fails closed, never loading the root's picture
- Cut-out source: never a same-named file at the root for a file in a subfolder
- Test runner: save a pair still only when its download worked
- Test runner: send the API token on its own calls to the app
- Gallery By film, part 3: the desk view
- Gallery By film, part 2: the phone view
- Story → script, the pure part (Story brief item 1, PR 1)
- Gallery stacks: take-marks e2e opens the Shot's stack before checking the other take; a closed stack's top keeps its Kept mark
- Gallery By film, part 1: the film tree, the take index and scriptsOfFilm
- CI compares the golden take requests, page against server (#180)
- Piece cache test: recut a shot's line, not its picture (fails under ffmpeg 9.1)
- CI: reserve the test server's port so outgoing connections can't take it (#109)
- Story: each card in a mid-story hand gets its own direction (work in progress)
- Compare clips: keys work wherever focus is in the Compare dialog
- Refs #215: e2e — Animate the kept takes after a run the server rendered makes the clips
- Refs #215: the run bundle carries its start; the server resumes only the same start
- Film: "Guide me through the steps" setting (Film brief item 5)
- Film page What next: the shared hook is Play-owned
- Show both people's dressed plates before a two-person run (Outfit brief item 6)
- Item 5 PR 4: the pose gold set as a reviewed set; the test film report says how far to trust each check
- Film page: "What next" replaces "Waiting for you" (Film item 2)
- Recipes: page/server parity test; CLI and docs name the token
- docs: fix the clip wording in the expression sheet note
- Prompt recipes run lint, fix and compact on the server
- #222: count a clip re-rendered at the same url by its new job; name the Shots that came up short
- docs: say no render uses the expression sheet yet
- Test runner: epanimate counts the clips it made from the Shots, not log lines
- Test film: wait for the page to poll the run's takes before moving on
- Gallery: at Film level, experiment tools are hidden unless 'Show experiment tools' is on
- e2e: a removed render waits for the where-used check's question before it goes
- Gallery stacks: files hidden in a closed stack leave the selection whatever hid them; a parent loop stacks as one
- Gallery where-used: an incomplete answer lists nothing as unused; films left out; no silent removal when the check fails; sign-in route test (review of #225)
- Gallery stacks: keep the Stacks/Flat key in localStorage (list it with the raw keys)
- Compare clips: keys work on open, touch-sized take buttons on the phone
- Phone Gallery: Not used anywhere says what it shows, then that it may be behind
- #217: the note names both shots in full and promises nothing
- Animate the previews: say when a continuous take's preview starts on its own still
- #215: save another start's state at Start, before anything is fetched
- stopIfPageGone throws #150's RequestAbandonedError; a test for narration's ffmpeg step
- #215: another start keeps the earlier one's re-check; a re-check pass never writes back an old run
- Docs: Gallery guide (where a file is used) and the features list
- Gallery: compare clips in sync (Gallery item 6)
- Gallery stacks: docs (features, Film guide, phone, glossary) and e2e fixes (Manage for select-all, phone tiles)
- Gallery: where a file is used — Not used anywhere, where it's used, and a warning before removing a used file (Gallery item 3)
- Gallery: stacks — a Shot's takes and a picture's versions in one stack each (Gallery item 4)
- Animate the kept takes / the previews after a server run: start the new run, not the old one
- Abandoned requests stop their ffmpeg runs and remove their temp files (#142, part 3)
- Test film doc: the real-render skill as a path, not a link (mkdocs --strict)
- e2e: open the jobs panel from the phone badge when only a download is going
- Test film report: measures, comparison with the accepted run, and the release doc
- Queue page: "On the server" with what ended in the last day (job status PR 4)
- Test film: fixed script, shot list and made-up Cast, a testfilm phase and a login step
- Film: one name per page — Cut, Phone view, Film Director
- Jobs panel: "On the server" lists the server's live jobs (job status PR 3)
- Use the glossary's chosen names in the app's text (App-wide 6, rows 3, 5, 7, 9)
- Gallery: rating a film take starts none of the prompt tools' steps, unless a setting lets it
- Film dock: seven tabs stay on one row once Story unlocks
- Gallery take marks: Keep is by hand, a handed run counts as busy, unreadable Shots are said
- Gallery: a film take's Kept, Rejected, note and Looks wrong on its card and lightbox; Keep, Reject and the note write its Shot
- Jobs chip and tray: one shared poller counts the server's jobs
- Scene run: keep checking ComfyUI's models until Fibo 2.0 is there, and say when they can't be read
- A Short run plans covered moments around the cuts kept too (#112)
- Only new cuts follow #112's rule; plan around the cuts kept
- Shots already cut keep their cut under #112's rule (owner: leave them)
- e2e: the partner's close line first, so it fails without #112's rule
- The partner's close line is cut as their close-up (#112)
- A clip with no line is no longer sent someone's quoted line (#114) (#195)
- Add a test-only seed setting for every server render path
- Gallery: a film take kept, approved or rated 4★+ stays; Gallery ratings reach the take
- Pose: remove the unreachable legacy guide drawing (#121)
- Pose: snapshot the guided prompts and drawn guide per engine (#121)
- Add a glossary of the chosen names and fix the docs to use them
- A partner's line cuts the partner's voice clip, not the lead's (issue #114)
- Docs re-run deploys the build's own upload; ffmpeg digest in one place (#109)
- CI keeps its downloads between runs; Docs deploys stop clashing (#109)
- Docs: LM Studio needs Serve on Local Network for Docker or another machine
- e2e: the two local-only failures are dev-server timing; run local e2e on a build
- Golden take requests: a test seed for the take's own draws
- Prompt recipes run in the page, and a failed step says so
- Storage chip: first render matches the server's (no hydration mismatch)
- e2e: Heal & ready waits for the button to hydrate before clicking (#166)
- A film is released in the same Gallery push as its clip
- Film assemble job uses the data folder it started with
- e2e jobs-status: the second account's password made at run time
- Story hand note: no silent path left; a failed next hand clears and says the scene was kept
- Story: every hand says its built-in cards, not just a re-roll
- e2e: golden take recording waits for the still, not only the dress plate
- Story card count: test six written with three dropped; reason names turned-down scenes too
- Longer clips say which Cast pictures they were made without
- Story rolls count built-in cards from the hand, not from what the writer wrote
- GET /api/jobs: the server's long jobs as fixed-shape summaries
- Test: abandoned-call slot check waits instead of timing wall clock
- ComfyUI routes use #146's request-abort helper; request-abandoned.ts goes
- Scene run: a second Start while one is on its way is ignored
- Trainer address hint names the real Settings section
- Test: an abandoned adult check leaves the picture held
- Three more inline LLM routes stop when the caller goes away
- Review fixes: interrupt only where ComfyUI honours prompt_id; keep scene-master holds
- stopsWithPage: background work inside a wrapped route must use detachedFromPage
- Abandoned requests stop their ComfyUI work (#142, part 2)
- Abandoned requests release the LLM: inline LLM routes stop when the page goes away
- Heard check: filler words, a long hum and a short lead-in on a partner line no longer count as wrong words

## [v4.31.0] - 2026-12-10

- Read jobs through one access rule; Queue lists match the Gallery

## [v4.30.0] - 2026-12-10

- Tests: let film encodes finish before removing the data folder
- Talking clip parts name the clothes picture they are sent
- Tighten server job handling

## [v4.29.0] - 2026-12-10

- Upload kinds: one shared test helper, hash letters not read as words
- Server-run stills send each picture under the name the take gave it

## [v4.28.0] - 2026-12-10

- e2e: account B's control picture is one B sent (owner rule)
- Roadmap: MCP API, planned after the server-side adult-check record
- CI: the e2e connection log is on when the variable is unset
- e2e: start a run with one click once the Start button is hydrated
- An untraced file the picture check can't read goes to the adult gate
- Owner back-fill: a failure is tried again on the next start; unread rows are counted
- Migration 10 dry run: counts only, on a copy only
- Owner rule: a test for each gated route
- CI runs the three merge-condition tests with sign-in on
- A clip job's ComfyUI work is the user whose request started it
- A clip whose still was withheld fails with why; an unreadable still mark holds the clip
- CI runs the owner-rule spec with sign-in on
- Server clips filed in the Gallery carry their adult verdict and follow their still
- e2e specs name the stand-in ComfyUI, never 8188
- e2e connection log: page events beside the browser's resets (#75)
- e2e reads survive one dropped keep-alive connection; connection log labels resets
- ComfyUI files are served only to the user they can be traced to
- A shot with no line that talks on every try shows its still; server clips leave the same record as page clips
- Master cuts are the run's keeps; place-only shots record what they were made from
- A shot cut from a master records its master take and is marked when either changes

## [v4.27.0] - 2026-12-09

- Server fetches, Cancel, LoRA install and picture caching tightened
- Remove the temporary Day to Cut repeat workflow
- e2e: the Short's script is picked by its checkbox, not its coverage line
- TEMPORARY: run the Day to Cut tests five times with sign-in on
- e2e: Day hands off to Cut in one state for certain

## [v4.26.0] - 2026-12-09

- Stitched films keep their clip list
- e2e: say what CI shares — one data folder across a job's steps, not one per job
- e2e: a fresh data folder for each local run

## [v4.25.0] - 2026-12-09

- Adult check record and picture check setting: strict reads, fail-closed handling
- Picture check: a clip whose check couldn't finish says so
- Dev scripts refuse the live app and the live data folder
- Picture check: page and server clips end alike
- Engine view routes give the same file verdict as the ComfyUI view
- Every new clip gets its own picture check
- Cloud parent clips are given by address and read with the held check
- Re-fetch never overwrites a kept-aside file; say what is session-only
- Cloud inputs from this app go through the held check
- Model integrity check for the picture classifier; Heal & ready shows its status

## [v4.24.0] - 2026-12-09

- Queue export: log a server warning for each export a refused folder skips
- The LoRA trainer command and script come only from the server's settings
- A refused engine address says it was never contacted, and how to save it
- picture-arrival finds each upload by its name, not its place
- e2e: an unconfigured ComfyUI address is explained in the page
- The server talks only to engine addresses it is configured with

## [v4.23.0] - 2026-12-08

- The adult check uses only the server's LLM; held pictures never go to a provider picked in the page

## [v4.22.0] - 2026-12-08

- Server-run clips and films go through the adult gate
- /api/recipes/run refuses plainly: the recipe steps are browser code (#134)
- Server runs make their talking clips again; a clip that fails is never silent

## [v4.21.0] - 2026-12-08

- A server run renders each shot from the current Scene and animates the take you kept

## [v4.20.0] - 2026-12-08

- Stale takes: a line the app cleared marks nothing; a take you kept stays kept
- Takes record what they were made from; a take made before the shot changed is marked
- CI can be started by hand

## [v4.19.0] - 2026-12-08

- Scene revisions, step 4: What it did says when your kept take has no clip
- Scene revisions, step 4: your name, kept take, notes and the side you set stay during a run
- Scene revisions, step 4: a server run no longer puts back a line you edited

## [v4.18.0] - 2026-12-07

- Scene revisions, steps 2 and 3: a stale copy is dropped, a clash is kept for you to choose

## [v4.17.0] - 2026-12-07

- Scene revisions, step 1: every save raises a Scene's revision

## [v4.16.0] - 2026-12-07

- Re-run CI after the GitHub Actions outage
- Models pinned to a commit; CI caches the test model; a network failure is a visible skip

## [v4.15.0] - 2026-12-07

- Dev dependencies: cross-spawn 7.1.2, ws 7.5.14, minimatch 11.0.10
- Ready to cut: e2e for both voice lists and the banner; say why a voice can't be auditioned
- Voices: wait before the run only when it makes talking clips
- Early base voices in every episode run, heard before it starts
- Ready to cut: the server reads the episode's lines ahead

## [v4.14.0] - 2026-12-07

- Opening a Scene never changes its line
- Docs: a new README and Pages home page, and Script's own guide

## [v4.13.0] - 2026-12-07

- Out of memory: unload only the run's model; name the others if it fails again
- End of a run: unload only the model the run loaded
- Re-check after the run: the end line always shows; checks-off goes down
- Unchecked takes, part 3: the missed checks run again after the run

## [v4.12.0] - 2026-12-07

- Runs keep the LLM loaded; an out-of-memory take is retried once

## [v4.11.0] - 2026-12-07

- e2e: stand-in services on ports below the outgoing-connection range
- Picture check: Restore keeps its mark; holds never stuck
- Adult check: imports checked in the background, ordered by the picture check
- Adult check: a local nudity classifier as a second trigger

## [v4.10.0] - 2026-12-07

- Heal & ready: warn when ComfyUI is reachable from other machines
- Adult check: marks tied to the picture's content; the file readers judge per user
- Adult check: legacy unchecked kept copies refused; older takes of a held picture hidden
- Adult check: a held take can't leave the app; what's made from it keeps its mark
- Adult check: decided by what the picture is, on every path
- Unchecked takes, part 2: Make longer keyframes, the shoe check, checks off
- Take checks that couldn't run say so: unchecked, with why
- Short: an edit's re-plan by the rules is said, with Plan with the LLM
- Adult check: a still it can't check is withheld, never shown unchecked
- List the held-back tags key with the raw localStorage writers
- Runs: line delivery written before the first take; gallery tags after the run ends
- Outline: say when it comes back longer than asked, with Write it again
- Outline: numbered scenes, so a 40-scene episode keeps its ending
- LLM steps wait for a free slot instead of falling back as busy at once
- e2e: read the last gallery check on a new connection (#75)
- Real-render harness: wait for Draft with the LLM, and log why a draft fell back
- No silent fallbacks: Story's rolls say when the cards are built in, and why
- No silent fallbacks: the writer says where the LLM gave up, and why
- No silent fallbacks: the autopilot says where the LLM gave up, and why
- Autopilot: choosable when writing starts; the writer hands on when written
- Autopilot: the steps before the run on the server, with a review point
- Narration lines: the server reads the lines a cut needs
- Narration lines: kept on the server, asked there first
- Writer: a new short or next episode opens on its own idea, not the last draft
- Docs: install and update a source install with npm ci
- Writer: the screenplay written by the server, so the page can close

## [v4.9.0] - 2026-12-05

- "Done" notices come from the server
- A Cut film that finished with the page closed is kept on its Cast
- Server jobs survive a restart: clip, Make longer and film jobs recorded

## [v4.8.0] - 2026-12-05

- Uploads: every picture reaches the engines upright and in sRGB, its original kept
- Film colour: each input read once; a picture's colour profile applied
- e2e: the Luma paths in the sign-in specs, against a stand-in Luma
- Luma: lengths sent as asked (Luma's docs shown, not enforced); the adapter said to be untested live
- Luma: the Agents API (ray-3.2), the start frame sent as the picture itself

## [v4.7.2] - 2026-12-05

- e2e: Continue scene asks for the sharpest last frame (with its index)
- Joins on a frame: cut by its index, shown once, picture and sound in step

## [v4.7.1] - 2026-12-05

- Film: every hold in whole frames, so picture, sound and subtitles share one plan
- Film loudness: on target within 0.5 LU, the true peak under the ceiling
- Film: a picture laid over a shot keeps the shot's last frame; every kind of shot tested
- Film: a moving still keeps its last frame, so a long film's joins hold none
- CI: mask the e2e run's throwaway login and token in the logs
- CI: give the e2e steps NODE_OPTIONS directly (GitHub refuses it through GITHUB_ENV)
- CI: log every e2e connection to the test server, on both sides (#75)
- e2e: sign-in paths use fresh ids per attempt and give a run longer to start
- Repo: one more real Cast name replaced in tests, comments, the demo seed and CHANGELOG
- Sign-in: the main paths tested with sign-in on (and with PROMPT_API_TOKEN); kept media read as the user where it was missed

## [v4.7.0] - 2026-12-04

- Film colour: one standard, Rec. 709 limited and tagged, whatever the shots

## [v4.6.0] - 2026-12-04

- Test: the run-end note's localStorage key is listed with the raw keys
- Docs: CONTRIBUTING says how the local names list and the pre-push check work
- Repo: real Cast names cleaned from tests, comments, a fixture, CHANGELOG and the plan; the check catches escaped names and plurals
- Repo: the real-names list stays local — checked before each push; CI says it skipped
- Repo: a check for real Cast names in source, tests and pull requests; one comment cleaned
- Cut: match shots in a long film against the whole film, not each piece
- Storage: leave raw localStorage keys alone, so they stop resetting
- Outfit kits: a fabric table hides the mechanical crossings; the generators follow it
- Run on Script: e2e for to check / elsewhere / end on any page; a tray link keeps its own words
- The run lives on Script; every run renders on the server

## [v4.5.1] - 2026-12-04

- Server runs: kept pictures read from the store as the run's user (sign-in on)

## [v4.5.0] - 2026-12-04

- Cut: each shot is in a cut once — a loose shot isn't also its script's, an added scene isn't loose
- Cut: only a cut an earlier release saved plays as before; a new one plays as scripts
- Short: a slim parked board ahead of its short is filled from it before it is written in
- Short: a board waits for its short before it is written in, and goes in when the scripts land
- Short: parked boards ahead of their shorts are written in too, whichever page opens first
- Cut: cuts from before play what v4.4.0 played; scripts per Cast; kept shots never leave
- Cut: a film recorded in the browser says what it left out
- Script: "shot" lowercase in the new text, as #51 has it
- Isolate on white: a cut-out that can't be had no longer blocks every take
- e2e: the script store stub lists and returns archived scripts
- Script: archive in the app, restore, and a list of 24
- Script: what it will cost — masters marked, a time per scene, Fit to a time budget
- Script: a table read — the script played as sound, from any scene
- Script: edit a scene in place, or rewrite it to an instruction
- Script: read it through — running time and an editor's notes on the whole script
- e2e: the writer stubs answer the bible step
- Script: a story bible the writer reads before every scene
- Shot: a capital for the tool, lowercase for the shots you make
- Cut: scripts as sources — a shot is in an edit once, the animatic is how a script plays
- Docs: the writer is on Script, not Shot
- Shot: the Scene tool is called Shot in the interface
- Cut: scripts as sources — the pure model (choice, a script's shots, old keys read as today's)
- Scene: one run mode — every run renders on the server
- Scene: a short's moment opens as its own Scene, not a copy
- Scene: story state carried forward to a script's next shot, and flagged at the take
- Scene: the shots either side while a take is chosen
- Guide: a scene's screen direction
- e2e: a moment's side in its two-shots, swapped by hand
- Short: a scene's screen direction for shots rendered on their own
- e2e: Cover this moment's wide is covered too
- Guide: covered moments cut from their wide
- Masters: the detail pass reads Castcut's Qwen-Image 2.1 encoder too
- Short: a covered moment's shots always show her (never the empty place)
- Short: a covered moment's shots cut from its wide in Short's runs
- Short: Cover this moment plans a one-shot moment as two or three shots
- Short: a moment changed away from Short reaches its script, Short closed
- Short: when the board and its script both change a moment, the board's edit goes in
- Scripts: a short's never counts in the 12 or goes; none hidden on read
- Opening an episode again leaves the current short's script alone
- Short's templates are kept on the server, on every device
- Short and Script: their two big components split, no behaviour change
- Short: watch the animatic before animating; how long it takes; moments left as stills
- e2e: Sport's Write it; the Trim join test presses the start handle itself
- Server runs: patches the page catches up on in one go no longer undo each other
- Short: Write it gives a short a story shape; a note when it ends where it began; Sport writes
- Short: Render the short runs on the server; Short can be closed
- Server runs animate: an episode run's clips render on the server, heard and checked
- Runs: the clip's hear and drift redos shared (animate-kept.ts); clip engine pure
- Animate: the clip's build lifted out of the page into day-animate-run.ts
- Server runs: Auto-review, marks repair and Face finish, as on the page
- Short: say Short, not Day, in what people read
- Film: a long film's recut renders only the pieces that changed

## [v4.4.0] - 2026-12-02

- Cut: Trim leaves a continuous take's join where it is
- Cut: the render queue runs on the server, the page open or not
- Cut: J / K / L shuttle
- Cut: slip and roll trims on the timeline
- Cut: audition a shot's takes in place
- Cut: the room's keys, transport and selection in their own hooks
- Cut: the timecode text says 24 frames a second
- Release: the desktop build gets a 4 GB heap

## [v4.3.5] - 2026-12-02

- The clip watcher scans again for a clip that lands while it is busy
- Hearing a clip makes the film temp folder first
- The speech warning says "again, or something more": the sound can't tell
- Name by hair only without a kept voice; the listener is the partner's sex
- Talking clips are heard as they land, and a wrong one is flagged
- Two of the same sex in a Short clip: the speaker is named by hair
- Two-person adult stills: no false wall pose, and the body photo rule stays

## [v4.3.4] - 2026-12-01

- H3 talking clips say their line, not the voice sample or gibberish
- README: an About section, current wording and new screenshots
- Gallery: removing the last picture no longer leaves its card
- e2e: the Director tests wait for their upload
- Scene runs: pose and action misses don't choose the take
- Auto-review and Story: pose misses don't choose the take
- e2e: edits to stored tools start from the newest save
- Saves: an earlier save landing no longer hides a later one
- People count: someone she touches is in the picture
- Pose misses only advise: no redo, no say in Best of two
- Pose check: a seated toast isn't a miss when nothing asks for standing
- Pose bench: capture takes cameras and clothed couples for card cells
- Pose bench: the capture proxy can answer node lists from a saved one
- Pose bench: capture takes other settings for a card cell (--settings)
- Cross-chest stretch and reading: wording and drawing that hold up
- Pose check tests: fix a type error in the squat and jump test
- Pose check: ask about the stretch, the squat and the jump themselves
- Pose check: a seat facing the camera, a downward dog
- Pose check: ask what a drawn pose shows
- Pose guides: a picked pose keeps its seat; every stretch says its arms
- Pose guides: read sits when its words do; a stretch across the chest
- Pose check: a direction in the beat is not an action to ask about
- Pose check: use the planned posture where the target's skeleton is unsure
- Pose report card: Turbo's jump shot is right, so it stays on 2.1
- Pose bench: score each signal against the misses it is there to find
- Pose bench: the pose check with its vision step on the labelled stills
- Pose bench: measure today's pose check against the labelled stills

## [v4.3.3] - 2026-11-29

- e2e: gallery viewer tests keep to their own storage; the open picture stays
- A take chosen on the board stays chosen once it has a short
- Gallery viewer stays on its picture when the list changes
- Pose report card: check the moves to Edit 2511
- Pose report card: Rapid AIO re-run on the poses moved to it
- Pose report card: Edit 2511 re-run on the fixed app
- Plain Edit 2511 Day stills queue at full denoise
- Pose report card for today's engines (POSE_PLAN phase 1)
- Nude check skips locks; pose bench waits for each card cell's own still
- Pose bench: lying cells on the lawn, graphs by prompt id, review page
- Pose bench: a lone unmatched card cell takes the lone unmatched graph
- Pose bench: card_report.py — eye labels to the pose report card
- Pose bench: capture through today's Short; card sheets
- Pose bench: the report card in one command (POSE_PLAN phase 1)

## [v4.3.2] - 2026-11-23

- Anatomy check: a crop check per person, from the pose
- Anatomy check: ask person by person what is at their own crotch
- Anatomy check: ask whether anyone's genitals don't match their own body
- Adult gate: an anatomy check — every visible body matches who it should be

## [v4.3.1] - 2026-11-22

- Content Credentials: encode certificate integers minimally (1 identity in ~200 was unreadable)
- Desktop: stage Turbopack's hashed externals as real folders (issue #8)
- Stills: a walking shot walks across the frame, not at the camera
- Fast Final: ask ComfyUI's inventory again when refused, so Final offers Fibo reliably
- Remove the two-person 30 s test switches (CASTCUT_EXTEND_H3_GROUP, CASTCUT_H3_REF_WORDLESS_STEPS)
- Fast Final: fetch ComfyUI's models when Final is picked, so a fresh page offers it
- Fast Final: correct its numbers; drop the Fibo room change
- Runs: Fibo 2.0 as an opt-in fast Final; Fibo keeps a one-room scene's room

## [v4.3.0] - 2026-11-22

- Runs: a wordless clip that drifted is animated again ending on its own still
- LLM: unload a local model after 10 s idle by default (LLM_IDLE_TTL_SECONDS)
- Engine test: CASTCUT_H3_REF_WORDLESS_STEPS for two-person parts with no line
- Engine tests: eprun sets the clip engine; CASTCUT_EXTEND_H3_GROUP=off renders 5 s parts
- Real render: animcut phase — the script's animatic in Cut plays the preview clips
- Talking clips: the chest-up crop keeps the still's shape (16:9 from a wide still)
- real-render skill: the stale V2 script phase, and Preview then animprev
- Real render: animprev phase — Animate the previews at Draft after a Preview run
- Runs: Animate the previews at Draft after a Preview run, for a moving animatic
- Animate all: the Draft size on the phone Short too; the estimate says Draft is faster
- Animate all: a Full / Draft size for MiniMax-H3 clips, remembered
- Animate: a Draft size for MiniMax-H3 clips (768, about twice as fast)
- Write it: a rewritten scene's shots don't keep old Scenes; phone voices and directions read right
- LLM: opt-in LLM_IDLE_TTL_SECONDS sends LM Studio a per-request ttl
- Server checks: a still whose words say two people is not checked as hers alone
- Checks: a book is read only when she reads or holds it; partner lines read whole

## [v4.2.2] - 2026-11-20

- Desktop: unzip the bundled Node with Windows' tar.exe, Expand-Archive as fallback

## [v4.2.1] - 2026-11-20

- Short fixes from the 2026-11-20 live runs and bug hunt
- Server run: a Final take queued ahead is checked — it keeps what it was rendered from
- Server run: Final queues the next Scene's take too, so checks run while it renders
- Server run: a hung ComfyUI pauses the run in 3 minutes and says so, not after 20
- LLM: no room on the GPU to load the model — an idle ComfyUI on this machine lets go once
- gpu-watch: the card's memory over a run, by process, with ComfyUI and LM Studio state (ENGINE_PLAN phase 6)
- Intimate stills off the bed when the moment is: the place counts, solo too
- Short: Write it on an Intimate short — the LLM writes its adult moments from your idea

## [v4.2.0] - 2026-11-19

- Scenes: a take that picked up an older take's clip lets it go when read
- Short: a new still no longer carries the last take's clip
- engine-bench: replay video graphs (MP4 prompt tag via ffprobe), check LoadAudio and LoadVideo inputs
- Previews encode their pictures once: Castcut nodes 1.10.0, 12.8 s → 8.3 s a take
- Edit 2511 Final at 15 steps, not 30: 35% faster, faces and layouts held (ENGINE_PLAN A/B)
- play-ab: sampler settings per variant, render and sampler times, the original scored as baseline, --serial
- Security: nodemailer 10.6.0; dev tooling's zod, typescript-eslint and minimatch fixes

## [v4.1.0] - 2026-11-19

- Engine plan phase 1: the benchmark — real render graphs replayed, timed by stage, two runs compared
- Engine plan phase 1: where each render's time goes, by stage
- Docs and e2e: the continuous take, Shoot from the masters, 24 fps, crossfaded hard cuts
- Animate the kept takes: a shot is landed only when its kept take has its clip
- Shoot from the masters: a master with no detail-pass settings stops its cuts and says so
- A hard cut's sound crossfades: the picture cut two frames inside each clip, the sound overlapping
- Real-render: EPISODE_RESET_MARKS=1 applies edits only (a continuous take marked), takes and run kept
- Continuous take: a shot can start on the last frame of the shot before's clip
- One frame rate for the film: 24, read by the render, reframe, browser fallback, Cut room and editor export

## [v4.0.0] - 2026-11-18

- e2e: Recently deleted test finds its own fixture, not "fixture b" too
- e2e: CI's server gets a data dir too
- Shot match: each shot toward its own scene's colour, not the film's
- Render: a scene's last line runs on by the scene change's dip, as the preview does
- Tighten talking shots: only speech after a real gap ends the tail early
- Tighten talking shots: the shot ends before speech starts again after its line
- Tighten talking shots: a dip in the speech is a place a line can end too
- Tighten talking shots: a line ends at the first pause by which it has been heard, not the clip's last sound
- Animate the kept takes from a prepared run: shots cut from their masters left nothing to render or start
- Shoot from the masters: its done note stays when every shot is cut
- Shoot from the masters without a run: shots cleared after a run was discarded had no button
- Shoot from the masters: a face-finished master gets its detail pass from the still it finished
- Her face in a shot of two: its own bar, measured (0.3)
- Her face checked in a shot of two; a scene's master sets the two of them at one height
- Real-render: epmasters cancels a run a closed browser left running
- A take cut from its master gets its clip; a stuck cut gives up after 12 minutes
- Shoot from the masters: a face-finished master is cut too (its size from the picture)
- Animate the kept takes beside a paused run; a shot is cut from its master again when its cut changes
- Shoot from the masters: no two shots in a row cut the same
- Shoot from the masters: a master finished on another model gives its plain cut
- Shoot from the masters is offered beside a paused run too
- Shoot from the masters: a failed cut is tried twice more, says why, and a shot cut already is skipped
- Real-render: epmasters shoots each scene's shots from its master
- Shoot from the masters: each script scene's shots cut from its wide master
- Every retry of a clip with no line holds the shot
- A drifted clip with no line is animated again with the shot held as it stands
- Pop-ins count as drift; scenes' last lines aren't faded out; a beat more after each line
- A film's lines play where their shots are: the dialogue mix starts at 0
- CASTCUT_DEBUG_CUT=1 keeps what each cut's encode was given, beside the films
- Cut merges the server's scripts in when it opens
- Cut's monitor loads its clips a few at a time, and none forever
- A Scenes cut all from one script opens on that script's title
- Real-render: epcut shows what the page had when Music by scene wasn't offered
- A script's cut opens on the script's title, not the Cast's name
- Tighten talking shots in Cut's shot list, so the preview and what's placed from it match the film
- Hard cuts with dips between scenes render; a failed cut stops the real-render run
- Cut: an opening title card on its own, without captions on the shots
- Cut: Room tone by scene — each scene's own sound, looped quietly under all of it
- Her lines to him are two-shots; Cut can tighten talking shots; scene changes dip a beat longer
- Part of a line said again is heard as wrong, and Cut can end the clip before it
- Temp music: "in triumph" is a happy gesture, not trailer music
- Softer joins, a single turned to the one she talks to, gentler temp music
- A close-up's clip is one only when its still is; drift is looked for mid-clip too
- Real-render: no named helper inside epreset's page code
- Real-render: a clips-only reset opens the page on a Scene it didn't let go of
- Drift is a closer shot, someone gone, someone new on another shot, or another place
- A clip that talks when it should say nothing ends just before it starts
- A run looks at each clip it animates and animates again one that drifted from its shot
- Cut's Scene shots follow the Gallery as it changes
- A clip meant to say nothing that still talks after its retries plays quiet
- A short line said twice is kept and played up to just after the line
- Real-render: epreset lets go of clips again once the Scene page has opened
- Next.js 16.4.6 (GHSA-mfr8-8qww-v76h)
- Reaction shots laugh instead of mouthing; a line said twice is heard by its sound; two-shots aren't pinned
- Talking clips move like people talking, read as acting; wordless clips that talk are redone
- Real-render: epcut opens Cut's Sound group before its switches
- The read line anchors H3 as a voice, its words unnamed
- Cut: kept voices on talking clips — the voice engine's reading, fitted to the clip's lips
- H3 talking clips say the line as the voice engine reads it in the kept voice
- Real-render: epcut takes the new takes from the Shots tab
- A clip that opens with the voice sample's greeting didn't say its line
- A run hears each talking clip it animates and animates again one that doesn't say its line
- Two people in a scene talk to each other, not to the camera; only close-ups pin their end
- H3 clips with no line end on their own still; a close-up's clip holds only her face
- Cut plays a clip up to where it cuts away
- Real-render: EPISODE_RESET_CLIPS with EPISODE_RESET_SCENES lets go of those shots' clips
- Music by scene: made again it replaces its cues; a window is not a win
- No made-up words: a script shot with no line comes into the cut quiet; H3 is told nobody speaks
- IMPLEMENTATION_PLAN: The Spare Key, take three — the causes behind the distortions, the silence and the jumps
- Real-render: letting go of clips alone keeps the run (Animate the kept takes needs it)
- Real-render: epreset can let go of the talking shots' clips alone (EPISODE_RESET_CLIPS=lines)
- H3 talking clips anchor on the voice's sound, never the voice clip's picture
- Real-render: epanimate sets the clip engine in the stored Video settings (its picker is in the Animate sheet)
- Pose guides cut to a shot size draw nothing below the cut
- Qwen-Image 2.1 stills: no leg stance when the legs are out of frame; a sentence moment said as written
- Real-render: voices opens the Cast's voice section (its header's Add a voice)
- The partner says his lines in his voice; Cut can dip to black between a script's scenes
- IMPLEMENTATION_PLAN: the flagship film, The Spare Key (3:43, every shot a clip)
- Real-render: epcut can use the new takes Cut offers (EPISODE_CUT_TAKE_NEW)
- Cut: a pinned still's take is matched by its entry too (its picture moves to the Gallery)
- Cut plays a pinned take's clip once it is animated; Edit 2511 falls back to fp8 when bf16 is gone
- Real-render: epreset can change a shot's words as it lets it go (EPISODE_RESET_EDITS)
- A script shot where the lead touches the partner is a two-shot
- Real-render: epreset can let go of named shots (EPISODE_RESET_SCENES); srvrun can skip kept Scenes (SRV_SKIP_KEPT)
- Animate the kept takes: the run's progress and queue count what it animates
- A Cast partner wears one everyday outfit in every shot
- Real-render: a screenplay file is imported on Script
- Real-render: episode imports a screenplay file (EPISODE_SCRIPT_FILE); epanimate animates a Final's kept takes
- Animate the kept takes: a finished run made again to animate what it kept
- Server runs finish the partner's face on two-person takes
- Cut's server-run notice: its hook in the Play layer (architecture boundary)
- IMPLEMENTATION_PLAN: the flagship film, first attempt — the pipeline holds, the film isn't one yet
- Real-render package phase: Package and Versions are behind their own tabs now
- Cut says when a server run's takes aren't here yet, and links to Scene
- Real-render: the episode cut opens Scene first (a server run's takes) and can cut one script
- Final runs make one room a scene by default (user, 2026-11-15)
- Same-room check: close-ups aren't held against the room
- IMPLEMENTATION_PLAN: s23 — the night street holds; close-ups go out on their words
- One room a scene: close-ups go out on their words
- IMPLEMENTATION_PLAN: s22 — One room a scene, live: rooms held, three faults fixed; s23 next
- Same-room check: a shot linked to another place's scene has no reference
- One room a scene: a shot linked to another place's scene isn't sent that scene's room
- One room a scene: the room made at its shots' time of day; the place named beside the photo
- The same-room check on the page too; a One room a scene switch on the run panel
- The same-room check: a take beside its scene's room photo or first shot (Phase 4)
- IMPLEMENTATION_PLAN: keep the Studio workspace's name (user, 2026-11-14)
- IMPLEMENTATION_PLAN: s21 — drafts queued ahead, 12.3 s a shot, restart-safe; Phase 5's animatic bar met for an Everyday Short
- A Preview queues its next draft while one renders (Phase 5)
- Server adult gate skips the empty place and counts its redo as a try; preview canvas reverted
- Previews draft on a smaller 16:9 canvas; the server asks after a take every second
- IMPLEMENTATION_PLAN: Phase 5's live gate (Preview 43 shots in 11 min, Final 83 min unattended) and Phase 6's state
- e2e accessibility: scan once a redirecting path has settled (axe found no document on a cold run's first test)
- A pending two-takes pick survives the board becoming a Short; end-pose e2e race
- Server runs ask the adult-appearance gate on adult-mood takes, as the page does
- Neutral copy where it defaulted to "her" (FINISHING_PLAN Phase 6)
- scene-real-render: SRV_TIER runs srvrun at Preview or Final (Phase 5's gate)
- Two tiers: Preview drafts every shot on 2.1 Turbo, Final renders on Edit 2511 (Phase 5)
- Checks measured on the reviewed sets with every unit-test run (Phase 4)
- Pose match is advisory: a miss is flagged, not redone (FINISHING_PLAN Phase 4)
- IMPLEMENTATION_PLAN: Phase 3's gate run — 43 shots on the server through a ComfyUI restart, no duplicates
- Day from an idea: a reply that left off its closing bracket keeps what it wrote
- IMPLEMENTATION_PLAN: the full gate attempted — 19 Scenes on the server, no duplicates; the 9-moment writer is the blocker
- scene-real-render: say when SHORT_IDEA is over the idea box's 240 characters
- scene-real-render: SHORT_WRITE_ONLY; srvrun renders the Short on the board, SRV_REDO, SRV_REBOOT_AFTER, duplicates counted across patches
- IMPLEMENTATION_PLAN: Phase 3's gate, small, passed live
- Server runs: their jobs on the watcher's list, so a lost take really is sent again
- Server runs ride out a ComfyUI restart: a lost take queued again once, a refused queue tried again
- Server runs render establishing shots too; srvrun, the live server-run phase
- Phase 3: the server renders a Scene run — the page can be closed, and catches up when opened
- queueSlot's body becomes runDayTake(ctx): the take as a function of what it reads from the page
- Every picture step of a take on the server; the queue settings frozen at Start; the partner face lifted out of queueSlot
- A take's dress plate made on the server: the page's logic, the server's steps
- IMPLEMENTATION_PLAN: Phase 3, the take's request built on the server
- The page's ComfyUI request built on the server, checked against the page in every golden take
- A take's face plate made on the server: the same steps, ComfyUI asked directly
- IMPLEMENTATION_PLAN: Phase 3 step 6, the queue steps the server way
- A take queued to ComfyUI from the server: the route's single prompt as a function
- A take's prompts prepared from settings passed in; the negative built without a page to ask
- A queue's runtime resolved from settings passed in (the server's synced copies)
- e2e: golden take requests re-recorded — the still built on its dressed plate
- A picture's size read on the server as the page reads it (EXIF orientation turns it)
- One canvas off the page for the take's pictures; the footwear reference drawn on the server too
- e2e: the ComfyUI stubs answer a dress plate as finished at once
- Face crops and the neutral face plate made on the server too, as the page makes them
- Pose guides drawn on the server too (@napi-rs/canvas), the same picture as the page's
- e2e: the Looks-wrong redo test waits for its take, not the dress plate before it
- Runs: inputs frozen at Start, each take checked against them (shadow mode)
- A take decides for the engine it renders on; the picked engine is no longer overwritten
- Take plan, piece 4: whether a take sends its drawn pose guide, decided outside the hook
- Take plan, piece 3: who the take's partner is, decided outside the hook
- Take plan, piece 2: the take's engine decided outside the hook
- Take plan, piece 1: the take's outfit decided outside the hook
- e2e: golden take requests — what each kind of take sends, frozen for the take builder's split
- A take queued before the outfit catalog loaded went out with no outfit
- Runs: the server watches Queue-all takes — lands them, queues lost ones again once
- Runs: the server keeps each Scene run's record (Phase 3, step 1b)
- e2e: the story-state test waits for the day to be stored before reloading
- Runs: a server lease says who renders a run, across devices
- Short package: say which takes a server without file storage can't keep
- Short package import writes through before it says it's done
- Runs: keep asking a Scene to open while the last take lands
- A parked Short keeps its link; a packaged short's board comes back as its lead's Short
- Cut package format 2: a short travels with its script, Scenes, takes and Cast
- Stored state gets schema versions and ordered migrations
- Short: a card whose Scene another device deleted is kept whole in the merge
- Short: Write it on Suggestive
- e2e: local runs on a production build; two flaky Scene tests fixed
- Short: cards don't render; every shot renders as its own Scene
- Cut: a short's earlier shots stay out of its Scenes

## [v3.17.0] - 2026-11-13

- e2e: the script-line test waits for the take, not the dress plate
- e2e: run tests count takes, not the dress plate rendered first
- tool-page-chrome test: the Gallery subtitle's new wording
- Gallery's subtitle says what's there, plainly
- Phone Gallery: a tile that won't load says Unavailable
- A still that won't load says so instead of a broken image
- The sidebar has a Search field that opens the palette, with the right shortcut
- Phone Cut: Shots, Timeline or Films under the monitor, one at a time
- Script on a phone opens the phone Scene at its scripts
- A page waiting on saved data says so after a few seconds, with Reload
- Phone Cut: only the picked shot shows its settings; Foley lists three first
- Cast shows her dressed; one numbered strip; the run says what it needs first
- One film sidebar on every film page; one offline banner; scripts say what they hold
- Live runs: pin a Scene's engine through its own editor, and name an imported Cast
- e2e: a Scene run renders each Scene on the engine it is pinned to
- A shot pinned to an engine keeps it, and says so when it can't
- Live runs: format the consistency set's engine pin
- Live runs: the consistency set imports on Script, and can run on the install's own engine
- A picked lean names something to lean on
- The plan bar speaks film: Rating and Wardrobe, not Mood; a script's Moments and People
- Dailies list failed shots; the shot list groups by scene with its coverage
- Every shot of a scene wears one outfit; the Clothes chip says so
- The Short reads as a film: moments not slots, a shot list, and "done" says what failed
- A film-frame still keeps one of her: the plate is scaled, not padded, on a wide canvas
- A shot that wasn't queued is tried again on Resume; a script action keeps its own subject
- Her outfit holds on auto kits; every take checked; Mr Harris keeps his name; WebP clips play in Cut
- The partner is sent, a stranger has their own face, she is never twinned or kept undressed
- A Short's checks hold for every take; one partner, voices off screen, lines never drawn
- From stills to film: framing, one partner, each line's moment, honest checks, run review
- The writer opens no line on a name, and names someone once a scene at most

## [v3.16.0] - 2026-11-11

- A short goes to Cut in order; Cast's ⋯ opens; a card's Scene gone elsewhere comes back
- The script writer: examples by tone, craft notes, your edits, a writer model

## [v3.15.4] - 2026-11-10

- Step 5f: a Short stores only what its Scenes don't hold
- Step 5f part 3c: the board's card edits write their Scenes at once

## [v3.15.3] - 2026-11-10

- Step 5f part 3b: a linked Short stores its board slim
- A run whose take wasn't queued says why, and keeps it

## [v3.15.2] - 2026-11-10

- Step 5f part 3a: every reader fills a Short's cards from its short
- A scene removed on Script empties its card; a full board says what has no card

## [v3.15.1] - 2026-11-10

- A Short's headings name the place only; people in a moment are never voice-overs
- The scene writer says who is in the scene is there in person
- An episode with no shots yet takes a short's scene as its first
- A run waits for the clip it queued before calling it unrendered
- Real-render driver: shortscene, Step 5 live (dialogue, every shot animated, into a cut)
- Gallery auto-tagging sends no clip to the vision model

## [v3.15.0] - 2026-11-09

- A scene added on Script gets its card on the Short (Step 5f, part 2)
- A Short's cards follow its script's order; a card's id is only its key (Step 5f, part 1)
- The board adds moments up to 40 (the slot-id cap lifted, writer side)

## [v3.14.0] - 2026-11-09

- A Short is read and kept with up to 40 moments; the board still adds 12
- A cut takes a scene from another script: a short's in an episode's (Step 5e)
- Render the short renders every shot of every moment, animated (Step 5d)
- Write it writes each moment's scene with its dialogue (Step 5c)
- The board keeps writing into a short changed on Script; it asks only on a clash (Step 5b-ii)
- A card edit on a whole-scene moment writes only its own part of the scene (Step 5b-ii)
- A Short card shows its scene: lines by speaker, its shots (Step 5b-i)
- A Short's moments read from its script: each scene, its lines and its shots (Step 5a)

## [v3.13.0] - 2026-11-09

- Plan Step 5: a Short's moment is a whole script scene; drop the slim copy (4c 2b-ii)
- A Short's moments come from its Scenes, even after a Script edit (step 4c, part 2b-i)

## [v3.12.0] - 2026-11-09

- Away from the board, a Short is read as its short has it (step 4c, part 2a)
- A read line too short for its words is read again, and Cut names one still cut off
- A server film cut rides out a failed status ask or download

## [v3.11.0] - 2026-11-08

- Looking around counts as doing something; the writer specs answer a scene's rewrite
- A line is said during what someone does, not during the scene's atmosphere
- Script writer: the story so far, newcomers introduced, each scene checked, a series remembered
- Script notes: what a still can't hold, flagged by rule — and fixed by the LLM on request
- A voice heard, not seen: V.O. and O.S. lines are shot on who hears them
- Script writer knows the Cast and places, sees an example, and splits long lines
- Short ↔ its short: every edit to a moment goes in, not only its words
- Script writer: screenwriting craft and what Castcut can film
- A short is one stretch of time: Write it titles its moments; one Time for them all
- Short step 4c (1 of 2): every Short with moments has its short
- Short step 4b: the short is the record — a moment edited on its Scene is the board's
- Short step 4a: the board's moments can be read back from its short

## [v3.10.0] - 2026-11-08

- A Short moment's time of day is chosen, not fixed by where it falls
- One renderer per run: a run rendering in another tab is left to it
- Script: a shot made a Scene stays listed; CI's two Script e2e failures fixed
- Short drops the day framing; Next short starts a short of its own
- Render the short: a Short's run renders on Short
- Every Short is a script: its first edit makes its short
- Stills are 16:9 by default, with Portrait to choose
- e2e skill: the copy's dev script needs the free port too
- Write the day says it's written, and shows the moments it wrote
- Script gets its own page; Scene's list shows a script's Scenes by its scenes

## [v3.9.1] - 2026-11-08

- A Cast's first plate renders on Qwen-Image 2.1, not UltraReal Fine-Tune v4
- Voice engine panel: no 'can't install' note when VOICE_ENGINE_URL points at a working one
- Directing lines is 2.7x faster: the model sees them numbered, not by their keys
- The place check knows what's happening there; another place in the background stays out
- A two-shot's checks read the lead's own words, not her partner's
- Two people standing keep their near hands apart: two-shots stop shaking hands
- 16:9 stills: shoot a wide film's stills wide, instead of widening portraits after

## [v3.9.0] - 2026-11-08

- README: read lines are directed and acted; the optional voice engine
- Make … Cast works: casting a part no longer asks for a Cast lead
- Talking clips with a kept voice render again: the voice encoder had the face pass's node id
- README screenshots retaken with Short; the Film page's last 'Day' labels say Short
- Driver: shortadult keeps the written script (Keep this script) before reading it
- A Scene from a '-3' moment keeps its place and beat
- episode-server.sh copies the .env files in; the driver retries Write the day
- scripts/episode-server.sh: a production server for long unattended runs
- A short's new moment gets its own Scene, not the id of the one after it
- A rewritten moment's old take stays unkept on the next sync too
- A moment written anew on Short is rendered again, not shown with its old take
- Real-render driver: Short phases (shortmake, shortsync); a long cut is waited for 12 hours
- Write the day fills every moment: 'striped' isn't adult, and dropped beats are asked again
- Music cues at one loudness, under the dialogue
- Scene lines at full level: the music no longer drowns them
- Read lines sound acted in a scene, not read for an audiobook
- Read lines are directed: each is said the way its moment asks
- A long server encode is waited for, and a failed one isn't re-recorded without its sound
- The voice engine lets go of the GPU when it isn't reading
- Cut's autopilot cuts with the music it just made
- Six more Claude Code skills: unit tests, run review, lib layout, stored data, Python add-ons, Docker
- CI back to green: the voice engine is shared code, and Short's specs say Short
- Claude Code project skills replace the Cursor rules
- Voice engine: Cut's lines read in each kept voice with Qwen3-TTS, shipped with Castcut
- A shot of the lead alone leaves out what someone else does
- Read lines go on the speaker's seed alone when their voice is Cut's base voice
- Cut remembers the lines it read: cutting again reuses them
- Short's layout: the idea row starts it, one panel above the action bar renders it
- Short's idea row: two buttons side by side, and a line saying which makes what
- Write the next one: a script, and a short, go on to the next
- Archive a script to a file and bring it back
- Make the short can animate; Cut this short opens Cut on the short alone
- Runs resume by themselves after a reload, and say when they finish
- Short: adult shot planning, the short's run progress on Short, long-Day checks
- Short: any number of moments on the board, and adult writing for the script writer
- Short and its short stay in step
- Short buildout: every mood, one short per Day, and one script's Scenes in Cut
- Make the short: Short renders through the script road
- Day is now Short, on the script road: one import, and a Day as a script
- Make it a short: Day's idea becomes a script of any number of scenes
- Make the episode: an autopilot from the written episode to its cut, and the guide
- Scene shots keep their planned framing in the cut, cropped to the film's shape
- e2e: retired Look links wait for a dev server's streamed redirect
- Who's who makes recurring parts Cast members; an episode run can animate only the shots with a line
- Remove the episode redo on Edit 2511
- A run whose loop fails pauses and says why
- Shot card menus open above sticky bars (portalled)
- Episode run: wait out a moment without the run instead of throwing; driver skips a set engine
- An episode run takes up to 600 Scenes
- Episode driver: wait for the Cast chip before checking it; write only for the lead
- Write an episode: an outline's token room grows with its scenes; a cut-off one keeps its whole scenes
- Episode driver: eprun sets the stills' engine before the run (EPISODE_ENGINE)
- Read lines keep one voice a speaker: their own seed, and a base voice when they have none
- Action check: ask only what she does — not the sea, a title, a memory or the crowd
- Write an episode: a scene for every 45 seconds, as Castcut cuts one
- A script Scene keeps its line through new takes
- A script's Scenes keep one outfit for the day and one for the evening
- Outfit check: the second look runs on the still alone when the review is an identity pair
- Widen stills to 16:9 for every wide cut, kept between cuts
- Read the lines on stills reads the lead's lines too; the episode driver fails without music
- Script Scenes show the partner: a shot of them renders the two of them
- Content Credentials (C2PA): rendered films are signed as made with AI, in Castcut
- Episode runs redo a Qwen-Image 2.1 hand-and-prop miss on Edit 2511; phone take cards fit
- Episode driver: count kept, flagged and redos from the run's records, not its capped log
- README: retake the screenshots on the current UI
- README: Script and episodes, Cut in depth, Film Director, Node 24, engines as they are

## [v3.8.0] - 2026-11-06

- Part 19 G4: music by scene ducks under the lines, in cues a long film can use
- Part 19 G3: write an episode from a premise, scene by scene
- Part 19 G1: episode runs keep the best take, redo failures and animate
- Part 19 G2: render long films in pieces and join them
- Part 18 round 7: Day templates, changes since the last cut, audio description, blocking, emotion arc
- Part 18 round 6: trailer, press kit, lookbook, expression sheet, props on the character sheet
- Part 18 round 5 (Story outline, branches, notes) and a footwear editor
- Part 18 round 4: foley suggestions, temp music by scene, a dialogue pass
- Part 18 round 3: light per shot, a film style per Cast, a mood board

## [v3.7.0] - 2026-11-06

- Dialogue list and locations sheet
- Continuity report, 180-degree rule, colour script, shot report, character and contact sheets
- Cut pro rounds, production sheets, Animate beats and Scene fixes

## [v3.6.0] - 2026-11-05

- CI: skip onnxruntime-node's CUDA download (its nuget fetch kept timing out)
- Cut: a seek before the preview loads is kept; review comments tick at once
- Polish: phone and sticky bars, shared Cast chip, "?" shortcuts, Gallery and Story fixes
- Parity round 2, Story fixes and the UI rounds for every page
- IMPLEMENTATION_PLAN.md Part 17 T5: the overnight results
- Restyle: noir really black and white; the look named for the whole frame; honest about weak looks
- e2e: the motion brush's Gallery still is a .png (a .webp reads as a clip, with no still menu)
- Restyle and Remove run on one VACE expert when ComfyUI is short of RAM
- Restyle holds over long clips: smoothed depth, each chunk referenced to the one before
- Motion brush: draw where things go on a still, WAN-Move animates it
- e2e: Restyle from a Day card (a preset and your own words) and Make a sound in Cut
- Replace in a clip, tracked with SAM 3; Restyle in your own words and on Day, Scene and Story
- Restyle and Remove from a clip on WAN VACE; Make a sound from words in Cut
- Phone: Day's phase strip on one line, an empty Queue in one line
- Gallery's empty state without a second upload button; plain words for the plate's cut-out
- Tighter still: one action row on Cast, Film's pills and actions together, slimmer empties
- Tighter pages: header chips on the title row, less padding, cards that say it once
- UI consistency: one next step, one width, one step language, Cut laid out like an editor
- M12: chunked Sharpen & smooth, two-person face check that waits, failed keyframes as findings, replay docs

## [v3.5.0] - 2026-11-04

- Qwen-Image 2.1 stills: a candid phone photo, lit by the scene's own time and place
- Intimate: a beat's clothes are hers only; kneeling face to face from the side
- Clothing editor opens above the Clothing sheet
- Node 24: CI, releases, the Docker image and the desktop runtime move from Node 22
- Clothing editor: change a piece's picture with AI, its photo, name, description and tags
- Intimate: penetration named in the positions, sweat, the beat's clothes kept, and whose body is whose
- Day: four new moods — Beach day, Festival, Road trip, Holiday season

## [v3.4.8] - 2026-11-04

- Two people talking: a wrong-voice check, Animate's longer dialogue, and a line with its answer in one part
- Make it 30 s: two people talking, each line in its speaker's voice; reference-model clips stay on H3
- Day and Scene: a photo of the place beside the Setting; Continue scene from a clip's last frame
- Two people talking: the line in the lead's kept voice, the reply in the partner's (MiniMax-H3)
- Build: esbuild is a declared dev dependency; the NLE export's music path is not traced
- Longer clips: two people hold their look longer; H3 talking clips stop after the line

## [v3.4.7] - 2026-11-01

- Longer clips: beats that would make a prop pop in are swapped for safe ones
- Longer clips: the restorer only steps in when a start frame has really gone soft

## [v3.4.6] - 2026-11-01

- Longer clips: two people keep their faces on H3's reference model; no plastic faces

## [v3.4.5] - 2026-10-31

- Longer clips: her face stays hers to the end — Face finish on drifted keyframes
- Longer clips: in a two-person shot each keeps their own face
- Longer clips: what two people hold stays as it is — one shared glass stays one

## [v3.4.4] - 2026-10-31

- Longer clips: two people in the shot stay two (T21 step 1)

## [v3.4.3] - 2026-10-31

- Longer clips: nothing worn pops in or out, and gestures settle instead of freezing

## [v3.4.2] - 2026-10-31

- Longer clips: wordless parts stay wordless, talking parts say their line
- Make longer: a new clip no longer inherits the last clip's render id

## [v3.4.1] - 2026-10-30

- Scene runs: Queue all hands every take to ComfyUI, so the tab can close
- Longer clips: a part that says more than its line is rendered again
- Plan: the run-with-the-tab-closed proposal, and what the open items turned out to be
- A voice from your own recording holds on MiniMax-H3 too
- Animate and Make it 30 s: the same per-part options

## [v3.4.0] - 2026-10-30

- Animate: a line for each MiniMax-H3 part
- LTX talking clips speak in the Cast's kept voice by default
- Talking clips keep the Cast's voice — across a longer clip's parts and from render to render
- Longer clips: less robotic speech — no limiter, fewer lossy generations
- Film Director: Later survives a reload in the built app
- Cut: Generate a shot with the Cast (Phantom)
- Architecture: the shot-draft route is Play's
- Script: Draft with the LLM
- M11 T15: nothing pops in or out of a longer clip
- Cut: each script's coverage under What's in it
- Script and Film Director: undo a new version, a run for one scene, Later, and the phone
- Director: a move from your own video keeps its feet planted
- Cut: a tighter Shots toolbar, and back more than one take

## [v3.3.1] - 2026-10-30

- Desktop Linux: make the AppDir readable before repacking the AppImage

## [v3.3.0] - 2026-10-29

- Cut: the editing loop on one screen
- M11 T13–T14: longer H3 clips without the build-up — keyframes, long parts, lossless joins
- M11 T12: longer clips keep their detail in the last parts
- Pose and other utility reads work on the same input twice

## [v3.2.0] - 2026-10-29

- M11 T11: continue a clip with a directed move
- M11 T10: Director moves from your own video; e2e totals for the captured moves
- M11 T8–T9: Director moves from real motion capture; directed-part spike measured
- M11 T7: longer clips keep the take's outfit — the dressed plate as H3's clothes reference; Scene sends the Cast
- M11 T6: H3 parts see the Cast — the reference model with the face lock and look plate
- M11 T5: longer clips keep their colour across the joins
- M11 T4: longer clips keep the Cast's face — each part starts on its best face frame
- M11 T1–T3: longer clips — each part its own action, per-part beats and lengths, H3 quality
- M11 T1: a longer clip's parts each do their own beat
- M10 T5: Script, locations and runs on the phone
- M10 T4: a sound-effects track — placed sounds in the monitor and the encode
- M10 T3: multi-cue subtitles — timed cues per shot, on the monitor, in the .srt and burned in
- M10 T1–T2: production pages in the axe check; a trash for renders and takes
- M9: see it before you render it — search, shot editing, storyboard, animatic

## [v3.1.0] - 2026-10-28

- M8 T3: Make its picture — a location's picture rendered from its words
- Room photos reach Qwen-Image 2.1 from a dressed plate
- M8 T7 done: shots set in a location, judged; M8 met
- M8 T7 tooling: pairs set in location records, and a Same place? review
- M8 T5-T6: a shot's story state, and state that carries over
- M8 T4: checks that know the location
- M8 T3 (the user's photo): a location's picture goes with a take set there
- M8 T2 (second half): script places resolve to locations
- M8 T2 (first half): a Scene set in a location draws its look
- M8 plan; T1: location records
- M7 T5 done: the reviewed set's per-rule numbers, two faces, Auto-review on
- M7 T5: re-run the reviewed set (two faces, Auto-review on); fix D24, D25
- Keep the last settings edit across a reload or tab close
- M7 T4 + M6 D23: keep every submitted graph; replay a finished graph as it is
- Fix T3's e2e on CI: wait for the reject to reach IndexedDB before reloading
- M7 T3: take review states and compare
- M7 T2: Auto-review's outfit, place and gesture verdicts become findings
- M6 D21–D22: Gallery edits reach IndexedDB; cards show checks as they land
- M7 T1: a release refuses a commit CI hasn't passed
- M6 D18–D20: no thumbnail as an original, honest exact replay, FCPXML music anchor
- Docs: feature-gap audit into the roadmap and the M7 plan

## [v3.0.1] - 2026-10-27

- e2e: the disk-space test encodes whether or not the shot checks ask
- e2e: the Day cut test answers Cut's ask on a failed preflight (M6 D1)
- M6 V8: a 10-minute film end to end; long films kept, encode memory bounded
- M6 V4 D3-D6: Story clip findings, one script reader, honest browser subtitles
- M6 V7: large-project timings; script saves no longer slow the Scene page
- M6 V6: storage budgets; screenplays get their own per-script store
- M6 D13-D15: Cut follows a Cast link; real made-from pictures; runs wait for redos
- M6 D12: a take records its pose miss whether or not it is redone
- M6 V3: consistency checks measured on a reviewed set
- M6 D11: a Qwen-Image 2.1 take records 2.1, not the Rapid AIO graph
- M6 D10: a Cast member added just before a reload survives startup sync
- M6 D9: finished films are not clip-checked
- M6 D8: a run waits for each take's checks before the next Scene
- M6 D7 + face finish asks for fp8 Edit 2511
- M6 V2: real-engine run of script to film, every phase passed
- M6 V4 D1+D2: Cut film asks on a failed preflight; script Scenes survive the cap
- M6 V1: upgrade runbook and a read-only before/after check
- M6 plan: production validation and quality (IMPLEMENTATION_PLAN.md Part 8)

## [v3.0.0] - 2026-10-26

- Gallery saves keep every render's stored graph; renders the film uses are never pruned
- Scenes with takes are never dropped by the per-Cast limit; Scenes merge per scene across devices
- API keys and the webhook secret stay in the browser (not synced, not in backups)
- A take says how it was made (engine, seed, prompt, references, render time)
- Cut pins each shot to the take it was cut with; a new take is offered, never swapped in
- Removing the kept take asks first and says what Cut loses
- Jobs Castcut lost track of are asked about again on start
- Continuity: findings from every check in one list, decided It's fine / It's real; outfit, look and plate checks across shots; check quality in Settings → Data
- Cast looks: an earlier plate can be marked don't offer again; a preferred keeper for Day
- Script: import a screenplay (Fountain or plain text), who's who and where, shot lists, Make it a Scene, coverage, safe reimport
- Cut: versions and edits merge across devices (another device's edit is kept as a version); undo survives a reload
- Cut: a new take keeps the trim when it fits; Back to the earlier take
- Cut: Missing media listed before cutting, with Relink
- Cut: mute and solo per track; a film's loudness measured against a target
- Cut: editable subtitles, .srt export and import, subtitle checks
- Cut: export profiles, a pre-cut checklist (disk space included) and the finished film read back
- Cut: package a cut with its media and import it on another machine
- Fixed: a server film encode dropped speed, reverse, J / L sound, lower thirds, picture-in-picture and hand-set moves
- Film Director (/production): the production at a glance, and what to do next
- Scene: prepare a run from a script and render its Scenes one take at a time (pause, resume, cancel; never keeps a take)
- A film the server can't save says why; old finished films are cleaned up
- Full backup points to the Pictures backup for the media

## [v2.12.36] - 2026-10-24

- Longer clips hold their shot: H3 grows in parts, LTX dialogue stays put

## [v2.12.35] - 2026-10-24

- Model downloads find ComfyUI's models folder on their own

## [v2.12.34] - 2026-10-24

- Animate: talking clips up to 30 s of dialogue
- Switching ComfyUI: a new install set up in one place

## [v2.12.33] - 2026-10-24

- Keep a copy of every ComfyUI picture the browser's data uses

## [v2.12.32] - 2026-10-24

- Requirements card: re-check ComfyUI's node types, not just its files

## [v2.12.31] - 2026-10-24

- Scene: no re-render on switching scenes; clothing and plate per scene
- Real 3D for real poses: captured, drawn and estimated
- Keep the app's own copy of ComfyUI input pictures

## [v2.12.30] - 2026-10-24

- **Bria Fibo 2.0 Edit Turbo** is a new optional still engine (Day, Story, Outfit and Scene pick it like the 2.1 engines; it shows as installed only when ComfyUI has the [ComfyUI-Fibo2](https://github.com/drphero/ComfyUI-Fibo2) nodes, their converted checkpoint, the Qwen3-VL 4B encoder and the FLUX.2 VAE — the requirements card lists the node pack with its link). It rides Qwen-Image 2.1's path: the same recipes, prompt fixes, dropped maps and canvas, then Fibo's model and 4-step sampler, the references named `<image_1>`, `<image_2>`… and a player's pose map named as a stick figure to follow. Which file the nodes get is read from its metadata: Comfy-Org's repackage carries the same name and the nodes refuse it. On a ComfyUI with its own Fibo 2.0 support and no node pack, the built-in `TextEncodeFibo2` route is used (not yet run here). Pose bench on the same Day graphs and seeds as the last one, judged by eye: custom joints right 75% (Turbo 83%, Noct-Q 93%, Edit 2511 62%), from a photo 67% (75% / 79% / 62%); it beat the better of Turbo and Noct-Q on no pose, so "Pick the best engine per pose" does not use it. Anatomy was clean in all 72 stills; the face is close to the plate, the hair redder. About 17 s a still (29 s with two references). It does not draw nude stills — on six Day Intimate beats it kept briefs on every solo and a bra and briefs on every duo and softened the sex placements — so a nude still picked on Fibo renders on 2.1 Turbo, else on Rapid AIO NSFW. Bria's licence is non-commercial (CC BY-NC 4.0).

## [v2.12.29] - 2026-10-24

- Scene on a phone: the shot summary's rows read label | value | › again — a long value no longer centres the row and pushes "Shot" off the left edge at 360–390 px
- Scene: while a take was at the adult check, opening another scene was refused with _A take is rendering_. The page now says **Checking…** (not Rendering…) and lets you open another scene or start a new one: the take goes with its own scene, and the check's verdict lands there by its job id (a pass adds the take to that scene, a withheld one is dropped). A take not yet checked goes back on the card when its scene opens again. A take that is really rendering still keeps its scene open. Day's adult check no longer redoes a slot whose card moved on to another take while it was checked.
- Scene: Day's mood fit could replace a scene's Setting. Changing the mood (a theme, Intimate, People) or queueing with a blank beat rerolled the setting along with the beat. On the Scene page the Setting is now never judged or replaced: a blank or unfitting beat gets a new beat under the same Setting. Day is unchanged.
- Phone shell (`/m/*`): the header, the bottom bar and Scene's pinned **Edit shot / Queue a take** bar were translucent, so scrolled text showed through them. They are opaque now, in light and dark.

## [v2.12.28] - 2026-10-23

- **Scene on a phone** (`/m/scene`) has its own layout instead of the desk page squeezed into the phone shell: the take on top, the takes as one swipeable strip (tap one to put it on the card, ★ Keep / × under each), the shot as a three-row summary (Shot · Mood · Engine) whose rows open bottom sheets (the slot editor with the pose, 3D editor and Camera row; mood, Playful, people, partner, weather, quality and Advanced; the engine), Make it move (Animate / Copy moves / Direct), **Send to Day…** as a sheet of the Cast's Day slots, and **Edit shot** + **Queue a take** pinned above the bottom bar while the page scrolls. Every control is at least 44 px — on the page and in the sheets it opens, Day's shared editors included (a phone-only rule while the page is open) — the floating jobs tray sits above the action bar, nothing scrolls sideways at 360, 390 or 430 px or held sideways (844×390), and nothing needs hover. Checked with touch emulation: the sheets fit the screen, the 3D pose editor and the Director take one-finger drags and two-finger pinches. Desk and phone share one set of state and sheets (useSceneToolViews, SceneTakes).
- **Scene is in the Film bar**, between Story and Cut (the shots, then the cut), on the desk header, the Play dock and the phone's bottom bar — it was under More. The phone bar now holds six tabs and More: each tab is 44 px tall and at least 47 px wide at 360 px, on one row, labels whole.
- Scene, found running it against a real ComfyUI: a take cut to its close shot (Camera: Head and shoulders) came back on the card as the full frame when it was shown again or kept, so **Animate started from the full frame**, and the cut was rendered again. A take now keeps its cut, and Animate starts from the picture on the card. Under it, in Day's engine: a still kept the last take's cut after a new take was queued, so that new take could show (and animate) the old picture; a new take on a slot now drops the old cut, and the cut is not redone on a still that already has its own.
- Scene: the Queue page labels the Scene page's jobs _Scene · its name_ (and **Open in Scene**), and batches them as _Scene · N jobs_. They were _Day_: a scene still is queued like a Day still and the label was read from its prompt. The Scene page now keeps a log of the jobs it queued, so a take dropped from its scene is still labelled Scene.
- Scene, found in a real Intimate · Playful duo take: queueing a scene whose beat was blank in an adult mood turned the scene into a whole Day — Day's mood fit read its one slot as a four-slot Day, wrote all four back, and the scene's shot became the morning's (its setting replaced, the take filed under another slot, so it never showed under Takes). The Scene engine now keeps exactly its one slot whatever Day's helpers hand back.
- Scene: coming back to a Cast opens the scene they had open, not their most recently edited one.
- Scene: **Make it move** has Day's clip engine choice — _Animate clips on_ LTX-2.5 / WAN / MiniMax-H3, with the faster-clips switches (and the two-person adult one when the mood is Intimate and People isn't Solo), the Animate requirements card, and **End pose** (re-pose the kept take for the clip to land on) when this ComfyUI can pin a last frame. It is Day's own setting, and it is what Scene's Animate renders on; Copy moves and Direct render on Wan Animate, and the page says so.
- Scene: clicking the take on the card, or the kept take in Make it move, opened the still in the lightbox even when the take had a clip. It now opens (and plays) the clip, as Day does; a take without a clip opens its still.
- Phone shell (`/m/*`): the Desk link and the tab links were built from the browser's settings during render, so every phone page hydrated with a mismatch warning. They are read after hydration now.
- Noct-Q Fast now looks like Noct-Q. It ran 8 steps on er_sde + linear_quadratic without Noct-Q's shift, and its stills looked half rendered: flat, washed-out light, airbrushed skin, a bare plaza where the park was, and on duos her face and hair drifted from the plate. It now runs Noct-Q's own pass (euler, shift 3) in 12 steps instead of 35, and the picker says _Noct-Q Fast (12-step)_. Saved settings keep working (same engine id). A/B on the same Noct-Q Day graphs (6 solos and 2 sex duos, seeds 11 and 22, dress plate) against the 35-step pass: 12 steps matched it nearly frame for frame (same face, freckles, park and pose); duos are a little smoother. Time a still on a shared ComfyUI queue: solo ~17 s and duo ~24 s, against ~34 s / ~42 s for Noct-Q and ~16 s / ~22 s for the old Fast. Also tried: 8 and 10 steps with the shift (10 drew a second man's head on a straddle duo), 16 and 20 (no better than 12), er_sde with the shift (her face drifted), Pruna's 8-step LoRA on Noct-Q (close, but squashed his face on a duo, and it needs a second file), and the Turbo LoRA on Noct-Q (her face moved off the plate)
- Qwen-Image 2.1 Noct-Q (35-step), adult two-person stills: lying and bent-over layouts now get the same fix as Turbo. Before, Noct-Q often had him lie or stand beside her facing the camera on these layouts, touching her but not in the pose. Now a placement with a body lying or bent over leads the prompt as its POSE FIRST line, renders on the landscape canvas (1472×1104), and, from behind, adds _He looks down at her body, turned toward her, not toward the camera_. Upright layouts (lap, lift, wall, oral, kneeling, scissors, reverse cowgirl) stay as they were on Noct-Q: placement-first gained nothing there. It drew a gap on oral 1 of 2 and swapped the room for a plain backdrop on scissors 2 of 2. Day and Story duos, no extra render time (~41–47 s a still either way on a shared queue). Duo bench, the same 14 Intimate layouts captured from the Day page, placement judged by eye. On the 7 lying / bent layouts × 4 seeds, right went from 5 of 28 to 16 of 28 and wrong from 2 to 0. Bent over and standing from behind went from 0 of 8 to 8 of 8, missionary from 0 of 4 to 2 of 4, and spooning from 1 of 4 to 2 of 4. Cowgirl went from 4 of 4 to 3 of 4, and mating press stayed at 0 of 4 (he kneels beside her). There was no new identity bleed or extra limbs. Noct-Q Fast is unchanged. Its 8-step pass is being reworked, so this fix was not shipped there. On the pass as it stands, the same change looked similar: lying / bent right went from 6 of 28 to 19 of 28, and mating press got worse.

## [v2.12.27] - 2026-10-23

- Noct-Q Fast now looks like Noct-Q. It ran 8 steps on er_sde + linear_quadratic without Noct-Q's shift, and its stills looked half rendered: flat, washed-out light, airbrushed skin, a bare plaza where the park was, and on duos her face and hair drifted from the plate. It now runs Noct-Q's own pass (euler, shift 3) in 12 steps instead of 35, and the picker says *Noct-Q Fast (12-step)*. Saved settings keep working (same engine id). A/B on the same Noct-Q Day graphs (6 solos and 2 sex duos, seeds 11 and 22, dress plate) against the 35-step pass: 12 steps matched it nearly frame for frame (same face, freckles, park and pose); duos are a little smoother. Time a still on a shared ComfyUI queue: solo ~17 s and duo ~24 s, against ~34 s / ~42 s for Noct-Q and ~16 s / ~22 s for the old Fast. Also tried: 8 and 10 steps with the shift (10 drew a second man's head on a straddle duo), 16 and 20 (no better than 12), er_sde with the shift (her face drifted), Pruna's 8-step LoRA on Noct-Q (close, but squashed his face on a duo, and it needs a second file), and the Turbo LoRA on Noct-Q (her face moved off the plate)
- Qwen-Image 2.1 Noct-Q (35-step), adult two-person stills: lying and bent-over layouts now get the same fix as Turbo. Before, Noct-Q often had him lie or stand beside her facing the camera on these layouts, touching her but not in the pose. Now a placement with a body lying or bent over leads the prompt as its POSE FIRST line, renders on the landscape canvas (1472×1104), and, from behind, adds *He looks down at her body, turned toward her, not toward the camera*. Upright layouts (lap, lift, wall, oral, kneeling, scissors, reverse cowgirl) stay as they were on Noct-Q: placement-first gained nothing there. It drew a gap on oral 1 of 2 and swapped the room for a plain backdrop on scissors 2 of 2. Day and Story duos, no extra render time (~41–47 s a still either way on a shared queue). Duo bench, the same 14 Intimate layouts captured from the Day page, placement judged by eye. On the 7 lying / bent layouts × 4 seeds, right went from 5 of 28 to 16 of 28 and wrong from 2 to 0. Bent over and standing from behind went from 0 of 8 to 8 of 8, missionary from 0 of 4 to 2 of 4, and spooning from 1 of 4 to 2 of 4. Cowgirl went from 4 of 4 to 3 of 4, and mating press stayed at 0 of 4 (he kneels beside her). There was no new identity bleed or extra limbs. Noct-Q Fast is unchanged. Its 8-step pass is being reworked, so this fix was not shipped there. On the pass as it stands, the same change looked similar: lying / bent right went from 6 of 28 to 19 of 28, and mating press got worse.

## [v2.12.26] - 2026-10-23

- **Scene** (`/scene`, phone `/m/scene`): one shot, exactly as you want it — an optional page, not a step of the film (reach it from Play's **One scene**, the Cast page's **Scene** button or the Film menu). A scene is a Day slot on its own: Day's slot editor (setting, beat, line, pose with the 3D editor and Camera row, look, engine, clothing, group) and Day's still engine run it, so every Day still fix applies to it. Each Cast keeps a list of scenes; render as many **takes** as you like and keep the best (★); **Make it move** animates, copies moves or directs the kept take. **Open as Scene** in a Day slot's sheet copies that slot (and its finished still, as a first take) into a new scene; **Send to Day slot** puts a scene's shot and kept take on a slot of the Cast's Day. Cut gets a third source, **Scenes** — each scene's kept take, its clip when it has one. Intimate is gated exactly as on Day. Scenes sync with settings, follow Cast switches, and Cast files carry their shots (not the takes). Day's slot sheet, clothing picker and Setup sheet are now shared components (DaySlotEditor, DayClothingPicker, DaySetupSheet); Day itself is unchanged. [Guide](docs/guide-scene.md)

## [v2.12.25] - 2026-10-23

- Day moods: Raunchy is now part of Intimate. Intimate has a **Playful** toggle beside People (Solo / Mixed / Duo), on desk and phone: on, the adult beats are the crude sexual comedy Raunchy had (wardrobe fails, slapstick, accidental flashes), with its own mood lines; off, Intimate as before. The Mood list is Everyday, Suggestive, Sport, Vacation, Intimate (plus the themes). Playful is stored as its own setting (`intimatePlayful`) beside the People mix, and it rides with the Day when it is parked under a Cast, kept on an episode or saved in a Cast file. A Day saved as Raunchy (the live Day, Days parked under other Casts, episodes and Cast files) opens as Intimate with Playful on, and Continue as a story still starts Story silly / raunchy from it. Story's own Raunchy rating is unchanged, and Intimate still needs the server's NSFW setting. The planner runs Intimate · Playful exactly as it ran Raunchy: on 30 seeded Suggest day boards (Intimate and Raunchy, Solo / Mixed / Duo, 5 seeds) built for 4 engines (Edit 2511, Rapid AIO NSFW, Qwen-Image 2.1 Turbo, Klein 9B), all 720 slot prompts built by the previous release from a Raunchy or Intimate Day and by this one from Intimate with Playful on or off are byte-identical, and so are the boards. New unit tests compare every Intimate and Raunchy beat (all slots, all mixes) the same way

## [v2.12.24] - 2026-10-23

- Qwen-Image 2.1 Turbo, adult two-person stills: the two bodies are placed together more often. Before, Turbo often stood or knelt him beside her facing the camera, with a gap between them, on lying and from-behind layouts. Now the recipe's own placement (where each body goes) leads the prompt as its POSE FIRST line, ahead of the face rules, said once. A placement with a body lying or bent over renders on the landscape canvas (1472×1104) instead of portrait. A from-behind placement adds _He looks down at her body, turned toward her, not toward the camera_. Applies to Day and Story duos on Turbo only, at no extra render time (~9 s a still either way). Duo bench, 14 Intimate layouts captured from the Day page (`scripts/pose-bench/capture.mts --mode duo`), placement judged by eye. On the 7 lying / bent layouts (missionary, mating press, cowgirl, prone, spooning, bent over, standing from behind) × 4 seeds, right 4 of 28 → 21 of 28, wrong 3 → 0. Spooning, bent over and standing from behind were right 12 of 12, from 0. Mating press still kneels him beside her. The 7 upright layouts were unchanged (lap, lift, wall and scissors still part right), and there was no new identity bleed or extra limbs. Also tried, not shipped: the two-person map through the Fun ControlNet Union (0.5 until 60%) changed placement little, opened gaps on prone and spooning, and took 35–50 s a still against ~10 s. Contact words computed from the guide's two skeletons, and placement words alone on the portrait canvas, changed nothing. Dropping her body photo changed nothing either. A gaze line on every layout broke oral 2 of 2

## [v2.12.23] - 2026-10-23

- 3D pose lift: a figure lying on the floor now gets a camera height read from her picture. Before, every lying picture was read at eye level, even the mocap lying references shot from 35° above. Two cues now apply to a lift read as lying. Her back or her legs should lie along the floor. Her lengths, drawn on the level floor through her hips, should match the base body's. Through too low a camera, the lengths along the line of sight come out long. A camera read this way may not draw the picture's points more than 0.2% worse on average, or 2% at the worst joint, than the closest camera tried, unless it wins on fit anyway. Measured with `scripts/pose-3d/floor-camera-check.mts` (figures lying on their back, front and side, a knee up or propped on the elbows, seen from 0°–45° above): the read height is 11° off on average, from 20°. By height: 15° above is 6° off (11° before), 30° is 8° (26°), 45° is 15° (39°). A figure seen from the floor itself (0°) is now read from about 15° above (3° off before). The mocap lying references are 3.5° off, from 33°, and the mocap ones overall 6.0°, from 13.3°. Their height word is right for 42 of 47, from 30. Director and editor mean fit (0.55%, 0.39%), postures (106/106) and twisted limbs (0) are unchanged. A lying lift takes ~550 ms in Node, from ~300 ms; all the references together take 12% longer. As before, the estimate never changes the camera words.
- Pose check: when the vision model can't load (LM Studio _Failed to load model_), the check now keeps retrying for about one render. It asks ComfyUI to free memory between jobs and asks again after 4 s, 12 s and 25 s. Before, it gave up after one 4 s retry. In a live Noct-Q Day run, a _sport_ski-5_ first take sat on the grass against a kerb. Both tries failed while the next slot rendered, so the check was skipped and the still passed at 100% without a redo. The ground-sit question itself was not at fault: asked, it answers "no" (95) on that still. Rechecked on every still the question is asked on (313). It caught 98 of 102 seated bench stills and all 65 live seated first takes, with no false alarm on crouches, squats, _kneel-5_, _crouch-1_ or the 55 on-feet redos. A second question in the same call (_bottom resting on the ground or on a kerb, step or ledge?_) made things worse. It caught 68–75 of 102, and one wording flagged 13 on-feet crouches, so it was not added

## [v2.12.22] - 2026-10-23

- Pose check, ground-sit redo: the words-only redo now says which way the guide faces, because without the pose map nothing else did. A front-facing guide adds _facing the camera, her face and chest toward the viewer_; a back, side-on or three-quarter guide adds its own view words (_her back to the camera…_). Before, Noct-Q crouched _sport_ski-5_ with her back to the camera in 1 of 10 redos, and its mirrored limbs scored 31% (20% shown). Live on the Day page (_Redo pose misses once_, 10 redos per engine): Noct-Q 10 of 10 redos on her feet and facing the camera, 9 passing (70–78%). The one miss faced the camera, crouched with her hands behind her back, and its limbs scored 37% against the 40% bar. Turbo-8 passed 10 of 10 (72–77%), and _crouch-1_ matched 96–99% with no redo. Story, live: a beat posed _sport_ski-5_ sat down 6 of 6 times (Turbo-8 ×3, Noct-Q ×3). The card said _sat on the ground for the pose; Retry redoes it without the pose map_, and Retry went out without the map. All 6 stood up and passed (74–82%), and the card said _redone without the pose map_. New harness: `scripts/pose-bench/story-ground-sit.mts`. Both pose-bench page drivers now sign in when the app has auth on

## [v2.12.21] - 2026-10-23

- 3D pose editor and Director: reading the camera from a picture no longer freezes the page. That read (~0.3 s, up to ~1 s for kneel-4) now runs in a background Web Worker, the app's first. The editor opens a pose, or picks a reference or Day pose, at once with the quick eye-level lift. The figure and camera read from the picture replace it when they land, unless you have already moved, posed, undone or picked anything; then your edit stays. A newer pick cancels an older read. The Director shows _Her pose in the picture_ at eye level first, and the view and framing update when the still's camera is read. A read that lands after a Render has started is not swapped in, so the video matches what was on screen. A read is cached per picture and shared with the page, so reopening the same picture is instant. Without workers (tests, server rendering) the lift runs on the page as before; the sync lift API is unchanged. Longest main-thread task in a dev build, before → after: picking kneel-4 976 → ~180 ms, crouch-3 ~480 → ~60 ms, sit-2 ~225 ms → none, opening the editor ~285 → ~115 ms, opening the Director on a kneel-4 still ~860 → ~210 ms

## [v2.12.20] - 2026-10-23

- 3D pose lift: the camera is read from each picture as the body is lifted, instead of assuming every photo was taken at eye level. The lift looks through the camera swung from 20° below to 45° above her, with a normal and a wider lens. It goes coarse to fine, and stops at eye level unless a coarse height beats it. It keeps the camera whose lift draws the picture closest with her own proportions nearest the body's, with her back upright when she stands, kneels or sits. Every step away from eye level costs something, and a step into another height word costs more. The camera must keep her posture, add no twisted limbs, and stand above the floor she is on. The 3D editor shows her through that camera (a picture, reference or Day pose it opens or picks; not the starters), and so do the pose picture and the Director's _Her pose in the picture_. The estimate is a fitting aid, not a measurement. On the mocap references, the only ones whose camera is known, the height it reads is off by 13.3° on average against 14.1° for eye level, and its height word is right 30/47 times against 32/47. So it never changes what a still says. The rig marks the camera `estimated`, and a saved custom pose's camera words (Day / Outfit stills) read that camera as eye level with the normal lens. A camera picked in the Camera panel, or orbited or zoomed by hand, drops the mark and counts as before; old rigs have no mark. The Director's Height pick stays at Eye level. Under it, a line says when the still's own camera reads as from above or below; picking a height uses a camera of the player's own. kneel-4, shot from above and close, needed an upper arm 20% long and thighs 25% short and still drew its arm long. It now lifts at the body's own proportions from 25° above: mean error 2.15% → 1.37%, and the arm lands where the photo has it. Its worst joint is now the far ankle, at 10.2%. Over the 273 one-person references (lift-check), segments are 2.5% off the body's on average (3.3% before), and 7 figures need a segment more than 10% off (13 before). Director 2D error is 0.55% mean and 3.49% mean-worst (0.67% / 3.91% before), with 273/273 within 3% (272 before). The editor is at 0.39% / 2.91%, worst 18.1% (0.45% / 3.24% / 20.7%). Posture as filed is still 106/106, --flat 103/106, and twisted limbs 0. The camera moves for 107 of 273 photos, mostly by 5–10°; 20 read as from above, none from below. A lift that reads the camera takes about 280 ms against 40 ms in Node (worst about 1.2 s, kneel-4), and the same picture again is cached. lift-check prints the camera each pose was read with, the check against the mocap references and proportions over every figure, and takes `--fixed-camera` and `--sort camera`
- Pose check: when the vision model can't load because ComfyUI holds the GPU (LM Studio "Failed to load model"), ComfyUI is asked to free memory between jobs and the question is asked once more, instead of the check being skipped quietly
- Pose check: a still drawn sitting on the ground for a crouch or an off-balance guide (_sport_ski-5_) is redone **without the pose map**. On Qwen-Image 2.1 the map is what sat her down: stronger pose control and "never sitting" words changed nothing. So that miss alone (the vision model's "no" to _knees bent with her feet under her hips_) now redoes the still words-only. The pose words become a crouch that keeps her weight on her feet: _a low ski racer's crouch on both feet … her bottom held high off the ground, never sitting_ (a plain deep crouch for a squat guide). The redo is judged posture first. A crouched read is no keypoint miss, the same vision question decides, and a custom pose's limbs need only 40% (the words don't draw its exact joints; the on-feet crouches score 51–58% against the 75% bar). The card says _Redone without the pose map — she sat on the ground_, and the status line says _pose matched without the pose map … on her feet this time_. This covers Day's _Redo pose misses once_ and Auto-review (whose later rerolls of that slot stay words-only), plus Story, where the card says so and **Retry** goes out the same way. Outfit has no redo. First renders are unchanged. Live on the Day page (custom pose _sport_ski-5_, five slots per run): Turbo-8 sat 10 of 10 first takes down, caught 10 of 10, and stood 10 of 10 redos up, all passing at 74–80%. Noct-Q sat 10 of 10 down, caught 10 of 10, and stood 10 of 10 redos up; 9 passed (71–78%), and one, crouched on her feet with her back to the camera, scored 20% and was left for the player. _crouch-1_ still renders, matches (98–99%) and is never redone

## [v2.12.19] - 2026-10-23

- Pose check: a still sat on the ground for a crouch is now a miss. A crouch, a squat or a body leaning off its feet (the skiing pose _sport_ski-5_) draws the same flat joints as a seat on the ground, so a still sitting on the grass with her legs out matched its guide (98–100%) and passed. For those guides the vision check now asks whether her knees are bent with her feet under her hips; a clear "no" is a posture miss (_sitting, guide standing_) and the redo paths act on it. Pose bench: 97 of 102 seated _sport_ski-5_ stills caught (6 before), no new miss among 446 other bench stills (crouches, squats, floor sits, posebench3). The render itself is unchanged: every Qwen-Image 2.1 engine still sits _sport_ski-5_ down with its pose map, with or without _Stronger pose control_ or "never sitting" words
- 3D pose lift: the last three references that would not lift into the posture they are filed under, each checked against its source photo. kneel-5 (COCO) shows a man sitting low on a market floor with one leg folded flat out to the side. Its short thigh is not a misplaced point: the knee comes forward toward the camera. sport_deadlift-5 is the lockout, standing straight. Both now lift as the posture their photo shows, through a per-reference posture (`posturesForReference`, used by the 3D editor's reference picker and lift-check). The lift reads a chest pitched 55°+ forward over level thighs as a squat, not a seat, because her weight is over her feet. That is sport_deadlift-3's sumo setup, which now leans in over the bar where it used to tip back 45° in a chair. Posture as filed 103 → 106 of 106 (`--flat` 101 → 103). Director 2D 0.67% / 3.91% and 272 of 273 within 3% are unchanged. Editor mean 0.45% is unchanged; its mean worst joint went 3.23% → 3.24%, because the deadlift's leaned-in reading fits 0.91% where the chair fitted 0.46%. Limbs wrung still 0

## [v2.12.18] - 2026-10-23

- 3D pose lift: a pose whose posture is known from outside the joints is lifted into that posture rather than the one the flat pose looks like. That covers the 3D editor's reference, Day-pose and starter pickers, the editor opened from a Day slot's or Story beat's picked pose, the Director on a slot's or beat's still, and the pose picture of a photo the vision model read. Within 3% of the picture, a reading in that posture is preferred by 1% of fit. As a last resort her proportions may go to ±25% (a wide lens draws near limbs long), but only for a figure that holds the posture. The Director no longer straightens a known seated, kneeling or bent-over figure in depth: that straightening is meant for standing figures. A body tipped 45°+ back from the thighs with the hips on the floor (propped on the elbows) now reads as lying. Library (scripts/pose-3d/lift-check.mts, now lifting each reference as the pose it is filed under; `--flat` for the photo path), before → after: posture 100 → 103 of 106 (kneel-4, sport_deadlift-1, lounge_elbows-2); Director 2D 0.73% → 0.67% mean, worst joint 3.99% → 3.91% on average, 270 → 272 of 273 within 3%; editor 0.45% / 3.23% unchanged; limbs wrung 30°+ past their limit still 0
- Outfit: a seated custom-pose try-on sits her on a visible low wooden stool instead of on air (or standing, on Turbo) — the prompt names the stool and lets the plain studio hold it; its back view sits her on _the same stool as in Image 1_, legs showing (sit-2: the front on a seat 0 of 8 before on Turbo-8 and Noct-Q, every try-on since on Turbo-8, Noct-Q and Noct-Q Fast; the back view on the stool every time, where "a low stool, mostly hidden" drew a half-squat 7 of 8). Floor sitting gets no stool, front or back (a cross-legged floor sit used to get the back view's stool line)

## [v2.12.17] - 2026-10-22

- Director: a still that already shows a seat behind or under her (the vision model is asked once per still) starts with _Put a wooden chair behind her_ off, so the edit doesn't add a second one; with no vision model it stays on as before
- Copy moves: the seat edit frees ComfyUI before and after it and, out of GPU memory, falls back to the still as it is (_Done, without the seat — …_) instead of failing; an out-of-memory clip pass (Copy moves, Lip-sync, Finish…) retries next in the queue after the free — queued at the back, other renders reloaded their models first and it ran out again
- Story and Outfit camera picks: **Waist up** and **Head & shoulders** on Qwen-Image 2.1 are now cut from the still around her face, as on Day — a Story scene's Camera row (the pose check and marks check look at the cut; the scene card says when a still was kept as rendered and why) and an Outfit custom pose's camera (the back view stays full length). A try-on posed closer than full body no longer gets a shoe pass (her feet are out of frame)
- A picked Camera line at the very end of a prompt (Story stills) is recognised again: the queue's appended cues took its full stop, so nothing downstream knew the camera was picked
- Day: a posed Keep's standing picture says where it is on Day's status strip too (desk and phone) — rendering, ready, or failed with **Try again** — since Keep jumps to Day while it renders
- Outfit: the back view of a seated custom-pose try-on shows her from behind with her knees pointing away (she sits on a low stool, the backs of her calves and her heels toward the camera) — words only, no turned pose map, which drew the front of her legs again on Noct-Q
- Lint: the last 11 hook-dependency warnings fixed (Outfit's queue hooks call the setters they list; Day reads the shared settings for its vision calls through a latest ref)
- e2e: "outfit pose from a photo" no longer times out on a busy dev server (the read's on-demand code alone took ~5 s)
- Director / 3D pose lift: no more lump at her hip or shoulder in "her pose in the picture" (the driving video's first frame). A straight leg or arm that the picture showed bent a few degrees the wrong way was turned all the way round so it could bend the natural way, which wrung the hip skin into a blob (the test still's thigh was turned 188°). Now the limb stays straight, or bends the natural way with a small swing if that lands nearer the picture. A limb that no natural bend fits is settled within its twist limit (+10° for a leg, +22° for an arm), as near the picture as it can get. Library (scripts/pose-3d/lift-check.mts): 83 limbs wrung 30°+ past their limit before, none now; Director 2D 0.65% → 0.75% mean, 272 → 269 of 273 within 3% (the limbs no longer reach readings only a wrung joint could)
- 3D pose lift: a figure lifted from a picture gets her own proportions (`scale`: upper arm, forearm, thigh, shin), within ±10% (±15% when the base body's lengths cannot read the picture's posture), so limbs no longer have to swing toward the camera just to look as long as the picture shows them. The editor, saved rigs (missing = the base body's), the pose picture and the Director's stage draw them, with the skin stretched along the bone rather than thickened. The Director eases her back to the body's own proportions over the first move, and the starters keep the base body. Library (scripts/pose-3d/lift-check.mts), without → with: Director 2D 0.75% → 0.73% mean, worst joint 4.21% → 3.99% on average, 269 → 270 of 273 within 3%; editor 0.48% → 0.45%; limbs along the line of sight 46.3% → 42.1%; posture 101 → 100 of 106 (sport_deadlift-1 reads standing; its Director 2D error falls from 2.9% to 0.8%)

## [v2.12.16] - 2026-10-22

- 3D pose lift: the picture's own posture (standing, kneeling, lying…) picks which way each leg points in depth, and may move her a little nearer or farther, so a standing picture no longer lifts into a figure "sitting on air" (library: 100 of 106 poses in the posture they are filed under, up from 96; 2D fit about the same)
- Director: a beat that sits down puts a seat into the still first (Copy moves draws the room from the still; a chair only named in Place left her sitting on air) — a wooden chair, a sofa when she sits back, or the seat Place names; one checkbox, on by default
- Director: a walk toward the camera keeps her feet clear of the bottom edge (a safe frame for the whole move), and the clip always starts on the still's framing (a first frame further back made Copy moves scale her up and walk her out of the picture)
- Outfit: the back view of a custom-posed try-on keeps the pose, seen from behind (turned pose map + words), instead of standing
- Outfit: Keep of a custom-posed try-on also renders her standing front on in the same outfit; Day and Story start from it once it lands (the posed picture until then); older posed Keeps offer a one-tap _Make a standing picture_
- Day camera picks: **Waist up** and **Head & shoulders** on Qwen-Image 2.1 (Turbo-8, Noct-Q…) now give a waist-up / head-and-shoulders still — the take is cut around her face to the shot and enlarged back to its size (1–6 s, no re-render; `/api/shot-reframe`), and Face finish and the checks look at the cut. 2.1 drew these picks thigh-up at best whatever the prompt said (camera bench: words, a square canvas or a cropped plate reference got no closer); 24 of 24 bench stills cut right on both engines, and the pose check passes every cut still (legs out of frame are not a miss)
- Settings → Prompt quality → **Stronger pose control (slower)** (off by default): on the Qwen-Image 2.1 engines a one-person pose you made (joint editor or a photo) also steers the render through the Fun ControlNet Union (0.5 until 60% of the steps) — about 7 in 10 hard poses right instead of 5 in 10, at 2.5–3× the render time. Says so and stays out of the graph when ComfyUI lacks the Union nodes or file; the file is in Settings → Models
- Qwen-Image 2.1 converter: the Fun ControlNet Union is applied after Noct-Q's sampling shift, not before it (it bypassed the shift = 3)

## [v2.12.15] - 2026-10-22

- Next.js 16.4.2: fixes the critical image-optimizer advisory (GHSA-2464-fhr4-w9xw) and a Server Actions DoS
- Pose 3D lift: standing figures stand upright in depth; the head faces the way the picture shows
- Director: the mannequin starts in her pose from the still, seen through the still's camera

## [v2.12.14] - 2026-10-22

- Day duo stills on Qwen-Image 2.1 (Turbo-8, Pruna-8, Fun-Acc 4, Noct-Q, Noct-Q Fast): her full-body plate no longer goes into the graph twice (cut-out as Image 1 and the same picture again as Image 3); the extra body plate only rides next to a face crop

## [v2.12.13] - 2026-10-22

- Director: keep the head level when starting from her pose in the still
- Director: docs, e2e (Day, phone width, Gallery), preview fitted to the video's shape
- Director: pose a Cast member through beats on the 3D body and render it through Copy moves
- Noct-Q Fast engine: Noct-Q in 8 steps on er_sde + linear_quadratic (~6 s a still)

## [v2.12.12] - 2026-10-22

- Pose words: the joints decide crouching vs kneeling; custom-pose limb cutoff 0.75
- Pose bench: eye labels for the rebuilt custom-pose words (rebuild-labels.json)
- 3D pose editor: the starters (Stand, Sit, Kneel…) open facing the camera.
- Docs: the pose editor's Camera panel, the slot sheet's Camera row, and which camera wins
- Camera panel in the 3D pose editor; Camera row on a Day slot / Story beat
- Pose bench capture: survive a cold dev server's Fast Refresh reload (warm-up reload, re-read Day state, re-queue when nothing was sent); BENCH_DEBUG streams the browser console
- Camera picks reach the still: one Camera line on Day, Story and Outfit, nothing contradicting it
- Camera picks: one four-part camera (height, direction, shot, lens) for the 3D pose, slots and beats
- Pose 3D: a 3D pose editor replaces the wireframe one (still a toggle away)
- Pose 3D: rig maths — OpenPose projection, IK with joint limits, lifting flat poses
- Pose 3D: CC0 base bodies for a 3D pose editor (Blender Studio's Human Base Meshes, rigged)
- Language-model requests wait at most 4 minutes for an answer to start (LLM_REQUEST_TIMEOUT_MS), then fail with a plain reason.
- Pose words: one posture model for custom poses (lying side, squat, bend knees, strides, held limbs)
- tsconfig: leave the pose bench's capture script out of the app type check (it imports e2e helpers, like the screenshots script) — main's build failed on TS6307.
- Pose check: custom poses also miss on their limbs (limb score under 0.8)
- From a photo: crop the person to fill the pose guide; keep the vision posture read with bystanders
- Day custom poses: POSE FIRST on Edit 2511, hand off-plate poses to 2.1, no relaxed stance on custom lines
- Pose bench: measure custom poses and From a photo through Day's real code.

## [v2.12.11] - 2026-10-21

- npm run screenshots: retake the README screenshots with Playwright, and retake them.
- Phone Day registers Queue the Day / Animate all in the command palette, like desktop Day.
- Gallery card menu on the shared ActionMenu: a portal mode for menus in clipped grids.
- picker-qwen21 test: the full inventory shape installedComfyModels now takes.
- Engine picker: installed engines first, the rest under one collapsed Not installed group.
- Qwen-Image 2.1 stills with two or more references always sample at cfg 1.
- Docker ships ffmpeg 9 so WAN's animated WebP clips decode in the container.

## [v2.12.10] - 2026-10-21

- picker-qwen21 test: pass the full inventory shape (the build's type check failed).
- Qwen-Image 2.1 engines read as installed from their own files: Noct-Q showed as not installed in Docker.
- Copy moves, Dance to music, Lip-sync and Upscale to 4K run as background jobs; Day and Story cards show the job's progress.

## [v2.12.9] - 2026-10-21

- Qwen-Image 2.1 Noct-Q: a new engine for uncensored stills, tested on the player's own Day graphs before adding it.

## [v2.12.8] - 2026-10-21

- Clip tools read WAN clips in Docker: "Make more realistic failed — Could not read that clip."

## [v2.12.7] - 2026-10-21

- e2e: Settings' service-discovery test clicks Look for them until the search request goes out. A click that landed while the Settings shell remounted the card was dropped (no /api/discover-services at all), which failed the test about one run in three before this branch and more often with the per-tool banner's new timing.
- Story scene menu in groups like Day's: Redo, Touch up the still, Make it move, The clip (ShotCardMenuGroup); every action, label and test id unchanged. Story guide and features updated.
- e2e: the palette finds Download models, the inference engine, Webhooks and Prompt style (by "render realism"), and on Day lists New Cast member and runs Open Story.
- Play boundary: own the files split out of PoseJointEditor
- Memoize the small per-card leaves Day and Story boards redraw
- Hand-built modals move onto ui/Dialog
- Split PoseJointEditor along its seams; memoize the pose pickers and top view
- Clip jobs: the shared job store reads a missing-models error by shape instead of importing Play's heavy-graph-server (Play boundary).
- Clip jobs: failures in plain words (friendly-error), the missing files from MissingModelsError; docs on the tray's progress, Cancel and Retry and the job API; fix-area spec points at the archived checklist.
- Type tokens for tiny text: text-2xs / 3xs / 4xs
- First-run setup has one owner and one dismiss. A new player could meet five setup surfaces (welcome, first-queue modal, dashboard checklist, goal chooser, a banner on every tool page), each pointing at Heal & ready in other words, and dismissing one left the rest.
- Button: pill, overlay, icon and link variants; migrate hand-styled buttons; lint rule
- Clip jobs: Sharpen & smooth and Make more realistic run in the background with progress, Cancel and Retry, and survive a reload.
- Plain-language errors: one friendly-error helper behind every API error, no stack frames or ffmpeg dumps in responses, LLM-down notice
- Settings search finds every tab and section by name, plus Models, finishing tools, the inference engine and Heal & ready. Tabs only matched their label and description, so in Simple or Play the three tabs not listed (Automation, Advanced, Users) couldn't be found; each tab now has its own words (and ComfyUI's, its section names), and every tab not already listed shows once you type. New hand-written entries: Download models and Finishing tool models (Sharpen & smooth, Copy moves, Lip-sync, Relight, Upscale, Make more realistic) open Models; Inference engine (ComfyUI or cloud) opens the engine section, which Castcut labels Generate & Video engine and which now also answers to inference; Heal & ready jumps to its button on Overview.
- Command palette: a registry for feature and page actions, and Play's in it. The palette had eight actions of its own and none of Play's.
- Confirm or undo on destructive actions that had neither
- Film header More menu on ActionMenu
- Every window.confirm in components and hooks asks in the page (confirmAction)
- "Render realism" / "Render style" is now "Prompt style" wherever it's shown (Settings → Prompt quality, the Engine summary line, More, Overview's Quality card, Changed from defaults, Settings search, the Play guide), so it no longer reads like the new Make more realistic clip pass. It steers the prompt (Off, Realistic, Hyper-realistic, Anime), which the new name says. Settings search now jumps to the control (#settings-prompt-style) and still finds it by realism, photoreal or anime. Labels only: the stored key stays renderRealismMode.
- Copy prompt pair moves off Ctrl+Shift+C (the browser's inspect element) to Ctrl+Alt+C. A stored binding still on the old default moves with it, once; a combo the player chose is kept. Combos read Alt/Option, and letters also match by physical key, since Option changes the letter on a Mac. The cheat sheet names actions (Copy prompt pair, not copy-pair), stops listing the palette twice, and says where to change combos (Profile → Keyboard shortcuts).
- Sidebar nav: navigate handlers on the links, not wrapper divs
- Film cut shot list: keyboard reorder on the grip; Poster / Overlay in the shot's ⋯ menu
- Mobile: cut picker + badge visible on touch; queue recents grid responsive
- Theme tokens for hard-coded colours on themed surfaces
- Shared Dialog and ConfirmDialog in ui/, with confirmAction() and a z-index scale
- docs: Make more realistic, grouped Day card menu, Gallery clip tools; archive old release notes
- Loading states: skeletons instead of plain "Loading …" captions

## [v2.12.6] - 2026-10-21

- Qwen-Image 2.1: every one-person Day pose natural. Swept all 72 layouts (postures, everyday, sport) through Day's own prompt code and the 2.1 converter on the full plate, two seeds each, and fixed what read wrong:
- Remove the Qwen-Image 2.1 Turbo Uncensored engine (from v2.12.5): it loaded Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf as a diffusion model, but the file is a text encoder — its GGUF header says qwen3vl, Qwen3-VL-8B-Instruct-Abliterated-Uncensored, 8.2B (the model Qwen-Image 2.1 reads its prompt and pictures with). Any still queued on the engine would have failed. It can't simply become the 2.1 text encoder either: ComfyUI-GGUF loads a GGUF encoder's vision part (mmproj) for qwen2vl only, so 2.1 would lose the plate and outfit pictures. Reverts 912b0acc.
- Day shot card menu in groups: Redo, Touch up the still, Make it move, The clip. Fifteen actions sat in one flat list with re-render, still edits, clip makers and clip finishing mixed. Grouped in the order a shot is worked on, under small headings with a line between; a group with nothing to show is left out, so an unfinished slot keeps a short menu. ShotCardMenuGroup (ui/ShotCardMenu) is there for Story's and Outfit's cards too. Every action, label and test id is unchanged.
- Qwen-Image 2.1 Day stills start from the full plate, not the straight-on face crop.
- Qwen-Image 2.1 one-person stills: less catalogue lineup, no owl-turned heads.
- Qwen-Image 2.1: the pose words lead, POSE FIRST, for custom poses and in every mood. 2.1 takes no pose map, so the words are the only pose it gets; a custom pose's words (joint editor, a photo, My poses) sat in the recipe's Pose: sentence mid-prompt and the POSE FIRST line was skipped for them, and adult moods skipped it too (Edit 2511's rule, measured with its map). On 2.1 a custom pose now opens the prompt (and stays in Pose:), and planned poses lead in every mood. Edit 2511 and the map engines are unchanged.
- Joint editor poses say what the chips set: 71/101 -> 87/97 reachable chip cases right.
- Make more realistic keeps faces: the graph ran WAN's generation shift (8), which bends the schedule so a 0.2 strength started at 0.67 noise and 0.3 at 0.77 — light and medium both gave the Cast a new face and lit the night pool up. Shift 1 makes the strength the noise the clip gets: on the 10 s pool clip (same seed) medium now keeps her face, lips and the dark night, and still gives the water a real tiled floor and caustics.
- Pose words: a photo's posture from the vision model, and three fixes to the words custom poses send.

## [v2.12.5] - 2026-10-21

- Qwen-Image 2.1 Turbo Uncensored (8-step) (removed in v2.12.6: the file is a text encoder, not a diffusion model): a new engine in the model picker that runs Turbo's 8-step schedule and recipes on the player's own full Turbo finetune, Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf (16.4 GB), loaded with ComfyUI-GGUF's UnetLoaderGGUF and no base or Turbo LoRA. The id ends in turbo-8, so every Turbo rule applies; the runtime names the GGUF (qwenImage21TurboUnet) through the queue, preview and requeue paths. Settings lists it as a bring-your-own unet (no download link) and asks for the ComfyUI-GGUF pack. The int8 Turbo engine is unchanged.
- MiniMax-H3 clips past the default length (124 frames, ~5.2 s): no more music under motion clips or babble after a line. H3 makes its sound in the same pass as the picture and nothing steered it, so a longer clip with no spoken line drifted into music and a talking clip filled the seconds after its ~5 s line with speech-like gibberish. Past the default, a clip with no line is now silent (as LTX's are; Add sound gives it the place's sound), and a talking clip's prompt ends by saying the line is said once, then the person stays quiet with the mouth closed and only room sound is heard. Default-length clips are unchanged. Day's Animate sheet says so under Length.
- Make more realistic: a second pass that re-renders a finished clip at low strength on WAN 2.2 low-noise 14B (fp8, 4-step LightX2V LoRA), so waxy skin, CGI water and over-smooth detail become real texture while motion and framing stay. Clips longer than WAN's 81 frames render in overlapping chunks that ffmpeg crossfades back together with the clip's own sound (checked on a 243-frame clip: 243 frames out, seams frame-exact). Offered in Day's and Story's clip menus next to Sharpen & smooth, and the fp8 model is in Settings -> ComfyUI -> Models.
- Lib refactor, step 4: the rest of src/lib moves into domain folders (1,117 files: queue/, prompt/, pose/, wardrobe/, settings/, storage/, app/, server/ and 30 more; tests spanning many features in **tests**/). Only the build tooling scripts import stays at the root. PLAY_LAYER_RE drops the flat Play names (the Play set is unchanged, 703 files); the catalog generators point at wardrobe/ and scene/; docs/architecture-boundaries.md gains a Lib layout section. The packed core carries 797 re-exports at the old paths, and Prompt Studio type-checks against it as before.
- Lib refactor, step 3: the ComfyUI pipeline, Gallery and workflow libs move into comfyui/, gallery/ and workflow/ (398 files). The packed core carries 212 re-exports at the old paths; Prompt Studio type-checks against it as it did before the moves.
- Lib refactor, step 2: Play's lib files move into folders: play/, story/, film/, cast/, fitting/, look/ (200 files; dress plates join day/, Cut's room joins film/). PLAY_LAYER_RE names the folders. scripts/move-lib-files.mts takes a move map, stops on any move that would change a file's side of the Play boundary, and records each move in architecture/lib-moves.json; pack-core writes a re-export at each old path of a shipped file, so Prompt Studio's prompt-studio-core/src/lib/... imports keep working.
- Lib refactor, step 1: Day's 108 lib files move into src/lib/day/ (day-planner.ts -> day/planner.ts). scripts/move-lib-domain.mts does the move: git mv, then every import, import(), mock.module path and src/lib path string that points at a moved file. Paths only, no logic changes.

## [v2.12.4] - 2026-10-20

- Fix check:core: the shared runtime read Day's settings (tools.day), which the core package doesn't have. Play now answers a 'render.keepPickedEngine' app flag ("Pick the best engine per pose" off); unanswered (the classic app) keeps the old hand-offs.
- "Pick the best engine per pose" now governs every engine hand-off. Off (the player's setting), Qwen-Image 2.1 still sent nude sex-pose duos to Rapid AIO NSFW twice over: Day's routing (penetrationEngine) and the 2.1 converter keeping penetration duos / face-down nude solos on Rapid's model. Off now: resolveDayStillModel handOffs:false keeps the picked engine (2.1 sex poses, 2511 adult nude), and the runtime sets qwenImage21KeepEngine so the converter renders every still on 2.1 (Story too, which shares the converter). On: the hand-offs run as before. Switch tooltip says so.
- Qwen-Image 2.1 LoRAs in Docker. Without COMFYUI_ROOT the scan only has ComfyUI's /view_metadata, and every 2.1 trainer tag (qwen_image_2, qwen_image_21, Qwen-Image-2.1/lora) read as the 20B Qwen family, so the picker still said "No LoRAs look compatible" and offered nothing. Metadata now splits 2.x from 20B (qwen_image / Qwen-Image/lora / qwen_image_edit / 2509-2512 stay qwen); label-less files named qwen21_ / qwen-image-2.1 count as 2.1. Checked on the player's 87 LoRAs with no models folder: all 13 2.1 files read as 2.1, no 20B file does, same 10 offered.

## [v2.12.3] - 2026-10-19

- LoRA picker: offer ComfyUI files made for the engine that aren't in the library. Qwen-Image 2.1 Turbo showed "No LoRAs look compatible" because the player's 13 downloaded 2.1 files were never added to the library. When the list is empty, the picker scans ComfyUI files missing from the library and offers "Add all N" for the engine's family (added off; Lightning/Turbo/Fun-Acc/N-step speed LoRAs left out). Also: entries tagged Qwen from metadata alone are rescanned (2.1 LoRAs whose trainer said qwen-image), and unscanned qwen21_/qwen-image-2.1 names match 2.1 engines only.

## [v2.12.2] - 2026-10-19

- **Day: clip Length in the Animate sheet.** Pick the default length or +2 / +4 / +6 s; the choices show the clip's real length on its engine (WAN, LTX-2.5, MiniMax-H3), the prompt names it ("8s clip"), and the last pick is remembered. Animate all keeps the default.
- **Qwen-Image 2.1: adult poses fixed.** Two-person sex layouts (lap, kneeling, bent over, wall, spooning, missionary…) had slipped back onto 2.1, which seats the pair side by side — the hand-off to Rapid AIO NSFW only fired with a pose map, and 2.1 sends none. Day now hands those stills to Rapid NSFW with its two-person map and recipe (lap 4/4, kneeling / bent / wall / spoon 2/2 each vs 0/8 on 2.1); oral and touching duos stay on 2.1. Solo fixes on 2.1: on her back with a knee or both knees up, the side camera hid a leg (6/6) — now seen from the foot of the bed, both legs 6/6; bent over the bed and on all fours came out kneeling or standing upright (0/6) — a line naming the angle of her body gets both 6/6.
- **Qwen-Image 2.1: body plate on nude two-person stills.** Like nude solos, an oral / touching duo now takes the lead's undressed Cast plate as one more picture for her figure, build and marks (28 test renders: no pasted photo, wall or extra person).

## [v2.12.1] - 2026-10-18

- **Anatomy finish removed; Qwen-Image 2.1 LoRAs are the player's choice.** Day no longer re-renders a woman's crotch with the anatomy LoRA after a nude solo still — nothing loads that LoRA on its own any more. Instead, Qwen-Image 2.1 renders now load the 2.1 LoRAs you switch on in the LoRA picker (they used to be dropped): 2.1 LoRA files are recognised as their own family (32 blocks; the 20B Qwen ones have 60) and offered for 2.1 engines only, and a file first recognised as 2.1 starts switched off, so none joins a render unless you turn it on.
- **Qwen-Image 2.1 Turbo: less moiré on fine texture.** Turbo stills now sample with `er_sde` instead of `euler_ancestral`, whose fresh noise each step sometimes left a fine crosshatch on skin, denim and knits. Same 13 Day beats × 3 seeds: the grid pattern was lower on 32 of 39 (strong cases 5 → 1), the Cast's face closer on 21 of 36 (median distance 0.239 → 0.207), brightness and poses unchanged. Canvas sizes were already right for the model (multiples of its 16 px grid); smaller / larger canvases and the full bf16 model did not change the pattern.

## [v2.12.0] - 2026-10-18

- **Cut: a tidier options panel.** The options are five foldable groups — Format, Picture, Timing, Sound, Text & logo (and Story) — each with a one-line summary of what is set. Inside, labels and controls line up in rows; shape, size and crossfade are segmented choices, on/off options are switches with a short note, music start / fades and a music link fold away. Cut film sits at the bottom with Export for an editor and the subtitles under it.
- **Cut: the monitor matches the export** — Follow faces crops in the monitor too (the render's own face path, /api/cut/reframe), and J / L cuts play there (the clip's sound on its own player before / after its picture).
- **Cut: New take** — the picked shot rendered again with a new seed (its exact graph, via the Gallery); the take stands in when ready, Remove / Ctrl+Z brings the old one back.
- **Cut: timed subtitles + .srt** — spoken lines and narration split into short phrases, shown one after another while someone is actually speaking (found with silence detection); after a cut, **Subtitles (.srt)** downloads the same cues timed to the film.
- **Cut: overlays** — per shot, a lower third (a name or place and a smaller line, fading in and out) and a picture in a corner; **Add a logo** puts a watermark over the whole film. Shown in the monitor and the render.
- **Cut: hand-set pan and zoom** — a still's move can be _from… to…_: pick its start and end framing (whole picture, closer on the centre / top / a corner…), eased, kept on the picture when it is letterboxed.
- **Cut: Make a reel** — a 15 / 30 / 60 s vertical reel of the film in one step: shots picked evenly across it (clips first), clips trimmed to their middle, hard cuts, faces followed, subtitles on, on the beat with music. The full edit is saved as a _Full cut_ version first.
- **Cut: Export for an editor** — a .zip of the cut for Final Cut, DaVinci Resolve or Premiere: the media (animated WebP clips as MP4), an FCPXML and a CMX 3600 EDL timeline, the music under it, and the subtitles.
- **Cut: Smooth motion and Sharpen** — clips made at 16 / 24 fps get RIFE's in-between frames (ComfyUI core, ~10 s a clip) so motion stops stepping; a light sharpen over the finished film.
- **Cut: Follow faces.** A vertical or square cut no longer crops every wide shot at the centre: each shot's crop is placed around the face, and through a clip the crop moves with it (faces found every ~1.5 s, smoothed, held still when they barely move). On by default for vertical / square.
- **Cut: Make longer.** A clip that's too short carries on in the same shot by +4 / +8 / +15 s (a Day clip from its own scene and render, others on LTX-2.5 from their last frames). It renders in the background and takes the clip's place, with its settings, when ready; removing it brings the original back.
- **Cut: Generate a shot.** Type a missing shot or B-roll ("waves rolling onto an empty beach at sunset") and it is rendered in the film's own shape — a picture (Qwen-Image 2.1 Turbo, ~15 s) or a moving clip (that picture animated on MiniMax-H3 / LTX-2.5, ~1.5 min) — and placed after the picked shot, muted. Added shots are tagged _Added_ in the shot list. Fix: a locked latent size on Rapid AIO from words is no longer snapped to square.
- **Cut: sound mixing.** The music can start partway in (skip its intro), fade in, and fade out over a set time; **Add ambience** loops a room tone / rain / café track quietly under the whole film at its own level. Clips get **J / L cuts** — hear a clip before it is seen (sound in early) or keep hearing it over the next shot (sound runs on), from the clip's own sound beyond its trim.
- **Cut: speed, reverse, freeze frame and editor keys.** Each clip gets a speed (0.25×–4×; under 1× is smooth slow motion with frames made in between, the sound paced with it) and Reverse. **Freeze frame** holds the clip's frame under the playhead as a 2 s still right after it. New keys: S split, I / O trim in / out at the playhead, J / K / L back a shot / pause / play, , . one frame, F freeze frame, D duplicate.
- **Anatomy finish (Day, Qwen-Image 2.1).** Turbo draws women's genitals malformed; an anatomy LoRA fixes that but moves the pose and face when it touches the whole render. Now a woman's nude solo still is kept exactly as rendered and only the crotch is re-rendered with the LoRA (found from the pose read, colour-matched, blended under a soft edge) — pose and face pixel for pixel the original's. Runs automatically after Face finish; needs the FemaledVaginus-NSFW LoRA for Qwen-Image 2.1 (Civitai 2986844) in ComfyUI models/loras, else skipped.
- **Cut: film look and shot match.** Pick a look for the whole film (Natural, Warm, Cool, Filmic, Vivid, Faded, Black & white) with a strength slider, and **Match shots** (on by default) moves each shot's colour and exposure toward the film's own, so AI shots made separately cut together as one film. The live monitor shows it as you edit (the same colour matrices as the render).
- **Room photos reach more stills.** A Cast's room photo now goes into clothed **Rapid** stills (short scene recipe; the room named first: 8/8 the exact room), clothed **two-person Edit 2511** stills (the photo takes the pose map's place: 8/8 through the app's own graphs) and **Intimate / Raunchy two-person Rapid** stills (6/6, poses the same as without it). The photo's ReferenceLatent is what carries the room — the text encoder alone gave only its colours. The long Outfit Keep brief (Rapid ignored the room 0/12) and the two-skeleton adult brief keep their pose maps.
- **Room photos as a fourth picture.** Where Image 3 is already taken — a three-person still's third face, or the Intimate / Raunchy two-person brief that draws two skeletons — the room photo goes in as Image 4 (its reference latent carries the room). Live: three-person stills 8/8 the exact room, three people in their own clothes; two-skeleton duos 4/4.
- **Qwen-Image 2.1 draws clothed two-person stills itself** (they went to Rapid AIO: on the old long brief and Pruna sampler, 2.1 fused couples 6/6). On the couple recipe with the layout's cue in words and no pose map, Turbo kept two distinct people in every still (56 renders) with the partner's face and both outfits; a selfie holds the phone out (8/8, 0/8 without the cue), a head rests on his shoulder, a slow dance holds. Through the app, 16 Everyday + Vacation couple beats: about 15½/16 shown (Edit 2511: 15/16).
- **Night sweep fixes (Qwen-Image 2.1 Turbo, ~350 sampled beats):**
- Adult stills lying on her back now always get the lie-flat fix — the source prompt names its pose map "the second image", which read as a second person, so 3/3 on-her-back beats in the sweep half sat up. One person is now told by the pictures attached (no partner face, no two-person map).
- Lying on her side on a couch / sofa: a side-lying line on the landscape canvas — sitting 3/3 → lying along it 3/3.
- A sport beat's own sport wins over the place: "clearing a hurdle" on a "trail path with kicked gravel" got a cycling kit and helmet; hurdles and mid-sprint read as running.
- Shadowboxing / footwork gets a guard stance (fists up, knees bent, bouncing) instead of no stance line — she stood still in the ring.
- Vacation stills whose scene brings its own clothes (swimsuit, robe, sleepwear) no longer carry the picked outfit's picture — the words said swimsuit while the dress packshot rode along, and 2/3 pool / paddleboard stills came out in the dress. On 2.1 a plain "swimsuit" also gets a bold colour (it came out skin-toned 4/4).
- Two people sharing a task (cooking, a laptop, a menu, breakfast, coffee, dancing, karaoke on one mic, baking, a board game) each get a job of their own on Qwen-Image 2.1 — "one of them stirs the pot, the other leans in tasting" — instead of standing side by side facing the camera: 9/10 doing the task vs 1/10.
- Sport stills on Qwen-Image 2.1 no longer print "SPORT KIT" across the jersey (the brief's capitalised label; 3/6 → 0/6, jerseys still team kit).
- "Surveying the kitchen counter" needs a kitchen (it was set on a park lawn); "at the bathroom mirror" / "brushing teeth" needs a bathroom (one was set on a night rooftop).
- Nude solo stills lying face-down render on Rapid AIO NSFW when Qwen-Image 2.1 is picked (like penetration duos): Turbo turned her onto her side 0/9 whatever the wording, canvas or camera; Rapid lay her face-down 3/3.
- Qwen-Image 2.1 Day stills now always carry her full body: the Cast plate is dressed in the outfit the Day picked for itself too (it was only dressed for clothes or shoes you picked), and the dressed plate rides as the clothing picture. With only the face crop the body came from words — a Cast whose traits don't spell out her figure lost her sleeve tattoo 6/6 and slimmed to "average"; with the dressed plate, tattoo 6/6 and her own build.
- Nude one-person stills on Qwen-Image 2.1 carry the Cast's undressed plate as Image 2 for her body (they had only the face crop, so the body came from words): her own figure and tattoo 8/8 vs slimmed with the tattoo lost or moved, no underwear 8/8. Face-down beats stay on Rapid without it.
- Clothed two-person stills on Qwen-Image 2.1 carry the lead's dressed plate (or her Outfit Keep) as the third picture for her body and outfit: with only the two faces her figure and tattoos drifted and the dress went generic; with it her build, tattoo 8/8 and the exact dress — verified end to end on ComfyUI (9/9 two people, nothing pasted from the plate).
- A Cast partner on a clothed Qwen-Image 2.1 duo gets their own body picture too: their Outfit Keep, else their Cast plate dressed once in their kept outfit (cached). The outfit words defer to it ("he wears the outfit shown in the fourth image"); a partner kitted in a pine three-piece suit wore it 4/4 (a green shirt and jeans before).
- Day stills with five or more pictures uploaded only the first four when a picture came by URL (the queue stopped at Image 4) — the partner's plate never arrived.
- Outfit try-ons and dress plates keep each garment's length and no longer say "she": a man's three-piece suit came out with shorts 2/2, now trousers 2/2.
- "Sitting at the vanity" sits her on its stool facing the lit mirror (she sat on top of the counter); the mirror shows 3/3.
- Qwen-Image 2.1: a prop the moment puts in hand ("fruit bags in hand") is carried into the pose line when a layout cue stood in for the beat (0/3 → 3/3).
- Two people "across from" each other at a table or booth now sit facing each other across it (3/3) instead of side by side on one bench facing the camera (0/3).
- "Hands on hips, chin up" is a posture, not the chin-up exercise — a studio photoshoot beat hung her from a pull-up bar.
- "On a park bench" needs a park (it was set in a bookstore); a diner booth needs an eating place.
- **More natural poses on Qwen-Image 2.1:** the showy pose wording becomes what a person would really do — a dance sways and laughs with one hand up instead of both arms overhead and a knee lifted (5/5 of the user's rooftop / street dances), "reaching for a pier railing" leans on it instead of raising an arm (2/2), a stretch keeps her feet flat. Same graphs and seeds as the user's stills; dropping the pose words altogether lost the actions (coffee, book, camera) and a "candid photo" line changed nothing. 2.1 only — Edit 2511 / Rapid keep the strong wording they need.
- **"Climbing theater steps" walks up the stairs** instead of getting the rock-climbing pose (a word between "climbing" and "steps" fell through to the climb layout) — every engine.
- **Cut: Bridge to next** — a generated clip from the end of one shot into the start of the next (first + last frame), so the film moves from one scene into the other instead of cutting or fading. MiniMax-H3 (LTX-2.5 when H3 isn't installed); a few minutes in the background, it joins the film when ready, muted, with hard cuts into and out of it. Live: the plain prompt hard-cut on H3 3/3; "one continuous shot, the place smoothly transforms…" made real transitions on H3 (she sits up as the room becomes the park, the bench forming under her) while LTX dissolved two ghosted bodies between different places. Stills and clips both work (a clip's last / first frame; animated WebP read page by page).
- **Removing the last mark, place, voice, speech setting or relationship from a Cast member works:** the Remove button did nothing when it was the only one left — the save left the field out, and the Cast store keeps a field an update leaves out.
- **Saved outfits, shoes, poses, pose packs, dress plates and the workflow library also merge item by item across devices**, the same way as the Cast: edits are stamped, deletions travel (a local "clear all data" or a backup restore records none), and a device's older copy no longer replaces the other's. Checked live: an outfit edit, an added shoe and a deleted workflow survive a stale push, reach the other browser on reload, and stay after it keeps working.
- **The Cast stays the same on every device:** the Cast (and Story's saved stories) used to sync as part of one record that a device with data of its own kept and pushed back whole, so the desktop and the phone each showed their own Cast, and either could overwrite the other's edits on the server. Now they merge person by person: the server merges every push with what it has, and a device merges the server's Cast into its own when it starts — the newest edit of each person wins, and deleting someone carries over (with its time, so a Cast member made again after a delete comes back). Checked live with fresh browsers: a stale push no longer drops a member, a rename on one device shows on the other after a reload and survives that device's later pushes, a delete carries across.
- **Up to eight reference pictures per still:** the queue now carries eight pictures instead of four (Qwen-Image 2.1's encoder takes up to 16; engines that read fewer ignore the rest). First use: a four-person still keeps the Cast's room photo, as the fifth picture — Turbo, the same sofa beat and seeds: the exact room 3/3 (0/3 from words alone), four distinct people, the lead's face 0.33 → 0.47 (three-person stills 0.52), ~7 s more. Compose keeps its four figures.
- **Four-person Day stills (Qwen-Image 2.1):** with a third Cast member picked under **Also in this still**, an **And a fourth** picker adds one more; their face rides as the fourth picture, each of the four in their own clothes. Turbo, four group beats × 2 seeds: four distinct people 8/8, the lead's face as close as in three-person stills (median 0.44 vs 0.52); cooking, baking and games give the fourth a job too. A landscape canvas staged them better but cost the lead's likeness (0.64), so they stay portrait.
- **Qwen-Image 2.1 group stills do the thing:** "cooking lunch together" drew the three standing in a row facing the camera, nobody cooking. Each person now gets their own job, named by their picture, for cooking, baking and board or card games (cooking 2/2, baking 2/2, a board game 2/2), and every group still is told to catch them mid-moment, turned toward each other rather than lined up (walking, toasting and the sofa now face each other). 2.1 only; Edit 2511 group stills are unchanged.
- **Qwen-Image 2.1 Turbo is a 7.3 GB download:** Turbo now runs from Comfy-Org's int8 Turbo checkpoint on its own, instead of the 14.2 GB 2.1 base + 0.9 GB Turbo LoRA. Same 38 Day beats and seeds: likeness the same (mean face distance 0.309 vs 0.310), every pose kept, ~11 s a still instead of ~17 s. Installs that have the base + LoRA keep working on them (and count as having Turbo); a new install downloads only the checkpoint. Also tried and left out: the TheseAlpacas 2.1 NSFW LoRA for penetration duos (still 0/7 acts at 0.8 and 1.0) and the Consistency LoRA for Skin refine (pose kept either way, no gain).
- **Qwen-Image 2.1 Turbo samples with euler_ancestral:** same seeds, 38 Day beats: the face came out closer on 26 (median distance 0.238 → 0.205), a touch brighter (night 37 → 40), poses kept on all but one arms-up beat, no extra time. Tried and left out: CFG 1.75 with a negative (night darker, 37 → 29, twice the time) and the Glamour Realism 2.1 LoRA at 0.6 (likeness 0.25 → 0.43).
- **Qwen-Image 2.1 sport stills move:** a stance-first line with the sport layout's cue and the beat's ACTION leads the brief. Turbo, six sport beats × two seeds: the swimmer stood on the pool deck 2/2 and sprint, hockey and tennis came out upright; with the line she swam 2/2 and the others leaned into the move. The ACTION words alone were not enough (swimmer standing 2/2); the layout cue carries it.
- **Qwen-Image 2.1 night stills are brighter:** the Day night line ("lit only by the place's own lights … deep shadows") came out murky on Turbo (six night beats: brightness 32.5 vs Edit 2511's 48; adding exposure words made it darker). 2.1 now gets bright, coloured pools of the place's own light: 37, neon in the scene, the face still much closer than 2511's (0.26 vs 0.43).
- **Qwen-Image 2.1: adult stills lying on her back lie flat.** Turbo propped her up against the pillows (half sitting) on every on-the-back beat, whatever the stance said; a lie-flat line on a landscape canvas drew her flat on her back 6/6 (three beats × two seeds), no twin. Seated, kneeling and side-lying adult beats were already right.
- **The last Edit 2511 picks:** the built-in Compose recipes set only the quality now (Compose picks its engine: Turbo when installed); Skin refine offers Qwen-Image 2.1 Turbo as its pose-locked pass (two stills: pose, framing and light kept exactly, the skin matte — Klein stays the default); the model hints suggest Turbo for edit-style prompts.
- **Checked on Qwen-Image 2.1 Turbo, no change needed:** Story (11 beats: the same scenes and props as Edit 2511, closer likeness) and one-person Intimate / Raunchy stills (16/16, already rendered on 2.1). Two-person penetration stills stay on Rapid AIO NSFW: Turbo drew the pair nude but not the act (0/7 — beside or behind each other), Rapid 7/7.
- **Shoes on Qwen-Image 2.1:** the picked shoe picture now goes to 2.1 as it does to Edit 2511 (Turbo, 8 Day stills with dress + sneakers in one picture: the dress 8/8, the sneakers 8/8, every beat shown); the shoe fix pass runs on Turbo first (sneakers swapped for black strappy stilettos 3/3, the rest unchanged — as on 2511); Outfit kit thumbnails use Turbo when it is installed (else Boogu Turbo as before). The vacation face restore was already off.
- **Cast plate prepare, Film close-ups / detail shots and Widen run on Qwen-Image 2.1 Turbo** when installed (they share one engine pick). Prepare (standing, base layer, white; two photos × two seeds): 4/4 on both engines, the face much closer to the source on Turbo (distance 0.11–0.23 vs 0.28–0.54); marks (glasses + a forearm tattoo) 2/2 on both. Widen 4/4 on both; the face close-up and the detail shot 2/2 each on Turbo.
- **Clothing-photo packshots on Qwen-Image 2.1 Turbo** (Outfit's pick, now Turbo, counts as a fast extract engine): two dresses × two seeds, clean ghost-mannequin packshots 4/4 on both engines — Turbo kept a satin dress's deep V and sheen a little better, Edit 2511 a red dress's ruching.
- **Dress plates render on Qwen-Image 2.1 Turbo** when it is installed (else Edit 2511): the app's plate graph on three seeds each — the dress and the picked sneakers right 3/3 on both engines, Turbo closer to the packshot's criss-cross front straps. Plates already made stay.
- **Outfit and Compose default to Qwen-Image 2.1 Turbo too** when it is installed (else Edit 2511). Outfit, the same try-on on four seeds: the dress and its lacing right 4/4 on both engines, the pose held. Compose, a four-picture composite (subject, dress packshot, room photo, mood still): the face, the exact dress and the exact room 2/2 — 2.1 reads every reference (Edit 2511's encoder reads three); the mood picture's colour grade came through only partly. Suggestive on Turbo (14 beats × 2 seeds): no nudity leaks (0/26), beats as Edit 2511. NSFW (Intimate / Raunchy) stays on Rapid AIO NSFW.
- **Qwen-Image 2.1 stills look better:** Rapid AIO's moiré blur no longer softens them (2.1 has no screen-door to clean), daytime Day stills get a bright LIGHT line (8 daytime beats: brightness 75 → 84, the Cast's face closer), one-person stills take the slot's Camera line (low / high / wide, as Edit 2511 does) and the photo-realism tail. Tried and dropped: a portrait canvas (likeness worse), an extra sampling step (no brighter), and Sport on the short recipe with a firm kit line (Turbo still drew the plate's underwear 10/12 — Sport stays on the brief, now with the layout's action cue).
- **Qwen-Image 2.1 Turbo is the default still engine** for Day, Story and Outfit when it is installed (a pick you made stays). Rematch on today's prompts, the same 38 Day beats and seeds through the app: beats shown tied with Edit 2511 (23/24 Everyday each), the Cast's face much closer (median face distance 0.24 vs 0.53, closer in 30 of 38 stills), about 20 s a still vs 28 s. Edit 2511 still looks more cinematic and moves more in Sport; it stays the fallback and a pick, and dress plates, shoe checks and face restores keep using it.
- **Three-person stills on Qwen-Image 2.1** (they were Edit 2511 only): the third face as 2.1's third reference, opened with "Exactly three people". Turbo through the app: three different people in their own clothes 8/8, the room photo as a fourth picture 2/2; a group cooking scene came out standing in the kitchen.
- **Room photos on Qwen-Image 2.1** (clothed one-person stills): the photo as its third reference, led in the SCENE line — Turbo 8/8 the exact room (0/8 without), pose and outfit held; 2/2 through the app.
- **Qwen-Image 2.1 takes Edit 2511's short Day recipes** for one-person clothed stills (not Sport), with the POSE FIRST line (stance + the beat's action, no pose map named — 2.1 takes none). It was on Rapid AIO's long Outfit Keep brief. Through the app, Turbo, 24 Everyday beats on the same seeds: the beat shown 23/24 vs 18/24 (Edit 2511 on its old prompt: 16/24) — boot-lacing, a bike lock, a dog, a record crate, a diner booth — and livelier, better-lit stills. Sport stays on the brief: on the recipe Turbo kept the plate's underwear instead of the kit (6/6).
- **Edit 2511 draws the beat's action, not just the posture.** A one-person still's first line (POSE FIRST) gave only the stance — "she crouches low, knees bent deep" — and left "to lock a bike at the rack, keys in hand" to the Moment further down, so 2511 drew a correct crouch with empty hands: no dog, record crate, bike, bag or shoelace. The beat's Moment now follows the stance in that line: 18/20 vs 5/20 on ten such beats (two seeds each), the beats it already drew unchanged. Sitting, crouching and phone beats were the poses 2511 was being redone (and handed to Rapid) for.
- **Fix: pose maps that contradicted the beat.** An audit of every built-in Day beat's drawing against the posture its words state found seated and kneeling beats drawn lying — "sitting on the curb … knees drawn up", "sitting on the bed edge pulling on an ankle boot", "kneeling on the floor sorting board games" (place words like "on the bed" / "on the floor", "laid", "knees drawn up" outranked the stated posture) — "lying on the couch with her laptop on her stomach" drawn seated at a desk, and "walking a friend's bike" drawn riding it. Edit 2511 follows the drawing, so these came out in the wrong posture.
- **Vision model: Qwen3-VL 8B Instruct (abliterated) offered** next to NSFWVision (Settings → LLM, built-in or LM Studio), 5.3 GB vs 6.2 GB. On the app's own check prompts (40 Day stills, 18 head-count stills): wrong outfits passed 0/40 (NSFWVision 8), extra people caught 7/8 (6/8), places as good; refuses nothing. Not the default yet — the gesture, posture, shoe and marks checks were tuned on NSFWVision. Also tried: Qwen3-VL 4B abliterated (3.3 GB, extra people 3/8) and InternVL3 8B (rejected right outfits 19/40). The outfit judge now counts cream, ivory, champagne, gold and silver satin as one colour family.
- **New engine: Qwen-Image 2.1 Turbo (8-step)** — the Qwen team's own 8-step version (Comfy-Org's Turbo LoRA on the 2.1 model, the checkpoint's own schedule). Same ~20 s as Pruna, sharper, and clean on lying stills where Pruna melted or drew a twin (beach towel: 5/5 clean vs 3/5 broken). Downloads with the 2.1 files (0.9 GB). Qwen Research License.
- **Qwen-Image 2.1 Pruna: lying stills on Good use the full 30-step pass** (Best already did; Turbo stays at 8). The 8-step Pruna pass melted a beach-towel still or drew a ghost twin on 2/2 seeds; 30 steps were clean. Standing, lunge, sofa and bed poses were fine at 8 steps and keep its speed; Fast is unchanged.
- **Fix: three-person stills told Edit 2511 to follow "the pose map in Image 3"** — Image 3 is the third person's face. The POSE FIRST line now reads "all three people — …".
- **Fix: Dance to music played slow and off the beat.** Wan-Dancer's nodes time the song and keyframes at 30 fps; the clip was written at 25 fps (0.83× speed, drifting behind the music). Now 30 fps.
- **Fix: three-person stills never reached the queue** — the check excluded face-break stills, which every Edit 2511 two-person still is. Through the app now: 8/8 three different people in four scenes (park walk, cooking, wine bar, rooftop bench).
- **Sound lane** on Cut's timeline: the music's waveform against the cut (with a note when the track ends early or runs over), the spoken lines and the narration where they play.
- **Versions of a cut** — save the edit under a name and open it again (undo goes back). **Per-shot move and sound** — a still pushes in, pulls out or holds still; a clip plays as recorded, louder, quieter or muted (live encode: −14.5 dB as recorded, no sound track when muted).
- **Add shots in Cut.** **+ From Gallery** (any still or clip of the Cast, picked by picture), **+ Text card** (white words on black in the cut's size, editable on its card), **Duplicate** and **Split at playhead** (a clip in two, the second half coming straight in). Added shots are kept with the cut, undo covers them, and they reach both encodes like any shot.
- **Transitions per cut.** Each join on Cut's timeline (or each shot card's _in_) picks how the next shot comes in: Cut, Crossfade, Fade through black, Flash of white or Slide (0.6 s); unset joins keep the Crossfade option. The server encode joins with ffmpeg xfade per join (concat for a hard cut), and the lines, narration and the monitor use the same timing — live encode: 4 × 2 s stills with a dip and a slide ran 6.8 s, darkest frame mid-dip, both shots side by side mid-slide.
- **Cut's editor.** A live monitor (the cut rebuilt a moment after each change, the playhead kept) and a **timeline** of every shot as long as it plays, with its picture: click to jump, drag to reorder, drag a still's edge to hold it, a clip's edges to trim it, drag the ruler to scrub, zoom in / out. Undo / redo, and keys (Space, ← →, Alt+← →, Delete, Ctrl+Z / Ctrl+Shift+Z). Clips show the still they started from.
- **Cut is its own step.** A **Cut** tab after Day and Story (`/cut`, phone `/m/cut`): pick what goes in (Day, Story, or both in one film), watch the cut, arrange the shots, set the options (kept between visits), cut, and re-cut / export / share the Cast's films on the same page. After a cut: Watch on Cast, Start tomorrow on Day, Continue as a story. Day and Story hand off with **Open Cut →** / **Cut film →**; the Film hub's next step goes there too.
- **Shot cards you can drag.** Each shot shows its still (or the clip's first frame, playing on hover), the beat and what is said; drag by the grip to reorder (↑ ↓ stay for keyboard and touch).
- **Three people in a Day still.** The slot sheet's **Also in this still** picks a third Cast member by face, for clothed two-person stills on Edit 2511: their face takes the pose map's place and the pose is said in words. Live (a brunch table, six seeds): three different people, each in their own clothes, 6/6.
- **Dub.** Day's **Dub** translates every line and reply (your LLM) and makes the talking clips again with the lines said in that language — Spanish 2/2 and French 2/2 word-exact by speech recognition on MiniMax-H3, lips matched. **As written** puts the originals back.
- **Subtitles in the film.** Cut options → **Subtitles** (on by default): what is said in each talking clip (and the reply) — else the shot's narration — is burned in at the bottom of the picture, wrapped to three lines, for viewers watching with the sound off; with Title & captions on, the shot captions move to the top. Server encode only.
- **Narration on Story scenes.** The scene sheet has a **Narration** field with _Suggest a narration_, like Day. A written narration is said in place of the scene's first sentence, and plays even with Narrate off.
- **Upscale to 4K** (Day and Story ⋯ menu): SeedVR2 restores and enlarges a still to 3840 on the long side for a poster, a print or a wallpaper — 880×1184 → 2854×3840 in 19 s, face unchanged. The 4K still becomes the shown one; the original stays in the Gallery.
- **Built-in LLM in Docker, documented.** The Docker image can't run llama.cpp itself, and Settings → LLM said so without saying what to do. [Configuration → Built-in LLM in Docker](https://doodersrage.github.io/castcut/configuration/#llm-in-docker) now walks through it: our compose file's `llm` profile, or a plain `docker run` of llama.cpp's server container next to your own Castcut container, the `.env` lines (`LLM_API_BASE_URL`, `LLM_MODEL` / `LLM_VISION_MODEL=castcut-local`), image tags for NVIDIA, AMD, Intel and CPU, and how to check it. The Settings message links straight to it.

## [v2.11.0] - 2026-10-16

- **Cut is easier to find.** Day's _Ready to cut_ section sits in the page instead of floating over it as you scroll — no more Hide (a hidden banner took Cut options with it; a Day you hid it on shows it again). Under each film on the Cast page (Film & media → Films), **Re-cut**, **Export for an editor** and **Share for review** are buttons in plain sight instead of behind a collapsed line, and a film cut before 2.6 says why they are missing.
- **Bath stills no longer tangle a leg.** Today's knee-hold hand line also reached the bathtub stance, where her knee is already hooked over the rim — one leg with two jobs, and leg and arm knotted (your late-night bath still, and 3/3 replays). The knee-hold now applies only to knees-up floor sits; in the bath her free hand rests on the rim: two clear legs 4/4.
- **New documentation site.** [doodersrage.github.io/castcut](https://doodersrage.github.io/castcut/) is reorganised for reading, not wading: Install (desktop / Docker / source tabs), Your first film (five steps), Models (what each tool needs and how big it is), short guides for Cast, Outfit, Day, Story, Cut a film, Finishing tools and the phone, and common questions with fold-out answers on Troubleshooting. The long pages stay under Reference. The README describes the app as it is now (the classic tool table moved with the tools to Prompt Studio; the retired Look step is gone).
- **Suggest a narration.** The Day slot's Narration field has a _Suggest a narration_ button: the LLM writes the Cast's first-person voice-over for that shot, following on from the Day's narration so far (live: "Coffee grounds smell like yesterday, still clinging to the filter's edge." → "My hair sticks to my neck, but I don't stop pedaling." → "My friend's fork clinks against her plate — she's not even looking at me."). Tap again for another.
- **Spooning stills keep four legs apart.** Her knee drawn up with his legs behind hers merged legs on most seeds; a low camera at the foot of the bed with her legs together in front and his behind: no merging 4/4 (stacking her legs on his threw them in the air; a sheet over both was ignored).
- **Room photos on adult solo stills too** (Rapid): with a photo of the room (Cast → Places), an Intimate or Raunchy solo still set there gets it as Image 3 beside the pose map, and its room sentence becomes "the room shown in Image 3" — the photo's velvet sofa on 4/4 seeds of a couch still. Clothed Rapid stills ignored the photo (0/4: generic sofas), so they keep the place words; Edit 2511 clothed stills keep using it.
- **Dance to music** (Day and Story ⋯ menu): pick a song, a style (street, K-pop, Latin, Chinese classical, tap) and how big the moves are; the still's person dances to it on Wan-Dancer (Comfy-Org/Wan-Dancer, Apache-2.0 — the global model plans keyframes from the song, the local one renders 25 fps). Up to 30 s from a start point; about 10 minutes for 6 s on 24 GB. Use a full-body still with its room: a white studio plate stayed nearly still and grew a room halfway through; a Day still in a bathroom swayed, turned and stepped with the room steady. The moves are modest even at _All out_, and a turn can invent the back of the outfit.
- Long ComfyUI jobs no longer fail when ComfyUI is slow to answer while loading a big model (a single 8 s status timeout ended the wait; the clip finished half a minute later).
- **The finishing tools are on Story scenes too** (⋯ menu): Sharpen & smooth, Copy moves, Dance to music, Lip-sync, Relight and Sketch, as on Day. A relit or sketched still joins the scene's takes, pinned (the original is one take back).
- **Two people lip-sync.** Lip-sync takes a second recording for the person on the right, who answers after the one on the left (InfiniteTalk's two-speaker model; the picture is split between their faces). Checked live with her line and his silence: her mouth follows her words, his stays a listener's.
- **Sketch over a still** (Day and Story ⋯ menu): draw rough shapes and colours over the still, say what they are, and it re-renders as a photo each time you pause (an edit on the Rapid AIO checkpoint, about a minute) — a red half-circle and a stick became an open red umbrella in her hand, the rest of the picture unchanged. _Use this_ makes it the shown still; the original stays in the Gallery.
- **Places from a photo.** Cast → Bible → Places → _Photos of their rooms_: a photo of a real living room, kitchen, bedroom, bathroom or office. Clothed solo Day stills on Edit 2511 set in that room are built around it — the photo goes in as Image 3 (in place of the pose map; the pose stays in words) and the place words become "the room shown in Image 3". Live, a living-room beat on six seeds: the photo's green velvet sofa, rug and plants in all six, the kneel kept without the map, the beat's own lamp and puzzle table still there (the place words alone gave their own room every time). Other engines, duos and adult stills keep the words.
- **Fewer extra hands and melded limbs in Intimate and Raunchy stills** (Rapid). Replaying the latest adult stills on their own seeds and new ones (about 130 renders) found the extra limbs come from the wording of a few layouts, not from seeds; an anatomy line, POSE FIRST and the pose drawing each changed nothing on their own. Each hand and leg now has one job: on her back with one knee up, her free hand holds that knee (a hand on her breast doubled into a third one on the knee — two hands 12/12 across three stills × four seeds); sitting knees-up (the kitchen floor), her free arm hooks under her knee (a third hand at the vulva 3/3 → two hands 4/4, fingers inside 4/4); a standing lift says the hold Rapid draws — his arms under her knees, his hands on her buttocks (a third hand at her waist on most → 4/4); riding him on a couch, her near leg goes down to the floor and his hands hold her waist (his arm and her leg melded on every replay → 4/4); scissoring rests both of her legs over his thighs. The solo pose drawing now puts her second hand where the words do (her raised knee on her back, her breast kneeling or standing). Spooning still merges legs on some seeds.
- **Sharpen & smooth a clip** (Day ⋯ menu): SeedVR2 brings a finished clip up to 1280 on the long side and RIFE gives a 16 fps WAN clip twice the frames, its sound kept — a 4 s WAN clip 672×880 at 16 fps → 978×1280 at 32 fps in under 3 minutes. The result goes in the Gallery under the original and becomes the slot's clip.
- **Copy moves from a video** (Day ⋯ menu): film yourself, or pick any video of one person, and the still's person does the same moves — body, hands and face — on Wan Animate 2 (distilled, Apache-2.0; no pose extraction). Up to 30 s in chained segments, cut to the video's length, its sound kept on request; about 5 minutes for 5 s on a 24 GB card.
- **Lip-sync to a recording** (Day ⋯ menu): record a line in the browser or pick an audio file (your voice, a TTS file, a song) and the still's person says it, on InfiniteTalk (Wan 2.1 I2V 480p). Talking clips make their own voice; this one keeps yours. Up to 30 s, 25 fps, cut to the recording; about 7 minutes for 5 s.
- **Relight a still** (Day ⋯ menu): golden hour, window daylight, lamp at night, overcast, neon or candlelight, everything else kept — the Qwen-Image-Edit Relight LoRA on the Rapid AIO checkpoint, about a minute. The relit still is shown on the card and kept in the Gallery beside the original.
- These four check their models before queueing and say what to install (Settings → ComfyUI → Models lists them, with new kinds for CLIP vision, frame interpolation, model patches and audio encoders). A job that runs out of GPU memory frees a same-machine LLM (LM Studio, Ollama or the built-in one — they reload on their next call) and ComfyUI's cached models, then tries once more: a 14B video model and a loaded vision LLM don't both fit on 24 GB.
- **"ComfyUI is offline" checks the ComfyUI you render with, and says why.** With _Use the server's ComfyUI URL_ off, renders went to the address in Settings but the health check tested the server's own (`COMFYUI_API_URL`, or 127.0.0.1 inside Docker) — the banner said offline while renders worked. Health now checks the address renders use, the banner names the address it tried and the reason in words (connection refused, no answer in 8 s, host unreachable…), and one missed check no longer shows it: it re-checks a few seconds later and shows only after two misses in a row.
- **A built-in LLM — no LM Studio needed.** Settings → LLM → _Built-in LLM_ installs llama.cpp's server (a pinned release: Vulkan on Linux and Windows, Metal on Mac) and one vision-language model (NSFWVision Qwen3-VL 8B, or Qwen3-VL 8B Instruct) into the data folder; a model LM Studio already downloaded is reused, so on such a machine the install is a 30 MB download. Castcut starts it on the first LLM call (Story, scene ideas, spoken lines, the checks, Image → Prompt), stops it after 15 idle minutes or when ComfyUI runs out of memory, and shows its context (8K / 16K / 32K). Health shows it as idle rather than down while it's stopped. LM Studio and other servers keep working through `LLM_API_BASE_URL`; the Alpine Docker image gets a `--profile llm` llama.cpp container instead.
- **One email when your Day is done.** The "jobs finished" email went out a few seconds after each render — eight emails for an eight-still Day. It now waits until nothing is left rendering, and Day's _Queue the rest_ holds it until the last slot is queued (the queue can run dry while the next slot is prepared), so a Day is one email when its last still lands: "Your Day is ready — 8 stills finished, 1 failed", linking to Day. A single render still gets its own email; a stuck job can't hold it back more than three hours.
- **Prompt Studio owns its tools; Castcut is lighter.** Prompt Studio's own pages (Generate, Studio, ControlNet, Outpaint, Variations, Topics, Logo, Pet, Fantasy, the workflow editor, Plugins and the rest), the five API routes only they call, and the ~180 components, hooks and modules only they use moved to [doodersrage/prompt-studio](https://github.com/doodersrage/prompt-studio) with their unit and e2e tests. This repo drops the in-repo classic app and its CI job; the `core` CI job packs `prompt-studio-core` (now every shared, non-Film file) and type-checks it on its own. Also removed: 22 deprecated helpers nothing called, and the old aliases the rest of the code still used (callers now use the current names). Prompt Studio no longer shows Castcut wording (Film checks, "restart Castcut").
- **The engine setting says what it's for.** Settings → ComfyUI → _Engine for Generate & Video_ (was "Inference engine"): Film, Day, Outfit and Story always render on ComfyUI, and the setting only picks the engine for the tools under More (Generate, Video, Compose). The cloud engines (Fal, Replicate, OpenAI, Gemini, Grok, Runway, Luma) wait behind _Show cloud engines_ unless one is already picked, and the "Film stills queue on ComfyUI — switch the inference engine" banner is gone from Film, Day, Outfit and Story (switching never changed them). The classic Prompt Studio app keeps its engine list as it was.
- **No more spare pair of shoes in the room.** When Image 2 was the dressed plate (already wearing the picked shoes), the shoe photo was still pasted under it, so the pair showed twice — and lounging stills at home put the loose pair on the rug or the bed (10 of 12 on Edit 2511). One-person stills now send the plate alone and say "the heels she wears in Image 2": extra pairs 1 of 12, the right shoes on her feet 6 of 6 as before. Two-person stills keep the photo (the plate alone read as a third person).
- **The Diffusers engine is an add-on now.** It moved to its own repo, [castcut-diffusers](https://github.com/doodersrage/castcut-diffusers) (history kept), and no longer ships inside Castcut, its container image or desktop builds. Settings → ComfyUI → Inference engine → **Install Diffusers engine** downloads the release into the data folder and sets up its Python environment (Python 3.10+ and a CUDA GPU on the server, about 6 GB); until then Diffusers isn't offered as an engine and health checks don't probe it. An engine on another machine works as before with DIFFUSERS_API_URL; one installed by hand with DIFFUSERS_ENGINE_DIR. Without Python (the Docker image) the panel says to run it elsewhere.
- **Settings → ComfyUI → Models works without COMFYUI_ROOT.** When this server can't see ComfyUI's models folder (ComfyUI in its own Docker container), the file list now comes from ComfyUI's API: every model file with its size, engine group and last use. Files a custom node lists twice (GGUF's unet_gguf / clip_gguf over the same folders) count once. Deleting still needs COMFYUI_ROOT, and the list says so.
- **Dancing isn't always arms-in-the-air.** Every solo dance still was the same pose: the pose map, the recipe's pose sentence, the Pose cue and most dance beats all said "both arms raised overhead, one knee lifted". A dance now gets one of four moves (arms overhead, one arm up, a spin with arms out, hands in her hair), picked from the beat, and the map and every line of the prompt name the same one. A beat that names its own move keeps it. Live on Edit 2511, same seeds: spin 4/4, one arm up 2/2, hands in hair 2/2 read as dancing; a fifth move (elbows bent at the waist) came out as standing still 0/2 and was dropped.
- **Export Cast file keeps every look, the wardrobe and reference sheets.** The file carried the looks and outfits as records, but only one picture — the active look's face lock — so an import brought one plate (sometimes an old one), and the outfits and Wardrobe cards came in blank. Now each look's plate, the kept outfits' clothing and shoe photos, a still for each Wardrobe card and the looks' reference sheets travel in the file (larger files: about 22 MB for a two-look Cast with a sheet); import uploads them again and points the Cast at the copies. The active look stays active; older files still import as before.

## [v2.10.0] - 2026-10-16

- **Switching Cast member takes their clothes with them.** Picking another person for Day, Outfit or Film kept the previous person's look outfit — a man lead came out in the last Cast's satin dress and stilettos. Now the outfit the previous person's look put in goes, the new person's look's kept outfit comes in, and anything picked by hand stays.
- **Man leads get swim trunks.** "He wears a swimsuit" drew a man in a women's one-piece or bikini top on Vacation beach and pool stills; swimsuit / one-piece / bathing suit now read as swim trunks for a man lead (live 4/4).
- **POSE FIRST for two-person Day stills** (clothed, Edit 2511): the recipe's own pose sentence, else its moment, leads the prompt. Same seeds, 12 duo beats: 5 clearer (sharing a drink or dessert leaning in, head on a shoulder seated, earbuds, selfie arm), none worse.
- **A picked outfit beats old scene text in Story.** A scene written before the outfit was picked named its own clothes ("her faded tank top") and won over the outfit picture — tank top and underwear, the dress gone. With an outfit picture, the scene's clothing words now read "her outfit": she wore the picked dress 2/2 (was 0/2).
- **Settings → LLM shows the loaded context** (LM Studio on the same machine) and warns below 8,192 tokens — too small for Story once it has a few scenes, the cause of Roll four scenes coming back empty.
- **Story pose maps follow the still's own description.** The map was picked from the card's short blurb; most continuing cards are built-in text with no pose in it ("Light and weather flip…"), so the map was effectively random — a sit map under "Lena stands center-stage, arms flung wide". Now the pose is checked against, and the map drawn from, the description the still is made from whenever it states a posture.
- **Story stills no longer lose her trousers.** When a PG-13 / clean scene named only a top ("her faded tank top stretched taut"), the everyday-clothes line was skipped and Image 1's undressed plate supplied the rest — bare legs and underwear in a laundromat and a subway car. Now a top-only scene adds "with it she wears jeans, trousers or a skirt". Same seeds, live: bare legs 6/6 → dressed 6/6.
- **POSE FIRST on every clothed Day mood** (Vacation, Suggestive, Sport, themes — one person, Edit 2511). Same seeds, 23 beats: 6 followed their pose map better (lounger leg raised, doorframe hands, stretch overhead, sprint knee drive, soccer kick), none worse.
- **Story clips get Day's choices:** "Story clips on" offers LTX-2.5 (default), WAN or MiniMax-H3, with the same LTX options as Day (faster clothed one-person clips, two-person adult, refine detail). The old "Video model" setting reads as WAN.
- **Roll four scenes never comes back empty without saying why.** A local model loaded with a small context (LM Studio at 2,048 tokens) cut the writer's answer off once a Story reached seven scenes, and the built-in scenes were used up, so the button did nothing. Now the complete scenes of a cut-off answer are kept, turned-down built-in scenes are offered again before giving up, and otherwise Story says the answer was cut off and to reload the model with a context length of 8192 or more.
- **Day stills lead with the pose** (Everyday, one person, Edit 2511): a "POSE FIRST: she walks mid-step …, exactly as the pose map in Image 3 shows." line opens the prompt, from the recipe's own stance. Same seeds, 8 beats: the walk, a rail lean and a seated toast now follow their pose maps (3 better, 0 worse); the clothing line no longer calls her "standing" on seated / kneeling / crouching beats. One more beat–place mix-up caught: "at an outdoor table" in a kitchen.
- **Evening and night Day stills no longer look pasted onto the place** (Everyday on Edit 2511). With the dressed / Outfit Keep plate as Image 1, upright beats copied the plate's studio-lit standing figure onto the new background. Now those stills start from a face crop with the plate as the clothing image (outfit and shoes shown at the bottom of Image 2), and evening / late evening / night stills say how the time of day lights her ("LIGHT: night — lit only by the place's own lights…") instead of ending on "soft natural light". Same seeds, live: the six beats that already worked kept pose, outfit and shoes 6/6 and face match improved (0.34 → 0.23); evening, late evening and night came out backlit / lamp-lit / street-lit in the scene's light.
- **Two more beat–place mix-ups caught:** "at a food truck window" and "a shop window" / "window shopping" in a kitchen (both went past the place check). A saved beat that doesn't fit its place is redrawn when the slot is queued.
- **Polish, round six** (Day slot and clothing sheets, the More menu, command palette, Settings LLM / Automation, Profile and phone Story / Outfit in dark, phone Queue, tablet width — no sideways scroll at 820 px):
- **Accessibility:** the Film More menu's "Report a bug" is a proper menu item (axe: a plain wrapper inside a menu), and the LLM temperature slider has a label.
- **Look tiles** show the garment ("nun habit") instead of "boxy…" — catalog names open with the fit, so every look read the same; the full name is on hover.
- **Errors:** a picture upload that gets a non-JSON answer (a proxy's error page, a restarting server) says "The server couldn't reach ComfyUI (HTTP 503)…" instead of "Unexpected token … is not valid JSON".
- **Command palette:** recent Gallery items say "Day" / "Outfit", not "image-prompt"; page descriptions match the pages ("Everything you've made", "What happens next, scene by scene"); "Dismiss continue" is "Forget where I was".
- **Phone Queue:** "ComfyUI ready · 1 running, 4 waiting in all" (the whole ComfyUI queue) and "None of your jobs are rendering" — it said "Nothing in flight" beside "1 running".
- **Polish, round five** (Day setup sheet, Cast Bible and Packs tabs, Gallery grid, kit browser, Cut options, Settings ComfyUI / Data / all, phone Day / Cast / Gallery in dark; axe + focus sweep on 16 more screens):
- **Accessibility:** the hidden JSON file pickers (look packs, backups, presets, workflows — 13 places) have a label; axe flagged the Cast one.
- **Story:** "Undo last scene" on desktop too (it said "Take back the last scene"), and the auto-queue note says what it does ("Makes a short clip from each new scene") instead of "Queues T2V (or I2V…). Extend / Continue / Stitch labels…".
- **Cut checks line** ends "the rest is checked when you cut", with the list (files, black frames, sound, look-alike shots, garbled writing) on hover.
- **Settings:** Data notes in plain words (no "gallery ELO", "v3 backup", "IndexedDB", "Sidecar/ZIP"); the backup reminder says "No backup in the last week"; ComfyUI's env-key list and the Castcut nodes' counters and feature list are folded.
- **Cast → Packs & LoRA:** "1 keeper" (was "1 keepers"), plain section notes, and the empty packs note no longer points at the retired Look page.
- **Polish, round four** (screens not covered before, plus an accessibility and keyboard-focus sweep: no axe violations or focus without a ring on 18 screens, populated and empty, light and dark):
- **Image viewer:** one set of Prev / Next (on the image's sides) instead of a second pair at the bottom, and the "Press ? for shortcuts" line is gone (the ? button and first-visit tip say it).
- **Cast home:** the checklist drops echoes ("Plate ready / ready", "Bible written / written"); "Plate check: good" without the face size in pixels (on hover); "Background cut out".
- **Empty Film:** one **Make a starter film** under the sample reel instead of two cards doing the same thing; no lone "Cast roster" link; From photo explained in one line; file pickers look like secondary buttons, not a second primary beside Create. Story's empty note is one plain sentence.
- **Gallery captions:** plate and outfit edits say what they are ("Plate · stood upright", "Outfit · back view", "Shoes · black leather pumps", "New scene") instead of the edit instruction. The Failed quick filter is red.
- **Day:** "Clips render on LTX-2.5 (fast)." no longer repeats the picker (it shows only when clips split across engines).
- **Outfit:** the kit card shows its type without "29 of 12,006"; the footwear filter no longer hangs off the right edge.
- **Settings and Profile:** plain section notes (no ".env.local" / "Power tools"), Heal & ready in one line (details on hover), one-row Service health header; Profile's "Reset chrome" is **Reset layout** in plain words, and the keyboard shortcut editor (action ids, selectors) is folded under "Change key combos".
- **Queue, Settings and Profile drop their overline**, like the Film pages (all three open from Film's More menu), and the Queue page is titled **Queue** instead of "ComfyUI job queue". Day's "Animate needs files" line is shorter.
- **Polish, round three.** From a screenshot pass over every screen, light and dark, desktop and phone:
- **Gallery.** A failed card says why in a few words ("Job not found"; the full message is on hover) with one **Retry** button. Replay exact, Retry on this host and New seed are in its More menu instead of four stacked buttons and a cut-off paragraph. Rows name the tool and engine ("Outfit · Qwen Image Edit 2511", not "fitting · qwen-image-edit-2511-lightning-8"; the ids are on hover). The count shows once ("1–11 of 87 · Page 1 of 9"), and the phone rating bar no longer runs red→orange→blue→green.
- **Queue.** Failed jobs show a short reason and the engine name; finished jobs drop the "completed · model-id" line in favour of the engine name.
- **Phone Day and Story.** No second row of film-step pills above each page's own. Story folds Animate into the film card, shows Save to Cast only once there's a cut, and drops the Open Day / Open Outfit / desk links (the dock and the Desk button already have them). "Take back last scene" is now "Undo last scene".
- **Plain labels.** "Isolate on white" is **Cut out background** (with the explanation on hover). Day's clip settings say "Faster clips for clothed one-person shots" / "Refine detail (slower)", with engine names and trade-offs on hover. Story's side card is "Animate the stills". Phone Outfit, Gallery and tab hints are reworded. The reel's keyboard hint is hover text. Film's "saved film is for …" note is a small notice with a **Back to …** button.
- **Settings.** An LLM turned off on purpose shows a grey dot and "Off on this server", not a red dot and `LLM_ENABLED=false`.
- **One colour rule for status chips.** Chips used about five colour schemes (a running render was amber in Gallery, blue in the job panel and the accent colour in the tray). Now: accent = working on it, green = done, amber = needs you, red = failed, grey = a plain fact. Gallery's "Exact graph", "Graph pruned", notes, vision tags and video labels are grey; chips over photos get a solid backing; the header jobs chip is accent, not amber. A failed card's **Retry** is the main button and the others are plain buttons, instead of red and blue tints.
- **No "FILM" / "CAST" overline on Film pages.** The header tabs already name the page (Film, Day, Outfit, Story, Cast, Gallery).
- **Plainer words on phone and Story.** Phone Cast / Story / Film notes rewritten ("Take or pick a photo of someone…", "What happens next to your Cast, scene by scene."), the "Film loop on phone" label is gone, and Story's "Nora · plate ready · outfit · 2/2 stills" line is screen-reader only (the step pills show the counts), as on Day.
- **A more finished look.** From a screenshot review of every main screen:
- **Desktop layout.** Film / Day / Outfit / Story / Cast / Gallery are tabs in the Film header instead of a phone-style dock along the bottom of a wide screen (the dock stays on phones, now solid so text no longer shows through). Running jobs are a small "N jobs" button in the header that opens the jobs panel; the floating jobs card no longer covers page content on desktop. The "Continue" header button is secondary, and "LLM offline" is no longer flagged when the LLM is switched off on purpose (all-well is a quiet dot).
- **Less text.** Page notes are one short line under the title (full text on hover), rewritten in plain words. Repeated progress lines are gone (Film names only the Cast and look; Day's status line is read out, not shown). Day's quality summary, "Intimate is off" note and "free in each still" note became hover text.
- **Fewer developer details.** Gallery rows drop the ComfyUI host and seed (seed is on hover), and render time shows only for finished jobs ("render 283h" appeared on failed ones). Queue names other apps' jobs instead of showing raw IDs. The engine button drops the variant in brackets. Settings says "Server storage" and "Email" instead of PROMPT_DATA_DIR and SMTP, and a switched-off LLM shows grey, not red.
- **Buttons and controls.** Cast roster cards have Open home and Start a film, with the rest (outfits, Day, Generate, Details, Remove in red) in a "⋯" menu. Plain-text buttons ("Forget", "Switch back") use the accent colour so they read as actions. Gallery's layout, density and rating pickers are segmented controls. Story's clip-engine dropdown stays inside its card, and Day's held-outfit chip truncates instead of running off a phone screen.
- **Dyed and custom hair colours.** Hair colour now offers pastel pink, pink, blue, teal, purple, lavender, green and silver (marked "dyed"; never picked at random), plus **Custom…** with a short text box ("copper with blonde streaks") in the Cast editor and Film's create form. A colour of three or more words reads after the hair ("long straight hair coloured copper with blonde streaks"). Hair colour is a look trait, so changing it later recolours the plate on Edit 2511. Live: UltraReal first plates teal, lavender, pastel pink and silver 2/2 each, custom copper and blue tips 2/2 (blue came as streaks); 2511 recolours from a brown-haired plate 10/10 with the face kept.
- **Appearance after the first plate: who the Cast is locks, the rest edits the plate.** Once a Cast's first plate is rendered from its traits, the identity traits (sex, ethnicity, age, height, build, skin tone, face shape, eye colour, eyebrows, lips, bust, hips) are read-only on Cast home — the plate shows them, and changed words used to leave the plate and the description disagreeing. **Start over from scratch** clears the plates (they stay in Earlier plates) so new traits make a new first plate. Hair, facial hair, makeup, muscle tone and body hair stay editable: saving one edits the active look's plate on Edit 2511 to match (finished by the app-wide plate watcher, tray message when done; other looks keep their plates). Live on 2511, same seeds: black long hair 2/2, blonde pixie 2/2, ponytail 2/2, bold and glam makeup 4/4, full beard 2/2, bald 2/2, hairy chest 2/2, soft 2/2; ripped / defined tanned and oiled the skin 3/4 until the edit said "same skin colour: matte, untanned" (4/4). Brows can't be edited (heavy painted-on brows and a moved face 0/6 across three wordings), so they lock with the first plate. Casts made from a photo, or rendered before this, stay editable.
- **Picked face and body details now show on the first plate.** UltraReal ignored them as words late in the description (brows, lips, makeup and a woman's muscle tone came out unchanged on the same seeds), so the first plate's prompt now says them as plain sentences right after its opening line. Live: makeup 6 of 6, bushy brows and full lips 2 of 3, a man's smooth chest 2 of 2, a woman's ripped abs a little stronger. **Tan** is gone (tan lines never showed). **Little person** can't be drawn from words by the local engines: 0 of 10 on UltraReal, and an Edit 2511 pass made a caricature. So the forms now say to make that Cast From photo.
- **Traits in groups, and more of them.** The Cast editor and Film's create form now group the pickers under **Basics, Hair, Face and Body** instead of one wall of selects. New: **Eyebrows, Lips, Makeup** (Face), **Muscle tone, Body hair, Tan** (Body), and **Little person (dwarfism)** under Height (said as an adult little person; never picked at random). **Pubic hair** shows only with Intimate on and is said only on nude Intimate / Raunchy Day stills, never in the description that clothed stills and Story use. A man's body hair is said as chest hair. Freckles stay a mark, not a trait. The Clean-shaven plate edit now says to keep chest and body hair (one shave had taken his chest hair too).
- **More traits: facial hair, skin tone, face shape, eye colour, bust, hips.** These are in the Cast editor and Film's create form (each Random until picked; facial hair is off for women, bust off for men), and the create form also takes **marks** (glasses, tattoos, freckles…) so they're on the first plate. Picked values replace the rolled ones: skin tone over the ethnicity's one tone, face shape and eyes over the rolled face line, hips over the build's own hip words, and picked facial hair keeps beards out of the rolled hairstyle. Rolled faces no longer invent scars or freckles (marks are the only source). Live on UltraReal: green eyes, full bust, curvy hips, tan skin, glasses and an arm tattoo all came out as picked. **Clean-shaven:** UltraReal drew stubble on 9 of 9 (three wordings), so a Clean-shaven Cast's first plate is shaved once on Edit 2511 when it lands, and the shaved plate becomes the one later looks start from. Prepare plate also has a Clean-shaven step. Verified end to end on a fresh install.
- **Create makes the first plate.** Film's _Create_ (one button now; "Create & continue to Day" and "Create only" are gone) stays on Film and starts the Cast's first plate right away (UltraReal, from the description; a photo is the plate). A panel at the top of Film shows the plate when it lands and offers _Plan the Day_, _Try on outfits_ and _Cast home_, with _Try again_ if ComfyUI couldn't take it. Film, Cast home's Generate plate and Day's "Make a plate" now share one path (cast-plate-queue.ts): UltraReal for the first plate, Edit 2511 from that original after. Day's used Day's own model before.
- **Hair when you create a character.** Film's create form now has Hair colour, Hair length and Hair style under _More traits_, the same choices as the Cast editor (each Random until picked; Bald turns length and style off). Picked hair goes into the Cast's traits and description just as the editor saves it, and the trait summary shows it.
- **Auto-review checks the place.** Each Day still is now also asked where it was taken, in plain words, and that's judged loosely against the slot's Setting. A still somewhere else is re-rolled like a hard flag, with the reason "not the planned place — she is in: …". On 30 of your stills it called no right place wrong and caught 26 of 30 swapped places; the misses were near neighbours like a night bedroom vs a night spa lounge. It rides the realism check's upload.
- **New look plates stay her.** UltraReal now renders only a Cast's first plate. _Generate new plate_ on a Cast that already has one edits it on Edit 2511, starting from that original picture (the Cast's face lock, which never changes): same face, hair and build, in the plate's grey base layer, with only the look's note changed. Rendered from words again, later plates drifted to another face and wavy auburn hair (face distance to the original 0.86 on 4 seeds); edited from the original they score 0.05–0.11, and "a high ponytail" still changes the hair.
- **Preview the cut plays the narration.** The narration was only recorded at export, so you first heard it in the finished film. The Cut preview now plays each recorded line from its shot's start, with the music ducked under it. When lines aren't recorded yet, _Record narration to hear it (N lines)_ records them, and Cut film reuses those recordings (Day).
- **Fix: a couple beat's own clothes ended up on the partner.** "On his lap on the couch in a silk robe over a slip", with your outfit set, put the robe on him in 5 of 5 of your renders (3 re-rolled). When the outfit comes from the plate or Outfit, the beat's own clothes are now left out of the moment line. Same-seed replays: robe on him 3/3 → 0/3.
- **Fix: Turn around broke or half-turned in Firefox.** In Firefox the viewer could read no frames at all ("frames.bitmaps[0] is undefined") and flagged a full MiniMax-H3 turn as a part turn, so it played back and forth. Firefox can skip the frame callbacks for a video that isn't on the page, so the viewer now falls back to animation ticks and then to seeking, and shows a clear message if every way fails. A turn counts as full when any frame near the end matches the start, not only the last one (H3 ends a little short of the front). Firefox and Chromium now agree on every test clip.
- **Turn around and Runway clips on MiniMax-H3.** The turn is now made on MiniMax-H3 when ComfyUI has it, then WAN, then LTX-2.5 (it was always LTX-2.5). That's slower, a few minutes instead of about one, but the turn looks much better. The status line names the engine and how long to expect. Outfits that already have a runway clip keep theirs.
- **Look is retired.** The Look page (reference tiles → extract a look) is gone from Film, the dock, More, the sidebar and the phone tabs, and Cast home, Day and Outfit no longer link to it. A Cast's looks, look plates and Look notes stay on Cast home, and existing look packs still carry into Outfit, Day and Story. A film saved at Look resumes at Day, old `/moodboard` links open the Cast's looks, and phone Capture's _Start Look_ is now _Start Day_.
- **Look plates from behind, again.** Generate new plate on UltraReal still came out from behind (your look 2, twice); the lead now reads "full-length front-view … her face and the front of her body toward the camera", and the studio "backdrop" is a "studio wall" (same 8 seeds: back views 1 → 0, crops 2 → 1). A plate where no face is found was skipped silently by the likeness guard; it is now said as "no face — likely from behind" in the tray and on Cast home → Looks, with the earlier plate one click away.
- **Turn her around.** A _Turn around_ button on Outfit's try-on stage, and _Turn around_ on Wardrobe outfits that have a runway clip, open a viewer you drag (or ← →) to turn her around, spinning on its own until touched (not with reduced motion). Every angle is a real frame of the runway clip, so the face, fabric and shoes stay hers. The viewer keeps only the turn (LTX turns in ~2.5 s, then stands; found from frame-to-frame motion, since the background drifts too much to compare frames to the first) and wraps when the turn comes back round, else stops at the ends. Outfit makes the clip the first time (LTX, about a minute) and keeps it on the Wardrobe outfit once the try-on is kept. Frames are read by playing the clip once (~5 s); seeking frame by frame took ~30 s. Replaces the 3D-model attempt: TRELLIS.2 (even with the picture painted on) and Hunyuan3D 2.1 weren't presentable.
- **Fix: look plates from behind, topless or as a face close-up.** On a second Cast the full-length plate still came out side-on, from behind, topless ("plain light underwear" read as nude) or as a face close-up (her freckles were asked to be "clearly visible"): 0 of 4 usable. Plates now face the camera, wear a named base layer (a plain light-grey sports bra and briefs, both clearly on; boxer briefs for a man), and treat marks as small details of the full-length picture — clothed and facing 4 of 4, full length 3 of 4 on the same seeds.
- **Gallery: Needs a look, clip checks, Used in.** Each clip is checked as it lands: a hard cut inside it (MiniMax-H3 once cut a talking clip to a face close-up at 2.0 s) and, for an MP4, whether it has sound — on your clips the cut one read "cut at 2.1 s" and the continuous ones nothing. The checks filter is now _Needs a look_: a missed pose or face, a clip that cuts or came out silent, marks the repair couldn't put back (Day, Story and Outfit record them); the card badge says which, and _Redo these_ re-queues them on a new seed (24 at a time, in the Cast filter when one is picked). A still or clip that a cut film uses says so ("in a film", linking to it), and the lightbox's details list the films and what the checks found — so you know what's safe to delete. The pre-cut film check flags a clip that cuts too.
- **Fix: new look plates weren't full body.** Plates rendered on a square canvas, and UltraReal cut the figure at the thighs even when asked for "full-body". Plates now render on a 3:4 portrait canvas with a full-length opening line ("taken from a few metres away — the whole body from the top of the head to both feet and the floor under them"). On the same Cast and seeds that kept head to feet 3 of 3, against 1 of 2 for the portrait canvas alone and a thigh crop on the square one. Applies to Cast home's Generate plate, Look and Day's "Make a plate".
- **Fix: Outfit's Fix opened the full-size view instead of Fix an area.** It now goes straight to the fix dialog, and closing the dialog closes it all.
- **Fix: a new look plate was lost when you switched looks while it rendered.** Switching looks cleared the plate job, so the finished render attached nowhere. It now stays pinned to the look it was rendering for and lands there, whichever look is active. A job for a look you removed, or one still running when you put back an earlier plate, is dropped as before.
- **Look keeps the Cast the same person.** A new look plate — from Look, Cast home's Generate plate, Day's "Make a plate" or an upload — is now measured against the Cast as it lands: against the Default look's face (or, for the Default look, its previous plate). One that reads as someone else (below the drift line Cast home's _Compare the looks' plates_ uses) is said in the tray and on Cast home → Looks, with _Put back the earlier plate_. Then the Cast's marks are checked on the new plate, and missing glasses or tattoos are painted on once (Prepare plate → Her marks; the plate before stays in Earlier plates). The look also keeps the Look page's notes (mood, light, palette, place) when Look gives it its plate, and Story writes with the active look's notes — switch looks and the writer's light and palette switch too (your own Story hints stay). Look's plate preview, scene still and reference tile open in the lightbox.
- **Fix: MiniMax-H3 clips cutting to a face close-up.** A night talking clip on H3 cut from the wide shot to her face at 2.0 s. H3 has no negative prompt, and the camera sentence named what must not happen ("does not move, zoom or push in, and there is no close-up"). Replayed on its own seed it cut every time with that sentence and never with it said positively; H3 clips now get the camera as one fixed tripod framing, with no zoom / push-in / close-up words (LTX and WAN prompts are unchanged).
- **Fix: floating utensils.** "Dancing alone in the kitchen with a wooden spoon as a microphone" drew both arms up (the dance pose); the gesture check read the spoon as cooking, called the still a miss, and the redo asked her to be "visibly cooking with a utensil" — with the two-person dance cue ("the two people face each other…") on a solo still. Edit 2511 hung the spoons in the air. A utensil alone no longer counts as cooking, a redo's pose cue comes only from the gesture's own layout, and the beat now dances without a prop.
- **Outfit ties into Cast home.** _Keep_ puts the outfit straight into the Cast's Wardrobe (with the try-on as its picture) — before, an outfit got there only once a Day still was made in it. Try-ons now say the Cast's marks that the outfit shows and keep glasses out of "discard every accessory" (they were taking her glasses off), and once a try-on's front is final its marks are checked and, when missing, repaired in place (Day's check and Edit 2511 repair; the card keeps its outfit, dressed plate and back view). A partner Cast now wears their own kept outfit on Day's two-person stills — a clothing photo's description and their shoes too, not only a kit — and Day's partner row says what they wear, with _Dress {partner} in Outfit_. Wardrobe outfits get _Runway clip_: a short turn-around clip made from the outfit's picture (LTX-2.5), kept and played on the outfit.
- **Fix: email links pointed at localhost** ("Open gallery: http://127.0.0.1:47832/gallery"). The public address was only learned when an admin signed in, and a session that stays signed in never did. It is now also learned from a signed-in admin's page (its Referer, or the proxy's forwarded host); a localhost or LAN-IP visit never replaces a public name; and with none known yet, the first `PROMPT_TRUSTED_HOSTS` name (https) is used before localhost. `PROMPT_API_URL` still wins.
- **Cast home's Generate plate renders like Look.** It used whatever model the app was last left on (UltraReal only if Look had just set it); it now uses UltraReal Fine-Tune v4 when ComfyUI has it, otherwise Edit 2511.
- **Cast home pictures open full size.** The reference sheet's views and the Wardrobe's outfits open in the lightbox (the Wardrobe shows the full still, not its thumbnail); the arrow keys step through the sheet or the wardrobe.
- **Story catches up with Day.** _Cast details:_ a Story still now says the lead's marks that show (glasses, tattoos…) and the props the scene mentions, and a clothed scene the writer sets in her own kitchen, bedroom or office uses her home / office look from Cast home. The writer is told who the lead's people are (Sam is her sibling — family, never romantic), and a romantic or adult scene that names a family member is not drawn — its card says why. Solo Story stills get Day's marks check: a missing or misplaced mark gets one Edit 2511 repair pass (two at most), said on the scene card. _Story films:_ _Narrate the story_ reads each scene's first sentence over its shot (LTX-2.5 audio only; scenes with their own spoken line are left alone; a narrated still holds until its line ends — on Day too), _Widen stills to 16:9_ for a widescreen cut, _Previously on_ opens with three shots of the Cast's last Story, and _Add close-ups_ on a scene card cuts a face close-up and a detail in after it. _Story clips on → MiniMax-H3_ next to the clip engine note (image-to-video; text-to-video stays on the Video model).
- **Fewer open fridges in adult night scenes.** One of the two late-night adult Settings was "apartment at midnight lit by the open fridge", and a Setting goes into every still in its slot — so bed and couch scenes kept getting a glowing fridge behind them. That Setting is now lit by a single lamp, and the Raunchy oral beat at the fridge moved to the couch; the one beat that is about the fridge (solo, at the open fridge) keeps it.

## [v2.9.0] - 2026-10-14

- **Day scenes match their place.** A beat that named somewhere other than the slot's Setting (a gym beat in a bedroom, a beach beat at the office) mixed the two into one picture; the beat and the Setting now agree — Suggestive and sport/vacation days kept their beat's venue. On the clothed sweep, misfit Suggest-day stills went from about a third to none (24 of 24 live).
- **MiniMax-H3 for Day clips.** Video → _Day clips on_ now offers MiniMax-H3 next to LTX-2.5 and WAN: image-to-video with its own sound, the best motion and scene coherence of the three on the same four Day stills, lines spoken word for word with a fuller soundtrack than LTX — about 2½ minutes a clip (LTX ~30 s, WAN ~3 min and silent). End poses land through its last frame. A kept Cast voice is LTX-only. On adult stills (7 from the adult sweep) H3 rendered nude scenes without trouble and held two-person acts in 8 of 8 clips across two prompt sets where WAN held 2 of 8 (WAN's livelier motion was mostly the pair coming apart), so with H3 picked, two-person adult clips stay on it — the motion is gentler, about a third of WAN's, and the sound is breathing, no words. Download its five files under Settings → ComfyUI → Models (about 44 GB; the nvfp4 text encoder — the int8 one spilled into RAM and swap on a 24 GB card). MiniMax-H3's licence does not allow use in the US, EU, UK or South Korea, and the picker says so. Tried and left out: lightx2v's 4-step Turbo (about a quarter faster, but light streaks, less motion and a weaker face match) and H3's reference-to-video from the plate (it invents a new scene).
- **Film gaps closed.** Close-ups are widened to 16:9 too in a widescreen cut (kept on the close-up), and keep their 1.5 s when the film is fitted to a length (as do the "Previously on" shots). After a "Previously on" recap the title card comes next, not first. A film made by the browser fallback (no ffmpeg on the server) says it has no narration, music or clip sound instead of coming out silent unannounced. The garbled-writing check asks whether the text is prominent and flags only that: on 200 Day stills it flagged 8 instead of 21, nearly all real (a shop sign, a marquee, jerseys), where small background text — garbled in most generated pictures and unnoticed — used to make up most flags.
- **Film round: widescreen, close-ups, narration, sound, review links, "Previously on", sharper delivery check.** _Widescreen film_ (Day → Advanced): each still is widened to 16:9 by one Edit 2511 pass that continues the scene to the sides (live 4 of 4 believable, her size and pose kept, no white), kept on the still, and used both as the clip's start frame and for stills in a widescreen cut — no more letterboxed portrait shots. _Add close-ups_ on a card's sheet: a face close-up and a detail shot (hands, what she holds) of the same moment, cut in for 1.5 s right after it without a caption (8 of 8 live kept face, hair, dress, place and light). _Narration_ on a card's sheet: a voice-over line recorded when the film is cut (LTX-2.5 audio only, in the Cast's kept voice through the ID-LoRA when there is one) and mixed in from that shot's start, ducking the music — both live lines said word for word; the kept voice moved pitch toward the sample on one line and overshot on the other. _Give the N silent clips sound_ under the cut's readiness notes runs Add voice on every silent (WAN) clip. _Share for review_ under a film (Cast → Films): a read-only link that expires in 1–30 days, plays that one film to anyone without an account, takes comments pinned to a moment, and can be stopped. _Previously on_ (cut options, from the second episode of a season): the last episode's first, middle and last shots open the film, 2 s each. The pre-cut check also flags near-duplicate shots and, on cuts of up to 16 shots, garbled lettering (signs, labels) read by the vision model.
- **Day checks a Cast's marks and repairs them.** When the Cast has glasses or a tattoo that should show, each solo still is looked at by the vision model (asked neutrally what it sees, like the shoe check) and a miss — glasses gone, the tattoo missing, or the tattoo spread to the other arm — gets one short Edit 2511 repair pass, swapped in like Face finish (a second if the recheck still fails). Calibrated on 14 stills: glasses read right 14 of 14; lace-up panels and a mole are not counted as ink. Live, one pass fixed 3 of 4 stills with pose and place kept. _Check marks_ in Day's Advanced drawer. If the vision model can't load while ComfyUI holds the GPU, ComfyUI is asked to free memory between jobs and the check tries once more. Also on every solo still, whether or not Auto-review is on: its face match is kept on the Gallery entry, so the Cast's Likeness chart fills itself. Cast home: _Find earlier outfits_ fills the Wardrobe from earlier Day stills (a garment photo when there was one, else the words); _Compare the looks' plates_ shows how far each look's plate face is from the Default look's (on a real Cast, four looks scored 4–20% — different people). Tried and left out: a height / build line for two-person stills — on Edit 2511, "a head taller" and its reverse changed nothing (8 duos × 3).
- **More on Cast home.** _Bible → Marks_: tattoos, scars, moles, freckles, glasses — said in a Day still when that part of them shows (an arm tattoo stays out under long sleeves), and painted onto the look's plate by _Prepare plate → Her marks_ (one Edit 2511 pass, the rest kept). Words alone did nothing: no glasses on 0 of 4 replayed stills on Edit 2511 or Rapid; with the marked plate, glasses held 8 of 8 — a tattoo shows but tends to spread to the other arm, so the line now says "no other ink" and the negative keeps extra tattoos out. _Props_: their phone, bag, car, dog… described once, said whenever a beat mentions it. _People in their life_: partner, sibling, best friend, rival… set once for both; two-person Day stills say how the pair relate (siblings aren't drawn as a date), and family never plays the partner in Suggestive, Date night or the adult moods. _How they talk_: sounds-like spellings for words the clip voice says wrong (only the clip prompt changes — the line and captions keep the real spelling), and their own lines as one-tap chips beside a clip's line. _Overview → Likeness_: each look's face match over time with plate changes marked and a warning on a drop; _Measure_ scores stills that have none (on ComfyUI's CPU, no render job) — until now scores were only kept when Day's review ran. _Wardrobe_: every outfit a Day still was made in, with _Wear again_. _Reference sheet_: three-quarter, side, back and four expressions of the plate (seven Edit 2511 edits, all seven right on a live plate), printable as a character card. The LoRA flywheel checks the keepers first (how many, how many places, how much they look like the Cast). Fix: "clean unmarked skin" no longer fights a Cast's scar, mole or freckles.
- **Setup without secrets in the env file.** A new install needs no `openssl rand` lines: the session secret is made on first start and kept in the data folder, and with no `PROMPT_ADMIN_PASSWORD` the sign-in page asks for the admin's username and password on the first visit (on a server other machines can reach, plus a one-time setup code from the server log — `docker compose logs castcut`). In Docker the `.env` file is now optional and sign-in is on by default. Behind a reverse proxy that sends `X-Forwarded-Host` (Caddy, Traefik, or nginx with one line) `PROMPT_TRUSTED_HOSTS` is no longer needed; the proxy's client address is used for rate limits when sent (`TRUST_PROXY_HEADERS` is now auto); emails link to the address the admin last signed in at instead of `127.0.0.1` unless `PROMPT_API_URL` pins one. Fixes: a password changed in the app was put back to `PROMPT_ADMIN_PASSWORD` on every start (now only when the env value changes); the sign-in check kept an old account list as long as the app kept polling (its 2 s cache never expired while busy), so an account made elsewhere couldn't sign in. The LLM and ComfyUI tabs end with what differs from the defaults there, each with a reset. Signing in under `pnpm run dev` from the LAN address or a proxy name works (dev served its scripts only to localhost), and after a successful sign-in the button stays busy until the next page opens.
- **The LLM model is one the server has.** With no `LLM_MODEL` set, Castcut wrote with a built-in "dolphin-llama3" — on an LM Studio that did not have it every LLM call failed, while setup showed the LLM (and vision, same name) green. It now writes with a text model the server lists, and setup shows the models really used (vision: the one image checks pick), or says when a configured model is not on the server.
- **Simpler first run and Settings.** The welcome is one screen — _Make my first film_, _Try a starter film_, or just an image — instead of three steps with nine choices and a density picker. A fresh install no longer announces "ComfyUI's models changed — mapped 68 new entries". _Heal & ready_ lives once, on Overview (its film checks folded under it); the ComfyUI tab's essentials view keeps the address and leaves the machine pool, every-model overrides and manual injection to _Show all ComfyUI settings_. The Data tab leads with Backup & move and disk space, the rest folded under _More_. Overview's pointer-only Appearance card is gone (About says where theme lives).
- **Import a script into Day.** Under the idea row, _Import a script…_ takes a pasted (or opened) Fountain screenplay or a plain outline: each scene becomes a card — the heading's place ("INT. KITCHEN - MORNING" → kitchen), the first action as the beat (the lead's name turned to she / he, as Day's beats name nobody) and the lead's first line as the card's line — previewed before it replaces the board, up to 8 cards (the Day grows to fit). No LLM. The board's old stills leave the cards (asked first; they stay in the Gallery). Also: typed beats (and imported ones) are no longer silently rerolled when the board doesn't match the mood.
- **Engine for this shot.** A Day card's sheet has _Engine for this shot_: the still renders on another of Day's engines (Rapid AIO, Edit 2511, Qwen-Image 2.1) while the rest of the Day keeps its own — a pose the Day's engine keeps missing, redone alone. Only installed engines are offered; it wins over the automatic hand-offs (adult nude → Rapid, clothed duo on 2.1 → Rapid, best engine per pose).
- **Export for an editor.** A film's _What's in it · Re-cut · Export_ (Cast page → Films) now downloads a zip for DaVinci Resolve, Premiere Pro or Final Cut: an FCPXML timeline (each shot in order with its trims and holds, the music under the cut), a CMX 3600 EDL, the captions as SRT subtitles, and the shots themselves — clips converted to H.264 MP4 (WAN's animated WebP imports nowhere), stills to PNG. Crossfades, the title card and still motion stay Castcut's; the README says how to add a dissolve.

## [v2.8.0] - 2026-10-14

- **No more third hands or legs on solo adult stills.** Three causes, all words fighting the pose map: (1) a pose that holds her up (all fours, bent over, flat on her stomach, leaning back on a hand) still got "one hand between her thighs, the other on her breast" — the map's supporting arm made a third hand; the hands line now braces one hand (all fours, laundry prone: third hand 3/3 and 2/3 → 0/3 each on the same seeds). (2) The pose redo's "left arm down, not bent at the elbow" fought the beat's "her left hand cups her breast" — the redo now leaves arms out when the words give the hands a job (Day automatic and Look-wrong redos, Story). (3) Sitting on the bed edge said "thighs spread" while the map hangs her shins down: legs up on the bed plus the map's leg; it now says the map's legs ("lower legs hanging down … two legs only", 3/3 clean, toy held in one hand).
- **Cast bundle.** The Cast file carried one picture (the active plate): every other look came in plate-less, and dress plates, films and stills stayed behind. Cast home → More → _Export bundle_ writes one .tar with the Cast, its Story and Day plan, every look's plate and face, earlier plates, the dress plates made from them, and its films — its stills too when ticked — with their Gallery entries. _Import a Cast file or bundle_ on the Cast list unpacks it (in pieces, like the Pictures backup), adds the Cast and its entries, and names any picture that did not come along. Checked between two installs (one signed in, one not): all four of a Cast's looks arrived with their plates.
- **A replay that needs a missing picture says so.** Replaying or re-rolling an older still sends its exact graph, which loads the plate, face crop, pose guide or dress plate it was made from. When one of those was gone from ComfyUI's input folder (cleaned up, or another ComfyUI), ComfyUI refused with a bare _Invalid image file_. Before queueing, each picture a graph loads is now asked for (HEAD /view), and a missing one is named, with the way back: a Pictures backup, or rendering the shot again from its card. Models, LoRAs and node types were already checked against ComfyUI before queueing. Skipped with a pool of ComfyUIs (the job may go to another host).
- **Earlier plates.** Replacing a look's plate (upload, Gallery pick, Generate, Prepare, Look's extract) or removing it could not be undone, except Prepare's own Undo. Each look now keeps its last six plates, each with the face that went with it: Cast home → Looks → _Earlier plates_ → _Restore_ puts one back, and the current plate takes its place in the list.
- **Generate a look's plate on Cast home.** The Looks block offered only an upload or a Gallery pick (Look's generator sat a page away). _Generate plate_ (or _Generate new plate_ on a look that has one) renders it from the Cast's description and face, the same plate Day's _Make a plate from the description_ makes, with an optional line for what the look changes (hair, makeup). The current plate stays until the new one lands, and it lands on the look that asked even if another look is picked meanwhile.
- **Make it 30 s on WAN keeps its detail and colour.** Each WAN part started from the last one's softest frame, and WAN renders softer than what it starts from, so detail compounded away (172 → 30 by 14 s on a live 3-part chain). Each part's start frame is now sharpened back toward the clip's own detail, never past it (84 at 14 s, no halos). The per-part colour match had also never run on WAN: ffmpeg cannot seek into WAN's animated WebP, the middle-frame grab wrote nothing and the error was swallowed. Grabbing by decoding fixes it — colour drift by the end 3.1 → 0.5.

## [v2.7.3] - 2026-10-14

- **Deleting Gallery entries frees their disk space.** Delete, _Purge_ and _Archive & purge_ removed the entry and ComfyUI's history, but the server's kept copy (`gallery-media/<owner>/<entry>/`) stayed forever: a real install had 6,094 copies for 135 entries, 13.7 GB of 14. Deleting now removes the copies, except ones a Day / Story still or Cast plate still links to. _Settings → Data → Gallery disk space → Find old copies_ lists what earlier deletes left (on that install 4,831 copies, 11.5 GB) and removes them after a confirm: copies still in a Gallery or linked from saved data on the server or in this browser stay, as do copies newer than 7 days and Cast plate copies. ComfyUI's own outputs are not touched. The same panel can clear the thumbnail cache, which already trims itself (24 h, 1 GB).
- **Docker setup in one folder.** `docker/compose.yml` plus one settings file: `cp .env.example .env`, fill in ComfyUI, the LLM and a sign-in password, `docker compose up -d --build`. The old compose had two copies of the app (the default one could not start: the image binds `0.0.0.0`, which the startup check counts as exposed with sign-in off), forced Ollama on, and kept no data. Now: one `castcut` service whose published address (`CASTCUT_BIND`) is also what the startup check reads (`PROMPT_BIND_HOST`); data in the `castcut_data` volume (`PROMPT_DATA_DIR=/data`, set in the image); `host.docker.internal` works on Linux; Ollama and ComfyUI are opt-in profiles. The build context also skips worktrees, venvs and LoRAs (it sent over 40 GB from a dev checkout).
- **Pictures backup.** _Settings → Data → Download / Restore pictures backup_ carries the files the JSON backup only names: the Gallery's kept copies, the identity lock, and the ComfyUI pictures the Cast and plates use (112 on a real install). Download streams one .tar; restore uploads it in 32 MB pieces (fits the 80 MB request cap and reverse proxies), files Gallery copies under the signed-in account (a signed-in server's backup restores into one without sign-in), uploads missing pictures to this server's ComfyUI under their own names, and skips what is already there.
- **Docker: media from the right ComfyUI.** Gallery entries and old settings carry the default `http://127.0.0.1:8188`; in a container that address is the container itself, so pictures and queues failed. A loopback ComfyUI address from the browser now gives way to the server's own non-loopback `COMFYUI_API_URL`.
- **`crypto.randomUUID is not a function`** over plain http at a LAN or Docker host name (browsers only offer it on HTTPS or localhost): making a look and ~20 other actions failed. It is filled in at page load.
- **Signing in leaves the login form.** On an iPhone sign-in worked but stayed on the form: the app reused the pages it had fetched while signed out (each a redirect to the login). Sign-in now loads the next page in full.
- **Phones open the phone app.** A phone browser asking for a desk page is sent to its /m twin (`/` → Film, `/day` → phone Day); iPads and tablets keep the desk. _Desk_ on the phone is remembered, and _Phone view_ (Film's More menu on small screens, the Phone button, the banner) goes back. The Film kiosk had no way to the phone app at all.
- **Render previews survive a reverse proxy.** Behind Cloudflare a job waiting in ComfyUI's queue left the preview stream silent, the proxy closed it after ~100 s and that render showed no preview. The stream now sends a keep-alive line every 20 s, and a stream that drops after it opened is opened again (up to 5 times) without an error.
- **Queue day clears every card's old line.** A new still over a finished one clears the card's _Line in the clip_, tone and reply, but in Queue day each card saved the plan as it was before the run, putting back the lines the cards before it had just cleared (only the last card lost its old line). The still queue now works from the latest cards.
- **She eats with a fork.** "Sitting at a dinner table twirling pasta" named no fork, and a Day still fed her spaghetti by hand. An eating beat that names no utensil now gets one for that still — a fork for pasta, salad, cake or steak, chopsticks for noodles, ramen or sushi, a spoon for soup or cereal; finger food (pizza, a sandwich, a croissant) and cereal straight from the box are left alone. The built-in dinner beat now says _twirling spaghetti on her fork_.
- **Switching the idea row from _One event_ to _Whole day_ leaves the event.** It does what _Suggest day_ does — fresh whole-day scenes on every card, the event gone — instead of only changing the tab while the event ran on underneath. Checked in the app with a reload.

## [v2.7.2] - 2026-10-13

- **Fix: the rest of One event's leaks into a whole day.** Changing the number of stills or the mood, or _Reroll plan_ on a card, also left the event on underneath — a re-rolled card was still made as an edit of the one before (a rooftop ledge drawn over the stairs picture, an old event's towel and book still in her hands). They now leave the event too, and as a safety net a Day only runs as an event while every card still carries its event move, so an event left behind can't chain edits, hold back Auto-review or join clips. Checked in the app with a reload after each.

## [v2.7.1] - 2026-10-13

- **Fix: One event's rules carried on into a whole day.** Switching the idea row to _Whole day_ and pressing _Write the day_ (or _Suggest day_) rewrote the cards but left the event on underneath, so the new whole day still queued each card as a same-camera edit of the one before, only flagged Auto-review misses and joined the clips. Both now leave the event the way _Back to a whole day_ does — checked in the app, including after a reload.

## [v2.7.0] - 2026-10-13

- **One event (Day).** Switch Day's idea row to _One event_ and write one line — _a quiet afternoon reading at the beach_ — and every slot becomes a consecutive moment of that event in one place, filmed from one fixed camera: Queue day makes the first moment the usual Day way and each later one as a same-camera edit of the one before, and Animate ends each clip on the next moment's still, so Cut plays the clips as one continuous video. The LLM plans it to stay filmable: one spot and one posture (no lying down, walking off or leaving the picture), nobody else in the picture (waiters, dates, passers-by and cyclists were painted in when named), one or two props held from first to last with a fixed description (no picking up or putting down — where props were invented, doubled or lost), and every move and the ending something her hands do, so the clips never stall. A plan that falls short goes back to the LLM with what is wrong (19 of 20 varied events planned in about 2 tries). Moment 1 is settled to its own beat; the last clip moves into an edit of the ending, with scene words cut and a drifted ending dropped. Auto-review redos only flag on an event Day (a redone moment broke the chain). _Back to a whole day_ restores the Day's own scenes. Tested end to end in the app on beach reading, painting, café coffee, cooking, knitting, watering plants, rooftop wine and journal writing: same place and props throughout, the largest step between clips 0.9–1.1 grey levels in the last round. Needs the LLM; clothed moods only. Rough edges are left (an occasional LTX glitter or stray gesture) — re-roll a moment or fix it in post.
- **Docs site: no more broken links.** The home page's Pick your path links and the links from Features, Architecture, Prompt limits, Desktop and Performance to files outside the docs (the main README, `desktop/README.md`, CI and config files) went to 404s on GitHub Pages; they now open the right page or the file on GitHub. Pose reference credits drop the links to five deleted Flickr accounts and a closed Google+ profile (the names stay), and a removed Flickr photo points at its archived copy — in the docs and in the app's pose credits. The docs build now runs `--strict`, so a broken link or heading anchor fails it.
- **Gender swap on the Cast bible picture.** Cast → Bible: _Gender swap_ beside _Picture this bible_ edits the rendered picture (Edit 2511) into the Cast's other-gender version — same scene, pose, outfit and camera — and shows it beside the original (also in the gallery). Live: two women → men (4 of 4 read as the same person) and a man → woman in the app. A new bible picture drops the old swap.
- **Day clips default to LTX-2.5.** Day's clips followed Video → Model (WAN by default); they now run on LTX-2.5 except two-person adult clips (WAN unless _Use LTX-2.5 for two-person adult clips too_). _Day clips on → WAN_ in the engine note under the cards switches Day back to WAN; talking clips stay on LTX-2.5 either way. Story still follows Video → Model.
- **Fix: End pose on WAN never reached the end picture.** Day clips are 64 frames; WAN renders 1 + 4n, so it made 61 and dropped the end frame — the clip ended where it started and cut hard to the next shot. End-pose clips now run 65 frames (last frame vs end picture 50 → 29 grey levels apart, the pose landing on it).
- **Fix: Re-pose this still came back square.** A portrait still's re-pose edit rendered on the square sidebar canvas (960×1280 → 1328², wider), so a clip couldn't move into it; it now renders at the still's own shape.
- **A new picture on a Day card clears its line.** Rendering a new still over a finished one empties the card's spoken line, how it's said and the reply — they were written for the old picture. _Keep the full frame_ stays. A card's first still keeps a line written ahead of time.
- **Fix: the Cast's name painted into a try-on.** Image briefs (Outfit try-on, Day, Look) said `subject: <name>`; an unusual name ("Pemble the Hat-Spinner") came out as a logo panel beside her. Identity comes from the plate image, so briefs no longer name the Cast.
- **Talking clips no longer freeze arms or legs mid-action.** A still caught mid-action — arms overhead in a stretch, a jump shot's ball, a golf follow-through, a knee lifted in a dance, a lunge, bent over picking something up, mid-stride — kept that pose frozen for the whole line, or (with the old "finish the movement and settle" wording) turned round and walked off. Which limbs are mid-action is now read from the still's pose, not just its words (half of them said nothing a word rule could catch), and the clip holds her spot with one exception per limb: she lowers the raised arm, puts the lifted foot down, stands evenly on both feet, straightens up — facing the same way, not stepping toward the camera. A foot resting on a step or a wall is left as it is. Bent over on straight legs is no longer read as seated (she squatted down). Across 35 of the user's stills at the app's size on fresh seeds: limbs left frozen 40 of 105 clips → 5, anything off 60 → 24. Chest-up talking clips lower a raised arm or a camera held to the eye too, and keep looking at the camera after the line (31 → 26 of 64). A crouch (a volleyball ready stance) that nothing else caught now rises and stands — held 2 of 3 before, 0 of 3 after.
- **Fix: a standing still read as "mid" no longer sits her down.** The seated hold was chosen by how big her face was in the frame, and a standing, waving still at the farmers market came out sitting. Seated is now read from the still's pose (both thighs near level, or lying — the park bench, a record shop, a library read seated; standing, waving and stair-climbing stills don't), else from its words; only then the seated hold. Re-rendered: standing on 2 of 2 (the camera still drifts in a little at the end).

## [v2.6.0] - 2026-10-11

- **Security audit for running behind a reverse proxy.** Signed-out visitors used to get internal service addresses, model names, GPU, versions and data paths from `/api/health`, and the admin username from `/api/auth/session` — now only _is it up_. Sign-in had no brute-force limit beyond the general 120 requests a minute (and behind a proxy every visitor shared it): 5 failed sign-ins (or authenticator codes) for a username now lock it for 15 minutes, 20 per client address, and an unknown username takes as long to refuse as a real one. Rate limits use the address the proxy saw (`X-Real-IP`, else the last `X-Forwarded-For` entry), not one the visitor wrote. The server no longer fetches private or local addresses for shot and webhook URLs a signed-in user supplies (checked after DNS resolution; the configured ComfyUI and the app itself by exact origin); a request may not name its own ComfyUI address while login is on unless `COMFYUI_ALLOW_CLIENT_URL` says so; a signed-in user no longer falls back to the shared `_global` gallery. Pages send `X-Frame-Options`, `frame-ancestors 'self'`, `nosniff`, a referrer policy and no `X-Powered-By`. Dependencies: `sharp` 0.35.5 everywhere (libvips / libheif / librsvg CVEs on uploaded images), `nodemailer` 10.1 — production dependencies audit clean. New _Running behind a reverse proxy_ checklist in docs/configuration.md.
- **Fix: Castcut at the machine's IP address, or behind a reverse proxy, refused every request.** The production server compared the browser's origin with its own `localhost` address, so a page opened at `http://192.168.x.x:47832` (even `127.0.0.1`) got _Unauthorized_ on every call — ComfyUI looked unreachable — and a login through a reverse proxy was refused. IP addresses and `localhost` now count as the app's own address; a proxy's public name goes in the new `PROMPT_TRUSTED_HOSTS` (other names aren't trusted, so a DNS-rebinding page still can't get in). The session cookie is `Secure` only over HTTPS, so logging in over plain HTTP sticks.
- **Two-person adult clips can run on LTX-2.5.** Under Animate, with LTX-2.5 picked: _Use LTX-2.5 for two-person adult clips too_ (off by default — they stay on WAN). Plain LTX moved about half as much as WAN on the user's stills and drifted from the act to a kiss on one. Tuned with the user over a day of A/Bs: they run at the same 24 fps as every other LTX clip with a gentle tempo line (conditioning at 12 fps matched WAN's pace, but the user preferred LTX's own; a stronger line overshot to 2–5× and looked sped up); an anatomy line plus holding the still harder on the first pass (0.85 instead of 0.7) keeps genitals one consistent shape frame to frame instead of blobbing and merging; and it renders at 1024 on the long side (768 hid the detail, 1152 was no steadier; ~38 s a clip). Across 10 stills — making love, reverse cowgirl, straddling, oral, face-down, kneeling face to face, mating press, standing — it held the act every time, where WAN drifted on 2 of 6. Add sound gives them breathing and the room.
- **Room sound under talking clips** (on by default — _Room sound under the voice_, under a slot's or scene's line; needs castcut-nodes 1.7.0 in ComfyUI). Asking for room sound in the talking prompt did nothing, so it gets its own sound-only pass of the place. The first version listened to the talking picture, read her lips and spoke a second, garbled line louder than hers (the user's night clip); it now listens to a blurred copy (no words in the room track on 3 of the user's clips; a frozen still gave silence), and the new **Castcut Audio Match Level** node sets it 20 dB under her spoken level (15 sounded a little loud to the user) — the raw pass varied by 30 dB from clip to clip. The line still transcribed word for word. Shops, cafés, plazas and more have their own sounds; a place the pass leaves silent stays silent.
- **Talking clips from a still caught mid-movement settle first.** A stride, a spin or a dance step was held frozen for the whole line (or she walked on into a close-up); now she finishes the movement and stands, balanced, then talks — wide and standing on 8 of 8 (walking, spinning and dancing stills). Climbing stairs is left as it was (settling there turned her round and up them).
- **Fix: talking clips from standing stills no longer sit her down.** The pose hold added for the zoom fix ("sitting or lying, she stays that way") sat standing women down on the pavement in 6 of 6 replays (coffee, fountain, harbor stills). Wide (full-body) talking clips now hold "exactly the pose and position of the first frame" without posture words — standing 8 of 8 — and the seated wording stays for mid (seated / knees-up) stills, where it kept the park-bench clip full-frame.
- **Talking clips keep the scene alive.** Steam from a coffee, candle flames, a fountain, water, leaves, rain or snow, people in the background — named from the place and the spoken line — keep moving while she talks (the user's coffee clip: the steam never moved; with the cue it rose and curled on 2 of 2 seeds).
- **Refine detail (opt-in, under Animate).** LTX-2.5 clips get one more pass through Lightricks' Refine-Details IC-LoRA, guided by the clip's own frames: crisper texture, about 2× the time, and it can shift her face a little (frame-1 face distance 0.28 → 0.68 on one test still). Talking clips keep their voice (the refine sees it frozen; the MP4 audio is byte-identical) and their lip timing (mouth movement 0.97–1.00 correlated with the unrefined clip, 4 clips). Needs `ltx-2.5-22b-ic-lora-refine-details-1.0.safetensors` (Hugging Face, license click-through) and a working ComfyUI-LTXVideo pack; without them the clip renders as before.
- **LTX-2.5 is now the clip engine for everything but two-person adult clips.** With LTX-2.5 picked, clothed one-person clips no longer fall back to WAN (they kept her face closer on LTX — see below); untick _Use LTX-2.5 for clothed one-person clips_ under Animate to send them to WAN. Two-person adult clips stay on WAN unless _Use LTX-2.5 for two-person adult clips too_ is ticked. Text-to-video and extend still run on WAN (LTX-2.5 here is image-to-video only).
- **Clothed one-person clips on LTX-2.5 keep her face closer.** They now hold the still harder (0.85) and render at 1024. Scored against the still's face on 8 of the user's stills (lower = closer): WAN 0.79, plain LTX 0.71, held LTX 0.55 (worst frame 0.90 / 0.82 / 0.71). One of the 8 walked away down the stairs instead of climbing them.
- **One-person adult clips on LTX-2.5 get the same tuning** (calm tempo line, firmer still hold, 1024; no two-person anatomy line). On four solo stills: plain LTX lost her anatomy over the last frames of one clip where the tuned one kept it, was clearer on another, and the tuned clips moved like WAN where plain LTX overshot (60 vs WAN's 37).
- **Fix: two-person adult LTX clips now get the settings tuned for them.** The firmer still hold and 1024 size were dropped on the way to the queue, so only their prompt lines had applied.
- **Animate asks what should happen.** Animate on a Day slot (the card's ⋯ menu or the slot sheet, desk and phone) opens a sheet: the engine the clip runs on (WAN Rapid AIO, LTX-2.5…) and _What happens in the clip_, prefilled with the slot's beat. Type your own direction in plain words — it goes through the same template the beat would (the clothed-clip template, or the fixed intimate template on adult moods), so it's formatted for the engine; _What gets sent_ shows the prompt as you type, _Back to the beat_ restores the default. Talking slots say their line instead. _Animate all_ still runs straight away.
- **Four more ways to say a line: Nervous, Scared, Shouting, Sing-song.** Tested on one still and line, same seed, against Natural (≈195 Hz, −15.7 LUFS, 60% voiced): Nervous 252 Hz with a wide wobble and 35% voiced (hesitant breaks); Scared louder (−12.9) and faster; Shouting +3.5 LU at 380 Hz ending on "!"; Sing-song 278 Hz, 80% voiced, slower — every clip said the words exactly. Sad, Sleepy, Confident and Sarcastic were tried too (two seeds, two wordings each) and did not change the delivery consistently, so they are not offered.
- **"How it's said" is a dropdown.** Under a line on Day and Story (and beside each line in _Make it 30 s_, where it now shows from the start instead of only after a line was typed).
- **Add sound: the place, not just "room sound".** _Add voice_ is now _Add sound_ (it never added words — a dub can't move lips): a silent clip gets the sound of its place — the slot's Setting (Story's Setting) with its likely sounds: waves and gulls at a beach, birds and a breeze in a park, murmur and cups at a café, traffic in a street, keyboards in an office, a quiet room with a clock at home, hushed late at night. On a beach still, same seed: the old prompt gave a low tonal drone; the new one a broadband wash of waves and wind, no words.
- **Fix: talking clips still punched in on seated stills.** Keep the full frame only protected full-body stills (face under 8% of the height); a park-bench still at ~8% got the plain "looks into the camera" wording and LTX cut to a face close-up within 2 s. Stills kept whole up to 16% face height — and stills where no face is found — now get the wide-shot wording too. Replaying that still with an angry line, 4 seeds: the wide wording held the frame in 2 of 4 (she stood up in the others), a "medium-wide, same distance" wording in 0 of 4 — and the wide wording plus "in the same pose as the first frame — sitting or lying, she stays that way" held seated and full-frame in 4 of 4, which is what ships.
- **Fix: Studio's sidebar sometimes lost the film card.** It read the Cast once at first paint; when the Cast list loaded a moment later it stayed hidden. It now follows the Cast list and settings as they load.
- **Fix: "Clip unavailable" on Day after a reload.** A clip that failed to load once — the first request after a reload, a busy ComfyUI — stayed "Clip unavailable" on its card while it played in the lightbox. The card now retries (twice, with a short back-off), retries once more on its own after a few seconds, and has _Try again_.
- **Preview the cut.** _Cut options → ▶ Preview the cut_ plays the film as it will come out, before any encode: shots in your order, holds (fitted to the music or a set length, on the beat), clip trims, waist-up / chest-up framing, the slow zoom, crossfades, captions and the title card, in the cut's shape (16:9 letterboxed, 9:16 and 1:1 crop-filled) — with the music and the lines at their levels, the music ducked under lines. Play / Pause and a scrub bar. It uses the encodes' own timing and drawing, so what you see is what you cut. (Levels above 100% play at 100% in the preview.)
- **Auto-review stops re-rolling good outfits.** When Auto-review says a one-person still is in the wrong outfit, it now takes a second look before re-rolling: it describes her clothes plainly and checks that loosely against the plan. A tuxedo seen as "blazer and trousers", cycling kit as "black top and shorts", a samurai set as "kimono" no longer cost a re-roll. Measured on 30 of your Day stills, each also paired with another still's outfit: the old one-step check flagged 7 of 30 correctly dressed stills (and caught 25 of 30 wrong outfits); with the second look, 0 of 30 false alarms and 20 of 30 caught. A miss that stands now says what she is wearing: _outfit does not match — she is in white floral nightie_.
- **Fix: Day and Story clips on "WAN Video" sampled like full WAN 2.2.** Castcut's clip graph loads the Rapid AIO file for every WAN engine, but plain _WAN Video_ (also the fallback when LTX-2.5 can't take a shot) used full-WAN sampling — Max = 40 steps at CFG 5 with uni_pc on a CFG-1 model: ~10× slower and overcooked. Those clips now sample as Rapid AIO (Max = 8 steps, CFG 1, euler_ancestral / beta).
- **Checked before the cut: files, black frames, sound.** Pressing _Cut film_ (Day and Story) now reads each shot's file first ("Checking the shots…"): a file that's gone, a still that is black, a clip that is mostly black or goes black for over 1.5 s, and a talking clip with no sound or a silent track ("its line won't be heard") join the face / pose / Auto-review list in _N shots need a look_ — Retry, Leave them out, or Cut anyway. A shot ComfyUI can't be reached for says so, rather than calling the file missing. Measured on real media through the server's ffmpeg: a black PNG, a silent track (−91 dB), a clip without audio and a 2.5 s black gap were each caught; the night sample still (brightness 118 of 255) and a normal talking clip (−12.8 dB) were not.
- **What the cut will quietly do, said up front.** Under _Ready to cut_, Day lists what would otherwise happen silently — _Evening: the still failed — left out_, _Morning: the clip failed — its still is used_, _Afternoon: its line won't be heard (no talking clip)_ — and every Cut (Day and Story) says which checks have run on the shots going in: _Checked: faces 3 of 4, auto-review · Not checked: pose_.
- **Looks like the Cast.** Each finished Day still has a face mark — _Looks like Nora 72%_, _Face may drift 48%_ (amber) or _Not Nora? 31%_ (red) — from its measured face match, and the Cut shot list shows the same mark per shot (Day and Story; Story uses its own, lower bars for staged scenes). Before, the face match showed only in the Gallery and on Story scenes.
- **Trim clips in the cut.** The Cut shot list has _from … to … of 6.2 s_ on every clip: the cut plays only that piece, its voice trimmed with it, in both the server and the browser encode; the length fit and _Score this film_ count the trimmed length. Checked on a server encode: a 1 s → 3 s trim played exactly source seconds 1–3.
- **Square and 1080p cuts.** _Cut options_ has **Shape** — Widescreen 16:9, Vertical 9:16 or Square 1:1 (new, crop-filled like vertical, for feed posts) — and **Size**, 720p or 1080p (Day and Story only cut 720p before). The poster follows the shape.
- **Closer framing for a still, by crop.** Each still in the Cut shot list has _frame: as shot / waist up / chest up_: the still is cropped around her face (3:4, never under 420 px tall, so a tiny face gets a looser crop rather than mush) before either encoder sees it; a still whose face can't be found stays as shot and the cut says so. Prompts can't do this: asked for "a close-up from the chest up" or "the frame cuts off at her waist", Edit 2511 kept her thighs in frame on all four replays of a seated vacation still (2026-10-11).
- **Pick the poster, even from a clip.** _Poster_ on any shot in the shot list makes Save poster use it; on a clip, _frame at … s_ picks the moment (default: the trim's in point). Before, the poster was always the first still.
- **Sound mix.** _Music_ (0–150%) and _Lines_ (50–200%) levels under the audio bed set how loud the music and the talking clips' voices sit in the cut; the music still ducks under every line. Server encode only (the browser fallback cuts picture only).
- **What the Day holds the same.** Above the Day's clothing a _Held across the Day_ row says what every still keeps and what each is free to change: _Face · plate + face finish_ (or _no plate_), _Clothes · Sage slip dress (1 slot differs)_ (or _per slot_), _Place · Brick loft home (2)_ (the Cast's recurring places, or _each setting its own_), _Weather · rain_ (or _Light · each slot its own_) — and _free in each still: pose, setting, beat_. After the stills land, the face mark on each card checks the face; clothes and places are not measured.
- **How long a batch will take.** Under Day's buttons: _Queue the rest: 2 stills · ~1 min each · done in ~3 min · 1 job ahead_ and _Animate all: 3 clips · ~4 min each · …_, timed from this machine's own recent renders (or "no clip timed on this machine yet"), on the desk and the phone Day.
- **Preview the mix.** Under the audio bed, _▶ Preview the mix_ plays the music and every talking clip's line together in the browser, at the _Music_ / _Lines_ levels, each line where the encode will put it (same timing as the server mix: trims, crossfades, title card) and the music ducked under it — before spending an encode. Sound only.
- **Every film remembers how it was cut — re-cut it in another shape.** A cut film (Day, Story, episode, Cast film) keeps its recipe on its Gallery entry: the shots in order with their trims, framing, captions and holds, the music and its levels, the length and title options. On the Cast page each such film has _What's in it · Re-cut_: its shots listed, and **Re-cut** at another shape and size (a widescreen Day as a 1080p vertical for Reels, say) — saved as a new film beside it, without opening the Day or Story again. Shots that lived only in the browser (demo stills, uploads) can't come back and are counted.
- **Undo / redo for the Day plan.** Beside the plan, _↶ Undo Afternoon's beat_ / _↷ Redo_ step back through edits to places, beats, outfits, lines, poses and the number of stills (a burst of typing is one step; up to 30). It starts fresh when the Day changes Cast, so another Cast's plan never comes back.
- **Every episode keeps its Day — open it again.** Each Day cut now saves the Day it came from on its episode (the plan, mood, weather and the finished stills and clips — server URLs only, a few KB). On the Cast page, an episode's _What went into it_ lists each slot with its still or clip, place, beat and line, and **Open this Day again** puts that Day back on the Day board. Nothing is lost doing it: the Day that was there is kept aside, and Day shows _Opened Season 1, episode 2 again — Bring back the Day you had_ (which sets the reopened one aside in turn). For a Cast that isn't the one on Day, the episode's Day waits as their parked Day and comes in when they are picked.
- **Restore shows what a backup holds first.** Every _Import / Restore backup_ (Settings → Data, Settings overview, Profile, Studio history) now reads the file and shows it beside what is here — Cast (by name), films, renders, prompt history, workflows, and when it was saved — marking anything the file has less of (_Restoring replaces what is here: the file has less of cast_). The default restore downloads a copy of what is here first. It also says how many renders in the file live only in ComfyUI's output folder (a backup holds the list, settings and Cast, not the files). Before, picking a file restored it at once.

## [v2.5.0] - 2026-10-11

- **Three levels: Film, Studio, More tools.** Profile → Appearance describes them as such (Film is the default; _Back to Film_ resets to it), and Studio's sidebar keeps the film in progress at the top — the Cast, "Film · 2 of 3 · Day", its next step and _Back to Film_ — so switching to Studio no longer loses the film.
- **Made with: change or keep.** Under each picture in a still's _Made with_: Face / Look → _Change_ opens the Cast; Clothes / Shoes → _Change_ opens the slot's clothing; Pose guide → _Keep_ pins that pose for the next take (only when the guide names a pose Day knows) and _Change_ jumps to the pose preview.
- **A real sample Day.** The welcome's sample film and Day's _Demo stills_ are four stills of the demo Cast, Nora, morning to night (a 10-second reel with slow zooms, 0.5 MB), not gradient cards.
- **Phone tabs match the desk.** Mobile Studio's dock is Film · Day · Outfit · Story, like the desktop Film dock; Look, Cast, Gallery and Queue are under More (it had seven tabs to the desk's four).
- **ComfyUI offline is said everywhere.** The header chip names the problem in words — _ComfyUI offline_ (red) or _LLM offline_ (amber: rendering works, suggestions don't) — instead of an unlabelled dot; every page shows a _ComfyUI is offline_ banner (your work is kept, _Check again_, _Connection settings_); Queue, Animate and Outfit try-ons are disabled with the reason beside them, and Story's automatic clips wait. A render queued while it is known to be down is refused with that sentence, and a non-JSON answer from in between (a proxy, a crashed server) reads as words, not "Unexpected token … is not valid JSON". Before, Day said "Ready to cut" with a green "plate ready" and live buttons.
- **Lost jobs stop "running" forever.** A job ComfyUI has in neither its queue nor its history (checked twice, a moment apart) now ends as _Job not found — ComfyUI no longer has it… Queue it again_, with Retry; jobs that arrive by server sync are checked too. The demo install had three jobs "Running" for a week, with a Cancel button.
- **One film progress, Cast → Day → Cut film.** The header, the step strip, the Play Steps list, the Play page's button and the Cast page's _What's next_ now read the same model: three numbered steps (Cast, Day, Cut film) with Look, Outfit and Story named as optional and never counted ("Film · 2 of 3 · Day"). Before, the header said "2 of 2", the strip numbered five steps with Story but no Cut, the Steps list highlighted the optional Look under a header saying _Continue to Day_, and _What's next_ pointed at "Outfit kept" after a film was cut. A film saved for another Cast no longer shows as the picked Cast's progress, and the page re-reads it once server sync lands.
- **Made with.** A finished still's slot sheet (Day) or scene sheet (Story) shows what it was made from — Face, Look, Clothes, Shoes, Partner, Pose guide, End pose — read off the still's own graph, plus its Place.
- **Fixes:** Outfit's kit search was squeezed to ~40 px under the clothing-type filter; footwear _Browse_ fell onto a line of its own; focused inputs and dropdowns had no focus ring with reduced motion; the welcome stepper failed an accessibility check; Settings showed SMTP red on every local install; the phone Film nudge named the last film's lead instead of the picked Cast and counted "188 hours"; plain words for the adult-moods switch, Face finish's skip reason and _Heal & ready_; the welcome screen says up front whether ComfyUI is ready.
- **Bring your own voice.** Cast → Voice has _Use my own recording_ (any audio or video file — WAV, MP3, M4A, WebM, a phone video) and _Record_ (6 s from the microphone, where the browser allows it): the silence before the first word is skipped, the level evened out, and the first 5 s of speech kept as the Cast's voice sample, used like a kept audition (Deeper / Higher, _Steer talking clips_). Under 3 s of speech is refused with a note to record about 5 s.
- **Fix: Keep the full frame zoomed in to her face.** On a full-body still kept whole, LTX-2.5 punched in to a face close-up within about 1.5 s — 7 of 8 same-seed replays of a Day florist clip, whatever the camera wording said (stronger "no zoom" words and an end-frame guide did not help; the guide only dissolved back out). A full-body still (face under 8% of the height) now gets a wide-shot talking prompt that does not have her address the camera: 8 of 8 held the wide framing. With an _Excited_ line she can still stand up and the shot tighten to mid-body (2 of 4).
- **How a line is said.** Under a line (Day slot, Story scene, and each _Says…_ line in _Make it 30 s_) a **How** row picks _Natural, Whisper, Laughing, Excited, Tender, Teasing_ or _Angry_; it changes how LTX-2.5 delivers the words, in talking clips, conversations (the first line) and 30-second parts. Measured on two stills, same line and seed: all 14 clips still said the words exactly; Whisper came out 6–7 LU quieter and breathy (voiced frames 34–43% vs 73–75%, flat pitch); Excited and Angry raised the pitch from ~254 Hz to 360–410 Hz and read the line with an exclamation; Tender sat low and steady (~190 Hz); Laughing ~320 Hz; Teasing a little quieter and lower. Lip-sync held (0.62–0.75, one teasing clip 0.48 where she turned her head).
- **Make it 30 s parts have sound.** Parts without a line came out as digital silence (LTX took _"nobody speaks"_ literally); they now describe the place's sound — room tone, the small sounds of what is happening — and keep speech out through the negative only.
- **Lines in a 30-second clip.** After _Write the beats_, each part of an LTX clip has an optional _Says…_ line: that part speaks it, lip-synced, while doing its beat (the speech negative is dropped for it). WAN clips (two-person adult clips) cannot move lips to words — the sheet says so and their parts stay wordless.
- **Fix: a voiced clip could turn silent again.** Day's gallery sync put back the URL of the clip's original render, so an _Add voice_ (and now _Make it 30 s_) result could be replaced by the short, silent clip a moment later. A replaced clip now points at its own Gallery entry (the render's job is kept for _Make it 30 s_ to replay), and "the clip changed while…" compares clip jobs, not URLs the sync rewrites.
- **Long and voiced clips are kept in the Gallery.** _Make it 30 s_ and _Add voice_ results used to live only as a ComfyUI input file linked from the slot — not in the Gallery, and lost if ComfyUI's input folder was cleaned. They are now stored like any Gallery clip (kinds _Extend_ and _Voice_, linked to the clip they came from) and the slot points at the kept copy.
- **Make it 30 s survives leaving the page.** The job is remembered on the slot / scene: reload, switch tools or close the tab and it is picked up again when Day or Story opens (if the server restarted meanwhile, the slot says so and stops waiting).
- **Make it 30 s waits its turn.** Its parts queue behind renders already waiting in ComfyUI instead of jumping ahead of them.
- **Direct the 30 seconds.** _Make it 30 s_ opens a sheet: say where the clip should go (_"they finish their coffee, she grabs her bag, kisses him goodbye and heads for the door"_), tap _Write the beats_ for one line per part written from the scene and your direction, edit any line, remove parts or add more (up to 8 for a longer clip), then start — your beats are used as written; with none, they are written for you. Every part now names the slot's setting and rules out close-ups and new people: on a directed goodbye, the kiss had gone to an extreme close-up and the next part rebuilt the kitchen as a café full of strangers; the same six beats again kept the kitchen for all 32 s — bag, kiss in a wide shot, walk to the door, out.
- **Make it 30 s.** A finished Day or Story clip has _Make it 30 s_ (card menu): the LLM writes what happens next from the scene (a few small beats, the same people and place, at the scene's heat), and the clip is carried on in parts that continue from each other, then joined into one MP4 of about 30 seconds that replaces the clip (the short one stays in the Gallery). LTX-2.5 clips continue from their last 17 frames — the motion carries over and the overlap is crossfaded (spike: framing and clothes held where last-frame chaining zoomed in and changed her clothes by 15 s; seam jumps 2.2–3.4× → 1.0–2.2× normal motion) — with LTX's room sound and the face pass. WAN clips (two-person adult clips) replay their own ComfyUI graph from the last frame, so the engine, LoRAs and settings stay the clip's. Each start frame and segment is colour-matched to the clip's first frame (a 7-hop WAN chain had turned the room pink by 21 s; drift 26–36 → 4–9), and WAN segments are told to keep the camera still (it pushed in every hop). Live: a 5 s LTX kitchen clip → 31 s in about 6 minutes; a 4 s WAN diner clip → 29.5 s in about 15 minutes; no seam among the biggest frame jumps. Known limits: LTX framing can still drift in (1 of 2 runs), and faces and clothes can drift late in the clip.
- **One Engine editor everywhere.** Every page's Engine chip now opens the same Engine sheet Outfit and Story use, on desktop as well as phones; the docked Engine column beside Day, Refine, Compose and the other tools is gone, so each page keeps its full width.
- **Suggested lines fit the scene.** _Suggest a line_ asks for four candidate lines (a question, an invitation, a reaction, a joke — or for adult heat a request, a reaction, praise) said to the partner in the scene or to whoever is filming, about one concrete thing there, and keeps the one that names the most of the scene, skipping stock words ("perfect light"), the "That X? …" formula and lines already used in the Day. It no longer narrates the action ("Clinking cups with you"), and a Day slot uses the beat its still was made from. Day speaks with the Day Cast's personality rather than the Story persona's, and the catchphrase is left out (it put coffee into a beach bar). Story's writer gets the same "about something in the scene" rule. On 8 vacation beats: "That straw's stuck halfway, want me to nudge it?", "Your knee's higher than mine, no wonder you're winning this step", "That chocolate's melting right at the edge" instead of "Sorry, I didn't mean to wake the dawn with my elbow".
- **Setup lists everything sound needs.** The five LTX-2.5 files behind talking clips, conversations and Add voice are now downloads under Settings → ComfyUI → Models, marked _needs HF_TOKEN_ (Lightricks gates the repo: accept its terms once). Play checks has a _Score this film (ACE-Step 1.5)_ row saying whether the nodes and model are there. The Play guide lists what each sound feature needs.
- **Conversations: two people talking in one shot.** On a two-person clothed still, a slot or scene with a line can also have _Their reply_: Animate makes one clip where the lead says the line and the other person answers, each with their own voice and their own lip movement (LTX-2.5, about 6 s, full frame at 1152 px, the face pass on). _Suggest a reply_ asks the LLM for the other person's answer to the line. A kept Cast voice is left out of conversations (it would pull both voices toward hers). Live: both lines spoken in order word for word, two voices (her line ~230–280 Hz, his reply ~145–180 Hz), and each speaker's face moving during their own line. Two-person adult clips stay on WAN without speech.
- **Score this film.** Cut options on Day and Story have _Score this film_: an original instrumental in the film's mood, sized to the cut, made in ComfyUI with ACE-Step 1.5 (core ComfyUI nodes; the model is _ACE-Step 1.5 (film scores)_ under Settings → ComfyUI → Models, 10 GB). The Day mood or theme picks the style — Workday upbeat indie pop, Intimate slow sensual downtempo, Night out nu-disco, Lazy Sunday lo-fi — and a Story its tone (noir jazz, romantic piano, epic orchestral…). It becomes the cut's music: fit-to-music, cuts on the beat and turning the music down under spoken lines all apply. Live: 30 s of music in about 8 s; a Workday cut with two talking clips kept both lines clear over it.
- **Talking clips get a face pass.** LTX-2.5's fast model still smeared her mouth in some frames while she talked (user: "still a little facial distortion"). When ComfyUI has ReActor with CodeFormer (or GFPGAN), each talking clip's frames go through it at visibility 0.6 / fidelity 0.7 before the sound is added. Replaying the user's clip on its seed: the smeared and blurred frames came out sharp, same face, no added flicker (frame-to-frame jitter 0.893 → 0.883), lip-sync unchanged. More refine steps, no start-frame compression or no voice did not help. Without ReActor the clip is unchanged — Settings → Overview → Play checks now has a _Talking-clip face pass (ReActor)_ row: **Install** puts the ReActor pack on through ComfyUI-Manager, and Settings → ComfyUI → Models has _CodeFormer face restore_ when ReActor has no restore model (a new _Face restore_ model kind, `models/facerestore_models`).
- **Full-frame talking clips render larger.** With _Keep the full frame_ (or a still that isn't cropped) the face was about 60 px in a 768-px clip and the moving mouth smeared (user: "back to getting the face distortion"). Those clips now render with a 1152-px long side: replaying the user's clip on its seed, the face and mouth stayed clean (about 63 s instead of 45 s). Chest-up clips stay at 768.
- **Keep the full frame.** A Day slot or Story scene with a line has a _Keep the full frame_ switch: its talking clip animates the whole still instead of starting chest-up when her face is small. For cuts where the wide framing matters more than readable lips.
- **A kept Cast voice no longer warps the face.** The voice LoRA (trained on LTX-2.3) now steers only the first, half-size pass, at 0.5; the refine pass that draws the final face runs on the plain model with the first pass's audio frozen. Replaying the user's two clips on their own seeds: the LoRA on both passes warped the face (smeared mouth; a white-mask face as she walked into the camera); first pass only at 0.5 was clean on both, like no voice at all. Voice match to the kept sample: 0.79 on one clip (0.65 without the voice), no change on the other — so steering stays a switch, off by default.

## [v2.4.3] - 2026-10-10

- **Talking clips no longer warp her face when a Cast voice is kept.** With a kept voice, talking clips ran the LTX ID-LoRA at full strength; it was trained on LTX-2.3, and on LTX-2.5 it smeared and warped the face around the mouth (user: "weird artifacts around her mouth and face"). Replaying the user's own clip on its seed: with the LoRA the face warped in every sampled frame; without it, clean; at half strength, mostly clean. Steering clips toward the kept voice is now a switch on Cast → Voice (_Steer talking clips toward this voice_), off by default, and runs the LoRA at 0.6. Kept voices stay saved.

## [v2.4.2] - 2026-10-10

- **Talking clips sync: closer framing, and she stays to say the line.** From a full-body still the face was about 20 px tall, so the spoken line was there but the lips couldn't be read (user: night slot "not syncing"); and the clip still animated the beat ("walking out of the office building… mid-stride", "no wide-open mouth"), so she turned and walked out of frame mid-line. A talking clip now starts from a chest-up crop around the face when the face is small in the still (the app's face locator; same pixels, so the face and outfit stay hers), and its prompt has her stop, face the camera and say the line with small movements only. Live, same still / line / seeds: mouth-motion vs loudness 0.68 / 0.73 cropped vs 0.64 / 0.54 full-frame; the talking prompt 0.57 / 0.69 vs 0.53 / 0.59 with her staying in frame. A clip with an end pose keeps the full still. Clips made before this keep their framing — Animate again.

## [v2.4.1] - 2026-10-10

- **Add voice no longer puts words in a clip it cannot lip-sync.** On two-person adult clips (rendered on WAN, silent) _Add voice_ spoke the slot's line over the unchanged picture, so the words never matched the mouth (user: "talking sync seems to have broken"). Measured as mouth-motion vs loudness: 0.34–0.52 on those clips against 0.55–0.75 on LTX's own talking clips; re-rendering the face lightly to follow the audio did not raise it, and a stronger pass changed the scene. _Add voice_ now gives them sound without words — breathing, moans, the room (no speech detected on live dubs, where the old ones spoke the line) — brought to a steady level (the wordless sound came out near −50 dB), and a line is spoken only on clips LTX renders itself. Talking clips from wide stills (a small face, head turned away) sync less well: the line field says so; a camera push-in synced the lips but changed her face, so it isn't used.

## [v2.4.0] - 2026-10-10

- **Talking clips.** Give a Day slot or a Story scene a _Line in the clip_ and Animate makes a talking clip: the Cast says the line to the camera, lip-synced, with sound (LTX-2.5, about 5 s, saved as MP4). LTX-2.5 always generated a soundtrack with the picture; Castcut now keeps it. A line moves that clip onto LTX-2.5 even when WAN is the clip engine (only LTX makes sound). Live: 13 of 13 clips said their line word for word (speech-to-text), 40–45 s each.
- **Suggested lines.** _Suggest a line_ on the slot / scene sheet asks the LLM for one line from the beat, the time of day and the Cast's personality, and the Story writer suggests a line with every scene (_Use "…"_ on the field). Nothing talks until you put a line in. The tone follows the Day mood or Story rating: clean on Everyday / Sport / Vacation, teasing on Suggestive, a murmur to a lover on Intimate, short breathless dirty talk on Raunchy (explicit words allowed, consenting adults only).
- **Voice for two-person scenes (_Add voice_).** Two-person adult clips stay on WAN (LTX-2.5 drifts off the act), and WAN makes no sound. _Add voice_ (a slot's or scene's ⋯ menu) gives a finished silent clip a soundtrack without touching the picture: the clip is frozen and LTX-2.5 writes only its audio — the line if there is one, else breathing and moans. A slot or scene with a line gets it automatically when its silent clip lands. Live: a WAN straddle clip voiced in 39 s, the line heard word for word.
- **Cast voices.** Cast → Bible → _Voice_: hear the Cast in four kinds of voice (_Audition voices_ renders four short clips of them saying hello), keep one, make it a little deeper or higher. Later talking clips are steered toward the kept voice with the LTX ID-LoRA (Settings → ComfyUI → Models → _LTX ID-LoRA (Cast voices)_, 1.1 GB, LTX-2 Community License). Same still, line and seeds: similarity to her voice 0.81 / 0.78 vs 0.74 / 0.69 without a sample, and the pitch locks to hers. It steers the voice; it does not clone it. _Use this voice_ on any talking clip keeps that clip's voice instead.
- **Lines in the cut.** Cut film keeps each talking clip's sound at its place in the film, holds a talking clip for its whole line, and turns the music down under the speech.
- Clips with sound play in the lightbox (gallery clips have no file extension in their address, so a talking MP4 opened as a blank picture) with sound on, and Story's reel cards have controls on talking clips.
- **Places: one home, one workplace.** Every Day still set in a bedroom, kitchen, living room, bathroom, hallway or balcony was a different apartment, and every office a different office. Each Cast now has a home and a workplace — a fixed look for the whole place (walls, floors, windows) plus each room's own pieces — added to every still set there. Every Cast gets one without setting anything up; Cast → Bible → _Places_ picks another (4 homes, 3 offices), takes your own words, or turns it off. Story's writer gets the same place. Live (Rapid, 8 home beats): off, a different home in every still; with a place, one apartment throughout.
- **Day theme: Workday.** Dressing for work, the train, the office desk, presenting at a whiteboard, the office kitchen, leaving at golden hour, a glass of wine after work, heels off at home, the last email from the couch; with companions on, a friend from work in the lift, at one desk, at lunch, for after-work drinks and on the walk to the train. Dresses from business casual outfits, trouser and two- or three-piece suits, shirt and sheath dresses and blazers. Built on Everyday like the other themes; every scene has its own room and a stance the pose system knows.
- **Suggestive is more risqué: implied nudity and bolder boudoir.** New Day beats — solo (a sheet held across her chest, a towel after a bath, bare back on the bed, only an unbuttoned shirt held closed; lace bodysuits, stockings and garters, all fours on the bed, straddling a chair) and couple (under the sheets, one sheet or towel for two, a bubble bath, him unhooking her bra). An implied beat takes its own coverage line (`clothed-coverage.ts`: chest covered by an arm, hands, a sheet or a towel; never a nipple, genitals or a bare bottom) instead of "her clothes stay on", for one woman, a couple, two women or two men. The adult check's "bare" question counts an arm, hands, hair, a sheet or a towel over the chest as covered, and still re-renders a still that shows more. Story's Suggestive rating invites lingerie and implied nudity with the same limits.
- Live, three rounds (Rapid, Edit 2511 and Qwen-Image 2.1 solo; Rapid and Edit 2511 couples — 69 stills, no nipple or genitals shown). Fixes from them: implied scenes skip the dress plate and the picked shoes (a kit's boots ended up on her lying on the bed); the side-lying sheet beat covers her hips too; the open-shirt beats grip the shirt's own edges (every engine drew a separate cloth for "holding it closed"); an implied couple says what each has on — her sheet, towel or bath, him bare-chested — instead of "a flirty dress / shirt and jeans" (he sat in the bubble bath in jeans). Open-shirt beats kept drawing a separate towel in her hands: the coverage line offered "a sheet or a towel". An implied beat's line now names only the cover it has — the shirt itself (hands empty), the sheet, the towel or bath foam: shirt beats 4 of 4 without a towel, replayed on the same graphs.
- **Known limits.** Places don't reach the Intimate / Raunchy moods yet (their recipes pick and write their own rooms). Talking-clip sound is kept by the server's Cut film encoder; the in-browser fallback encoder still drops it. A kept voice steers talking clips toward it but isn't a clone, and the local LLM's suggested lines can repeat an opening — _Another line_ rolls again.
- **Play / shared boundary guard (step 1 of splitting out classic Prompt Studio).** A unit test builds the import graph and fails on any new import into the Play layer (Film, Cast, Look, Day, Outfit, Story) from shared or Studio code. Today's 152 crossings are recorded in `architecture/play-boundary-baseline.json`; the test also fails when one disappears, so the list only shrinks. The plan, the layers and the largest crossings (settings-cache, the mobile shell, studio-extras) are in `docs/architecture-boundaries.md`.
- Step 2 so far: Cast-change clean-up and the Day face-restore follow-up now register from Play (`registerCastChangeScrubber`, `registerJobCompletedHook`, wired by `PlayFeatures` from the root layout). Three shared helpers lost misleading Play names: `skin-refine`, `plate-render-size` and `prompt-recipe-mark`. Crossings went from 152 to 138, in 77 files instead of 89.
- UI slots and flags (`AppSlot`, `AppSlotOwner`, `app-flags`). The home dashboard's film cards, the queue's continue chip and the Gallery empty state (now `play/PlayGalleryEmptyPanel`, with a plain fallback for the classic app) are registered by Play. Files used only by Play are listed in `architecture/play-owned.json`. Crossings: 82, in 39 files.
- Data hooks: Play's synced fields (play metrics, campaign, saved clothing photos, dress plates) moved into a studio-extras section, with the same keys and apply rules. Play now registers its own local-data reset and the empty-screen "resume your film" link. The first-film onboarding milestones moved into `play-onboarding`. Crossings: 69, in 35 files.
- Pose data shapes moved to shared `pose-types`. The Gallery pose dialog lists registered pose targets (Play: Day slots, Story beats). The Queue page's Day/Story job labels and "Run next" repointing are a registered describer. The render core no longer imports Play at all. Crossings: 60, in 29 files.
- Play's tool settings types and defaults moved to `play-settings`, joined to the shared settings by TypeScript declaration merging. The phone app (`/m`) is classed as Castcut's. Crossings: 38, in 25 files; type-only ones went from 29 to 8.
- The Cast store split. `character-os` keeps records, looks, identity and the bible picture (now the shared `character-bible-picture`). Story fields, film cuts, Look packs and Cast-from-Story moved to `play-cast`, and a test checks feature fields survive normalising without Play. Crossings: 33, in 24 files.
- Shared media and plate helpers. Video and film checks moved to `media-kind`, and a look's plate resolvers to `character-plate` (Story's, Cast's and Outfit's modules re-export them). `cast-plate-thumb` became the shared `character-plate-thumb`. The Cast-plate watcher is mounted by `PlayFeatures` instead of the app shell. Crossings: 22, in 16 files.
- Last shared-to-Play imports. Cast identity on queued jobs moved to `character-identity`, face locating to `face-locate-client`, and beat reading to `beat-text`. Nav links resolve through `nav-links`, Cast pickers through `character-hooks`, and Gallery keepers through `gallery-judgment-hooks`; Play registers its behaviour for each. The first-run welcome and Settings' Play checks render through app slots (`shell.welcome`, `settings.firstRunChecks`). Clip assembly is now shared: `video-assemble` (Gallery stitch, Video continue), with the server encoder renamed from `film-*` to `video-*`. Play keeps the film cut (`character-film-assemble`). Crossings: 1 (the app shell's kiosk mode, which is step 3).
- Shell split (step 3). `AppShell` takes the Film kiosk from the root layout as a prop, and Play's bundle hoists moved to `PlayFeatures`. The guard now also reads bare `import 'x';` lines; it found the two hoists, which are fixed by this change. Crossings: 0.
- Classic Prompt Studio app (step 4a). `apps/prompt-studio` is a second Next app on the shared code, with generated route wrappers (`npm run gen:classic`), its own layout without Play, and `NEXT_PUBLIC_APP_PROFILE=classic` (name, workspaces, nav). Castcut's root layout became the shared `RootDocument`, and its Next config moved to `next.config.base.cjs`. The classic type-check found shared code using Play's merged types; fixed. Story bible helpers moved to `play-cast`, Play's Cast fields are kept through `registerStickyCharacterFields`, and Workflow health and LoRA "Check on Cast" take Day's partner and plate through registrations. CI builds the classic app.
- Castcut trim (step 3). The plugin runtime and the adult generator plugin load only in Prompt Studio (`PromptStudioFeatures` in its layouts); the scheduled scene batch and scheduled campaign, which run Generate, are Prompt Studio's (hidden in Castcut's Settings, runner not mounted); the admin feature picker lists only features whose pages the app has (`featureInApp`). Simple and Full are already folded into Film and Studio in Castcut and stay real modes in Prompt Studio.
- Castcut without the classic tools (step 2). Prompt Studio's own pages moved to `src/studio-app` (not routed by Castcut): Generate, Prompt Editor, Image → Prompt, Variations, Outpaint, ControlNet, Format, Lint, Negative, Topics, Audio, Mesh, Logo, Fantasy, Pet, Background, Studio, the workflow editor and Plugins. Castcut keeps Video, Compose, Refine, Inpaint and the Dashboard; links to the moved pages are hidden (`appHasRoute`, `AppRouteLink`). Prompt Studio's routes come from both folders. Their e2e tests are tagged `@classic` and run against the classic app (`npm run test:e2e:classic`).
- Film-only Castcut (step 1). Castcut's "/" opens Film; its sidebar, command palette and Gallery handoffs list only Castcut's pages: Film, Cast, Look, Outfit, Day, Story, Character, Video, Refine, Inpaint, Compose, Gallery and Queue (`appOffersRoute`). The other classic tools are Prompt Studio's; their pages still answer by URL for now. Workspaces are Film and Studio (Simple becomes Film, Full becomes Studio); Film's "All tools" opens the sidebar layout on the Gallery.
- Prompt Studio wording. Castcut's product name, film-loop copy and Play links no longer show in the classic app. `appHasRoute` drops links to Play pages (nav, scene switcher, onboarding steps); the output prefix, ComfyUI workflow folder, login, TOTP issuer and bug-report repo follow the app; Dashboard, Queue, Video, Settings About and the Data funnel show Castcut's film copy only in Castcut. Castcut's own wording is unchanged.
- **Side-lying solo looks natural.** "Top knee raised high" shot the top leg straight up in a near-split: 4 of 7 of the user's own renders of "alone on her side… at 3 a.m.", the most re-rolled beat since 2026-10-06 (six sessions), and 3 of 3 replays. The recipe now has the knee drawn forward with the foot resting on the mattress: natural, hand at her vulva, 3 of 3.
- **Solo fingering: fingers inside, not two hands framing.** Seated and on-her-back solo stills whose beat says "both hands" came out with both hands spreading her open and the fingers beside the vulva, about 11 of 12. The recipe now puts two fingers of one hand inside, palm against her vulva, and the other hand on her breast, with the Moment worded the same way: fingering 10 of 12. On her back with knees pulled to her chest (or ankles near her shoulders), one arm now hooks under a knee to hold that leg back while the other hand fingers: about 6 of 8, against about 1 of 8 before. Toy beats are unchanged.
- **Raunchy clothing gags stay nude.** Moments like "as her nightshirt rides up" or "pulls her shorts down" kept the garment on a nude still (a white top 2 of 2, shorts 1 of 2). The nude recipe now drops the garment line ("pulls her close"): nude 6 of 6. This applies to every pairing.
- **Two-women lap.** "Side view of the chair… sits in it" sat them side by side in all 12 sweep and replay renders. The two-men lap wording ("sits on top of her, astride… one on the other's lap", side view) puts one on the other's lap 5 of 6. Also checked from the sweep: a man appearing in two-women stills (3 of 86) is seed luck, not the pose map. No man in 24 replays with or without the map, and removing the map made the framing worse.
- **Two-men Raunchy: cowgirl and picked-up lifts.** "Cowgirl" in a two-men Moment gave a man a vulva (1 of 2). It now reads "riding his boyfriend" ("…facing away" for reverse), with male anatomy 4 of 4. "Picked up and fucked by…" lifts get the counter-edge wording: seated 4 of 4.
- **Gallery backups setting.** Settings → Data → Gallery backups → "Keep a backup copy of each render" is on by default: the Gallery copies every finished still and clip so renders survive ComfyUI purging its outputs. Turn it off to save disk space; new renders then live only in ComfyUI's output folder. Copies already kept stay.
- **Progress shows steps ComfyUI reused.** When ComfyUI skips steps it has cached (the second of Two takes, a re-roll), the progress line adds "· N steps reused".
- **Two-men lift.** "Lifted onto his boyfriend… legs wrapped" came out as a standing hug (4 of 4). The recipe now seats him on the counter edge with his boyfriend standing between his knees, and the Moment says the same: 5 of 6.
- **Duo still counts skip the queue (castcut-nodes 1.6.0).** The two-person count check (faces, hands, bodies, wrists, ankles and parts, used to order Two takes) ran as a queued graph and waited behind whatever was rendering (31 s seen behind a sweep still). The pack's new `analyze` `duo-counts` op runs the same Impact detector nodes in-process on the CPU, plus DWPose, in about 1 s. It matched the queued graph on 8 of 8 live stills, and the graph remains the fallback. The LoRA check can't move: it re-renders the still, which has to queue; its face scoring already uses the pack.
- **Two-men adult stills: clothes, lap and straddle.** From the same-sex sweep, tested on its own graphs over three seeds:
- **Clothes:** "a dress pushed up" becomes "a shirt and trousers pushed up" for two men, and that slipped past the nude recipe's clothes filter, dressing the partner (4 of 4). Now both are nude, 6 of 6.
- **Lap:** they sat side by side (4 of 4). The two-women wording, astride his lap as "two separate bodies", in side view: 6 of 6.
- **Straddle on the bed:** the rider stood over him (2 of 2). Now he sits upright astride him, knees on the mattress: 3 of 3.
- **Not fixed:** lift beats still miss.
- **Outfit and dress plates are back on Edit 2511.** Klein 9B Distilled was faster but lost the picked clothing's detail. Outfit's default engine is Edit 2511 again: an Outfit switched to Klein goes back once, and Klein stays available in the Engine chip. Dress plates (Day, Story, Outfit Keep) render on Edit 2511 when it's installed. Plates now record the engine that made them; Klein-made plates, including unmarked ones from 2026-10-08 when Klein was the default, are re-made on 2511 the next time they're needed.
- **Man–woman oral contact on Rapid.** When she goes down on him, the recipe said "both faces in frame… looking up at him", and she knelt beside him holding it with her mouth off it (0 of 6). It now uses the side view that fixed two men: her face in profile at his hips or lap, "exactly one man and one woman". Contact went to 5 of 6 on the user's sweep graphs; one render added a third person.
- **Story points at the right pose map.** With no clothing image, a Story still's pose map goes in as Image 2, but the prompt called it "Image 3", a picture that wasn't there (101 of the user's Story stills). Story now renumbers the way Day does. The adult nude line ("Image 1 and Image 2 fabric…") no longer blocks the renumbering on Day or Story. A same-seed replay of 10 stills changed little: Rapid follows the map in its slot either way. This is a correctness fix.
- **No limit on saved clothing photos and shoes.** Both lists kept the newest 12 and silently dropped older ones; now they keep everything. The picker strip scrolls, and Browse searches the whole list. Pack imports no longer warn about overflow.
- **Outfit stage keeps its place while rendering.** The try-on renders in a fixed square frame with ComfyUI's live preview and the queue position / render % (as on Day). With Front and back on, the back frame is there from the start and fills when the back view lands, so the page no longer jumps. Picking an earlier try-on from the strip holds until the next render starts.
- **Outfit keeps every try-on.** The stage strip was capped at 4 (the oldest dropped off); now it keeps them all.
- **Outfit back view keeps the shoes.** The back view now names the picked shoes. For heels it adds a keep-the-heel-shape line: stilettos had come back as block heels 4 of 4 times, 0 of 4 with the line. For flat shoes (sneakers, flats, loafers…) it says flat soles, no heel; this follows a report of sneakers turning into kitten heels.
- **Wardrobe packs: export and import your clothing and shoes.** Under Saved photos and Saved shoes in the Clothing picker (Outfit, Day, Story): **Export pack** downloads your saved clothing photos or saved shoes as a .zip (the packshots plus their descriptions and shoe words); **Import pack** adds a pack's clothing and/or shoes to your saved lists, uploading the pictures to ComfyUI and skipping ones you already have. For moving to another install or sharing. Checked in a browser: 12 clothing photos exported, re-import said all 12 were already saved, a fresh install added all 12; a two-pair shoe pack added both.
- **Day's camera moves.** Every Day still was the same shot — full body, eye level. Clothed one-person stills on Edit 2511 now rotate by time slot through eye level, a low angle, a slightly high angle and a wide shot with more of the place, whole body always in frame (a re-take keeps its slot's camera). Edit 2511 followed all three on four of your Everyday stills with the pose, outfit and shoes kept. Duos, Sport and the adult moods are unchanged.
- **Walking hand in hand holds hands.** The stride line said "arms swinging", which fought the hold: hands were joined in about 4 of 8 takes. It now says their near hands are joined, fingers interlaced: 8 of 8 (four hand-in-hand beats, two seeds).
- **Shoes on auto follow the beat.** "Lacing boots" got white sneakers from this morning's automatic pick; a beat that names boots, heels, sandals, sneakers or loafers now gets that kind. "Walking home" no longer counts as a bare-feet place ("at home" still does).
- **Scissoring is scissoring again.** Since Oct 5 a scissoring beat rendered as missionary (the seated wording and its pose drawing merged legs and once added a third person). Without the drawing and with each leg placed in words, a couple scissors for real: 5–6 of 6 across a couch and a bed, three seeds each. Two women keep the side-by-side pose that tested clean; two men keep kneeling.
- **No mirror twin on the bathroom-sink solo.** "Leaning back against the mirror" and "fogged mirror" drew her reflection as a second figure on every take (3/3); she now leans on both hands on the counter in front of a plain tiled wall (0/3).
- **A pose drawing that contradicts the scene no longer judges it.** The sink beat's drawing is a standing figure, so the pose check called the (correct) sitting still a miss and the redo asked for "body standing". When the drawing's posture disagrees with the posture the scene words give, the pose check stands aside.
- **Klein Enhancer settings never reached ComfyUI.** The settings sent with each queue were trimmed of every Klein Enhancer field (on/off, text enhancer, color anchor and its strength, identity preset), so the server always used the pack's defaults (anchor 0.45) whatever Settings said — and Outfit's 0.1 cap never applied. They are kept now.
- **Outfit try-ons on white, in even light.** A Look handed Outfit its whole moodboard prompt ("Compose a cohesive scene…", sunset backlight, rooftop, amber palette) as styling notes, so a try-on asked for white seamless and a sunset rooftop at once — warm, hard-lit, over-baked Klein try-ons on rooftops. The try-on now drops those scene lines (already-saved notes too), asks for soft, even studio light on white, and a Look gives Outfit only its style notes. Re-rendered on two of your try-ons, both seeds: white background, even light, same outfit and shoes.
- **Fix: opening Outfit in a new browser could wipe its settings on the server.** The automatic switch to Klein (added earlier today) saved Outfit's settings while the first pull from the server was still running; edits made then win per tool, so the near-empty local Outfit record replaced the server's (plate, clothing photo, shoes). The switch now waits until this page has synced with the server. Checked with a fresh browser on a copy of the data: everything kept, engine switched.
- **Day's dress plate renders on Klein 9B Distilled when it is installed.** Tested on Dara in her burgundy lace-up dress and woven wedges, then six of her own Day stills started from each plate: the Klein plate took 10–24 s against about 80 s on Edit 2511, came out with the wedges on (the 2511 plates were barefoot on both seeds and needed a shoe pass), and the Day stills built on it were as close to her face (0.51 vs 0.59, lower is closer). It renders portrait like the Cast plates, with the color anchor at 0.1. Without Klein, plates render on the still's engine as before.
- **One dress plate for every engine.** Plates were filed by the engine that asked for them, so an Outfit Keep made on Klein was never found by a Day on Edit 2511. A plate is now keyed by the Cast plate, clothing and shoes only (stored plates are dressed once more under the new key).
- **Klein Outfit try-ons no longer look over-baked.** The Klein Enhancer's color anchor (0.45 by default) gave Klein 9B Distilled try-ons hard contrast, darker crunchy skin and over-sharp hair. At 0.1 they read as photos and keep their colours; switching the text enhancer off made no visible difference (A/B on two of your try-ons, 2 seeds). Outfit caps the anchor at 0.1; the Settings value is unchanged for everything else. The Klein Enhancer pack is current (3.4.4).
- **Story is reel first.** The page opened on setup (the identity photo card with Choose File / Isolate / Scan, the outfit row, an Engine column) with the story itself further down. Now the story leads: the newest scene large with all its actions, the scenes so far as a numbered strip (tap one to bring it up; a failed or flagged scene is marked), Cut film under it, then What happens next. Cast, photo and outfit sit in a slim side column (the Cast card folds once it is set up), with Animate → Cut beside the story. The Engine opens from the chip. Gone: the second step bar, the Watch player as a second big picture (now "Watch the story so far"), and the empty reel's extra Roll button. Phone Story uses the same stage near the top and hides the Character name box when a Cast lead names the story.
- **Story used another Cast's photo.** Story only loaded the Cast's plate when it had no photo, so a photo set for another Cast stayed: continuing as Sunny Dara, Story still held Mateo's cutout and would start stills from it whenever no dress plate or face crop took over. Story's photo now remembers whose it is and reloads for the active Cast. The phone's Story card showed the old phone plate list (Mateo) instead of the photo beats queue with; it shows Story's own photo and the Cast's name now.
- **"Is it installed?" was always unknown with the server's ComfyUI address.** With no ComfyUI URL set in the browser, the cached inventory was never found, so checks that pick an engine by what is installed (the shoe pass's Edit 2511, Outfit's default) saw nothing. They now read the server-default inventory, and Outfit fetches it when nothing is cached.
- **Outfit on Klein 9B Distilled.** Tested on 8 of your saved clothing photos, two seeds each, against Edit 2511: Klein was about three times faster (median 16 s vs 55 s), put the picked shoes on 12 of 12 try-ons (2511: 2 of 12 before the shoe pass) and kept her face nearly as close to the plate. Outfit now switches to it by itself when it is installed (else to Edit 2511), once — pick another engine and that stays, until a better default is installed. With Klein the shoe pass no longer runs blind when the shoe check can't answer (it would swap to Edit 2511). A clothing photo of a top alone left her in the plate's underwear on Klein; the try-on now asks for simple bottoms when Image 2 is only a top (3 of 3 with shorts; dresses, sets and bodysuits unchanged).
- **Outfit is a fitting room.** The page was a long column of setup cards (Character, Plate, Pose, Clothing behind a Choose… sheet, Quality, a row of buttons) with an Engine column beside it and the try-ons at the bottom. On desktop it is now three columns: who is trying on and her plate · the try-on itself, large, with Keep / Again / Fix / Pass and earlier try-ons as a strip under it · the clothes picker right on the page, with Try it on at the top of that column (it stays in reach under the header as you scroll the kits and shoes). The Engine, quality by hand, LoRA and identity lock open from the Engine chip. The page's own second step bar, the "Ready to keep" note and "Skip outfit · Day" are gone (Continue to Day is in the header). The phone page leads with the same stage under a "Trying on" row, with plate controls folded away once there are try-ons.
- **Outfit tried clothes on the wrong person after a Cast switch.** Picking another Cast kept the previous Cast's plate (Sunny Dara picked, Mateo's plate and face used). The plate now remembers whose it is and reloads when the Cast changes.
- **Picked shoes on Outfit try-ons, even when the shoe check can't run.** The fitting page checks her feet after a try-on and puts the picked shoes on when they're missing. When the check couldn't run — most often LM Studio failing to load its vision model while ComfyUI is busy — the shoe pass was skipped, and plain try-ons with picked shoes come out right only about 1 time in 10 (Castcut_03148 stayed barefoot that way). The pass now runs whenever shoes were picked and the check gave no answer; the same for Day's dress plate.
- **No more bare feet in the street.** With shoes left on auto, the short prompts every Day still now uses named no shoes and the Cast plate is barefoot, so she walked city streets, boardwalks, subway platforms and crosswalks barefoot (the overnight sweep of 513 clothed stills: across Everyday, Vacation and the themes; Sport kits were fine). Day now names a pair that suits the outfit and the place — sneakers, loafers with a suit, heeled sandals with an evening dress (never for a man), flat sandals on vacation: 8 of 8 in replays. Bare feet stay at home, in bed, at the beach or pool, on a yoga or martial-arts mat, in a robe or swimwear; shoes you picked always win.
- **Face finish no longer roughens her skin.** The face pass asked for "natural skin texture, sharp natural detail" with the `euler` sampler, and often added freckles, red spots and an older, blotchy look. It now asks for clear, even skin and samples with `euler_ancestral`: clean on 4 of 4 replays of your stills, with likeness slightly closer. It also runs on the fp8 Edit 2511 files when installed, like Day stills, with the same faces.

## [v2.3.5] - 2026-10-07

- **Smaller app bundle.** The gallery's "change the outfit" variant loaded the whole wardrobe catalog (~500 KB gzipped, the app's largest chunk) into the browser to pick one outfit. The pick now runs on the server (`/api/catalog/wardrobe-mutation`); a named outfit needs no catalog at all. Client JS went from 3.37 MB to 2.88 MB gzipped.
- **Two women and two men, tested.** Today's fixes were re-run for same-sex pairs. Face-down and spooning already worked. Two women's lap turned her to the camera with her girlfriend behind (2 of 2); it's now a side view, face to face (3 of 3). Two men against a wall posed apart; they now drop the pose drawing and get the side view (in contact, 2 of 2). Two women against a wall were already in contact with the drawing, so it stays.
- **Standing sex against a wall, window or fridge now shows sex, not a pose.** An overnight sweep of every Intimate and Raunchy beat (132 beats, 2 seeds) found these came out as the couple standing side by side in 8 of 12 beats. The pose drawing had two people standing straight; without it, and with a side-view description (no gap between their bodies), 4 of 4 were in contact. Face-down sex with a partner also drops its drawing: 4 of 4 face-down, up from 1 of 4. Two-women and two-men wall stills keep the drawing until they're tested.
- **Day stills render about 1.8× faster on Edit 2511** when ComfyUI has the fp8 files: `qwen_image_edit_2511_fp8mixed` (Comfy-Org) and the `qwen_2.5_vl_7b_fp8_scaled` text encoder. The bf16 model and encoder (57 GB together) don't fit a 24 GB card and were swapped in and out on every still. On a 4090 the same stills went from 45.8 s to 25.9 s (22.4 s with LM Studio's model unloaded), with the same outfits, faces and skin. Without those files nothing changes.
- **Story opens once a Day's stills are done.** It used to stay locked until you cut your first film. Now it opens as soon as every slot of a Day has its still, cut or not — the Story tab appears on the Play and phone menus, and _Continue as a story_ / _Open with today's Day_ carry the Day into it.
- **Open in ComfyUI opens the still's graph on the canvas.** It used to save the graph and open ComfyUI on whatever it last showed, leaving you to find the file in the Workflows sidebar. With Castcut nodes 1.5.0 installed as a folder (Registry, git or Manager; restart ComfyUI once), the link now loads the graph directly. Otherwise it still saves to `workflows/Castcut/` and says what to install. Opened from another device, a `127.0.0.1` ComfyUI link now uses the host you reached Castcut on.

## [v2.3.4] - 2026-10-07

- **Changing the outfit re-dresses the plate.** When a look's plate was a kept Outfit try-on (a Keep), Day kept starting every Everyday still from it even after you picked a different outfit — the old outfit in the picture, the new one in the words, and stills that mixed the two (a new top over the kept shorts). A Keep in a different clothing photo, kit or shoes than the one picked now is no longer used: Day dresses the Cast's own plate in the new outfit, once, and starts the stills from that. (A first version of this fix started the stills from the undressed Cast plate instead of the dressed one, so each still made up its own dress and shoes; fixed.)
- **Keep a Day partner as Cast.** The invented partner keeps one face from Day to Day (and through Tomorrow); **Keep as Cast** beside that face now makes them a Cast member — their face and look become the Cast, Day switches its partner to them, and they can lead a Day of their own (Setup → _Make a plate from the description_ gives them a body plate).
- **Seasons on the Cast page.** Every cut Day is an episode of the Cast's season; the Cast's Film tab (where _Watch on Cast_ lands) now shows each season's episodes in order — the still it opened on, the places it went, its theme and date — with a count of places visited. Episodes cut from now on carry the poster and places.
- **Face-down sex stays face-down.** "Lying face-down … with a partner along her back" came out with her on her back in 2 of 3 replays (the side-on pose drawing can't show which way she faces); naming her back and buttocks up and her breasts in the sheets fixed it, 3 of 3.
- **Lap and spooning stills fixed** (3 of 3 each, from 0 of 3): sitting on his lap facing him is now drawn from the side with both faces in profile — front-on she turned to the camera and he vanished under her; spooning draws her top knee forward instead of a leg pointing straight at the ceiling.
- **Story can open with your Day.** When a Cast's story is empty and their Day has finished stills, Story offers **Open with today's Day**: each still becomes an opening scene (in Day order, with its picture), the Day's tone, rating, place and outfit come along, and the next scene the writer rolls picks up from what happened. It is a choice on the empty reel, so a story in progress is never replaced.
- **Three more intimate fixes** (each from 2 of 3 bad replays to 0 of 3): a nude solo beat that says _in lingerie_ no longer leaves underwear on; _after dinner_ no longer lays plates of food across sex stills; and standing solo stills no longer sometimes give her a penis — the hand now cups her vulva instead of floating between her thighs.
- **Clothes no longer leak into solo stills on Intimate mixed Days.** The check that a beat is masturbation only matched the bare stem, never _masturbation_ or _masturbating_, so on a mixed (solo + partner) Intimate Day those beats kept the outfit and could come out fully dressed. Fixed in the nude/clothed decision and the other solo-or-partner checks that shared the pattern.
- **Spooning stills untangled.** On Rapid the flat spooning pose drawing fought the words that lift her top leg — legs tangled, or a leg stood up from nowhere. Adult spooning now renders from the words alone: 3 of 3 clean in replays of a tangled still.
- **Another third leg fixed.** Solo stills lying on her back already say where each leg goes (as the pose drawing has them); a beat that also said _knees apart_ drew a third leg in 2 of 3 replays. Those leg words now drop out of the moment line when the stance sets the legs (0 of 3).
- **Tomorrow →** after a cut: the next episode of the Cast's season, written to follow on from the Day you just made — same Cast, mood and people, new places, and one beat that picks up something from yesterday (it also keeps following your _Day from an idea_ line). Kits Day picked by itself change; an outfit you chose stays. Adult moods, or with the LLM off, get a fresh Day that never repeats yesterday's beats. The thread follows each Cast when you switch.
- **Walking hand in hand actually walks.** On Edit 2511 a walking couple was drawn from the standing hold-hands pose map and came out as a posed side-by-side portrait (0 of 3 in replays). Walking beats now skip that map and describe a side-on stride: 3 of 3 walked mid-step, hands joined, both faces in view.
- **Day from an idea.** On an Everyday or Vacation Day (and its themes), type one line — _a rainy Saturday that ends at a gallery opening_ — and **Write the day**: the LLM writes a beat and a place for every slot, morning to night, so the stills follow one thread. Each beat must open with a stance Day can pose; anything adult, in the bath, or with extra people on a solo Day is dropped and that slot keeps its beat.
- **Your take picks are saved with the gallery.** Keeping one of Two takes, or tapping Looks wrong, now marks those stills in the synced gallery, not just this browser — the labelled set needed to build a reliable check for two-person intimate stills.
- **Four intimate stills fixed** (each 3 of 3 in replays, where the old wording failed 3 of 3): face-down on the laundry pile no longer comes out face-up and upside down; _ankles near her shoulders_ raises both legs as the pose guide draws (the one-knee line from the third-leg fix twisted her); the couch beat's TV remote stays on the floor instead of between her legs; and a nude two-person still drops clothes its beat names (_cocktail dress around her waist_, _dress pushed up_) instead of drawing underwear at the waist.
- **Re-rolls are remembered across reloads.** Each take records the beat it was rendered for, so rendering it again after a reload still counts as a re-roll.
- **A Cast plate without Look.** A new Cast made without a photo used to get its first plate when you extracted a look. Now _Create & continue to Day_ opens Day and renders the plate from the character's description on arrival. Day's Setup has _Make a plate from the description_ for any Cast without one. A plate rendered from the description also attaches to the Cast wherever you are. Before, it only attached when Outfit was opened, so a look taken straight to Day left the Cast without a plate.
- **Nude stills no longer keep a white top.** The face crop that stands in for the Cast on nude stills reached down to the shoulders, and a plate in a tank top put that top on the body (5 of 6 replays). The crop now stops just under the collarbones: 6 of 6 nude, likeness about the same.
- **Day learns from your re-rolls.** Rendering the same beat again on a slot is recorded. A layout you re-roll in half its renders or more (8+) counts as a hard pose, so _Best of two for hard poses_ gives it a second take. A beat you've re-rolled 3+ times (at 60%+ of its renders) is skipped by _Suggest day_ while there are others. Auto-review's own redos aren't counted. (Best of two is part of the **Best** quality preset; Balanced leaves it off.)
- **A film is Cast → Day.** Day plans the scenes and dresses your Cast itself, so Look and Outfit are optional steps like Story (_Film · 2 of 2_; _Start at Day_ on the Film page). Look's main button is _Continue to Day_ (with the look's clothing) and _Try clothes on first_ opens Outfit.
- **A look no longer flattens the Day.** Continuing from Look stamped the look's mood / lighting / palette text over every slot's beat and its location over every Setting — a Day of one sentence in one place (and the compact prompts never used those notes). Now only the look's clothing carries over; the slots keep their own beats and places.
- **Fewer skin specks on Edit 2511 stills.** The freckle-like dark dots on legs and arms dropped by 21% on everyday poses and 43% on hard ones (arms overhead, sitting on the floor, lying, bending, leaning) with the `euler_ancestral` sampler on Edit 2511 Lightning 8. Poses held in 15 of 16 replays and the Cast's likeness was even or closer. Fewer specks, not none.
- **Two women on a lap, two men on the floor.** Two women's lap sex now puts one on top of the other (3 of 3 replays; before, they sat side by side in the chair). Two men's oral on the floor is a side view with the receiver standing against the wall: contact in 3 of 3, and the words match what Rapid draws.
- **Film mode starts at Play.** In Film (the play loop: Cast, Look, Outfit, Day, Story, Gallery, the default for a new install), opening the app's front page now goes to Play instead of the Generate tool. _All tools_ in Film's menu is now a real switch: it moves the workspace to Studio, with every tool, and opens it. Change back any time from Profile → Workspace. Settings already show only the essentials until _All settings…_.

## [v2.3.3] - 2026-10-07

- **Two men on Day, checked live for the first time.** Four problems in the text sent to ComfyUI, all fixed. (1) A man lead's couple stills opened with "SCENE: she is in … around her": the scene and outfit lines in front of the couple recipe now speak of him. (2) "In a silk robe over a slip" stayed on a man: the menswear swap now covers a slip, a camisole and panties (the verbs "slip off" and "slips into" are left alone). (3) "Sitting on his lap facing him… mid-sex" lost its compact recipe for two men and for two women. The same-sex rewording makes it "her partner's lap", which the layout reader didn't recognise. (4) Two men's oral drew no contact (0 of 3): it is now a side view with his boyfriend kneeling, and contact landed in 3 of 3. Rapid puts the lead on the receiving end however the beat reads (9 of 9), so the words say that. Two women keep their roles, which tested clean; changing them made renders worse. The two-men lap is now seated ("his boyfriend sits on the armchair"), not laid on its back. Live (Rapid, Edit 2511): two distinct men with their own faces in every render, clothed and adult.
- **Lying face to face stays lying.** A couple "lying face to face on the bed" came back seated (with or without a pose drawing). The couple recipe now says "Both lie on their sides on the bed, facing each other" first: both lying in 3 of 3 renders, against about 1 of 3, and the same for two men, two women and a man lead.
- **Suggestive pose drawings no longer contradict the beat.** Vacation and Suggestive draw clothed stills upright: a kneel or a lie is redrawn as a seated pair and a hug as a lean, to keep clothed stills away from sex layouts. Beats written lying, kneeling, on a lap or carried then got a drawing that said something else: "lying face to face on the bed" went out as a standing hands-on-hips pair, and "he kneels in front of her, kisses her knee" as two people sitting, which Edit 2511 followed. An audit of every beat found 10 such Suggestive beats (5 duo, 5 solo), and none in Vacation or Everyday. When the clothed drawing contradicts the beat, Day now sends no drawing and the words set the pose. In replays the kneel came out right in 3 of 3 without the drawing and in none with it. A pose you pick yourself is always drawn.
- **No third leg on solo stills lying back.** The stance words for a solo adult still on her back ("knees bent and thighs spread wide") described a different pose from the Image 3 guide, which folds one thigh toward the chest and puts the other knee out. Rapid drew both: two spread legs plus the guide's raised leg, on 5 of 5 renders of one beat. The line now says what the guide draws ("one knee drawn up toward her chest and the other leg bent out to the side — two legs only"): 0 of 4 on the same seeds. Leaving the guide out instead still drew the extra leg about half the time.
- **Quality says where it comes from.** Quality is layered — a tool's own choice beats the global one, and Fast runs as Good whenever a model is selected — but the chips didn't say which was in charge. Each tool's Engine panel now has a line under the Quality chips: _Set for Generate — other tools keep their own_, or _From Settings → Prompt quality (no choice saved for …)_, plus _Fast runs as Good…_ / _Custom uses the sampler and size defaults…_ where they apply (hidden where the tool's Quality preset owns the choice, as on Day and Outfit). When tools differ, Settings → Prompt quality lists each tool under its chip (Good / Best / Custom) instead of only saying that they differ.
- **Settings, simpler.** _System workflows_ is on for a fresh install (Heal & ready, the first-queue setup and a settings repair all turned it on anyway), with the Good ("final") quality Heal set alongside it — one setup step fewer; an existing choice is kept, and a fresh browser no longer pins the default before your saved settings arrive from the server. Prompt quality says that the sampler preset and size defaults apply to the Prompt tool, Outfit and batch queues — Day and Story pick canvas and steps per engine (a Day queued at _Max quality_ / _max_ size still rendered 8 steps at 1104×1472). **Removed:** _Also lock the pose with ControlNet_ — every ControlNet pose A/B lost to the OpenPose guide in words and Image 3 (Union, AnyPose, InstantX at 0.6), so the switch, its status line and the Day / Story ControlNet attach are gone (ControlNet itself stays everywhere else); and the _Legacy capsules_ pose-guide choice and its _Compare_ link — OpenPose (or OpenPose + hands) is what Day and Story use, and a stored legacy choice now reads as OpenPose.
- **Setup: the check packs say what is actually wrong, the check models download during setup, and LM Studio gets a vision model from the app.** The Play checks list (Settings → ComfyUI → Heal & ready) now tells "not installed" from "installed but not loading" by asking ComfyUI-Manager what is installed: ComfyUI_FaceAnalysis without its InsightFace Python package — the usual snag — shows the `pip install insightface onnxruntime` command for the Python ComfyUI runs on (portable Windows, a venv, Linux, each with what else it may need) with a Copy button; controlnet_aux that did not load points at the ComfyUI log. **Prepare checks** runs the face and pose checks once on a bundled sample picture (a clothed adult, rendered by the app) so InsightFace's and DWPose's first-use downloads happen during setup rather than in the first check of a Day (live: face 0.9 s, pose 3.4 s on a ready machine). With LM Studio as the LLM server and no vision model, the still-review row offers to download NSFWVision Qwen3-VL 8B (what the checks were tuned on) or Qwen3-VL 8B Instruct at Q4_K_M (~6 GB with the vision projector) through LM Studio's REST API, with progress; only these two can be requested.
- **Live progress and previews come back for the still that is rendering.** The page keeps at most three live streams open, and handed them out in the order stills were queued — but ComfyUI runs jobs by queue number (model-aware ordering, checks at the front), so with a whole Day queued at once (now that the reference checks answer instantly) the running still was often the one without a stream: no step progress, no preview. Streams now go to the running job and the next in line; a job further back gives its slot up and gets it back when its turn comes (it receives nothing until it runs). The cap stays at three.
- **Day: a friend is not a date.** Two-person Day stills on Edit 2511 (and Rapid's couple recipe) went out with the Suggestive couple's opening line — "Suggestive photo: A woman and a man together, both fully clothed, affectionate." — whenever the beat named a friend ("clinking glasses with a friend at the wine bar"); non-friend beats already got the neutral Day line. Every Day pair now opens "Day photo: … both fully clothed, both fully in frame.", friends keep their friend wording. Replayed live on three of the user's 2511 friend stills, two seeds each: the old wording leaned them in like a couple (face to face, head to head), the new one kept an arm's-length toast and a shared laptop, with faces, outfit and shoes unchanged.
- **Retired: the old `PromptTools*` ComfyUI nodes (`comfyui/`).** The 19 nodes that called the app's HTTP API from inside a ComfyUI graph (generate, format, character, duo, batch, lint, queue, job status, …) were still branded qwen-image-prompt, unchanged since August, offered the early SD-family model list, and no saved workflow used them. They are gone from the repository and the docs; the last version is in git history (`git show adb8b45a:comfyui/comfyui_image_prompt_tools/README.md`). The HTTP API they called is unchanged. Castcut nodes (`comfyui-nodes/castcut`) is the ComfyUI pack the app uses.
- **Castcut nodes 1.4.0: two-person pose reads off the queue, graph reads without the picture, and usage counts.** The read that keeps a couple in contact as two bodies (person masks → each person alone on grey → DWPose) runs in-process with the Impact Pack's own nodes, the YOLO model pinned to the CPU and DWPose on the CPU. Live against the queued graph on 7 of the user's stills: the same people in every read, keypoints within a median 0 px (worst 5.9 px on a ~1,400 px still, where the CPU mask edge differs), limb angles within a median 0° and at most 2.25° — well inside the pose check's 10–35° margins. Fix area, Face finish and the LoRA check read a still's graph from its PNG text through `/castcut/png-text` (5.6 KB instead of the 1.6 MB file). `/castcut/health` now counts what each route answered since ComfyUI started (served, failed, average time) and the app counts each time it had to fall back to the queue; the Castcut nodes card shows both, so a normal Day shows whether the checks really skip the queue.
- **Castcut nodes 1.3.0: pose checks and the Face finish probe skip the queue; unused uploads can be deleted.** The pose read behind Auto-review and the pose checks now runs DWPose inside ComfyUI on the CPU (comfyui_controlnet_aux's own detector, built once with CPU sessions, so a render keeps its GPU memory): live on 5 of the user's stills the keypoints were identical to the queued GPU node's (0.000 px), 0.4–0.7 s a still, without waiting for the render in progress. Face finish's "which face is hers" probe runs with the face checks (offline on 6 duo stills: the graph's positions and distances exactly). Settings → ComfyUI → Input folder offers _Delete N files_ after a scan when the pack can: it asks first (and warns when server storage is off), scans again, deletes only what that scan offers, and the pack itself keeps anything younger than a day, named by a running or pending job, or outside the folder's top level (checked live). The user's folder held 13,220 files (11 GB); the input list is 5.1 of the 8.2 MB `object_info`. `/castcut/health` gives the Castcut nodes card the queue counts in one small call and a line with what is checked without the queue and the free GPU memory. Older packs keep the queued graphs and the command.
- **Castcut nodes 1.2.0: face checks no longer wait for the render in progress.** The pack adds HTTP routes to ComfyUI: `/castcut/analyze` answers the face match (identity score, partner and face-lock checks) and _find the face_ on a plate directly — InsightFace buffalo_l kept loaded, on the CPU so it doesn't compete with the render — where they used to be queued as small graphs that waited behind the current render (45–95 s on Edit 2511) for ~0.5 s of work. Same numbers as the graphs (12 of the user's stills: distances within 7×10⁻⁸, identical boxes); live, a reference + 2 stills in 1.1 s, a plate's face in 0.4 s. `/castcut/stage` copies a checked still into ComfyUI's input folder itself (no download and upload; same content name as the app's uploads), and `/castcut/object-info-fingerprint` lets the app skip refetching the ~8 MB `object_info` while nodes and model files are unchanged. Without 1.2.0, or when a route fails, everything runs through queued graphs as before; Settings → ComfyUI → Castcut nodes shows an older pack as _Outdated_. Any ComfyUI with the jobs API: a waiting still's queue position comes from the jobs list (~1 KB) instead of the whole queue (35 KB with five stills queued), and the dress-plate check asks with HEAD instead of downloading the picture.
- **Day: a beat's own furniture no longer lands in the wrong place.** A yoga studio drew a bed ("sitting on the edge of the bed lacing boots") and a kitchen sat her on the open fridge door ("sitting on the rooftop ledge … city lights behind"): the beat/setting check did not read "the edge (foot, side) of the bed" as a bed, and had no ledge at all. Both are read now — a window ledge as a sill, any other ledge as an outdoor edge (rooftop, balcony, pool, street, …) — so the planner pairs them with a fitting place, and at queue time an already-planned beat is refitted ("sitting on the studio floor lacing boots", "on a stool at the counter") or drawn again.
- **Sport: no more white dot spray.** "An empty training hall with dust motes in sunbeams" drew the motes as white dots over the still; it is now "warm sunbeams across the floor", and "chalk dust in the air" / "dust hanging in the air" (climbing, gravel) are reworded the same way. Mud, ice and water spray are left as action.
- **Rapid: couple stills with no partner picked use the short couple recipe.** People → Duo with no Cast partner (or a failed stand-in) still sent the ~4–6k-character brief on Rapid AIO (and Qwen-Image 2.1, which hands clothed duos to Rapid); every other duo already used a recipe. A beat that names her partner (Vacation, Date night, Lazy Sunday, …) now gets the ~0.6–1k compact couple recipe. Live on Rapid v23, same seeds, 18 couple stills per arm: the man dressed as written 18/18 (brief 12/18 — shirtless otherwise), the beat done instead of both posed to camera (head on his shoulder 4/4 vs 0/4), her outfit 17/18 vs 18/18. Friend beats stay on the brief: with no partner the recipe turns the friend into "a man … affectionate" (10/10).
- **Picked shoes on two-person stills.** On Edit 2511 a duo still takes its shoes only from the dressed plate (Image 2 is the partner's face), so a plate in the wrong shoes put every duo still in them: picked light blue cork wedges came out as black flat sandals in 16 of 17 duo stills while solo stills, which also get the shoe picture, were right 26 of 27. The shoe check had read the plate correctly ("black strappy flat sandals") but wedges and platforms set no heel, so flats passed. Wedges and platforms now expect a raised heel and must be seen as wedge / platform / cork / espadrille; the feet pass describes solid wedge soles, not a heel post. Stored plates carry the version of the check that passed them, so plates passed by the old rules are checked once more on next use. Live: the feet pass on the user's plate gave wedges 4/4; eight of the user's duo stills replayed at their seeds with the fixed plate wore the wedges 7/8 (0/8 before), partner's own shoes kept 8/8.
- **Desktop: the AppImage, really.** v2.3.2 still failed: Next carries its own nested copy of sharp (`next/node_modules/@img/sharp-linuxmusl-x64`), which the 2.3.1 fix didn't reach. Staging now drops every musl-only `@img` package at any depth.

## [v2.3.2] - 2026-10-06

- **Fix an area, round two: no take is ever lost, you can see the change, and a one-click face fix.** The takes of a Fix are now tracked by a small store outside the dialog (`fix-area-session.ts`), polled on one timer whatever the dialog does — opening, closing, a remount by the development server's double mount, the lightbox re-rendering or a Day card refresh cannot cancel or drop a take; a Fix queued by a dialog that has already gone is tracked too. **Close the dialog while they render** and the still's card (Day, Story) and the lightbox button row show _Fixing… 1 of 2_; when both land the chip turns _Fix ready — compare_ and a toast says so — either reopens the results, _Use this_ works as before. _Keep original_ still drops unstarted jobs; closing results you have seen to the end keeps nothing behind. The 2.3.1 fixes stay: a finished take's ComfyUI record is kept, the adult check gives up after a minute with _Check again_ (the withheld take keeps its picture), waits count seconds. Checked on a StrictMode `next dev` server against the stubbed ComfyUI (the e2e, which also counts cancel calls: 0) and live against the real one (Rapid AIO, 2 stills, 4 takes: both shown in the dialog; close-while-rendering → chip → _Fix ready — compare_ → used; no cancels, no console errors), and the lifecycle under open → closed → open is unit-tested. **Seeing the change:** _Zoom to the area_ crops the original and every take to the painted box plus a margin at one scale, and a _Before / After_ wipe under the grid drags the selected take over the original (click a take to put it in the wipe); the painted-area switch stays. **Fix the face:** one button finds the face (the app's InsightFace locate, the largest face), paints it and runs the fix with the Cast's face as the identity reference where the engine reads pictures (Image 2 of the positive encoder — the face picture the still's own graph used, checked to show a face, else a face cut from its plate; one older face crop held only hair). A/B on four clothed solo stills (Rapid AIO ×2, Edit 2511, Qwen-Image 2.1; InsightFace distance to the Cast face, lower = closer; original 0.54 / 0.71 / 0.22 / 0.13): a grey-fill redraw at full denoise with no reference 0.84 / 0.99 / 0.72 / 0.81 and with the reference 0.85 / 0.82 / 0.78 / 0.21 — the head turned or another person; **the still itself as Image 1 at denoise 0.5 with the reference 0.53 / 0.74 / 0.26 / 0.15** keeps the pose and the Cast (4 of 4), so that is how _Fix the face_ runs (a painted area keeps the grey fill at 1.0). **Day:** _Undo the fix_ now walks back through every fix made on a slot (_Undo the fix (2 more)_); _Keep the fix_ clears the stack; the Gallery keeps every version anyway. **Phone Story:** a finished beat's ⋯ menu has _Fix an area…_. **Narrower blend:** the soft edge where a fix meets the original is half as wide (about 0.6% of the long side instead of 1.2%; the regenerated region is unchanged). A/B on the first round's four stills by compositing one raw sample per still offline through each ramp (pixel-exact, no extra renders): pixels outside the hard mask identical for every variant; the narrow ramp made fewer new edges on 3 of 4 (0.70 → 0.40, 1.17 → 0.64, 0.44 → 0.29; the knit-over-skin still 1.57 → 2.01 but its band is half as tall) and kept more of the original texture in the band on 4 of 4 (0.85 → 0.93, 0.81 → 0.89, 0.61 → 0.82, 1.07 → 1.06), no seam at 4–5×; a contrast-following feather snapped single pixels and speckled two of four, not shipped. The soft band on the knit-over-skin still is the sample drawing knit lower than the original, not the feather — it is shorter now, not gone. Renders: 4 raw samples, 12 face A/B, 4 live through the UI.
- **Two takes: the likelier-good take is shown first.** With _Two takes, you pick_ on, once both takes of an intimate still land the app counts faces, hands, bodies, wrists and ankles on each (one small ComfyUI check per take: the Impact Pack's face and hand models, DWPose, and the nsfw part models when installed) and puts the take with fewer counted oddities first on the card, with a note saying what the other counted ("Take 2: Shown first — the other take counted one face. A hint only: you pick."). Labels and _Keep this one_ stay with their takes. Nothing is redone on it, and it is only a hint: measured on 343 of the user's own intimate two-person stills (kept vs. deleted or re-rendered) and the 60 judged by eye in the limb study, no count, person-mask, skin-region or per-person pose signal — nor any combination, hand-built or learned — came near the bar for an automatic redo (60% of bad stills caught at 10% false alarms): the best caught 17–33% at 10%, and the oddity count orders a bad/good pair right 35–47% of the time, ties 28–44%, wrong 20–25%. So two-person intimate stills still skip _Redo pose misses_, Auto-review's pose check and _Best of two_. The count runs once per pair, only while the Day queue is idle, and switches itself off for the session when ComfyUI lacks a node or model (the status line says which).
- **Reference checks: a wrong picture is never sent silently.** Two of this week's bugs were "wrong picture" bugs — the prompt and the graph looked right, only the pixels were wrong (the Day partner's face upload was an unrelated whole-body picture for four days; a look's face lock was an old underwear plate that nude stills used whole as Image 1). Every picture a Day, Story or Outfit still goes out with is now checked against its role before it is queued, with one InsightFace bounding-box run per picture (cached by the uploaded file, so a Day's face crop is measured once — under a second after the first): a face reference (face crop, face lock, face-break crop, `day-nude-face-*`) must show exactly one face that fills a fair share of the picture (not a whole-body plate — live, the user's face crop reads 43% of the height, their Cast plates 10–11%, the unrelated partner picture 8%); a Cast partner's face must also match the partner's own plate and not the lead's (the app's face-recognition distance); the clothing image must not be a face crop or a `cast-plate-…` file; a `cast-plate-…` file is never accepted as a face, before any pixels are read. On a clear miss the safe path is taken where there is one and the card says so: a face lock that fails is left out and the face is cropped from the look's plate; a partner face that fails leaves the partner invented ("Mateo's face picture doesn't show a face — check Cast → Mateo. This still invents the partner instead."); a clothing miss is said on the card / in the tray and the still still goes out. A check that errors, times out or has no ComfyUI never blocks a queue (it logs and passes). Settings → ComfyUI → Workflow library health gains _Reference pictures_: the active Cast's plate and face lock, the Day partner's plate and face lock (compared with their plate and the lead's) and the invented partner's face, each OK / what is wrong / not checked. Day's Partner tile shows the face picture actually sent once a two-person still went out. Live on the user's own input files (read-only): `day-nude-face-…` OK; `day-partner-vl-…` (the fox-girl picture) fails as a partner face; `cast-plate-base-…` and `cast-plate-prepared-…` fail as faces (by name, and by pixels: one face a tenth of the height).
- **Fix an area: rendered takes are never lost.** A finished take's ComfyUI record was deleted the first time it was read, so one lost status reply left it "missing" though it had rendered; the record now stays. The adult check on a take now gives up after a minute (it waited forever on a busy LM Studio) with a _Check again_ button, and waiting takes count the seconds.
- **Desktop: the Linux AppImage builds again.** v2.3.1's AppImage failed to bundle (sharp's musl/Alpine build was traced into the desktop server and linuxdeploy can't resolve musl libc); staging now drops `@img/*linuxmusl*`. The 2.3.1 `.deb`, `.dmg`, `.exe` and Docker image were unaffected.
- **Pose editor: the picture behind the figure, and a head that turns three-quarters.** _Show her picture_ now has a _Strength_ slider (10–90%, faint by default, remembered with the toggle), so the Cast's plate can be read against the figure without hiding it; the picture is fitted whole into the still's canvas, as before. The _Head_ row is now _Left · ¾ left · Front · ¾ right · Right · Up · Down_: the three-quarter chips turn the head half-way (both eyes drawn, the nose off the middle, only the seen cheek's ear), the chip that matches the figure lights, and they are greyed on a figure seen from the side as the full turns are. Every head chip reaches the words under the figure and so the still's prompt — _head turned to her left, face in profile toward the right of the picture, looking away from the camera_; _head turned three-quarters to her right, face angled toward the left of the picture, eyes off the camera_; _chin up_; _head bowed_ — and a pose picked from Day's list or the real poses keeps its own words and gains the head (_waving: one arm raised high, head turned three-quarters to her left, …_), said once however many chips are tapped. The long form is what it takes: on Edit 2511 (Day's clothed engine, face-locked to Image 1) _head turned to her left_ alone left her facing the camera 4/4 on the wave beat; the full profile line turned it 4/4 (at the end of the Pose sentence or leading it, 2 seeds each). Known limit: the three-quarter line did not turn her on 2511 in 2 tries — she faced the camera as the map draws her — so expect _¾ left / ¾ right_ to read as a hint there; Rapid AIO and Qwen-Image 2.1 are untested. The dashed ghost of the pose you started from and _Reset_ (back to it, undo-able) are unchanged; arrow keys still nudge the focused joint and the slider works by keyboard.
- **Cold loads that read before storage was ready.** The _Tomorrow's Day_ habit nudge and the phone shell's Story tab read the Play metrics once on mount; when IndexedDB had not hydrated yet they stayed empty until the window was focused again (about one load in six on a busy machine). Both now read again as soon as storage is ready. A page that loads while the server is rate-limiting now waits the server's _Retry-After_ (up to 10 s) between session retries and keeps asking in the background (every 15 s, for two minutes), so the navigation fills in without a reload.
- **E2E suite: the known flakes.** The three "fails only under full-suite parallelism" tests were the rate limiter (every Playwright worker is one client); the config lifts it for its own server, and `e2e/global-setup.ts` now refuses a multi-worker run against a hand-started server that still has the default limit, with the fix in the message (`API_RATE_LIMIT_MAX=100000`, `--workers=1`, or `PROMPT_E2E_ALLOW_RATE_LIMIT=1`). The two tests that still failed under that limit were seed races, not timing: Story's still/clip toggle seeded the Cast through localStorage alone (lost to the empty IndexedDB copy on hydrate) and the habit nudge wrote its metrics from an init script's own asynchronous IndexedDB transaction (lost to the app's hydrate); both seed through `seedSettingsCacheOnNextLoad` / `putAppKv` now, as do four more specs that used the same raw seed. `putAppKv` itself opened IndexedDB without a version and skipped a missing `kv` store, so a seed written before the app page had finished creating the database was silently dropped (8 of 12 parallel repeats of the habit-nudge test); it now opens at the app's own schema and creates the stores. The command-palette smoke test typed blind before the palette's search box had focus (1 in 11 runs) and now fills the box. The Outfit pose-editor spec covers the picture strength slider, the three-quarter chips, the words line and Reset.
- **Fix an area: the takes show up, and you can see where they changed.** In the development server (React's double mount) the dialog thought it was closed as soon as it opened, so pressing Fix cancelled both takes — the button spun and nothing came back, though the take ComfyUI had started still rendered. (The release build was not affected.) The results now also lighten the painted area on the original and each take, with a switch to hide it.
- **Fix: beige bra and briefs back in sex scenes.** A look whose plate had changed kept its old base-layer plate (`cast-plate-…`, a whole body in beige underwear) as its face lock, and nude Day / Story stills used that "face" whole as Image 1. A face lock that is a Cast plate no longer counts as a face picture: nude stills crop the face from the look's plate, as without a lock.

## [v2.3.1] - 2026-10-05

- **Fix an area — paint over what's wrong, only that part is redrawn.** In the picture lightbox (Gallery, Day, Story, Outfit) _Fix an area_ opens a brush over the still: paint or erase with mouse, pen or touch, a brush-size slider, Clear (keys on the picture: `[` / `]` size, `E` paint / erase, Delete clears), and an optional _What should be there?_ box. Day and Story cards have it in their ⋯ menu too (_Fix an area…_). _Fix_ renders two takes on the still's **own engine** — its graph as ComfyUI saved it (model, LoRAs, prompt), queued back to back at the front — with only the painted area re-sampled: Image 1 is the still with that area filled flat grey (the plate and pose guide are dropped), a hard noise mask on the painted area grown past the blend, full denoise, and the still's prompt plus "Fix only the marked area: <your words, or _clean, natural anatomy, nothing extra_>". Each take is composited back through a feathered mask, so **every pixel outside the brush (and its feather, about 1.2% of the long side) is byte-identical** to the original. The result shows the original and both takes side by side: _Use this_ or _Keep original_ (unstarted jobs are dropped from the queue). A used fix is a new Gallery entry under the original (_Fixed area_, with the before/after wipe); on Day the slot shows the fix and the slot sheet keeps the picture before it (_Undo the fix_), on Story it becomes the beat's shown take (the take arrows go back), on Outfit it replaces the try-on card. Takes of an adult still pass the adult-appearance gate before they are shown. Live A/B on four of the user's clothed stills (Rapid AIO ×2 with a stray hand / stray fingers, Edit 2511 with garbled lettering on a sweater, Qwen-Image 2.1 with a painted red blob), outside-the-feather diff 0 on every render: grey fill + full denoise cleaned 4/4; grey at 0.75 left a grey patch 4/4 (so the grey fill always runs at 1.0); the still itself as Image 1 re-painted the stray hand on Rapid (as in the limb study) and kept the stray fingers, tied on Edit 2511 / 2.1. Through the app (lightbox → brush → _Fix_ → _Use this_, two takes each): 8 of 8 takes cleaned — stray hand 2/2, stray fingers 2/2, lettering 2/2, blob 2/2 — and every take byte-identical outside the soft mask the graph composited with; seams invisible at 2×. Limits: a large area painted across two different materials (knit over skin on the 2511 sweater) leaves a soft band where the feather blends them; it is a regional pass, so fused or phantom limbs on two-person stills are redrawn from context (the limb study's finding) — reroll those. Found and fixed while testing live: overlapping status polls could mark a landed take as lost (the server drops a job's history once read). Renders: 12 A/B + 10 through the UI.
- **Fix: a Cast partner on Day never appeared.** Their face was loaded by file name, and the loader tried the global identity-lock picture first — so every two-person still since the partner face moved to its own upload was sent that picture (on the user's install, an unrelated character) and the engine invented a stranger. A named file now always loads itself; the identity picture is only the fallback when no file is named (Roleplay's lead photo).
- **Fix: "Pick the best engine per pose" no longer moves stills onto Qwen-Image 2.1.** Its "solid" scores rest on 2–3 sweep stills, so a few of your redos on Rapid were enough to send a still there — a Late Night still came back distorted with "it holds this pose better". Hand-offs now go only between Rapid AIO and Edit 2511; picking Qwen-Image 2.1 as the Day engine is unchanged.
- **Bald is a hair colour choice** on the Cast's Appearance: it says "a bald head" in every picture's description, and greys out hair length and style (Hair length → Bald / shaved still gives a shaved head).
- **Scissors renders as the missionary pose**, like 69 and face-sit render as seated oral: Rapid can't draw scissoring (stills kept coming out odd). Couples get the missionary recipe (8/8), two women their side-by-side version (4/4), two men keep their kneeling recipe; the map and the clip follow, and "scissoring" is dropped from the still's and clip's words.
- **Five more adult pose maps match their words:** lap (he sits, she straddles facing him), wall (face to face with a knee raised — or from behind, hands braced, when the beat or a window says so), standing (she leans forward braced, partner behind), kneeling (face to face) and all fours on the bed (hands and knees, partner kneeling behind).
- **Intimate clips animate the pose the still shows.** Face-sit and 69 stills are drawn as seated oral, so their clips now animate oral (and the scene line no longer asks for a 69); scissors stays seated; a wall still is face to face unless the beat or a window says from behind; two women keep the hand motion their stills draw; two men's scissors stays kneeling.
- **Scissors pose map matches its words.** The recipe seats them ("sit facing each other, each leaning back on their hands, legs scissored together") but the map drew two lying bodies pulled hip to hip; it now draws both sitting, leaning back on straight arms, knees interlocked.
- **Day: the pose fits the place — no bed on a street.** Everyday and Suggestive draw the beat and the Setting separately, and the beat names its own furniture: "lying on her side on the sofa, reading" went out with a busy plaza (the still put a sofa on the plaza). A new pure helper (`scene-surface.ts`) reads the kind of place from the Setting and names what is there to lie, sit, kneel and lean on (park → the grass, beach → a towel on the sand, plaza → the fountain's edge or a bench, street → a low step and nowhere to lie, bedroom → the bed, living room → the sofa, kitchen → a stool at the counter). The planner now draws beats and settings that fit each other; at Queue a clothed still's beat has its furniture moved to the place (a lying beat where nobody lies becomes a sit there), the stance lines ("LYING = … ON the bed/couch/floor"), the slot's baseline pose, the recipe's kneel and the layout cue's "on the floor" follow the Setting, and a Day-drawn beat the place can't host at all (cooking at the stove on a street) is drawn again. Pose packs skip lying poses on slots that can't host them. The queue-time prompt check gains _scene-surface-mismatch_. Over every beat × setting pair the planner could draw (30k finished prompts on Rapid / Edit 2511 / Qwen-Image 2.1): 4,411 stills with a furniture/setting contradiction before, 0 after. Live A/B on four beats that contradicted (Rapid AIO and Edit 2511, two seeds, same graphs): the sofa on the plaza 4/4 → she sits on the fountain's edge 4/4; a lawn beat on subway stairs rendered a park 4/4 → the stairs 4/4; a rug on the sidewalk 3/4 → 0/4 (kneel held 8/8); a bed beat on a night street drew no bed either way. Adult moods are unchanged.
- **Kept seeds for intimate stills.** When you keep an Intimate / Raunchy Day still (favorite or 4★+ in the Gallery, or the take you pick from two), its seed is remembered for that pose layout on that engine — a small rolling list (six, newest first) per layout × engine. Later intimate stills of that layout on that engine start from those seeds in turn, then one random roll so new keepers can turn up, then round again; a _Looks wrong_ redo, a same-seed redo and a pair's second take always roll a new seed, a requeue never repeats the seed it replaces, and a still on a remembered seed that you mark _Looks wrong_ or delete forgets that seed. Local to this install: the seeds sync with the pose outcome stats through the server (merged per browser, a stale copy never rolls them back); the rotation stays in the browser.
- **Looks wrong, in each Day card's ⋯ menu.** One click on a landed still (any mood; most useful for Intimate stills, where merged bodies and mixed-up layouts are seed luck) queues that slot again on a new seed with the same words, and the card says _Redone — looked wrong_. The verdict counts as a bad take for that pose layout × engine in the pose outcome stats — as strong as a Gallery delete, and a redo never softens it — so the learned weak-pose hint, the pose-pack skip and _Pick the best engine per pose_ see it. On an unpicked pair of two takes both takes count.
- **Two takes for intimate stills, you pick.** A switch under Day → Advanced (shown on an Intimate / Raunchy Day; off by default, not part of the Quality preset) queues each intimate still twice back to back — the same words, two seeds, so the model-aware queue keeps them together. When both land the card shows them side by side with _Keep this one_ under each; the other take stays beside the pick in the slot sheet (_Use the other take_ swaps them, any time). A take that fails or that the adult check withholds leaves the other on its own. These stills are never paired by pose score (Best of two) or redone by the pose / Auto-review checks: automatic defect checks on two-person stills were unreliable, so the player judges. The pick counts as kept / replaced in the pose × engine stats.
- **Two-person intimate stills are no longer redone automatically for the pose.** Redo pose misses and Auto-review skip the pose check on them: the engines take those poses from the words, and the check can't judge them (DWPose merges the two bodies about 40% of the time), so a redrawn adult guide only raised false redos. Use _Looks wrong_ / _Two takes_ for those.
- **Clothed one-person clips render on WAN** even with LTX-2.5 picked: LTX-2.5 lost the face (mean match 0.33 vs WAN's 0.58 over 8 Day stills). A switch under Animate keeps LTX-2.5 for them (faster; the face drifts). Two-person adult clips stay on WAN as before; adult one-person clips keep the picked engine.
- **Pose report card refreshed for 2.3 — no pose got worse; Suggestive beats no longer rerolled at Queue.** Every one-person Day pose (72 layouts, 13 Suggestive and 17 Vacation beats) re-run on Rapid AIO, Edit 2511 and Qwen-Image 2.1 Pruna with the app's own graphs (isolated app + capture proxy, demo Cast), judged by eye; 2.3 changed only the Suggestive words, so those rows count only 2.3 renders and the others add the new renders to the previous tallies (unchanged graphs are the same picture at the same seed — checked to the pixel — and were reused, not rendered again). On 2.3 code: Postures + Everyday 43/43 Rapid, 45/45 Edit 2511, 38/48 Qwen-Image 2.1; Sport 28/36, 29/34, 27/43; Suggestive 26/26, 26/27, 24/26; Vacation 28/29, 35/35, 25/26 — in line with the previous card, the four cells it held that missed once each have their other seeds right; Rapid _jump_ and _pockets_ (1/3 → 2/2) and Suggestive _lying on her side_ on Rapid and Edit 2511 got better. **Fix:** Queue's mood check only vouched for a Suggestive beat outside its own daypart's pool by cue words ("lingerie", "robe loosely" …) that the 2.3 clothed rewrite removed, so the windowsill sit, the patio dance and the stomach-lying beats were swapped for other beats when they sat in another slot (3 of 13); any built-in solo Suggestive beat now fits any slot (couple beats still need companions) — 13 of 13 reach their stills, the three right 18 of 18. Picked shoes (black pumps, 8 poses × 3 engines): worn 23 of 24; the dress plates drifted the outfit on 2.1 (white trousers) and 2511 (a grey-green tracksuit) — one plate each, noted as a lead. Card moves: Rapid no longer hands off or skips _jump_, Edit 2511's _jump shot_ no longer moves. Tried and not shipped: Rapid's boxing cue on Qwen-Image 2.1 (3/4 with it vs 2/3 without). Renders: 317 stills + 4 dress plates. See `docs/pose-report-card.md`.
- **Cast face crop finds the face, on any plate.** The face crop Day and Story use as the identity image (face-break and nude Image 1, the Klein face reference) and as Face finish's reference was cut from the top of the plate, so on a plate where she lies down it held only hair (the demo Nora lying plate) — and Face finish, conditioned on that, moved faces further from her. The crop is now a padded square (2.2× the face, nudged up for the hair) around the face InsightFace finds on the plate (`/api/face-locate`: the FaceAnalysis `FaceBoundingBox` in a check-priority ComfyUI graph, the plate staged once by content and the answer cached per plate; a face it misses is looked for again in the plate turned a quarter each way). Upright plates crop as before but tighter (head and collar, less outfit). When no face is found the old top window is kept and Day says "No face found on this plate — Prepare plate or use an upright photo" (with the Cast link), and Face finish skips the pass instead of conditioning it on hair; with no detector (ComfyUI off, no FaceAnalysis pack) nothing changes. Live A/B on the lying plate (Rapid AIO Day face-break graphs, stand + walk beats × 2 seeds, face distance to the plate): old crop 0.737 → new 0.667, closer 3/4 (walk 0.844 → 0.652, 0.557 → 0.427; the backlit stand beat about even), poses and outfit unchanged.
- **Fix: one Cast's Story scenes landed in another Cast's session.** On the demo install Mateo's Story held Nora's two scenes (same ids and times) under Mateo's bible and settings. Reproduced: Nora's still was rendering, Mateo was made the active Cast on another page, and opening Story bound Mateo — but the page's reel ref still held Nora's scenes until the next render, and the Gallery sync patched her finished still into "the" story, which was now Mateo's. Story's writes now go through a per-session guard: a Cast switch points the reel at the new session at once, every scene is stamped with its Cast (`castId`) when written, a scene stamped for another Cast is never written into this session or saved in its library entry (also on load and sync merges; an imported Cast re-stamps its scenes), a reel tied to another Cast's session is always parked under that Cast, and scene cards or a bible written for the previous lead are dropped instead of being played under the new one. Unit tests plus an e2e of the reported path (`e2e/story-cast-bleed.spec.ts`, failed before the fix).
- **Day: piggyback and head on a shoulder are placed body by body.** On Edit 2511 and Rapid AIO two-person clothed poses come from the words, not the map: a piggyback came out as a front carry in his arms and a head on a shoulder as a cuddle with both heads tilted together (or his on hers), whatever map was drawn. The clothed two-person recipes (the Suggestive couple recipe and the compact everyday duo recipe) now say, after the Moment, "Pose: piggyback ride: she rides up on his back, her arms around his shoulders from behind and her legs wrapped around his waist; he stands leaning forward, his hands holding her thighs at his hips; both faces toward the camera, seen from the side" and "Pose: side by side, she leans her head down onto his shoulder, her cheek resting on his shoulder, eyes closed; he sits upright, head straight, his arm around her" (a same-sex partner by the name the recipe uses, "her friend" / "her girlfriend"; a man lead's couple recipe the other way round; "stands upright" on a standing beat). Replays of a clothed Day duo graph, same seeds and map, old words + the generic cue line vs new: Edit 2511 piggyback 0/4 → 2/4 (one more a shoulder ride), head on a shoulder 0/4 → 4/4; Rapid couple recipe head on a shoulder 1/4 → 4/4. Not on Rapid's long two-person brief, where the same words as the cue line changed nothing (piggyback 3/4 both — Rapid already carries on the back there — head on a shoulder 0/4 both). The hand-drawn head-on-shoulder references (all four) and the side-view piggyback are no longer drafts; the front and three-quarter piggybacks stay drafts. Renders: 40 replays.
- **Balanced Day: cheap checks first, no wasted face passes.** Timing real 4-slot Everyday Days showed where Balanced's extra minutes went: the pose check (DWPose) sat 25–250 s in ComfyUI's queue behind Face finish passes and renders (a `front` job runs newest-first, so every later front job jumped it), the plate cut-out waited up to 18 min and timed out, and Face finish (≈36–44 s per pass on Edit 2511) ran on takes the pose check then redid — 1 wasted pass per redo. Now: **quick checks run right after the current job** (DWPose, face probes and cut-outs get a ComfyUI queue number below every front job, `checkQueueNumber`); **on Balanced the pose / gesture / realism check runs on each still as it lands and Face finish waits for it** (`day-finish-order.ts`), so a redone take is never face-finished; **Face finish probes the face first** (a few seconds, before the pass is held for its model's turn) and skips a face already within 0.35 of the Cast face — scored on 97 of the user's past passes, the 10 one-person passes that started under 0.35 came out further 7 times — and skips when the Cast face crop shows no face at all; **a one-person pass is kept only when her face came out closer** (two people already were; 18 of 61 past one-person passes ended further away). Best (Auto-review) keeps its old order. Found while measuring: Day's face crop for a plate where she lies down is the top of the frame — hair, no face (the demo Cast "Nora"); Face finish conditioned on it moved 3 of 4 faces further from her (0.76 → 0.85), and is now skipped with a note to use an upright plate.
- **Story: the writer is waited for, not replaced by the built-in cards.** Four Stories played end to end (two Casts, a man and a woman lead, Clean and Suggestive, a built-in Part with the look described from the photo and a custom Part; 7 scenes each, Rapid AIO, LM Studio) rolled the generic built-in cards ("Hours later", "Uninvited guest", "Opposite play") on 2–4 of 7 rolls per Story: the server allows two chat calls at once, and a pick starts the still writer and the scene writer while the last still's checks run, so the roll failed _busy_ at once. Story's scene, bible and still writers now wait for a slot (up to 90 s), a transient LM Studio error ("400 failed to decode", 429, 5xx) is tried twice more (after 1.5 s and 5 s), and a fallback that still happens is logged. Replaying the two Stories with the most fallbacks: built-in rolls 3 of 7 → 0 of 8 and 2 of 7 → 1 of 8, and the stills that repeated the previous one's words (86–100% shared phrasing on 2–3 beats per Story) went to at most 58%. When the built-in cards do show: a card built on another card no longer reads "the opposite tactic of hours later" (it refers back to the last beat with a story of its own), openings name the lead instead of "you" or the custom Part's text, and for a man lead the quoted earlier beat is no longer flipped to "her hat".
- **Story: the outfit carries over.** The next still is told the last outfit any earlier still named when the previous one named none (a floral dress → sequins → a blazer in three beats), and to write its own action — two beats repeated the previous still word for word (86–100% shared phrasing). Without the writer, a still keeps the last outfit instead of "the beat outfit" and no longer restates the look over the reference. The everyday-clothes line no longer lands on a still that names a blazer, waistcoat, dress, shirt, jeans or skirt.
- **Story checks: clones and computer-made stills are caught; one set of bars.** "Slips past a startled security guard" and "a new person walks in" now draw two people (the guide drew one and the still drew the lead twice beside the guard). An extra prominent person in a still is a pose miss even when the angles score 94%. Story's pose check also asks the realism question; a computer-made still says so on its card and counts in _Retry flagged_ and the pre-cut check. _Retry flagged_ and the cut check used Day's face bars (0.3) while the card used Story's (0.15), so the cut dialog called a passing still "doesn't look like the Cast (28%)".
- **Hand-drawn reference poses for piggyback, toast and head on a shoulder.** The three two-person poses no photo, mocap clip or COCO annotation had now have Castcut's own drawings (`source: "drawn"`, credit "Castcut, hand-drawn", MIT; `scripts/pose-refs/drawn.py`): two 3D figures posed by hand with the app's figure proportions (IK keeps limb lengths and bends elbows and knees the human way, a contact check keeps the bodies from passing through each other), seen from a front and a three-quarter view and run through the same gate as every other reference (posture class, limb angles against the app's figure, `duoRelation`). 11 in all: **toast** 3 (side-on, turned to the camera, three-quarter), **piggyback** 4 (front, two three-quarter, side), **head on a shoulder** 4 (seated front / three-quarter, standing front / three-quarter — the standing ones show on a standing head-on-shoulder). A sanity render per drawing (Edit 2511, a clothed duo Day graph, map + the pose's words) read as a toast 3/3; piggyback came out as a front carry from every view (as with the app's own drawing) and head on a shoulder as a cuddle with heads tilted together, so those 8 ship as **drafts**: listed under _Real poses…_ in the pose editor, skipped by _Try another_. The pose preview says "drawn pose N of M" for a drawing.
- **Day clips of clothed stills: the whole still, a still camera, the beat animated.** Measured on 8 of the user's recent clothed Day stills (7 portrait, 1 square; solo, walking couple, high-five, toast, lying, sport) rendered through the app's own clip graphs on WAN 2.2 Rapid AIO and LTX-2.5, same seeds, 8 frames each judged by eye plus a face match to the still. Two problems stood out. **WAN cropped every portrait still:** WanImageToVideo center-crops the start image to the Video tool's canvas (768² by default), so a 3:4 still lost its top and bottom before anything moved — heads cut at the brow, raised hands and feet gone (7 of 7 portrait stills; LTX already sized from the still). WAN clips now take the still's aspect at the same pixel budget (768² → 672×880 for 3:4; `GetImageSize` + `ComfyMathExpression`, core nodes; an older ComfyUI without them keeps the old canvas). **The clip writer moved the camera and restaged the scene:** clothed Day clips sent the beat to the LLM, which never sees the still — every prompt asked for a dolly, glide or orbit, and some changed the scene ("a tennis player" on a volleyball still, which then grew a racket; "mountain trail" in a bookstore; "seated" for a standing woman; a yawn written as a scream). On WAN 6 of 8 clips pushed in, drifted or orbited (a toast drifted until her tights changed); on LTX the camera crashed into a face, pulled back off the café, and people flailed or jumped. Clothed Day clips now use a fixed template like the intimate one (`buildStillClipPrompt`): the beat as the action, small natural movement from the first frame's pose, place / light / clothes as in the first frame, a calm face, a locked-off camera, and the end pose's words when there is one. WAN with both fixes: camera locked 8 of 8, no crops, face match to the still 0.535 → 0.579 mean over the clip (6 of 8 stills up). LTX with the template: camera locked 8 of 8 and calmer motion on 5 of 8, worse on 1 (she walked out of frame); its face match did not move (0.34 → 0.33). Still wrong, not fixed here: **LTX-2.5 holds the face far worse than WAN on clothed clips** (0.33 vs 0.58 mean; already 0.58 vs 0.73 on the first frame, and faces drift to a generic grin over 4 s) — the first pass's start strength 1.0 instead of the template's 0.7 nudged it up on 4 of 4 stills but only slightly (0.28 → 0.34) with the same motion, so it is unchanged; clothed clips stay on the picked engine. A sport beat that doesn't match its still (the template drew a pair of viewer's hands reaching in on the volleyball block). End pose with the template (2 re-posed stills): LTX landed on the end frame both times with no cut; WAN landed on one and on the other pushed in to a close-up and never reached it. Renders: 40 clips, 2 re-pose stills.

## [v2.3.0] - 2026-10-05

- **Intimate stills look less weird: each body placed in the words, and Story's words follow its pose map.** Measured first on the user's recent explicit two-person stills (Castcut_*, Rapid AIO v23; every still through the adult-appearance question first, 10 of 242 skipped unseen): 144 judged by eye, 28% looked wrong — cowgirl 6 of 7, missionary 13 of 22, wall 8 of 29, oral where he kneels 4 of 16, prone 2 of 9, doggy / bent 0 of 23. Most were not extra limbs but a wrong layout drawn as one: _missionary_ laid him head to head with her, his body running the other way (an upside-down kiss); _cowgirl_ shot from his head, his face upside down at the bottom and her squatting over his chest; _oral_ laid him on his back on the floor under her, face up; and Story's "reverse straddle" stills were three poses at once. Fixes, each replayed on the user's own graphs at the same seeds (judged by eye after the adult check): **missionary** puts both heads at one end ("her head on the pillow at one end; … his head beside her head at the same end, … his legs stretched out behind him") — right 8 of 8, was 0 of 6; **cowgirl** is a side view with each knee placed ("her near knee on the bed beside his hip, her other knee on the far side of his body, her thighs over his hips") — 8 of 8 astride, was 1 of 8 (side view alone put her beside him, 2 of 4); **oral where he kneels** is a side view with "his face in profile pressed to her vulva", kneeling upright, no "both faces in frame" — 8 of 8, was 3 of 8; **mating press** places her calves on his shoulders and her head on the pillow — 6 of 8, was 0 of 8. **Story:** its pose map comes from the writer's structured pose while the recipe read the prose, so "standing with her back against a filing cabinet … a slow reverse straddle" drew a standing map under a lying-cowgirl recipe (5 of 5 such stills broken); the recipe now places the bodies the map draws — 8 of 8 coherent vs 2 of 8. And "reverse straddle" / "reverse straddling" / "facing away riding" now read as reverse cowgirl (the pattern's stem never matched a word ending). Tried and not shipped: a straddle pose map composed from two CMU motion-capture skeletons (a lying-back clip and a kneeling clip, knees placed beside his hips) gave the same pictures as today's map on the same seeds (4 of 4 identical by eye, words or no words) — Rapid takes duo poses from the words, as before, so sex layouts still never draw reference skeletons. Renders: 92 replays.
- **Day and Story: a kept intimate still teaches the pose map its layout (on this install).** Starring an intimate two-person still in the Gallery (favorite or 4★+, the pose stats' keep signal) now reads its two bodies one at a time — a person mask each (Impact Pack's `person_yolov8m-seg.pt`), the body alone on grey, DWPose per person, merged by `mergePersonReads` (`/api/pose-detect` with `perPerson`, `src/lib/pose-person-reads.ts`) — and files the pair in this browser's pose library under its layout (`missionary:2`), so later guides for that layout now and then draw one of your own kept poses, like everyday poses already reuse harvested stills. Local only: the library travels only with the install's own storage sync. Saved only when it is two whole bodies in the layout's drawn postures, lying couples with their heads at the same end (a head-to-head missionary is not learned), and only for layouts whose words always mean one shape (missionary, mating press, cowgirl, reverse cowgirl, prone, spoon, scissors, standing, lift, kneeling, lap; not oral, wall, bent or 69). Sanity check on 48 of the user's kept-layout stills: the read keeps 3 (two kneeling, one missionary), skips 30 where the segmenter sees one person (lying and spooning couples overlap) and 15 more for half-read bodies or a posture the drawing doesn't have, so it learns rarely and never a merged couple.
- **ComfyUI is never restarted under someone's render.** A restart (after installing nodes — Heal & ready, one-click fixes, face-detail setup — or by hand) is refused while ComfyUI's queue has jobs, with a plain message; installing node packs asks first.
- **Fix: first run — the welcome came back after picking Character or Film.** On a fresh install the goal pick was lost: the welcome navigates right away, and the push of the choice waited on a health check the leaving page never finished, so the next page pulled the server's "not chosen" and showed the welcome again (every time). A page that is going away now sends settings and Cast data in the same tick (keepalive). The welcome also says that _Heal & ready_ installs missing node packs through ComfyUI-Manager and restarts ComfyUI.
- **Fix: Day finished the faces again on every new browser.** With _Face finish_ on (Balanced and Best), opening Day in a fresh browser or on another device ran the face pass again on every still that already had one — the stills arrive with the server pull after Day has set aside the ones it found at start. A take that carries its own finish is now left alone (4 extra Edit 2511 renders per open on a 4-still Day before).
- **Fix: Story re-ran the pose check forever on gallery-stored stills.** A still shown from the gallery copy was checked through its ComfyUI URL and recorded under that URL, so it never counted as checked: on a returning Story page the pose check looped — a DWPose job per pass on a working ComfyUI, and about 2,000 `/api/pose-detect` calls in 12 s when the check failed. The check now records the shown still (as Day does), so it runs once; the beat card's pose and face lines show for those stills too.
- **Fix: first run without a vision model or with ComfyUI off — quiet, clear checks.** Gallery auto-tags asked the vision review after every still and got a 500 each time (and only read `LLM_VISION_MODEL`, so a model picked in Settings → LLM or found in LM Studio never tagged): it now uses the same session / env / detected model as the other checks and stops quietly for the page when there is none. The shoe check answers "skipped" instead of a 400; slot review says "no vision model" as a 400, not a 500. With ComfyUI off, Day no longer shows "This Day needs a few files" listing every model (inventory unknown is not missing), and `/api/comfyui/object-info` answers `offline` instead of a 502 on every page load.
- **Story: stills stay photographable.** The realism check found about half of recent Story stills computer-made (1–6% on Day and Outfit), and the cause was the writer inventing effects no camera can take — drones coiling round a wrist, steam curling into a question mark, glowing roots and stones — which Rapid renders as CGI. Unless the story is fantasy or sci-fi by its own setup (any built-in Part, or a Part, bible, setting or notes that names the genre: witch, dragon, starship, cyberpunk…), the bible, scene and still writers are now told to keep to real places, objects and light, and the written still drops what is still impossible (or turns it real: "floating cups" → "cups on the table") while keeping her action; ordinary words ("floats in the pool", "magic hour", "a neon sign glows") are left alone. Replaying 6 of the user's computer-made Story beats × 2 seeds: rated computer-made 11/12 as written, 4/12 with the cleaned still prompt; impossible effects by eye 12/12 → 1/12.
- **Fix: the Cast page's Film & media list was empty without server storage.** The page read the gallery from memory but never loaded it; it only filled in when some unrelated save happened to load the gallery a few seconds later, which never happens without `PROMPT_DATA_DIR`. It now loads the gallery when it opens (and tidies other tools' leftover Cast stamps only after that, so the tidy-up edits the real gallery).
- **Fix: opening Day / Story / Outfit from the sidebar or the phone tabs could switch the Cast back.** Those links carry the active Cast (`?character=`), read when the nav last re-rendered; a Cast switch on Film is saved without re-rendering the nav, so the link could still name the previous Cast and the page then made it active again. A click now goes to the Cast active at that moment.
- **Smaller client bundle (CI size check back under its 3.5 MB budget).** The real-world pose references are a static file (`public/pose-references.json`) fetched on first use instead of a JS chunk; the film assembler, the Clothing picker, the task-requirements card, the dress-plate client and the pose / adult vision checks load when first used; a few components every tool page shows ship once in the shared shell. CI's build (Next 16.2.10 from the lockfile): 3.67 MB → 3.45 MB of client JS (gzip, all chunks); first-load JS unchanged (129 KB).
- **Day: a still that looks drawn or computer-made is redone once.** With _Redo pose misses once_, _Auto-review_ or _Best of two_ on (and a vision model), each landed Day still also gets one neutral question — "rate how real it looks: 10 an ordinary camera or phone photo, 7 a polished or retouched photo, 4 clearly computer-made (3D render, CGI, video-game or doll-like), 0 a drawing, painting or anime" — and a 4 or lower is redone once on a new seed, like a pose miss, with _Redone — looked computer-made_ on the card (Auto-review counts it against its rerolls and only warns the second time; Best of two keeps the other take). Measured first on 306 of the user's recent clothed stills: what reads computer-made is mostly the beat, not the engine — Story stills with fantastical beats (floating cups and drones, smoke shaped like a question mark, glowing roots) 11 of 24, old Klein anime-style renders 5 of 9, Day and Outfit 9 of 273 (Rapid AIO 2 of 147, Edit 2511 6 of 104 — glossy neon club / street shots — Qwen-Image 2.1 1 of 22). The obvious questions don't work with the local model (nsfwvision-qwen3-vl-8b): offered "airbrushed" or "painting" it calls almost every generated still that (38 of 39 photos "airbrushed", 28 of 39 "painting"); the anchored scale snaps to 7 for ordinary stills and 4 for computer-made ones. On 102 stills labelled by eye it caught 15 of 20 drawn / CGI ones (the misses are mostly broken compositions, not a drawn look) with 2 false alarms on 62 photos (3%). It is its own model call (in the same request as the pose questions): folded into the pose-check prompt it caught 4 of 20, asked first in it 9 of 20, inside Auto-review's still review 0 of 20. **Nothing changed at render time:** on replays of computer-made stills (same seeds) none of the Qwen realism LoRAs (SmartphoneSnapshot, real_life_qwen, flymy_realism, boreal, aldniki reality transform; 0.3 and 0.6 on Rapid AIO; real_life 0.6 on Edit 2511), a short "candid smartphone photo, natural light…" cue in the lead, or a "real photo — nothing rendered, glowing or floating" line (lead or end) made the fantasy stills read as photos (35 of 36 and 11 of 12 still rated computer-made, also on a new seed), and the LoRAs moved poses, outfits and even who is in the picture (aldniki turned the man into a woman); so there is no _Photo realism boost_ switch. A white cut-out plate vs the same Cast on a grey studio or a street-photo background (same beats and seeds, Rapid and Edit 2511) made no difference either (all rated 6–8), so plates are unchanged. A Story whose writer invents magic props will keep looking computer-made; that is the place to fix it.
- **Fix: a fresh browser added a second Cast with the same name.** A Cast that an older version had copied to "char-rp-cast-<id>" (its original dropped) came back as a new Cast "<id>" beside the copy the first time Outfit or the Cast picker opened in a new browser or after an upgrade, because its Story session ("cast-<id>") was imported again. The import now skips a session a Cast already owns, the copy included. Found by an upgrade test on a copy of real data: two duplicate Casts (8 → 10) before, none after.
- **Real poses for a hug, sparring and a hurdle.** Three of the six empty Day poses now have reference skeletons (295 in all, 78 of 81 poses; data file 257 KB, still loaded on demand): **hug** 3 (two openly licensed photos and one COCO annotation), **fight** 5 and **hurdle** 5 photos. Two people are now read one person at a time — a person mask each (YOLOv8 segmentation on the CPU, never through the shared ComfyUI), everyone else greyed out, DWPose per person, and the reads merged back by the app's new `mergePersonReads` (`src/lib/pose-reference-duo.ts`), which drops joints that landed on the other person and a second read of one body — so a hug is no longer merged into one figure. Two-person references must also show the contact their pose is about (`duoRelation`: arms round the other's torso with a hand at the chest or waist, a head on the other's shoulder, a piggyback rider up on the back, raised glasses meeting, sparring guards up at arm's length with no fist on a face); a data test checks every shipped pair. The CMU database has no two-person sparring, so each sparring pair is two solo boxing captures at a held guard-up moment set facing each other at sparring distance (credited as such). Hurdlers among other runners are read the same way with the other lanes greyed out. Every kept skeleton was looked at on a contact sheet; side-by-side posing, a stride between hurdles and youth meets were dropped by hand. **Still empty: piggyback, toast and head on a shoulder** — the segmenter reads a piggyback rider and carrier as one person, toasts are photographed at tables or in crowds (no two whole bodies), and no head-on-shoulder pair passed (most are cropped at the waist); draw them in the two-person pose editor.
- **Outfit and the dress plate: the picked shoes are checked and put on.** Try-ons and dressed plates with picked shoes came out barefoot, in flat sandals, with ankle straps on bare feet or with the pair set down beside her (replaying the user's heel try-ons: 1 of 10 right; their Day dress plates mostly barefoot or flat), and the existing shoe pass ran only after a custom pose on Edit 2511 — and there gave flat sandals or nothing (0 of 6). Now, whenever shoes are picked, the landed try-on (any engine) or dress plate (Day, Story, Outfit Keep's shared store) gets a quick vision look at her feet (`/api/footwear-check`, the lower part of the picture, strict JSON); when she is barefoot, has one shoe, the wrong heel or kind (flats for stilettos, sandals for sneakers), broken shoes or the pair beside her, one feet pass runs on Edit 2511 (also after a Rapid AIO or Qwen-Image 2.1 try-on, when 2511 is installed), and its result is checked once more and only said, never passed again. The check never names the picked shoes — told what to expect, the model echoed it back (flat sandals read as "stiletto heels"); asked neutrally, with the match done in code, it judged 20 of 21 right on the calibration stills. The pass now sends the shoe picture alone (under the clothing it was a small strip and the clothing leaked: tights added, the outfit swapped) and keeps the whole picture: "the same full picture — her whole body head to feet… only her footwear changed", the heel named for heels, "each strap thin and continuous, both shoes the same", "no other shoes anywhere". Replayed on barefoot / flat try-ons and plates: old pass 0 of 6, heel words alone 3 of 6 (2 zoomed in to the feet), shipped wording 9 of 9 over two seeds with the framing kept (on an outfit with tights the pass took the tights off with the old shoes, 2 of 2). Plates stored before this are checked once when next used. With no vision model the old rule stands (pass only after a posed 2511 try-on). Day stills on 2511 were already right with a dressed plate (the plate alone as Image 1, no separate shoe picture); an A/B of plate + shoe picture vs plate alone gave heels 6 of 6 both, straps clean 4 of 6 vs 6 of 6, so nothing changes there.
- **The face lock follows the look.** The Engine's _Identity lock_ (IP-Adapter / InstantID / PuLID) was one shared picture that did not change when you picked another look, so a lock on one plate's cut-out kept going on the other look's stills. Now the lock knows where its picture came from: _from the look_ (the look plate's cut-out / face file, the one the Cast page makes for each plate) or _your own_ (a face you uploaded there, in Settings, or locked from a gallery still). A lock from the look moves to the new look's face whenever the look changes — Cast page tiles, the Cast picker, Day's _Look & clothing_, a replaced or removed plate — and the panel says _Face: Studio look_. Your own face stays on a look switch, goes on the Cast's Day / Outfit / Story stills in every look, and the panel says _Your own face — Use this look's_ (one tap puts the look's face back). A Day slot made in another look keeps using that look's face for its still when the lock is from the look. Existing settings: a lock that is any look's plate, face file or the cut-out of one counts as from the look, anything else as your own.
- **Shoe photos get Rescan**, like clothing photos: reads your own shoe photo again and updates the shoe words (and the saved copy) on Outfit, Day and Story.
- **Day: one look and clothing for the whole Day, and Outfit's picks no longer lose to old slot picks.** Under the plan bar a **Look & clothing** row shows what every slot wears — the Day's look (its plate), the kit or clothing photo and the shoes, with their pictures — and **Choose…** opens the look tiles and the Clothing picker for the whole Day (a kit picked there is the Day's, the session's outfit lock, not one slot's). When slots have their own look or kit the row says _2 slots differ · Use for every slot_, which puts them all back in one write; a slot's sheet says _Different from the Day · Use the Day's_ to reset that slot alone. Outfit's hand-off (Keep, a kit / photo / shoes / look picked there, _Use on Day_) now decides clearly: a kit an earlier Day-wide choice stamped on the slots (an older Keep or _Use on Day_ forced it onto every slot) is cleared so the new outfit is worn, an auto-picked outfit-arc kit gives way once the Day wears something, and a slot's own look or kit picked by hand in its sheet (new `outfitByHand` flag; a slot look counts as hand-picked) is kept — Day then says _2 slots keep their own outfit · Use the new one everywhere_. Before, a slot look always won over a new outfit and Keep's kit was forced over hand-picked slot kits. Keep now hands the kept kit to the Day as its outfit (one write with the slots) instead of mapping several keeper kits onto slots. The Clothing rows of Day (row and slot sheet), Outfit and Story show the kit packshot / clothing photo / shoe picture and short names next to **Choose…**, cut to one line with the full text as a tooltip (phone too).
- **Pose words: a deep squat is a squat.** A front-on deep squat (knees above the hips, shins down to the floor) was described as "sitting cross-legged", and low cross-legged floor sits as "crouching low". Now 5/5 squat and 5/5 floor-sit reference skeletons read right.
- **Day and Story: real poses for the floor, lying and bending poses, from motion capture and COCO keypoints.** The reference-pose library grows from 196 skeletons for 56 of Day's 81 poses to 282 for 75: the photo harvest could not read a crouch, kneel, lie, cross-legged sit, lounge, lie on the front or side, look back, stretch, foot on a step, bend to pick up, taking a photo, eating, a dance, downward dog, handstand, swim or barbell squat (DWPose merged overlapping people), so two more sources fill them in — 53 skeletons projected from clips of the CMU Graphics Lab Motion Capture Database (frames picked by joint geometry, seen through a perspective camera from a few views, with joints hidden behind the body marked the way a detector would; two-subject captures give a real salsa and high five) and 33 mapped from the COCO 2017 person keypoint annotations (the labelled joints only, gated by the picture's captions naming the pose; no COCO photo is downloaded or shipped). Every one passes the photo harvest's checks (whole body, headcount, posture class, limb angles against the drawing, no near-copies). Each reference now says its `source`, the credit line reads _Mocap:_ / _Keypoints:_ / _Photo:_, and `docs/pose-reference-credits.md` carries the CMU and COCO credits with their terms and every item's id. Still empty: piggyback, toast and head on a shoulder (neither source has them), and hug, fight and hurdle after a look at what the sources offered. Harvesters: `scripts/pose-refs/mocap.py`, `coco.py`; `build.py` merges the three.
- **Outfit: a Clothing row, one Quality preset, one ⋯ per try-on.** The clothing picker (kit deck, your own photo, footwear — some sixty controls) is no longer inlined: a **Clothing** row says what she wears (kit or photo, and the shoes) and **Choose…** opens the same Clothing sheet Day uses; _Draft previews_ live under the picker there. **Quality** is Fast / Balanced / Best in Day's vocabulary: Fast = Good render, front only, no review; Balanced (the default, what Outfit always did) = Good render + Front and back; Best = Best render + Front and back + Auto-review try-ons. The two switches keep their ids under **Advanced** with Good / Best by hand and the try-on notes; changing one there shows _Custom_, and the Engine panel says _Set by Quality: Balanced_. Each Compare card keeps **Keep** as its one button, with Pass, _Requeue · new seed_ and Open full size in a ⋯ menu; tapping the picture opens the lightbox. The phone Outfit is built from the same row, Quality control and cards. Desk: 107 → 46 visible controls, phone 114 → 53 (`scripts/ui-control-audit.mjs`, demo data, header and Engine column included; 110 with the Clothing sheet open).
- **Story: a scene sheet, one ⋯ per card, and the Outfit row.** Each reel card carries one ⋯ menu (Edit scene, Pose…, Open full size, Queue still, Animate, Play another still / clip, Extend, Copy prompt, Open in ComfyUI) instead of a row of text buttons and overlay icons; the prev / next take arrows stay on the frame. **Edit scene** and **Pose…** open the scene's side sheet (a right drawer on desk, a bottom sheet on a phone) with the title, the text, the **Pose** preview and the pose guide; saving closes it and the card offers _Write and queue again_ as before. **Outfit for stills** is one row with **Choose…** opening the shared Clothing sheet (desk and phone). Story has no check switches (its pose and face checks always run), so it keeps the Engine's Good / Best rather than a preset. Desk: 126 → 50 visible controls, phone 115 → 40 (58 and 48 with the scene sheet open).
- **Day: the board comes first, and one Quality preset.** The Day page is a board with a one-line plan bar (Stills · Mood · People · Weather · Quality · Advanced) instead of a five-screen form. **Quality** is Fast / Balanced / Best — it sets the render quality (the Engine's Good / Best for Day stills) and the checks in one go: Fast = Good render, no checks; Balanced (the default) = Best render + Face finish + Redo pose misses once + Pick the best engine per pose; Best adds Auto-review stills, Best of two for hard poses and Face boost. The seven switches still exist, with their ids, under **Advanced** (with Good / Best by hand, the pose pack and Day notes); changing one there shows the preset as _Custom_. Existing Days read their preset from the switches they had. The Engine panel says _Set by Quality: Balanced_ on Day. Pose over plate and the adult-appearance gate are not part of the preset. Day's queue no longer forces draft / final for the first film in Play mode — the preset decides; _Final pass_ is gone.
- **Day: a slot sheet.** Everything about one time of day — Setting, Beat, pose, look, clothing, setting presets, takes, end pose, and Queue / Animate for that slot — opens in a side sheet (a right drawer on desk, a bottom sheet on a phone; an accessible dialog: focus stays inside, Escape and the backdrop close it) from a card's **Edit**, its ⋯ menu, or a tap on a slot with nothing rendered yet. Tapping a finished still still opens it full size. **Clothing** is one row in the sheet that opens the picker (kit deck, your photo, footwear) as its own sheet — the same `ClothingSheet` Outfit and Story can adopt. The _Edit · slot_ / _Setting presets_ / _Clothing_ collapsibles under the board are gone.
- **Day: one ⋯ menu per card, one primary action per phase, Setup as a chip.** Each slot card has one menu (Edit slot, Open full size, Requeue, Retry, Queue this slot only, Animate, Reroll plan, Open in ComfyUI) instead of overlays and stacked buttons; prev / next paging lives in the lightbox. The action row keeps one primary: Queue day → Animate all → Cut (the banner) → Save. _Animate_ and _Motion_ sections, the second _Continue as a story_ and the _After cut_ collapsible are folded into the board row and the reel row (After cut is a menu). **Setup** (Cast lead, look, plate) is a status chip beside the title — _Nora · plate ready_ — that opens a Setup sheet. The phone Day is built from the same plan bar, drawer, sheet and board.
- **UI harness: control-count audit.** `scripts/ui-control-audit.mjs` takes screenshots and counts the visible controls per page state (by section, with the ones hidden in closed collapsibles), with optional axe and a Tab-walk. Day desk (header and Engine column included): 122 → 64 controls on an empty Day, 147 → 70 finished, 207 → 92 with the slot editor open (phone 115 → 61, 136 → 67, 195 → 89); page height 4,556 → 1,992 px empty and 5,558 → 2,603 px finished on desk.
- **Day: Suggestive stays clothed.** The pose report card found Suggestive stills (lingerie, loungewear, a robe — flirty, never nude) partly nude: Qwen-Image 2.1 drew a bare bottom or a bare chest on 4 of 22, Rapid AIO and Edit 2511 a bare breast once each. Not the engine: Rapid already renders Suggestive on its SFW checkpoint and 2.1 is the plain base model — it was the beat words. "Silk robe loosely tied — cleavage and skin", "robe falling open over lingerie" and "thin sleepwear … bare thighs" undressed her on every engine; a coverage line alone changed nothing (the same stills replayed with the old words stayed nude 10 of 10, Rapid runs at CFG 1). Seven Suggestive beats are reworded so a robe is belted and has something named under it (a camisole, a bra and panties, a slip), a "towel wrap" is a short robe over lingerie, and "bare thighs / legs" and "cleavage and skin" are gone; a unit test keeps every Suggestive beat that way. Every Suggestive solo recipe also says _"Her clothes stay on, covering her chest and hips."_ after the clothes sentence. Replayed on the three leaking beats, three engines, three seeds each (same graphs, same seeds): partly nude 0 of 27, against 6 of 18 on the report card's takes; pose right 27 of 27; face distance unchanged or closer (Rapid 0.77→0.72, 2.1 0.21→0.15, Edit 2511 0.53→0.45 on the look-back beat). **Safety net:** the adult check on a Suggestive still now also asks, in the same question, whether anyone's chest, genitals or buttocks are bare; a _yes_ is treated like a pose miss — withheld (never shown as Suggestive), and the slot is queued once more with a mandatory _COVERED_ line and the beat's bare-skin words said clothed; a second bare take stops with _"Withheld: the picture showed bare skin a Suggestive still must not — try a different seed or beat"_. Calibrated on 107 clothed Day stills (Suggestive, Vacation, Everyday) with no false alarm; it catches a bare chest 6 of 6 and a bare bottom seen from behind under a long top 3 of 6, so it is a net under the wording fix, not the fix. Intimate / Raunchy stills are not asked. In the Day finished-prompt sweep 4,368 of the 5,280 Suggestive stills change (the coverage line on every solo recipe, 804 of them a reworded beat). Docs: [Adult content safeguards](docs/play-guide.md#adult-content-safeguards).
- **Custom poses: the picture's side with her own.** Described custom poses said sides as hers only ("her right knee down"), and Rapid and Edit 2511 put the other knee down on every one-knee test. Now the first time each side is named, the words also say where that limb is in the picture: "on one knee: her right knee (on the left of the picture) down on the floor, her left foot (on the right of the picture) planted in front …". A/B on one-knee, over-the-shoulder and arm-up poses (2 seeds × Rapid and Edit 2511, judged by eye): her sides only 8/12 right, picture sides only 10/12, both 12/12, no sides 6/12; posture held in every variant. Solo figures standing, sitting or kneeling only — lying figures and the two lines of a duo stay as they were.
- **Day: Pick the best engine per pose.** A new switch beside _Best of two for hard poses_ (desk and phone, off by default). Each Day pose now has a report card — how often it came out right on Rapid AIO, Edit 2511 and Qwen-Image 2.1, judged by eye on a sweep of every one-person Day pose (Everyday, postures, Sport, and the poses Suggestive and Vacation beats plan; [docs/pose-report-card.md](docs/pose-report-card.md)). With the switch on, a one-person clothed still whose pose your engine got right at most half the time, and another installed engine got right every time, renders on that engine — that still only, like the adult and two-person hand-offs, which still come first; two-person and adult stills never move. The slot card says so: "Rendered on Edit 2511 — it holds this pose better". Pose packs also skip the poses the report card marks weak on your engine.
- **Fix: Rapid punched with a kick, and a Vacation side-lying beat came out on her front.** Rapid AIO Sport stills of a punch (reverse punch, jab, cross, hook, uppercut, one-two) came out as a high kick every time: the pose is now spelled out after the ACTION line ("Pose: boxing: fists up …, one arm extended in a punch") — a punch 4 of 4. The Vacation beat "RECLINING on the hotel bed on her side" said "she lies back … hips and back on it", against the beat; it now says she lies on her side, head propped on one hand (Rapid 3 of 4, Edit 2511 and Qwen-Image 2.1 2 of 2).
- **Fix: oral stills where he goes down on her (no kneeling named) came out anatomically wrong on Rapid.** For beats like "oral sex on the bed" or "going down on her in the late-morning sheets" the prompt said she lies on her back with him lying between her thighs, while the pose map drew her kneeling upright — Rapid put his mouth on her hip with their legs merged together. These beats now use the seated pose the map draws too: she sits on the edge of the bed (or the couch, for a living-room or rug beat), leaning back on her hands, and he kneels on the floor between her thighs. Replaying the user's still (Castcut_01482) at 4 seeds: right 4/4 with whole bodies vs 0/4 before. In the Day finished-prompt sweep 24 of 63,528 stills change, all one beat ("going down on her in the late-morning sheets").
- **Pose check: a standing still no longer passes against a kneeling, sitting or lying guide.** The check called a posture miss only on a confident keypoint read, and a still standing in front of a kneel, cross-legged or lying guide often reads unsure (legs cut by the frame, a foreshortened torso) — so it scored 0.83–0.95 and passed. Now, whenever the guide's posture is clear and the still's read isn't, the vision model is asked one yes/no question from the guide's posture ("Is she kneeling, with a knee on the ground?", "Is she lying or reclining, not standing or sitting upright?", "Is she standing on her feet, not sitting, kneeling or lying down?") in the same call as the gesture questions — one vision call per still at most — and a clear "no" is a posture miss. It runs in every pose check: Day Auto-review, _Redo pose misses once_, _Best of two_, Story's pose line and the Outfit try-on review (Story and Outfit ask only the posture). On 269 labelled stills it caught 28 of 31 wrong postures the keypoints had passed, with 1 new false alarm in 238 right ones (0.4%). The Auto-review's open "what is the body doing?" question (`/api/pose-posture`) is replaced by it.
- **Adult content safeguards: an explicit adult age for every person, and an adult check before an adult still is shown.** A review of explicit duo stills flagged two where the people could read as young: the prompts said "adult" only generically (Story barely at all) and never gave the partner an age — and Rapid runs at CFG 1, where negative prompts do nothing. Now every adult still and clip (Day Suggestive / Intimate / Raunchy incl. partners, companions and same-sex duos; Story Suggestive / Sultry / Explicit / Raunchy; WAN / LTX clips from them; and any other prompt whose scene is sexual or nude, on every engine) carries one short age sentence — "Both are adults — the woman in her late twenties, the man in his forties — with mature adult faces and bodies." — from the Cast's Age trait (an _Early 20s_ Cast is said as the late twenties; nothing younger is ever written) and _in their thirties_ for anyone without one. On the compact Rapid recipes it follows the pose sentence (+~72 characters), on long briefs it is the second line, and the queue adds a generic one to any adult prompt that reaches it without one. Youth-coded words are neutralised in adult text from beats, the Story bible and your own words (girl / boy → woman / man, ages under 25 and "early twenties" → late twenties, petite, tiny, young, baby face, teen, school and classroom themes), leaving ordinary words like _girlfriend_ or _old-school_ alone; where the engine reads a negative (CFG > 1) youth terms are added to it. The invented Day partner's stand-in face is never younger than the thirties, and the identity pools no longer hold teenagers. **Adult check:** when an adult Day or Story still lands, the vision model is asked one strict-JSON question (do all people shown clearly look like adults over 21?); until it answers the card says _Checking…_ with no image or live preview, and the gallery entry is held. A no, an unsure answer or a weak yes withholds the still — never shown on the card, in the Gallery, films, exports or sync (the server deletes its copy) — and the slot is requeued once with a stronger age sentence; a second withheld take stops with "Withheld: the picture did not read as clearly adult — try a different seed or beat". The check is not an Auto-review switch and cannot be turned off; with no vision model configured adult stills are allowed unchecked, which Settings → Play checks now states. On 111 clothed adult Day stills the question raised one false alarm (0.9%). The Day finished-prompt sweep now asserts that every Suggestive / Intimate / Raunchy still (8,520 of 63,528) carries exactly one age sentence after its pose sentence and no youth words. Docs: [Adult content safeguards](docs/play-guide.md#adult-content-safeguards).
- **Day: the pose check now catches a dropped gesture or prop.** Most wrong stills kept the right posture and lost the beat's action — the arm left down instead of the selfie, no cup, no spatula over the pan, no pointing arm — and the limb-and-posture check let 24 of 39 such stills through. When a still holds its posture and its beat has a visible action, the beat is turned into one or two yes/no questions ("Is she holding a mug in her hand?", "Is she taking a selfie…?", "Is she cooking — holding a kitchen utensil over a pan…?", "Is she pointing at something with an outstretched arm?") and the vision model answers them in one call; a confident "no" is a pose miss. On 324 Day stills judged by eye it caught 130 of 140 gesture misses with 7 false alarms on 184 right stills (4%). Auto-review rerolls it, _Redo pose misses once_ redoes it with a `GESTURE (missed last time)` line plus the layout's pose cue, _Best of two_ keeps the take that passes, the miss panel says "Missed: holding the mug", and the status line reads "pose match 40% · missed: holding the mug". Beats with no action (a walk, a lie-down) make no vision call; with the LLM off the check is skipped. The pose read now also asks DWPose for hand keypoints: its detect body / hand / face flags are optional inputs that were never sent, so the detector ran on its own defaults — they are sent now (body and hands on, face off). The hand reads (a hand at the face, an arm raised or out, hands on hips, compared with the guide) are reported with each check but don't decide it: alone they caught 12% at 11% false alarms. Calibrate with `scripts/pose-gesture-calibrate.mts`.
- **Custom poses go out in words.** Edit 2511 and Rapid take a pose from the prompt's words, not from the pose map, so a pose drawn in the joint editor, read _From a photo_, picked from My poses or a Day pose pack was often rendered as a plain standing portrait. Every custom pose is now described from its skeleton — the base posture first (standing, sitting cross-legged, on one knee, in a deep lunge, lying on her back / side / front, on all fours, bent at the waist…), then the two to four limb facts that make it this pose (her right arm raised overhead, hands behind her head, a hand on her hip, leaning back on her hands, her left knee bent up, her back to the camera looking over her shoulder), in her own left and right, at most 30 words (20 per person for two people, lead first with who is on the left or right). Day sends it as the recipe's _Pose:_ sentence (or the brief's first line), Story leads its still prompt with it for a custom or composed pose, the Outfit try-on's _POSE FIRST_ line uses it, and the pose editor shows it under the figure. A pose picked by name keeps its own words, and "on the floor" is dropped when the beat names a seat or bed. Live, same seeds and pose maps, six custom poses × 2 seeds: Rapid 0/12 → 12/12 in the drawn pose (8 exact, 4 close), Edit 2511 0/12 → 12/12 (10 exact; cross-legged came out sitting leaning back) — without the words both engines stood for every pose. Left/right is not reliably followed by either engine.
- **Day and Story: real poses from photos.** 56 of Day's named poses (postures, everyday, holding hands and high five, and most sports) now have up to five real-world variants: skeletons read with DWPose from openly licensed photos (CC0, public domain, CC BY, CC BY-SA — 196 in all). _Try another_ under a slot or scene walks through them ("Waving · real pose 2 of 3", with the photo's credit and link), then back to the hand-drawn figure, which stays variant 0 — a pose without references draws exactly as before, and a pose pack's second lap picks up the real variants too. The pose's words are unchanged (only the stick figure changes), a reference is only used on the posture it was taken for (a phone call on the sofa keeps its drawing), two-person references follow _Lead on the left / right_, and the engine rules for the pose map are the same as for any drawn guide. The pose editor's _Start from_ has _Real poses…_, a picture grid of them all. No photo ships with Castcut; the credits are in `docs/pose-reference-credits.md`, linked from Settings → About. The harvester (`scripts/pose-refs/`) searches Wikimedia Commons and Openverse and keeps a photo only with exactly one person (two for a duo pose), the whole body in view, a clear adult, no nudity, a real photograph, the pose check's posture and limb angles agreeing with the pose, and not a near-copy of one already kept.
- **Settings → ComfyUI → Castcut nodes: install the optional node pack from the app.** A new card says whether this ComfyUI has the Castcut nodes and which version (_Missing_, _Installed v1.1.0_, _Outdated_ against the version the app ships — each node's object_info description now ends with `[castcut-nodes 1.1.0]`), what they speed up, and offers one action. With ComfyUI-Manager: _Install with ComfyUI-Manager_, then _Restart ComfyUI…_ — it asks first (a restart stops renders and empties the queue for everyone), stays _Wait for N jobs_ while ComfyUI has jobs, then waits for ComfyUI to come back and checks again. Without a Manager, or when it refuses: a copy-paste command for the ComfyUI machine, built from its `/system_stats` (custom_nodes from the start command or `--base-directory`, `sudo install` for a service under /opt, PowerShell for the Windows portable build, wget, git, comfy-cli and Docker variants), fetching the file from the app's new `/api/castcut-nodes/file`. Day's _Best of two_ and Settings' Play checks link to the card when the pack is missing. **Fix: ComfyUI-Manager installs from the app were rejected.** The install request lacked the `version`, `selected_version`, `channel` and `mode` fields Manager 3.x reads (a KeyError → HTTP 500), V3's getlist `node_packs` map was not read, and Manager 4's `/v2` routes were never tried. Installs now send each Manager generation's own request (V3 `queue/install` for registry and listed packs, `customnode/install/git_url` for other repos; V4 `queue/task`, or `queue/batch` with the legacy UI), restart also tries `/v2/manager/reboot`, and a refusal is explained with its fix (`security_level = normal`, or `allow_git_url_install = true` plus `--listen 127.0.0.1`, in `user/__manager/config.ini`). The pack is now a standalone unit for the Comfy Registry: `pyproject.toml` (`castcut-nodes`, `[tool.comfy]` with a placeholder publisher), `requirements.txt`, a package `__init__.py`, and `scripts/castcut-nodes-release.sh` copies it into a folder ready to become its own repository. Guide: [docs/castcut-nodes.md](docs/castcut-nodes.md).
- **Fix: Rapid sex-photo wording that named a place twice or nonsense.** The compact two-person recipe said "the edge of the bed edge" and, for two women, "the edge of the edge of the bed" when the beat already named the edge; it now says "the edge of the bed" once. Sheets and a mattress are the bed ("on her back on the late-morning sheets" became "on the bed", which also lets the Day's room line through); a bed word in front stays ("the rumpled bed"). Rear entry on a rug or floor said "stands bent forward over the rug" — it now says she is on all fours on the rug with the partner kneeling behind (or beside her, for two women). A clothed lying beat with "phone glow on her face" was read as face-sitting; light, sun, shadow and the like on a face no longer count. In the Day finished-prompt sweep 28 of 63,528 stills change, all one beat ("going down on her in the late-morning sheets").
- **Day and Story learn which poses each engine gets right for you.** Every Day / Story still that drew a pose now counts, per pose and engine family (Rapid, Edit 2511, Qwen-Image 2.1, Klein), whether it worked, from signals the app already had: kept (Gallery favorite or 4★+, _Keep the old take_, _Keep this take_, the closer Best-of-two take, a passed pose check) or not (queued again with the same pose on the same engine — Requeue, same-seed redo, _Redo pose misses once_, an Auto-review reroll — the other take of a pair, deleted from the Gallery, a missed pose check). Each still counts once, the strongest signal winning (a starred still that missed the pose check counts as kept). Only rolling counts are kept — no prompts, pictures or Cast details — synced with the server like other tool data, one count bucket per browser so two devices add up instead of overwriting each other. The success rate is smoothed toward the pose report card where it has a row (and a neutral prior where it doesn't), so a couple of retries don't condemn a pose. Uses: Day's pose packs skip a pose this engine has done badly on for you (three or more takes, smoothed rate ½ or less), and the slot's pose preview says so in one quiet line — "Kneeling usually needs a second try on Rapid — Edit 2511 holds it better" (the better engine only when it is clearly better and installed). `blendPoseEngineReport` gives _Pick the best engine per pose_ the same report-card shape with your takes folded in.
- **Model-aware queue: fewer engine switches, an optional warm-up, and "Loading…" in job status.** A job right after one on another model pays for the switch (on the shared ComfyUI's last 145 jobs: Edit 2511 55 s vs 40 s, Rapid v23 54 s vs 36 s, Qwen-Image 2.1 31 s vs 19 s). Day's _Queue all_ now groups a mixed Day's stills by the model they render on — Rapid SFW clothed and NSFW nude stills, Edit 2511 handing nude stills to Rapid, Qwen-Image 2.1 handing clothed duos to Rapid — starting on the model ComfyUI has loaded and never passing a still over more than three times; _Animate all_ groups WAN and LTX clips the same way. A Day of one model is queued exactly as before. Face finish, which jumps to the front of ComfyUI's queue, now waits (up to two minutes, "Face finish: Morning waits for 2 stills on the loaded engine…") while the app's own stills on another model are still waiting, instead of running between them and switching twice. Only the app's own jobs are ordered — other people's jobs in a shared ComfyUI are only read. New in Settings → ComfyUI, off by default: _Warm up the engine when I open a tool_ — when Day, Story or Outfit opens on an idle ComfyUI, the tool's engine is loaded with a tiny copy of the app's last still on it (same loaders, one step at 64×64 into a preview, nothing saved, its history entry removed); it is skipped when anything is queued, when that model ran last, or when free VRAM can't hold it next to the loaded model. Live on Edit 2511 (a Day still after a Rapid job): 46.7 s cold vs 39.4 s after a warm-up (2 runs each; the warm-up itself took 22–30 s while idle). While a job runs its loader nodes, its status now reads _Loading Qwen Edit 2511…_ (then _Rendering_) instead of _Running in ComfyUI_.
- **Engine health: does this ComfyUI have what the engine needs?** When the app opens (and when the ComfyUI URL changes) each engine you can pick — Rapid, Edit 2511, Qwen-Image 2.1 Pruna, Klein, WAN and LTX-2.5 clips, and their SFW / 4-step siblings when picked — is built the way a queue builds it (the workflow health queue test's preview) and checked against ComfyUI's `/object_info`: every node type in the graph, and every model file its loader nodes name (checkpoint, UNet, CLIP, VAE, LoRA, ControlNet, upscaler, CLIP vision). The header Engine chip shows a dot — green when ready, _Missing node_ / _Missing model_ otherwise (the name on hover) — and the Engine's model picker and Day / Story's Animate say what is missing: _Install nodes_ (ComfyUI-Manager, then a re-check), the model's _Download_ card where the catalog has its files, _Models in Settings →_, and _Check again_. LTX-2.5 also needs its own `LTXVImgToVideoInplace` node, since without it clips quietly stay on WAN. Results are kept per ComfyUI URL as long as the object_info cache (5 minutes); a check never renders anything. Also fixed: the workflow preview (Settings → workflow preview, the workflow health queue test) built the Rapid base graph for Qwen-Image 2.1 engines and the WAN graph for LTX-2.5 — it now applies the same renderer swap as the queue.
- **Open in ComfyUI.** A finished still's menu in the Gallery, a Day slot card (desk) and a Story scene card have _Open in ComfyUI_: the exact graph that made the still (the stored copy, else ComfyUI's history) is converted to the editor's own format — ComfyUI's editor opens a saved API-format graph as an empty canvas — and saved to ComfyUI's Workflows as `Castcut/<tool>-<date>-<id>.json`, and ComfyUI opens in a new tab; pick the file from the Workflows sidebar (the editor has no link that opens a saved workflow). Nodes are laid out in columns by what feeds them, widget values follow ComfyUI's own input order, seeds are set to _fixed_ so the editor re-runs the same seed, and Load Image nodes keep the uploaded file names so the pictures are there. A node pack this ComfyUI lacks is named in the confirmation. **Settings → ComfyUI → Import a workflow from ComfyUI** lists the `Castcut` folder and shows what you changed there against the graph Castcut queued — sampler, scheduler, steps, CFG, denoise, LoRAs, prompt, model files, size, nodes added or removed, muted or bypassed — and _Use … in the Engine_ puts the sampler changes into the Engine's sampler overrides (every tool, Engine → More → Sampler & size). LoRA and prompt changes are listed only.
- **Castcut nodes for ComfyUI (optional): checks inside the job.** A small node pack in the repo (`comfyui-nodes/castcut`, one file, numpy only — see its README for install) runs Castcut's post-render checks inside the render job instead of as separate ComfyUI calls. With it installed, Day's _Best of two for hard poses_ becomes one job: both takes render as a batch (one model load, one encode), DWPose reads both, the pose check scores them against the guide and the closer take is saved as the still, the other beside it — the slot card shows _Two takes for the pose…_ and then the usual _Best of two · pose 72% (other 41%)_, with _Use the other take_ as before. _Isolate on white_ runs the BiRefNet matte, the hole repair and the composite in one job too. The pack's pose check and mask repair are ports of the app's, kept in step by shared test vectors: on 206 real stills every score, posture verdict and limb list matched, and the repaired masks and cut-outs of six full-size stills were byte-identical. Without the pack — or on a ComfyUI that doesn't list its nodes — every graph is exactly what it was, and Best of two queues the second take after the first as before.
- **Fix: seated oral stills on Rapid drew the man lying upside down.** For an oral beat at a couch or bed (and every 69 / face-sitting beat, which Rapid renders as seated oral) the prompt says she sits on the edge leaning back on her hands with him kneeling on the floor between her thighs, but the pose map drew her upright on her knees with him kneeling beside her, and both read as standing. Rapid then often laid him on his back under her. The map now draws that seated pose: she sits on the edge with her thighs forward and spread and her shins down, leaning back on straight arms, and he kneels on the floor between her knees with his head at her hips and his hands on her thighs. The same seated map is used when she gives on a bed or couch. Wall, floor and piano-bench oral keep their old drawing. Replaying the user's still at the same 4 seeds: right pose 3/4 with the new map vs 2/4 with the old one (6/7 vs 4/7 over 7 seeds); the same prompt on a bed edge got 2/2.
- **ComfyUI's input folder stops filling with copies.** Every plate, cut-out, face crop, pose map and reference the app sends to ComfyUI is now named by its content (`day-nude-face-3f2a…c901.png`: the readable prefix, then 16 characters of its SHA-256), and the upload route first asks ComfyUI whether it already has that file (a `HEAD` on `/view`, remembered for 10 minutes per ComfyUI) — the same picture is never sent or stored twice. Before this, each Day still saved a new copy of the same face crop, outfit and partner reference and pose map: on one install 4,912 of 10,684 input files (2.0 of 8.8 GB, 22%) were byte-for-byte copies, 97% of the face crops among them. Two different pictures still never share a name (what the per-upload stamps were for), names that queue code reads (`day-partner-vl-`, `…-x2-`, `…-photo-`, `day-vacation-face-`) keep their meaning, and masks are named from the mask and the picture they go on. Pose, face and isolate checks stage their images the same way. A caller that needs a fixed name can still upload with overwrite (`keepName`). New **Settings → ComfyUI → Input folder** scans the folder and lists the files the app made that no gallery entry, Cast look, Day / Story state (in this browser or on the server) or queued job names, older than a week, by kind and size, with a `rm --` command naming each file to review and run yourself — ComfyUI has no API to delete inputs and its folder usually belongs to the ComfyUI service, so the app never deletes anything there, and other people's files are never listed.
- **Day: Best of two for hard poses.** A new switch beside _Redo pose misses once_ (desk and phone, off by default). With it on and Auto-review off, a still whose pose map draws a hard pose — lying, kneeling, crouching, sitting on the floor, propped on the elbows, climbing, bending to pick something up, push-up / plank / down-dog / handstand / slide, and the lying or kneeling adult layouts — is read back with DWPose when it lands and queued once more with a new seed. When the second take lands it is read too, and the take whose pose is closer to the map is kept; the other stays beside it under the slot (_Kept take · pose 72%_ / _Other take · pose 41%_) with _Keep this take_ and _Use the other take_. The card says _Second take for the pose…_ and then _Best of two · pose 72% (other 41%)_. Never more than two takes: the second is never doubled again, a same-seed compare you have open is left alone, a second take that fails puts the first back, and stills that land before the switch is on are not touched. A hard-pose slot is paired instead of pose-redone when both switches are on. Each hard pose costs one extra render; it needs no vision model, only DWPose in ComfyUI.
- **Day: End pose — a clip that moves into a second picture.** Beside _Animate_ (desk and phone) an _End pose_ box lets a slot's clip land on another picture of the same Cast instead of wandering: pick another finished Day still from tiles, or type a pose and _Re-pose this still_ (a short same-camera Edit 2511 edit of the start still: same person, clothes, place and framing, new pose). A small start → end preview shows the pair, _Clear_ drops it, and a still picked from a different slot warns that a different camera framing makes the clip cut. _Animate_ then queues a first+last-frame clip: WAN through `WanFirstLastFrameToVideo`, LTX-2.5 with a last-frame `LTXVAddGuide` on both passes (cropped off before upscale and decode); the re-pose words are added to the clip's motion. The box only shows when this ComfyUI has the node for the clip's engine (two-person adult clips still go to WAN), an end pose made for an earlier take of the still is ignored, and a clip with no end pose builds exactly the graph it did before.
- **Fix: a clip's prompt carried the still's pose-map text.** Play and Story clips send the still's prompt as the clip's motion, so a queued clip prompt said "Image 3 is an OpenPose keypoint skeleton map…", "Keep Image 1 face…" and "replace the reference clothing…" — lines for the still's edit model that a video model can only misread. The clip prompt now drops sentences about numbered input images, OpenPose skeletons and pose guides, and reference-photo edit clauses, keeping the scene.
- **Pose check you can trust: limb angles and posture.** Day's Auto-review, _Redo pose misses once_, Story's pose line and Outfit try-on review now judge a still against its pose guide by the direction each limb points (upper and lower arms, thighs, shins, torso tilt, shoulders, head — size and position in the frame don't count, legs and torso weigh more than arms, a mirrored pose is fine when the guide is symmetric) and by the body's posture: standing, sitting, kneeling, crouching, lying on the back / side / front, bending over, on all fours, upside down. A still in another posture than its guide is a miss whatever its limbs score (`pose match 20% · sitting, guide lying on the back`), and the miss panel and the redo nudge lead with it; when the keypoints can't tell (a seat reclined on cushions, legs out of frame) Auto-review asks the vision model what she is doing. On 206 stills judged by eye the old score flagged 57% of right poses as misses; the new check flags 1% and its misses are 75% real (it lets most hand-gesture misses through — the vision review covers those). The gate is now 50%; `scripts/pose-check-calibrate.mts` reruns the comparison on a labelled set.
- **Day and Story: pose from any photo.** The pose under a Day slot or a Story scene has _From a photo…_ (was _Use a photo…_): pick any photo of someone in the pose you want and the slot or scene is drawn in that pose (only the pose is used, not the person or clothes), with your photo shown beside the figure. A one-person still uses the largest person in the photo; a two-person still needs both people in frame and uses the two largest; a Story scene that names nobody else takes one or two people as the photo has them (never a third). When no person is found — or the photo has one person for a two-person still — it says so in plain words and the pose is left as it was.
- **Day: pose packs.** Day's plan area (desk and phone) has a _Pose pack_ picker that poses the whole Day from a theme — _Fitness_, _Dance_, _Portrait_, _Lounging_, _Street style_ or _Beach_: each slot gets the pack's next pose in order (cycling, with a different variant on the second time round). Packs are one-person poses with good live records (push-up, pull-up, foot up, lying on the side and taking a photo are left out); a two-person slot keeps its own pose, and a pose your stills keep missing is skipped. With _Fill empty beats_ on, a slot with no beat gets a matching beat and setting — a beat you wrote is never changed. _Clear poses_ puts every slot back to the pose from the beat (and takes out the beats the pack wrote). _Save as pack_ keeps the Day's slot poses — picked poses, photo poses and edits, with their camera and look — as one of _My packs_, synced with the server like My poses.
- **Day: Redo pose misses once.** A new switch beside _Auto-review stills_ (desk and phone, off by default). With it on and Auto-review off, each still that lands is read back with DWPose against its pose guide; when it missed the pose, that slot is queued once more with the pose spelled out — the same fix Auto-review's pose reroll sends (match the skeleton, the limbs that were off, and the pose in words). The card says _Redoing for the pose…_ and then _Redone for the pose_, and the pose-miss figure under the slot shows what was off. It happens once per still: the redo is never redone, even if it misses too (the status line says so), and a still you queue again yourself gets its own one redo. It waits while Day is queueing and while Face finish is still working on the still, only acts on stills that land after it is switched on, and leaves pose misses to Auto-review when that is on (Auto-review already rerolls them). It needs no vision model, only DWPose in ComfyUI.
- **Day and Outfit: a note on a plate that isn't standing.** When the look plate a still starts from — the active look's, or on Day the slot's own look — was read as seated, kneeling, crouching, lying, cut off at the feet or not full body, Day's plate (in Setup, desk and phone) and Outfit's plate (desk and phone) say so in one line: "Seated plate — poses come out better from a standing one. **Prepare plate →**", which opens the Cast page's Looks, where Prepare plate stands her up. The note reuses the stance the Cast page stored; a plate not read yet is read once with the same DWPose run. ✕ hides it for that plate in this browser; a new plate shows it again if it isn't standing either.
- **Fix: Isolate on white cut holes in the person.** Saving a look plate (and Outfit, Day, Story and phone plates) cut the subject out with a small local model that often dropped parts of the person: white blotches on a dark cape or dark jeans, a white top or pale skin on a white bed whited out, skin faded toward white. Isolation now uses ComfyUI's built-in background removal (BiRefNet) when it is installed, falls back to the local model otherwise, and repairs the mask from the photo's own colours — holes the colour of the clothes are filled, while real gaps (between arm and hip) stay open. It is still a cut-out, never a redraw: the person's pixels are copied from the photo unchanged. A plate that is already on white (a look plate used again by Day or Story) is kept as it is instead of being cut again, which made the holes bigger each time. Each cut-out also gets a name of its own in ComfyUI, so two photos both called "image.jpg" no longer share one cut-out. Plates saved before this keep their holes — save the look plate again from the original photo.
- **Pose editor: two people.** On Day slots and Story beats, _Edit joints_ can pose a partner too: _Add partner_ (standing beside the lead), _Mirrored partner_ (a flipped copy of the lead, facing them) or _Use the duo layout_ (both figures as the beat's two-person pose draws them). _Lead_ / _Partner_ tabs pick which figure the buttons act on, each figure is named on the canvas in its own colour and every joint of both can be dragged; _Swap sides_ moves the lead to the other side with both poses kept; _Remove partner_ goes back to one. On a two-person still the map draws both figures and the prompt puts the lead where the lead figure stands (left or right); on a still with no partner — and on Outfit try-ons — only the lead is used, and the partner stays with the pose. The engine rules are unchanged (Qwen-Image 2.1 still leaves two-person maps out); a custom pose's map file now says how many figures it actually draws, so a solo still's lead-only map is no longer treated as a duo map. _Save to My poses_ keeps both figures; their thumbnails show both, marked "2", and Outfit can now pick a two-person pose (its lead).
- **Day: a look per slot.** For a character with more than one look, Day's slot editor (desk and phone, under Setting and Beat) shows the looks as picture tiles. _Active look_ (the default) follows whichever look is active; picking another look makes that slot's still in it — its plate and face, its outfit (its kit, or the clothing photo and shoes kept on it in Outfit) and its dressed plate — without changing the active look. A slot keeps its look when the Day is saved or parked under the character. Slots left on _Active look_ are queued exactly as before.
- **Outfit: Keep saves the outfit to the look.** Keeping a try-on now records it on the Cast's active look as that look's outfit: a catalog kit becomes the look's outfit lock, and a try-on from your own clothing photo is kept with the photo, its description and the shoes. The look's tile on the Cast page (and in the Cast picker) shows what it wears — the kit's name, or the photo's description, shortened. Switching to that look later puts its outfit back in Outfit, Day and Story (the photo and shoes, or the kit with a photo from the previous look taken out); switching to a look with no kept outfit only takes out what the previous look put in. Un-keeping the try-on clears it from the look.
- **Stills remember their look; Gallery and Cast filter by look.** With a character picked in the Gallery's Cast filter, a _Look_ row shows one chip per look their stills were made in (with the look's name, plate thumbnail and count), plus _No look_ for stills from before looks were recorded; a chip narrows the grid to that look and is kept in the link (`/gallery?character=…&look=…`, phone Gallery too). The Cast page's _Film & media_ has the same Look chips, and _See all in Gallery_ keeps the pick. Also fixed: a face pass, upscale or clip made from a still now keeps that still's look instead of whichever look is active, and a still queued for one character no longer takes another character's active look.
- **Cast: What's next.** The top of a character's page has a short checklist of making a film with them — plate ready (and _prepared_ where the look records it), Appearance traits set, bible written, an outfit kept, Day stills rendered, a film cut, a Story started — each ticked or not, with a button to that step, and the first one not done marked _Next_. It folds to one line ("All 7 done") once everything is.
- **Cast: Cut episode — the Day, then the Story, as one film.** The Cast's _Film & media_ tab has an _Episode_ box: the character's Day stills and clips in slot order, followed by its Story scenes in reel order, with the same shot list as Day and Story's Cut film (leave a shot out, reorder, captions, holds) and the same cut options. _Cut episode_ encodes it like any other cut and saves it to the Gallery on this character, where it shows with the Cast's films. With titles on, it opens on the character's name ("Day, then Story"); the cut has no cards between the two parts.
- **Day: Continue as a story.** The Day reel has _Continue as a story_ (desk and phone) once a still is done. It opens Story for the same Cast set where the Day ended — the last finished slot's place, "later that night", with the Day's weather — with a tone and rating from the Day's mood and the Day's outfit (the locked one, else the last slot's kit; the Day's own clothing and shoe photos too). No scenes are written; you roll the first one.
- **Cast: Prepare plate — stand her up, base layer, white, in one edit.** A look plate of her sitting on a sofa, kneeling or lying down was hard to pose from: Outfit, Day and Story kept sitting her down. The Cast page now reads each plate's stance once (the same DWPose read the plate check makes) and, when she isn't standing full body, says so under the plate ("Seated — Day and Outfit pose a standing, full-body plate more easily. Prepare plate stands her up."). **Prepare plate** replaces _Remove clothing_: one Edit 2511 edit with the plate as the only image, with three steps ticked by default — _Stand upright_ (facing the camera, relaxed arms, head to feet), _Base layer clothing_ (the plain beige bra and briefs Remove clothing gave, barefoot; a man gets grey boxer briefs and a white tank top) and _White background_. Untick _Base layer clothing_ to keep her outfit and shoes, or _White background_ to keep the scene. Nothing happens on its own, and **Undo** puts the previous plate back. After the edit the new face is compared with the old one; below the usual still bar the plate is kept but the page says "The face may have drifted — Undo to keep the original." Live on Edit 2511 Lightning-8 (lying, kneeling and seated Day stills): all three steps landed 8 of 8 (standing, base layer, clean white, barefoot), and with the outfit kept she stood on white in the same dress and shoes 8 of 8. The stance read was right on 15 of 15 pictures (the three stills as not standing; six of their edits and six Cast plates as standing).
- **Qwen-Image 2.1 Pruna: Best lying stills use the full sampler.** On the 8-step engine a one-person lying or reclining still sometimes melted her body or drew a second copy of her; the full 30-step pass rendered the same stills cleanly. With the queue quality at _Best_, those stills now render with the full pass (about twice as long). On Good and Fast they keep the 8-step speed, and two-person stills are not affected.
- **Fix: Story's writer guessed he or she from the bible's look.** A bible whose look never said "man" got "she" in scene cards and stills, and a woman's look mentioning "his boyfriend" got "he". Story, phone Story and Rewrite bible now send the Cast's Sex trait (and description) with each write, and it decides the pronouns and the built-in scenes; the look is only read when no Sex is picked.
- **Fix: a man appeared in solo intimate scenes.** With People set to Mixed, Day treated every intimate still as a couple, so a solo scene ("alone … masturbating, Cast alone") was also told to "invent two bodies … one distinct partner" — and a man appeared in it. A scene that says it is solo is now solo; scenes with a partner are unchanged. A man alone is no longer described with "his breast".
- **Fix: Day lying stills came out sitting up or undressed.** On Qwen-Image 2.1, Everyday beats like "lying on her back on a picnic blanket" were drawn sitting, and with a dressed plate that had no outfit name she was often drawn nude (no right still in 9 tries). Lying beats now describe the whole body lying flat on the surface ("not sitting"), the dressed plate is no longer called "standing" on a lying still, a dressed plate with no name still gets a line saying she is fully clothed in that outfit. The lying wording also applies on Rapid and Edit 2511, which share these prompts.
- **Cast: one Looks strip — several look plates, swapped from tiles.** A character can keep more than one look (studio, beach, short hair…), and the Cast page's Overview shows them all in one _Looks_ strip: every look is a picture tile of its own plate, with its name and its locked outfit under it — tap one and it is the look Outfit, Day and Story start from (the Cast picker's _Look_ row shows the same tiles and switches it too). The active look shows its plate with the usual actions (replace, remove clothing + undo, choose from Gallery), can be renamed, and can be removed (it asks first; the last one stays). **New look** makes a copy of the active look — its plate, as a file of its own, and its outfit lock — to change from there; a look with no plate of its own shows an _Add plate_ box instead of borrowing another look's picture, and its _Add plate_ uploads into that look. Looks saved unnamed (old ones were all called "New look") read as _Look 1_, _Look 2_… The old text list of looks (_Use_ / _Drop_ / _Save current as look_) is gone. Each look's face lock and wardrobe lock come with it, while the Appearance traits stay the character's, and each plate keeps its own dressed plates, so switching back reuses them instead of dressing her again. Also fixed: every plate of a character was stored in one file, so a second plate would have replaced the first one's picture; and Story's photo now follows a new or switched plate when it was showing the old one.
- **Cast: Picture this bible.** The Bible tab can render one full-body still of the character as the bible describes them: the face from the Cast's picture, the body from Appearance, and the clothes and props from the bible's look (below the adult ratings they stay fully dressed). The picture shows on the Bible tab (click it to open it full size), stays there when you come back, and lands in the gallery with the character's other stills. A Cast with no picture is asked to add a look plate first.
- **Prompt check, extended.** Day's finished prompt is now built by code a test can run, and a sweep builds it for every planner beat on all three Day engines across the ways a still can be put together (56,000 prompts). It found and fixed: a clothing photo that is dropped on a face-crop still was still named ("the outfit from the second image" — which was then the pose map); the long brief named a third image with no pose map attached; a two-person Vacation brief took the outfit from the partner's face picture. The queue-time check now repairs what it safely can (shoes ordered on a barefoot or swimming scene, "one woman alone" on a two-person still, a line that appears twice) instead of only warning, and it also runs on Outfit try-ons.
- **Story: edit a scene, start over with a new bible, see the pose before you pick.** _Edit scene_ on a scene in the reel changes its text and offers _Write and queue again_ (the earlier still stays as a take). _Start the story over_ asks in the page whether to keep the character's bible or have a new one written for the same lead. Each of the four offered scene cards shows a small figure of the pose its still would be drawn in.
- **Story: built-in adult scenes follow Solo / Duo.** With no language model connected, Solo was offered partner scenes and Duo a solo one. The built-in set now has solo openings, scenes and endings, and four cards for each setting.
- **Pose editor.** The Cast's picture can be shown faintly behind the figure; a dashed outline shows the pose you started from; a _Head_ row turns the head (straight, left, right, up, down). Composed Story poses now cover lying figures.
- **Cast: Appearance traits, separate from the Story bible.** A character's Bible tab now starts with _Appearance_: sex, ethnicity, age, height and body type, as picked when the Cast was made, editable. They alone make the physical description Day, Look and Outfit use; on a Cast with a picture, a trait left unset is the picture's to show. The bible is Story's: saving it no longer overwrites the description (its look — clothes, mood, story details — used to end up in Day prompts). Casts whose description was made up or copied from the bible say so, with the traits to fix it. Day and Story take "he" or "she" from the Sex trait. Hair colour, length and style are traits too ("shoulder-length wavy auburn hair").
- **Bible: personality is a character sketch.** The bible's personality described a little scene ("she hums lullabies to strangers who ask for directions…"); it now describes the person — temperament, what they care about, habits, how they talk.
- **Fix: Rewrite bible came out adult-leaning.** A character with no Part was sent to the bible writer as "an unexpected character with a secret inner life", and the writer dressed it in corsets, bodices and thigh-high boots even at PG-13 (4 of 4). Without a Part it is now an original character built from its name and notes, and below the adult ratings the look is everyday clothes unless the Part calls for a costume (6 of 6 in testing).
- **Outfit's clothing and shoes reach Day and Story.** A clothing photo and shoes picked in Outfit stayed in Outfit: Day dressed her from an auto kit, barefoot or in old shoes, and Story never saw them. They now go to Day and Story whenever you change them in Outfit (a choice you make later in Day still stands until Outfit changes again), and Keep no longer seeds Day with a placeholder that isn't a kit.
- **Outfit: shoes are worn, not set beside her.** With shoes pictured under the clothing, try-ons drew the pair on the floor next to a barefoot model; they no longer do, try-ons with picked shoes are framed head to feet, and a man's try-on says "his" shoes. On Edit 2511 a custom pose left the feet bare (the pose figure wins over the shoes, 0 of 12), so a posed try-on with picked shoes is now followed by a short shoe pass — the finished try-on and the shoe picture, no pose map, "change nothing else" — whose result takes the try-on's place in Compare (shoes on 4 of 4 live, pose and dress unchanged). Outfit shows "Putting the shoes on…" meanwhile, and keeps the try-on as it came if the pass fails.
- **Outfit: Front and back.** Each try-on is now followed by a back view of it: a second short edit of the finished try-on (after its shoe pass, when it has one) — the same person, outfit and shoes seen from directly behind, head to feet (asked for in the try-on prompt the two panels never came; this way the back with the dress and heels came 4 of 4 on Edit 2511). The Compare card shows the front and the back side by side; either opens large. Keep, the review and the dressed plate Day and Story start from always use the front. Outfit says "Turning her around…" (him for a man) meanwhile, and keeps the card front only, said once, if the back view fails. A _Front and back_ switch beside _Auto-review try-ons_ turns it off. Also fixed: a landed try-on could be picked up again from the saved settings and queue its shoe pass twice, and the shoe pass went out with the strong edit opener ("…even if lighting, wardrobe, or background must change") — it and the back view now use the balanced one ("Edit Image 1: …").
- **Cast: Story rating on the Bible tab.** The bible and the character's Story are written at the Cast's rating, which a Story set to Explicit left adult with nothing on the Cast page to show it. The Bible tab shows the rating and lets you change it. Rewrite bible also uses the Appearance traits, so the bible's look agrees with who the person is.
- **Characters: New character.** A _New character_ button on the Characters page opens Film's create form.
- **Characters: Start a film says who it's with.** _Start a film_ and _New character_ on the Characters page went to the same place once no character was active. _Start a film_ now names the character it starts with ("Start a film with Nora" — the active one, or the most recently changed) and opens Film with them; each roster card has its own _Start a film_ too. _New character_ opens Film's create form with the name field ready to type in.
- **Day: redo one still with the same seed.** Change a beat or the outfit, then _Redo · same seed_ under the slot's fields: the still is rendered again with the seed of the take you have, so the difference is your change, not luck. The old and new takes show side by side until you pick one (_Keep the old take_ puts it back).
- **Cast files: export and import a character.** _Export Cast file_ (a character's page → More) saves one file with the character, its picture, looks, bible, Part, story and Day plan; _Import a Cast file_ on the Characters page adds it to another install (or restores a backup). An import never replaces a character that is already there: it is added as "Name (imported)". Stills stay in the gallery they were made in.
- **Cast: Describe from photo.** The Cast's Bible tab can describe the look from the Cast's own picture (vision model). Casts made from a photo before this release were given a made-up description (age, hair, skin all rolled at random); the Bible tab points this out and offers the fix. Editing a Cast's description now carries the Story bible's look along with it (it kept the old one).
- **Fix: a Day partner in the lead's shoes.** On two-person stills the partner is now given a named pair unlike the lead's (white sneakers on the lead → brown leather shoes on the partner), and every still with a partner says whose shoes are whose (one in four didn't). Live, two men on Day: partner in his own shoes 4/4 (was 3/4).
- **Sync status.** Settings → Server storage says when this browser last synced ("Synced 2 min ago"), when changes are waiting, and when a push failed and for what. A failed push is retried every minute instead of waiting for your next edit. When you switch away from the app or tab, waiting changes are sent right away (an edit made in the last few seconds before switching away never reached the server); Cast and settings changes go before gallery and history. A tab closed outright with a large library can still miss the last few seconds.
- **Fix: phone Story stuck on "No Cast lead".** If the Cast list loaded a moment after the page, the page never noticed and _Roll four scenes_ stayed disabled.
- **Fix: a restored Story** keeps each scene's continuity brief, pose and face checks and the picked take (they were dropped when a saved story was loaded).
- **Fix: Story's pose preview** follows the content rating, like the still does.
- **Day:** ten couple scenes now state their posture (they were drawn in a default stance); an Outfit try-on with a custom pose and no clothing picture calls the pose map by the right image number; an adult mood with Intimate off is treated as Everyday when deciding whether the clothing picture is dropped.
- **Phone Outfit** shows the prompt the last try-on was sent with.
- **Story with a man as the lead.** The fixed lines Story adds to a still ("she wears exactly the outfit…", "One woman alone") and the built-in scenes are worded for him.
- **Fix: empty navigation after a failed or rate-limited session check.** One dropped or "too many requests" answer at page load left the app with no tabs or menu until a reload. It is now tried again, and a session that had loaded is kept. (This was also behind three browser tests that failed now and then.)
- **Phone Story** remembers the scenes you did not pick (they could be offered again on the next roll) and applies the adult switch to the rating, as desk does.
- **Fix: sexual wording spliced into a clean Story scene.** A rule that turns euphemisms into plain words for adult stills treated "joined" as one ("the stranger's joined hands" became "…penetrating in sex hands"), and the still was then queued as an adult one — outfit line dropped, extra people drawn. The rule now needs sexual context, clean stories skip the rewriter, and a new sweep runs every clean Day scene and a list of ordinary sentences through it.
- **Fix: shoes kept on a barefoot scene.** A dressed plate's outfit line said "the outfit and the shoes she has on" even when the scene was barefoot on the sand or walking barefoot to bed (Day on Edit 2511, and Story when the writer added bare feet). Day's line now leaves the shoes out on those scenes, and the prompt check repairs the same clash anywhere else.
- **Story: People → Solo draws one person.** On an adult story set to Solo, the pose map, the scene-card figure and the beat preview draw her alone even when the scene names an act (the act layouts only have two-person drawings). Afterglow, undressing and "leaving after sex" scenes are one person unless someone else is named.
- **Story: a person named in the scene is drawn.** "The barista hands him a pastry", "a man in a velvet vest offers her a seat": a second person named by a plain noun now gets a two-person pose map (about one recorded writer scene in ten was drawn alone).
- **Story: two-person scenes on Rapid AIO keep to two people.** Clean (non-adult) two-person stills now use Day's short couple recipe instead of the long brief; in a replay of three such stills the long brief drew an extra person 2 times in 6, the short recipe never.
- **Fix: a man lead's two-person Day stills worded for a woman.** The everyday couple recipe (already written for him) was re-worded, giving "A woman and her friend"; the shoe line said "on her feet she wears". On two-person stills the shoe line now says whose shoes they are — the partner was drawn in the lead's sneakers.
- **Day with a Cast partner on Rapid AIO draws the two of you.** Clothed two-person stills with a partner picked now use the short couple recipe; replayed live, the long brief drew a stranger or a third person instead of the partner, the recipe drew both faces right. A friends scene stays friends (a same-sex partner was called "his boyfriend", and the two were drawn holding hands).
- **A Cast made from a photo describes only what you picked.** Traits left on Random used to be rolled into a whole invented description ("a White man in his forties … a ginger beard") that the photo then contradicted in every prompt; now they are left out.
- **Fix: a scene you type for a man lead came out as "she".** Day's own scenes are written for a woman and reworded for a man; a scene you typed yourself ("he fixes his bike") was reworded too and reached the prompt as "she fixes her bike". Your own words now reach the prompt as typed. A beat you typed is marked _Your words_ beside the field, with _Use Day's scene_ to put Day's beat back.
- **Fix: a man lead's Day partner described as the wrong sex.** Day's rewording for a man lead also reworded the Cast partner's own description ("a man with short curly hair" became "a woman…"). The partner's description is now kept as written; the prompt sweep covers it, with two-men and two-women pairs added.
- **Fix: a new lead rendered with the previous lead's face.** Switching the active Cast kept the previous Cast's face lock when the new one had none, so her Day was rendered with his face. Switching now clears the old lock.
- **Fix: saved stories stayed on one browser.** Story's library (each Cast's story, set aside when you switch Cast) was never saved to the server, so another device or a fresh browser had only the story currently open. It is synced now, story by story (the newest copy of each wins); so is the library of poses learned from your kept stills.
- **Each Cast keeps its own Day.** Switching Cast used to throw away the current Day (plan and stills; they stayed only in the Gallery). The Day is now set aside under its Cast and comes back when you switch back (the last six Casts are kept).
- **Outfit keeps your try-ons.** The try-ons in Compare (and one still rendering) were held only in the open page: a reload, or opening Outfit on another device, emptied Compare. They are saved now, and cleared when you switch Cast.
- **Outfit spots a try-on that didn't change.** Now and then the model ignores the clothing and returns the plate as it was (one seed in four on Qwen-Image 2.1, live). The try-on card now says "the outfit didn't change — try again", without needing Auto-review's face or vision checks.
- **Clearer error with no workflow set up.** Instead of ComfyUI's "Prompt has no outputs", the queue says to run Heal & ready in Settings → ComfyUI.
- **Fix: opening Story, Day or Outfit cleared the face lock.** Each re-bound the active Cast as if it were a new one, dropping the face lock, its strength and a locked kit on every visit (also saving a look, or tapping the Cast already picked). A switch to another Cast now clears the old Cast's lock, look, wardrobe and location locks; staying on the same Cast keeps them.
- **Fix: upscale models not found on current ComfyUI.** ComfyUI now lists dropdown choices as `["COMBO", { options }]`; the app read only the older form, saw no upscale models, and cleared the upscale model settings as "not installed" (also the save node's format list). All forms are read now.
- **Fix: opening Day on another browser or phone erased the Day's stills.** Day cleared its stills when the active Cast changed — and on a fresh browser the Cast "changes" from none to the real lead when the server copy arrives, so the stills just received were cleared and the empty list saved back. Day now clears only stills that belong to another Cast. Changes also reach the server within 20 seconds while a render keeps the page busy (before, nothing was saved until the page went quiet).
- **Fix: a Cast made on Film was replaced when its Story was saved.** Saving the Story turned the Cast into a copy with a new id, and the original record (its looks with it) was dropped. Saving now updates the Cast in place; an existing copy is folded back, and an old reference finds the copy.
- **Fix: Story continued the previous lead.** On a fresh browser or a phone, Story could bind before the active Cast arrived from the server, and saving the story then switched the active Cast back to the old lead. Story now follows the active Cast whenever it changes, and a new lead never inherits another lead's bible or picture (the old story is kept in the library).
- **Prompt check on the card.** Day slot cards and Story scene cards show what the queue-time check fixed or could not fix ("Prompt check: fixed 1", "1 problem"); open it to see the details.
- **Pose editor: Fit to her picture.** With the picture shown behind the figure, one tap sizes and moves the figure to stand over her (undo-able).
- **Dressed plate after an outfit change.** A new clothing or plate photo with the same file name, or an edited clothing description, no longer reuses the plate dressed for the old outfit; the status line says why a new plate is being dressed ("Outfit changed — dressing … again").
- **Phone Story matches desk** for clips-only mode (no still is written), remembered scenes, and take back; on desk and phone a scene taken back or a story started over while a still was being written no longer comes back.
- **Story: the four scene cards are checked before you pick.** A card that calls the lead "they" is reworded ("they lower their cup" → "she lowers her cup"); a card that names a partner in a Solo story, or has sexual wording on a clean one, sends the writer back once, and a card still wrong after that is replaced by a built-in scene.
- **Story bible for a photo story leaves the face to the photo.** The writer cannot see the photo, and the face, hair and body it invented ("heavyset, hair tied back") fought the photo in every still; it now writes clothes, colors and props only.
- **Story writer: one pronoun for the lead.** The local model liked "they / their" for a lead with an unusual name, and image models read that as more people. The writer is told to use "she" (or "he").
- **Pose editor:** the figure has eyes, and a head turned to the side is drawn in profile, so the _Head_ row shows what it did.
- **Day:** a "spooning" scene planned for one person draws her lying down, not a pair next to "one woman alone".

## [v2.2.0] - 2026-10-02

- **Footwear.** Outfit, Day and Story have a Footwear picker under Clothing: 36 kits with packshots (sneakers, heels, boots, flats, sandals, at home), your own shoes from a worn photo (the shoes are read and cut out) or a packshot, or your own words — plus Auto and Barefoot. The shoes are named on every clothed still, and on Qwen Edit 2511 they are also shown to the model beside the clothing. A shoe photo can be **saved for later** and re-picked from **Saved shoes** (kept across sessions and synced, like saved clothing).
- **Pose editor.** A large editor with a figure you can read: a mannequin with a torso and tapered limbs, each limb in its own colour, and depth you can see. Drag a hand or foot and the elbow or knee follows; a limb pulled past its reach makes the body lean. Turn, tilt and spin the figure in 3D by dragging, bend it at the waist, Undo / Redo, Mirror. Start from Stand / Sit / Kneel / Lie down / Walk or from any of Day's named poses, and save your own under **My poses**.
- **Custom pose on Outfit.** Try-ons can keep the plate's stance, use a **Custom pose** from the editor, or take the pose **From a photo**. The prompt opens with the pose in words — bends, squats, back views, a kick — because the models follow the words over the pose map; a Day pose says its own name and cue. A pose that reaches to the edge of the map (arms out, arms overhead, a wide kick) gets a wider frame, so limbs are no longer cropped or bent to fit.
- **Day: more moods and people.** Five new moods on Everyday (Date night, Night out, Lazy Sunday, Photoshoot, Cosplay), one **People** control (Solo / Mixed / Duo), a Cast **partner** who plays the second person with their own face, same-sex duos, a man as the Cast lead, the same stranger all day, an outfit arc, weather, and Vacation couple scenes.
- **Qwen-Image 2.1.** Three engines on the Qwen-Edit graphs: the full sampler, **Fun-Acc (4-step)** and **Pruna (8-step)**, rendering at about 1.6 MP in 20–65 s a still. It holds the Cast's face closest of any engine. One-person Day stills pose from the words (the pose map made stiff, malformed figures); a pose you draw yourself is still followed exactly. Clothed two-person stills render on Rapid AIO when it is installed (2.1 fused the pair), and two-person penetration stills on Rapid AIO NSFW. One-person Everyday stills showed their beat on 40 of 41 poses in the sweep.
- **LTX-2.5 (fast)** clip engine for Animate; two-person adult clips stay on WAN, and a note says which engine a clip will use.
- **Day on Qwen Edit 2511.** Every still uses short recipes instead of the long brief, led by the scene and the outfit — poses hold and the outfit is worn (Everyday 6/6, was 0/6 on the same seeds). Adult nude stills render on Rapid AIO NSFW when it is installed. In the sweep of every Day pose it showed the beat on 40 of 41 one-person poses, 9 of 9 two-person and 28 of 30 Sport; the Play guide has a table for choosing between the three Day engines.
- **Rapid AIO Everyday shows the action.** Solo Everyday stills on Rapid use the short recipe too (face crop + clothing photo path): walking, running, cooking, reading, the camera and the laptop render instead of a standing portrait — 40 and 41 of 41 poses showed their beat on two seeds in a sweep of every Day pose, against about 15 with the long brief. Recipes also say the gesture (a wave, a jump in mid-air, arms raised), which the short form used to leave to the pose map. Likeness on action shots scores a little lower than on the old portraits; Face finish restores it.
- **Pose system per model.** Each model family has its own pose profile (how the pose map is delivered, what it is told), instead of one set of rules guessed from model names.
- **Engine panel.** A header chip opens it; it docks beside the page on wide screens and is a bottom sheet on phones. The model picker lists installed models first with recent and starred, grouped by job; there is one quality control (Good / Best), with aspect and LoRAs up top.
- **Clothing picker.** Outfit, Day and Story share one Clothing tool: an outfit kit or your own photo, the same "now wearing" card and 3:4 tiles, saved photos with Browse, and Rescan. A Cast look plate gains **Remove clothing**.
- **Gallery.** Runs group a session's stills, the card menu is short, four stat chips replace the stats block, the lightbox is slimmer, and Browse / Manage separate looking from housekeeping. On phones the filters fold behind a Filters toggle.
- **LoRAs and models.** LoRA family is read from the file, with clean-up, saved stacks, **Check on Cast**, a default strength cap and trigger opt-in. The Models manager shows what is on disk, what you use, and deletes what you don't. **Get what this needs** downloads a job's missing files in one go.
- **Workflow library.** Kind checks, a map table, automatic health checks that test workflows the way the queue builds them, trustworthy "unused" flags and deletes you can undo.
- **Face and review.** Opt-in **Face finish** (works on every engine with the best installed finisher) and **Face boost** for Day; Auto-review measures headcount, probes two-person stills for fused bodies and extra limbs, and scores the pose on Outfit try-ons. Stills reroll below a 0.4 face match.
- **Sharper Rapid stills.** Cast-plate stills render on a 3:4 portrait canvas at 960×1280 (fewer skin specks); Day's pose map is drawn to the still's shape.
- **Day stills, many fixes from live sweeps.** Sport leads with the venue and the action, with footwear and swimwear that fit the sport; Everyday wears the catalog kit and gains climbing, foot-up and standing classes; Suggestive and Vacation use compact recipes on Rapid; two-person stills keep the partner; two-women and two-men pairings were tested and reworded.
- **Clips.** Day clips play in their slot and the reel opens the lightbox; Intimate / Raunchy Animate uses a fixed clip prompt with a locked camera and the pose held.
- **Settings.** Quality that applies everywhere, one order, fewer duplicate sections; prompt quality has one control with automatic GPU match; the ComfyUI connection has model-aware defaults and clearer overrides.
- **Phone and desk polish.** Ten UI passes: Film-first navigation, calmer headers and first run, menus that clear the Film tabs, readable status badges, dark-theme contrast that meets WCAG AA, accessible controls, and an idle job pill that no longer covers buttons.
- **Fix: gallery sync stopped at 10 MB.** Saves larger than 10 MB were cut off by the proxy's body limit and failed, so the server copy of a large gallery stopped updating. The limit is now 80 MB.
- **Fix: storage sync could wipe data.** A fresh browser, an early save or a failed pull no longer overwrites the Cast or settings on the server, and page loads stop moving ~25 MB.
- **Two-person stills keep her outfit.** With your own clothing photo, the lead's outfit is now named on two-person stills (the partner's face uses the clothing image's slot, and she used to fall back to a plain top). With Qwen-Image 2.1 picked, clothed two-person stills render on Rapid AIO — 2.1 fused the pair.
- **Fix: companion beats drawn solo.** _Piggyback ride on a friend's back_, _high-fiving a friend_, _head resting on a friend's shoulder_ and _across a table from a friend_ were planned as one person even with Duo on; they are two-person stills now.
- **Fix: Sport push-ups.** The push-up beats say _on the mat, hands and toes on the floor_; Rapid AIO used to stand her at the squat rack with a barbell (0 of 4, now 6 of 6; 6 of 6 on Qwen-Image 2.1).
- **Fix: engine hand-offs in a fresh session.** Edit 2511's adult hand-off to Rapid AIO NSFW relied on a list of installed models that was only loaded once something else had asked for it; before that the still silently stayed on the picked engine. Day now loads the list itself.
- **Fix: Day pose map shape.** With no stored plate URL, the pose map could be drawn square for a portrait still.
- **Dress plate.** With clothing or shoes picked, the Cast is dressed once — the outfit and shoes on the look plate, about a minute — and every clothed still then starts from that plate instead of being dressed again in each still. Day and Story both use it and share one plate per Cast plate + clothing + shoes; keeping a try-on in **Outfit** stores that try-on as the plate, so Day and Story do not render their own. The page says so while it renders (_Dressing … first_), shows the plate afterwards (click it for a large view) with **Dress her again**, and reuses it across sessions until the plate, clothing, shoes or engine changes. On Edit 2511 the dressed plate is the still's starting image: live, 8 of 8 Vacation stills wore the exact dress and the sneakers with the pose held, Everyday's crouch / kneel / lying poses held, and with a Cast partner the lead wears the exact dress (it used to be described in words, because the partner's face takes the clothing image's slot). On Rapid AIO and Qwen-Image 2.1, which identify her from a face crop, the dressed plate takes the clothing image's place instead: all 8 hard Everyday poses held on Rapid with the exact dress and the sneakers in every still, and the likeness moved closer (0.58 → 0.46). Not used on Intimate / Raunchy or adult-rated stories, Sport, or when nothing is picked.
- **Face finish on two-person stills.** It used to skip any still with two people. It now finds which face is the lead's (by comparing each with the Cast face), re-renders only that one, and keeps the result only when it measurably brings her closer — the partner's face is never touched. On 8 Edit 2511 Vacation couple stills the lead's face match went from 0.56 to 0.48 (lower is closer; one-person stills on that engine are about 0.47), applied on 6 and left alone on 2. Needs the ComfyUI FaceAnalysis nodes.
- **Per-tool scan fixes (Film side and phone).**
- Phone: the tab bar's _More_ menu was never drawn (Queue, Gallery and Report a bug were unreachable from it); Story said "no plate" for a Cast that has one; the pose joint editor's figure is large enough to drag; tapping a Gallery still brings its actions into view; a failed job with a long error no longer collapses into a one-word column; keyboard tips are hidden on touch screens.
- Film progress: the header, the step strip and the Steps list now name the same step.
- _Update look_ renames the look — it used to rename the character (and could replace another Cast with that name).
- Outfit: a drawn pose survives switching to _As the plate_ and back.
- Queue and dashboard: jobs you cancelled are no longer counted as failures or retried by _Retry failed_; cards and rows show the beat instead of the internal edit instruction; "Max" wording now says "Best", matching the Engine panel.
- Profile: no hydration error or "Sign-in is disabled" flash on load; Ambient / Density show the real values and are full-size controls.
- Cast: the plate check runs once per plate, not on every page load; the Keepers filter has its own empty state.
- Vacation water scenes (swim, pool, robe, beach towel) keep their own clothes and do not get the picked shoes.
- Smaller: "Go to Go to Day instead instead", nested section arrows, Story's clipped photo button, the first-film checklist, plain-language stats and labels.
- **Story: poses that match the scene, and new ones made on the fly.** The scene writer's pose is now checked against the scene's own words: a named pose the words give no support for is dropped (a local model named "hands on hips" for a lantern held overhead), a pose that contradicts a stated posture gives way to the words, and a two-person pose is not drawn for one person. For a pose that is none of the named ones, the writer now describes each limb from a short list of directions and the app builds the skeleton from that with fixed bone lengths, so it is always a valid body — no extra render. Named poses still win when the words name one (a raised camera is the photographing pose).
- **Fix: Story retries keep the scene's pose.** A retry read the stored still prompt for the pose as well, and its realism line ("…live-action photograph") was read as the _photographing_ pose — most retries redrew the still holding a camera, and the Setting in the prompt could change the pose too. The pose now comes from the scene alone, the same on every take. Also: a scene that quotes the previous scene's title no longer takes its pose from the quote; a title is not read as a pose when the scene describes one; a dance or fight no longer adds a second person to a one-person SFW scene; "two consenting adults" counts as two; and the built-in _Oral interruption_ scene can be written without a language model. A sweep test walks every built-in Story scene on all three engines.
- **Story: write your own scene, take one back.** Under the four scene cards, _Or write what happens next_ plays a scene you type (and at the end, your own ending). _Take back the last scene_ removes just the last scene so you can pick a different one; its still stays in the Gallery. Desk and phone.
- **Story: start over mid-story.** _Start the story over_ is offered as soon as the story has a scene (it only appeared once the story had ended), and Story settings now say that changes apply from the next scene, with the same button to use them from the first. Desk and phone.
- **Pose editor: quicker to use.** _Quick positions_ set the arms (at sides, on hips, crossed, out, up, behind head, wave) and legs (together, apart, wide, crossed, knee up) in one tap, for both sides or one; _Copy a side_ mirrors an arm or leg you posed by hand onto the other. Day's named poses are picked from small drawn figures instead of a list of names. A _How to pose_ list spells out every gesture, and joints have larger touch targets on phones.
- **Prompt check before a render.** Day and Story now check each still's prompt for contradictions when you queue it and raise a notice (the still is queued either way): a one-person still that describes two people, a two-person still that says she is alone, shoes ordered on a barefoot or swimming scene, an image the prompt refers to that is not attached, repeated or empty lines, unfilled placeholders. A sweep test walks every planner beat on all three Day engines with the same rules, without rendering.
- **Fix: "dancing with herself" and wrong poses on Edit 2511.** On Edit 2511 the pose was read from text that included the app's own general instruction ("…reclining, dancing, climbing, or waving as written"), so lying and sitting beats were drawn — and described — as a dance; and a one-person recipe used the two-person wording for _dance_, _toast_, _high five_ and _selfie_. Both fixed. This was also the cause of duos appearing on a Solo Suggestive day.
- **Fix: two-person Vacation / Suggestive stills** no longer get the solo steering ("one woman alone", "second person" in the negatives), and a two-image still no longer calls its pose map "Image 3".
- **Fix: feet left in the shoes on a worn shoe photo.** The queue step appended "smooth natural skin texture… clean unmarked skin" to the shoes-only extraction; sandals and strappy heels came back with the feet in them (4 of 6). Product shots with nobody in them get no skin wording now (0 of 40 in testing). The clothing-only extraction is covered by the same rule.
- **Footwear: Browse.** The footwear picker has the clothing picker's Browse dialog — every catalog pair, searchable — and another for your saved shoes.
- **Phone: desk features that were missing.** Cut options (vertical, crossfade, titles, length, music) on phone Day and Story; Story settings (tone, content rating, setting) on phone Story; _Isolate on white_ and notes on phone Outfit. The floating job pill is a small count badge on phones until tapped.
- **Queue: Day and Outfit jobs are labelled as such** (they were listed as "Image → Prompt" once a still left the current Day plan).
- **Smaller:** unpadded form fields across Settings; _Reformat for …_ is only offered when that model is installed; the workflow preview no longer repeats one change line; Settings → Data shows option names ("Good") instead of ids ("final"); usage panels say whose calls they count; barefoot beats now include "shoes kicked off" and feet in the water.
- **Per-tool scan fixes (Studio side).**
- Generate: _Scene setup_ works again — _Distinct individuals_, _Negative / Preserve_ and the variation controls threw when clicked and the wildness label read "NaN". The line under the result no longer repeats the limit and length, and the "Paste into Load Checkpoint" hint is gone. The wildness slider keeps its width on phones.
- Workflow editor: _Dry-run_ no longer saves over the selected library workflow.
- Settings: _Test LLM connection_ is usable when the LLM tab is opened directly; the Advanced tab's local gallery count no longer shows 0 before the gallery loads; "Semantic search active" is only shown when an embed model really answered; empty model-file views say so.
- Image → Prompt: a clear "needs a vision model" message when no language model is reachable (was a bare server error).
- ControlNet: the chosen conditioning mode is highlighted; the readiness line no longer says "No workflow selected yet" on a set-up that is ready.
- Day: after switching Cast and back, the plate was isolated again on every page load. Fixed.
- Phone Cast page shows the active Cast's plate instead of "No plate yet".
- Wording: the old "Send to ComfyUI" button name is replaced by "Queue" everywhere.
- **Dress plate fixes from review.** The dressed plate is now placed per still: a still that starts from a face crop takes it as the clothing image, one that starts from the full plate starts from the dressed plate (Rapid's full-plate Vacation stills were still starting from the undressed plate; plain Edit 2511's face-crop stills carried it nowhere). Scenes that bring their own clothes (a pool's swimsuit) or are about bare feet skip it. A plate job stuck in a busy queue no longer blocks every following still or gets queued again. An Outfit Keep is stored under what it was rendered with, not the current settings. The preview and _Dress her again_ follow the current Cast, clothing and shoes. Story retries no longer repeat stale outfit / shoe lines.
- **Face finish, two people:** always one face (hers), and the re-check compares her side, not whichever face ended up closest.
- **Fix: re-tapping a selected Cast / look / partner tile** no longer re-applies it (it reset the partner's face and discarded unsaved Cast changes).
- **Fix: saved shoes and dressed plates** are not wiped by an empty copy from the server.
- **Fix: Workflow editor hydration error** (React #418 on every load) — the workflow list is read after mount.
- **Fix: model inventory rate-limited.** Every panel on a page asked ComfyUI for its model list on mount (7 requests on a Day load) and a few page changes ran into HTTP 429; they now share one request.
- **Small fixes from the tool scan.** Animate's readiness line says the system workflow is used instead of "no workflow selected", and no longer offers _Reformat for FLUX.2 Klein_ on a clip prompt; the Film step strip rings the page you are on; Topics' batch select is no longer 960 px wide and its template no longer writes "in a a …"; Refine says how to turn a language model on; more 32 px tap targets on phones (Fantasy / Pet filter chips, Gallery card buttons and tags, the Dashboard checklist).
- **Fix: stills rendered from the wrong plate.** Day uploaded its starting plate and face crop under one fixed filename, so a second plate — another outfit's, or another browser session on the same ComfyUI — replaced the file while earlier stills that named it were still waiting in the queue. Each plate now has its own filename.
- **Fix: saved shoes did not sync.** Saving or removing a shoe photo did not schedule a server push and could be undone by the next pull; it now syncs like saved clothing.
- **Fix: Vacation lost the chosen dress.** About 30 of the 110 Vacation scenes mention _a sundress_ or _dress_ in passing, and the still was told "she wears a sundress" instead of the outfit you picked. A picked outfit (kit or clothing photo) now wins; only clothes the scene needs — swimsuit, robe, sleepwear — override it.
- **Cast and looks, picked by picture.** The Character and Look dropdowns (Look, Outfit, Day, Film and the Engine panel) are rows of picture tiles, like Day's partner.
- **Fix: see-through menus.** The Gallery's Group menu (and other small menus) showed the page through it.
- **Day partner, picked by face.** The Partner dropdown is a row of picture tiles: _Someone new_, _Same woman_ / _Same man_ (the same stranger all day), then each Cast member with their look plate. The chosen one stays in view, and Cast members now appear as soon as the Cast loads (the list was read once and could come up without them).
- **Fix: job status lagging with several jobs queued.** Every waiting job polled its status every 2 s, so a queued 8-still Day made about 240 status requests a minute against a limit of 120, and the surplus was refused. Polls now spread out as more jobs wait.
- **Fix: explicit words in non-explicit text.** The euphemism clean-up rewrote everyday words — a PG-13 Story card read "the vagina mess of …" (from "the private mess of …"), and phrases like "the entrance of the hotel" or "her center of gravity" were rewritten the same way. It now only runs on text that is unmistakably sexual (everyday words like _climax_, _thrust_ or _soaked_ no longer count).
- **Phone: the job pill stays out of the way.** The collapsed pill is just the count (open it to cancel), pages leave room to scroll their last control clear of it, the Film header no longer shows "Continue to Day" on Story, and the status dot, Collaborate, home filter chips, queue "Open in…" links and gallery Cancel are 32 px tap targets.
- **Fix: hydration errors for returning users** on Queue, Dashboard and Plugins (React #418).
- **Fix: static Rapid stills** — a clip workflow's checkpoint leaked into still queues.
- **Fix: Settings save loop** and the silent 32-workflow library cap.
- **Fix: a fresh browser** no longer turns "Use system workflows" off or re-runs onboarding.
- **Fix: Qwen 2512 Lightning** uses the fp8 UNET instead of the 40.9 GB bf16.

## [v2.1.1] - 2026-09-27

- Look plates stay on the Cast that owns them instead of sharing one identity file.

## [v2.1.0] - 2026-09-27

- **Match settings to the GPU.** Prompt quality shows what suits the card ComfyUI reports (_24 GB card → Max size · Final quality_; 8 GB → Small · Draft) with **Match this GPU**, and the first time ComfyUI reports a GPU a one-time notice offers the same. Only size and quality still at their defaults are changed.
- **Check hosted-engine keys.** Each Fal / Replicate / OpenAI / Gemini / Grok / Runway / Luma key field gets **Check key** — one free authenticated request to the provider (list models / read the account) that says _Key works_, _The provider rejected this key (HTTP 401)_, or that it couldn't tell. A pasted key is checked right away; with no key typed it checks the server's env key.
- **Queue says what each job is.** Active and failed jobs lead with where they came from — _Day · Evening · Robin_, _Story · beat 3 “The letter” · retry_, _Refine · Robin_ — with **Open in Day / Story / …** back to it, instead of the raw prompt (folded under _Prompt_).
- **Time left.** Each job shows _done in ~2 min_ and the page _All done in ~6 min_, from how long recent jobs on the same model actually took (a guess until one finishes); running jobs count their progress, and a ComfyUI pool splits the wait across hosts. The header's active-jobs chip shows it too (_5 active · ~6 min_).
- **Run next.** A waiting job can be moved to the front: it's resubmitted at the head of ComfyUI's queue from its saved workflow and the original is removed; a Day slot or Story beat waiting on it follows the new job.
- **Batches.** Jobs queued together from one place for one Cast (Queue day, Retry flagged) group into one row — _Day · 4 jobs · 1 rendering · done in ~5 min_ — with **Cancel batch**.
- **Check the shots before a cut.** Day and Story Cut now stop first when a shot Auto-review flagged, or one that missed its pose or face check, would go into the film (_Evening — missed its pose (31%)_), with **Retry them first**, **Leave them out** or **Cut anyway**.
- **Captions that say something.** With titles on, Day captions come from the beat (_pours coffee by the window_) instead of the slot name, Story keeps the beat title, and every caption can be edited in the shot list.
- **Fit the cut to the music.** Cut options gain **Length** — as the shots hold, **Fit to the music** (stills stretch so the film ends with the track, 0.5–12 s each), or 15 / 30 / 60 s — and **Cut on the beat**, which rounds each still to whole beats of the track's tempo (detected in the browser). The status line says what was done (_fit to the 42 s track · cuts on the beat (120 BPM)_). Cast's Film studio gets both too.
- **Shot list in Day and Story Cut.** Cut options list the shots: reorder them, leave one out, edit its caption, and set a still's hold — what Cast's Film studio could already do, without leaving Day or Story.
- **Install the Play-check packs from Settings.** Heal & ready now also installs DWPose (`comfyui_controlnet_aux`, pose check) and `ComfyUI_FaceAnalysis` (face check) through ComfyUI-Manager — no workflow referenced them, so Heal never did. The Play checks rows get an **Install** button that does the same for one pack, restarts ComfyUI and re-checks.
- **VRAM guard sized from the GPU.** "Min free VRAM before Max" defaults to **Size it from the GPU**: about 30% of the card's VRAM in half-GB steps, 4–12 GB (_Auto: 7 GB (24 GB card)_), instead of a fixed 6 GB. Typing a number switches to it.
- **Find ComfyUI and the LLM.** When the saved address doesn't answer, Settings → ComfyUI connection looks at the usual local spots — ComfyUI on 8188, the ComfyUI Desktop app on 8000, the Docker host; Ollama on 11434, LM Studio on 1234 — and offers **Use it** for a ComfyUI it finds, or the `LLM_API_BASE_URL=…` line to paste for an LLM. Only hosts the ComfyUI allowlist permits are tried; nothing is saved until you click.
- **Fix: Day, Outfit and Look stills opened Generate from the Gallery.** The Gallery's tool links had no entry for them; they now open Day, Outfit or Look, on the still's Cast (Story too).
- **Gallery Cast filter.** A row of Cast chips (look-plate thumb + name) filters the Gallery to one Cast — stills already carried their Cast, but only a hand-typed `?character=` could filter by it. It shows as an active filter chip, and each Cast's Media section has **See all in Gallery**.
- **Pose and face scores in the Gallery.** Day Auto-review and Story's pose check now store their pose / face match on the still's gallery entry: a _pose 82% · face 64%_ badge on the card (warning-tinted on a miss), a **Missed pose / face** filter (`missed=1` in the URL) and a **Best pose / face match** sort.
- **Use this pose… from any still.** The card menu reads a still's skeleton with DWPose and lets you save it to the pose library under any pose, or set it as a Day slot's or Story beat's pose — like _Use a photo…_, without the upload.
- **Vision model found automatically.** With no `LLM_VISION_MODEL` and no Settings → LLM pick, still review, Look tile roles, Refine critique and Image → Prompt use a vision-capable model from the LLM server's own model list (Qwen-VL, Gemma 3, Llama 3.2 Vision, MiniCPM-V, LLaVA… — image generators and text-only sizes skipped), cached for a few minutes. Settings shows it (_found on the server_), and Play checks gains a **Still review (vision model)** row saying which model and where it came from.
- **Pose ControlNet picks itself.** The _Lock the pose with ControlNet_ switch no longer needs a hand-made map: it uses the ControlNet mapped for the model, else a pose-capable one in ComfyUI (Qwen Union first, then OpenPose / Union files), and never Heal's catch-all default unless that one reads poses. Settings says which file it will use, or that none is installed.
- **New ComfyUI models get mapped.** When ComfyUI's model list changes, Castcut fills empty checkpoint / VAE / upscale / ControlNet map entries from it — the mapping part of Heal & ready — and says so in a small notice. Entries that are already set are never changed; switch it off under Patching & maps.
- **Search Settings from the command palette.** Ctrl/⌘+K now finds every ComfyUI section and the settings people look for most (pose guide, pose ControlNet, vision model, API key, webhooks, identity lock…), matching every word you type; picking one opens the tab and scrolls to and highlights the control.
- **Changed from defaults.** Settings → Data lists the preferences that differ from a fresh install, grouped by area with the default beside each, and resets one, an area, or all. Keys, loader maps and your Cast are never listed or reset.
- **Drag joints to fix a pose.** The pose preview has **Edit joints**: drag a wrist, knee or the head (or focus a joint and use the arrow keys), then **Use this pose** — the slot or beat draws your edited skeleton exactly, like a photo pose, and can be saved to the pose library.
- **Look.** Pick where the Cast looks — at the camera, away off frame, down, or at the other person. It turns only the guide's face keypoints (the body stays as posed) and adds a gaze line to the prompt, since Edit tends to stare at the lens.
- **Best take wins.** Story keeps each take's pose and face scores; when a new take lands clearly worse than an earlier one (more misses, or a pose match 15+ points lower), the beat card switches to the better take and says so. A take you tap yourself is never switched away from. On Day, when Auto-review runs out of rerolls, it puts back the best attempt instead of leaving the last one.
- **Optional ControlNet pose lock.** Settings → Pose guide → _Also lock the pose with ControlNet_ sends OpenPose guides through the ControlNet mapped for the model (soft 0.35), on top of Image 3. Off by default; never used with the legacy mannequin, which is why it had been switched off.
- **Use your own photo as the pose.** The pose preview on a Day slot or Story beat has **Use a photo…**: ComfyUI's DWPose reads the people in it and the guide draws that exact skeleton for that slot or beat (OpenPose guide styles), with **Save to pose library** to keep it. Settings' _Import pose from photo_ now files under every pose — everyday, two-person and sport, not just the 10 postures and intimate layouts — so the poses Edit keeps missing can get a real skeleton.
- **Words before giving up on a pose.** Each everyday, two-person and sport pose now has a line saying what its joints do (_one hand stirring a pot, head tilted down to it_). It's added to the prompt when a still misses its pose, and on every still for a pose with a poor record (8+ checks under 45%). Only if that pose still misses with the words too (4+ checks) does the guide switch to a plainer pose. The Dashboard's **Pose match by layout** shows each step, and the words' own score.
- **See which limb missed.** When Day Auto-review or Story's pose check finds a miss, the slot editor or beat card overlays the still's skeleton on the guide's, with a line like _Off: left arm down (guide: raised)_. The retry prompt names those limbs too (_Fix the pose: left arm raised, not down_).
- **Camera and lead position.** The pose preview adds **Camera** (auto, eye-level front, side, overhead, low angle) and, for two-person poses, **Lead on the left / right**.
- **See and pick the pose before you queue.** The Day slot editor (desk and phone) and each Story beat card (under **Pose**) show a small stick-figure preview of the Image 3 pose guide with its name (_Cooking_, _Selfie together · 2 people_). **Change pose** picks any posture, everyday gesture, two-person or sport pose over what the beat text matched; **Try another** redraws it as a different variant. Day draws the preview from the same plan Queue day uses, so what you see is what's queued; on Story it applies to the next queue or retry.
- **The Story writer can name the pose.** The scene writer's `pose` field takes a `layout` (`cook`, `hold_hands`, `sport_skate`, …, 71 in all) so the guide draws what the blurb shows instead of guessing from wording. Story's pose-variety check compares these layouts too.
- **Pose match by layout.** Pose checks now record which layout the guide drew; the Dashboard shows the three weakest (**Pose match by layout**). A layout Edit keeps ignoring — 8+ checks averaging under 45% — is routed around: the guide uses a saved pose-library skeleton for it, or the plain posture without the gesture. A pose you pick yourself is always drawn as picked.
- **Suggest day spreads gestures.** It avoids giving two slots the same drawn gesture (two selfies, two toasts) when the beat pools allow.
- **More poses:** 24 new pose-guide layouts.
- Everyday solo: cross-legged on the floor, lounging back on the elbows, lying on the front (feet up), lying on the side (head propped), perched on an edge, hands behind the head (standing or lying), arms up, selfie, camera to the eye, cooking, laptop, eating (seated or standing).
- Duo: holding hands, piggyback, high five, toast (standing or across a table), head on a shoulder, selfie together. With one person allowed (Duo off, clothed moods) each draws a solo stand-in instead: high five → wave, toast → drink, selfie together → selfie.
- Gym and skate: squat, deadlift, push-up, plank, pull-up, skateboard.
- Sport mood gains **gym strength training** and **skateboarding** (kit rules, action beats, venues, time-of-day slots). Day, late-slot, companion and vacation pools gained beats that use the new layouts, and existing beats like "cross-legged on the couch" or "arms behind the head" now draw them too.
- **Fix: seven solo gestures drew a two-person fight.** Hands on hips, bending to pick something up, foot up on a step, leaning on a wall, touching hair, shrugging and climbing stairs had no drawing of their own and fell through to the fight wireframe — two figures on a solo Day still. Each now has its own one-figure drawing.
- **Fix: a hand gesture ignored the stated posture.** "Lying across the bed scrolling a phone" and "sitting on the edge of the bed checking a phone" drew a standing figure; gesture layouts now follow a stated sit / lie / kneel / crouch, with the phone or glass hand at the face.
- **Fix: intermittent hydration error on every page (React #418).** The sidebar sits in a Suspense boundary that hydrates after the rest of the page; under load the auth session and workspace mode had loaded by then, so its hydration render (signed-in nav) no longer matched the server's signed-out shell and React threw the server HTML away. The sidebar now renders its placeholder until hydrated (new `useHydrated` hook). 216 page loads under 6-way parallel load: 0 errors (was 5 in 18). A smoke test now fails on any hydration error. (The _every-load_ #418 seen earlier was a test-setup artifact — a build without `NEXT_PUBLIC_PLAYWRIGHT` served with it set; see quick reference.)
- **Play checks contract tests:** a fake ComfyUI (with ComfyUI-style graph validation — link types, required inputs, allowed combo values) and a fake vision LLM over real HTTP exercise the DWPose read (plate check, pose checks), FaceAnalysis face match (Outfit Auto-review, Day), the slot review call (Outfit Auto-review), and Look tile-role suggestion, plus the "node pack missing → check off" path. An e2e test covers a running job showing as _Rendering_ on Day and Story and Story's _Retry N flagged_. Still not verified against a real GPU / model — these pin our wire contract, not model quality.
- **Look board:** reference tiles show as a thumbnail grid (image, role, label) with an **+ Add tile** slot instead of role-named chips that hid all but one image; the tile you tap opens below. **Drop images onto the board or paste one** (Ctrl/⌘+V) and each becomes a tile, up to four. New images get a **suggested role** (mood / lighting / location / style / palette) from the vision model instead of defaulting to _Other_ — never over a role you picked; off quietly when no vision model is set (`POST /api/look-tile-role`). Presets are one row — pick one, then **Load into board** or **Use for today — skip Outfit** (the same presets used to be listed twice). Plate and tile uploads are buttons instead of bare file inputs; _Preview prompt_ and _Queue scene_ moved under More, and the "Preview prompt = text only…" status line is gone. Fix: several tiles updating at once (uploads landing together) could overwrite each other's changes.
- **Fix: every Cast without a Part became a raccoon pirate in Story.** Story's default Part was the first archetype, so a Part-less Cast showed "Part: Raccoon pirate", got its opening scenes when the LLM was off, and had bios written with "Play as: a raccoon pirate". There's no default Part now — the Cast is written from its own name, look and notes — and switching Cast clears the previous Cast's Part instead of inheriting it.
- **Fix: phone Story said "Story needs a Cast lead" until a film was cut.** It read the Cast from the last cut instead of the active Cast lead, so the status line, the queue blocker and the Cast card all said there was none.
- **Fix: Restart story wiped the reel without asking.** It now confirms (stills and clips stay in the Gallery).
- **Story layout:** **Roll four scenes** leads the beat picker with Tone / Content / Setting folded under **Story settings · …**; the reel makes **Cut film** primary (Download beside it), uses the compact player and three beats per row, and the Animate card no longer repeats _Skip to Cut film_. Beats show queue position and progress like Day slots, and **Retry N flagged** redoes every failed still and pose / face miss at once.
- **Day mid-flow polish:** slot cards show where a still really is — _#3 in queue_, _Next in queue_, _Rendering · 45%_ with a progress bar (from ComfyUI's queue position and sampler steps) — instead of "Queueing…" until done. A **Retry N flagged** button next to Queue day requeues every still and clip Auto-review flagged, in board order (a slot whose still is requeued skips its clip). The sticky _Ready to cut_ banner folds its crossfade / vertical / zoom / titles / audio settings under **Cut options · …** (Story's Cut too); the Animate card no longer repeats _Skip to Cut film_ while that banner is up, and the Day reel player is capped at a smaller size since the board already shows every still. Setup's Plate can **Upload plate** / **Choose from Gallery** — it becomes the Cast's look plate, shared with Outfit and Story.
- **Tool pages leave room for the Engine button:** desktop bottom padding was smaller than the floating Engine pill, so the last right-aligned control on a page sat under it.
- **Cast home tabs and plate check:** a character's home was nine stacked sections (about 5,000px on a phone). It's now tabbed — **Overview** (look plate first, then looks), **Bible**, **Film & media**, **Packs & LoRA** — with the look plate's empty state offering **Upload plate** / **Choose from Gallery** / **Extract a look in Look** instead of a bare file input. The plate is checked with DWPose and its pixel size: no person or face, a turned-away face, a second person, a face under ~80px, or a short side under 512px each get a specific note (the check turns off with a note when comfyui_controlnet_aux is missing). Film studio keeps Assemble / Download up front and folds encode settings under **Cut options** with a one-line summary; pasting a whole bible is folded away; "Continue reel" under Start a film now reads "Continue with this character in".
- **Fix: a Cast home crashed when a gallery entry had no ComfyUI URL** (e.g. a seeded or imported film) — building its view link called `.replace` on the missing URL, and the page fell to "Something went wrong". The link now omits `comfyUrl` so the server uses the configured ComfyUI. This was also why the "cast films tab" e2e test kept failing.
- **Fix: Cast home hydration mismatch.** The server can't see the browser's Cast store, so it rendered "Character not found" and the client swapped in the name (React #418). The page now shows a loading state until mounted.
- **Clips that can't load show a placeholder:** when both the video and image fallbacks fail (ComfyUI offline, file deleted), clip previews show _Clip unavailable_ instead of a broken-image icon.
- **Outfit first run and kit picking:** Outfit leads with an _Outfit needs a Cast lead_ card (starter film / Choose a character) when no Cast is set. The Plate section shows one message instead of both "Plate cleared" and "No plate yet" (it only says cleared after you clear it), with **Upload plate** / **Choose from Gallery** / **Open Look** buttons instead of a bare file input on desktop. Clothing photos are two labelled buttons — **Upload worn photo** (extracted) and **Upload packshot** (used as is) — on desk and phone. **Clothing type** has quick-pick chips plus **More types…**; the picked kit shows large with its name and position; Prev / Next appear only once a kit is picked, and **Skip kit** is off until then. The repeated "Preview kits = draft thumbs…" lines are down to one, inside the now-collapsed **Draft previews & list**. The Character picker labels the **Look** row and folds look saving under **Save or rename this look…**. Fix: the kit picker's compact line printed a literal `{kits.length}`.
- **Fix: Forget deleted a Cast lead without asking.** The Forget button next to _Go to home_ in the Character picker (Outfit, Day, Look, Film, sidebar) removed the Cast record in one click; it now confirms first.
- **Outfit Auto-review:** an opt-in **Auto-review try-ons** switch scores each try-on in Compare — face match against the plate (ComfyUI_FaceAnalysis) and a vision read of the outfit, face and hands — shows _Face 64% · Outfit 4/5_ on the card, warns on a drifted face, a wrong outfit or broken hands, and marks the best clean try-on **Best match**. Scores only, never requeues; face scores are logged per model with Day's. Checks with a missing node pack or vision model switch themselves off with a note.
- **Day, Story and Film first-run UI:** Day opens with a get-started card when it has no Cast lead (_Make a starter film_ / _Choose a character_, which opens Setup) or no plate (_Open Outfit_ / _Pick a plate in Setup_); the status strip no longer repeats that blocker. Controls under the Day board are grouped and labelled: **Stills** and **Mood** are pick-one segmented groups, and Duo · companions / Pose over plate / Auto-review stills are switches. Empty slot cards are a short strip with **+ Add a beat**, which selects the slot and opens its editor. The Film step box on Look / Outfit / Day / Story hides until there's Film progress to show. Story without a Cast shows only the _Story needs a Cast_ card; its Setting row shows 10 common places plus **More settings…** instead of all ~70. Film hides the disabled _Start at Look_ until a Cast exists.
- **Play checks readiness:** Settings → Heal & ready lists whether the pose check (DWPose / comfyui_controlnet_aux), face check (ComfyUI_FaceAnalysis, plus a ComfyUI new enough for PreviewAny) and server Cut titles (ffmpeg drawtext + a font) are available, links the pack to install for any that are off, and has Re-check; Day shows a one-line summary while Auto-review is on. Previously the only signal was "Pose check off" in a review line after queueing. `GET /api/play-checks` backs it; a re-check probes ComfyUI fresh (bypassing the 5-minute node cache) so a just-installed pack shows up.
- **Story pose variety:** Story beats are written by the scene LLM, so Day's layout spreading never applied — four options could all be the same act, or repeat the last beat's. The scene prompt now lists the poses the last three beats used and asks for four different ones; when the options still repeat a pose (each other or the last beat) the writer is asked once more with the clash named, and the more varied set is kept (at most one extra LLM call). Beat poses now survive the round trip to `/api/roleplay`, so "recent poses" uses the structured act, not just the blurb.
- **Adult Day poses — more variety, drawn right:** an offline audit of all adult beats found the pose guide drew every partner beat from only six layouts (bent-over, wall and missionary made up two-thirds, with one oral beat), and solo beats leaned heavily on "seated". Intimate and Raunchy pools (base and late slots) gain partner beats in the layouts the guide already supports but no beat used — oral both ways, lap, face-down, carried, 69, scissoring, face-to-face kneeling, face-sitting, mating press, reverse cowgirl — now 15 layouts; late Raunchy solos now span back, side, face-down, all-fours, kneeling, standing and seated. Suggest spreads an adult Day by the layout the guide will draw (it only de-duplicated beat text, so four slots could all be bent over). Fixes: a fridge press now reads as the wall layout and "bending her over" as bent; the lap layout puts the Cast on the lap unless the beat says he sits on hers. Tests enforce the layout range, one-vs-two figures per beat, and the spread.
- **Activities for the late Day slots:** 6- and 8-still Days' Late morning / afternoon / evening / night slots now have their own later-hours pools instead of reusing their daypart's: Everyday beats + settings + companion beats (brunch, farmers market, laundromat; golden-hour picnic, museum steps; dinner, bar, record shop, cinema; after-hours at home), each spanning the same posture classes as the base pools; Vacation scenes (harbor brunch, flower market, sunset cruise, rooftop dancing, night market, midnight balcony) led by Image 3 pose verbs; and Sport windows (late-morning club matches, golden-hour sessions, after-work leagues, late training). Suggestive, Intimate and Raunchy get later-hours pools too (lazy late morning, golden-hour siesta, back from dinner, 3 a.m.) plus late indoor heat settings — held to the same rules as the daypart pools: Suggestive keeps clothes on, Intimate / Raunchy split cleanly for the Solo / Duo chips, and every late beat names a layout the pose guide draws (tests enforce all three).
- **Fix: Settings crashed when the health check was rate-limited.** After enough requests the API rate limiter answers `/api/health` with 429; Settings stored that error body as health and every panel reading `health.comfyui.ok` threw, so the page fell to "Something went wrong". Only a real health payload is stored now (the last good one stays on a failed check). This was the "flaky" Settings smoke test.
- **Story continuity:** each Story still keeps a short brief of what it showed (outfit, place, light — the scene writer's description without appended locks), and the next still is told to keep the same outfit, hairstyle, location and lighting unless the beat clearly changes them.
- **Animate clip checks:** with Auto-review on, each finished Day clip is sampled in the browser (start / middle / end) and flagged on the slot card when it barely moves, has blank frames, or its last frame's face drifted from the plate (FaceAnalysis, solo slots). Flag only — a re-animate is a full video render. Clip face scores show as an _Animate clips_ row in Face match by model.
- **Repo hygiene:** `test-results/.last-run.json` is no longer tracked (it was committed before the ignore rule and every Playwright run rewrote it).
- **Face match (measured identity):** with Auto-review on and **ComfyUI_FaceAnalysis** installed, Day measures whether each solo still's face matches the plate (InsightFace embeddings, cosine) instead of only asking the vision reviewer. Under **30%** the slot is requeued with a "keep the exact Cast face" fix; under 45% it passes with a warning; the review line shows `face match 64%`. Story solo beats get the same check on the beat card. Scores are logged per model — **Film loop → Face match by model** shows which engine keeps the Cast's face best. Missing node pack = the check switches itself off with a note; DWPose and FaceAnalysis are now in the node-pack registry so Heal can map them.
- **Slow zoom on stills:** Cut gives each still a gentle push-in or pull-out (alternating) so a stills-only film doesn't read as a slideshow. On by default; server ffmpeg and the browser fallback both do it.
- **Title & captions:** an opt-in Cut option opens the film with a title card (the Cast's name over _Season N · Episode M_ on Day) and fades the slot / beat title in as a caption over each shot; **Save poster** carries the same title over a bottom gradient. Server text needs drawtext + a font — the Docker image now installs DejaVu, elsewhere set `FILM_FONT_FILE`; without one the server cut simply has no text.
- **Fix: server crossfade on ffmpeg 7.** `setpts` leaves the frame rate unknown and ffmpeg 7's `xfade` rejects that, so any Cut with a crossfade failed the server encode and fell back to the slower browser recorder. Every shot now ends on a fixed 30 fps.
- **Day length 2 / 3 / 4 / 6 / 8:** **Stills** chips above the mood strip set how many slots the Day has. Longer Days add Late morning / Late afternoon / Late evening / Late night slots that draw from their daypart's beats, settings, poses and Vacation / Sport pools; every slot keeps its plan and still when you change length, and Film resume counts "N of M" against the real length. Themed remixes script the four base slots and leave late slots their own plan.
- **Fix: a11y e2e measured text mid-fade** — the axe pass ran during `/play`'s entrance animation and flagged half-transparent text as low contrast; it now waits for running animations first.
- **Sit, crouch and kneel guides actually look like it:** the pose check showed the generic front-view sit, crouch and kneel mannequins scoring 0.8+ against a plain stand — the guide barely said "sit". Every upright sit now draws hips-on-seat with knees at hip height (it used to need a chair word in the beat), crouch drops the hips with knees up and shins vertical, and kneel puts the knees on the floor with shins folded back at a three-quarter angle.
- **Camera angle from the guide:** skeletons are flat, so the OpenPose cue now says the angle they imply — "high overhead angle" for the top-down lying layouts, "eye-level side view" for profile layouts (bent-over, wall, oral, carry).
- **Day guides follow Day's own posture class:** the SEATED / WALKING / CROUCH / MID-STRIDE… class that writes the POSE FIRST line now also sets the guide's body, so the drawing and the prompt can't disagree.
- **Story pose check:** Story stills queued with a guide are read back with DWPose too; the beat card shows the pose match and, under 60%, suggests Retry (which draws a new variant). Scores feed the same Film loop A/B stat and the pose library.
- **Import pose from photo:** Settings → Prompt quality → Pose library can read the pose from any photo and file it under a layout, instead of waiting for harvested stills.
- **Pose check (DWPose):** with Auto-review on and `comfyui_controlnet_aux` installed, Day reads the pose back out of each still and scores it against its Image 3 guide (aligned joint distance, so framing and size don't matter). Under **60%** the slot is requeued with a "match the skeleton" fix; the score shows in the review line. Missing node pack = the check switches itself off with a note. Scores are logged per guide style and **Film loop → Pose match by guide** shows OpenPose vs OpenPose + hands vs Legacy, so the style choice can be made from data.
- **Pose library:** kept stills whose pose matched at **80%+** save their detected skeletons under the guide's layout (`bent:2`, `sit:1`, …). Later guides for that layout draw a harvested real-body pose about a third of the time and on every odd reroll. Count and Clear in Settings → Prompt quality.
- **Guides match the output shape and framing:** the guide is drawn at Image 1's aspect (the still renders at that aspect), with square/landscape guides framed on the people; solo beats that say close-up, waist-up/selfie or three-quarter get a cropped guide.
- **Story scenes carry a structured pose:** the scene writer now returns `pose: {body, people, act}` alongside each option, and it outranks the regex read of the blurb when drawing Image 3 (sex positions only on adult ratings).
- **OpenPose + hands:** a third Pose guide style adds 21-point hand maps for self-touch, grips and hands on a partner — experimental; compare it in the pose-match stat.
- **Rerolls try a different body:** a quality-gate reroll for broken bodies, and every Story retry, draws a reseeded (and on odd tries mirrored) variant of the layout; a pure pose miss keeps the guide and re-renders.
- **Story beat pose preview:** each beat card has a **Pose guide** drawer with the guide its latest still used.
- **OpenPose pose guides for Play Day and Story:** Image 3 is now drawn as a standard OpenPose (COCO-18) keypoint map on black — the pose-control format Qwen Image Edit 2509/2511 were trained on — instead of the custom magenta/cyan capsules or gray outlines. The model has been reading those capsules as a picture to copy, which is the root of the long run of morphsuit, ghost-double, speckle and purple-squiggle leak fixes. Skeletons now carry head direction (front / back / profile) so "partner behind", reverse straddle, face-down and wall presses stop reading as face-to-face; the Cast lead is named by position ("the lower (underneath) skeleton") rather than color; the Image 3 prompt is a few short lines instead of the long anti-leak block; and pose negatives drop from ~500 scene-specific terms to a short keypoint-leak list. **Settings → Prompt quality → Pose guide style** switches back to **Legacy capsules** for A/B comparison.
- **Everyday / Vacation Lightning keep Image 3 again (OpenPose only):** Edit-2511 Lightning had dropped the guide because the legacy art leaked; with OpenPose it attaches, while the Lightning identity plate and turbo strength stay as they were. Legacy style still drops it.
- **Wall presses from behind draw the wall layout:** "pinned against the wall from behind" matched `from behind` first and drew an all-fours bent-over pair. A wall / glass / window / door press now wins unless the beat explicitly bends the body (bent over, doggy, all fours, over the desk/bed…), so both adults stay upright with the partner behind.
- **See the guide you sent:** the Day status strip has a **Show pose guides** drawer with a thumbnail per slot, and the status line says when the guide was OpenPose.

## [v2.0.2] - 2026-09-20

- **Everyday Lightning: skip Image 3, unlock stance from text:** Edit-2511 Lightning was freezing half of Everyday Day stills on the Keep plate stand and occasionally painting Image 3 as white speckle rain plus a beige-lingerie ghost beside her. Everyday Lightning now keeps full Keep as Image 1 (ReferenceLatent identity), drops the pose guide, names sit/walk/lean/gesture stance in the prompt, raises denoise to **0.92**, and bans second-person / speckle / neon-outline leaks at queue time.
- **Everyday pose unlock (the plate no longer pins the stance):** Qwen Image Edit 2511 anchors body pose from Image 1, and everyday keeps the whole standing Keep plate there. Vacation/Suggestive already loosen the identity lock to 0.12 and raise denoise to 0.78 when a beat needs a different body; everyday fell through to the default 0.4 lock with no denoise override — and a high IP-Adapter lock carries composition, not just the face. Everyday now gets its own cap (**0.22**, between the vacation face-break cap and the standing default, since everyday keeps the full plate rather than a face crop) plus higher denoise on sticky Edit models, applied when pose priority is on. New **Pose over plate** chip (default on) turns it off if faces drift more than the posing is worth.
- **Duo companions no longer invent a sex layout:** forcing a second figure set `intimate = 'missionary'` whenever nothing else matched, ignoring the mood. With **Duo · companions** on, 6 of 12 everyday companion beats — "walking home arm-in-arm under streetlights", "diner booth across from a friend" — drew a missionary wireframe. The pair fallback is now gated to the adult moods; other moods keep the stance their own words imply (walk, sit, lean, selfie, hug).
- **Vacation swimming had no layout:** `SWIMMING` beats have a pose class and a "never dry standing on deck" directive but matched no mannequin, so their stance came from the slot index. Swimming now draws horizontal, and is exempt from the clothed-mood flatten that turns lying into sitting.
- **Gait beats gestures too:** "mid-stride on the sidewalk, coffee in one hand" drew a standing figure because `drink` outranked the walk. Walking now wins the body the same way a posture does (a seat or a recline still wins over both).
- **`arm-in-arm` / `arm around` map to the two-person hug layout** instead of matching nothing.
- **Posture beats gestures in the pose guide:** a stated posture now sets the mannequin's body while the gesture layout keeps the arms. "Lying across the bed scrolling a phone" and "sitting on a bench reading a book" drew _standing_ figures, because `phone` / `read` (both stand-based layouts) overrode the `lie` / `sit` base — so any beat pairing a posture with a hand activity rendered upright.
- **Everyday beats can no longer draw sex layouts:** `parsePoseGuideIntent` gained `allowIntimate`, and Day passes `false` for every non-adult mood. An innocent everyday beat like "leaning against a brick wall waiting for a friend" matched the intimate **wall-press** layout and drew two figures.
- **Seven new everyday layouts:** `hands_hips`, `bend_pick`, `foot_up`, `lean_wall`, `hair_touch`, `shrug` and `stairs`, so everyday beats have non-standing mannequins to map onto (previously about half of every pool drew a plain `stand`). Stairs now resolve ahead of the hand-over-hand `climb` layout.
- **Everyday beat pools roughly doubled** (to 19–20 per daypart) and spread across lying, seated, crouch/bend, kneel, lean, stairs, walk, gesture and still — 7–9 posture classes per daypart with no class over 40%. Pre-existing dead beats that matched no layout at all ("tying a shoe on the step", "spinning once under a streetlight") were reworded so they draw something deliberate.
- **Pose classes split standing in two:** `GESTURE` (waving, pointing, drinking, reaching) vs `STILL` (pockets, folded arms, phone at chest), so two stand-based beats can no longer both be chosen as "upright".
- **Everyday pose variety:** everyday beat selection de-duplicated beat _text_ only, while Vacation spread _pose classes_ across the dayparts — so four different beats could all be upright ("waving from the balcony", "pouring coffee by the window", "arms crossed waiting for the kettle") and three of four stills came back standing. Everyday (and any non-heat mood) now spreads postures too, via a new `dayEverydayPoseClass` (LYING / SEATED / CROUCH / KNEEL / LEANING / WALKING / DANCING / UPRIGHT).
- **Everyday beat pools rebalanced:** morning had no seated beat at all and was 7-of-9 upright; every daypart now carries seated, crouching, kneeling and lying options, with the three most plate-like morning beats (including the literal "standing with arms crossed") replaced. A test enforces at least four distinct postures per daypart and no more than half upright.
- **Pose guide reads the beat first:** the Image 3 scene text for non-heat moods was `[Setting, Beat]`, so a Setting like "sunrise sidewalk" could lead the mannequin upright before the beat's "sitting"/"crouching" was read. Beat now leads on every mood.
- **Everyday pose priority:** the everyday pose line led with a generic baseline and treated the slot's Beat as an afterthought (`mandatory new body pose: <baseline>. Also follow the beat action: <beat>`). Every other mood leads with the beat; everyday now does too, keeping the baseline only as the vague-beat fallback.
- **Edit-2511 stance unlock on everyday:** Qwen Image Edit 2511 (incl. Lightning 4/8-step) anchors body pose from Image 1, and everyday keeps the whole standing Keep plate as Image 1 — so the plate's catalog stance won at random. Suggestive/Vacation already face-break Image 1 for this; everyday now gets an explicit "discard the standing try-on stance" lock when the model is Edit-2511 and a plate is attached.
- **Everyday background dropout:** the white-void ban (`never leave Image 2 or Image 3 white as the scene background`) was gated to Suggestive / Vacation / Sport / adult moods, so an everyday still with a white pose guide or packshot attached had nothing stopping the model copying that white as the background. The ban now applies to any mood once a white reference image is attached.
- **Pose guide visibility:** Day and Story silently swallowed every Image 3 pose-guide failure — a canvas or ComfyUI-upload error dropped the guide and the still kept the plate's stance with nothing said anywhere. The Day status strip now reports per queue whether the guide attached, failed (with the reason), or was skipped by design, and flags a guide attached on a **non-Edit model** (the cause of wireframe bleed). Story logs the reason to the console.
- **Day quality gate (opt-in):** **Auto-review stills** vision-checks each finished Day still (face, hands/limbs, outfit, extra people) via `/api/play-slot-review` and requeues a broken slot with a targeted prompt fix — at most two rerolls per slot, then it flags the slot for manual retry. Runs one still at a time while the queue is idle; pauses on the first vision error.
- **Day remix variants:** **Same Day, new outfit** (keep Settings + Beats, clear stills and kits, pick a fresh Keep on Outfit) and five **themed days** (Rainy day, Weekend out, Workday, Cozy home, City trip) beside **Same look, new Day** on desk + phone. `remixDayFilmHref` accepts `theme`.
- **Seasons:** each persisted Day cut is recorded as an episode of the Cast's current Season (`play-series-v1`, synced with durable keys); **Stitch season** joins episodes into one Gallery reel and **New season** starts a fresh one.
- **Vertical export:** **Vertical 9:16** Cut option on Day, Story, and Cast film (server ffmpeg crop-to-fill 720×1280 / 1080×1920, browser canvas fallback).
- **Play metrics:** films-per-week, stills-passed-review, and **slowest phase** (average time per visit in Look / Outfit / Day; visits over 2h are dropped as walked-away) on the Dashboard Film loop card.
- **Day identity check (warn-only):** when a plate is set and the still is solo, the quality gate sends a side-by-side pair (plate | new still) so the reviewer can score whether the face still matches the Cast. A mismatch warns on the slot card and in the status line but never triggers a reroll; plastic-skin now warns the same way and points at Skin refine.
- **Slot review badges:** Day slot cards show **Check this still** + reason when the quality gate gives up, or **Passed after N rerolls** when a requeue fixed it.
- **Save poster:** Day, Story, and Cast film cuts can export a poster frame from a finished still, center-cropped to the cut's aspect (vertical cut → vertical poster), stamped into Gallery beside the film.
- **Day length groundwork:** the "four stills = a finished Day" assumption now reads a `slotCount` (default 4) in `deriveDayPhase` / resume labels, and Day auto-cut counts the actual slots — no behavior change today, but a variable-length Day no longer has to hunt hardcoded 4s.

## [v2.0.1] - 2026-09-19

- **Lightning Vacation identity:** Edit-2511 Lightning Day Vacation pins the active Cast/Keep plate with ReferenceLatent (text pose, no Image 3 overlay) so faces and hair stay consistent across slots.
- **Gallery archive jobs:** Archive & purge stages a server-side ZIP with progress so large galleries no longer OOM the tab.

## [v2.0.0] - 2026-09-19

- **Full-loop identity:** Cast face IP-Adapter + pinned LoRAs on Look, Outfit try-on, Day/Story (desk + mobile) stills & Animate, Video/Cast continue-reel, and Prove-it.
- **Heal → Identity ready:** Heal seeds IP-Adapter / InstantID nodes; Film chrome shows Identity ready / warn when face is locked without packs.
- **LoRA flywheel climax:** Keep → Train → Register → Prove ritual on Cast with phase CTAs and Open prove still after register.
- **Cinematic Cut:** Day/Story Cut expose crossfade + audio bed (same encode path as Cast Film studio).
- **Also:** Outfit notes Cast ownership; Story bible rewrite/edit/clear live on Cast (Story deep-links only).
- **Outfit BYO packshot:** keep the clothing-only extract as Image 2 unless vision confirms a collapse — vision failures no longer revert to the white cutout.
- **Outfit saved clothing:** Save for later stores BYO packshots in durable browser KV (survives hard refresh; shared strip on desk + mobile).
- **Outfit ready packshot:** upload an already-made clothing packshot as Image 2 without the isolate / extract edit pass.
- **Day BYO clothing:** same extract / ready packshot / save-for-later strip on Day’s Outfit kit area (shared library with Outfit).
- **Day pose guide:** crude stick-figure on Image 3 (Keep = Image 1, clothes = Image 2) so Qwen Edit can unlock stance without ControlNet.
- **Day Edit snap:** plate queues force an Edit-capable model (Edit-2511 Lightning, Rapid AIO Edit, or Rapid AIO Edit NSFW — not T2I 2512) so Image 3 pose guides never dump as magenta stills. Rapid AIO Edit defaults to Phr00t SFW **v23**; **Edit NSFW** defaults to NSFW **v23** (map to v21 in Settings if preferred). Rapid AIO keeps Image 3 for pose unlock but uses **gray outline** guides (not neon fills), skips ReferenceLatent on the pose slot (vision-only), and color-free Image 3 cue language to stop schematic bleed.
- **Day mood:** Plate chips for Everyday / Suggestive / **Sport** / **Vacation** / Intimate / **Raunchy** (Intimate + Raunchy NSFW-gated). Suggestive stays clothed heat; Sport picks a random sport + mid-action pose filtered by time of day (morning run/yoga, afternoon court/pitch, evening gym/arena, night indoor); Vacation picks matched travel poses + venues (hotel, pool, market, balcony, rooftop) with Keep outfit staying on; Intimate is straight adult sex; Raunchy is crude sexual comedy (wardrobe fails & slapstick). Both adult moods share **Mixed / Solo / Duo** mix chips and filter beat pools. Duo · companions + mood chips sit under the Day slot board. **Suggest day** previews Setting/Beat; Queue day keeps your plan (fills blanks only). Switching to Raunchy/Intimate Solo/Duo auto-rerolls stale everyday Setting/Beat (notebooks, bookstore). Queue also force-aligns Image 3 headcount with Duo and drops Keep kit on mid-sex slapstick even when the gag names pants. Queue buttons show a clear block reason without Cast/plate/isolate. Setting & Beat stay pinned under the board; per-slot **Reroll plan**; after stills, **Animate → Cut** coach. Clothing (BYO + kit) lives in Edit.
- **Outfit UX parity:** Queue block reasons; Plate → Try-on → Keep → Day phase strip; status line (plate · kit/BYO); Preview vs Queue caption; lightbox Keep / Pass / requeue; Pass dismisses try-ons (Skip kit advances deck); empty filter recovery; single Queue primary (prompt panel advanced/collapsed); mobile Skip outfit · Day + plate upload/Gallery.
- **Look UX parity:** Extract/Queue block reasons; Tiles → Extract → Plate → Continue phase strip; status line (tiles · plate · pack); Preview vs Queue caption; Extract soft-advance to Outfit with **Go to Day instead**; Skip look · Day (desk + phone); in-place plate upload/Gallery; Keep as plate after Queue scene; mobile empty-tile starter CTA + Preview prompt; dual Queue demoted when pack/soft-advance is active.
- **Film hub UX:** `/m/film` remaps starter/Continue/Create→Look onto Mobile Studio; habit/Continue/funnel de-duped on phone Film; progressive Cast create (name + photo first); sample reel on empty hub; compact Identity ready + persistence; mid-film one Continue (Restart secondary); post-cut Watch / new Day / Story habit home; mission-control funnel chips with Steps under Edit when mid-film.
- **Cast UX parity:** character-home status strip (plate · Part · looks · films) with missing-plate warn; Start a film primary + Continue reel (Look/Outfit/Day/Story); Generate under More; roster **No plate** chips; look-plate upload soft-advances to Outfit (Go to Day alt); phone Watch keeps Cast name + Day/Story/Outfit jumps.
- **Play handoff glue:** Look→Day and Outfit Keep→Day run `ensureDaySlotsMatchMood` so adult boards don’t keep notebook/kitchen beats; Day/Story status strips (plate · mood · progress / Cast · plate · beats); Look soft-advance alt labeled **Go to Day instead**; phone Capture plate soft-advances to Outfit; bare Cast home remaps to `/m?character=`.
- **Intimate Duo harden:** Duo beat pool biases off lap-straddle/cowgirl (missionary / bent / spoon / wall instead); Image 3 straddle/wall plant one contact wrist; HANDS + SKIN TEXTURE locks; lower adult-duo face lock (0.26); stronger FULLY NUDE discard; Rapid negatives for ghost hands / oily plastic / floating smoke.
- **Suggestive harden:** Suggestive beat pool is heat-only (no everyday walk/coffee fallback); beat owns pose (no kitchen baseline); stronger MOOD lock; switching to Suggestive rerolls stale everyday Setting/Beat.
- **Suggestive pose-first:** Image 3 + prompt use beat stance before Setting (backdrop-only); heat settings only; charged camera on the body heat.
- **Sport mood harden:** Sport queues **Cast as Image 1** (not Outfit Keep) so floral try-ons cannot stick; paired sport beat+venue; beach/café/garage/barefoot settings force-reroll; **Image 3** mid-action athletic stick layouts (sprint, yoga, cycle, swing, serve, jump shot, kick, throw, lunge, handstand, hurdle, slide, dunk, ski, putt, overhead, swim, spike, box, surf); **21 sports** including swimming / volleyball / boxing / surfing; Day cycling unions **road/gravel/MTB/CX/track** discipline poses+venues; each sport ships mid-action beats (ski in morning/evening).
- **Vacation mood:** Day heat chip with matched travel beat+venue per daypart (hotel balcony stretch, pool lounge, market look-back, rooftop lean, ferry rail); pose-first prompts; Keep outfit stays (no Sport kit discard); office/grocery/bookstore boards force-reroll. Clothed Day moods (Suggestive + Vacation) snap **off** leftover Rapid Edit NSFW, force Image 3 solo upright guides, skip intimate clarify on pose text, and keep sex-act nouns out of the positive (CFG-1 was summoning doggy from “never doggy”).
- **Day cut coach:** Sticky “Ready to cut” banner can be **Hide**’d (persists) so it doesn’t cover the board on scroll; Cut film stays on the Day reel, with **Show cut banner** to bring it back.
- **Raunchy Solo harden:** Solo chip is nude mid-self-touch on **Edit NSFW**. Face-crop Image 1 + natural-language edit lead (indoor SETTING → clothes gone → beat/Image 3 pose named explicitly). Occasional **dildo masturbation** beats (~1 per daypart) — fingers-only locks and toy negatives gate off when the beat names a dildo. Beach bias: **force indoor heat Settings**; Rapid **4–8 steps** CFG 1 **euler_a/simple** (Phr00t AIO); IP lock capped **0.04**. Soft IP. Solo Image 3 plants **one fingering wrist + one hip wrist** (two mid-vulva wrists spawned four-hand chest covers). Ref scale stays on a separate **ImageScale** node — never inside TextEncoderQwenEditPlus.
- **Suggestive clothing lock:** Face-break Image 2 prefers Day BYO / wardrobe packshot over Keep lingerie; skip intimate reinforce + nude Rapid pose-leak on Suggestive/Vacation; ban bikini/beach invent. Switching to Suggestive force-rerolls leftover Vacation pier/scooter boards; `dayMood` / mix chips flush to disk immediately so HMR / Outfit→Day soft-advance cannot restore a stale Vacation chip mid-queue.
- **Adult Day pose + window harden:** Intimate/Raunchy ban open-window / ocean-vista Settings (closed blinds presets); beat-specific POSE LOCKs for all-fours / doggy / wall vs softcore kneel/cowgirl/peace-sign; Rapid adult packs add ocean-through-window negatives + stance packs.
- **Skin refine:** Default **Klein 9B Base** uses ReferenceLatent + EmptyFlux2 at denoise 1 with **Gentle** wrap (locks hands/crotch/props — Strong was morphing ambiguous pelvis regions into fused props). Prompt rematerializes oily plastic / pepper-grain into matte skin while copying crotch anatomy from Image 1 and **keeping landmarks** (navel, moles, rib/ab relief) — no blank airbrushed midriff; **match Image 1 freckle density** (do not invent freckle storms).
- **Intimate Duo anti-solo:** Image 3 `forcePeople: 2` (solo beats upgrade to missionary wireframe); thicker Rapid partner outlines; DUO VISIBLE / never-solo locks; strip accidental SOLO SUBJECT; ban tablet/spreadsheet props.
- **Intimate Duo anti-gel:** drop neon-spill settings/beats; ban cyan/magenta chest glow + spiral/diagram notebooks; lower duo face lock (0.22); LIGHTING natural-lamp only.
- **Cut audio bed upload:** Day/Story/Cast Cut accept a local audio file (MP3/WAV/FLAC/OGG/M4A) via Upload; URL paste remains as a fallback.
- **Setting presets:** Day / Story location dropdown expanded (~70 places) — home, city, travel, leisure, and a few cinematic picks.
- **Clean skin lock:** Day/Outfit/Story I2I queues push anti-tattoo negatives + a short “unmarked skin” cue (skipped when Cast appearance names tattoos).
- **Day clothed white-void lock:** Suggestive/Vacation ban Image 2/3 white voids _after_ pose unlock (not a front-loaded “fill the frame” BACKGROUND LOCK that stole CFG-1 stance). Rapid negatives still block blank studio/ecommerce cutouts.
- **Gallery Archive & purge:** Gallery header and Cap cleanup ZIP then remove non-keepers; favorites, 4–5★, Cast look plates, and look keepers stay.
- **Gallery skin refine:** Soft-pass from Gallery card / compare — default **Klein 9B Base** (denoise 1). Model in Settings → Auto-improve. Auto-after Day/Story stills removed (Gallery-only).
- **Intimate Solo heat:** solo masturbation beat pool rewritten with more explicit stances (knees up, hips high, wall lean, pillow grind, shower ledge); Image 3 solo wireframes open the thighs / arch the back; SOLO ACT copy demands readable arousal instead of polite pin-ups.
- **Cast plate sync:** switching Cast clears Outfit try-on, Day isolate plate, and Story From-photo refs (then reseeds from the new Cast). Day/Outfit deep links use Fresh apply so old IP/plates cannot stick.
- **Day solo lock:** everyday Day stills default to one adult (solo Image 3 compact lock + SOLO SUBJECT); opt-in **Companions / selfie doubles** on the Plate strip allows friend/selfie second adults when the beat names them. Adult **Duo** mix forces exactly two Image 3 figures and prompt HEADCOUNT LOCK (no threesome / Cast-portrait third person). Slot cards show a short Setting · Beat blurb. Pose/camera/beat pools rotate per scene; anti-leak cue blocks flesh-blob / incomplete Image 3 bleed (esp. night windows).
- **Cast look plate gallery:** Choose from Gallery accepts stills with empty prompts, waits for Cast hydrate before apply, refreshes face IP with the new plate (cancels pending Outfit overwrite), and Remove clears every look’s plate + face so reset actually sticks. Plate save no longer requires Comfy upload — identity persist is enough when the engine is down.
- **Story intimate wireframes:** full adult layout set on Image 3 (missionary, mating press, straddle/reverse, bent, prone, spoon, scissors, wall, standing, lift, oral, 69, facesit, lap, kneeling, afterglow, undress, solo) — pose-only sticks, no anatomy.
- **Story social wireframes:** dedicated non-intimate Image 3 layouts for hug, dance, fight/spar, climb, phone, and look-back (not just stand + arms).
- **Pose guide realism lock:** Image 3 stick figures unlock pose only — prompts + negatives force photoreal (or anime when Settings says so) so wireframes don’t bleed into stills.
- **Pose guide anti-merge:** duo+ Image 3 figures use distinct colors, clearer head spacing, and “fully separate people” prompt/negative locks so intimate stills don’t fuse into one body.
- **Intimate language clarify:** Story stills auto-rewrite literary euphemisms (“slick/wet core”, “manhood”, “pearl”, stacked adjectives, oral/finish phrasing) into direct anatomy models parse before queue.
- **Story adult beats:** sultry/explicit/raunchy template forks stay sexual with concrete poses (hands-and-knees doggy, wall sex, oral…) — no “after &lt;prior title&gt;” set-dressing bait, no “explicit and readable” meta; clarify + still writer lock distinct partners (no twin/mirror doubles).
- **Story still edit strength:** photo Story queues use Day’s strong `image-prompt` edit so Image 3 pose can override the standing Cast plate; oral/tongue/clit blurbs map to duo oral wireframes.
- **Story intimate parity:** clip/motion prompts get the same intimate reinforce as stills; choose-your-path scene blurbs are clarified before they hit the cards.
- **Story intimate plate fight:** sex/oral beats lead with the beat action and negative standing-fashion / reflection-partner cues; when the beat names no clothes, stills default to “fully nude, nothing worn” and skip Image 2 kits — lingerie/packshot kits still attach when wardrobe is mentioned.
- **Story lead pose lock:** Image 1 Cast identity maps only to the black (first) Image 3 stick; blue/red sticks are partners — reduces face/body swaps on duo intimate stills.
- **Story duo contact:** intimate prompts lock cross-person grab/touch (no self-grab); Image 3 reaches wrists toward the partner without collapsing pelvis centers, and contact copy insists on two separate bodies (anti-merge).
- **Story intimate prompt trim:** stacked pose/lead/contact locks collapse into one compact Image 3 block so Qwen Edit isn’t drowned in repeated instructions.
- **Story intimate IP dip:** face-lock strength auto-caps (~0.45) when Image 3 intimate layouts attach so stance can change without losing Cast likeness.
- **Story role-from-pronouns:** intimate Image 3 flips lead/partner order from beat pronouns (e.g. she gives oral → Cast on the giver stick).
- **Story still retry diversity:** retries roll a new seed + slight strong-band denoise jitter so soft/merge takes don’t repeat.
- **Pose guide mannequins:** Image 3 draws filled limb capsules (flat mannequin mass) instead of thin stick lines — clearer overlap/contact, same skeleton layouts; prompts/negatives updated accordingly.
- **Day Queue restage:** Queue day beats name concrete stances (not mood-only); prompts always include a body-pose baseline + mandatory setting; Image 3 uses Setting+Beat for the mannequin; face-lock caps at 0.4 so Keep’s standing plate doesn’t freeze.
- **Day isolate white fill:** when the plate is isolate-on-white, Day prompts explicitly replace the studio void (and ignore Image 2/3 whites); afternoon presets drop pale-wall galleries that read as cutouts.
- **Pose guide anti-bleed:** thinner mannequin limbs (less ball-joint blobs); prompts keep Image 1 proportions/skin; negatives block sausage limbs / blank mannequin faces; Day puts setting+pose before the Image 3 block.
- **Story wall/elevator beats:** “against the mirrored elevator wall / presses her back” now maps to standing wall layout (not a soft lean); action blurbs lead even when layout parsers used to miss; mirror rooms kept; partner owns throat/core hands.
- **Story wall standing harden:** wall Image 3 uses full-height behind-press mannequins + a left wall bar; prompts/negatives block floor kneels, face-to-face kneels, and mangled lower bodies.
- **Story wall anti-kiss:** same-facing rear press (nape/collarbone, not mouth-to-mouth); lead hands on glass; Image 3 wrists off the head; negatives block face-to-face / passionate kiss / arms-around-neck.
- **Story wall prompt trim:** elevator collarbone beats replace the literary blurb with one short duo/elevator recipe (drops tongue/reflection bait that spawned masks, third people, balconies).
- **Story wall anti-rail:** drop “handrails” bait; side three-quarter against the mirrored wall; negatives block handrail grip / extra heads.
- **Story wall contact harden:** positive recipe never names handrails (summons them); lock throat + between-thighs hands and both palms on mirror glass.
- **Story wall mirror calm:** contact-first recipe; partner head must be visible live (not reflection-only); soft glass wall over hall-of-mirrors; negatives block headless / butt-only grabs.
- **Story wall de-weird:** shorter clean-anatomy recipe (ban glasses / finger-in-mouth / fused hands); wall parser recognizes compact “Rear wall press” / glass elevator copy.
- **Story wall contact frame:** mid-thigh framing so throat + front-crotch hands stay visible (waist-up crops were hiding them into butt grabs).
- **Story wall full-body contact:** lead with head-to-mid-calf framing; Image 3 re-pins partner wrists to throat + front crotch after separation.
- **Story chaise-lower beats:** “gilded frame of her legs” → candlelight on legs (not a mirror frame); suspended/lower-into-chaise maps to lift layout (not ballroom dance); compact recipe bans armchair lap-sit / third hand.
- **Story chaise anti-straddle:** stand-and-lower mannequin with dangling legs + chaise silhouette; recipe bans cowgirl couch / lap sit.
- **Story doggy/bent beats:** compact “Behind: rear-entry sex.” recipe (never bare “doggy” / “doggystyle” — those paint literal dogs); office = bent OVER desk; bans pets/animals + third head + mannequin bleed; reinforce idempotent.
- **Story archive ledger bent:** “curled over a stack of ledgers” maps to desk-surface bent (not carpet all-fours) with throat + vagina hands + dim archive lighting; Image 3 uses desk mannequins with throat/core reach.
- **Story SNOFS pose variety:** intimate Image 3 stills auto-dip SNOFS-like LoRAs to ~0.45; dropped “doggystyle position” prompt bait (animal bleed without the LoRA).
- **Pose guide leak fix:** InstantX is not fed filled Image 3 mannequins. Image 3 figures are now bright magenta/cyan/orange schematics (not near-black) so Edit stops painting a third black morphsuit; archive/behind recipes ban the third silhouette.
- **Pose guide leak fix (InstantX):** InstantX ControlNet is no longer fed filled Image 3 mannequins (that ghosted cyan outlines / translucent doubles); Image 3 Edit alone carries Qwen pose. Stronger anti-leak prompt/negatives. Cabinet-drawer behind beats no longer rewrite to desk.
- **Pose-guide ControlNet off:** filled mannequin guides never attach ControlNet (any weight) — CN was locking Cast clothes into intimate stills. Image 3 Edit only; stronger both-adults-nude discard of Image 1/2 garments.
- **Cabinet drawer third-person fix:** cabinet beats no longer inherit the “Behind duo / desk bent” pose lock (that fought the drawer recipe and left a clothed Image 1 ghost). Dedicated Image 3 slumped-in-drawer mannequins + recipe/negatives discard Image 1 standing clothes.
- **Drawer afterglow fix:** “lies still in the drawer… withdraws… thumb on clit” was poisoned into a wall-press layout by lock boilerplate (“wall press” in the pose lock). Soft **Drawer afterglow:** recipe + afterglow Image 3; bans sealed coffin crops, finger-in-mouth, bikini leftovers.
- **Story piano-bench oral:** “back bent” + piano was draping her over the lid with hand salad; compact **Piano oral:** recipe keeps her kneeling ON the bench and him BESIDE licking (four hands only), with elevated Image 3 mannequin.
- **Story/Day ControlNet pose:** when Settings maps a ControlNet weight for the active model (or InstantX is already in Comfy `models/controlnet` and object_info knows it), the Image 3 mannequin is also queued as a pose control image (Lightning Edit path included; OpenPose skipped on filled capsules). No usable CN → Image 3 only. Sync loader maps prefers InstantX for Qwen keys when present.
- **Quieter Settings:** Essentials ComfyUI view matches the jump nav (engine, connection, assets, queue) — workflow map / patching / quality / Hold Max stay under Show all. Loader maps collapse under **Expert loader maps**; Overview first-run drops the workflow-map task. Queue patching uses **Reliable / Studio / Raw** profiles; auto-improve Calm/Aggressive keep expert checkboxes collapsed. Cast-active IP-Adapter soft-hides behind an override. LoRA train / wildcards / queue export demoted. Simple workspace Settings tabs include LLM + Data. Installs auto-sync loader maps.
- **Day everyday poses:** Image 3 social layouts add stretch, wave, cross-arms, pockets, drink, carry, read, rail, and point (plus richer morning→night beat presets) so Queue day stills aren’t stuck on stand/walk/sit.
- **Qwen InstantX ControlNet:** Model assets lists **Qwen Image InstantX ControlNet Union** for every `qwen-*` model; if the file is already on disk, Day/Story auto-picks it from inventory without a manual map or re-download.
- **FaceDetailer Set up:** Settings chip can one-click pin a FaceDetailer workflow and install ComfyUI Impact Pack via Manager when missing; Heal also seeds FaceDetailer / UltralyticsDetectorProvider. Scaffold-only pins show **Scaffold · needs Impact Pack** (not Ready) when Manager `security_level` blocks install.
- **LoRA stack stay put:** film-loop identity sync no longer wipes session LoRAs when the Cast has no pinned library ids (Fresh Cast create also leaves custom stacks alone).
- **Story outfit kit + BYO:** same Day/Outfit clothing strip on Story (desk + phone) — kit or packshot as Image 2 so stills reinforce wardrobe instead of keeping street clothes from the Cast plate.
- **Out of scope for 2.0:** Diffusers video / Play-on-Diffusers, Extras unpark, SSO, cloud IP-Adapter parity.

## [v1.9.0] - 2026-09-16

- **Cast owns identity:** Film create + Cast home set Part / From photo / look plate; Story continues that Cast lead (no separate “Cast yourself” island). Active Cast sticks across Film-loop nav.
- **Play film loop closed:** Motion before Cut, diversified Day stills, quieter Film/Mobile docks (More menus), persistence triad on phone Look, celebrate stays manual Watch (no auto soft-advance), habit/persistence/engine e2e + Play a11y routes.
- **Outfit BYO clothing:** ghost-mannequin packshot extract (Lightning mid-size, not full 2511); Cast look notes no longer fight try-on kits; cycling helmet lint only when a bicycle/riding cue is present.
- **Cloud engines:** expanded Fal / Replicate / Gemini / Grok / Runway model presets (FLUX.2 Flex/Max, Seedream, HiDream, Ideogram, Recraft, Imagen, Kling/WAN/Hailuo/Veo variants); Runway listed in Settings → Inference engine; Luma Dream Machine (Ray) as an optional clip-only engine when configured.
- **A11y / CI:** light-theme contrast tokens for Film mobile chrome; Outfit file inputs labeled; Play dogfood + Day heading + settings remount flakes hardened.

## [v1.8.0] - 2026-09-16

- **Play honesty:** first Cut celebrates with manual Watch (no auto soft-advance); Story stays locked until first film on `/play` and Outfit More; unstamped Save CTA deep-links Day instead of empty Cast Films.
- **Look → Outfit → Day:** Outfit Keep seeds Day plate (kit lock); Look Extract can clear/regenerate Outfit plate; campaign/UI vocabulary uses Look / Outfit / Day / Story (routes stay `/moodboard`, `/fitting`, `/story`).
- **Quieter chrome:** Engine / Settings behind header popover; model pickers behind Change.
- **Starter / jump-in:** sample reel, demo stills, auto-queue Day for first film.
- **Mobile Studio:** soft-advance, Day parity, celebrate / cut-coach alignment with desk.
- **Wardrobe:** RealVis garment thumbs + shared kit picker — full catalog packshots generated (commit with 1.8 tag).
- **Secondary:** LTX-2.3, HunyuanVideo 1.5, Klein 9B KV, and Seedance cloud presets landed on main (not the release theme).
- **CI:** play e2e aligned to Outfit rename, Day stills ownership (`stillsCharacterId`), first-cut celebrate, and ffmpeg-503 playbook when browser encode is unavailable.

## [v1.7.0] - 2026-09-13

- Rename GitHub repo and npm package to **`castcut`** (docs, badges, GHCR/Docker Hub image names, Pages URL, release Docker `--name`). Local data dirs, plugin channel ids, and desktop bundle id stay on legacy Prompt Studio paths.
- Dashboard: stop saying **Stalled at Moodboard** after a look pack is extracted — advance campaign on extract/save, and treat a staged look pack as Moodboard-complete for stall heuristics.
- Moodboard / Comfy queue: ignore overlapping Queue clicks with a synchronous in-flight lock (React `busy` alone still allowed a second submit before re-render).
- Gallery: fix navigation around large / multiple experiment blocks — accurate page ranges for weighted pagination, hide dead pager when only one page, remasure virtualized rows when experiment blocks expand/collapse, keep blocks at anchor order for review N/P, scroll virtualized focus targets into range, virtualize cards inside large expanded experiments, and sync the gallery page when lightbox focuses an off-page entry.
- Rename display brand to **Castcut**. Comfy output prefixes and enrich meta titles use Castcut; legacy Prompt Studio enrich markers still recognized.
- Repo hygiene: stop tracking `.prompt-studio-data/auth/*.imported` (local admin password hash + usage leftovers); add GitHub issue templates; clarify Runway as partial (not in Settings picker).
- Fix **Always include wardrobe** being locked when Seed LLM ingredients is off — the two toggles are independent again.
- Product focus: README + docs reposition as local AI image/video studio; welcome **What do you want to make?** goals; Play/Studio/Full framed as Make/Control/Build; Generate goal model chips (Photoreal / Illustration / Edit / Video); Dashboard Heal & Mobile Studio CTAs; freeze new integrations for now.
- Play empty Cast: inline **Create character** (Create & continue to Moodboard); Cast roster empty CTA points at Play instead of Roleplay-first.
- Fix Play create character inheriting the previous Cast look (blank record, clear face lock / wardrobe / session look pack / Moodboard tiles; tighten staged look-pack reuse to matching character ids).

## [v1.6.2] - 2026-09-12

- Play loop speed: Day Queue-all + Animate-all submit in parallel; Play/Simple Day stills use draft quality and skip lint; Moodboard handoffs reuse staged look pack (no second vision pass); Fitting kit previews queue concurrently; stall/resume CTAs carry `from=look` + wardrobe; Day cut marks campaign complete on Day (Roleplay optional) with Watch/Save on Cast primary.
- Fix workflow editor Parse JSON race (read live textarea so fast paste+click is not empty) and give loading shells `role="status"` for axe `aria-prohibited-attr`.

## [v1.6.1] - 2026-09-11

- Product focus: Play film loop is the first-run workspace default; README / docs lead with Cast → Moodboard → Fitting → Day → Roleplay → Gallery.
- Security: fail closed when auth is on without `PROMPT_SESSION_SECRET` / `PROMPT_ADMIN_PASSWORD`, or when auth is off on a network-exposed bind (`PROMPT_EXPOSED`, `0.0.0.0`/`::`, or non-loopback `PROMPT_API_URL`). Escape hatch: `PROMPT_ALLOW_INSECURE_AUTH=1`. Compose `--profile exposed` sets `PROMPT_EXPOSED=true`.
- Scope: park Topics / Audio / Mesh / Logo under sidebar **Extras** (collapsed in Studio); legacy Pet/Fantasy/Background stay command-palette aliases.
- Diffusers: declare optional stills sidecar only — further parity beyond documented stills is parked; Play film stays Comfy/cloud.
- Hygiene: rename npm package to `llm-prompt-studio`, remove dual `pnpm-lock.yaml`, drop broken README hero `<img>`, delete `_to_delete/` junk.
- Docs: architecture Diffusers backend notes `ImageScale` / `ResizeImage` / `ImageScaleToTotalPixels` on ref paths, passthrough UI nodes, and Comfy-fallback queue tagging (`formatDiffusersQueueRouting`); Dynamic VRAM / AIMDO stays a parked non-goal.
- Diffusers engine: allow `ImageScaleToTotalPixels` on ref paths (Studio Qwen/Flux enrich megapixel scale before VAEEncode/ReferenceLatent).
- Diffusers → Comfy queue honesty: tag `comfy-fallback` + reason when Diffusers classify/queue declines, and toast/status use the backend that actually accepted the job (not the preferred Diffusers engine id).
- Diffusers engine: assemble classic FLUX.1 offline when gated `FLUX.1-dev` hub shell is missing (Comfy T5 + openai CLIP tokenizers); attach `Qwen2VLProcessor` before Qwen Image Edit `from_pipe`.
- Diffusers engine: fix Flux2-Klein TE device mismatch under unet-resident / group-offload (pre-encode on TE device, pass `prompt_embeds`); wake VAE for ReferenceLatent / inpaint condition encode.
- Diffusers engine: restore VAE/TE bf16 after Flux2-Klein `from_pipe` inpaint (avoids bf16 input vs float32 bias).
- Diffusers engine: GPU smoke coverage for FluxGuidance, Klein ReferenceLatent edit, Klein inpaint, and Qwen Image Edit (`python scripts/gpu_smoke_test.py new`).
- Diffusers engine: finishing soft stills gaps — `ImageSharpen`, `SaveImageAdvanced`/`SaveImageExtended`, basic `IPAdapter` (not only Advanced), single-image Edit-Plus × inpaint (multi-ref Edit-Plus+inpaint stays Comfy). Hard non-goals remain: PuLID, FaceDetailer, Klein ControlNet / strength img2img, Qwen Edit+ControlNet, LatentUpscale multi-pass, SD3/Boogu/GGUF/UltimateSDUpscale, Dynamic VRAM.
- Diffusers engine: collect `LoraLoader|pysssss` (and other `LoraLoader|*` UI variants); treat `LoadImageOutput` like LoadImage; allow `MarkdownNote` / `Reroute` passthrough.
- Diffusers engine: allow `ImageScale` / `ResizeImage` on ref paths (Studio Compose LoadImage→scale→VAEEncode) and passthrough `Note` / `ConditioningZeroOut` (empty negative).
- Diffusers engine: Flux `FluxGuidance` + `EmptySD3LatentImage` (Studio UltraReal / FLUX.1 scaffolds) — `FluxGuidance.guidance` maps to Diffusers `guidance_scale` (not KSampler.cfg).
- Diffusers engine: Qwen Image Edit Compose via `ReferenceLatent` → VAEEncode → LoadImage (Studio EmptySD3Latent + denoise 1); Edit-Plus now collects `image4`.
- Diffusers engine: Flux2-Klein `ReferenceLatent` + `EmptyFlux2LatentImage` instruction edit (Studio Compose/Refine) via `Flux2KleinPipeline(image=…)`; multi-ref chains supported. Distinct from strength img2img (still Comfy). Klein ControlNet stays Comfy.
- Diffusers engine: Qwen Image Edit × inpaint via `QwenImageEditInpaintPipeline` (single-image `TextEncodeQwenImageEdit` + mask); Edit-Plus + inpaint stays Comfy.
- Diffusers engine: Qwen Image Edit / Edit-Plus via `QwenImageEditPipeline` / `QwenImageEditPlusPipeline` (`TextEncodeQwenImageEdit` + linked LoadImage refs); edit encoder without images stays plain txt2img.
- Diffusers engine: Flux2-Klein inpaint via Diffusers `Flux2KleinInpaintPipeline`; classic Flux non-CN img2img/inpaint now correctly `from_pipe`s to `FluxImg2ImgPipeline` / `FluxInpaintPipeline`. Klein plain img2img (no mask) and Klein ControlNet stay Comfy.
- Diffusers engine: Qwen plain Union/Canny ControlNet × img2img via vendored `QwenImageControlNetImg2ImgPipeline` (Diffusers has no classical CN+img2img class yet); InstantX mask-inpaint CN stays inpaint-only.
- Diffusers engine: SDXL InstantID × inpaint via InstantX community `StableDiffusionXLInstantIDInpaintPipeline` (image=init, mask_image=mask, control_image=keypoints).
- Diffusers engine: SDXL InstantID × img2img via InstantX `StableDiffusionXLInstantIDImg2ImgPipeline`.
- Diffusers engine: native SDXL InstantID (`InstantIDModelLoader` / `ApplyInstantID` + InsightFace antelopev2 + InstantX IdentityNet); mutually exclusive with IP-Adapter / extra ControlNetApply; txt2img + img2img + inpaint. PuLID/FaceDetailer stay Comfy.
- Diffusers engine: Qwen stacked plain ControlNetApply chains via `QwenImageMultiControlNetModel` (txt2img); InstantX mask-inpaint CN stays single-only.
- Diffusers engine: classic Flux stacked ControlNetApply chains via `FluxMultiControlNetModel` (or one InstantX Union file with multiple `control_mode`s).
- Diffusers engine: SDXL stacked ControlNetApply chains (Studio multi-ref ControlNet) via `MultiControlNetModel`, or one Union checkpoint with multiple `control_image`/`control_mode` entries.
- Diffusers engine: ControlNet preprocessors for lineart / anime lineart / soft-edge (HED) / normal (BAE) / MLSD via `controlnet-aux`, plus Comfy class aliases (`OpenposePreprocessor`, `DepthAnythingPreprocessor`, …); xinsir Union `control_mode` maps softedge→2 / lineart·mlsd→3 / normal→4.
- Diffusers engine: Qwen InstantX ControlNet-Inpainting (mask-channel) via `QwenImageControlNetInpaintPipeline` (inpaint graphs).
- Diffusers engine: classic Flux ControlNet × img2img/inpaint (InstantX Union `control_mode` mapped canny→0 / depth→2 / pose→4).
- Diffusers engine: SDXL ControlNet × img2img/inpaint and IP-Adapter × txt2img/img2img/inpaint (± ControlNet) compile natively (plain/Union).
- Diffusers engine: native SDXL IP-Adapter identity lock (`IPAdapterModelLoader` / `IPAdapterAdvanced`); FaceID/PuLID Comfy drop-ins fall back to hub Plus weights; InstantID/PuLID/FaceDetailer stay on Comfy.
- Diffusers engine: native Final/Max enrich polish — `UpscaleModelLoader` / `ImageUpscaleWithModel` via Spandrel (Comfy `upscale_models/*.pth`) plus `ImageScaleBy` / `ImageBlur`.
- Diffusers engine: Flux T5 `t5xxl_*_fp8_scaled` loads locally via `.scale_weight` dequant (no hub TE2 re-download); ControlNet pose (`DWPreprocessor` / OpenPose) and depth (`DepthAnythingV2Preprocessor` / MiDaS) compile natively with `controlnet-aux`; Union `control_mode` maps openpose→0 / depth→1 / canny→3.
- Diffusers engine: load Comfy `qwen_2.5_vl_7b_fp8_scaled.safetensors` by dequantizing per-layer `.scale_weight` into the pipeline dtype (no hub bf16 re-download when CLIPLoader points at the smaller file).
- Diffusers engine: native Canny/OpenPose/depth ControlNet for SDXL + classic Flux + Qwen, with safetensors-header sniffing to auto-detect "Union" checkpoints (ControlNetUnionModel + control_mode), reject unsupported XLabs-style Flux ControlNets and DiffSynth-style Qwen ControlNet "model patches" up front instead of failing deep in a torch error, and reject the mask-conditioned Qwen ControlNet-Inpainting checkpoint variant (unverified pipeline signature) in favor of the plain Union/Canny one; native inpaint for Flux + Qwen (previously SDXL-only). Flux2-Klein ControlNet/inpaint, InstantID/PuLID, FaceDetailer, and video stay on ComfyUI (SDXL IP-Adapter is native — see Unreleased IP-Adapter note).
- Diffusers engine: fix ControlNetUnionModel/FluxControlNetModel/QwenImageControlNetModel failing to load on diffusers releases where `.from_single_file()` doesn't cover those classes ("FromOriginalModelMixin is currently only compatible with [...]") — found via GPU smoke test on real checkpoints. Falls back to fetching the small hub config and loading the already-local checkpoint's weights into it, verifying the state dict actually matches before use.
- Diffusers engine: add `scripts/gpu_smoke_test.py`, a manual (non-unittest) smoke test that runs the SDXL/Flux/Qwen ControlNet and Flux/Qwen inpaint code paths against real checkpoints on a real GPU.
- Diffusers engine: fix two GPU-smoke-test-found bugs in Qwen img2img/inpaint — the VAE was force-parked to CPU before the text-encoder step and never moved back for img2img/inpaint (needs it resident on GPU to encode the init image mid-call), and a silent "fall back to prompt=" on any text-encoder-embed failure could re-run encode_prompt() with the encoder stuck on CPU, producing float32 embeddings that crashed deep in the transformer with a dtype mismatch. Both paths now fail loud with the real error instead. Also fixed the smoke test itself pointing Qwen tests at the fp8-scaled text encoder file, which the drop-in loader always rejects by design — switched to the bf16 file.
- Compose: multi-image Transfer scan — vision-reads filled slots and writes a transfer instruction (pose/people, people→pose+scene, outfit, background, style/light, hair, expression recipes).

## [v1.6.0] - 2026-09-06

- Desktop: Arch-safe `.deb` install script (`desktop/scripts/install-from-deb.sh`); first launch auto-runs Heal & ready (`?heal=1`).
- Cast LoRA flywheel: keeper strip, train progress bar, faster poll while running, Prove-it Gallery deep-link.
- Play film: ffmpeg/assemble failures route through the queue failure playbook on Day, Roleplay, and mobile; e2e covers assemble 503.
- Plugins: install denoise example to server, auto-sync after install, PROMPT_DATA_DIR readiness note.
- Diffusers: stills-only (no longer labeled experimental); ensure-on-select via `/api/diffusers/ensure`.

## [v1.5.5] - 2026-09-05

- Linux AppImage: un-bundle libwayland* and stop forcing GDK_BACKEND=x11 so host Mesa/EGL can use DMA-BUF without the slow WEBKIT_DISABLE_DMABUF_RENDERER hammer.
- Docs: prefer Linux `.deb` (system WebKit/Skia GPU) over AppImage on rolling distros.

## [v1.5.4] - 2026-09-05

- Fix Linux AppImage black-window crash by defaulting WEBKIT_DISABLE_DMABUF_RENDERER=1 before WebKit init.

## [v1.5.3] - 2026-09-05

- fix: stage only CPU onnxruntime libs for desktop AppImage

## [v1.5.2] - 2026-09-05

- Fix Linux AppImage packaging: vendor onnxruntime native libs into the desktop stage, set NO_STRIP/ARCH for linuxdeploy, and upload .deb even if AppImage fails.

## [v1.5.1] - 2026-09-05

- Ship a Linux `.AppImage` desktop artifact alongside `.deb` on GitHub Releases.
- Fix clothing-mutations test typings and silence LoRA turbopack path-tracing warnings so `pnpm run build` typechecks cleanly.

## [v1.5.0] - 2026-09-05

- Server film encode via `/api/film/assemble` (ffmpeg H.264/AAC) for Day, Roleplay Cut, and gallery stitch, with clearer errors and a credentialed browser fallback.
- Cast LoRA flywheel: Export → Train writes datasets under `PROMPT_DATA_DIR`, durable jobs in SQLite, register/pin into Comfy, and prove-it validation stills.
- Runway as a first-class cloud engine (Gen-4 stills, Gen-4.5 T2V/I2V, Aleph continue).
- Mobile Studio `/m` as a phone-first Capture → Moodboard → Fitting → Day → Play loop with Cut/Save to Cast.
- Compose cloud identity: expanded multi-ref registry and honest face-ref vs prompt-identity paths.
- Server plugins under `PROMPT_DATA_DIR/plugins` with privileged Comfy queue-preflight/post hooks and a richer iframe host protocol.
- Fix gallery stitch CORS by resolving gallery/Comfy/cloud clip bytes in-process on the server.
- Restyle and expand GitHub Pages docs for Castcut.
- Broad unit-test coverage sweep across `src/lib` (auth, film, gallery, engines, and more).
- Maintenance: static-import `listUsers` in server user maintenance so CI mocks stay consistent; consolidate shared helpers and mega-file decompositions.

## [v1.4.21] - 2026-08-28

- Tighten Play stall CTAs and queue failure playbook deep-links.
- Lazy-load keyboard shortcuts help and optimize dexie imports.
- Split remaining near-mega tools and add first-film funnel e2e.
- Align size-limit peer deps so Release npm ci resolves.
- Document aggregate client chunk size budget for npm run size.
- Ship Play stall CTAs, queue failure e2e, and workflow save/queue coverage.
- Finish full mega-file decomposition across tools, hooks, nav, and settings.
- Split prompt-result and gallery hooks, add Play funnel stall metrics.
- Add FittingRoomToolSections omitted from mega-file decomposition commit.
- Decompose all remaining component mega-files into orchestrators and sections.
- Finish mega-file decomposition with grouped gallery props and tool orchestrators.
- Extract video model sync and roleplay bio/scene/session hooks.
- Extract gallery lightbox/status/auxiliary slots and video result section.
- Extract gallery filters/grid sections and video form hooks.
- Extract video scaffold and gallery bulk toolbar sections.
- Extract video queue hook and gallery panel cap/modals slots.
- Remove unused imports after RoleplayTool hook extraction.
- Decompose RoleplayTool into reference, beat queue, and deep-link hooks.
- Fix vision scan on video clips and harden large image uploads.
- Extract useGalleryPanelOrchestration from ComfyUiGalleryPanel.
- Extract ImageLightbox shell, header, and slide chrome bindings.
- Extract shared ImageLightbox bottom chrome component.
- Extract gallery panel body and lightbox presentation hook.
- Extract generation settings hook and gallery card renderer.
- Extract shared tool model/workflow hook and gallery lightbox bindings.
- Extract gallery display plan and recovery hooks from panel.
- Extract ImageLightbox slide, stage, filmstrip, and nav components.
- Extract lightbox stage and gallery browse hooks; fix ref lint.
- Extract fitting queue and lightbox keyboard hooks; harden release push.
- Extract gallery filters/lightbox hook and SharedTool advanced stack.
- Decompose lightbox/gallery mega UI and harden heal e2e rails.
- Close the post-film habit loop and fail-fast ops e2e in CI.
- Make Play metrics actionable and harden ops e2e rails.
- Split mega UI modules, add ops e2e, and harden catalog/compose hygiene.
- Tighten Play first-film path, mobile companion, and exposed auth defaults.
- Fix Settings e2e strict-mode from locator.or().
- Close Play finished-state loop after Day/Roleplay Cut.
- Stop re-calling revealFullSettings after opening ComfyUI tab.
- Eager-load CommandPalette when Playwright is enabled.
- Harden smoke e2e against CommandPalette mount races.
- Fix automation e2e strict-mode on Scheduled batch Auto-queue.
- Close Play Cut loop with Roleplay deep-links and funnel metrics.
- Fix Play e2e strict-mode and deepen Cut→Cast film paths.
- Let any Cast continue in Roleplay and keep campaign steps in sync.
- Close Keep→Day, Cut→Cast, and mobile desk gaps before v1.4.8.
- Harden Play campaign sync, resume, share UX, and onboarding funnel.
- Surface Play film metrics and make share, resume, and handoffs durable.
- Track first-film success and tighten Play resume, import, and CI.
- Harden the Play loop with campaign e2e, look-pack share, and clearer IA.
- Fix Play typing, look-pack handoffs, and draft queue param gaps.
- Fix Moodboard tile label and notes eating Space while typing.
- Add Play campaign and fast Fitting Room draft kit previews.
- Finish Play Fitting, Day, and Moodboard beyond the stills MVP.
- Add cancel controls to the system tray and generating status panel.
- Exclude profession kits from non-work wardrobe rolls.
- Fix e2e strict-mode locators and mount shell immediately under Playwright.
- Harden Queue, Gallery, and Heal against real multi-GPU flakiness.
- Harden vision uploads, slim Simple nav, and clarify the first-run loop.
- Add Logo tool with instant SVG export and raster prompt queue.
- Fix wardrobe catalog key order for production typecheck.
- Add Play Fitting Room, Day Planner, and Moodboard tools.
- Housekeeping: canonical repo metadata, CI fixes, drop violet accent type.
- Extend calm UX: first-run auto-queue, palette context, mobile filters.
- Calm UI chrome: quieter galleries, flatter motion, brand accents.
- Improve first-run UX, gallery discovery, and live job feedback.
- Persist gallery page across nav and reload; UX cohesion pass.
- Fix missing shouldSkipGalleryThumbProxy import in view route.
- Add gallery groups, audio/3D media, vision scan, and workspace polish.
- Fix LoRA id collisions and spoofable rate-limit key; parallelize gallery/dataset export fetches and cache catalog search
- Add version-check routine that alerts on new releases
- Fix N+1 sequential API calls, auth gaps, and gallery data-integrity bugs; resolve experiment-block pagination sticking
- various bug fixes and optimizations
- Add video stitching for gallery clips with range-request streaming and a media-request rate limit
- Fix gallery lineage grouping, poll-resume masking, and queue-run ID collisions; trim dataset export overcounting and cache/prefetch overhead
- Close Roleplay episodes at 12 panels instead of dropping old beats.
- Keep clip queues on video graphs instead of the still-image picker.
- Stop treating ComfyUI canvas Note nodes as missing custom packs.
- Queue roleplay clip scenes as T2V instead of generating a still first.
- Queue txt2img when an edit workflow has no source image.
- Give roleplay clips a still-style regenerate instead of inheriting the last frame.
- Add a vision scan on Video I2V first frames.
- Make Play continuity honest: story forks, Cast restore, and Fal extend.
- Point Docker install snippets at the GHCR semver tag (1.1.0), not the git tag (v1.1.0).
- Allow republishing an existing release tag so a GitHub 503 on release create does not skip desktop and Docker.
- Skip hovering the Exact graph badge in gallery e2e; the card image intercepts pointer events.
- Unblock gallery exact-replay e2e by asserting the status toast instead of a Comfy POST that preflight never reaches.
- Make gallery exact-replay e2e wait on the Comfy POST and a stable status node.
- Add Play workspace and play generated clips in place of flattened stills.
- Queue LTX Video on euler/simple and a separate T5 CLIPLoader so distilled checkpoints no longer fail on KSampler scheduler ltxv or CLIP None.
- Add Install rows for WAN Rapid AIO SFW, Lightning 4-step high-noise LoRAs, and current LTX 0.9.8 distilled checkpoints.
- Point public links and the Docker image name at llm-prompt-studio so Releases, GHCR, and the docs site use the same repo.
- Fall back to a built-in video I2V graph when the selected workflow is stills-only, and load Hunyuan/WAN diffusion UNETs through UNET+CLIP+VAE instead of CheckpointLoaderSimple.
- Give Video and Gallery the same Fal extend vs last-frame continue as Roleplay, wire documented Grok and Gemini video, and match Settings and docs to that matrix.
- Call documented Fal LTX extend for public parent clips, stamp the already-cut Roleplay film on Save to Cast, and add Replicate LTX presets.
- Let a Roleplay story become a film, tell the truth about last-frame I2V and cloud identity lock, and wire documented Fal LTX, Grok Imagine, and Veo clip presets.
- Finish leftover clip and Compose follow-through so Lightning packs, Roleplay T2V, Replicate clips, and cloud multi-ref match what the UI claims.
- Close the clip loop: Fal T2V, still-to-video handoff, and Compose Image 2 staying Image 2.
- Close the Cast LoRA flywheel and stop Compose leftover from landing on a character.
- Let a character's reel become a film: watch, cut, assemble, and take it home.
- Keep Cast in sync with Roleplay: stamp the right character, and let you remove one.
- Turn Roleplay into a film reel: clip beats, extend lineage, and Fal I2V.
- Make the character the project: home, looks, and keeper-to-LoRA.
- Unify identity into Character OS and close still-to-video and cloud img2img loops.
- qwen 2511 default text encoder fix
- Make first-run Connection → Generate → Queue → Gallery obvious.
- Fix Settings e2e flakes and ship Linux desktop as .deb only.
- Ship Linux .deb even when AppImage linuxdeploy fails in CI.
- Stop tracking local studio.sqlite so machine data stays off the remote.
- Enable GitHub Pages and publish docs on main.
- Fix macOS desktop hang by resolving the bundled Node sidecar and server path.
- Fix Linux desktop bundling, first-run setup, and Settings deep-link e2e.
- Pin Tauri crates to published versions so desktop CI can resolve.
- Gate adult roleplay behind the NSFW env flags and add a Tauri desktop release.
- comfyui branding adjust
- more role play bugs
- more role play tweaks
- Add a roleplay session library and use the stock Qwen 2.5-VL clip filename.
- more role playing
- more roleplay tone options
- upload your own files to gallery
- report a bug link
- roleplay retry
- Export static Next.js route runtime for OpenAI, Gemini, and Grok.
- Add ChatGPT, Gemini, and Grok as cloud txt2img engines.
- Treat missing LoRA previews as empty instead of 404.
- Add Replicate as a second cloud txt2img engine beside Fal.
- Add Fal as a cloud txt2img engine beside ComfyUI.
- more ci errors
- ci errors
- subject isolation problem
- Skip Husky during Docker npm ci so release images can build.
- Add a Release workflow so v* tags publish GitHub Releases and GHCR images.
- hopefully last role play tweaks
- ci e2e errors
- basic mobile first options
- more role play
- role play i2i t2i switch
- more role play tweaks
- more role play options
- roleplay forking issue
- ci test fixes
- CI fix
- readme update
- more roleplay options
- extra role play tone
- download story
- role play feature
- Sit Alerts beside the sidebar Connected chip so it does not spend a whole footer row.
- Let a browser pick OpenRouter or Groq with its own key so generation is not stuck on a local LLM.
- Put model, quality, last look, and a locked face in a session strip, hide the rest behind Advanced, and make Queue the one result action.
- Land gallery actions on the still's tool, persist thumbs and locked faces, and keep looks on a new browser.
- Re-upload a locked face when its host is down, show the still's negative on Generate, and carry the stack into Variations.
- Pin identity queues to the host that has the face, restore sampler and size with the stack, and send prompt plus stack from the gallery.
- Close the remaining Generate loops: lock a still as the face, pull the server session, and save a look from a keeper.
- Restore a still's Generate stack, treat SQLite as the live gallery, and lock identity from the sidebar.
- Show pool queue depth and per-host Heal progress.
- Wait for ComfyUI after restart and walk the pool for imports.
- Finish Manager install, jobs polling, and host-import loops.
- Close the remaining ComfyUI product loops.
- even tighter comfyui api integration
- tighter comfyui api integration
- backend json to sqllite migration
- qwen 2512 tweaks
- lora filter and downloader
- e2e test fixes
- minor tweaks
- Document Heal & ready, second GPU, backup v5, and invite SMTP.
- Let operators add a GPU, restore a studio, and invite users from Settings.
- Put remaining operator knobs in Settings and harden pool failover.
- last round of gallery features
- code cleanup
- just for fun
- backend persistence
- klen 9b distilled tweaks
- Unify remaining UI chrome onto design tokens.
- aesthetic leveling
- flux2 klein optimizations
- image upscale problems
- model scaffolding adjust
- Fix gallery lightbox e2e deep-link race and Compose pick CTA layout.
- Close remaining Prompt→Queue→Edit workflow gaps and fix gallery selection checks.
- Unify edit/media handoffs with Ctrl+Enter, Studio routing, and continue-edit parity.
- Tighten Prompt/Scene/Edit handoffs, recipes, and continue-edit flow.
- Add gallery facets, bulk rate, shareable views, and param diffs.
- Polish lightbox actions rail, note badges, and CORS-safe histograms.
- Add compact lightbox actions, seed variations, and review notes.
- Expand lightbox with pair/B-A modes, deep links, and overflow-safe chrome.
- Overhaul lightbox: review chrome, zoom/pan, and gallery entry actions.
- Overhaul gallery: crown winners, experiment clusters, and recovery UX.
- Fix experiments layout, expand asset downloads, and slim Settings.
- Stabilize remaining flaky e2e assertions.
- Align e2e expectations with current tool titles and Studio mode.
- Fix gallery e2e when workspace defaults to Simple.
- Add history density, gallery restore, and reliability UX loops.
- Fix history virtualization and denser gallery layout.
- Add reliability strip, graph byte budgets, and setup funnel metrics.
- Harden settings sync, queue playbooks, gallery hygiene, and plugin allowlist.
- Surface exact-replay, lineage filters, and stronger failure routing.
- Add settings sidecars, gallery workflow replay, and queue playbooks.
- Add setup, plugin queue, editor, and media reliability improvements.
- bug fixes
- Document gallery compare modal decomposition in features.
- Decompose gallery panel: compare modal, paginator, and handlers hook.
- Wire Settings prompt recipe runner to /api/recipes/run.
- Add vision-rank observability metrics and wire recipe panels to API.
- Complete vision-rank automation and collab sprint expansions.
- Add ComfyUI pool load balancing by queue depth.
- Wire vision best-of-N, collab apply, and automation parity.
- Document collab persistence and experiment virtualization in features.
- Add collab persistence, LTX I2V splice, and experiment virtualization.
- Expand automation hub, gallery caps, and client-safe best-of-N.
- Add deferred img2img, scaffolds, and virtualized history.
- Wire per-model LoRA overrides, backup v4, and automation backlog.
- Expand adult generator UX, session recipes, and automation hooks.
- Add env-gated adult generator plugin with 126 presets.
- lora stack optimization
- Add inline model and clip strength controls to LoRA stack picker.
- Increase prompt history cap to 500 and paginate Studio history tab.
- Final UX polish: canonical labels, lean gallery, hub copy.
- Extract all remaining Studio tabs as lazy modules.
- Split Settings and Studio tabs for leaner bundles.
- Lean Gallery and scene tools; unify hub page copy.
- Unify lean UX: design tokens, lazy Studio tabs, Simple descriptions.
- more UI/UX
- UI/UX pass again
- more UI/UX
- UI/UX overhaul
- UI/UX changes
- boogu turbo problems
- z-image and boogu native support
- toast and system tray location merge
- auto-retry failed downloads
- system tray bug fixes
- Boogu Image-Edit initial support
- z-image compose integration
- initial z-image support
- app wide system activity tray
- gallery fixes cleanups UX and code
- github docs deploy fix
- readme cleanup
- Fix TypeScript errors blocking CI build
- fix ci failures
- compose image prompt syntax adjust
- more compose templates
- more compose tweaks
- denoise and compose templates
- more bug fixes
- klein 9b distilled tweaks
- qwen compose workflow mods
- gallery tweaks
- image scaling issue
- denoise overiride fix
- denoise override settings
- new seed update
- anatomy features adjust
- list selected loras
- klein enhance node options
- kleign enhance other bugs and features
- ksampler overrides shared settings cleanup
- tab sync, poller auth gate, onboarding gating, command palette fixes, etc.
- minor bug fixes
- more ci test fixes
- anatomy guard tweaks
- e2e ci fixes
- optimization fixes
- bug fixes
- playright fix
- ci error fixes
- gallery download original option
- gallery mods
- error fixes and optimizations
- bug fixes
- more performance optimizations
- performance optimizations
- prettier
- small optimizations
- fix tests
- yep, more bugs
- sqaushing a bunch of bugs
- more tweaks
- klein 9b distilled tweaks
- ci errors fix
- gallery tweaks
- flux.2 kleign 9b base optimizations
- UltraReal Fine-Tune v4 checkpoint local app support
- flux.2 klein 9b base optimizations
- gallery, topics, and other various fixes
- fix app load themeColor viewport warning
- default aio and fix ci errors
- klein compose support
- qwen rapid aio lora fix
- qwen rapid aio fix
- qwen 2512 lightening tweak
- gen prompt tweaks
- Fix Turbopack panic from Diffusers .venv symlinks under the Next tree.
- Fix CI typecheck on storage-merge and keep Diffusers autostart out of NFT.
- more test fixes
- diffuser (left at experimental), various
- more diffusers debug
- Add Diffusers multi-checkpoint listing and Studio picker.
- diffusers v1
- sdxl diffusers
- diffuser build in progress
- gallery lora seed fix
- minor fixes
- docs
- refine error fix
- qwen lora load fix
- fix soft-pass denoise typing blocking CI build
- more pipeline optimizations
- new user onboarding
- gallery soft second pass option
- downloader expansion
- wardrobe rebuild
- image and video quality optimizations
- wan rapid aio gallery select bug
- video gen edits
- more test fixes
- wan lighting model
- ci test fix
- new per model lora system and various bug fix
- pm2 config file
- final optimization and debug
- final debug, I hope
- various
- nearly comlete
- ui sprint
- final feature sprint
- another feature spring
- various fixes and features
- Lora library
- bunch of new stuff
- workflow system auto-scaffolding
- many new features
- another round of features
- real time latent image
- another big round of features
- many new features
- settings
- prompt optimization
- various tweaks
- pipeline optimizations
- pipeline tweaks
- image and gallery tweaks
- gallery remove selected
- gallery image optimizations
- more ui including gallery
- more ui
- more ui
- more ui changes
- ui changes
- image gen optimization
- app optimizations
- more optimizations
- more optimizations
- many tweaks
- prompt queue bug
- ci test fix
- minor stuff
- clothing fixes
- more app optimizations
- live comfyui job progress update
- app optimizations and fixes
- more pipeline optimizations
- copmfyui pipeline optimizations
- error fixes
- more pipeline stuff
- pipeline cleanup
- lots of fixes
- more features and fixes
- various fixes
- Add model-aware workflow optimize, health actions, and ControlNet patching.
- Close reliability gaps: sidecar parity, loader health, and gallery workflows.
- Add gallery lineage UX, workflow health audit, and rating-driven negatives.
- Extend gallery upscale workflow with bulk actions, lineage, and minimal refine.
- Upscale gallery outputs on high ratings instead of re-rolling seeds.
- Fix 5★ gallery auto-requeue failures and expand loader map defaults.
- Harden workflow takeover defaults for Final/Max quality pipelines.
- lost of new stuff
- auto select workflow based on image model selection
- various fixes
- more fixes and tweaks
- fixes and optimizations
- gallery optimization
- error fixes and optimizations
- error repair
- more features
- more features
- more features and cleanup
- app background
- more features
- more features
- user system fixes
- user system
- fixes and features
- cleanup and more features
- more fixes
- more features and fixes
- more new features
- security fixes and updates
- Update README.md
- even more features
- yep more features
- yep more features
- more features
- more features
- more new features
- more new features
- more features
- more cleanup
- more cleanup
- cleanup
- fantasy framing options
- fantasy clothing
- fantasy scene generator
- pet scene generator
- more gallery stuff
- even more tweaks
- more tweaks
- more tweaks
- more options
- more fixes
- ui/ux changes
- sport related fixes
- more comfyui workflow options
- ton of new features
- more sports
- sport and sport clothing fixes
- more clothing system optimizations
- more clothing tweaks
- more optimizations
- more random scenes
- even more clothing fixes
- more bug fixes
- more clothing fixes
- more clothing and bug fixes
- more clothing
- scene + gender clothing context
- lots of clothing options
- location cleanup
- even more locations
- now with 2,000 unique locations
- background presets
- exntended character builder options
- image prompt fixes
- more image model fixes
- location fix
- more random locations
- character expansion
- topic generator
- more active action prompt
- more comfyui node problems
- comfy ui tools tweak
- more fixes
- LLM fixes
- custom comfyuui node
- more features
- distinct people fix
- more model support + API
- existing text formatter tool
- model options
- prompt detail options
- multi-person generative options
- more generative variation
- seed variation slider
- seed more variation
- first commit

## [v1.4.20] - 2026-08-28

- Tighten Play stall CTAs and queue failure playbook deep-links.

## [v1.4.19] - 2026-08-28

- Lazy-load keyboard shortcuts help and optimize dexie imports.
- Split remaining near-mega tools and add first-film funnel e2e.

## [v1.4.18] - 2026-08-28

- Align size-limit peer deps so Release npm ci resolves.
- Document aggregate client chunk size budget for npm run size.
- Ship Play stall CTAs, queue failure e2e, and workflow save/queue coverage.

## [v1.4.17] - 2026-08-28

- Finish full mega-file decomposition across tools, hooks, nav, and settings.

## [v1.4.16] - 2026-08-28

- Split prompt-result and gallery hooks, add Play funnel stall metrics.
- Add FittingRoomToolSections omitted from mega-file decomposition commit.
- Decompose all remaining component mega-files into orchestrators and sections.
- Finish mega-file decomposition with grouped gallery props and tool orchestrators.
- Extract video model sync and roleplay bio/scene/session hooks.
- Extract gallery lightbox/status/auxiliary slots and video result section.
- Extract gallery filters/grid sections and video form hooks.
- Extract video scaffold and gallery bulk toolbar sections.
- Extract video queue hook and gallery panel cap/modals slots.
- Remove unused imports after RoleplayTool hook extraction.
- Decompose RoleplayTool into reference, beat queue, and deep-link hooks.

## [v1.4.15] - 2026-08-28

- Fix vision scan on video clips and harden large image uploads.

## [v1.4.14] - 2026-08-28

- Extract useGalleryPanelOrchestration from ComfyUiGalleryPanel.
- Extract ImageLightbox shell, header, and slide chrome bindings.

## [v1.4.13] - 2026-08-28

- Extract shared ImageLightbox bottom chrome component.
- Extract gallery panel body and lightbox presentation hook.

## [v1.4.12] - 2026-08-28

- Extract generation settings hook and gallery card renderer.
- Extract shared tool model/workflow hook and gallery lightbox bindings.
- Extract gallery display plan and recovery hooks from panel.
- Extract ImageLightbox slide, stage, filmstrip, and nav components.
- Extract lightbox stage and gallery browse hooks; fix ref lint.

## [v1.4.11] - 2026-08-27

- Extract fitting queue and lightbox keyboard hooks; harden release push.
- Extract gallery filters/lightbox hook and SharedTool advanced stack.
- Decompose lightbox/gallery mega UI and harden heal e2e rails.
- Close the post-film habit loop and fail-fast ops e2e in CI.
- Make Play metrics actionable and harden ops e2e rails.

## [v1.4.10] - 2026-08-27

- Split mega UI modules, add ops e2e, and harden catalog/compose hygiene.
- Tighten Play first-film path, mobile companion, and exposed auth defaults.

## [v1.4.9] - 2026-08-27

- Fix Settings e2e strict-mode from locator.or().
- Close Play finished-state loop after Day/Roleplay Cut.

## [v1.4.8] - 2026-08-27

- Stop re-calling revealFullSettings after opening ComfyUI tab.
- Eager-load CommandPalette when Playwright is enabled.
- Harden smoke e2e against CommandPalette mount races.
- Fix automation e2e strict-mode on Scheduled batch Auto-queue.
- Close Play Cut loop with Roleplay deep-links and funnel metrics.
- Fix Play e2e strict-mode and deepen Cut→Cast film paths.
- Let any Cast continue in Roleplay and keep campaign steps in sync.

## [v1.4.7] - 2026-08-26

- Close Keep→Day, Cut→Cast, and mobile desk gaps before v1.4.8.
- Harden Play campaign sync, resume, share UX, and onboarding funnel.
- Surface Play film metrics and make share, resume, and handoffs durable.
- Track first-film success and tighten Play resume, import, and CI.
- Harden the Play loop with campaign e2e, look-pack share, and clearer IA.
- Fix Play typing, look-pack handoffs, and draft queue param gaps.
- Fix Moodboard tile label and notes eating Space while typing.

## [v1.4.6] - 2026-08-26

- Add Play campaign and fast Fitting Room draft kit previews.

## [v1.4.5] - 2026-08-25

- Finish Play Fitting, Day, and Moodboard beyond the stills MVP.

## [v1.4.4] - 2026-08-25

- Add cancel controls to the system tray and generating status panel.

## [v1.4.3] - 2026-08-25

- Exclude profession kits from non-work wardrobe rolls.
- Fix e2e strict-mode locators and mount shell immediately under Playwright.
- Harden Queue, Gallery, and Heal against real multi-GPU flakiness.

## [v1.4.2] - 2026-08-24

- Harden vision uploads, slim Simple nav, and clarify the first-run loop.

## [v1.4.1] - 2026-08-23

- Add Logo tool with instant SVG export and raster prompt queue.

## [v1.4.0] - 2026-08-23

- Fix wardrobe catalog key order for production typecheck.

## [v1.3.2] - 2026-08-23

- Add Play Fitting Room, Day Planner, and Moodboard tools.

## [v1.3.1] - 2026-08-23

- Housekeeping: canonical repo metadata, CI fixes, drop violet accent type.
- Extend calm UX: first-run auto-queue, palette context, mobile filters.
- Calm UI chrome: quieter galleries, flatter motion, brand accents.
- Improve first-run UX, gallery discovery, and live job feedback.

## [v1.3.0] - 2026-08-21

- Persist gallery page across nav and reload; UX cohesion pass.

## [v1.2.2] - 2026-08-20

- Fix missing shouldSkipGalleryThumbProxy import in view route.
- Add gallery groups, audio/3D media, vision scan, and workspace polish.
- Fix LoRA id collisions and spoofable rate-limit key; parallelize gallery/dataset export fetches and cache catalog search
- Add version-check routine that alerts on new releases

## [v1.2.1] - 2026-08-20

## [v1.2.0] - 2026-08-17

- Fix N+1 sequential API calls, auth gaps, and gallery data-integrity bugs; resolve experiment-block pagination sticking
- various bug fixes and optimizations
- Add video stitching for gallery clips with range-request streaming and a media-request rate limit
- Fix gallery lineage grouping, poll-resume masking, and queue-run ID collisions; trim dataset export overcounting and cache/prefetch overhead
- Close Roleplay episodes at 12 panels instead of dropping old beats.
- Keep clip queues on video graphs instead of the still-image picker.
- Stop treating ComfyUI canvas Note nodes as missing custom packs.
- Queue roleplay clip scenes as T2V instead of generating a still first.
- Queue txt2img when an edit workflow has no source image.
- Give roleplay clips a still-style regenerate instead of inheriting the last frame.
- Add a vision scan on Video I2V first frames.

## [v1.1.0] - 2026-08-17

- Make Play continuity honest: story forks, Cast restore, and Fal extend.
- Point Docker install snippets at the GHCR semver tag (1.1.0), not the git tag (v1.1.0).
- Allow republishing an existing release tag so a GitHub 503 on release create does not skip desktop and Docker.

## [v1.0.2] - 2026-08-17

- Skip hovering the Exact graph badge in gallery e2e; the card image intercepts pointer events.
- Unblock gallery exact-replay e2e by asserting the status toast instead of a Comfy POST that preflight never reaches.
- Make gallery exact-replay e2e wait on the Comfy POST and a stable status node.
- Add Play workspace and play generated clips in place of flattened stills.

## [v1.0.1] - 2026-08-16

- Queue LTX Video on euler/simple and a separate T5 CLIPLoader so distilled checkpoints no longer fail on KSampler scheduler ltxv or CLIP None.
- Add Install rows for WAN Rapid AIO SFW, Lightning 4-step high-noise LoRAs, and current LTX 0.9.8 distilled checkpoints.
- Point public links and the Docker image name at llm-prompt-studio so Releases, GHCR, and the docs site use the same repo.

## [v1.0.0] - 2026-08-16

- Fall back to a built-in video I2V graph when the selected workflow is stills-only, and load Hunyuan/WAN diffusion UNETs through UNET+CLIP+VAE instead of CheckpointLoaderSimple.

## [v0.9.0] - 2026-08-16

- Give Video and Gallery the same Fal extend vs last-frame continue as Roleplay, wire documented Grok and Gemini video, and match Settings and docs to that matrix.

## [v0.8.0] - 2026-08-16

- Call documented Fal LTX extend for public parent clips, stamp the already-cut Roleplay film on Save to Cast, and add Replicate LTX presets.

## [v0.7.0] - 2026-08-16

- Let a Roleplay story become a film, tell the truth about last-frame I2V and cloud identity lock, and wire documented Fal LTX, Grok Imagine, and Veo clip presets.

## [v0.6.0] - 2026-08-16

- Finish leftover clip and Compose follow-through so Lightning packs, Roleplay T2V, Replicate clips, and cloud multi-ref match what the UI claims.

## [v0.5.0] - 2026-08-16

- Close the clip loop: Fal T2V, still-to-video handoff, and Compose Image 2 staying Image 2.

## [v0.4.0] - 2026-08-16

- Close the Cast LoRA flywheel and stop Compose leftover from landing on a character.

## [v0.3.11] - 2026-08-16

- Let a character's reel become a film: watch, cut, assemble, and take it home.

## [v0.3.10] - 2026-08-16

- Keep Cast in sync with Roleplay: stamp the right character, and let you remove one.

## [v0.3.9] - 2026-08-16

- Turn Roleplay into a film reel: clip beats, extend lineage, and Fal I2V.

## [v0.3.8] - 2026-08-16

- Make the character the project: home, looks, and keeper-to-LoRA.

## [v0.3.7] - 2026-08-16

- Unify identity into Character OS and close still-to-video and cloud img2img loops.

## [v0.3.6] - 2026-08-16

- qwen 2511 default text encoder fix

## [v0.3.5] - 2026-08-16

- Make first-run Connection → Generate → Queue → Gallery obvious.

## [v0.3.1] - 2026-08-15

- Fix Settings e2e flakes and ship Linux desktop as .deb only.
- Ship Linux .deb even when AppImage linuxdeploy fails in CI.
- Stop tracking local studio.sqlite so machine data stays off the remote.
- Enable GitHub Pages and publish docs on main.
- Fix macOS desktop hang by resolving the bundled Node sidecar and server path.
- Fix Linux desktop bundling, first-run setup, and Settings deep-link e2e.
- Pin Tauri crates to published versions so desktop CI can resolve.

## [v0.3.0] - 2026-08-14

- Gate adult roleplay behind the NSFW env flags and add a Tauri desktop release.
- comfyui branding adjust
- more role play bugs
- more role play tweaks
- Add a roleplay session library and use the stock Qwen 2.5-VL clip filename.
- more role playing
- more roleplay tone options
- upload your own files to gallery
- report a bug link
- roleplay retry

## [v0.2.0] - 2026-08-14

- Export static Next.js route runtime for OpenAI, Gemini, and Grok.
- Add ChatGPT, Gemini, and Grok as cloud txt2img engines.
- Treat missing LoRA previews as empty instead of 404.
- Add Replicate as a second cloud txt2img engine beside Fal.
- Add Fal as a cloud txt2img engine beside ComfyUI.
- more ci errors
- ci errors
- subject isolation problem
- Skip Husky during Docker npm ci so release images can build.
