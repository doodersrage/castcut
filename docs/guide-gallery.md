# Gallery

Everything you render lands in the **Gallery** (`/gallery` on the desk, **More → Gallery** on a
phone): stills, clips, finished films, sound and 3D files. This guide covers what the Gallery
knows about the film. For the full list of what the Gallery does, see
[Features → Gallery](features.md#gallery).

## Castcut's own copies {#kept-copies}

The Gallery saves its own copy of each finished take, so the take is still there if ComfyUI deletes
its output. Copies are made a few at a time while a Castcut page is open. If you close the page
first, the next one you open in the same browser makes the rest. If some can't be made, one notice
says how many, with **Try again**. You can turn the copies off in **Settings** under **Gallery
backups**.

ComfyUI can use a file name again, for example after its output folder was emptied, or when two films
share a name. A take or film that already has its copy keeps it: the other file is not saved over it,
and one notice says how many takes this was. A film without a copy is not saved with another film's
file.

## Where a file is used {#where-used}

A file in the Gallery is often part of the film: a take on a Shot, the kept take Cut plays, a
picture in a Short or a Story. The Gallery tells you where, so you can tidy up without breaking
anything.

### See where a file is used

- **Desk:** open the file, then **Info**. Under **Where it's used** each place is listed with a
  link that opens it.
- **Phone:** tap a file. **Where it's used** is under its buttons.

The places it checks:

| Place             | What it means                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Kept take**     | The take a Shot keeps (Cut plays it)                                                                                 |
| **Take**          | Another take on a Shot                                                                                               |
| **Master**        | The kept take of a script scene's wide shot, which its other shots are cut from                                      |
| **Cut version**   | Added or pinned in Cut, in the edit now or a saved version, or the kept take of a Shot in a script the version plays |
| **Finished film** | A shot in a film you cut                                                                                             |
| **plate**    | A Cast member's plate or a look's plate, kept stills and standing pictures                                           |
| **Dressed plate**  | The try-on you kept on a look in Outfit                                                                              |
| **Room**          | A script scene's room or a Location's picture                                                                        |
| **Reference**     | Anything else the film holds: a Short still, a Story scene, a season's episode, a Cast member's mood board, bible picture, look views, earlier plates or film cut, a Shot's outfit pictures or the clip it continues from |

### Not used anywhere

**Not used anywhere** (under the row of totals above the grid, and at the top on a phone) shows only
the files no place uses. Finished films aren't listed: nothing uses a film, because it is the
result. While the check runs it says **Checking where files are used…**. If the check can't be
made, or part of it didn't run, it says so and shows nothing as unused. **Check again** asks
again.

### Removing a used file

Removing a file that is used asks first and names every place it's used. Choose
**Remove anyway** or **Cancel**. This works the same from a card's menu, the lightbox, a
selection, the duplicate clean-up and the phone. If the check can't be made, the question says so
and still lets you choose. Removed files wait in **Recently deleted** for 14 days.

Clean-ups that remove many files at once (the Gallery's size limit, **Purge rest** and **Archive &
purge**) don't ask this question yet. They keep favourites, 4★ files, kept takes, plates, the
film's pictures, what the episodes of seasons in this browser use, and a Cast member's mood board,
bible picture, look views, earlier plates and film cut, but not every place listed here. Seasons stay in the browser you made them in, so a clean-up in another browser can still take
their files. Removing a Cast member lets their pictures go about ten minutes later, so **Undo** still
finds them.

A film you keep keeps its shots too, while it can still be cut again (its Cast member is still
there). A film that goes in a clean-up takes its shots with it. At the size limit, finished films, a
film's shots and the clips in a film cut stay while there is room: a tenth of the limit is left for your other
renders, and beyond that the shots used longest ago go first.

**Archive & purge** removes a take only when all its pictures are in the ZIP. A take stays in the
Gallery when a picture couldn't be read, when the server keeps a picture the Gallery entry doesn't
list, when it has pictures but didn't finish, or when the app has no record of the job that made
it. The message at the end says how many were kept and why.

A ZIP is made without the takes the adult check holds, those still waiting for their check, and
those that can't be checked just then. It says how many. They stay in the Gallery, and **Archive &
purge** doesn't remove them. If no take is left for it, no ZIP is made, and it says why.

Nothing is removed until the whole ZIP has downloaded and you've said it's saved. Castcut then asks
**Is the ZIP saved?** Check that the ZIP is in your downloads and opens, then choose **Remove**, or
**Keep them** to leave everything in the Gallery. Only the newest 200 removed files can be restored
from **Recently deleted**. A take you favourite, rate or use while the ZIP is being made stays.

If the download stops partway, nothing is removed. **Finish purge** downloads the same ZIP again. It
stays on the server for about an hour.

### What it can't see yet

- **Rooms, Location pictures and most dressed plates.** These are copied into ComfyUI under a new
  name when they're made, and the copy doesn't record which Gallery file it came from. Removing
  the Gallery file doesn't break them, because they keep their own copy. The dressed plate you kept
  in Outfit is the exception: it is traced.
- **Changes from the last few seconds.** The check sends your latest changes first. If that fails
  (or the page hasn't finished loading your saved work), the answer says it may be missing
  places.
- **Without server storage** (`PROMPT_DATA_DIR` not set), saved work isn't on the server and the
  check says it can't read it.
