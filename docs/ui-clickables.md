# The clickable rule

One look per kind of clickable, so a person can tell from the look what a click will do. The owner
approved the rule on 2026-12-11 (UI round two, item 3, with lines 8–10 added). Each line has a
shared component in `src/components/ui/clickables/`. `scripts/check-clickables.mts` (part of
`npm run lint`) fails when a page draws a clickable outside them (see "The check" below).

| Line | Kind                        | Look                                                                                                                                                                            | Component                                                      |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1    | Go to another page          | Blue underlined text ending in "→"                                                                                                                                              | `NavLink` (`before` runs a save first; false stays)            |
| 2    | The page's main step        | The one solid button, picked per state (one-main-action)                                                                                                                        | `MainButton`                                                   |
| 3    | The page's other steps      | Grey bordered button                                                                                                                                                            | `StepButton`                                                   |
| 4    | Act on this card or row     | Small blue text, no underline, fills on hover; over a picture the overlay look, inside a sentence the text's own size; ✕ ↑ ↓ as icon buttons. Rarer ones in the card's "⋯" menu | `CardAction` (`on="picture"`, `on="text"`, `icon`)             |
| 5    | Jump within the page        | A "Jump to" row of grey text items starting with "↓"                                                                                                                            | `JumpRow`, `JumpLink`                                          |
| 6    | Delete or lose work         | Red text; asks first naming what is lost and how many, or offers Undo. Never solid, never blue. On a card, in the "⋯" menu                                                      | `DangerAction` (`confirm` or `undo`; the types refuse neither) |
| 7    | Toggle or filter            | A bordered pill that fills when on                                                                                                                                              | `ToggleChip`                                                   |
| 8    | Tabs (switch what is shown) | Text on a full-width rule; the picked tab bolder with an accent bar                                                                                                             | `Tabs`, `TabLinks` (each tab its own address)                  |
| 9    | Can't apply right now       | Greyed in its own kind's look, the reason on hover, keyboard focus or tap. Never hidden, never a sentence below                                                                 | `disabledReason` on every component                            |
| 10   | Every clickable             | A visible focus ring (`--focus-ring`, 3:1 or more) and a tap area of at least 44 px on touch screens                                                                            | built into every component (`.ui-focus`, `.ui-hit`)            |

## Rules of use

- `className` on a look component is for layout only: margin, width, flex, grid, position. No
  colour, border, background, padding, height, text size, weight, rounded corners, shadow,
  underline or opacity.
- There is no `disabled` prop. A control that can't apply says why with `disabledReason`: what is
  missing, and when it will work ("ComfyUI is offline. Quick stills waits until it's back."). A
  working control shows `loading`. The reason is display only: every server-side check stays.
- One solid button per page state (line 2). Tabs, value pickers and chips are never solid.
- Two views of the same thing (Cards / Shot list) are tabs at `size="sm"`. A choice that is kept
  and changes the result is a value picker (below).

## Outside the rule

These have their own components and still get the ring and the hit area:

- menu entries (`ActionMenu`, `ShotCardMenu`), whatever they do;
- value pickers: `Choice` (a segmented row, role=radiogroup; the picked value raised with a
  border, never a solid fill; `steps` joins an ordered scale into one row). Not chips, because several chips can be on at once;
- switches and checkboxes (`.ui-switch`, form fields), steppers (− / +);
- a dialog's own buttons (`ConfirmDialog`'s Cancel and its red answer), sheet Done / Close;
- picture tiles (`plain`), list rows (`row`), a player's Play (`filled`), and player, timeline,
  pose and brush tool rows;
- the app's top and bottom navigation (`AppNav`, `PlayKioskShell`, `MobileStudioShell`).

## The check

`npm run check:clickables` scans `src/**/*.tsx` (not `src/components/ui/`, not the baseline's
`exempt` list) and counts, per file: `<button>` / `<a>` / `<Link>` with a className (`raw`),
clickable divs and spans (`fake`), retired `Button` variants (`retired`: quiet, underline,
outline, tint, info, accent-outline, pill), look classes on a look component (`look`), design
classes written by hand (`design-class`: ui-segmented, ui-chip, ui-text-link, ui-btn-*),
`SegmentedControl` (`segmented`), and `disabled={…}` that isn't a busy flag (`no-reason`).

`scripts/clickables-baseline.json` holds the counts on the day the check started. It is a
ratchet:

- a count above the baseline, or an offender in a new file, fails;
- a count below it fails too, until `npm run check:clickables -- --update` lowers the baseline;
- a file or folder in `strict` must be at 0 on every rule, and may not use `Button` at all.

Pages move to the components one PR at a time; Short goes first.
