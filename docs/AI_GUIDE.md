# Rangular framework: AI Guide

The standing directive for this guide, set on 2026-11-12: the whole system must be buildable from its own documentation, by a person or an AI, without guessing.

## What this guide is for

This guide exists so that an AI coding assistant (or a human working
through one) can build correct things with the framework **without
guessing**:
every API is discoverable, there is one obvious way to do each thing, examples
are tiny and copyable, errors teach the fix, and the feedback loop is fast
enough that the AI can iterate on its own mistakes.

Building from documentation fails for predictable reasons: the AI invents props that don't
exist, picks between three ways to do one thing, can't tell whether its code
worked, or reads documentation written as prose for humans when it needed a
lookup table. This layer removes each failure mode.

One fact about the framework shapes everything below: it is
structured like Angular and compiled light like React Native. The
source is organized the Angular way, components with their
templates and services behind dependency injection, with one
obvious place for each piece, which is what makes the code
predictable to write and to read. The compiler then emits plain
React Native code for exactly the components and services in the
source, and no Angular framework runtime ships inside the
generated app, so the bundle stays small and the generated file
stays readable from top to bottom.

## The pieces (Stage 2.5)

1. **`AGENTS.md`** at repo root: what Rangular is, repo map, build/test
   commands, and the golden rules (edit source, never generated output;
   run `npm test` before done).
2. **`llms.txt`** at repo root: one AI-readable index page linking every
   doc, example and package, the front door for any AI. This guide is the
   core file (`docs/AI_GUIDE.md`, the delta tables plus a topic map) with
   topic files under `docs/ai-guide/`; read the core first, then only the
   topic file your task needs.
3. **Recipe cards:** a `README.md` beside every example with a fixed shape,
   *Intent* · *Source* · *What it compiles to* · *Rules used* ·
   *Common mistakes*.
4. **Generated catalog (`rangular catalog`):** emits `catalog.json` +
   `catalog.md` **from the actual code** (agents read `catalog.md`; the
   JSON file is for tools), the tag mapping from codegen's
   exported `TAG_MAP`, primitive props parsed from
   `packages/ui/src/primitives.tsx` with the TypeScript compiler API
   (the primitives are shipped source typed `any`, so their destructured
   parameter patterns are the reliable source of prop names), token scales
   imported from `@rangular-framework/ui` tokens, and the `DIAGNOSTIC_CODES` list.
   A test regenerates the catalog and fails if the committed files are stale.
5. **JSON diagnostics:** `rangular build --json` (and `preview --json`)
   prints a single JSON object, `{ ok, file, outFile?, diagnostics:
   [{ severity, code, message, line, column, file?, fix }] }`, to stdout and
   nothing else, so an AI loop can read an error and fix its own source.
   The per-diagnostic `file` (Stage 5) names the file the diagnostic
   belongs to: the template `.html`, the class `.ts`, or the styles file.
6. **Error messages that teach:** every diagnostic carries a `fix:` line
   with the concrete corrected pattern, in human output and in JSON.

## The delta: what an AI must know

AIs already know Angular and React from training. Rangular source *looks*
like Angular, so the main job of these docs is enumerating the **delta**:
where Rangular is the same, and where it is not (yet). Both tables state
the repo's actual behaviour today (through Stage 12), not aspirations.

### Rangular source vs Angular

**The same**: write it exactly as you would in Angular:

| Angular feature | In Rangular source |
|---|---|
| `@Component` decorator (selector, templateUrl, inline template, styles, styleUrls) | Same; read by the TypeScript compiler API |
| Standalone components (the modern Angular default; no NgModules) | The only form: every component is standalone by construction, importing the children, pipes and services it uses in its own file; there is no module to declare it in. See the NgModules row in the next table |
| `@Input()` / `@Output()` field decorators | Wired (Stage 3): `@Input` fields become props, the literal initializer is the default when unbound; an `@Output` field holding `new EventEmitter<T>()` becomes an `onX` callback prop and `this.x.emit(v)` compiles to `onX?.(v)` |
| Child components (a tag matching another component's selector) | Same, with import-based resolution: the compiler follows the entry file's relative imports and any imported `@Component` class is a usable child, no module/declarations list |
| Templates in separate `.html` files | Same |
| `{{ interpolation }}`, `[prop]` binding, `(event)` binding, `*ngIf`, `*ngFor` syntax | Same syntax, same meaning |
| Pipes in expressions (`expr \| uppercase`) | Wired (Stage 12): the full built-in set (`uppercase`, `lowercase`, `titlecase`, `json`, `date`, `number`, `percent`, `currency`, `slice`, `keyvalue`, `async`) evaluates identically in generated code, the preview and the compiler's evaluator; project pipes come from `@Pipe` classes (next rows). See [Pipes](ai-guide/language.md#pipes-stage-12) |
| Custom pipes (`@Pipe({ name })` classes with a `transform` method) | Wired (Stage 12): the component imports the pipe class like a child or a service; the compiler compiles `transform` (the `this.` of the pipe survives, pipes are plain classes) and registers the name. An unregistered name is a `PIPE_UNKNOWN` error listing every known pipe. See [Pipes](ai-guide/language.md#pipes-stage-12) |
| Attribute directives (`@Directive({ selector: '[name]' })`) | Wired subset (Stage 12): `@Input()` fields, an injected `ElementRef`, and style assignments of the shape `this.el.nativeElement.style.<prop> = <expr>` inside `ngOnInit` or a setter for one input. The compiler folds them into the host element's style. Anything else in the body warns `DIR_UNSUPPORTED`. See [Attribute directives](ai-guide/language.md#attribute-directives-stage-12) |
| Content projection (`<ng-content></ng-content>` in a child template) | Wired (Stage 12) for the single default slot: children written inside a child component's tag render where the child places `<ng-content>`. A `select` attribute warns `PROJECTION_SELECT_UNSUPPORTED` and behaves as the default slot. See [Content projection](ai-guide/language.md#content-projection-stage-12) |
| Class fields as state, methods as actions | Same. This is the core model |
| `@Injectable({ providedIn: 'root' })` services + constructor injection | Wired (Stage 3): services are reactive singletons in a generated container; constructor *parameter properties* (`constructor(private mail: MailService)`) are the injection form; services may inject services |
| Third-party module imports (npm packages, in a component, child, root service or `@Pipe` file) | Wired: the import is carried into the generated module, specifier and bindings as written (default, named with aliases, namespace, type-only, side-effect), merged across the contributing files and carried once, so generated code may use the imported names freely. A binding whose local name the generated module already defines is dropped with a `GEN_IMPORT_COLLISION` warning. See [Third-party imports](ai-guide/components-services.md#third-party-imports) |
| Lifecycle hooks (`ngOnInit`, `ngOnDestroy`) | Wired (Stage 3): `ngOnInit` runs once after first render, `ngOnDestroy` on unmount, `useEffect(..., [])` and its cleanup in generated code |
| `HttpClient.get(url)` returning an Observable you `subscribe` to | Wired (Stage 3): the runtime client wraps `fetch` and parses responses as JSON; `get(url)` returns a real RxJS Observable. The writing verbs ride the same shape (0.6.5): `post(url, body)` and `put(url, body)` send the body as JSON, `delete(url)` sends no body |
| RxJS (operators, Subjects, `pipe`) | Supported: RxJS is the real package, so the full RxJS surface (operators, Subjects, `pipe`) is available, exactly as in Angular. The `async` pipe is wired (Stage 12): generated code subscribes in an effect and renders the latest value; the streamed expression is captured at mount, so stream a stable field or service property, not a fresh method call |
| Angular Material selection controls | Wired (Stage 6): `switch` mirrors `mat-slide-toggle`, `checkbox` mirrors `mat-checkbox`, `switcher` with `option` mirrors `mat-button-toggle-group`, and `radio-group` with `radio` mirrors `mat-radio-group`; all use `[checked]` or `[value]` in and `(change)` out with the next value as `$event` |
| Template-driven forms (`[(ngModel)]`, validators as attributes, `#name="ngModel"` refs) | Wired (Stage 8) on `<input>` only: `[(ngModel)]` writes back through the field's state setter, the explicit `[ngModel]` plus `(ngModelChange)` pair works, `required` / `minlength` / `maxlength` / `email` / `pattern` attributes validate with Angular's error shapes, and refs expose `valid` / `invalid` / `touched` / `dirty` / `pristine` / `untouched` / `errors` to template expressions. See [Forms](ai-guide/forms.md) for the exact limits |
| Reactive forms (`FormGroup`, `FormControl`, `Validators` from `@angular/forms`) | Wired (Stage 8): the classes are runtime classes, a group field is a stable ref-held instance, `[formGroup]` plus `formControlName` binds controls, and `profileForm.get('email')` evaluates in template expressions. See [Forms](ai-guide/forms.md) |
| `<form (submit)="save()">` | Wired (Stage 8) as a lightweight form element: a `<button type="submit">` inside calls the handler after marking every ngModel input touched (and `markAllAsTouched()` on a reactive group). There is no NgForm object |
| Routing (`Routes` array, `<router-outlet>`, `routerLink`, `ActivatedRoute`, `Router`) | Wired (Stage 9) in the modern standalone form: the compiler mirrors the `export const routes: Routes = [...]` array that `provideRouter(routes)` consumes, not the historical `RouterModule.forRoot` module form. The root component hosts one `<router-outlet>`; route components are ordinary components imported by the routes file; `routerLink` (string or array form) on a `<button>` or `<row>` compiles to a navigation press; `ActivatedRoute.snapshot.params` and its `paramMap` Observable, and `Router.navigate` / `navigateByUrl`, are runtime classes. See [Routing](ai-guide/routing.md) for the exact limits |
| Date picker, bottom sheet, dialog and snack bar (`<datetime-picker>`, `<sheet>`, `<dialog>`, `<actions>`, `SnackBar`) | Wired (Stage 10) as documented native adaptations of the Angular Material surface: the picker is one block with iOS style wheels, opening in a centred modal on every platform; datetime runs as two separate steps, the date modal then the time modal; MatBottomSheet and MatDialog become declarative `[open]` plus `(close)` blocks whose children render inside the panel; MatSnackBar keeps the service form through the built-in `SnackBar` injection, `open(message, actionLabel, durationMs)` and a returned ref with `onAction`. Event bindings never hold assignments. See [Pickers and overlays](ai-guide/pickers-overlays.md) for the exact limits |
| Data display (`<tabs>`, `<accordion>`, `<panel>`, `<table>`, `<slider>`, `<progress-bar>`, `<spinner>`, `<chips>`, `<chip>`, badge) | Wired (Stage 11) as adaptations of the Angular Material surface: mat-tab-group becomes `<tabs [index] (change)>` with `<tab label>` children that own their content; mat-expansion-panel becomes a self-managed `<panel>` and mat-accordion a single-open `<accordion>`; mat-table becomes `<table [data]>` with `<column name header>` declarations (identifier columns only, no templates, sorting or pagination); mat-autocomplete becomes `[options]` plus `(optionSelected)` on `<input>` (string options only, no `displayWith`); mat-slider, mat-progress-bar and mat-progress-spinner keep their shapes with snap, clamp and size rules; mat-chip becomes `<chip>` in a `<chips>` row; matBadge becomes a `badge` attribute on `<button>`, `<row>` and `<icon>` only. See [Data display](ai-guide/data-display.md) for the exact limits |

**Not supported yet**: do not use these in Rangular source today:

| Angular feature | Status today | Planned |
|---|---|---|
| Two-way binding `[(x)]` beyond ngModel | Only `[(ngModel)]` on `<input>` is a real two-way binding (Stage 8). Any other `[(x)]` is *parsed* but degrades to a one-way `[x]` prop binding with no write-back; Stage 6 controls use the explicit `[value]` plus `(change)` pattern instead | Not planned beyond ngModel |
| NgModules (`@NgModule`, `providers` arrays, module-scoped DI) | Not supported, resolution is import-based instead: `@Component` classes are entry points, and `@Injectable({ providedIn: 'root' })` classes are the injectable services (Stage 3). An `@NgModule` file errors with `CLS_NO_COMPONENT`; an `@Injectable` without `providedIn: 'root'` is not registered, so injecting it is a `DI_UNKNOWN_TOKEN` error | Not planned as modules |
| Component constructor *bodies* | Translated like a method body since 0.6.5: the statements run once in the mount effect, before `ngOnInit`, which is Angular's order. Constructor parameter properties remain the DI declarations | Wired (0.6.5) |
| Animations (`@angular/animations`, `:enter`/`:leave`) | Not supported anywhere in the compiler | Post-v1 |
| SSR / hydration | Not supported, output is a React Native app, there is no server rendering | Not planned |
| `*ngIf` with `else` / `then` | Detected, warns `GEN_NGIF_ELSE_TODO`, element emitted unconditionally. Workaround: two elements, `*ngIf="cond"` and `*ngIf="!(cond)"` | Later stage |
| Built-in control flow (`@if`, `@for`, `@switch`) and `@defer` | Not supported. Templates use the structural directives `*ngIf` and `*ngFor`; there are no lazy template blocks | Not planned |
| Signals as component state (`signal()`, `computed()`, `effect()`, `untracked()`) | Supported since 0.7.0 with Angular's syntax and semantics: read by calling, `set` / `update` to write, automatic dependency tracking, lazy cached `computed`, effects created in the constructor or `ngOnInit` destroyed with the component. A signal write re-renders the components whose views read it (component granularity, not per-binding). See [Signals](ai-guide/language.md#signals-signals-adoption-version-070) | Supported (0.7.0) |
| Signal inputs and outputs (`input()`, `output()`, `model()`) | Not supported. Inputs and outputs are the `@Input()` / `@Output()` decorators | Not planned |
| Signal Forms, `resource()` / `httpResource()` | Not supported. Forms are the Stage 8 template-driven and reactive APIs; async data is the HttpClient subscribe form or promises in `.then` form | Not planned |
| Two structural directives on one element (`*ngIf` and `*ngFor` together) | Detected, warns `TPL_STRUCTURAL_MULTIPLE`: the first directive is kept, each later one is dropped and named in a TODO comment in the generated code. Nest one element inside the other instead | Enforced (the keep-first degrade is the v1 behaviour) |
| `[class]` / `[ngClass]` whole-value class bindings | Detected, warns `GEN_CLASS_BINDING`, binding dropped: a dynamic class string cannot be resolved to StyleSheet entries at compile time. Toggle one declared class with `[class.name]="cond"` instead (supported, see the styling notes) | Not planned |
| `[style]` / `[style.prop]` / `[ngStyle]` bindings, and static `style="..."` attributes | Detected, warns `GEN_STYLE_BINDING`, dropped: raw CSS values bypass the token-snapped component styles, and a static style attribute has no StyleSheet entry to attach to. Declare a class in the component styles instead | Not planned |
| `[attr.x]` bindings | Detected, warns `GEN_ATTR_BINDING`, dropped: React Native elements have no arbitrary HTML attributes. Use the plain attribute or the specific `[prop]` binding the block documents | Not planned |
| `import A = require('x')` / `import A = B.C` declarations | Detected, warns `CMP_IMPORT_FORM`, dropped: the generated module is an ES module and cannot carry the form. Write an ES module import instead; third-party ES imports are carried (see [Third-party imports](ai-guide/components-services.md#third-party-imports)) | Not planned |
| Full CSS (cascade, inheritance, descendant/id/pseudo selectors, unsupported properties) | Subset only: element and `.class` selectors, a fixed property list; anything else warns (`CSS_SELECTOR` / `CSS_UNSUPPORTED`) and is dropped. Styles apply per element, no cascade | Subset may grow per stage |

### Rangular source vs React

Rangular source is **not React**. Do not write React in it:

| React concept | In Rangular source |
|---|---|
| Components | TypeScript **classes** with `@Component`, never function components |
| Markup | A separate `.html` **template file** (or inline template string). **No JSX anywhere in source** |
| State | Plain **class fields** (`count = 0`). **No hooks, no `useState`, no `useEffect` in source**, the compiler *generates* a function component with hooks underneath |
| Updating state | Mutate the field inside a method: `this.count++`. A field assigned inside any method becomes `useState` in the output; a field never assigned stays a plain constant. Lists change by assigning a new array (`this.items = [...this.items, item]` to add, `this.items = this.items.filter(...)` to remove); `push`, `pop` and `shift` written as plain statements are translated to setter calls, the other array mutation methods warn instead of mutating in place |
| Events | Angular syntax: `(click)="increment()"`, never `onPress`/`onClick` props in source. The compiler maps `click → onPress`, `change → onChange`, `submit → onSubmit`, `input` on `<input> → onChangeText` |
| Conditionals / lists | `*ngIf` / `*ngFor` in templates, never `&&`, ternaries or `.map()` in source (those appear only in generated output) |
| `*ngIf` on a number or string | Fully supported: the generated conditional coerces the condition with `!!(...)`, so a value of 0 or '' hides the element and never leaks into the tree as a stray child (React Native throws for those) |
| Generated `.tsx` | **Output, never source.** Never edit it; change the `.ts`/`.html` and regenerate. Golden `.tsx`/`preview.html` files in `examples/` are regenerated by the CLI, not hand-edited |
| Styling | Component `styles` in the CSS subset, or design tokens. Never `StyleSheet` in source; `StyleSheet.create` exists only in generated output. Spacing, radius and font-size values snap to the token scales (Stage 4, `STYLE_OFF_SCALE`) |

## Topic guide map

Read the delta tables above before writing any Rangular source. Then read
only the topic file your task needs:

- [Language](ai-guide/language.md): Template expressions, pipes, RxJS, signals, attribute directives and content projection.
- [Blocks, controls and icons](ai-guide/blocks-controls-icons.md): Block semantics and composition, the Stage 6 controls and the Stage 7 icon set.
- [Forms](ai-guide/forms.md): Template-driven and reactive forms, validators, refs, FormArray and FormBuilder.
- [Routing](ai-guide/routing.md): The routes file, outlet, routerLink, ActivatedRoute and Router.
- [Pickers and overlays](ai-guide/pickers-overlays.md): The iOS wheel datetime picker, sheet, dialog, event assignment rule and SnackBar.
- [Data display](ai-guide/data-display.md): Tabs, accordion and panels, table, autocomplete, slider, progress, spinner, chips and badge.
- [Components and services](ai-guide/components-services.md): Child components, services and dependency injection, third-party imports and HttpClient.
- [Theming, tokens and snapping](ai-guide/theming.md): Design tokens, themes, the CSS subset and value snapping.
- [Beyond Angular](ai-guide/beyond-angular.md): The Stage 14 missing Material pieces and the Stage 15 beyond-Angular pieces.
- [Tooling and the app scaffold](ai-guide/tooling.md): The Expo app scaffold, the CLI commands, diagnostics, doctor, verify and fix.
- [UI rounds](ai-guide/ui-rounds.md): Dated UI round records: tutorial, gradient shell, Gmail light, safe area, spacing and overlay slot.
- [Version rounds](ai-guide/version-rounds.md): Dated version round records from 0.1.3 to 0.3.2.
