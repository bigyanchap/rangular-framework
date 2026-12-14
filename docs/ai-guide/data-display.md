# Rangular AI Guide: Data display

Tabs, accordion and panels, table, autocomplete, slider, progress, spinner, chips and badge. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Data display (Stage 11)

Seven components, all declaration driven in the Stage 6 pattern: a
group primitive reads its declaration children, and the children
render nothing on their own. All of it is exercised by
`examples/mailbox-pro/` and its recipe card.

- **Tabs own content panels; the switcher does not.** That is the
  one distinction to keep straight. `<tabs>` follows the Stage 6
  controls contract: `[index]="tabIndex"` in, `(change)` out with
  the new index as `$event`. Each `<tab label="Overview">` carries
  real template children, rendered only while its tab is selected,
  like `*ngIf`. The header is a row of labels with the selected
  label in the primary colour over a 3px indicator bar. Use
  `<switcher>` when the choices are a bare value and the content
  swap is yours to write with `*ngIf`; use `<tabs>` when each
  choice is a page of its own. Without `[index]`, the group holds
  its own selection. A `<tab>` outside `<tabs>` (and anything but a
  `<tab>` inside one) warns `GEN_CONTROL_NESTING`.
- **Panels manage their own state; `[expanded]` is a seed.**
  `<panel title="..." subtitle="...">` toggles when its header is
  tapped; the header chevron rotates down when closed and up when
  open. `[expanded]` sets the state the panel starts in. It is not
  a controlled binding, deliberately: a tap always works even when
  nobody handles `(toggle)`. `(toggle)` emits the next open
  boolean as `$event`, so a handler that writes a field gives you
  observation, and writing the seed field back gives effective
  control. The same no-assignment rule as everywhere applies:
  `(toggle)="open = $event"` warns `GEN_EVENT_ASSIGNMENT`; call a
  method.
- **Accordion is single-open, and it fits the declaration
  pattern.** `<accordion>` groups its direct `<panel>` children so
  only one is open at a time, mat-accordion with `multi` false.
  The coordination lives in the group primitive, which injects
  internal props into its panel children (the `__rgRoute` pattern
  from Stage 9), so templates stay plain panels. The first panel
  whose `[expanded]` seed is open starts open. Anything but a
  `<panel>` inside `<accordion>` warns `GEN_CONTROL_NESTING`;
  panels outside an accordion stand alone.
- **Table columns are names, never templates.** This is a
  deliberate simplification of mat-table, whose real API (column
  definitions, `displayedColumns`, a data source) compresses to:

  ```html
  <table [data]="folders">
    <column name="count" header="Messages"></column>
  </table>
  ```

  `name` reads that property of each row object; the cell text is
  `String(value)`. The attribute is `name`, matching Material's
  matColumnDef name, and not `key`: React reserves `key` and never
  passes it to the component, so a key based column could not work
  in the generated app. `key` is accepted as an alias and compiles
  to the same prop. A column with neither is a `GEN_TABLE_COLUMN`
  error; anything but a `<column>` inside `<table>` warns
  `GEN_CONTROL_NESTING`. The header row is label styled over a
  hairline, rows are hairline separated, there is no zebra
  striping (Material has none by default). Empty data paints just
  the header, plus one muted row carrying the table's `emptyText`
  attribute when that attribute is present; without it, nothing,
  which is what Material shows. Sorting and pagination are not in
  this version; order the array in the component. They are roadmap
  items, not attributes: writing a sort attribute does nothing.
- **Autocomplete is an input with options, strings only.** An
  `<input>` gains `[options]` bound to a string array field and an
  `(optionSelected)` event:

  ```html
  <input [(ngModel)]="city" [options]="cities" (optionSelected)="onCity($event)">
  ```

  While the field is focused and its text is non-empty, a panel
  under the field lists the options containing the text, matched
  case-insensitively by substring (Material's example filter is a
  lowercase `indexOf >= 0`; this follows it exactly). Choosing one
  writes it back through the ngModel write-back path, exactly as
  if typed, and emits `(optionSelected)` with the chosen string.
  It also works on a plain `[ngModel]` input and next to a reactive
  control. Object options with a `displayWith` function are not in
  this version: map objects to display strings in the component.
  `(focus)` maps to `onFocus` for inputs that need it.
- **Slider snaps, clamps and reports once.** `<slider min max step
  [value] (change)>`: in the app the track takes taps and
  PanResponder drags at any position; the thumb follows the finger
  while dragging and `(change)` emits the snapped, clamped value
  once, on release (a tap is a press and a release, so taps emit
  too). A statically known `min` at or above `max` is a
  `GEN_SLIDER_RANGE` error with a fix; a statically known `step`
  at or below zero warns with the same code and generates 1.
  Preview simplification, stated plainly: when the range holds at
  most 20 steps, the preview track also renders one tappable tick
  per step value, because a DOM harness cannot click at an x
  fraction reliably; with more steps the preview slider paints but
  its ticks do not render.
- **Progress clamps; the spinner rides the icon size scale.** A
  determinate `<progress-bar [value]>` paints a fill of value
  percent; a statically known value outside 0 to 100 warns
  `GEN_PROGRESS_RANGE` and the generated value is clamped (a bound
  value clamps inside the primitive and the preview instead).
  `mode="indeterminate"` sweeps a 40 percent bar in the app on a
  looping linear timing; the preview paints that bar statically
  at 40 percent, a stated simplification. `<spinner>` rotates a
  270 degree SVG arc in the app (react-native-svg, the Stage 7
  dependency); the preview draws the identical arc statically, no
  rotation. The arc is one constant shared by the primitive, the
  server paint and the page runtime, pinned by a test. `size`
  takes the icon size scale (20, 24, 28) with warn-and-snap
  (`GEN_SPINNER_SIZE`); `color` names a theme colour role, primary
  by default.
- **Chips are pills; removal is an array rewrite.** `<chip>` is a
  static label pill inside a `<chips>` wrapping row. `icon="..."`
  leads with a Stage 7 icon (an unknown name is the usual
  `GEN_ICON_UNKNOWN` error). `removable` adds a close control;
  tapping it fires `(remove)`. The honest way to remove a chip
  from a list is a filter assignment in a method:

  ```ts
  removeFilter(name: string) {
    this.filters = this.filters.filter((f: string) => f !== name);
  }
  ```

  The method translator carries it: an assignment whose value is a
  call on a member of the same field compiles to the field's state
  setter with the filtered array, in the app and in the preview.
  Adding to a list is the mirror image, also by assignment:

  ```ts
  addFilter(name: string) {
    this.filters = [...this.filters, name];
  }
  ```

  `this.filters = this.filters.concat(name)` compiles to the same
  setter call. The general rule for list state: assign a new array,
  never mutate the field in place. Three mutation methods written
  as plain statements are translated for you, because their outcome
  is unambiguous: `this.filters.push(name)` becomes the concat
  setter call, and `this.filters.pop()` / `this.filters.shift()`
  become slice setter calls. Everything else is not guessed:
  `splice`, `unshift`, `sort`, `reverse` and `fill`, and `pop` or
  `shift` whose return value is used, warn `METHOD_UNSUPPORTED`
  with a fix line teaching the assignment form, and the statement
  degrades to a TODO comment.
- **Badge is an attribute, on three hosts only.** matBadge becomes
  `badge="3"` or `[badge]="unread"` on `<button>`, `<row>` and
  `<icon>`: a small error coloured count dot at the host's top end
  corner. A value of 0 or an empty value renders nothing
  (Material's hide-zero default, kept); a number above 99 renders
  `99+`; a non-numeric string renders as itself. There is no
  `badgeVisible` escape hatch in this version. On any other
  element the compiler warns `GEN_BADGE_HOST`, with a fix naming
  the three hosts, and drops the badge from the output.

See `examples/mailbox-pro/` and its recipe card.

