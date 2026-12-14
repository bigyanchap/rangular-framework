# Rangular AI Guide: Language

Template expressions, pipes, RxJS, signals, attribute directives and content projection. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Supported template expressions

The expression language inside `{{ }}`, `[prop]="..."`, `*ngIf="..."` and
method bodies is a defined subset: do not assume all of TypeScript:

- Identifiers and member access: `title`, `m.from`, `mails.length`
- Literals: strings (`'Follow'`), numbers, `true` / `false`, objects in
  field initializers, and array literals in any expression (Stage 9:
  `['/mail', m.id]` is what the `[routerLink]` array form is made of)
- Arithmetic `+ - * / %`, comparison `== === != !== < > <= >=`, logic `&& ||`
- Unary `!` and `-`, including on the right-hand side of an assignment:
  `this.following = !this.following` is supported and is the toggle pattern
- Ternary: `following ? 'Following' : 'Follow'`, supported in interpolation
  and bindings; you do not need two `*ngIf` elements for a two-state label
- Method calls: `increment()`, `save($event)`; calls on members of fields
- Pipes: the full built-in set (`uppercase`, `lowercase`, `titlecase`,
  `json`, `date`, `number`, `percent`, `currency`, `slice`, `keyvalue`,
  `async`) plus any `@Pipe` class the component imports; an unknown pipe
  is a `PIPE_UNKNOWN` error, not a silent pass-through

## Pipes (Stage 12)

- **The built-in set is complete**: `uppercase`, `lowercase`,
  `titlecase`, `json`, `date`, `number`, `percent`, `currency`,
  `slice`, `keyvalue`, `async`. All three evaluators agree exactly:
  the compiler's evaluator (server paint and tests), the generated
  code's runtime `pipe()` from `@rangular-framework/runtime`, and the preview
  page. A parity test runs one table through all three.
- **date**: the value may be a `Date`, an ISO string or epoch
  milliseconds; anything else passes through unchanged. Named formats:
  `shortDate` = `M/d/yy`, `mediumDate` = `MMM d, yyyy` (the default),
  `shortTime` = `h:mm a`, `medium` = `MMM d, yyyy, h:mm:ss a`,
  `short` = `M/d/yy, h:mm a`. Any other string is a custom format
  using the tokens `yyyy`, `yy`, `MMM`, `MM`, `M`, `dd`, `d`, `HH`,
  `H`, `hh`, `h`, `mm`, `ss`, `a`. Formatting is local time; there is
  no timezone or locale argument in v1.
- **number / percent**: `number:'1.2-2'` is a digitsInfo: minimum
  integer digits, minimum fraction digits, maximum fraction digits.
  The value rounds to the maximum, pads to the minimums, and groups
  the integer part with commas. `percent` multiplies by 100 first and
  appends `%`. An unreadable digitsInfo falls back to the default
  (`1.0-3` for number and percent, `1.2-2` for currency) instead of
  throwing, the same in all three evaluators.
- **currency**: `currency:'USD'` prefixes the symbol and defaults to
  two fraction digits. Symbol table: USD `$`, EUR `€`, GBP `£`,
  INR `₹`, NPR `Rs`. An unknown code prints the code itself
  (`XYZ 49.50`); the second argument `'code'` forces the code form;
  the third argument is a digitsInfo.
- **slice** works on strings and arrays, with JavaScript slice
  semantics including negative indexes; anything else passes through.
- **keyvalue** turns an object into `{ key, value }` entries sorted
  by key (plain string ordering), which is what makes it usable as a
  `*ngFor` source: `*ngFor="let fact of facts | keyvalue"`.
- **async**: `{{ stream$ | async }}` renders the latest emitted
  value, starting from `null`. Generated code gives each distinct
  streamed expression a state slot plus an effect that subscribes on
  mount and unsubscribes on unmount; the expression is captured at
  mount, so stream a stable field or a service property assigned in
  the service's constructor (the supported shape), not an expression
  that builds a new observable per render. The value must be an
  Observable (an object with `subscribe`), which is what
  `HttpClient` returns and what a service can hold. In the preview the page keeps one subscription per
  observable object and re-renders on emission; the preview's
  HttpClient stub never emits, so an HttpClient stream reads as
  `null` there (the app is where the data arrives). The runtime
  `pipe('async', value)` used outside templates subscribes, captures
  synchronous emissions, unsubscribes and returns the latest, which
  is what the tests pin.
- **Custom pipes**: a `@Pipe({ name: 'exclaim' })` class whose
  `transform(value, ...args)` method is ordinary TypeScript. The
  component file imports the class exactly like a child component or
  a service; the compiler registers the name from the import.
  `transform` compiles with the service-mode translator: `this.`
  survives, literal fields become plain class fields, and unsupported
  constructs degrade with `METHOD_UNSUPPORTED` and a TODO comment
  like any method. A pipe class with constructor dependencies is not
  supported (the instance is created with no arguments and a
  `DI_UNKNOWN_TOKEN` error explains). An unregistered pipe name in a
  template is a `PIPE_UNKNOWN` error listing the built-ins and the
  project's registered pipes.
- **Preview boundary for custom pipes**: the preview's static first
  paint evaluates a custom pipe only when `transform` is a single
  `return` of one expression written in the template expression
  subset (so `||`, not `??`); richer bodies render empty in the
  static paint. The interactive preview page runs the full translated
  body, as does the app. Example: `examples/pipes-demo`.

## Observables and RxJS (RxJS adoption, version 0.6.7)

- **Streams are the real RxJS package** (`rxjs` ^7.8.2, a dependency of
  the runtime package and of every scaffolded app). Imports from
  `rxjs` in a component or service file carry into the generated
  module like any other third-party import. There is no home-grown
  observable shape anymore: the subscribe-only lite type survives
  only as a compatibility alias (`ObservableLite<T>` = the real
  `Observable<T>`).
- **The producers**: `HttpClient` verbs return cold Observables (the
  fetch fires per subscribe, an unsubscribe before the answer lands
  drops it, and the stream completes after the value). Form
  `valueChanges` on a control, group or array is an Observable (a
  group's emits its value when any descendant changes; an array's
  also emits on push, insert, removeAt and clear).
  `ActivatedRoute.paramMap` is backed by a BehaviorSubject, so the
  current params replay on subscribe. `EventEmitter` extends
  `Subject`; `emit` is its `next`, and the older `on`/`off` pair
  still works.
- **Subscribing** accepts the positional `(next, error)` arrows or
  an observer object, written exactly as in Angular; both compile
  as written. Operators compose through `.pipe(...)` as usual:
  `map`, `filter`, `tap`, `take`, `switchMap`, `catchError`,
  `distinctUntilChanged`, `debounceTime` and `scan` are the
  everyday set, and the whole library is available in the app.
- **Subject fields in components**: a field initialised with
  `new Subject(...)` (also `BehaviorSubject`, `ReplaySubject`,
  `AsyncSubject`, with or without type arguments) is one stable
  instance, held in a ref the way form fields are held; methods
  and template expressions read it through the ref everywhere.
  Never assign such a field in a method. In a service, a subject
  field is an ordinary class field and needs no treatment.
- **The async pipe** subscribes in an effect and unsubscribes on
  cleanup, and composes with piped streams and subject fields:
  `{{ mood | async }}` over a `BehaviorSubject` field shows the
  current value from the first render.
- **`await` stays unsupported in methods.** The bridges are
  `subscribe`, `.then` on a promise, and `firstValueFrom(stream)`
  or `lastValueFrom(stream)` from rxjs.
- **Preview boundary**: the browser preview cannot load the
  package, so its page runtime carries a small mirror (Observable,
  Subject, BehaviorSubject, ReplaySubject, AsyncSubject, the
  operators listed above, `of` and `interval`). Behaviour matches
  for those pieces; anything beyond them runs in the app only.
  Example: `examples/observables`.

## Signals (signals adoption, version 0.7.0)

- **The core is the runtime package's reactive graph**
  (`signal`, `computed`, `effect`, `untracked` from
  `@angular/core` in source, re-homed to
  `@rangular-framework/runtime` in generated code). Semantics
  mirror Angular: a signal is read by calling it (`count()`),
  written with `set` or `update`, and compared with
  `Object.is` unless an `equal` option says otherwise;
  dependency tracking is automatic, so a `computed` or an
  effect follows whatever it read on its last run; a
  `computed` is lazy (nothing runs until the first read),
  cached (unchanged inputs return the cached value), and
  glitch-free (a chain never observes a half-updated mix,
  and a computed whose output settles to the same value does
  not disturb its own readers). Writing a signal inside a
  `computed` throws, as in Angular. `untracked(fn)` reads
  without subscribing the reader.
- **Fields**: a component field initialised with `signal(...)`
  or `computed(...)` is one stable instance held in a ref,
  like a Subject field; methods and templates read it through
  the ref, so the author's syntax survives word for word.
  Never assign such a field in a method. In a service, the
  same field is a plain class field, emitted verbatim, and a
  service `computed` reads the service's own signals through
  `this` as written.
- **Reactivity bridge**: every generated component carries a
  render tracker that is open while its view is evaluated, so
  every signal the view reads, directly, through a method it
  calls, or through an injected service, subscribes exactly
  that component, and a write re-renders its readers. The
  granularity is the component: React re-renders components,
  where Angular updates the single binding. The values on
  screen are the same.
- **Effects**: `effect(fn)` runs `fn` once at creation and
  re-runs it when a dependency changes, through a queue
  flushed on a microtask, never inside the write itself
  (`flushEffects()` runs the queue synchronously, for tests).
  `fn` receives `onCleanup` to register teardown that runs
  before each re-run and at destroy. An effect created in a
  component constructor or `ngOnInit` is destroyed when the
  component unmounts; an effect created anywhere else still
  runs but is not destroyed with the component, and codegen
  warns `GEN_SIGNAL_EFFECT_CONTEXT`. An effect created by a
  root service lives for the app's life, as in Angular.
- **The computed scope rule**: inside `computed(...)`, only
  signal and computed fields and signals on injected services
  may be read. A read of a plain field or a method cannot be
  tracked; codegen warns `GEN_SIGNAL_SCOPE` and declares the
  field undefined. Derive from plain fields with a method
  instead, which the template calls fresh on every render.
- **Not in this version, by name**: the signal forms of
  inputs and outputs (`input()`, `output()`, `model()`) and
  the RxJS bridge (`toSignal`, `toObservable`). Inputs and
  outputs stay the `@Input()` / `@Output()` decorators, and
  streams stay RxJS.
- **Preview boundary**: the browser preview carries a
  plain-JS mirror of the core with the same semantics; its
  one simplification is that effects re-run synchronously
  when a dependency changes instead of through the queue.
  Example: `examples/signals`.

## Attribute directives (Stage 12)

- **The supported shape is the canonical beginner directive**: an
  `@Directive({ selector: '[appHighlight]' })` class with `@Input()`
  fields and an injected `ElementRef` (`constructor(private el:
  ElementRef)`), whose styling logic lives in `ngOnInit` or in a
  setter for one input (`@Input() set appTint(value) { ... }`).
- **The body subset is exact**: local `const` / `let` declarations
  plus assignments of the shape
  `this.el.nativeElement.style.<prop> = <expr>;`, where the
  expression may use the inputs (as `this.<input>` or, in a setter,
  the parameter), literals, locals, arithmetic, comparisons, logic
  and ternaries, member access and method calls on those values.
  There is no directive instance at runtime: the compiler extracts
  the assignments and folds them into a style object computed at each
  host element, so a directive costs nothing at runtime.
- **Host usage is Angular's**: `<p appHighlight="yellow">` (static),
  `<p [appHighlight]="color" defaultColor="violet">` (bound). Input
  resolution is binding, then static attribute, then boolean
  attribute (`true`), then the declared field initializer, then
  `undefined`. Directive attributes are consumed and never emitted
  as props. When the host has styles of its own, the directive's
  styles merge last and win per property.
- **Outside the subset warns `DIR_UNSUPPORTED`** with the offending
  statement quoted: event listeners (`@HostListener`), `Renderer2`,
  class or attribute writes, reading element properties, and
  directives placed on child component tags or on dedicated elements
  (`<input>`, `<icon>`, `<datetime-picker>`) all warn and apply no
  styles; the host still renders. A directive with no styling logic
  at all warns too. The preview computes the same merged styles in
  the static paint and the interactive page. Example:
  `examples/directives-demo`.

## Content projection (Stage 12)

- **One default slot.** A child template places
  `<ng-content></ng-content>`; everything written between the child
  component's tags in the parent renders there, in order. In
  generated code the child function receives a `children` prop and
  `<ng-content>` compiles to `{children}`.
- **Scope stays with the writer.** Projected content evaluates in the
  parent's fields and methods, not the child's, in generated code and
  in the preview alike: a button inside the projected content calls
  the parent's handler.
- **No slot, no render.** If the child template has no `<ng-content>`,
  children written in the parent go nowhere, the same as Angular.
- **Multi-slot projection is not in v1.** An
  `<ng-content select="...">` warns `PROJECTION_SELECT_UNSUPPORTED`
  and behaves as the default slot. Example:
  `examples/projection-demo`.

