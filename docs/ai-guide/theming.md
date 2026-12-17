# Rangular AI Guide: Theming, tokens and snapping

Design tokens, themes, the CSS subset and value snapping. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Theming, tokens and snapping (Stage 4)

- **One token file, both modes.** `@rangular-framework/ui` tokens are the only
  source of visual values: spacing 4/8/12/16/20/24/32, radius
  8/12/16/20/full, a type scale (caption 12, body 14, bodyLarge 16,
  label 14 w600, title 20, heading 24, display 32, each with a fixed
  line height), three elevation presets, and the full colour role set.
  Every colour role exists in light AND dark (`themes.light` /
  `themes.dark`); the old names are aliases (`text` = `onSurface`,
  `textMuted` = `onSurfaceVariant`, `danger` = `error`).
- **Choosing a theme is one attribute.** `<screen theme="dark">`
  compiles to `<RgScreen theme="dark">` and themes the whole subtree:
  primitives read colours from a React context (`RgThemeProvider`,
  `useRgTheme`), never from hard-coded hex (a test greps
  `primitives.tsx` for hex values and fails). No attribute means
  light. Only `<screen>` takes the attribute in this version.
- **Previews carry both palettes.** A preview starts in the theme the
  screen declares and offers a Light/Dark toggle in its chrome; the
  colours resolve through CSS variables, so the toggle swaps the
  palette with no re-render.
- **CSS values snap to the scales.** In component `styles`, spacing
  properties (margin, padding, gap, top/left/right/bottom),
  `border-radius` and `font-size` resolve to the nearest scale value
  at compile time. Off-scale input still compiles, with the snapped
  value, plus a `STYLE_OFF_SCALE` warning whose fix names the snapped
  value: `margin-bottom: 13px` becomes 12. On-scale values and 0 pass
  silently; ties go to the lower value; colours are never snapped.
- **Toggling a class: `[class.name]="cond"`.** When the component
  styles declare `.name`, the binding compiles to a conditional entry
  in the element's generated style array (`cond ? styles.name :
  undefined`), after the static classes from the plain `class`
  attribute; an attribute directive's folded style still merges last.
  Naming a class the styles do not declare, or putting the toggle on
  a block that takes no style (`<icon>`, `<column>`, `<router-outlet>`,
  `<ng-content>`), warns `GEN_CLASS_BINDING` and drops the binding.
  The whole-value and raw-value forms are not supported and warn
  instead of silently doing nothing: `[class]` and `[ngClass]`
  (`GEN_CLASS_BINDING`), `[style]`, `[style.prop]` (with or without a
  unit) and `[ngStyle]`, and static `style="..."` attributes
  (`GEN_STYLE_BINDING`).
- **Text by meaning, not by number.** `h1`/`h2`/`h3`/`p` compile to
  `RgText` at the display/heading/title/bodyLarge steps, and
  `<label>` (new in Stage 4) maps to the label step. `RgText`
  applies the step's size, line height and weight plus the theme's
  on-surface colour, so the type scale the preview shows is the
  scale the app renders. (Before the default polish pass these
  compiled to plain React Native `Text`, which ignores the variant
  prop: headings reached the phone unstyled while the preview
  showed them styled.) `<span>` stays plain `Text`: it is the
  inline element and inherits from the text block around it. See
  `examples/showcase/` and its recipe card for the whole system on
  one screen.
- **One screen grid, one rhythm (default polish pass).** `RgScreen`
  owns the layout grid: its content carries `spacing.lg` (16)
  horizontal padding, `spacing.md` (12) on top, and stacked blocks
  are separated by a 12 gap; a card stacks its children with the
  same 12 gap inside its 16 padding. Primitives carry no horizontal
  margins of their own, so the appbar pill, a card, a bare heading
  and a button all land on the same left and right edges, and a
  button inside a card spans the card's content column exactly.
  Rows carry no horizontal padding either: a row takes its inset
  from its container (screen, card, tab panel), which puts row
  text on the same grid and the hairline on the grid edges. The
  preview renderer mirrors every one of these values.
- **Containers are stacks, and the app bar is opt-in (2026-11-12,
  found by the Rangular Tutorial app).** `<section>`, `<div>` and
  `<header>` compile to `RgSection`, a column with the same 12
  rhythm gap, so a routed screen rooted in a section spaces its
  blocks exactly like a flat screen. They used to compile to a
  bare View with no gap, and routed screens rendered their cards
  attached edge to edge. The app bar draws a menu button only
  with the boolean `menu` attribute, and an avatar only when
  `avatar` text is passed: `<appbar title="Mail" menu
  avatar="M">`. It used to draw both unconditionally, a dead menu
  and a fake user taken from the title's first letter. A button
  with `variant="text"` is the quiet form, for back links and
  secondary actions: no fill, primary coloured label, left
  aligned, same 48 high target. A button's `color` names a role,
  never a paint: `primary` is the default gradient, `secondary`
  is the light member (white fading to tint, a primary label, a
  hairline border), `danger` is red for a destructive action,
  `warning` amber, `success` green, and `neutral` the slate grey
  for a cancelling one. Every filled button is a three-stop
  diagonal gradient in its role's hue family, light at the top
  left and deep at the bottom right; a press deepens the
  gradient one step, and a disabled button fades to a grey
  gradient with a muted label. The `text` variant keeps no fill
  and colours only its label. A static colour outside the six
  is a `GEN_BUTTON_COLOR` error. A button sized
  exactly by a class in the component styles (a width or a
  height, the square action buttons of the tutorial's Pattern
  A demos) gets compact padding and a centred label, so the
  label can use the size it was given instead of the pill's
  wide padding, and the gradient fill follows the corner
  radius the class set: with the full pill curve the fill
  drew a circle inside a square button, and the wide padding
  left so little room that long words broke mid-word.
- **Only meaningful buttons (2026-11-12, same finding).** Back is
  an `<icon-button name="chevron-left" routerLink="/home">`: a
  48 square target, glyph at the left edge, no label, the pattern
  Google apps use. A full width labelled button for going back,
  a menu icon with no menu, an avatar with no user: none of these
  are meaningful controls, and Rangular does not draw them by
  default anymore. If an action needs words, use a button. If it
  is one clear symbol sized action, use an icon button. If it
  does nothing when tapped, do not draw it.

