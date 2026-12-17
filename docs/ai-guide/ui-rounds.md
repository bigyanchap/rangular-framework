# Rangular AI Guide: UI rounds

Dated UI round records: tutorial, gradient shell, Gmail light, safe area, spacing and overlay slot. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## The tutorial round (2026-11-13)

Three pieces the Rangular Tutorial app asked for, built in the
framework first so the app only consumes them.

- **Centered app bar title.** `<appbar titleAlign="center">`
  switches the bar to the standard three zone layout: a fixed
  width left zone (28, the avatar's width), the title in a flex
  middle zone with centered text, and a balancing right zone.
  The title therefore sits at the true centre of the bar even
  when a menu icon sits at the left. Without `titleAlign` (or
  with `"start"`) the bar renders exactly as before; the search
  text centers too when a search string is shown. The catalog
  records the new `titleAlign` prop on `RgAppbar`.

- **The code block.** `<code>` compiles to `RgCode`: projected
  text on the `codeSurface` token in the `codeText` colour, the
  platform monospace face (Menlo on iOS, the system monospace on
  Android), on-scale padding inside a medium radius surface. The
  two tokens are identical in light and dark on purpose: an
  editor surface stays dark. A line is one line: long lines
  scroll horizontally inside the block in the app (a horizontal
  ScrollView) and in the previews (`white-space: pre` with
  overflow-x auto). Like the other text blocks it carries its
  content as projected text and interpolation works inside it,
  so a lesson binds a sample with `{{ lesson.code }}`; a literal
  sample written in a template must avoid a raw `<` or `{{`,
  which are markup and interpolation to the parser. The
  `code-block` example is its recipe card.

- **The toast.** The SnackBar's default look is now a toast: a
  translucent black card at bottom centre, dark in both themes. The `toastSurface` token carries its own
  85 percent alpha (`#000000d9`); `toastText` and `toastAction`
  are chosen to read on near black. The service API did not
  change: `open(message, actionLabel?, durationMs?)`, `onAction`.
  Grain: the HTML previews draw a real subtle noise, an inline
  SVG feTurbulence texture over the surface, plus a hairline
  light border. React Native has no texture asset for that
  grain, so the app approximates it honestly: a white sheen
  layer at five percent over the translucent black, under the
  same hairline border. The two are close, not identical, and
  this note is the record of that.

## The gradient shell round (2026-11-17)

The shell surface the Rangular Tutorial redesign asked for, built
in the framework first so the app only consumes it. The design
reference is the Google app frame: a top bar that stays while the
content scrolls, search inside that bar, and section titles that
stand out from their rows.

- **The brand gradient.** Three new colour roles, `gradientFrom`
  `#3b0764`, `gradientVia` `#7c3aed` and `gradientTo` `#db2777`,
  carry the one brand gradient; the same stops in both themes, a
  brand band does not change with the theme. `<gradient>` compiles
  to `RgGradient`: a rounded surface the gradient fills (one
  shared SVG fill layer, also used by the gradient app bar and
  the section header bar), whose children read as on-primary
  content through a derived theme that swaps the text roles to
  the on-primary colour. A gradient can carry its own stops:
  `from`, `via` and `to`, each a hex colour or a colour role
  name, replace the theme stops stop by stop (a bound stop
  resolves against the theme at runtime). A static stop that is
  neither hex nor a role is a `GEN_GRADIENT_STOP` error. Text on
  a light wash needs its own colours: style it explicitly, the
  way the gradient-shell example styles its dawn band. A
  gradient can also bleed: `<gradient bleed>` moves its fill out
  of the scroll into the screen's backdrop slot, so the wash
  covers the whole screen edge to edge, safe areas included,
  and the gradient's children render in place, floating on the
  wash, still reading as on-primary content. With no screen
  above it, a bleeding gradient keeps its rounded surface, the
  pinned bar's fallback rule. One bleed owns a screen's
  backdrop; if two gradients bleed, the last one registered
  paints the page.

- **Gradient text.** A text element (h1, h2, h3, p, span,
  label) can carry the same stop contract as a surface: the
  `text-gradient` flag plus `from`, `via` and `to` stops paints
  the letters themselves with the gradient, diagonal like the
  surface fill. It compiles to the `textGradient` prop on
  `RgText`, which renders the text through a masked view over
  the shared gradient fill; a gradient span compiles to RgText
  too, so gradient text always stands on its own line, never
  inline inside another text run. The flag with no `from` and
  no `to` is a `GEN_TEXT_GRADIENT` error and the flag is
  dropped; stops without the flag are a `GEN_TEXT_GRADIENT`
  warning and the stops are dropped; a bad stop is the
  `GEN_GRADIENT_STOP` error, the surface rule. The preview
  paints the same stops as a CSS gradient clipped to the text.

- **The gradient pinned app bar.** `<appbar tone="gradient">`
  turns the pill into a full width gradient band with light
  foreground. `pin` lifts the bar out of the scroll: the bar
  registers itself into the nearest screen's header slot and the
  screen draws it above its ScrollView, so title and search stay
  while content scrolls under them. Registration is keyed by the
  bar's props and its children's scalar values, so a pinned bar
  follows a search field's typed text without re-render loops.
  An app bar with no screen above it, or without `pin`, renders
  in place exactly as before. Children projected into the bar
  render under the title row; before this round bar children were
  dropped silently, which the golden rule forbids. Two new slots:
  `back` puts a chevron at the left wired to `(back)`, and
  `actionIcon` names a trailing icon button wired to `(action)`;
  each takes its slot over the menu and the avatar. `(back)` and
  `(action)` are known events from this round.

- **The search pill.** `<input variant="search">` draws the field
  as a full radius surface with the search icon inside at the
  left and no border of its own, the shape search takes in the
  Google apps. The value contract is unchanged: value in,
  onChangeText out, `[(ngModel)]` as usual.

- **Row avatar text and row action.** `avatarText` overrides the
  row avatar circle's letter with the text the app passes (a
  lesson number, a count; two characters at most). `actionIcon`
  names a trailing icon button on the row, wired to `(action)`,
  beside the row's own press: a bookmark on a lesson row. The
  bookmark and bookmark-outline icons join the curated set (29
  names) as the saved and unsaved states of that action; the app
  binds the name, the icon carries the state.

- **Labelled sections.** A `<section>` with a `label` opens with
  a header row: a short gradient bar, the label in the title
  step at semibold weight, and an optional `meta` line at the
  right (a count, a range). A section without a label renders
  exactly as before.

- **Preview grain.** The browser preview paints a pinned bar
  with `position: sticky` inside its scroll frame; the app pins
  through the header slot above the ScrollView. Close, not
  identical, and this note is the record. The `gradient-shell`
  example is the recipe card for the whole round.

## The Gmail light round (2026-11-17)

This round adds a light app shell beside the gradient shell,
following the Gmail design, and fixes four behaviours found
during device testing. The gradient shell stays in the catalog.

- App bar `tone="plain"`: a full width white band with a soft
  shadow. A bar with no title, no search text and no slot content
  renders no title row at all, so a bar whose whole face is a
  projected child (the Gmail search pill) has no empty band above
  the child. The pinned bar also registers into the screen's
  header slot in a layout effect, so it is present on the first
  painted frame; with a passive effect the content painted one
  frame without its bar and then jumped, the jitter seen on back
  navigation.
- The search pill grew the Gmail furniture: `leadingIcon` names
  an icon that replaces the search glyph, wired to `(leading)`;
  `avatarText` draws the round initial at the pill's right. The
  pill fill is the surfaceVariant role by default (the Gmail
  grey); `pillTone="white"` keeps it white, the form for a pill
  sitting in a gradient bar.
- Section headers have three faces now: an `icon` opens the
  header with a round solid chip holding the icon; `plain` opens
  with the bare title and meta; with neither, the gradient bar
  from the gradient shell round remains the default.
- A row takes `icon` for a leading icon in the avatar's place
  (the drawer row shape), and `avatarTone="varied"` gives the
  avatar tile a pastel pair from AVATAR_TONES in palette.ts,
  chosen by a stable hash of its label, the Gmail list look.
- The keyboard contract: RgScreen wraps its scroll area in a
  KeyboardAvoidingView (padding on iOS, height on Android) and
  the ScrollView carries keyboardShouldPersistTaps="handled" and
  a platform keyboardDismissMode. When a field takes focus, the
  screen's scroller rests the field's bottom 20px above the
  keyboard's top (the scroll context and useKeyboardLift in
  primitives.tsx; lessons QA round, 2026-11-19). Every text
  field (both input forms and the editor) carries
  returnKeyType="done" and dismisses on submit. Fields carry no
  input accessory: an iOS Done accessory added in the Gmail light
  round was removed on 2026-11-19, because the stock keyboard's
  own return key already dismisses. One scoped exception,
  decided on 2026-11-24: the OTP control's number pad has no
  return key, so its hidden field carries an iOS accessory
  holding a check disc that dismisses the keyboard. The OTP
  reports its field to the same lift, so the boxes rest above
  the keyboard like any field. The browser preview has no software keyboard and
  draws none of this; that is the stated grain, the behaviour
  is native-only.
- Route scroll: in a routed app the generated root keys the
  entry `<screen>` by the concrete path, so each navigation
  remounts the screen and every route opens at the top. Before
  this, all routes shared one ScrollView and a lesson opened
  from a scrolled list landed mid-page.
- Switch `haptic`: an opt-in attribute on the one switch. With
  it, a toggle answers with a light selection haptic through
  expo-haptics, required lazily inside the press, the file
  picker pattern; without it the switch is silent, exactly as
  before. expo-haptics (~58.0.8) is therefore a required
  dependency of apps on @rangular-framework/ui and the scaffold writes
  it. The preview answers with navigator.vibrate where the
  browser offers it.
- List and screen `haptic`: an opt-in attribute on a list
  or a screen with (endReached). With it, every firing of
  the end-reached handler answers with the same light
  selection haptic: on the list, the handler lent to the
  screen, the list's own scroller and the FlatList path all
  run one invoker that ticks first; on the screen, its own
  guarded end handler ticks the same way. Without it the
  scroller is silent. The preview answers with
  navigator.vibrate where the browser offers it.
- The icon set is 30: `code` joins, the angle brackets mark of
  the tutorial's drawer header.
- Worked example: examples/gmail-shell, one screen proving the
  plain bar with its pill, the chip and plain section headers,
  varied row tiles, an icon row, and the two switches, one with
  `haptic` and one without.

## The safe-area round (2026-11-24)

The screen's root is no longer React Native's built-in
SafeAreaView. That view applies the safe-area insets only on
iOS; on Android it is a plain view, so Android apps on the
framework ran under the status bar at the top and under the
system buttons at the bottom (the tutorial's phone screenshots
showed the clock over the menu icon and the system buttons over
the bottom nav). `RgScreen` now renders a `SafeAreaProvider`
from react-native-safe-area-context around its body, and the
body pads a plain root View with the real insets on all four
sides through `useSafeAreaInsets`. Absolutely placed layers
(the wash, the veil, the melt, the bottom paint, the overlay
layer) anchor to the root's border box, so their geometry is
unchanged; only the flow content gains the insets.
react-native-safe-area-context (~5.6.0) is therefore a required
dependency of apps on @rangular-framework/ui, like
expo-haptics: the scaffold writes it, and the ui package names
it as a peer. Guard in `tests/shell.test.ts`.

## The spacing rule round (2026-11-17)

One rule for how close components may sit, taken from Material
Design, the system Angular Material implements, and now owned by
the framework so no author separates siblings by hand:

- **Two touch targets never touch.** The floor between any two
  controls is `spacing.sm` (8), Material's minimum distance
  between targets. Related buttons in a row (an `<actions>` row,
  a dialog's buttons) sit exactly at that floor.
- **Stacked blocks and controls sit at the one rhythm gap,**
  `spacing.md` (12), the same gap screens, sections and cards
  have always stacked with.
- **The container owns the gap.** Every container that stacks
  children carries the rhythm gap itself: screen, section, card,
  form, dialog, sheet, drawer, accordion panel, tab panel and
  step page. A block never relies on its children's margins to
  separate them. This round found the holes by measuring a real
  app: `<form>` compiled to a bare `View`, so a form's Save and
  Clear buttons stacked at gap 0; the tab panel, the stepper's
  step page, the dialog, the sheet, the drawer and the accordion
  panel body had the same hole. All six are closed, in the
  primitives, in codegen (form now compiles to `RgSection`) and
  in both preview renderers.
- **One control may touch inside itself.** Composites that read
  as a single control are exempt inside their own bounds: tab
  bars, calendar grids, swipe-action trays, segmented switchers,
  and full-width choice rows (radio, checkbox, switch), whose
  glyphs are separated by the row's own padding. The exemption
  ends at the composite's edge: a switcher or a choice group
  still keeps the rhythm gap from its neighbours.

The audit method is part of the rule: the tutorial app was walked
in a browser in phone mode and the rendered gap between every
pair of neighbouring controls was measured. Anything under 8
that is not a composite above is a framework bug until proved
otherwise.

## The overlay slot round (2026-11-17)

Found on a phone, invisible on the web: a dialog declared inside a screen's scrollable content anchors its absolute root to the tall content box on native, so the backdrop dims the page and the panel centers far below the fold; a bottom sheet lands at the end of the page the same way. The web renderer anchors to the visible box, which is why every web gate passed while the phone showed a dim page with no dialog. The fix follows the pinned header pattern: RgScreen lends an overlay slot above its ScrollView, and RgDialog, RgSheet, RgDrawer and RgLightbox register their tree there while open (keyed on the tree's content, so registration cannot loop) and render nothing in place. The datetime picker rides on the sheet, so its wheels are covered; the snackbar already mounts outside the screen and is untouched. Outside a screen there is no slot and an overlay renders in place, as before. The same day, at his word, the keyboard accessory lost its bar: the iOS Done paints no strip of its own and sits alone at the keyboard's top right.

