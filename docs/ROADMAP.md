# Rangular roadmap

This roadmap records the plan approved by the project maintainer on 12 November 2026. It covers Stage 6 through Stage 12. Each stage is built in order, and each stage lands as one complete change with compiler support, tests, a tiny example, a recipe card and a regenerated catalog. All seven stages are now built; the sections below record what each one added.

## Standing rules

1. Source code never deviates from Angular style. Angular syntax and Angular semantics stay faithful. Only the rendering target changes.
2. Every feature is grounded in the official Angular documentation or in the Angular Material component that Angular applications already know.
3. Where Angular Material or a component library of the same class has a loved component for a job, Rangular builds the best version of that component rather than a rough equivalent.
4. The date and time picker in Stage 10 must look like the iOS wheel picker. It must not look like the Android picker.
5. The preview is a promise. A screen that works in the preview must work as a React Native app from the same generated code.
6. No stage is done on compiler support alone. The example, the recipe card, the catalog and the tests ship in the same change.

## Stage 6: Controls

Status: built and released.

Angular ground: Angular Material form controls and selection controls, mainly `mat-slide-toggle`, `mat-checkbox`, `mat-button-toggle-group` and `mat-radio-group`.

The stage adds `switch`, `checkbox`, `switcher` with `option`, and `radio-group` with `radio`. Each control follows the Material pattern: a bound value goes in, a `(change)` event carries the next value out as `$event`, and a method in the component class writes the value to state. The switcher changes view state inside one screen. It is not routing. The settings example proves all four controls in the compiler output and in the interactive preview.

## Stage 7: Icons

Status: built and released.

Angular ground: Angular Material `mat-icon` and the Material icon set that Angular applications use through the icon component.

The stage adds an Angular style icon block with a curated set of everyday Material style icons. One icon set serves the generated app and the preview, so the two cannot drift apart. An unknown icon name becomes a diagnostic whose fix lists the valid names, and the catalog lists every available icon.

## Stage 8: Forms

Status: built and released.

Angular ground: the Angular forms guide, covering template driven forms and reactive forms.

The stage adds `[(ngModel)]` two way binding, template driven forms, reactive forms built from form controls and form groups, and the standard validators. Form state, validity and error display follow Angular semantics. The generated React Native code stays an implementation detail under the Angular source.

As built: forms work in both Angular flavours. Template-driven forms bind with `[(ngModel)]` on inputs, validate with attributes (`required`, `minlength`, `maxlength`, `email`, `pattern`) and report errors in Angular's shapes; template references such as `#name="ngModel"` expose `valid`, `invalid`, `touched` and `errors` to template expressions. Reactive forms use the runtime `FormControl`, `FormGroup` and `Validators` classes, bound through `[formGroup]` and `formControlName`. A `<form (submit)>` element runs its handler from a `<button type="submit">` after marking inputs touched; there is no NgForm object. The signup-form and profile-form examples prove both flavours in the compiler output and in the interactive preview. Implementation detail is recorded in the Forms section of docs/AI_GUIDE.md.

## Stage 9: Routing

Status: built and released.

Angular ground: the Angular Router guide, covering route configuration, `RouterOutlet`, `RouterLink` and route parameters through `ActivatedRoute`.

The stage adds a `Routes` configuration, a `router-outlet` block, `routerLink` navigation and route parameters. The Angular source keeps the router model. The generated app maps that model to native navigation.

As built: routing uses the modern standalone form, a routes file exporting a `Routes` array next to the root component. The runtime matches paths in declaration order, captures `:param` segments as strings, follows full-match redirects and supports the `**` wildcard. The root component hosts one `<router-outlet>`; `routerLink` works in string and array forms; `Router` and `ActivatedRoute` are injected services, and `ActivatedRoute.paramMap` is an observable of the current parameters. Route components remount when a parameter changes, a stated simplification (Angular reuses the component). Guards, resolvers, lazy loading and child routes are `GEN_ROUTE_UNSUPPORTED` errors naming the feature. The mini-mail example proves the flow in generated code and in the interactive preview. Implementation detail is recorded in the Routing section of docs/AI_GUIDE.md.

## Stage 10: Pickers and overlays

Status: built and released.

Angular ground: Angular Material datepicker, dialog, bottom sheet and snack bar components.

The stage adds a date and time picker with date mode, time mode and combined mode, plus a bottom sheet, a dialog and a snackbar. The picker uses the iOS wheel look in every mode. Overlay behaviour follows the Material patterns Angular developers already know, rendered for a phone screen.

As built: the picker is a dedicated `<datetime-picker>` block, the documented native adaptation of the Material datepicker's input, toggle and calendar popup. One product rule holds on every platform: the picker shows iOS style wheels, never a calendar grid and never an Android style dialog. Date mode has month, day and year wheels; time mode has hour, minute and AM/PM wheels; datetime mode combines a date wheel with the time wheels. `[value]` accepts an ISO string or a Date, Done emits the composed ISO string through `(change)`, Cancel discards, and `minuteInterval` is 1 or 5. MatBottomSheet and MatDialog become declarative blocks, `<sheet>` and `<dialog>`, driven by `[open]` and `(close)`. MatSnackBar keeps its service shape through the built-in `SnackBar` injection. The reminder example proves the four pieces in generated code and in the interactive preview. Implementation detail is recorded in the Pickers and overlays section of docs/AI_GUIDE.md.

## Stage 11: Data display

Status: built and released.

Angular ground: Angular Material tabs, expansion panels, table, autocomplete, slider, progress indicators, chips and badge.

The stage adds tabs, an accordion, a table, autocomplete, a slider, progress display, chips and a badge. Each item follows the most loved version of its component class and stays in Angular style at the source level.

As built: tabs are `<tabs [index] (change)>` with `<tab label>` children that own their content and render only while selected. Expansion panels are self-managed `<panel title subtitle>` blocks, and `<accordion>` coordinates its direct panels so only one is open at a time. The table is `<table [data]>` with `<column name header>` declarations; cells show `String(value)`, and empty data renders nothing unless the table carries `emptyText`. Autocomplete adds `[options]` and `(optionSelected)` to an input, with string options filtered by case-insensitive substring. The slider snaps to `step` and clamps to `min` and `max`. The progress bar clamps into 0 to 100, chips are removable pills in a `<chips>` row, and the badge is an attribute on `<button>`, `<row>` and `<icon>` only. The mailbox-pro example proves all seven in generated code and in the interactive preview. Implementation detail is recorded in the Data display section of docs/AI_GUIDE.md.

## Stage 12: Language completeness and app readiness

Status: built and released.

Angular ground: the Angular guides for pipes, attribute directives and content projection with `ng-content`.

The stage adds custom pipe classes, attribute directives, the full set of built-in pipes and content projection. It also makes app building real: `rangular init` produces a runnable Expo app scaffold, and a closing security review runs over the whole system. When this stage landed, a user could make an app using Rangular.

As built: the built-in pipe set is complete, custom `@Pipe` classes resolve through imports like children and services, attribute directives ship as the documented subset of the canonical HighlightDirective shape, and content projection is the single default slot through `<ng-content>`. The scaffold pins the Expo SDK 58 set (expo ~58.0.0, react 19.3.0, react-native 0.88.1, react-native-svg 15.16.0, babel-preset-expo ~58.0.0), because the store build of Expo Go supports SDK 58 only. The pipes-demo, directives-demo and projection-demo examples prove the language pieces in generated code and in the interactive preview. Implementation detail is recorded in docs/AI_GUIDE.md, and the security findings are recorded in SECURITY.md.
