/** A compiler diagnostic. Bad input produces diagnostics, never a thrown exception. */
export interface Diagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  /** 1-based line in the offending source, when known. */
  line?: number;
  /** 1-based column in the offending source, when known. */
  column?: number;
  /**
   * The source file the diagnostic belongs to (Stage 5): the template
   * (.html) path for template diagnostics, the .ts path for class
   * diagnostics, and the file holding the styles for style diagnostics.
   * Optional: pipeline stages that do not know the origin leave it unset,
   * and compile.ts fills it in where the origin is known.
   */
  file?: string;
  /**
   * A concrete corrected pattern the author (human or AI) can apply.
   * Stage 2.5: diagnostics teach the fix, not just name the problem.
   */
  fix?: string;
  /**
   * The full list of valid icon names (Stage 7). Only GEN_ICON_UNKNOWN
   * carries it, so a JSON consumer can offer or check the whole set
   * without parsing the human readable message.
   */
  validIcons?: string[];
}

export function error(code: string, message: string, line?: number, column?: number, fix?: string): Diagnostic {
  return { severity: 'error', code, message, line, column, fix };
}

export function warning(code: string, message: string, line?: number, column?: number, fix?: string): Diagnostic {
  return { severity: 'warning', code, message, line, column, fix };
}

export function formatDiagnostic(d: Diagnostic, entryFile?: string): string {
  const where = d.line !== undefined ? ` (${d.line}:${d.column ?? 1})` : '';
  // The file is printed only when it differs from the file the user asked
  // about, so single-file output stays as terse as before (Stage 5).
  const fileNote = d.file && d.file !== entryFile ? ` [in ${d.file}]` : '';
  const head = `${d.severity.toUpperCase()} ${d.code}${where}: ${d.message}${fileNote}`;
  return d.fix ? `${head}\n  fix: ${d.fix}` : head;
}

/**
 * Every diagnostic code the compiler can emit, with its meaning.
 * Single source of truth: the catalog is generated from this list.
 */
export const DIAGNOSTIC_CODES: Record<string, string> = {
  TPL_INTERPOLATION: 'A {{ interpolation in a template is never closed with }}.',
  TPL_TAG: 'A "<" in a template is not followed by a tag name.',
  TPL_UNCLOSED: 'An element is opened but never closed.',
  TPL_ATTR: 'An attribute in a template could not be parsed.',
  TPL_CLOSE: 'A closing tag appears with no matching opening element.',
  TPL_MISMATCH: 'A closing tag does not match the currently open element.',
  TPL_NGFOR: 'The *ngFor microsyntax could not be parsed.',
  TPL_NGFOR_SEGMENT: 'A segment of *ngFor microsyntax is not supported and was ignored.',
  TPL_STRUCTURAL_MULTIPLE: 'An element carries more than one structural directive (*ngIf, *ngFor, ...); only the first is kept and each later one is dropped. One structural directive per element: nest one element inside the other.',
  CLS_NO_COMPONENT: 'No class decorated with @Component was found in the source file.',
  CLS_PARSE: 'The TypeScript source has a syntax error. TypeScript reads on with error recovery, so classes and fields after the error can be silently missing or misread; the compiler reports the parse error itself instead of guessing.',
  GEN_SETTER_COLLISION: 'A component method has the same name as a generated state setter (set + a field name, or a form field touched setter). The generated code would declare the name twice and one would overwrite the other, so the method must be renamed.',
  GEN_IMPORT_CLASSLESS: 'A relative import binds names from a file that declares no component, service, pipe or directive. Exported constants with literal values in such a file are carried into the generated code (this has been the behaviour since version 0.6.5); any other name used from it would be undefined at run time, so the compiler reports the import instead of dropping it silently.',
  CMP_TEMPLATE: 'The component template could not be resolved (missing inline template and templateUrl).',
  CSS_SELECTOR: 'A CSS selector is not an element or .class selector; the rule was skipped.',
  CSS_DECL: 'A CSS declaration is malformed (expected "property: value").',
  CSS_UNSUPPORTED: 'A CSS property is outside the supported subset; the declaration was dropped.',
  STYLE_OFF_SCALE: 'A spacing, radius or font-size value is off its design-token scale; the generated style uses the nearest on-scale value.',
  GEN_UNKNOWN_TAG: 'A template tag is not a known Rangular block; it was emitted as <View>.',
  TPL_HANDLER: 'A template event binding names a method the component does not have; the handler would fail when the event fires.',
  TPL_NESTED_SCREEN: 'A screen sits inside another screen in the same template; it renders embedded, as a flat themed region with no scroller of its own, so its scroll, refresh and end-reached settings have no effect.',
  GEN_UNKNOWN_PROP: 'An attribute or binding on a known element is not one of that element\'s props; it would be passed through and ignored.',
  GEN_FIELD_REREAD: 'A method assigns a field, reads it, then assigns it again; or a method assigns a field and then calls a helper method that reads it. Either way the read sees the value from before the method ran, not the assigned value.',
  GEN_TIMER_STALE: 'A timer created in ngOnInit or the constructor keeps the first render\'s field values; a callback that reads a component field reads the first value forever, so the display freezes or acts on stale state.',
  GEN_DEEP_MUTATION: 'An assignment into a field\'s insides (an index or a property of the field) changes the data without the generated setter, so the view never re-renders; assign a new array or object to the field instead.',
  GEN_LIST_CONTRACT_CLASH: 'A list that declares both (refresh) and (endReached) keeps only the end-reached contract; its pull-to-refresh never engages.',
  GEN_LIST_DUPLICATE: 'Two lists in one template declare the same scroll contract; a screen lends its refresh and end-reached handling to one list each, and the last one registered wins in silence.',
  GEN_NAV_UNDECLARED: 'A navigate call names a path no route declares; with no wildcard route the tap lands on a blank page.',
  GEN_ROUTER_NO_OUTLET: 'The root component template carries a <screen> and routing is on, but no <router-outlet>; the generated screen reads the current route for its scroll key, and only the outlet creates that route value, so the app throws at startup and shows a blank page.',
  GEN_FIELD: 'A field has a non-literal initializer that cannot be emitted verbatim into the generated component (it references this, or the field is assigned in a method); it is declared as undefined there so the output still compiles. A never-assigned non-literal initializer without this (new Date(), Date.now(), an expression over literals) is emitted verbatim and does not warn.',
  GEN_FIELD_STATE: 'A field is assigned in a method but has a non-literal initializer, so it cannot become useState yet.',
  GEN_SIGNAL_SCOPE: 'A computed() initializer reads something other than signal or computed fields and injected services (a plain field, a method, or anything else on this); the computed value cannot track those, so the field is declared as undefined in the generated component. Read signals and service signals inside computed; derive from plain fields with a method instead.',
  GEN_SIGNAL_EFFECT_CONTEXT: 'effect() is called outside the constructor or ngOnInit; the effect still runs, but it is not destroyed when the component is destroyed, so it keeps running for the life of the app. Create effects in the constructor or ngOnInit so they are destroyed with the component.',
  GEN_NGIF_ELSE_TODO: '*ngIf with else/then microsyntax is not generated yet; the element was emitted unconditionally.',
  GEN_STRUCTURAL_TODO: 'A structural directive other than *ngIf/*ngFor is not supported yet; the element was emitted unconditionally.',
  GEN_CONTROL_NESTING: 'A declaration is nested in the wrong parent; option belongs in switcher or select, radio belongs in radio-group, tab belongs in tabs, column belongs in table, step belongs in stepper, menu-item belongs in menu, grid-tile belongs in grid-list, tree-node belongs in tree or another tree-node, nav-item belongs in bottom-nav, row-action belongs in row, timeline-item belongs in timeline, avatar belongs in avatar-group, and crumb belongs in breadcrumbs, and those groups (plus accordion, which takes panels only, and menu, which also takes dividers) accept only their own declarations.',
  GEN_ICON_UNKNOWN: 'An <icon> names an icon that is not in the Rangular icon set; the JSON form of this diagnostic carries the full valid list in validIcons.',
  GEN_ICON_NAME: 'An <icon> element has no name attribute and no [name] binding, so there is nothing to draw.',
  GEN_ICON_SIZE: 'An <icon> size is off the icon size scale (20, 24, 28); the generated code uses the nearest on-scale size.',
  GEN_NGMODEL_TARGET: 'ngModel (two-way, [ngModel] or (ngModelChange)) is used on an element other than <input>; in this version ngModel binds text inputs only.',
  GEN_NGMODEL_EXPR: 'An ngModel binding does not target a plain component field with a literal initial value, so no write-back or validation state could be generated; the value is bound one way.',
  GEN_FORM_CONTROL: 'A formControlName cannot be bound: the input is not inside a <form> with a [formGroup], the control name is not one of the group\'s controls, or formControlName was written as a [binding] instead of a static attribute.',
  GEN_FORMGROUP_TYPE: 'A [formGroup] binding does not name a field initialised with new FormGroup(...), so the reactive form cannot be wired.',
  GEN_FORM_INITIALIZER: 'A field initialised with a form tree (new FormGroup/FormControl/FormArray(...) or a FormBuilder group/control/array call) uses a shape the preview cannot evaluate (only literal values, Validators references and calls, nested groups and arrays, and builder tuples are supported); the generated app runs the initializer as written.',
  GEN_FORM_ARRAY: 'A formArrayName cannot be bound: it is not inside a <form> with a [formGroup], the name is not one of the group\'s controls, or that control is not a FormArray; or a static formControlName inside a formArrayName container names a row instead of numbering it.',
  GEN_ROUTES_MISSING: 'A template uses <router-outlet> or routerLink, or a component injects Router or ActivatedRoute, but no routes file was resolved: the compiler looks for app.routes.ts next to the root component, or the file named by the CLI --routes flag.',
  GEN_ROUTE_COMPONENT: 'A route entry names a component class that is not an @Component class resolved in this compilation.',
  GEN_ROUTE_DUPLICATE: 'Two route entries declare the same path; matching tries entries in order, so the first one wins and the later one never renders.',
  GEN_ROUTE_UNSUPPORTED: 'A route entry or routing construct uses an Angular routing feature Rangular does not support yet (child routes, guards, resolvers, lazy loading, nested outlets, routerLink on a component tag), or a route entry is not a plain object literal with a string path.',
  GEN_PICKER_MODE: 'A <datetime-picker> mode is not one of the three picker modes (date, time, datetime).',
  GEN_PICKER_PRESENTATION: 'A <datetime-picker> carries a presentation attribute; the picker always opens in a modal and takes no presentation.',
  GEN_BUTTON_COLOR: 'A <button> color is not one of the six colour roles (primary, secondary, danger, warning, success, neutral); the button keeps the primary colour.',
  GEN_SWITCH_COLOR: 'A <switch> color is not one of the two colour roles (primary, success); the switch keeps the primary colour.',
  GEN_GRADIENT_STOP: 'A <gradient> stop (from, via, to) is not a hex colour or a colour role name; the stop was dropped and the theme gradient stop is used instead.',
  GEN_TEXT_GRADIENT: 'A text element (h1, h2, h3, p, span, label) carries text-gradient with no from and no to stop (an error: the flag is dropped and the text renders in its normal colour), or carries from, via or to stops without text-gradient (a warning: the stops have no effect and are dropped). Gradient text paints the letters with a gradient through the from, via and to stops, each a hex colour or a colour role name.',
  GEN_CHART_TYPE: 'A <chart> type is not one of the three chart types (bar, line, pie); the chart would draw bars instead.',
  GEN_OTP_LENGTH: 'An <otp> length is outside the supported 4 to 8; the generated control clamps it to the nearest of the two.',
  GEN_PICKER_INTERVAL: 'A <datetime-picker> minuteInterval is not 1 or 5; the generated code uses the nearest of the two.',
  GEN_OVERLAY_OPEN: 'A <sheet>, <dialog>, <menu>, <drawer> or <lightbox> has no [open] binding, so it cannot be opened or closed from the component; it renders statically open.',
  GEN_TOOLTIP_HOST: 'A tooltip attribute or [tooltip] binding sits on an element that cannot host a tooltip in this version (button, row and icon-button can); the tooltip was dropped.',
  GEN_EVENT_ASSIGNMENT: 'An event binding holds an assignment statement (for example (close)="sheetOpen = false"); template event bindings take a method call, never an assignment, so the binding was dropped.',
  GEN_TABLE_COLUMN: 'A <column> has no name attribute (or key alias) naming the row property it displays, so the table cannot read its cells.',
  GEN_SLIDER_RANGE: 'A <slider> range is unusable: min must be below max (an error, checked when both are statically known), and step must be above zero (a warning; the generated code uses 1).',
  GEN_PROGRESS_RANGE: 'A <progress-bar> value is statically known to sit outside 0 to 100; the generated code clamps it into range.',
  GEN_SPINNER_SIZE: 'A <spinner> size is off the icon size scale (20, 24, 28); the generated code uses the nearest on-scale size.',
  GEN_BADGE_HOST: 'A badge attribute or [badge] binding sits on an element that cannot host a badge in this version (button, row, icon and nav-item can); the badge was dropped.',
  GEN_CLASS_BINDING: 'A class binding Rangular cannot honour was dropped: [class] and [ngClass] bind a whole dynamic class value, which cannot be resolved to StyleSheet entries at compile time, and [class.name] only works when the component styles declare that class and the block takes a style. The supported toggle is [class.name]="cond" over a class declared in the component styles; the other working pattern is named classes in the component styles with the plain class attribute, swapped with *ngIf.',
  GEN_STYLE_BINDING: 'A style binding or static style attribute was dropped: [style], [style.prop] (with or without a unit) and [ngStyle] bind raw CSS values, which bypass the token-snapped component styles, and a static style="..." attribute has no StyleSheet entry to attach to. Styles live in the component styles block under a class, applied with the plain class attribute or toggled with [class.name].',
  GEN_ATTR_BINDING: 'An [attr.x] binding was dropped: it targets an HTML attribute, and React Native elements have no arbitrary attributes. Use the plain attribute when the block supports one, or the specific [prop] binding the block documents.',
  GEN_IMPORT_COLLISION: 'A third-party import binding was dropped because its local name is already taken in the generated module: by the same name imported from a different module, or by a name the generated module itself defines (a generated class or component function, or one of its own framework imports). Emitting it would duplicate the name and break the module; the first binding of the name wins.',
  METHOD_UNSUPPORTED: 'A statement in a component method is outside the supported translation subset; it was left as a TODO.',
  CMP_IMPORT_UNRESOLVED: 'A relative import in a compiled file could not be resolved to a source file.',
  CMP_IMPORT_FORM: 'An import = require(...) (or import = Some.Name) declaration sits in a file that contributes classes to the generated module; the generated module is an ES module and cannot carry that form, so the declaration was dropped. Write the import as an ES module import instead.',
  CMP_PATH_ESCAPE: 'A templateUrl, styleUrl or relative import resolved to a file outside the project root; the file was not read.',
  CMP_IMPORT_CYCLE: 'Two or more source files import each other in a cycle; the cycle was broken at the repeated file, whose classes were already registered.',
  CMP_DUP_SELECTOR: 'Two different component classes declare the same selector in one compilation.',
  DI_UNKNOWN_TOKEN: 'A constructor dependency names a type that is not a known @Injectable({ providedIn: \'root\' }) service in this compilation and not a built-in token (HttpClient, Router / ActivatedRoute in a routed app, or SnackBar in a component).',
  DI_CYCLE: 'Injectable services depend on each other in a cycle; container registrations could not be ordered.',
  DOC_HEX_COLOR: 'Doctor: a hex colour literal appears in the component styles instead of a colour role token.',
  DOC_OFF_SCALE: 'Doctor: a spacing, radius or font-size value in the styles is off its design-token scale (the compiler would snap it).',
  DOC_RAW_TEXT: 'Doctor: loose text sits directly inside a container element instead of a text element.',
  DOC_TAP_TARGET: 'Doctor: an element with a (click) binding is sized below the 44 by 44 minimum tap target.',
  DOC_IMG_SIZE: 'Doctor: an image element has no declared width and height.',
  CLI_INIT_NOT_EMPTY: 'The rangular init command was pointed at a directory that is not empty.',
  PIPE_UNKNOWN: 'A template uses a pipe that is neither a built-in pipe nor a @Pipe class resolved in this compilation; the JSON form lists the known pipes in the fix.',
  GEN_VALIDATOR_ARG: 'A static minlength or maxlength attribute value is not a plain number; the validator was dropped instead of emitting the text into generated code.',
  DIR_UNSUPPORTED: 'An attribute directive is outside the supported subset (a bracket selector, @Input fields, an ElementRef, and ngOnInit or setter bodies made only of this.el.nativeElement.style.<prop> assignments), or it is used on a host the subset cannot style; the directive applied no styles.',
  PROJECTION_SELECT_UNSUPPORTED: 'An <ng-content> carries a select attribute; multi-slot projection is not supported yet, so the element behaves as the default slot and receives all projected children.',
  CLI_INIT_UNSAFE: 'The rangular init target name is not a safe directory name (letters, digits, dot, underscore and hyphen only, and not . or ..); nothing was written.',
};
