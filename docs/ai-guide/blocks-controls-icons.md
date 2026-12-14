# Rangular AI Guide: Blocks, controls and icons

Block semantics and composition, the Stage 6 controls and the Stage 7 icon set. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Block semantics and composition

- Blocks compose freely, like HTML: a `<button>` inside a `<card>`, a
  `<row>` inside a `<card>`, headings and paragraphs anywhere a screen or
  card can hold children. There is no separate permission table per parent.
- A `<screen>` inside another `<screen>` is safe and supported: it
  renders embedded, as a flat themed region with no scroller of its
  own, so two same-direction scrollers never fight on a page (on
  Android that fight reads as a steady flicker). Use a nested screen
  when a region needs its own `theme`, for example a dark panel
  inside a light page. Its children keep the outer screen's scroll,
  refresh and end-reached contracts. The preview mirrors this: a
  nested screen paints as a flat region, not a second phone frame.
  Controls compose the same way: a control may nest inside a `<row>`,
  so a habit list row can carry its own `<checkbox>` (the row renders
  its title lines and the control together).
- A block stores **one** structural directive: never put `*ngIf` and
  `*ngFor` on the same element, nest one inside the other instead.
  The compiler enforces the rule: a second structural directive warns
  `TPL_STRUCTURAL_MULTIPLE` and is dropped (the first is kept), with a
  TODO comment at the element in the generated code.
- `<row avatar>`: the bare `avatar` attribute turns on a circle at the row's
  left. The circle shows the **first character of the row's `title`**, on the
  theme's primary colour. Today the avatar exists only as part of `<row>`;
  using `<row avatar [title]="name">` as a profile header inside a `<card>`
  is the current pattern. A dedicated avatar/profile-header block is a known
  gap, noted for a later stage.
- Row text lines, in order: `title` = the headline line, `subtitle` = the
  second line, `detail` = a third, muted line. Choose by how many lines the
  item has: two lines → `title` + `subtitle`; three → add `detail`. (The
  inbox is three: sender / subject / snippet. A post with title + snippet
  is two: `title` + `subtitle`.)
- Long prose (a bio, a description paragraph) belongs in a `<p>`, not in a
  row's `subtitle`, row lines are single-line list text and may truncate;
  `<p>` wraps.

## Controls (Stage 6)

Four selection controls mirror the Angular Material components Angular
applications already use. The source stays in Angular style:

| Rangular source | Angular Material correspondence | Generated primitive | `(change)` emits |
|---|---|---|---|
| `<switch [checked]="wifiOn" (change)="onWifi($event)">Wi-Fi</switch>` | `mat-slide-toggle` | `RgSwitch` | the next boolean |
| `<checkbox [checked]="done" (change)="onDone($event)">Done</checkbox>` | `mat-checkbox` | `RgCheckbox` | the next boolean |
| `<switcher [value]="view" (change)="onView($event)">` with `<option>` children | `mat-button-toggle-group` | `RgSwitcher` with `RgOption` declarations | the chosen option value |
| `<radio-group [value]="size" (change)="onSize($event)">` with `<radio>` children | `mat-radio-group` | `RgRadioGroup` with `RgRadio` declarations | the chosen radio value |

- **The write back pattern is a method.** A control never assigns a
  field from the template. The handler receives the next value as
  `$event` and assigns its parameter inside the method:
  `onWifi(value: boolean) { this.wifiOn = value; }`. Codegen turns the
  control `(change)` binding into an `onChange` prop whose callback
  receives that value, unlike the generic event wrapper used for
  `(click)`.
- **A handler may take extra arguments before `$event`.** Inside a
  `*ngFor`, `(change)="onToggle(h, $event)"` passes the row item first
  and the control's next value second; the handler signature follows
  the same order, `onToggle(habit: Habit, value: boolean) { ... }`.
  The same holds for `(click)` and the other events: arguments written
  before `$event` are evaluated in the row's scope.
- **Declaration children are data.** `option` and `radio` elements are
  declarations inside their group, in the same spirit as option
  elements inside a select. Codegen emits `RgOption` and `RgRadio`
  elements inside the group, and the group primitive reads each
  child's `value` prop and text label to build its segments or rows.
  The preview renderers extract the same value and label pairs from
  the template AST.
- **Nesting is checked.** An `option` outside a `switcher`, a `radio`
  outside a `radio-group`, or any other element inside either group
  earns a `GEN_CONTROL_NESTING` warning with a fix line.
- **Disabled:** `switch` and `checkbox` accept `[disabled]`; a
  disabled control keeps its value and emits nothing.
- **Switch colour:** a switch's `color` names a role, never a
  paint: `primary` is the default blue on state, and `success`
  paints the on state the theme success green. Off is the
  surface variant grey either way. A static colour outside
  the two is a `GEN_SWITCH_COLOR` error.
- **Switcher means view state, not routing.** It changes a field on
  the same screen, and panels below it switch with `*ngIf` on that
  field. Real navigation between screens is routing (Stage 9, see the
  Routing section).
- **Switch motion:** the knob only ever moves toward its target. The
  React Native primitive animates it with a plain linear timing move,
  never a spring, so there is no overshoot and no backward bounce.
  The preview uses a linear CSS transition between the same two end
  states. See `examples/settings/` and its recipe card.

## Icons (Stage 7)

One icon block, in the shape of Angular Material's `mat-icon`, drawing
from the framework's one icon set:

```html
<icon name="search"></icon>
<icon name="heart" size="28" color="error"></icon>
<icon [name]="currentIcon"></icon>
```

- **The set (the icon standard, set 2026-11-21).** The drawings are
  Google Material Symbols, one fixed hand for the whole set: the
  rounded style, filled, at weight 400, taken from Google's files
  (the @material-symbols/svg-400 package, Apache License 2.0) and
  transformed from the Symbols 960 grid onto the 24 by 24 viewBox
  the set has always used. 78 glyphs plus the logo brand mark:
  alarm, arrow-down, arrow-left, arrow-right, arrow-up, bell, bookmark, bookmark-outline, calendar, camera, chart, chat, check, check-circle, chevron-down, chevron-left, chevron-right, chevron-up, close, code, copy, dark-mode, delete, download, edit, error, file, filter, folder, group, heart, heart-outline, help, history, home, image, info, language, link, location, lock, login, logo, logout, mail, menu, mic, minus, more-horiz, more-vert, pause, person, play, plus, print, redo, refresh, save, schedule, school, search, send, settings, share, sort, star, star-outline, sun, thumb-up, timer, tune, undo, upload, visibility, visibility-off, volume, warning, wifi, work.
  Two rules hold the standard: never substitute a near glyph for
  the right word (under the old set History wore a calendar,
  because the set had no history glyph), and never hand-draw a
  shape (the old menu dots were built from circles). If a glyph
  is missing, add the official Symbols drawing in the same hand.
  The set lives as SVG path data in `packages/ui/src/icons.ts`,
  and the catalog's Icons section is generated from that same
  file. Before 2026-11-21 the set held 31 drawings from the
  frozen Material Icons set, gathered one feature at a time.
- **Props.** `name` only, plus optional `size` (20, 24 or 28, default
  24) and `color` (a theme colour role name; default is the theme text
  colour, the onSurface role). `[name]`, `[size]` and `[color]`
  bindings work. There are no other props and no events in v1.
- **Validation.** A static name outside the set is a
  `GEN_ICON_UNKNOWN` error: the message names the bad name, the fix
  points at the Icons list in catalog.md, and the JSON diagnostic
  carries the full valid list in a `validIcons` field. A missing name
  is `GEN_ICON_NAME`. An off-scale size warns with `GEN_ICON_SIZE`
  and the generated code uses the nearest on-scale size, the same
  warn-and-snap rule as styles. A `[name]` binding is passed through
  unchecked.
- **Parity by construction.** The generated app draws the path data
  through `RgIcon` (react-native-svg, which ships inside Expo Go and
  standard Expo and React Native projects); the preview draws the
  exact same path data as inline SVG, coloured by the same theme role
  variables. One drawing, two renderers, no drift. The appbar menu
  and the checkbox tick are set icons now (menu, check), not font
  characters.
- **Not in this stage.** Custom project icons (registering your own
  path data) come later. Today the framework set is the whole set. See
  `examples/icons/` and its recipe card.

