# Rangular AI Guide: Pickers and overlays

The iOS wheel datetime picker, sheet, dialog, event assignment rule and SnackBar. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Pickers and overlays (Stage 10)

**Product rule: the date-time picker looks and behaves like the
iOS wheel picker on every platform.** It never renders a
calendar grid, a clock face or an Android style material date or
time dialog. The field row opens the wheels centred in a dialog
card; the selected value sits in the middle row,
rows above and below are muted, and the header carries accent
coloured text buttons either way. Rolling a wheel ticks one
selection haptic per row that passes the centre.

### The picker

Angular Material's datepicker is an input plus a toggle plus a
calendar popup. A phone has no calendar popup culture, so the
Rangular adaptation is one dedicated block:

```html
<datetime-picker label="When" mode="datetime" [value]="when"
  (change)="onWhen($event)"></datetime-picker>
```

- **Modes.** `mode="date"` shows month, day and year wheels.
  `mode="time"` shows hour 1 to 12, minute and AM/PM wheels, the
  iOS en-US form. `mode="datetime"` is the default and never mixes
  the two in one panel: it opens the date step first (the month,
  day and year wheels, with a Next button), then the time step
  (hour, minute and AM/PM wheels, with Back and Done), two
  separate modals in sequence. The wheels are 40px rows in 20px
  type, in year, month, day order, the Apple Calendar form.
  (Before 2026-11-20 datetime used one combined day list of 367
  rows; it scrolled wildly and is gone.)
- **Gesture rules (iOS, settled 2026-11-20).** A wheel commits
  its value once per gesture, at rest: momentum end always
  commits, because the snap has landed the offset exactly on a
  row and the reading is stable; drag end commits only when the
  wheel is already resting exactly on a row. The wheel never
  repositions itself for its own commits: a ref marks the last
  self-committed index, and the centring effect scrolls only
  for outside changes (the picker opens, a sibling wheel clamps
  the day). The old wheel committed mid-flight on drag end and
  hard-scrolled on every value change, which made the year
  oscillate between two neighbours, 2025-2026-2025-2026, with a
  haptic per flip. Physics: no interval momentum flag (that is
  a paging prop, and it grabbed fast flicks), decelerationRate
  fast, snap to the 40px row. Rows are memoized, so a centre
  change re-renders two rows, not the whole wheel. The haptic
  stays one selection tick per row that crosses the centre,
  fired from the scroll offset, never from a commit.
- **Value contract.** `[value]` accepts an ISO string or a `Date`.
  The picker keeps a pending value while the picker is open. Done
  emits `(change)` once, with the composed local ISO string
  `YYYY-MM-DDTHH:mm:00` as `$event`; Cancel discards the pending
  value and emits nothing. An unparseable value falls back to the
  current local date and time in the primitive. Children of the
  block are ignored.
- **Ranges.** Years run over a fixed range, 150 years either
  side of the current year (301 entries), in date mode and in
  the datetime date step alike, extended only to include the
  value's year when that lies outside it. The list never
  follows the pending value; a value-centred list made the
  year wheel jump and even reverse under the scroll. Day
  selections clamp into their month, so
  January 31 followed by February becomes February 28 or 29, with
  leap years handled correctly.
- **Minute interval.** `minuteInterval` is 1 or 5, default 1. A
  static value or a literal binding outside the two warns
  `GEN_PICKER_INTERVAL` and the generated code uses the nearest of
  the two. A field binding passes through unchecked, and the
  primitive treats any value other than 5 as 1. A minute value
  between steps opens on the nearest step in the wheel, and Done
  emits that step even if the minute wheel is never touched.
- **Mode validation.** A static mode outside `date`, `time` and
  `datetime` is a `GEN_PICKER_MODE` error whose fix lists the
  three modes; the value is still emitted and the primitive treats
  it as `datetime`. A `[mode]` binding passes through unchecked.
- **Container.** The wheels always open centred in a modal
  dialog. The picker takes no presentation: a `presentation`
  attribute or binding is a `GEN_PICKER_PRESENTATION` error. (A
  sheet form existed until 2026-11-20 and was removed as
  superfluous.)
- **Preview.** The wheels are clickable lists in the preview:
  clicking a value selects it, with the same selected value
  outcome as scrolling a wheel to rest on it. The generated app
  uses a snapping scroll column. This is the one stated preview
  simplification for the picker.

### Sheet and dialog

MatBottomSheet and MatDialog are service driven in Angular
Material: code opens a component and receives a ref. Rangular v1
keeps the visual and behavioural contract and makes the surface
declarative, because Rangular templates are declarative:

```html
<sheet [open]="sheetOpen" (close)="closeSheet()">...</sheet>
<dialog [open]="confirmOpen" (close)="closeConfirm()" title="Delete?">
  <p>...</p>
  <actions><button (click)="closeConfirm()">Cancel</button></actions>
</dialog>
```

- `<sheet>` compiles to `RgSheet`: a drag handle, rounded top
  corners and the theme surface, sliding up over a dimmed backdrop
  with a plain timing animation, never a spring. `<dialog>`
  compiles to `RgDialog`: a centred themed card over a dimmed
  backdrop, with a quick fade and settle. Both are Modal-free
  absolute overlays inside the screen. A sheet panel carries an
  extra 24px of bottom padding under its content, so its action
  buttons clear the Android navigation and gesture zone. While
  the keyboard is up, a focused field inside an overlay lifts
  the whole overlay layer by exactly its own overlap, so the
  field's bottom rests 20px above the keyboard; a field already
  at or above that line moves nothing, and a large modal keeps
  its size.
- **Children render inside the panel**, the way card children
  render inside a card. A dialog takes its heading from the
  `title` attribute. Ordinary `<button>` children stay ordinary
  buttons; wrap them in `<actions>` for the right aligned action
  row that compiles to `RgActions`. Buttons close an overlay by
  calling author methods that set the bound field to false.
- **Backdrop taps emit `(close)`.** The handler is a method call,
  never an assignment (see the event rule below). With no `[open]`
  binding, no bare `open` attribute and no `open` attribute, the
  overlay renders statically open and the compiler warns
  `GEN_OVERLAY_OPEN`, because it cannot be opened or closed from
  the component.
- Doctor treats `sheet` and `dialog` as containers: loose text
  directly inside either warns `DOC_RAW_TEXT`. Wrap words in
  `<p>` or `<label>`.

### Event bindings never hold assignments

This rule is repo wide, and Stage 10 settled it from the code:
the template expression grammar has no assignment operator, so a
binding like `(close)="sheetOpen = false"` cannot be translated.
Codegen detects assignment statements in event bindings, warns
`GEN_EVENT_ASSIGNMENT`, drops the binding and leaves a TODO
comment, instead of emitting an assignment against a const state
binding. The pattern is always a method:
`(close)="closeSheet()"` in the template and
`closeSheet() { this.sheetOpen = false; }` in the class.

### SnackBar

MatSnackBar keeps its service shape. Import `SnackBar` from the
Angular Material path and inject the built-in token in a
component, by type name (the token is built in; there is no
module to register):

```ts
import { SnackBar } from '@angular/material/snack-bar';

constructor(private snack: SnackBar) {}
save() { this.snack.open('Reminder saved'); }
```

- `open(message, actionLabel?, durationMs = 4000)` returns a
  `SnackBarRef`. Opening a bar replaces the current bar, as in
  Material, and the replaced bar's action callbacks do not fire.
  A positive duration auto-dismisses; a duration of 0 or less
  leaves the bar up until it is dismissed, replaced or its action
  is pressed.
- The generated module holds one `__snackBar` instance when any
  component in the compilation injects `SnackBar`, including a
  child component. The entry component mirrors its current bar in
  state and renders the `RgSnackbar` host: a translucent black
  toast card at bottom centre (the look is specified in the
  [tutorial round](ui-rounds.md#the-tutorial-round-2026-11-13)) with the message and the action
  label uppercased.
  Pressing the action dismisses the bar first, then fires the
  ref's `onAction` callbacks.
- **The supported action form is the statement form**, decided
  from the method translator: a const holding the `open(...)`
  result, then a block body arrow subscription.

  ```ts
  const ref = this.snack.open('Reminder deleted', 'Undo');
  ref.onAction(() => { this.deleted = false; this.restored = true; });
  ```

  The chained one line form
  `this.snack.open(...).onAction(() => this.restore())` is not the
  documented form in this version. `ref.dismiss()` also works.
- `SnackBar` is a component level built-in. A service injecting
  it gets `DI_UNKNOWN_TOKEN`, because a service has no root host
  to render through.
- **Preview.** The page runtime mirrors the service: a bar opened
  by a tap appears in the screen, pressing its action dismisses
  it and fires the callbacks, and timers use the real duration
  from the call when the host provides timers.

See `examples/reminder/` and its recipe card.

