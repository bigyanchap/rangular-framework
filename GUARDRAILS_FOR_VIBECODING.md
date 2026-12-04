# Guardrails for vibe coding

Rangular is built for rapid coding: a person describes what
they want, an AI agent writes the code, and the app moves at
the speed of generation. A software factory runs that loop
all day, with many agents producing code in parallel. That
speed is the point. It is also the risk.

Rapid code is not reviewed the way hand-written code is
reviewed. Nobody reads every line an agent writes, and at
factory pace nobody can. So the mistakes rapid coding makes
cannot be left to a reader's attention. They have to be
caught by the machine, at the moment the code is built,
every time, without exception.

The good news is that the mistakes are not random. They are
the same few shapes, again and again: a handler name with a
typo, a prop that does not exist, a value read before it
settles, a timer holding the first picture of the data, a
list contract the screen cannot lend twice. In a plain stack
those shapes compile clean and fail later, on a device, in
front of a user, where they are expensive. A guardrail makes
them cheap: named at build time, or made impossible at
runtime, each one costs one fix instead of one incident.

That is why the guardrails exist. They are the part of the
framework that lets a software factory keep its speed: the
agents write as fast as they can, and the compiler and the
runtime carry the checking that human review cannot scale
to.

The Rangular framework puts a guardrail on each shape. A
guardrail here means one of two things. Either the compiler
names the shape at build time, with a code and a written fix,
or the framework makes the shape impossible at runtime, so
it cannot occur in any app built with it. Nothing on this
page is a warning light that can be ignored in strict mode:
a scaffolded app builds strict by default, so warnings fail
the build, and one command, `rangular verify`, runs the whole gate
and answers with an exit code.

This page is the full list. The contract behind it is
[docs/VERIFICATION.md](docs/VERIFICATION.md); the measured
proof is [docs/BENCHMARK.md](docs/BENCHMARK.md).

An AI agent starting work in a Rangular app should read this
page first. It is referenced from the places an agent looks
before writing code: the README, llms.txt, the AI guide
(docs/AI_GUIDE.md), docs/VIBE_CODING.md, and the AGENTS.md
file every scaffolded app ships.

## The gate

- **Strict mode.** On by default in every scaffolded app
  (`rangular.json` carries `"strict": true`). A warning fails
  `rangular build` and `rangular doctor`, so a named trap cannot drift into
  a release by being overlooked.
- **`rangular verify`.** One gate, four stages: the strict build, the
  doctor checks (doctor is the framework's polish checker: it flags
  raw colours, off-scale values and similar style problems), your
  test suite, and a render of the root component. The verdict is
  the exit code, and `--json` prints every finding as data, so an
  AI loop can read the result and fix what it names.
- **`rangular fix`.** The mechanical repairs are done for you:
  off-scale style values snap back to the design scale,
  unsupported CSS properties are removed with a note, and a
  misspelled prop is renamed to its near match, on a built-in
  element and on a child component binding alike. Run
  `rangular verify` again after it; only a clean run means the work
  is done.

## Compile-time guardrails

Each of these is a coded diagnostic. The code is a stable
contract: once shipped, a code is never renamed or reused for a
different meaning. The full catalog holds 89 codes; these are
the ones that stand between a vibe coder and a silent runtime
failure.

### A handler that names a missing method: `TPL_HANDLER` (error)

The trap: a template binding like `(click)="sav()"` where the
component has `save()`. In a plain stack the tap does nothing,
or throws at the moment the user reaches it.

The guardrail: the compiler checks every event binding against
the component's own methods and fields. A name that is not
there is a compile error, and the fix line lists the methods
the component does have.

### A prop that does not exist: `GEN_UNKNOWN_PROP` (error)

The trap: `colour="danger"` on a button, or `[lable]` on a
child component. The value is passed through and ignored, and
the screen quietly renders without it.

The guardrail: every attribute and binding is checked against
the element's catalog props. Child components are checked the
same way, against the @Input fields the child declares. A wrong
name is a compile error, and when exactly one near match exists
the fix line names it. `rangular fix` renames the name to that match
in both forms: the plain prop on a built-in element, and the
[binding] on a child component.

### A stale state read: `GEN_FIELD_REREAD` (warning)

The trap: a method assigns a field, reads it, and assigns it
again. The read sees the value from before the method ran, not
the value just assigned, because a component field is a render
snapshot. The method looks correct and computes with stale
data. The same trap hides one call away: a method assigns a
field and then calls a helper method that reads it, with no
second assignment anywhere. The helper runs with the same
snapshot, so its read is stale too.

The guardrail: the compiler walks each component method in
order and names both patterns. The check follows the pattern
inside if and else branches, and one level into a helper method
the method calls: a read of a just-assigned field inside the
helper warns at once (since 1.2.0), with no second assignment
needed. A helper that writes the field before reading it stays
silent, and so does a value passed to the helper as an
argument. The fix: carry the fresh value in a local variable
and assign the field once, or pass the new value to the helper
as an argument instead of reading the field inside it.

### A timer that reads the first render forever: `GEN_TIMER_STALE` (warning)

The trap: a `setInterval` created in `ngOnInit` or the
constructor whose callback reads a component field. The
callback keeps the first render's closures, so it reads the
first value forever. A counter built this way freezes at its
first tick.

The guardrail: the compiler names a timer created in a body
that runs exactly once, when its callback reads a field,
directly or through a method it calls. The fix is the pattern
the framework's own alarm sample uses: keep the timer and the
value it changes in a service, where fields are live instance
fields and subscribers re-render on change.

### Writing into a field's insides: `GEN_DEEP_MUTATION` (warning)

The trap: `this.items[0] = 'z'` or `this.cfg.loud = true`. The
data changes in place and no setter ever runs, so the view
never re-renders. The screen and the data disagree, silently.

The guardrail: the compiler names an assignment, an increment
or a decrement whose target is an index or a property of a
component field. The fix: build a new array or object and
assign the field itself. The safe neighbours stay silent by
design: `push` and `pop` are rewritten through the setter, and
`splice` and `sort` are named by the method-subset checks.

### List scroll contracts: `GEN_LIST_CONTRACT_CLASH` and `GEN_LIST_DUPLICATE` (warnings)

The trap: a screen lends its pull-to-refresh handling to one
list and its end-reached handling to one list. A list that
declares both `(refresh)` and `(endReached)` keeps only the
end-reached contract, so its pull never engages. A second list
that declares the same contract replaces the first in silence,
and the first list's pull or paging stops working.

The guardrail: the compiler names both shapes in the template
where they are written. The fix: one list per contract per
page, or the second list on its own page.

### A navigate target no route declares: `GEN_NAV_UNDECLARED` (warning)

The trap: `this.router.navigate(['/lessson', 3])` with a typo,
in an app with no wildcard route. The tap lands on a blank
page, and nothing anywhere said the path was wrong.

The guardrail: literal navigate and navigateByUrl targets are
checked against the route table the compiler already parses. A
target no route declares is named, with the method and the
class that holds it. Targets the code computes cannot be
judged and stay silent, and an app that declares a `**` route
handles every path by design, so the check stays silent there
too.

### Routing on with no outlet in the root: `GEN_ROUTER_NO_OUTLET` (error)

The trap: the root component carries a `<screen>`, the app
uses routing (a Router or ActivatedRoute injection, a
routerLink, or an outlet in a child template), a routes file
declares the pages, and the root template never hosts a
`<router-outlet>`. The shape looks complete, and it compiled
clean. It is not theory: this exact shape was built during
development and crashed on its first run, which is why the
check exists.

The guardrail: in a routed app the generated root screen
reads the current route for its scroll key, and only the
outlet creates that route value in the generated code. With
no outlet in the root template the read has no value behind
it, and the app throws at startup and shows a blank page.
The compiler names the shape at the screen that carries the
read, as an error, because the crash is certain, not a
degradation. The fix: add `<router-outlet></router-outlet>`
inside the root template, where the routed pages should
render. The neighbours stay silent by design: a root screen
with routing off emits no route read, a routed root template
with no screen emits none either, and a routed page component
with its own screen and no outlet is the normal shape, because
only the root screen carries the read and only the root hosts
the outlet.

### A screen inside a screen: `TPL_NESTED_SCREEN` (warning)

The trap: a `<screen>` written inside another screen's
template. On Android, two vertical scrollers on one page fight
over the scroll, and the page flickers at a steady cadence in
one scroll zone. This is not theory: an early version of the
Rangular Tutorial app nested a screen this way, and the flicker
it caused is what brought the problem to light.

The guardrail: two layers. The compiler names a screen nested
in the same template, and the runtime renders any nested
screen, however it was composed, as a flat themed region with
no scroller of its own. The shape cannot reach a device. The
preview renders the same embedded region, so what the author
sees is what the phone runs.

## Runtime preventions

Some shapes are legal code and break only on a device, so the
framework prevents them in the primitives themselves.

- **One scroller per page.** A list inside a screen renders as
  a plain view and lends its refresh and end-reached handling
  to the page's single scroller. A nested screen renders
  embedded, as described above. Two same-direction scrollers
  never share a page.
- **Pickers open as dialogs.** Every picker in the framework
  opens over the page, never inline in it. The calendar's month
  and year jump wheels were the last inline surface: they now
  open in a dialog through the screen's overlay slot, the day
  grid stays under the backdrop, and a backdrop tap discards
  the draft.
- **Local coordinates for drag surfaces.** The slider and the
  colour picker read the finger in local coordinates against
  their own onLayout size, never in window coordinates. A
  window reading is exact on a plain page and wrong inside any
  surface that moves, such as a sliding sheet, so no drag
  surface in the framework takes one.

## What the guardrails do not claim

- A navigate target the code computes is not checked; only
  literal targets are.
- The stale-read check follows a helper call one level deep.
  A pattern split across a longer call chain is not named.
- The duplicate-list check reads one template. Two lists in
  different components on one page are a runtime matter, and
  the last one registered still wins; keep one list per
  contract per page.
- A nested screen composed through a child component renders
  embedded and safe, and stays silent by design; only a screen
  nested in the same template is named.
- Timers created in event handlers are not checked. They run
  once, with that event's own render, which is the normal shape
  for delayed work started by a tap, such as closing a panel
  after a short delay.

## The loop

1. Describe the change and let the code be written.
2. Run `rangular verify`.
3. Read what it names. Apply the fix it writes, or run
   `rangular fix` for the mechanical ones.
4. Run `rangular verify` again.
5. Ship only on a clean run.

The guardrails are the reason the loop works: the mistakes
vibe coding makes are known shapes, and every known shape is
either named before it ships or prevented from existing at
all.
