# Rangular AI Guide: Components and services

Child components, services and dependency injection, third-party imports and HttpClient. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Child components (Stage 3, M5)

- **Resolution is by import.** The compiler follows the entry component's
  relative imports, transitively. Every imported `@Component` class is a
  known child component, keyed by its `selector`; a template tag matching
  a selector compiles to that component's generated function. All
  components of a compilation are emitted into ONE generated `.tsx`
  (children as exported functions above the entry's default export).
  Unknown dashed tags keep the old behaviour (passed through untouched).
- **Import cycles** are legal input: classes register before recursing,
  so everything on the cycle still resolves, and the compiler reports
  `CMP_IMPORT_CYCLE` (warning). A duplicated selector across two
  different classes is a `CMP_DUP_SELECTOR` error; an unresolvable
  relative import is a `CMP_IMPORT_UNRESOLVED` error.
- **Inputs:** `[name]="expr"` passes the evaluated expression, a plain
  attribute passes a string, a bare attribute passes `true`. If the
  parent omits an input, the child's literal initializer is the default,
  visible in the generated signature (`{ quote = '' }`). Content
  projection is wired (Stage 12): children written inside a child tag
  render where the child's template places `<ng-content></ng-content>`,
  still evaluated in the parent's scope. See [Content projection](language.md#content-projection-stage-12).
- **Outputs:** the field must be initialised with `new EventEmitter<T>()`.
  `this.saved.emit(x)` inside the child → `onSaved?.(x)` in generated
  code (prop name = `on` + Capitalised field name; unbound outputs are
  no-ops). In the parent, `(saved)="handler($event)"` receives the
  emitted value as `$event`; a bare `(saved)="handler"` passes the
  method itself.
- **Preview:** children render recursively, inputs evaluated in the
  parent scope, instances persist across re-renders (keyed by template
  position), emits run the parent handler and re-render.

## Services, dependency injection and lifecycle (Stage 3, M6)

- **Services are real classes.** `@Injectable({ providedIn: 'root' })`
  compiles to a class extending the runtime's `ReactiveService`, emitted
  into the same generated file. Literal fields stay fields; methods are
  translated with the Stage 2 subset, except `this.` survives (a service
  is a class, not a function component).
- **Reactivity contract:** after every assignment to a service field
  inside a service method, the generated code calls `this.__notify()`.
  Mutating an item in place (`this.mails.forEach(m => m.unread = false)`)
  assigns no field, emits no notify, and re-renders nothing, reassign
  the field (`this.mails = this.mails.map(...)`).
- **The singleton:** one module-level container in the generated file
  registers every root service, dependency-ordered (dependencies first;
  a cycle is a `DI_CYCLE` error). Every component that injects a service
  gets the same instance and subscribes to it with
  `useSyncExternalStore` over its version counter, so a notify
  re-renders all of them.
- **Injection form:** constructor *parameter properties* only,
  `constructor(private mail: MailService)`. The token is the declared
  type name; it must be a root service in the compilation or
  `HttpClient`, otherwise `DI_UNKNOWN_TOKEN` (error, with fix). Services
  may inject services the same way. Component constructor bodies are
  translated like a method body (0.6.5) and run once in the mount
  effect, before `ngOnInit`.
- **Lifecycle:** `ngOnInit()` → called inside `useEffect(..., [])`;
  `ngOnDestroy()` → that effect's cleanup. A hook that assigns fields
  makes those fields state, as for any method. In the preview, ngOnInit
  runs once when a component instance is created; the static first paint
  shows pre-init state.

## Third-party imports

- **Bare module imports are carried.** An import of a third-party
  module (a specifier that is not relative and not a framework
  specifier) in a file that contributes classes to the generated
  module (the entry component's file, a child component's file, a
  `providedIn: 'root'` service's file, a `@Pipe` file) is carried
  into the generated module's import block, specifier and bindings
  as written: default, named (aliases kept), namespace, type-only
  (as `import type`, or as `type` entries when the same specifier
  also carries values) and side-effect imports all carry. The same
  binding declared by two contributing files is carried once.
  Generated code may then use the imported names freely, e.g. a
  service calling `AsyncStorage.setItem(...)` from
  `@react-native-async-storage/async-storage`. Before this round
  such imports were silently dropped while their uses were emitted,
  which left the generated app throwing a ReferenceError at runtime.
- **Name collisions drop with a warning.** When a carried binding's
  local name is already taken in the generated module (the same
  name imported from a different module, or a name the module
  itself defines: a generated class or component function, a
  module-level value, or one of its framework imports), the later
  binding is dropped with a `GEN_IMPORT_COLLISION` warning and a
  TODO note in the generated file; the first binding of the name
  wins. Give the import a different local name to carry both.
- **`import A = require('x')` cannot be carried.** The generated
  module is an ES module; the declaration is dropped with a
  `CMP_IMPORT_FORM` warning. Write an ES module import instead.
- **Framework and relative imports.** `@angular/*` and
  `@rangular-framework/*` names are consumed semantically and never
  emitted. `react` and `react-native` imports in a contributing
  file carry like any other bare specifier (fix, 2026-11-17,
  version 0.1.4: a `Platform` import in a service used to drop
  silently while its uses were emitted, leaving the name unbound
  at runtime); a carried name the generated module already
  defines, including one of codegen's own react or react-native
  imports, drops with `GEN_IMPORT_COLLISION`, so a binding can
  never be duplicated. Relative imports are followed and their
  classes inlined, as before. One standing limit of that rule:
  only classes resolve through relative imports, so a relative
  import of a file holding no classes is not inlined as a class;
  since 0.6.5 an exported constant with a literal value in such
  a file (the environment.ts shape: strings, numbers, booleans,
  and arrays or objects built only of literals) is carried into
  the generated module verbatim, under its local import name.
  Any other name imported from such a file and used as a value
  is a `GEN_IMPORT_CLASSLESS` error (the no-silent-drops wave,
  2026-11-18), while a name used only as a type stays quiet.

## HttpClient (Stage 3, M6)

- Inject it like a service: `constructor(private http: HttpClient)`
  (import from `@angular/common/http`, as in Angular). It is registered
  in the generated container under its class token.
- The runtime client wraps `fetch` and parses responses as JSON.
  `get(url)` returns a real RxJS Observable, so the full RxJS
  surface (operators, Subjects, `pipe`) is available, exactly as
  in Angular. `post(url, body)` and `put(url, body)` send the body
  as JSON, and `delete(url)` sends no body.
- **The one supported component-side shape** is:
  `this.http.get(url).subscribe((data) => { this.field = data; });`,
  a block-bodied arrow whose statements assign component fields (which
  become state as usual). An expression-bodied assignment
  (`subscribe((data) => this.field = data)`) cannot become a setter call
  and degrades to a `METHOD_UNSUPPORTED` warning instead of wrong code.
- In the preview, `HttpClient` is a stub: every verb returns an
  Observable that never emits. Previews never touch the network.

