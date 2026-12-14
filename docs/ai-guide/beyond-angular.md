# Rangular AI Guide: Beyond Angular

The Stage 14 missing Material pieces and the Stage 15 beyond-Angular pieces. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## The missing pieces (Stage 14)

An audit against the Angular Material component list found ten
pieces missing; they are built now. See `examples/app-shell/`
(drawer, menu, stepper, divider) and `examples/explorer/` (select,
tree, grid list, table sorting and paging, tooltip) and their
recipe cards.

- **Menu and drawer are overlays.** `<menu [open]="x" (close)="m()">`
  and `<drawer [open]="x" (close)="m()">` follow the Stage 10 sheet
  and dialog contract exactly, including the `GEN_OVERLAY_OPEN`
  warning when `[open]` is not bound. The menu panel opens beside
  the thing that was pressed to open it, to the left of the press
  point and level with it, clamped to the screen (sections, cards
  and buttons note the window point of a press for it); a menu
  opened from code, with no press behind it, hangs at the top
  right. The panel holds only `<menu-item>` rows and `<divider>`s; an
  item takes an optional `icon="..."` and a `(click)`, and choosing
  it runs the handler and then the menu's `(close)`. The drawer is
  a full height panel from the left (MatSidenav's over mode; a
  fixed side column is just a section, not a drawer).
- **Select is a control.** `<select label="City" [value]="city"
  (change)="onCity($event)">` with `<option value="nyc">New York
  </option>` declarations, the switcher's option element. The
  field shows the chosen label or the `placeholder`; a tap opens a
  bottom sheet of options with a check on the current one. Like
  every control, its `(change)` wrapper receives the value as
  `$event`. Options are static declarations; `[(ngModel)]` does
  not bind a select (ngModel is inputs only).
- **Stepper is the tabs contract in a wizard shape.** `[index]`
  in, `(change)` out, each `<step label="...">` owning its page;
  completed steps show a check. No linear mode in this version.
- **Grid list and tree are declaration groups.** `<grid-list
  cols="2">` (default 2) arranges `<grid-tile>` children in equal
  shares. `<tree>` holds `<tree-node label="...">` elements, which
  nest; a node with node children is a branch whose tap toggles
  them, `expanded` is the seed, and indentation is one step per
  depth. Misplaced declarations warn `GEN_CONTROL_NESTING`, as
  with every group since Stage 6.
- **Divider** is `<divider>`: one hairline across its container.
- **Tooltip is an attribute on the pressable hosts.**
  `tooltip="..."` on `<button>`, `<row>` or `<icon-button>` shows
  a bubble above the control on long press; in the preview the
  same text rides the browser title. Any other host warns
  `GEN_TOOLTIP_HOST` and the tooltip is dropped (the badge rule).
- **The table sorts and pages.** `<column name="age" sortable>`
  makes the header cycle ascending, descending, unsorted on tap
  (numbers numerically, text alphabetically, empties last, the
  bound array never mutated); `pageSize="5"` on `<table>` pages
  the rows and draws a pager only while they overflow one page.

## Beyond Angular (Stage 15)

A second audit listed what real apps use constantly that Angular
itself (core, Material, CDK) never shipped. All twenty items are
built, in three tour examples: `examples/feed/` (Tier 1),
`examples/forms-plus/` (Tier 2) and `examples/insights/` (Tier 3).

- **Bottom navigation is a declaration group on the tabs
  contract.** `<bottom-nav [index]="tab" (change)="onTab($event)">`
  holds `<nav-item icon="home" label="Home">` destinations; an
  item takes a `routerLink` or its own `(click)`, and a `badge`
  (the badge's fourth host). The screen lifts the bar out of the
  scrolling content and pins it under the screen. Misplaced
  declarations warn `GEN_CONTROL_NESTING`.
- **Refresh and infinite scroll are scroller events, not tags.**
  `<screen>` and `<list>` take `[refreshing]="busy"`,
  `(refresh)="reload()"` and `(endReached)="loadMore()"`. On a
  screen the app wires React Native's RefreshControl. A list
  of rows cannot own the pull: it stands inside the screen's
  scroll, so it registers its contract with the screen and
  the screen's RefreshControl runs it (pull the page, the
  list's handler fires). One refreshable list per screen.
  End reached fires once
  per approach (again only after the content grows). The preview
  cannot pull or scroll to an end: a true flag paints the spinner
  row, and small documented cues fire the two events, the slider
  tick pattern.
- **Skeleton is a placeholder with a shape.** `<skeleton
  shape="line">`, `shape="block"` with `height`, `shape="circle"`
  with `size`, pulsing on the surface variant colour; compose it
  where content will sit and swap with `*ngIf`.
- **Swipe actions are declarations inside the row.**
  `<row-action icon="delete" color="error" (click)="remove()">`
  inside `<row>` reveals behind it on a horizontal swipe in the
  app (a plain timing settle, the house motion rule) and from a
  reveal handle in the preview; choosing one runs it and closes
  the row. A `<row-action>` outside a row warns.
- **The picker emits file info.** `<file-picker kind="image"
  (change)="onFiles($event)">` (or `kind="file"`, `multiple`)
  emits an array of `{ name, uri, size, type }`; cancelling emits
  nothing. App side requirement: both Expo picker modules
  (expo-image-picker, expo-document-picker) are required
  dependencies of any app using `@rangular-framework/ui`, because Metro
  resolves the picker's literal requires when the app bundles, so
  an app without either package does not bundle at all. The
  scaffold writes both into the app's `package.json`; a hand
  vendored app adds both itself. Expo Go carries both.
- **The mask is an attribute on input.** `mask="(999) 999-9999"`
  with `9` a digit slot, `A` a letter slot, `*` any character and
  literals that appear only once the next slot is filled. The
  masked string is the model value; there is no raw channel.
- **Rating, OTP and colour picker are plain controls.** Rating:
  a number in and out, `max` default 5, icon set stars, no half
  stars. OTP: one digit string across `length` boxes, 4 to 8
  (a static length outside warns `GEN_OTP_LENGTH`); the class
  checks completeness by length. Colour picker: a hex string in
  and out, a sheet with the shared data palette as preset
  swatches, a saturation and value square and a hue bar that
  build any colour, plus one custom hex row.
- **Carousel is the stepper contract as pages.** Projected
  children are pages, `[index]` in, `(change)` out, dots under.
  In the preview, dots and chevrons page it.
- **Calendar is a month view, not a picker.** `<calendar
  [value]="day" (change)="onDay($event)">` renders in the screen
  and carries the selected day as an ISO string. It is a
  different component from the wheel `<datetime-picker>` on
  purpose: browsing days here, choosing a moment there. The
  title pill's month and year jump opens as a dialog over the
  page, like every other picker, never as wheels inline in the
  page flow.
- **Timeline, avatars, empty state are display declarations.**
  `<timeline>` of `<timeline-item title time>` on a rail; `<avatar
  text="A B">` draws initials (first letters of two words) or a
  `src` image, and `<avatar-group max="3">` overlaps with a +N
  overflow; `<empty-state icon title text>` projects its action.
- **Charts share one small engine.** `<chart type="bar|line|pie"
  [data]="points">` where points are `{ label, value }` (a point
  may carry `color`); any other static type is `GEN_CHART_TYPE`,
  an error. Scope: one series, no axes, no animation; bar and pie
  read negatives as 0. The app draws with react-native-svg, the
  previews with inline SVG, from the same shape model.
- **The editor is a block editor whose value stays one
  string.** `<editor [value] (change)>` edits a note of blocks,
  one block per line: `# ` title, `## ` heading, `> ` quote,
  `- [ ] ` and `- [x] ` checklist, `- ` bullet, `1. ` numbered,
  no prefix body. Inside a block, double stars are bold, a
  single star italic, double plus underline, double tilde
  strikethrough; marks are flat and do not nest. The editor is
  one framed unit: the style chips and the parameter tools sit
  inside the frame, above the blocks, and both rows wrap when
  the frame is too narrow. Blocks render styled at rest and
  the checklist ring taps to tick; tapping the note opens the
  WHOLE note in one field, marks and prefixes showing as text,
  and Done settles it back to the styled face. In the field,
  every mark button toggles on the selection, the chips and
  the checklist, bullet and numbered tools set the kind of the
  caret's line, and the grip steps the caret's line up or
  down. Scope limit, plainly: no tables, no pictures, no
  nested marks, and the Italic tool's I wears a serif face
  (Times New Roman on iOS) on purpose.
- **Image declares its size, and the lightbox is an overlay.**
  `<image src width height resize="cover">`; the doctor enforces
  the declared size (`DOC_IMG_SIZE`). `<lightbox [open] (close)
  src>` follows the sheet contract, children as caption; a photo
  normally opens it from its own `(click)`. Pinch zoom is the iOS
  scroll view's; Android pinch zoom is not in this version.
- **Masonry is a grid-list mode.** `mode="masonry"` keeps the
  tag, tiles and `cols`; tiles deal into column stacks in the
  app and CSS columns in the preview.
- **Breadcrumbs close the list, deliberately last.** `<crumb>`
  declarations join with chevron icons; the last crumb is the
  current page and not a link. On a phone the back chevron does
  most of this job, which is why the audit ranked it last.

