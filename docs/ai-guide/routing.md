# Rangular AI Guide: Routing

The routes file, outlet, routerLink, ActivatedRoute and Router. Part of the AI guide: start with the delta tables and topic
map in [docs/AI_GUIDE.md](../AI_GUIDE.md), then read this file for the
detail. Section headings below are the guide's original headings.

## Routing (Stage 9)

Routing mirrors the modern standalone Angular form: a routes file
exporting a `Routes` array, the same array `provideRouter(routes)`
consumes in a current Angular app. The historical
`RouterModule.forRoot(routes)` module form is not used, because
Rangular has no NgModules; everything else about the source (the
outlet, the links, the injected services) is written exactly as in
Angular.

- **One discovery rule.** The routes file is `app.routes.ts` next to
  the root component, or the file named by the CLI flag
  `rangular build --routes <file>` (also on preview, watch and
  doctor). It is read whenever it exists. The supported shape is one
  exported variable whose name ends in `routes` (or whose type
  mentions `Routes`) initialised with an array literal of plain
  object entries:

  ```ts
  import { Routes } from '@angular/router';
  import { InboxComponent } from './inbox.component';
  import { MailDetailComponent } from './mail-detail.component';
  import { NotFoundComponent } from './not-found.component';

  export const routes: Routes = [
    { path: '', redirectTo: 'inbox', pathMatch: 'full' },
    { path: 'inbox', component: InboxComponent },
    { path: 'mail/:id', component: MailDetailComponent },
    { path: '**', component: NotFoundComponent },
  ];
  ```

- **Entries.** A `path` (string, required), a `component` (a plain
  class reference to an `@Component` the routes file imports), or a
  `redirectTo` (a plain path, full match only; `pathMatch` is read
  and only `'full'` semantics exist). `data` and `title` keys are
  accepted and ignored. Matching tries entries in declaration order:
  a `:name` segment captures exactly one segment as a string, `**`
  matches anything including nothing, segment counts must otherwise
  be equal, and redirects restart matching at the target (chains
  work, loops fail closed as no-match).
- **The outlet.** The root component's template holds one
  `<router-outlet></router-outlet>`, compiled to the `RgOutlet`
  primitive. The generated root holds a module-level `RgNavigator`
  (a stack of matched entries) in React state and renders the
  component whose pattern matches the current entry, keyed by the
  concrete path. Route components compile exactly like child
  components and receive no props from the shell.
- **Links.** `routerLink="/inbox"` and
  `[routerLink]="['/mail', m.id]"` work on any tappable block
  (`<button>`, `<row>`, `<fab>`); they compile to an `onPress` that
  calls the generated `Router`. The array form goes through
  `Router.navigate` (commands joined with `/`, numbers stringified),
  the string form through `navigateByUrl`. Combined with a `(click)`
  handler, the handler runs first, then the navigation. On a child
  component tag a routerLink warns `GEN_ROUTE_UNSUPPORTED`; navigate
  from inside the component instead.
- **Parameters.** Inject `ActivatedRoute`
  (`constructor(private route: ActivatedRoute)`): the outlet creates
  one instance per mount from the current entry and provides it
  through a context around the routed subtree, so ANY component
  under the routed component can inject it, not only the routed
  component itself (Angular provides it through the outlet's
  injector the same way). A component mounted outside any outlet
  reads an empty route instead of crashing. Before 2026-11-17 the
  instance travelled as a prop to the routed component only, and a
  child injecting it received undefined and crashed on
  `route.snapshot`; the tutorial's ActivatedRoute lesson caught it.
  `route.snapshot.params` is a plain object of strings, and
  `route.paramMap` is a real RxJS Observable that emits the
  current
  params on subscribe and again on each navigation while subscribed.
  **Simplification, stated plainly:** in Angular, navigating from
  `/mail/2` to `/mail/3` reuses the component and pushes the new
  value through `paramMap`; in Rangular v1 the outlet remounts the
  component (the key is the concrete path), so `ngOnInit` runs again
  with the new snapshot. Code that reads the snapshot in `ngOnInit`
  behaves identically in both.
- **Navigation from code.** Inject `Router`:
  `this.router.navigate(['/mail', 3])` and
  `this.router.navigateByUrl('/mail/3')` write to the one navigator
  and return whether the path matched. Commands resolve from the
  root in v1; relative-to-current-route navigation is not supported.
  `RgNavigator.back()` pops the stack and returns false at the root.
  Wiring the phone's hardware back button to it belongs to the app
  shell and lands with the Expo scaffold in Stage 12.
- **Preview.** The preview runs the same flow: it starts at the
  empty-path match (redirects applied), rows and buttons with links
  navigate, the outlet swaps components, and at stack depth 2 or
  more a dashed "Preview navigation" bar with a Back button appears
  above the routed content. That bar is preview chrome only, a
  stand-in for the phone's back affordance; it is not part of the
  app UI and never appears in generated code. The preview's matcher
  is a hand mirror of the runtime matcher, parity-tested over a
  table of paths.
- **Diagnostics.** No routes file while routing is used:
  `GEN_ROUTES_MISSING` (error). A component name that is not a
  resolved `@Component` (including the root component itself):
  `GEN_ROUTE_COMPONENT` (error). Two entries with the same path:
  `GEN_ROUTE_DUPLICATE` (warning, the first entry wins). An entry
  using `children`, `canActivate`, `canActivateChild`,
  `canDeactivate`, `canMatch`, `resolve`, `loadComponent` or
  `loadChildren`, an unknown key, a malformed entry, an outlet
  inside a child component, or a redirect to an undeclared path:
  `GEN_ROUTE_UNSUPPORTED`, naming the feature.
- **Not in this version.** Child routes and nested outlets, guards,
  resolvers, lazy loading, `routerLinkActive`, and relative
  navigation. The `switcher` block remains view state inside one
  screen; it is not a tab bar and not routing.

See `examples/mini-mail/` and its recipe card.

