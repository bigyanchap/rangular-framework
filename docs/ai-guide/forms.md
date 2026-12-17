# Rangular AI Guide: Forms

Template-driven and reactive forms, validators, refs, FormArray and FormBuilder. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Forms (Stage 8)

Forms work the Angular way, in both flavours, with the boundaries
stated plainly. Text entry is one block: `<input>` compiles to the
`RgInput` primitive, a Material style field (label above the field,
an outlined box from the tokens, an error line under it in the error
colour).

**A. The input block.** Attributes: `value` or `[value]`,
`placeholder`, `label`, `error` (a static message or an `[error]`
binding shown under the field), `[disabled]`. `type` picks the form
of the field: `type="password"` is a secure entry, `type="email"`
an email keyboard, `type="number"` a numeric keyboard. Events:
`(input)` and `(change)` both deliver the text as `$event` to the
`onChangeText` wiring, and `(blur)` maps to `onBlur`. Like HTML's
input element, `<input>` is a void element: it takes no closing
tag. Write `<input ...>` and never `</input>`; a stray closer is a
`TPL_MISMATCH` error whose fix line says exactly that.

**B. Template-driven binding.** On `<input>` only:

- `[(ngModel)]="email"` compiles to `value={email}` plus a write
  back into the field's state setter. The bound field becomes state
  by definition. Bind to a plain field with a literal initial value;
  a member path (`user.name`) warns `GEN_NGMODEL_EXPR` and binds one
  way.
- The explicit pair works too: `[ngModel]="email"` with
  `(ngModelChange)="onEmail($event)"`.
- ngModel anywhere else is a `GEN_NGMODEL_TARGET` error: selection
  controls already have their `[checked]` / `[value]` plus
  `(change)` contract, and this version does not grow a second one.
- `ngModelOptions` is accepted and ignored. There is no form
  registry to opt out of.

**C. The form element and validation.** `<form (submit)="save()">`
is a plain wrapper; a `<button type="submit">` statically inside it
calls the submit handler, and a button with its own `(click)` keeps
that click instead. Validators are attributes on the input:
`required`, `minlength="3"`, `maxlength`, `email`, `pattern="..."`.
Two Angular details hold exactly: `type="email"` does NOT imply the
email validator (write the `email` attribute), and every validator
except `required` passes an empty value. Errors are the runtime
`Validators` results, in Angular's shapes (`{ required: true }`,
`{ minlength: { requiredLength, actualLength } }`,
`{ email: true }`, `{ pattern: { requiredPattern, actualValue } }`).

- **Template references.** `#email="ngModel"` on an ngModel input
  exposes `email.value`, `email.valid`, `email.invalid`,
  `email.touched`, `email.dirty`, `email.pristine`,
  `email.untouched` and `email.errors` to TEMPLATE expressions only:
  interpolation, `*ngIf`, `[disabled]`. Method bodies do not see
  refs. The generated code materialises each ref as a small model
  object next to the input's state; the preview computes the same
  object.
- **Touched.** An input becomes touched on blur. A submit attempt
  marks every ngModel input in the form touched, so the standard
  error pattern `<p *ngIf="email.invalid && email.touched">` shows
  errors on save even for fields the user never visited, and tracks
  validity live afterwards.
- **Dirty.** An input becomes dirty the moment the user changes
  its value: the ngModel write-back latches it, first keystroke,
  and it never waits for blur. `pristine` is dirty's opposite and
  `untouched` is touched's opposite, as in Angular.
- **Not built:** NgForm machinery. No `form.valid` over a
  template-driven form, no `(ngSubmit)` event object, no control
  registry. Gate the submit button with the refs.

**D. Reactive forms.** `FormControl`, `FormGroup`, `FormArray`,
`FormBuilder` and `Validators` imported from `@angular/forms` in
source are the runtime classes of the same names. A field initialised
with `new FormGroup(...)`, `new FormControl(...)` or
`new FormArray(...)` is a stable instance: the generated component
holds it in a `useRef`, reads it as `profileFormRef.current`, and
re-renders through a version counter subscribed to every top-level
child's `valueChanges`. Groups and arrays are tree nodes: a group or
an array holds controls, groups and arrays, and `value`, `valid`,
`touched` and `dirty` aggregate over the children (a group's value
is the object of child values, an array's the array of row values).
`setValue` writes a complete shape and `patchValue` a partial one,
recursing into containers. The template surface is
`[formGroup]="profileForm"` on the `<form>` and
`formControlName="email"` on inputs (a static attribute; an unknown
control name is a `GEN_FORM_CONTROL` error listing the group's
controls). `profileForm.get('email')` evaluates in template
expressions, generated code and preview alike, because the instance
is real in all three. `(submit)` on a reactive form marks all
controls touched (rows included), then calls the handler; handlers
read `this.profileForm.value` and `.valid` as plain member reads.

- **FormArray.** A dynamic list of rows lives in the group as a
  `FormArray` child. A container inside the form carries
  `formArrayName="members"`, naming a control of the group that must
  be a `FormArray` (anything else is a `GEN_FORM_ARRAY` error, as is
  `formArrayName` outside a `[formGroup]` form). Inside the
  container, rows repeat with `*ngFor` over
  `profileForm.get('members').controls` with `let i = index`, and a
  row input binds `[formControlName]="i"`: the binding form is
  allowed only here, as a row index (a static number also works; a
  static name is a `GEN_FORM_ARRAY` error, rows are numbered, not
  named). Rows are born and removed in methods:
  `(this.profileForm.get('members') as FormArray).push(new FormControl(''))`
  and `.removeAt(i)` compile, as do `insert`, `clear`, `at` and
  `length`. The array's `valueChanges` fires on row edits and on
  structure changes, so one subscription keeps the form live. Reach
  the array with `.get()` at each use site: class getters are not
  part of the subset, so a `get members()` accessor is never
  generated.
- **FormBuilder.** `FormBuilder` is a built-in injection like
  `HttpClient`, in components and in root services:
  `constructor(private fb: FormBuilder)`, then a field such as
  `profileForm = this.fb.group({ email: ['', [Validators.required, Validators.email]], city: 'Salem', aliases: this.fb.array([['', Validators.required]]) })`.
  The generated component holds the builder in a local of the dep's
  name and the initializer is rewritten onto it, nested builder
  calls included. Config entries coerce the Angular way: an instance
  is used as-is, a tuple `[initialValue, validators]` becomes a
  control with those validators, any other value becomes a control
  holding it; a tuple's third element (async validators) is ignored.
  `fb.control(...)` also mints a control inside a method, ready to
  push into an array.
- **Preview initializer subset.** The preview builds the tree by
  evaluating the field initializer with a small hand-written
  evaluator (no eval): literal initial values, `Validators.x`
  references, validator calls like `Validators.minLength(3)`,
  validator arrays, trailing commas, `FormGroup` objects of form
  nodes, `FormArray` lists, nested groups, and `FormBuilder`
  group/control/array calls with literal or tuple entries. Anything
  richer warns `GEN_FORM_INITIALIZER`: the generated app still runs
  the initializer verbatim, only the preview cannot build the
  instance.
- **Stable fields.** Do not assign a reactive form field in a method:
  the field is a stable ref-held instance. `[formControlName]` (the
  binding form) works only as a row index inside a `formArrayName`
  container; anywhere else it warns.
- **Not built:** group-level and array-level validators (a
  container's `errors` is null and its validity is
  all-children-valid), async validators, value changes streams
  beyond each node's `valueChanges`, and template binding for a
  standalone `FormControl` field (no `[formControl]` surface yet).

See `examples/signup-form/` (template-driven),
`examples/profile-form/` (reactive), `examples/team-form/`
(FormArray rows) and `examples/builder-form/` (FormBuilder) and
their recipe cards.

