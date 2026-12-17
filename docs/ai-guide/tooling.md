# Rangular AI Guide: Tooling and the app scaffold

The Expo app scaffold, the CLI commands, diagnostics, doctor, verify and fix. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## The Expo app scaffold (Stage 12)

- **`rangular init <dir>` is unchanged** (a loose starter component).
- **The default dress (2026-11-21).** The framework tokens carry
  the design language the tutorial samples were dressed in, so a
  new app opens in it from the first run: primary is the app blue
  `#0b57d0`, `primaryContainer` is the light tint `#e8f0fe`,
  `success` is the Gmail green `#34a853`, and the brand gradient
  stops are blue (`#0849ad`, `#0b57d0`, `#4285f4`) in both themes.
  The scaffolded starter is a small routed app composed in the
  language: a welcome page (the logo brand mark over a dawn
  gradient carrying its own stops, a white panel, the
  positioning lines, a Samples button), a samples list, and
  three sample apps (todo list, internet of things, alarm), each
  its own component, template and styles. `examples/dressed/` is
  the design language recipe card: the patterns are composition,
  plain sections and styles over the tokens, not new primitives.
  **`rangular init <name> --app`** scaffolds a real Expo app. A bare
  name (no path separators) creates the app at
  `<repoRoot>/apps/<name>` inside the Rangular checkout the CLI
  belongs to; an explicit path is used as given. Bare names may only
  use letters, digits, dot, underscore and hyphen (`.` and `..` are
  refused with `CLI_INIT_UNSAFE`); a non-empty target is refused.
- **The app resolves the repo's packages** through `file:` dependency
  specifiers in its `package.json`, computed relative from the app
  directory to the checkout's `packages/ui` and `packages/runtime`,
  and its `metro.config.js` is the standard monorepo config
  (`watchFolders` on the repo root, `nodeModulesPaths` for both
  roots), so the app always builds against the checkout it was
  scaffolded from.
- **The pins are the Expo SDK 58 set**: `expo ~58.1.3`,
  `react 19.3.0`, `react-native 0.88.2`, `react-native-svg 15.16.0`,
  `react-native-safe-area-context ~5.11.1`,
  `@react-native-async-storage/async-storage 2.2.0`,
  `@react-native-masked-view/masked-view 0.3.2`,
  `expo-image-picker ~58.0.10`, `expo-document-picker ~58.0.5`,
  `expo-font ~58.0.12`, `expo-haptics ~58.0.8`, `rxjs ^7.8.2`, with
  `@babel/core ^7.25.2`, `@types/react ~19.3.0`,
  `babel-preset-expo ~58.0.0` and `typescript ~6.0.3` as dev
  dependencies. The two picker packages are in
  the set because they are required dependencies of any app built
  on `@rangular-framework/ui`: `RgFilePicker` names both in literal requires
  and Metro resolves those at bundle time. They were chosen for mutual
  compatibility from the SDK's published set, not installed or
  device-verified from the build environment. The set moved from
  SDK 54 to SDK 58 on 2026-11-12 because the store build of Expo Go
  supports SDK 58 only and refused an SDK 54 app.
- **The starter is compiled at scaffold time**: `src/app.component.ts`
  and its template are the usual starter source, and `src/AppRoot.tsx`
  is the real compiler output for it, generated during `init`, not a
  stored sample. `App.tsx` renders `AppRoot`. After editing the
  component, recompile it with `rangular build` (or `watch`) from the
  app folder, as the app README spells out.
- **Run it**: `cd apps/<name>`, `npm install`, `npx expo start`, scan
  the QR code in Expo Go.
- **Back behaviour, stated plainly**: with routing, in-app navigation
  is complete, but the Android hardware back button is not wired to
  the Rangular navigator in this version: the compiled root module
  keeps its navigator private, so `App.tsx` cannot call `back()` on
  it, and the scaffold does not pretend otherwise. In-app back
  affordances (a button that navigates explicitly) work today.
- **What was verified**: the scaffold's structure and the starter's
  compilation are covered by the test suite, including a rebuild
  inside the scaffolded app. An actual Expo Go launch on a device was
  not run in the environment that built the scaffold; the first
  `npx expo start` on a real machine is the device proof.

## Tooling (Stage 5)

The CLI is complete in v1. One line per command:

| Command | What it does |
|---|---|
| `rangular build [<component.ts>] [--out <file.tsx>] [--json] [--source-map]` | Compile one component to React Native TSX; with no arguments, compile the app in the current folder: `src/app.component.ts` to `src/AppRoot.tsx` |
| `rangular ast <template.html>` | Print a template AST |
| `rangular preview <component.ts> --out <file.html> [--json]` | Render the interactive dev preview |
| `rangular catalog [--out <dir>]` | Regenerate catalog.json and catalog.md from the code |
| `rangular watch <component.ts> --out <file.tsx>` | Compile now, then recompile on every change to the component, its template or its imports; the watch set re-resolves after each compile; Ctrl+C stops cleanly |
| `rangular init <dir>` | Scaffold a starter project (welcome screen, README, .gitignore); refuses a non-empty directory |
| `rangular init <name> --app` | Scaffold a real Expo app (Stage 12): a bare name lands in the checkout's `apps/` folder, an explicit path is used as given; the starter component is compiled into `src/AppRoot.tsx` at scaffold time. See [The Expo app scaffold](#the-expo-app-scaffold-stage-12) above |
| `rangular doctor <component.ts> [--json]` | The polish linter below |
| `rangular verify [<component.ts>] [--json] [--no-strict]` | The one gate: strict build, doctor, the app's test script when it has one, and a render of the root preview; the exit code is the verdict, `--json` carries stages and diagnostics as data |
| `rangular fix [<component.ts>] [--json]` | Apply the mechanical fixes: off-scale style values written back snapped, unsupported style properties removed with a comment, a prop renamed when exactly one near match exists, on a built-in element or as a child component @Input binding; ends with a fresh compile |

**Per-file diagnostics.** Every diagnostic may carry a `file`: template
diagnostics name the `.html` file, class diagnostics the `.ts` file,
style diagnostics the file holding the styles. The `--json` payloads
include it per diagnostic (the top level `file` still names the entry
component), and human output prints the file when it differs from the
entry file. For style findings in an inline `styles` array, the line
is counted within the style text itself.

**Source maps.** `build --source-map` writes `<out>.map` (source map
v3) and appends the `//# sourceMappingURL=` comment to the generated
file, only with the flag. Granularity is block level in v1: the
generated component function start maps to the class declaration, and
each top level template element's JSX start maps to the element's
line and column in the template. Per-expression maps are post-v1.

**Doctor rules.** Doctor reports findings as diagnostics with `DOC_`
codes; it never changes anything.

| Code | Severity | Rule |
|---|---|---|
| `DOC_HEX_COLOR` | warning | A hex colour literal in styles; use a colour role instead |
| `DOC_OFF_SCALE` | warning | A spacing, radius or font-size value the compiler would snap (doctor reuses the compiler's snapping logic) |
| `DOC_RAW_TEXT` | warning | Loose text directly inside `screen`, `card` or `list` instead of a text element |
| `DOC_TAP_TARGET` | error | A `(click)` element sized below 44 by 44 in its styles |
| `DOC_IMG_SIZE` | error | An `<image>` tag without declared width and height; the doctor enforces the declared size |

Exit code is 1 only when an error-severity finding (or a compile
error) exists; warnings alone exit 0. One suppression exists: a CSS
comment containing `doctor: allow-hex` in a style text disables
`DOC_HEX_COLOR` for that file's styles, for deliberate brand colours
that are not Material roles (see the day-plan-row recipe card).

**Verification: strict mode, `rangular verify`, `rangular fix`.** A scaffolded
app carries `rangular.json` with `"strict": true`: `rangular build` and
`rangular doctor` in that folder treat every warning as an error, so a
dropped declaration or a snapped value stops the build instead of
quietly changing the page. `--strict` forces it for one run,
`--no-strict` relaxes one run. Three diagnostics guard the classes
that used to fail silently: `TPL_HANDLER` (error) when an event
binding names a method the component does not have, `GEN_UNKNOWN_PROP`
(error) when an attribute or binding on a known element is not one
of its catalog props (child components are checked the same way,
against their declared @Input fields), and `GEN_FIELD_REREAD`
(warning) when a component method assigns a field, reads it, and
assigns it again, or assigns a field and then calls a helper
method that reads it, because the read sees the value from before
the method ran; carry the value in a local const and assign once,
or pass the new value to the helper as an argument. The
runtime prevention guards add: `GEN_TIMER_STALE` (warning) for a
`setInterval` or `setTimeout` created in ngOnInit or the
constructor whose callback reads a field (the callback reads the
first render's value forever; keep timers in a service),
`GEN_DEEP_MUTATION` (warning) for an assignment into a field's
insides, which no setter sees, `GEN_LIST_CONTRACT_CLASH` and
`GEN_LIST_DUPLICATE` (warnings) for list scroll contracts a
screen can lend to only one list each, `GEN_NAV_UNDECLARED`
(warning) for a literal navigate target no route declares, and
`GEN_ROUTER_NO_OUTLET` (error) for a routed root component whose
template carries a `<screen>` but no `<router-outlet>`: the
generated screen reads the current route for its scroll key and
only the outlet creates that value, so the app would throw at
startup; add the outlet inside the root template. The working loop is:
write, run `rangular verify`, apply the named fixes (or `rangular fix` for the
mechanical ones), run `rangular verify` again, and call the work done
only on a clean run. The full contract is docs/VERIFICATION.md.
The guardrails in one place, with the trap and the fix for
each, are in GUARDRAILS_FOR_VIBECODING.md at the repo root;
read it before writing code.

**Style snapshot goldens.** Each example carries a
`styles.snapshot.json`: the preview's resolved key styles per element
role for both themes, plus the example's own parsed component styles,
derived from the same token data the preview renders from. A test
regenerates and compares them; drift fails until the snapshot is
deliberately updated. Structural and style goldens stand in for
screenshot goldens until a device screenshot pipeline exists.

**The preview is a promise.** Any code that is successful as a mobile
responsive must be successful as an app: the preview renderer follows
React Native defaults (column flex, text only inside text elements),
the compiler warns and approximates unsupported CSS instead of letting
the preview silently succeed with web behaviour, and anything the app
cannot do surfaces as a diagnostic. A parity guard test scans every
example's generated `.tsx` for web-only APIs, web tags and
out-of-subset style properties. The full statement is in the README
and docs/UI_POLISH.md.

## The proof test

This is proven by doing, not claiming: a fresh AI session is
given **only** `llms.txt`, the catalog, and the recipe cards, no compiler
source, plus one sentence ("Build a profile card screen: avatar, name, a
follow button that toggles to Following, and a list of three posts"). Its
source must compile with zero errors and its preview must render and toggle.
Anything it had to guess is a docs bug, and the gap is fixed in the docs.

## Standing rule for every later stage

Every new capability ships with, in the same commit: the tiny example, its
recipe card, the catalog regeneration, and its tests. A capability without
its recipe card is not done, the same way a fix without tests is not done.
