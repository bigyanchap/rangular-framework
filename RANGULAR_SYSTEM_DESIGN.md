# Rangular system design

This document describes how the Rangular framework is built,
for engineers who build frameworks themselves. It is written
for the reference of the makers of Angular and of React
Native: it states exactly where Rangular follows each
platform's model, where it departs, and what each departure
costs. It is a design record, not a tutorial. The user
facing contract is in docs/VERIFICATION.md and
docs/AI_GUIDE.md; the guardrails are in
GUARDRAILS_FOR_VIBECODING.md; what the framework refuses to
do, and why, is in docs/BY_DESIGN.md.

State of the system as written: version 1.2.3. The generated
catalog holds 76 template tags, 70 primitives, 79 icons and
89 diagnostic codes.

## 1. What Rangular is

Rangular is a standalone transpiler. The author writes
Angular-style code: TypeScript classes with `@Component`,
HTML-like templates, constructor dependency injection,
reactive forms, a segment router. Rangular compiles that
code to React Native TypeScript JSX, which runs on the
standard React Native and Expo stack. Hermes compiles the
emitted JavaScript to bytecode itself; Rangular never emits
bytecode, never forks Angular, and never parses TypeScript
by hand. All parsing goes through the official TypeScript
compiler API.

Three consequences follow from that one decision:

- The input language is Angular's surface, not Angular's
  implementation. There is no Angular runtime in the output
  and no zone, no change detector, no Ivy. The semantics
  Angular programmers rely on are re-implemented against
  React's render model, and the places where the two models
  cannot be reconciled are named at compile time rather
  than papered over.
- The output is ordinary React Native. A generated app can
  be read, debugged and ejected like any other React Native
  app. Nothing in the output requires Rangular at runtime
  beyond its small runtime library and its UI primitives.
- The compiler, not the runtime, carries the correctness
  burden. Where a construct cannot be honoured, the
  compiler says so with a coded diagnostic and a written
  fix. Silence is treated as a defect in the framework.

## 2. Design principles

1. **Angular's syntax and habits are the interface.** The
   target author is a developer, or an AI agent directed by
   one, who already thinks in Angular: components, templates,
   services, reactive forms, observables, signals. Where
   Angular has a feature, Rangular carries it as far as the
   React Native target honestly allows, including details
   like the `dirty` flag on a form control reference.
2. **Nothing fails silently.** Every unsupported construct,
   every dropped value, every trap shape the compiler can
   recognise produces a diagnostic with a stable code and a
   concrete fix. This is the framework's central contract
   and most of its machinery exists to keep it.
3. **The preview is a promise.** The browser preview is a
   second renderer of the same templates. It must not
   succeed on anything the app cannot do, and its behaviour
   is parity-tested against the app primitives.
4. **Polish is a system, not luck.** Templates compile to
   pre-polished primitives driven by design tokens, and
   styles are confined to scales. An app written quickly
   still lands on the same spacing, radius, type and colour
   decisions.
5. **Parity between surfaces.** Code that succeeds as a
   mobile responsive web page must succeed as an app. The
   compiler and the primitives are built so the same source
   holds on both.
6. **Prevention over detection, detection over debugging.**
   Shapes known to fail at runtime are either made
   impossible by construction or named at build time. The
   worked example is the nested screen of section 8.3: two
   same-direction scrollers fighting on Android is now a
   shape the UI layer cannot express and the compiler can
   name.

## 3. System map

Four packages, published under the `@rangular-framework`
scope:

| Package | Contents |
| --- | --- |
| `packages/compiler` | The transpiler: parsers, code generators, the style compiler, the preview renderers, the diagnostics registry, doctor, the fixer, the catalog generator. |
| `packages/cli` | The `rangular` command line: build, preview, doctor, catalog, ast, watch, init, verify, fix. |
| `packages/runtime` | The small runtime library the generated code imports: the router, HttpClient, the reactive core (signals), form state, EventEmitter. Real RxJS 7.8.2 is a dependency, not a re-implementation. |
| `packages/ui` | Rangular Material: the primitives (screen, list, input, calendar, editor, and 65 more), the design tokens, the icon path data. Shipped as TypeScript source and consumed by the app directly. |

The compile pipeline, per app:

```
src/**/*.component.ts  (class + template + styles)
src/**/*.service.ts    (injectable classes)
src/app.routes.ts      (route table)
        |
        v
parse     TypeScript compiler API: component fields,
          methods, constructor dependencies, lifecycle;
          template parser: element and binding AST;
          expression parser: the supported subset
        |
        v
analyse   binding validation against the prop table,
          handler existence, stale-read and trap-shape
          analysis over method bodies, route checks
        |
        v
generate  one React Native .tsx module: hooks for fields,
          setter-rewritten methods, primitive elements,
          token-driven styles; a source map back to the
          template
        |
        +--> preview: a static HTML render and an
        |    interactive runtime render of the same AST
        +--> doctor: source-level polish checks
        +--> catalog: tags, primitives, icons, tokens and
             diagnostic codes, generated from the code
```

The catalog is generated, never edited: `rangular catalog`
rebuilds catalog.json and catalog.md from the diagnostics
registry, the tag map, the event tables, the token files,
the icon set, and a parse of the primitives' own function
signatures. Documentation that quotes counts quotes the
catalog. This is what keeps the docs, the compiler and the
AI-facing guide (llms.txt, docs/AI_GUIDE.md) from drifting
apart.

## 4. The source model

An app is a set of component classes, service classes and
one route table. A component is a TypeScript class plus a
template, inline or in a `templateUrl` file, plus styles,
inline or in `styleUrls` files. There is no module system
of Rangular's own: bare third-party imports in a source
file are carried into the generated module verbatim, merged
across contributing files and guarded against collisions
(GEN_IMPORT_COLLISION). Imports of `@angular/*` and
`@rangular-framework/*` are consumed semantically and never
carried. An exported constant with a literal initializer in
a classless file (the `environment.ts` pattern) is carried
verbatim when imported and used as a value. Asset files
cannot be imported; a service method returning a `require`
of the asset is the taught pattern.

## 5. The compiler

### 5.1 Parsing

`parseComponent` reads the class with the TypeScript
compiler API and extracts fields with their initializers,
methods with their bodies as statement lists, constructor
parameters as dependency tokens, and the two wired
lifecycle hooks, `ngOnInit` and `ngOnDestroy`. The template
parser produces an element AST with attributes, property
bindings, event bindings, two-way bindings, template
reference variables and structural directives. A separate
expression parser covers the expression subset templates
and methods use: property access, calls, literals,
ternaries, binary and unary operators, array literals, and
pipes in interpolations.

One known extraction gap is recorded plainly: class getters
are not extracted, so form code uses `.get('name')` with an
`as FormArray` cast at the use site. It is a gap, not a
design position.

### 5.2 The method subset, and honest degradation

Method bodies are translated statement by statement. The
supported statements are expression statements, returns,
ifs, and variable declarations. Iteration is expressed with
`map`, `forEach`, `filter` and `reduce`; literal ranges are
arrays. `Date.now()` and `Date.parse()` compile; promise
chains with `.then()` compile.

Outside the subset, the compiler degrades in the open,
never in silence: a loop, a `new` expression, a `typeof`, a
`try`, or an `await` produces a METHOD_UNSUPPORTED warning
and a TODO comment at the exact place in the generated
code. An `async` method compiles to a plain function and
its awaited line is dropped, with the same warning and
TODO. The author always learns, from the build output,
which lines the app does not contain.

### 5.3 Code generation and the render model

Generated components are React function components.

- A component field becomes a `useState` hook. Assignments
  in methods are rewritten to setter calls, so a write
  re-renders. The two array mutations that read naturally,
  `push` and `pop`, are rewritten through the setter
  (`concat`, `slice`); `splice` and `sort` are named
  METHOD_UNSUPPORTED rather than silently mutating.
- A field whose initializer is a stream or a signal (a
  Subject, an Observable family value, `signal(...)`) is
  ref-held instead: it is created once, not per render.
- Constructor bodies are translated and run once, in the
  mount effect, before `ngOnInit`. This preserves the
  Angular ordering authors rely on (a constructor that
  starts a load behaves as it does in Angular) without a
  class instance at render time.
- Service classes become shared instances with plain
  fields. A service field assignment bumps a version
  counter; subscribed components re-render. A mutation
  inside a service field does not notify, which is one of
  the two reasons the deep-mutation diagnostic of section
  10 exists.
- Because a method runs against the render that created
  it, the classic stale-closure shapes are real in this
  model, exactly as in React. The compiler therefore
  analyses method bodies for them (section 10): a field
  assigned, read, and assigned again in one flow
  (GEN_FIELD_REREAD), and a timer created in a lifecycle
  body whose callback reads a field (GEN_TIMER_STALE).
  The taught remedy is the service: state that must tick
  lives in a service, whose fields are instance fields and
  cannot go stale.

### 5.4 Templates and bindings

Template tags map to primitives through a tag map in the
generator (`<screen>` to RgScreen, `<input>` to RgInput,
and so on for the 76 tags); an element with no mapping that
matches a child component's selector compiles to that
component. Structural directives: `*ngIf` conditions are
emitted coerced (`!!(cond)`), `*ngFor` maps over the array,
and one element may carry only one structural directive;
a second is dropped and named (TPL_STRUCTURAL_MULTIPLE).
`[class.x]` toggles work, including hyphenated class names;
`[style]` and `[ngStyle]` are not supported and are named.
Pipes are functions with a fixed registry; the `json` and
`async` pipes cover the common cases.

Every binding is validated before generation (section 10):
event handlers must name a method or field the component
actually has, and props must exist on the element or, for
child components, on the child's `@Input` fields.

### 5.5 Forms

Reactive forms are implemented in the runtime as real
state objects: FormControl, FormGroup and FormArray hold
value, validity, touched and dirty state, and expose
`valueChanges` as a real RxJS Observable. Template-driven
forms bind with `ngModel`; a template reference variable
such as `#emailField="ngModel"` exposes the full control
state set, including `dirty`, because the audience's
Angular habits include reading it. Validators are the
Angular set used by the surface (required, email,
minlength, and friends), enforced identically in the app
and the preview.

### 5.6 Dependency injection

Constructor parameters are resolved by token from a
registry of the app's services plus the runtime's built-ins
(Router, HttpClient, ActivatedRoute, FormBuilder, and the
SnackBar token). An unresolvable token is a compile error
(DI_UNKNOWN_TOKEN), which among other things names the
mistake of injecting a component-scoped service such as
SnackBar into a service. There is no hierarchical injector;
scoping beyond the app level does not exist in v1, and the
diagnostic is the boundary marker.

### 5.7 Routing

The router is a segment matcher over the route table:
plain segments, `:param` captures as strings, a `**`
wildcard, and redirects. `Router.navigate` takes command
arrays; `navigateByUrl` takes a whole path.
`ActivatedRoute.paramMap` is a BehaviorSubject-backed
Observable, so the Angular subscription idiom works as
written. Two deliberate v1 limits: navigating to the
identical path is a no-op (a restart must change the path),
and a parameter change remounts the component rather than
reusing it. Guards, resolvers, lazy routes, child routes
and query strings are unsupported and named at compile
time (GEN_ROUTE_UNSUPPORTED). Two newer checks close
silent navigation failures: a literal navigate target that
no declared route matches is named (GEN_NAV_UNDECLARED,
silenced by a `**` route, which by design matches
everything), and a root template that carries a screen
with routing on but no `<router-outlet>` is a compile
error (GEN_ROUTER_NO_OUTLET), because the generated screen
reads a route value that only the outlet creates, and the
app would otherwise throw at startup into a blank page.

## 6. Reactivity: three models, one syntax surface

Rangular carries three reactivity models, because Angular
authors use all three:

1. **Plain fields.** The default. Writes go through
   generated setters (section 5.3). Simple, and the model
   the stale-read diagnostics guard.
2. **RxJS, the real library.** RxJS 7.8.2 is a dependency
   of the runtime. HttpClient verbs return Observables,
   `paramMap` is an Observable, form `valueChanges` are
   Observables, and EventEmitter extends Subject, so
   `pipe` and the operators behave exactly as in Angular.
   `ObservableLite` survives only as a compatibility alias
   for `Observable`.
3. **Signals, with Angular's call syntax and semantics.**
   `signal`, `computed`, `effect` and `untracked` are
   implemented in the runtime's reactive core: computed
   values are lazy, cached and glitch-free; equality is
   `Object.is` unless an `equal` function is given; an
   effect's cleanup runs when the effect is destroyed, and
   component effects are destroyed with the component. A
   write inside a computed is diagnosed at compile time
   (GEN_SIGNAL_SCOPE) and throws at runtime. Tracking is
   component-granular in v1: every generated component
   carries a render tracker, and a signal write re-renders
   exactly the components whose views read the value.
   Signal `input()`, `output()` and `model()`, and the
   RxJS bridge (`toSignal`, `toObservable`), are named
   follow-ups, not v1.

The three models compose the way they do in Angular: a
service may hold a signal, a component may read it in its
template, and an Observable may feed a field. The compiler
decides per field which storage the generated code uses
(state hook, ref-held stream, ref-held signal) from the
field's initializer, so the author writes one style and
the models stay distinct underneath.

## 7. The UI layer: Rangular Material

Templates do not compile to raw React Native views. They
compile to 70 primitives (RgScreen, RgInput, RgList,
RgCalendar, RgEditor, RgColorPicker, and the rest) that
carry the polish: spacing, touch targets, haptics, focus
and keyboard behaviour, and both themes. The primitives
are plain React Native components, readable and forkable;
the framework's opinion lives in them, not in a runtime
interpreter.

**Design tokens.** Colour roles (primary, secondary,
danger, warning, success, neutral, plus surface and text
roles), typography roles and spacing values are defined
once per theme, light and dark. A filled button is a
three-stop diagonal gradient in its role's stops, in both
themes; pressing deepens the stops one step. A static
button colour outside the six roles is a compile error
(GEN_BUTTON_COLOR).

**The style compiler.** Styles are a deliberate CSS
subset, compiled to React Native style objects. The
allowlist is explicit (layout, spacing, borders, colour,
type); an unsupported property is dropped with a
CSS_UNSUPPORTED warning that names it, never in silence.
Values snap to scales: spacing 4, 8, 12, 16, 20, 24, 32;
radius 8, 12, 16, 20, full; font sizes 12, 14, 16, 20, 24,
32. An off-scale value is snapped and named
(STYLE_OFF_SCALE). Width and height are not snapped. The
subset is the price of the guarantee that a style means
the same thing in the app and in the preview.

**Icons.** Icons are Google Material Symbols, rounded,
filled, weight 400, compiled into the app as path data
(79 in the current catalog). There is no icon font and no
runtime fetch. The rule in the codebase is strict: the
right glyph for the word, or a diagnostic; never a
near substitute and never a hand-drawn shape
(GEN_ICON_UNKNOWN names an unknown icon at build time).

## 8. Screen, scroll and overlay architecture

### 8.1 One scroller per page

RgScreen owns the page's single vertical ScrollView. A
list inside a screen does not scroll itself: it renders as
a plain view and lends its contracts to the screen through
a scroll context. The screen runs the list's pull refresh
on its own RefreshControl and calls the list's
end-reached handler from its own scroll handler, with the
FlatList semantics authors expect, including the fill
behaviour: when the content is shorter than the viewport,
the end is already in reach and the handler fires. One
list may hold the refresh contract and one the end-reached
contract; a list that declares both, or a second list that
declares a taken contract, is named at compile time
(GEN_LIST_CONTRACT_CLASH, GEN_LIST_DUPLICATE) instead of
losing the contract silently at runtime.

### 8.2 The overlay slot

Dialogs, sheets, drawers, menus and the lightbox render
through the screen's overlay slot, above the scroller and
subject to the keyboard lift, instead of being positioned
inside the page flow where a native surface can anchor
them wrongly. Pickers follow the same rule: the date and
time picker always opens as a modal dialog with iOS-style
wheels (year, month, day order; 40px rows; a fixed span of
301 years so the list never rebuilds under a live scroll),
on every platform. The calendar's month jump, originally
inline wheels inside the page, was moved into the same
dialog form: two scrollers inside a page scroller is a
shape the framework no longer ships.

### 8.3 Nested screens render embedded

A screen inside a screen used to put two same-direction
vertical scrollers on one page. On Android the two fought:
scrolling down past a certain point flickered at a steady
cadence, and scrolling up stopped it. The fix is
construction, not detection: RgScreen reads the scroll
context, and when a parent screen exists it renders
embedded, as a flat themed region with no scroller, no
safe-area layer and no chrome of its own. Its children
keep the outer screen's theme and its scroll, refresh and
end-reached contracts. A screen written literally inside
another screen in one template is also named at build
time (TPL_NESTED_SCREEN); nesting by composition, a demo
component inside a page, stays silent by design, because
the embedded rendering makes it safe. This is the design
pattern of section 2, principle 6, in its smallest form:
make the failure unrepresentable, then name the literal
shape anyway.

### 8.4 Keyboard and safe area

The screen scrolls by exactly the focused field's overlap,
so the field's bottom rests 20px above the keyboard, and
overlays re-measure against the keyboard at intervals
while it settles. Text fields carry no input accessory
view; the single exception is the one-time code (OTP) input
on iOS, whose check disc dismisses the keyboard, because a code field
with the keyboard up has no other honest dismissal path.
Safe area uses react-native-safe-area-context: the screen
root is a provider, and the body pads itself from the
measured insets, because React Native's built-in
SafeAreaView is a no-op on Android and an app must not
depend on it.

## 9. The preview

The preview is a second and a third renderer of the same
template AST: a static HTML render, and an interactive
render whose runtime is a JavaScript string the compiler
emits alongside it. Both live in one file
(renderPreview.ts) and both must change together; a change
to the interactive runtime changes every example's committed
preview file, and those files are regenerated and committed,
so a preview drift is a diff a reviewer can see.

Parity is tested, not hoped for. The chart model that
draws in the app is mirrored in the preview runtime and
the two are parity-tested shape for shape. The preview
carries a small mirror of the RxJS surface and of signals,
with one documented simplification: preview effects re-run
synchronously. Where the preview cannot do what the app
does, it says so in its own documentation rather than
approximating silently; the standing rule is that the
preview must not succeed on what the app cannot do.

## 10. Verification as a subsystem

Verification is not a linter bolted on. It is a subsystem
with its own registry, its own generated tables, and its
own commands, and it is the reason the framework can be
used at the speed AI generation allows.

**The registry.** Every diagnostic is registered in one
place (packages/compiler/src/diagnostics.ts) with a stable
code, a severity (error or warning), a message that states
the consequence, and a written fix. Codes are never
renamed or reused once shipped; that stability promise is
what lets an AI agent, a CI job and a human all key on the
same names. The current registry holds 89 codes.

**Validation before generation.** A closure in the
generator walks the template AST and checks, among others:
handler existence (TPL_HANDLER, an error), prop existence
against the prop table (GEN_UNKNOWN_PROP, an error), the
list contracts and the nested-screen shape of section 8,
button and switch colours, icon names, and picker
attributes. Analysis passes over method bodies add the
state traps: GEN_FIELD_REREAD (a field assigned, read and
reassigned in one flow, including one level into a helper
the method calls), GEN_TIMER_STALE, and GEN_DEEP_MUTATION
(an assignment into a field's index or property, which no
setter ever sees).

**The prop table cannot drift.** The table of legal props
per element is generated from the primitives themselves:
a script parses the exported Rg* functions' signatures
from the built catalog and the generator's tag map, and a
test fails if the committed table and the primitives
disagree. Child components are validated against their
declared `@Input` fields by the same check. A near match
produces the fix line ("Did you mean 'label'?"), which is
also what the fixer applies.

**Strict mode.** Warnings are build output in a normal
build and build failures under strict mode. Scaffolds ship
strict (`rangular.json` carries `"strict": true`), so a
named trap cannot drift into a release by being
overlooked.

**Doctor.** A second, source-level pass checks polish
rules the compiler does not own: raw hex colours where a
token belongs, image sizes, off-scale values in files the
build did not touch, raw text outside text elements, and
tap target sizes (the DOC_* codes). An in-code comment
(`/* doctor: allow-hex ... */`) records a deliberate
exception at the place it applies.

**One gate: `rangular verify`.** Four stages, one exit code:
the strict build, doctor, the app's own tests when a test
script exists in a parent package.json, and a render
stage that requires the root component's preview to
produce real output. With `--json`, every diagnostic is
emitted as structured data through the same serializer the
build uses, so an agent loop consumes findings as data,
not as prose to parse.

**Mechanical repair: `rangular fix`.** The fixer applies the
repairs that need no judgement: off-scale style values are
rewritten at their snapped values, unsupported style
properties are removed and replaced with a comment that
names the code, and a GEN_UNKNOWN_PROP near match is
renamed in the template, on built-in elements and on
child component bindings alike. It then recompiles and
reports the fresh verdict. Anything that needs a decision
is left for the author, named.

**The measured claim.** docs/BENCHMARK.md records the
experiment the positioning rests on: one spec, built in
Rangular and in raw React Native by the same author, with
the same four mistakes seeded in each idiom (a handler
typo, a wrong prop, an off-scale margin, a stale state
read). The Rangular gate named all four and repaired two
itself; TypeScript named two and stayed silent on the
other two, which shipped in a successful bundle. One app,
one author, one run: the limits are stated in the
document.

## 11. The CLI and the scaffold

The `rangular` command line is the framework's front door:
build, preview, doctor, catalog, ast, watch, init,
verify, fix. `build`, `verify` and `fix` default to
`src/app.component.ts` when called with no arguments in an
app folder, because that is the shape of an agent loop:
edit, run one command, read the verdict. `init` writes a
dressed starter app (the token-driven look is the default,
not a theme applied later), a `rangular.json` with strict
mode on, and an AGENTS.md that teaches the verify loop to
any AI agent that opens the project. Inside a framework
checkout the scaffold depends on the packages by `file:`
paths; outside, by version ranges from npm, so the same
starter works for the framework's own development and for
its users.

## 12. Decisions and trade-offs

| Decision | Alternative | Why, and what it costs |
| --- | --- | --- |
| Transpile to React Native components | Interpret templates at runtime, or fork Angular | The output stays ordinary, debuggable React Native, and the compiler can verify before anything runs. Cost: every Angular feature must be re-implemented against React's model, and some cannot be (section 13). |
| Fields become hooks, writes become setter calls | A proxy or observable store behind the class | The generated code is idiomatic React that a React Native engineer can read. Cost: the stale-closure shapes of React exist, and the compiler must analyse for them (GEN_FIELD_REREAD, GEN_TIMER_STALE). |
| Real RxJS as a dependency | A home-grown observable subset | Operator semantics are exactly Angular's, with no parity risk. Cost: the bundle carries RxJS; a small mirror is still needed for the preview. |
| Component-granular signal tracking | Fine-grained DOM-style updates | React renders components, not nodes; the tracker re-renders exactly the components that read a changed signal. Cost: a component re-renders whole when any signal it reads changes. Finer granularity is named future work. |
| A CSS subset with scales | Full CSS, or inline style objects only | One meaning per style in app and preview, and polish by construction. Cost: real CSS authors meet edges (no `display`, no `align-self`, no `flex-wrap`) and are told so by name. |
| One scroller per page, contracts lent to the screen | Every list scrolls itself | Nested same-direction scrollers are the Android failure class of section 8. Cost: one list per contract per screen, enforced by diagnostics. |
| Errors over silent degradation | Compile what you can, drop the rest | An AI-driven workflow has no human reading every line; a silent drop becomes a runtime bug. Cost: code that compiled quietly in other stacks fails here until it is written in the supported shape. |
| The catalog is generated from the code | Hand-maintained documentation tables | Counts, props and codes in the docs are the compiler's own facts. Cost: any primitive or diagnostic change makes the catalog stale until regenerated, and a test enforces it. |

## 13. Known limits

Stated once, plainly, for the same reason everything else
in this design is stated: a framework that names its
limits can be trusted about its capabilities.

- No server rendering, no hydration story. The target is
  React Native and its web export.
- Routing has no lazy routes, no guards or resolvers, no
  child routes, no query strings. Each absence is a named
  diagnostic, not a silent no-op.
- A parameter change remounts the routed component in v1.
- The method subset has no loops, no `await`, no `new`, no
  `try`. Degradation is warned and TODO-marked in the
  generated code.
- Class getters are not extracted (section 5.1).
- Signal inputs, outputs and models, and the RxJS bridge,
  are designed follow-ups, not shipped.
- The stale-read analysis follows one helper level and
  treats branches as alternatives; deeper chains are
  outside its proof.
- The navigation check judges literal targets only;
  computed targets are the author's responsibility.

docs/BY_DESIGN.md keeps the per-item reasoning and the
taught alternative for each.

## 14. Testing and the integration app

The framework's own suite (637 tests as of this writing)
covers the compiler, the diagnostics and their fixes, the
preview parity mirrors, the style compiler, the CLI
commands end to end in temporary directories, and source
shape contracts for the native behaviours that only exist
in primitives.tsx (the OTP accessory, the embedded screen,
the slider's local coordinates). Example apps under
examples/ each ship the same five parts: compiler support,
tests, the tiny example itself, its generated output and
committed preview files, and a recipe card. A capability
without all five does not ship.

The integration test is a real app: the Rangular Tutorial,
100 lessons with live demos, is built with the framework
and must pass `rangular verify` clean under strict mode, with
byte-identical generated output, before a framework change
is accepted. Device behaviour is the final check and is
deliberately not automated away: the framework's maintainer
tests on physical phones, because an automated pass cannot
prove how a native behaviour feels and performs on a real
device.

---

Written against framework version 1.2.3, catalog 89
diagnostic codes, repository
github.com/bigyanchap/rangular-framework. License:
Apache 2.0.
