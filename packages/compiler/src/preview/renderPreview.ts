import { colours, theme } from '../../../ui/src/tokens';
import { ICON_PATHS, BRAND_MARKS, BRAND_MARK_VIEWBOX, ICON_SIZES, DEFAULT_ICON_SIZE } from '../../../ui/src/icons';
import { formatDateTimeValue, parseDateTimeValue, daysInMonth, MONTH_SHORT } from '../../../ui/src/datetime';
import type { PickerMode } from '../../../ui/src/datetime';
import { applyMask } from '../../../ui/src/mask';
import { chartModel } from '../../../ui/src/chart';
import { AVATAR_TONES, AVATAR_TONE_NAMES, COLOR_SWATCHES } from '../../../ui/src/palette';
import { ActivatedRoute, FormArray, FormGroup, matchRoute, RouteMatch, ValidatorFn, Validators, validateValue, signal as signalRuntime, computed as computedRuntime } from '../../../runtime/src/index';
import { ComponentField, ComponentInfo, DirectiveInfo, PipeInfo, ServiceInfo } from '../class/parseComponent';
import { DirectiveStyleAssign, directiveStyles } from '../class/parseDirective';
import { ResolvedRoute } from '../class/parseRoutes';
import { builderDepsOf, evaluateFormInitializer, isFormInitializer, signalKindOf } from '../class/formInit';
import { ChildUnitInput, outputPropName, verbatimInitFields } from '../codegen/generate';
import { translateMethods } from '../codegen/methods';
import { nearestOnScale } from '../style/css';
import { ElementNode, TemplateNode, TemplateRoot } from '../template/ast';
import { evaluateExpression, PipeFunctions, Scope } from '../template/evaluate';
import { ngModelBindingOf, plainFieldOf, ValidatorSpec, validatorsOf } from '../template/forms';
import { evaluateExprInitializer, literalValue } from '../template/literal';
import { parseNgFor, parseNgIf } from '../template/structural';

/**
 * Stage 3 preview data: the child components and services the compiler
 * resolved through the entry component's imports. Child components render
 * recursively (inputs evaluated in the parent scope, outputs wired to the
 * parent handler), and every component that injects a service sees the
 * same singleton service object, in the server paint and in the page.
 */
export interface PreviewData {
  children?: ChildUnitInput[];
  services?: ServiceInfo[];
  /**
   * The resolved route table (Stage 9). The server paint renders the
   * initial route (the match for the empty path, redirects followed)
   * into the shell's <router-outlet>; the page runtime navigates.
   */
  routes?: ResolvedRoute[];
  /** Custom @Pipe classes resolved in this compilation (Stage 12). */
  pipes?: PipeInfo[];
  /** Attribute @Directive classes resolved in this compilation (Stage 12). */
  directives?: DirectiveInfo[];
}

/**
 * Dev preview renderer (Stage 2: interactive).
 *
 * Renders the same template AST the codegen consumes into a standalone
 * HTML page that mimics the React Native screen, using the Rangular
 * Material tokens. The page is a working preview:
 *
 *  - the component's literal field values become a JS `state` object;
 *  - its methods are translated (same subset as codegen, state mode) into
 *    JS functions that mutate `state` and trigger a re-render;
 *  - the template AST is embedded as JSON and re-rendered by a small
 *    in-page runtime (parser + evaluator + DOM builder, generated below),
 *    so (click) handlers, *ngIf and *ngFor behave like they will in RN.
 *
 * The initial HTML is also server-rendered with the compiler's own
 * expression evaluator, so the page is correct before the script runs.
 * Arbitrary expressions are never executed at compile time beyond the
 * safe AST evaluator, no eval/Function anywhere.
 */

/** Evaluate a literal initializer (now including nested arrays/objects). */
export function evaluateLiteral(initializer: string): unknown {
  const r = literalValue(initializer);
  return r.ok ? r.value : undefined;
}

/**
 * Add the reactive form instances of a host's fields to a preview state
 * (Stage 8): a field initialised with new FormGroup(...) or
 * new FormControl(...) becomes the real runtime instance, built by the
 * shared initializer evaluator. Initializers outside the supported
 * subset are skipped here; compile.ts reports them with
 * GEN_FORM_INITIALIZER.
 */
function addFormInstances(
  state: Record<string, unknown>,
  host: { fields: ComponentField[]; constructorDeps?: { propertyName: string; typeName: string }[] },
): void {
  const builderDeps = builderDepsOf(host);
  for (const f of host.fields) {
    if (!f.initializer || !isFormInitializer(f.initializer, builderDeps)) continue;
    const built = evaluateFormInitializer(f.initializer, builderDeps);
    if (built.ok) state[f.name] = built.value;
  }
}

/**
 * Add the verbatim-initializer fields of a component to a preview
 * state (proof fix): the fields codegen declares by emitting their
 * initializer verbatim (`today = new Date()` is the classic case).
 * Only the scope-free shapes evaluateExprInitializer supports land a
 * value; anything richer leaves the field unset, so reads of it yield
 * undefined here exactly as the generated fallback declares it there.
 */
function addExprInstances(
  state: Record<string, unknown>,
  component: { fields: ComponentField[]; methods: string[]; methodDetails: ComponentInfo['methodDetails'] },
): void {
  for (const f of verbatimInitFields(component)) {
    const built = evaluateExprInitializer(f.initializer);
    if (built.ok) state[f.name] = built.value;
  }
}

/** The verbatim-initializer fields of a host, field name -> source text. */
function exprInitsOf(component: {
  fields: ComponentField[]; methods: string[]; methodDetails: ComponentInfo['methodDetails'];
}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of verbatimInitFields(component)) out[f.name] = f.initializer;
  return out;
}

/** The signal field initializers of a host, field name -> source text (signals adoption). */
function signalInitsOf(host: { fields: ComponentField[] }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of host.fields) {
    if (f.initializer && signalKindOf(f.initializer) === 'signal') out[f.name] = f.initializer;
  }
  return out;
}

/**
 * The body of a computed() initializer's arrow, rewritten as a method
 * body (signals adoption): an expression body becomes a return
 * statement. Undefined when the initializer is not a plain
 * empty-parameter arrow, or when the body reads something a computed
 * value cannot track through this: the same scope rule codegen
 * applies with GEN_SIGNAL_SCOPE, only signal and computed fields and
 * injected services may be read.
 */
function computedBodyOf(
  host: { fields: ComponentField[]; constructorDeps?: { propertyName: string; typeName: string }[] },
  field: ComponentField,
): string | undefined {
  const init = field.initializer!;
  const m = /^\s*computed\s*(?:<[^>]*>)?\s*\(/.exec(init);
  if (!m) return undefined;
  const rest = init.slice(m[0].length);
  const arrowAt = rest.indexOf('=>');
  if (arrowAt < 0) return undefined;
  if (!/^\s*\(\s*\)\s*$/.test(rest.slice(0, arrowAt))) return undefined;
  const after = rest.slice(arrowAt + 2).trim();
  let body: string;
  if (after.startsWith('{')) {
    let depth = 0;
    let end = -1;
    for (let i = 0; i < after.length; i++) {
      if (after[i] === '{') depth++;
      else if (after[i] === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end < 0) return undefined;
    body = after.slice(0, end + 1);
  } else {
    if (!after.endsWith(')')) return undefined;
    body = `{ return ${after.slice(0, -1).trim()}; }`;
  }
  const allowed = new Set<string>();
  for (const f of host.fields) if (signalKindOf(f.initializer)) allowed.add(f.name);
  for (const d of host.constructorDeps ?? []) allowed.add(d.propertyName);
  for (const ref of body.matchAll(/\bthis\.([A-Za-z_$][\w$]*)/g)) {
    if (!allowed.has(ref[1])) return undefined;
  }
  return body;
}

/**
 * The computed fields of a host as page functions (signals adoption):
 * each computed arrow is translated like a method body in state mode,
 * so its this.<field> reads land on the instance state, where the
 * page rebuilds the signal and computed instances themselves. Fields
 * whose arrows fall outside the computed scope rule are skipped, so
 * the preview degrades exactly where the generated app does.
 */
function signalFnsOf(
  host: { fields: ComponentField[]; methods: string[]; methodDetails: ComponentInfo['methodDetails']; constructorDeps?: { propertyName: string; typeName: string }[] },
  style: 'root' | 'def',
): Record<string, string> {
  const bodies = new Map<string, string>();
  for (const f of host.fields) {
    if (!f.initializer || signalKindOf(f.initializer) !== 'computed') continue;
    const body = computedBodyOf(host, f);
    if (body !== undefined) bodies.set(f.name, body);
  }
  if (!bodies.size) return {};
  const synthetic = [...bodies.entries()].map(([name, body]) => ({
    name: `__sig_${name}`,
    params: [] as { name: string; text: string }[],
    body,
  }));
  const synthHost = {
    fields: host.fields,
    methods: [...host.methods, ...synthetic.map((s) => s.name)],
    methodDetails: synthetic,
  };
  const { methods } = translateMethods(synthHost as Parameters<typeof translateMethods>[0], 'state', new Set());
  const out: Record<string, string> = {};
  for (const m of methods) {
    const fieldName = m.name.replace(/^__sig_/, '');
    if (!bodies.has(fieldName)) continue;
    if (style === 'root') {
      out[fieldName] = `function () {\n${m.lines.join('\n')}\n  }`;
    } else {
      const body = m.lines.map((l) => (l ? `      ${l}` : l)).join('\n');
      out[fieldName] = `function (state, methods, props) {\n${body}\n      }`;
    }
  }
  return out;
}

/**
 * Add the signal and computed instances of a host's fields to a
 * preview state (signals adoption), as the real runtime objects, so
 * the server paint reads the same values the page will. A signal's
 * seed is evaluated from its argument list; a computed is built over
 * its expression body with this.<field> reads rewritten to plain
 * identifiers evaluated against a fresh copy of the state (block
 * bodies and service-reading computeds stay for the page, whose
 * translated functions run them in full).
 */
function addSignalInstances(
  state: Record<string, unknown>,
  host: { fields: ComponentField[]; constructorDeps?: { propertyName: string; typeName: string }[] },
): void {
  for (const f of host.fields) {
    if (!f.initializer) continue;
    const kind = signalKindOf(f.initializer);
    if (kind === 'signal') {
      const m = /^\s*signal\s*(?:<[^>]*>)?\s*\(([\s\S]*)\)\s*$/.exec(f.initializer);
      if (!m) continue;
      const args = evaluateExprInitializer(`[${m[1]}]`);
      if (args.ok && Array.isArray(args.value)) state[f.name] = signalRuntime(args.value[0]);
    } else if (kind === 'computed') {
      const body = computedBodyOf(host, f);
      if (body === undefined) continue;
      const ret = /^\{\s*return\s+([\s\S]*?);\s*\}$/.exec(body);
      if (!ret) continue;
      const exprSource = ret[1].replace(/\bthis\.([A-Za-z_$][\w$]*)/g, '$1');
      state[f.name] = computedRuntime(() => {
        const scope: Record<string, unknown> = {};
        for (const k of Object.keys(state)) scope[k] = state[k];
        return evaluateExpression(exprSource, scope);
      });
    }
  }
}

/** The preview state: every field whose initializer is a literal structure. */
export function componentState(component: ComponentInfo): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const f of component.fields) {
    if (f.isInput || f.isOutput || !f.initializer) continue;
    const v = evaluateLiteral(f.initializer);
    if (v !== undefined) state[f.name] = v;
  }
  addFormInstances(state, component);
  addExprInstances(state, component);
  addSignalInstances(state, component);
  return state;
}

/**
 * State for a child component or a service: like componentState, but
 * @Input literal initializers are included, they are the input defaults.
 */
function stateWithInputs(host: { fields: ComponentField[]; constructorDeps?: { propertyName: string; typeName: string }[] }): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const f of host.fields) {
    if (f.isOutput || !f.initializer) continue;
    const v = evaluateLiteral(f.initializer);
    if (v !== undefined) state[f.name] = v;
  }
  addFormInstances(state, host);
  addSignalInstances(state, host);
  return state;
}

/** The form field initializers of a host, field name -> source text (Stage 8). */
function formInitsOf(host: { fields: ComponentField[]; constructorDeps?: { propertyName: string; typeName: string }[] }): Record<string, string> {
  const out: Record<string, string> = {};
  const builderDeps = builderDepsOf(host);
  for (const f of host.fields) {
    if (f.initializer && isFormInitializer(f.initializer, builderDeps)) out[f.name] = f.initializer;
  }
  return out;
}

/** Preview stand-in for HttpClient: every verb returns an Observable that never emits. */
const HTTP_STUB_STREAM: { subscribe: () => { unsubscribe: () => void }; pipe: () => unknown } = {
  subscribe: () => ({ unsubscribe: () => undefined }),
  pipe: () => HTTP_STUB_STREAM,
};
const HTTP_STUB = {
  get: () => HTTP_STUB_STREAM,
  post: () => HTTP_STUB_STREAM,
  put: () => HTTP_STUB_STREAM,
  delete: () => HTTP_STUB_STREAM,
};

/** Preview stand-in for Router in the static paint: navigation is a page-runtime behaviour. */
const ROUTER_STUB = {
  navigate: () => true,
  navigateByUrl: () => true,
};

/** Preview stand-in for SnackBar in the static paint: page runtime owns live bars. */
const SNACK_STUB = {
  open: () => ({ onAction: () => undefined, dismiss: () => undefined }),
};

/**
 * Singleton service objects for the server-side paint. Fields hold their
 * literal values (the SAME object is shared by every component that
 * injects the service, so a *ngFor over mail.mails works); methods are
 * inert, the interactive page replaces them with the real translated
 * methods. Service state mutation is a page-runtime behaviour.
 */
function buildServiceScopes(services: ServiceInfo[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  const byName = new Map(services.map((s) => [s.className, s]));
  const build = (svc: ServiceInfo): Record<string, unknown> => {
    const existing = map.get(svc.className);
    if (existing) return existing;
    const obj: Record<string, unknown> = { ...stateWithInputs(svc) };
    map.set(svc.className, obj);
    for (const m of svc.methods) obj[m] = () => undefined;
    for (const dep of svc.constructorDeps) {
      const depSvc = byName.get(dep.typeName);
      if (depSvc && depSvc.providedInRoot) obj[dep.propertyName] = build(depSvc);
      else if (dep.typeName === 'HttpClient') obj[dep.propertyName] = HTTP_STUB;
    }
    return obj;
  };
  for (const svc of services) if (svc.providedInRoot) build(svc);
  return map;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Colour role name to CSS variable suffix: onPrimaryContainer -> on-primary-container. */
export function kebabRole(role: string): string {
  return role.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/**
 * One icon as inline SVG (Stage 7). The path data is ICON_PATHS itself,
 * the same data RgIcon draws in a generated app through
 * react-native-svg, so the preview and the app show the identical
 * drawing. The fill is currentColor; a colour role wraps the SVG in a
 * span coloured by that role's CSS variable, so the theme toggle
 * recolours icons exactly like every other role.
 */
export function iconSvg(name: string, size: number, colorRole?: string): string {
  const brand = BRAND_MARKS[name];
  if (brand) {
    return `<span class="icon"><svg width="${size}" height="${size}" viewBox="${BRAND_MARK_VIEWBOX}" aria-hidden="true">${brand}</svg></span>`;
  }
  const paths = ICON_PATHS[name];
  if (!paths || !paths.length) return '';
  const body = paths.map((d) => `<path d="${d}"/>`).join('');
  const style = colorRole ? ` style="color: var(--role-${kebabRole(colorRole)})"` : '';
  return `<span class="icon"${style}><svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${body}</svg></span>`;
}

/**
 * The spinner arc path (Stage 11): a 270 degree arc in the 24 by 24
 * icon box. This is the same constant RgSpinner exports as
 * SPINNER_ARC in @rangular-framework/ui and the page runtime draws, so all
 * three renderers show the identical arc; a test pins the three
 * copies together.
 */
export const SPINNER_ARC_PATH = 'M 12 3 A 9 9 0 1 1 3 12';

/**
 * The badge display text (Stage 11), mirroring badgeTextOf in
 * @rangular-framework/ui: 0 or empty hides the badge, a number above 99 shows
 * as 99+, a non-numeric string shows as itself; null means no badge.
 */
export function badgeTextOf(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n)) {
    if (n <= 0) return null;
    return n > 99 ? '99+' : String(Math.trunc(n));
  }
  return String(value);
}

const UNSET = Symbol('unset');

/** Evaluate an expression against a scope; UNSET on any failure. */
function evalSafeModule(source: string, scope: Scope, refs?: Scope, pipes?: PipeFunctions): unknown {
  try {
    const v = evaluateExpression(source, scope, refs, pipes);
    return v === undefined ? UNSET : v;
  } catch {
    return UNSET;
  }
}

/**
 * The server paint's custom pipe functions (Stage 12). A transform
 * whose body is a single return statement is evaluated with the safe
 * expression evaluator: the return expression runs against the
 * transform's parameters and a `this` holding the pipe's literal
 * fields. Richer bodies cannot run in a pure paint (no eval, ever),
 * so their function returns undefined and the interpolation paints
 * empty; the interactive page below runs the full translated body,
 * and the generated app runs the real class. That boundary is stated
 * in docs/ai-guide/language.md (the pipes section).
 */
function buildPipeFunctions(pipes: PipeInfo[] | undefined): PipeFunctions {
  const fns: PipeFunctions = {};
  for (const pipe of pipes ?? []) {
    if (!pipe.transformReturn || !pipe.transformParams.length) {
      fns[pipe.pipeName] = () => undefined;
      continue;
    }
    const fieldsObj: Record<string, unknown> = {};
    for (const f of pipe.fields) {
      if (!f.initializer) continue;
      const v = evaluateLiteral(f.initializer);
      if (v !== undefined) fieldsObj[f.name] = v;
    }
    const returnSource = pipe.transformReturn;
    const params = pipe.transformParams;
    fns[pipe.pipeName] = (value: unknown, ...args: unknown[]) => {
      const scope: Scope = { this: fieldsObj };
      params.forEach((name, i) => {
        scope[name] = i === 0 ? value : args[i - 1];
      });
      try {
        return evaluateExpression(returnSource, scope, undefined, fns);
      } catch {
        return undefined;
      }
    };
  }
  return fns;
}

/** One resolved directive for the painters: extraction shared with codegen. */
export interface PreviewDirective {
  attr: string;
  info: DirectiveInfo;
  assignments: DirectiveStyleAssign[];
  unsupported?: string;
}

export function previewDirectives(directives: DirectiveInfo[] | undefined): PreviewDirective[] {
  const out: PreviewDirective[] = [];
  for (const info of directives ?? []) {
    if (!info.attrName) continue;
    const styles = directiveStyles(info);
    out.push({
      attr: info.attrName,
      info,
      assignments: styles.assignments,
      unsupported: styles.unsupported,
    });
  }
  return out;
}

/** One validator spec as a runtime ValidatorFn, its argument evaluated in scope. */
function validatorFnOf(spec: ValidatorSpec, scope: Scope): ValidatorFn {
  const arg = spec.argSource === undefined ? undefined : evalSafeModule(spec.argSource, scope);
  switch (spec.fn) {
    case 'required': return Validators.required;
    case 'email': return Validators.email;
    case 'minLength': return Validators.minLength(typeof arg === 'number' ? arg : 0);
    case 'maxLength': return Validators.maxLength(typeof arg === 'number' ? arg : 0);
    case 'pattern': return Validators.pattern(typeof arg === 'string' ? arg : '');
  }
}

/** The theme a component declares on its root <screen theme="..."> (default light). */
export function declaredThemeOf(ast: TemplateRoot): 'light' | 'dark' {
  const screenEl = ast.children.find(
    (n): n is ElementNode => n.type === 'element' && n.tag === 'screen',
  );
  return screenEl?.attrs['theme'] === 'dark' ? 'dark' : 'light';
}

/** The preview's colour roles as CSS custom properties for one theme mode. */
function cssVars(mode: 'light' | 'dark'): string {
  const cc = colours[mode];
  return [
    `--screen-bg: ${cc.background}`,
    `--surface-variant: ${cc.surfaceVariant}`,
    `--text: ${cc.text}`,
    `--text-muted: ${cc.textMuted}`,
    `--primary: ${cc.primary}`,
    `--on-primary: ${cc.onPrimary}`,
    `--primary-container: ${cc.primaryContainer}`,
    `--on-primary-container: ${cc.onPrimaryContainer}`,
    `--border: ${cc.border}`,
    `--avatar: ${cc.avatar}`,
    `--on-avatar: ${cc.onAvatar}`,
    // Stage 7: every colour role also gets a --role-* variable, so an
    // <icon color="..."> can name any role and follow the theme toggle.
    ...Object.entries(cc).map(([role, value]) => `--role-${kebabRole(role)}: ${value}`),
  ].join('; ') + ';';
}

export function renderPreview(component: ComponentInfo, ast: TemplateRoot, data: PreviewData = {}): string {
  const t = theme('light');
  const declaredTheme = declaredThemeOf(ast);
  const state = componentState(component);
  const baseScope: Scope = { ...state };

  // --- Stage 3: child components + injected services -----------------------
  const childDefs = new Map<string, ChildUnitInput>();
  for (const child of data.children ?? []) {
    if (child.info.selector) childDefs.set(child.info.selector, child);
  }
  const serviceScopes = buildServiceScopes(data.services ?? []);
  // --- Stage 12: custom pipes, directives, projected content ---------------
  // Every expression the paint evaluates goes through this shadow of
  // the module evalSafe, which threads the compilation's custom pipe
  // functions into the evaluator.
  const pipeFns = buildPipeFunctions(data.pipes);
  const evalSafe = (source: string, scope: Scope, refs?: Scope): unknown =>
    evalSafeModule(source, scope, refs, pipeFns);
  const directiveDefs = previewDirectives(data.directives);
  /**
   * The projected content in flight (Stage 12): while a child
   * component's template paints, this holds the children written
   * inside its tag, the scope they were written in, and the content
   * that was in flight outside (for content that itself projects).
   */
  let currentContent: {
    nodes: TemplateNode[];
    scope: Scope;
    outer?: { nodes: TemplateNode[]; scope: Scope; outer?: unknown };
  } | undefined;
  // --- Routing (Stage 9): the initial entry the static paint shows.
  // The runtime matcher resolves the empty path (redirects followed);
  // an unmatched start falls back to an empty entry and an empty outlet.
  const initialEntry: RouteMatch = (data.routes?.length
    ? matchRoute(data.routes.map((r) => ({ path: r.path, redirectTo: r.redirectTo })), '')
    : null) ?? { path: '', params: {}, routePath: '' };
  const assignDeps = (scope: Scope, info: ComponentInfo): void => {
    for (const dep of info.constructorDeps ?? []) {
      const svc = serviceScopes.get(dep.typeName);
      if (svc) scope[dep.propertyName] = svc;
      else if (dep.typeName === 'HttpClient') scope[dep.propertyName] = HTTP_STUB;
      else if (dep.typeName === 'ActivatedRoute') scope[dep.propertyName] = new ActivatedRoute(initialEntry.params);
      else if (dep.typeName === 'Router') scope[dep.propertyName] = ROUTER_STUB;
      else if (dep.typeName === 'SnackBar') scope[dep.propertyName] = SNACK_STUB;
    }
  };
  assignDeps(baseScope, component);

  // --- Template references (Stage 8) ---------------------------------------
  // The ngModel refs of the component whose template is being painted:
  // #email="ngModel" exposes the input's live validation state
  // (value, errors, valid, invalid, touched) to template expressions.
  // The static paint is the pre-interaction paint, so touched is false.
  // Child components compute their own refs when they render.
  let currentRefs: Scope = {};
  const computeRefs = (nodes: TemplateNode[], stateObj: Scope, scope: Scope): Scope => {
    const refs: Scope = {};
    const walk = (list: TemplateNode[]): void => {
      for (const node of list) {
        if (node.type !== 'element') continue;
        if (childDefs.has(node.tag)) continue;
        if (node.tag.toLowerCase() === 'input' && node.ref && node.refExport === 'ngModel') {
          const ng = ngModelBindingOf(node);
          const field = ng ? plainFieldOf(ng.expression) : undefined;
          if (field) {
            const errors = validateValue(
              stateObj[field],
              validatorsOf(node).filter((spec) => !spec.argInvalid)
                .map((spec) => validatorFnOf(spec, scope)),
            );
            refs[node.ref] = {
              value: stateObj[field],
              errors,
              valid: errors === null,
              invalid: errors !== null,
              touched: false,
              dirty: false,
              pristine: true,
              untouched: true,
            };
          }
        }
        walk(node.children);
      }
    };
    walk(nodes);
    return refs;
  };
  currentRefs = computeRefs(ast.children, state, baseScope);

  // Nested-screen tracking (2026-11-27): a screen rendered while
  // already inside a screen is embedded, matching the runtime,
  // where a screen inside a screen renders flat with no scroller
  // of its own. Balanced per render: incremented before a
  // screen's children render, decremented right after.
  let screenDepth = 0;

  const renderNodes = (nodes: TemplateNode[], scope: Scope): string =>
    nodes.map((n) => renderNode(n, scope)).join('\n');

  const renderNode = (node: TemplateNode, scope: Scope): string => {
    if (node.type === 'text') {
      return node.parts
        .map((p) => {
          if (p.type === 'static') return escapeHtml(p.value);
          const v = evalSafe(p.expression, scope, currentRefs);
          return v === UNSET ? escapeHtml(`{{ ${p.expression} }}`) : escapeHtml(String(v ?? ''));
        })
        .join('');
    }
    return renderElement(node, scope);
  };

  /** A [prop] binding evaluated in scope, falling back to the static attr. */
  const bound = (el: ElementNode, name: string, scope: Scope): string | undefined => {
    const b = el.propBindings.find((x) => x.name === name);
    if (b) {
      const v = evalSafe(b.expression, scope, currentRefs);
      if (v !== UNSET) return String(v ?? '');
    }
    return el.attrs[name];
  };

  /** A [prop] binding in its real JS type (Stage 6 controls need booleans). */
  const rawBound = (el: ElementNode, name: string, scope: Scope): unknown => {
    const b = el.propBindings.find((x) => x.name === name);
    if (b) {
      const v = evalSafe(b.expression, scope, currentRefs);
      if (v !== UNSET) return v;
    }
    if (el.booleanAttrs.includes(name)) return true;
    return el.attrs[name];
  };

  const truthy = (value: unknown): boolean => value === true || value === 'true';

  /** The badge count dot for a host element (Stage 11), or ''. */
  const badgeHtml = (el: ElementNode, scope: Scope): string => {
    const text = badgeTextOf(rawBound(el, 'badge', scope));
    return text === null ? '' : `<span class="badge-dot">${escapeHtml(text)}</span>`;
  };

  // Accordion single-open coordination for the static paint (Stage
  // 11): while an <accordion> paints its children, the first panel
  // whose [expanded] seed is open claims the one open slot through
  // this hook; panels outside an accordion find it null.
  let panelClaim: (() => boolean) | null = null;

  /** A slider/progress number from an attribute or binding, with fallback. */
  const numOf = (el: ElementNode, name: string, scope: Scope, fallback: number): number => {
    const v = rawBound(el, name, scope);
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : fallback;
  };

  /** An <icon> size resolved and snapped to the icon size scale (Stage 7). */
  const iconSizeOf = (el: ElementNode, scope: Scope): number => {
    const v = rawBound(el, 'size', scope);
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? nearestOnScale(ICON_SIZES, n) : DEFAULT_ICON_SIZE;
  };

  const renderElement = (el: ElementNode, scope: Scope): string => {
    if (el.structural?.name === 'ngIf') {
      const parts = parseNgIf(el.structural.expression);
      const v = evalSafe(parts.condition, scope, currentRefs);
      if (v === UNSET || !v) return '';
      return renderCore({ ...el, structural: undefined }, scope);
    }
    if (el.structural?.name === 'ngFor') {
      const { parts } = parseNgFor(el.structural.expression);
      if (!parts) return '';
      const items = evalSafe(parts.source, scope, currentRefs);
      if (!Array.isArray(items)) return '';
      return items
        .map((item, idx) => {
          const childScope: Scope = { ...scope, [parts.itemVar]: item };
          if (parts.indexVar) childScope[parts.indexVar] = idx;
          return renderCore({ ...el, structural: undefined }, childScope);
        })
        .join('\n');
    }
    return renderCore(el, scope);
  };

  /**
   * Render a child component element (Stage 3, M5): inputs are evaluated
   * in the parent scope (prop bindings), static attributes arrive as
   * strings, and the child's own template renders in the child's scope.
   * Outputs do nothing in the static paint, the page runtime wires them.
   * ngOnInit is not run for the static paint: it shows pre-init state.
   */
  const renderChild = (el: ElementNode, def: ChildUnitInput, parentScope: Scope): string => {
    const scope: Scope = { ...stateWithInputs(def.info) };
    addExprInstances(scope, def.info);
    const inputNames = new Set(def.info.fields.filter((f) => f.isInput).map((f) => f.name));
    for (const b of el.propBindings) {
      if (!inputNames.has(b.name)) continue;
      const v = evalSafe(b.expression, parentScope, currentRefs);
      if (v !== UNSET) scope[b.name] = v;
    }
    for (const [name, value] of Object.entries(el.attrs)) {
      if (inputNames.has(name)) scope[name] = value;
    }
    for (const a of el.booleanAttrs) if (inputNames.has(a)) scope[a] = true;
    assignDeps(scope, def.info);
    // The child's template reads its own ngModel refs (Stage 8).
    const parentRefs = currentRefs;
    currentRefs = computeRefs(def.ast.children, scope, scope);
    // Content projection (Stage 12): the children written inside the
    // child's tag become the content its <ng-content> renders, in the
    // parent scope they were written in.
    const parentContent = currentContent;
    currentContent = {
      nodes: el.children,
      scope: parentScope,
      outer: parentContent as { nodes: TemplateNode[]; scope: Scope; outer?: unknown } | undefined,
    };
    const html = renderNodes(def.ast.children, scope);
    currentContent = parentContent;
    currentRefs = parentRefs;
    return html;
  };

  /**
   * The inline style attribute a host element's directives compute
   * (Stage 12), or '' when no directive applies. Input values resolve
   * like codegen's: a binding wins over a static attribute, which
   * wins over the declared default. Values are escaped for the
   * attribute; the property names come from the directive class
   * itself (identifiers from its own source, validated by the
   * extractor's grammar).
   */
  const directiveStyleAttr = (el: ElementNode, scope: Scope): string => {
    const parts: string[] = [];
    for (const d of directiveDefs) {
      if (d.unsupported) continue;
      const present = el.attrs[d.attr] !== undefined
        || el.propBindings.some((b) => b.name === d.attr)
        || el.booleanAttrs.includes(d.attr);
      if (!present) continue;
      const inputScope: Scope = { ...scope };
      for (const input of d.info.inputs) {
        const binding = el.propBindings.find((b) => b.name === input.name);
        if (binding) {
          const v = evalSafe(binding.expression, scope, currentRefs);
          if (v !== UNSET) { inputScope[input.name] = v; continue; }
        }
        if (el.attrs[input.name] !== undefined) { inputScope[input.name] = el.attrs[input.name]; continue; }
        if (el.booleanAttrs.includes(input.name)) { inputScope[input.name] = true; continue; }
        if (input.initializer) {
          const v = evaluateLiteral(input.initializer);
          if (v !== undefined) inputScope[input.name] = v;
        }
      }
      for (const a of d.assignments) {
        const v = evalSafe(a.rhs, inputScope, currentRefs);
        if (v === UNSET || v === undefined || v === null) continue;
        if (typeof v !== 'string' && typeof v !== 'number') continue;
        const cssProp = a.prop.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
        parts.push(`${cssProp}: ${String(v)}`);
      }
    }
    return parts.length ? ` style="${escapeHtml(parts.join('; '))}"` : '';
  };

  /** The plain text a declaration's children render (Stage 15). */
  const textOf = (node: ElementNode, sc: Scope): string =>
    renderNodes(node.children, sc).replace(/<[^>]*>/g, '').trim();

  const renderCore = (el: ElementNode, scope: Scope): string => {
    // Content projection (Stage 12): <ng-content> paints the content
    // in flight, in its own scope, with the outer content restored
    // for any <ng-content> inside the projected nodes themselves.
    if (el.tag === 'ng-content') {
      if (!currentContent) return '';
      const content = currentContent;
      const saved = currentContent;
      currentContent = content.outer as typeof currentContent;
      const html = renderNodes(content.nodes, content.scope);
      currentContent = saved;
      return html;
    }
    const childDef = childDefs.get(el.tag);
    if (childDef) return renderChild(el, childDef, scope);
    // Routing (Stage 9): the outlet paints the initial route's
    // component, resolved through the same child machinery; the page
    // runtime takes over navigation from there.
    if (el.tag === 'router-outlet') {
      const route = (data.routes ?? []).find((r) => r.path === initialEntry.routePath && r.selector);
      const def = route?.selector ? childDefs.get(route.selector) : undefined;
      if (!route || !def) return '';
      const synthetic: ElementNode = {
        type: 'element', tag: route.selector!, attrs: {}, booleanAttrs: [],
        propBindings: [], twoWayBindings: [], eventBindings: [], children: [], pos: el.pos,
      };
      return renderChild(synthetic, def, scope);
    }
    // Forms (Stage 8): a form paints as a plain wrapper; its [formGroup]
    // instance is handed to descendant inputs through the scope so a
    // formControlName input paints its control's current value. The
    // static paint is pre-interaction, like every other control.
    if (el.tag === 'form') {
      const fg = el.propBindings.find((b) => b.name === 'formGroup');
      let childScope = scope;
      if (fg) {
        const g = evalSafe(fg.expression, scope, currentRefs);
        if (g !== UNSET && g !== null && g !== undefined) {
          childScope = { ...scope, __formGroup: g };
        }
      }
      return `<div class="form">${renderNodes(el.children, childScope)}</div>`;
    }
    if (el.tag === 'input') {
      const labelText = bound(el, 'label', scope);
      const placeholder = bound(el, 'placeholder', scope);
      const errorText = bound(el, 'error', scope);
      let value = '';
      const fcn = el.attrs['formControlName'];
      const group = scope['__formGroup'] as FormGroup | undefined;
      const formArray = scope['__formArray'] as FormArray | undefined;
      const boundFcn = el.propBindings.find((b) => b.name === 'formControlName');
      const ng = ngModelBindingOf(el);
      const valueBinding = el.propBindings.find((b) => b.name === 'value');
      let claimed = false;
      if (formArray && typeof formArray.at === 'function' && (boundFcn || fcn !== undefined)) {
        claimed = true;
        const idx = boundFcn ? evalSafe(boundFcn.expression, scope, currentRefs) : Number(fcn);
        const control = typeof idx === 'number' ? formArray.at(idx) : undefined;
        if (control) value = String(control.value ?? '');
      }
      if (!claimed && fcn !== undefined && group && typeof group.get === 'function') {
        claimed = true;
        const control = group.get(fcn);
        if (control) value = String(control.value ?? '');
      }
      if (!claimed && ng) {
        const v = evalSafe(ng.expression, scope, currentRefs);
        if (v !== UNSET) value = String(v ?? '');
      } else if (!claimed && valueBinding) {
        const v = evalSafe(valueBinding.expression, scope, currentRefs);
        if (v !== UNSET) value = String(v ?? '');
      } else if (!claimed && el.attrs['value'] !== undefined) {
        value = el.attrs['value'];
      }
      const typeAttr = el.attrs['type'];
      const inputType = typeAttr === 'password' ? 'password'
        : typeAttr === 'email' ? 'email'
        : typeAttr === 'number' ? 'number' : 'text';
      const disabled = truthy(rawBound(el, 'disabled', scope));
      // Stage 15: a masked input paints its value through the mask,
      // the same shared formatter the app and the runtime use.
      const maskText = bound(el, 'mask', scope);
      if (maskText) value = applyMask(value, maskText);
      // Search pill (gradient shell round): variant="search" draws
      // the field as a pill with the search icon inside at the left.
      if (el.attrs['variant'] === 'search') {
        const leadIcon = bound(el, 'leadingIcon', scope);
        const pillAvatar = bound(el, 'avatarText', scope);
        return `<div class="field">` +
          (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
          `<div class="input-search${el.attrs['pillTone'] === 'white' ? ' white' : ''}">${iconSvg(leadIcon ?? 'search', 20, 'textMuted')}<input type="text"${placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : ''} value="${escapeHtml(value)}"${disabled ? ' disabled' : ''}>${pillAvatar ? `<span class="pill-avatar">${escapeHtml(String(pillAvatar).charAt(0))}</span>` : ''}</div>` +
          (errorText ? `<span class="field-error">${escapeHtml(errorText)}</span>` : '') +
          `</div>`;
      }
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<input class="field-input" type="${inputType}"${placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : ''} value="${escapeHtml(value)}"${disabled ? ' disabled' : ''}>` +
        (errorText ? `<span class="field-error">${escapeHtml(errorText)}</span>` : '') +
        `</div>`;
    }
    if (el.tag === 'datetime-picker') {
      const labelText = bound(el, 'label', scope);
      const rawMode = bound(el, 'mode', scope) ?? 'datetime';
      const mode: PickerMode = rawMode === 'date' || rawMode === 'time' ? rawMode : 'datetime';
      const rawValue = rawBound(el, 'value', scope);
      const parts = parseDateTimeValue(rawValue);
      const display = parts ? formatDateTimeValue(parts, mode) : rawValue === undefined ? '' : String(rawValue ?? '');
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<div class="picker-box"><span class="picker-value">${escapeHtml(display)}</span>${iconSvg(mode === 'time' ? 'schedule' : 'calendar', 20, 'textMuted')}</div>` +
        `</div>`;
    }
    // Data display (Stage 11): these four read their declaration
    // children themselves instead of rendering them generically.
    if (el.tag === 'tabs') {
      const tabEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'tab',
      );
      const idxRaw = rawBound(el, 'index', scope);
      const idx = typeof idxRaw === 'number' ? idxRaw : 0;
      const active = Math.min(Math.max(idx, 0), Math.max(tabEls.length - 1, 0));
      const headers = tabEls.map((tab, i) => {
        const label = bound(tab, 'label', scope) ?? '';
        return `<div class="tab-header${i === active ? ' selected' : ''}"><span class="tab-label">${escapeHtml(label)}</span>${i === active ? '<span class="tab-indicator"></span>' : ''}</div>`;
      }).join('');
      const content = tabEls[active] ? renderNodes(tabEls[active].children, scope) : '';
      return `<div class="tabs"><div class="tab-headers">${headers}</div><div class="tab-panel">${content}</div></div>`;
    }
    if (el.tag === 'accordion') {
      const prev = panelClaim;
      let claimed = false;
      panelClaim = () => {
        if (claimed) return false;
        claimed = true;
        return true;
      };
      try {
        return `<div class="accordion">${renderNodes(el.children, scope)}</div>`;
      } finally {
        panelClaim = prev;
      }
    }
    if (el.tag === 'panel') {
      let open = truthy(rawBound(el, 'expanded', scope));
      if (open && panelClaim) open = panelClaim();
      const panelTitle = bound(el, 'title', scope) ?? '';
      const panelSub = bound(el, 'subtitle', scope) ?? '';
      const chevron = `<span class="panel-chevron${open ? ' open' : ''}">${iconSvg('chevron-right', 24, 'textMuted')}</span>`;
      const header = `<div class="panel-header"><div class="panel-titles">` +
        (panelTitle ? `<div class="panel-title">${escapeHtml(panelTitle)}</div>` : '') +
        (panelSub ? `<div class="panel-subtitle">${escapeHtml(panelSub)}</div>` : '') +
        `</div>${chevron}</div>`;
      const bodyHtml = open ? `<div class="panel-body">${renderNodes(el.children, scope)}</div>` : '';
      return `<div class="panel">${header}${bodyHtml}</div>`;
    }
    if (el.tag === 'table') {
      const cols = el.children
        .filter((n): n is ElementNode => n.type === 'element' && n.tag === 'column')
        .map((c) => {
          const name = c.attrs['name'] ?? c.attrs['key'] ?? '';
          return { name, header: c.attrs['header'] ?? name, sortable: c.booleanAttrs.includes('sortable') };
        })
        .filter((c) => c.name !== '');
      const dataBinding = el.propBindings.find((b) => b.name === 'data');
      const dataVal = dataBinding ? evalSafe(dataBinding.expression, scope, currentRefs) : UNSET;
      const allRows = Array.isArray(dataVal) ? dataVal : [];
      // Stage 14: the server paint is the table's first page,
      // unsorted; sorting and paging are runtime interactions.
      const sizeRaw = Number(el.attrs['pageSize']);
      const pageSize = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.floor(sizeRaw) : 0;
      const rows = pageSize ? allRows.slice(0, pageSize) : allRows;
      const head = `<div class="table-row">${cols.map((c) => `<span class="table-cell head${c.sortable ? ' sortable' : ''}">${escapeHtml(c.header)}</span>`).join('')}</div>`;
      const bodyRows = rows.map((row) =>
        `<div class="table-row">${cols.map((c) => `<span class="table-cell">${escapeHtml(String((row as Record<string, unknown> | null)?.[c.name] ?? ''))}</span>`).join('')}</div>`,
      ).join('');
      const emptyText = el.attrs['emptyText'];
      const empty = !allRows.length && emptyText
        ? `<div class="table-empty">${escapeHtml(emptyText)}</div>` : '';
      const pager = pageSize && allRows.length > pageSize
        ? `<div class="table-pager"><span class="table-pager-text">1-${rows.length} of ${allRows.length}</span></div>` : '';
      return `<div class="table">${head}${bodyRows}${empty}${pager}</div>`;
    }
    // Stage 14: stepper, select and tree-node read their own
    // declarations or children, like tabs and panel above.
    if (el.tag === 'stepper') {
      const stepEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'step',
      );
      const idxRaw = rawBound(el, 'index', scope);
      const idx = typeof idxRaw === 'number' ? idxRaw : 0;
      const active = Math.min(Math.max(idx, 0), Math.max(stepEls.length - 1, 0));
      const headers = stepEls.map((step, i) => {
        const stepLabel = bound(step, 'label', scope) ?? '';
        const cls = i === active ? ' active' : i < active ? ' done' : '';
        const circle = i < active ? iconSvg('check', 20, 'primary') : `<span>${i + 1}</span>`;
        return `${i > 0 ? '<span class="step-connector"></span>' : ''}<div class="step-head${cls}"><span class="step-circle">${circle}</span>${stepLabel ? `<span class="step-label">${escapeHtml(stepLabel)}</span>` : ''}</div>`;
      }).join('');
      const content = stepEls[active] ? renderNodes(stepEls[active].children, scope) : '';
      return `<div class="stepper"><div class="stepper-headers">${headers}</div><div class="step-panel">${content}</div></div>`;
    }
    if (el.tag === 'select') {
      const optionEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'option',
      );
      const current = rawBound(el, 'value', scope);
      const chosen = optionEls.find((o) => String(rawBound(o, 'value', scope) ?? '') === String(current ?? ''));
      const labelText = bound(el, 'label', scope);
      const shown = chosen ? renderNodes(chosen.children, scope) : '';
      const placeholder = bound(el, 'placeholder', scope) ?? 'Choose';
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<div class="picker-box"><span class="picker-value">${shown || escapeHtml(placeholder)}</span><span class="select-chevron">${iconSvg('chevron-right', 24, 'textMuted')}</span></div>` +
        `</div>`;
    }
    if (el.tag === 'tree-node') {
      const nodeLabel = bound(el, 'label', scope) ?? '';
      const hasKids = el.children.some((n) => n.type === 'element' && n.tag === 'tree-node');
      const open = truthy(rawBound(el, 'expanded', scope));
      const chevron = hasKids
        ? `<span class="tree-chevron${open ? ' open' : ''}">${iconSvg('chevron-right', 24, 'textMuted')}</span>`
        : '<span class="tree-chevron-spacer"></span>';
      const kids = hasKids && open ? `<div class="tree-children">${renderNodes(el.children, scope)}</div>` : '';
      return `<div class="tree-node"><div class="tree-node-header">${chevron}<span class="tree-node-label">${escapeHtml(nodeLabel)}</span></div>${kids}</div>`;
    }
    // Stage 15: the beyond-Angular pieces read their own
    // declarations or values, like tabs and select above. The
    // server paint is the first, pre-interaction frame; the page
    // runtime below rebuilds the same shapes interactively.
    if (el.tag === 'bottom-nav') {
      const itemEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'nav-item',
      );
      const idxRaw = rawBound(el, 'index', scope);
      const idx = typeof idxRaw === 'number' ? idxRaw : 0;
      const active = Math.min(Math.max(idx, 0), Math.max(itemEls.length - 1, 0));
      const items = itemEls.map((item, i) => {
        const iconName = item.attrs['icon'];
        const label = bound(item, 'label', scope) ?? '';
        const selected = i === active;
        return `<div class="nav-item${selected ? ' selected' : ''}">` +
          `<span class="nav-item-icon">${iconName ? iconSvg(iconName, 24, selected ? 'primary' : 'textMuted') : ''}${badgeHtml(item, scope)}</span>` +
          (label ? `<span class="nav-item-label">${escapeHtml(label)}</span>` : '') +
          `</div>`;
      }).join('');
      return `<nav class="bottom-nav">${items}</nav>`;
    }
    if (el.tag === 'rating') {
      const maxRaw = numOf(el, 'max', scope, 5);
      const n = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.min(10, Math.floor(maxRaw)) : 5;
      const current = numOf(el, 'value', scope, 0);
      const stars = Array.from({ length: n }, (_, i) => {
        const star = i + 1;
        return `<span class="rating-star${star <= current ? ' filled' : ''}">${iconSvg('star', 28, star <= current ? 'primary' : 'textMuted')}</span>`;
      }).join('');
      return `<div class="rating">${stars}</div>`;
    }
    if (el.tag === 'otp') {
      const lenRaw = numOf(el, 'length', scope, 6);
      const len = Math.min(8, Math.max(4, Number.isFinite(lenRaw) ? Math.floor(lenRaw) : 6));
      const text = String(rawBound(el, 'value', scope) ?? '').replace(/\D/g, '').slice(0, len);
      const activeBox = Math.min(text.length, len - 1);
      const boxes = Array.from({ length: len }, (_, i) =>
        `<span class="otp-box${i === activeBox ? ' active' : ''}">${escapeHtml(text[i] ?? '')}</span>`).join('');
      return `<div class="otp">${boxes}</div>`;
    }
    if (el.tag === 'carousel') {
      const pageEls = el.children.filter((n) => n.type === 'element');
      const idxRaw = rawBound(el, 'index', scope);
      const idx = typeof idxRaw === 'number' ? idxRaw : 0;
      const active = Math.min(Math.max(idx, 0), Math.max(pageEls.length - 1, 0));
      const page = pageEls[active] ? renderNodes([pageEls[active]], scope) : '';
      const dots = pageEls.length > 1
        ? `<div class="carousel-dots">${pageEls.map((_, i) => `<span class="carousel-dot${i === active ? ' active' : ''}"></span>`).join('')}</div>`
        : '';
      return `<div class="carousel"><div class="carousel-page">${page}</div>${dots}</div>`;
    }
    if (el.tag === 'file-picker') {
      const labelText = bound(el, 'label', scope);
      const kind = bound(el, 'kind', scope) ?? 'image';
      const placeholder = bound(el, 'placeholder', scope)
        ?? (kind === 'file' ? 'Choose a file' : 'Choose a photo');
      const labelChildren = textOf(el, scope);
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<div class="picker-box"><span class="picker-value placeholder">${escapeHtml(labelChildren || placeholder)}</span>${iconSvg(kind === 'file' ? 'edit' : 'plus', 24, 'textMuted')}</div>` +
        `</div>`;
    }
    if (el.tag === 'timeline') {
      const itemEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'timeline-item',
      );
      const items = itemEls.map((item, i) => {
        const itemTitle = bound(item, 'title', scope) ?? '';
        const itemTime = bound(item, 'time', scope) ?? '';
        const last = i === itemEls.length - 1;
        return `<div class="timeline-item"><div class="timeline-rail"><span class="timeline-dot"></span>${last ? '' : '<span class="timeline-line"></span>'}</div>` +
          `<div class="timeline-body"><div class="timeline-head">${itemTitle ? `<span class="timeline-title">${escapeHtml(itemTitle)}</span>` : '<span style="flex:1"></span>'}${itemTime ? `<span class="timeline-time">${escapeHtml(itemTime)}</span>` : ''}</div>${renderNodes(item.children, scope)}</div></div>`;
      }).join('');
      return `<div class="timeline">${items}</div>`;
    }
    if (el.tag === 'calendar') {
      const selected = parseDateTimeValue(rawBound(el, 'value', scope));
      const now = new Date();
      const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
      const shown = selected ?? today;
      const firstWeekday = new Date(shown.year, shown.month - 1, 1).getDay();
      const count = daysInMonth(shown.year, shown.month);
      const week = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
        .map((d) => `<span class="calendar-week-cell">${d}</span>`).join('');
      const cells: string[] = [];
      for (let i = 0; i < firstWeekday; i++) cells.push('<span class="calendar-cell"></span>');
      for (let day = 1; day <= count; day++) {
        const sel = !!selected && selected.year === shown.year && selected.month === shown.month && selected.day === day;
        const isToday = today.year === shown.year && today.month === shown.month && today.day === day;
        cells.push(sel
          ? `<span class="calendar-cell"><span class="calendar-day selected">${day}</span></span>`
          : `<span class="calendar-cell"><span class="calendar-day${isToday ? ' today' : ''}">${day}</span></span>`);
      }
      return `<div class="calendar"><div class="calendar-head">` +
        `<span class="icon-btn">${iconSvg('chevron-left', 24, 'text')}</span>` +
        `<span class="calendar-title calendar-title-pill">${MONTH_SHORT[shown.month - 1]} ${shown.year} ${iconSvg('chevron-down', 16, 'primary')}</span>` +
        `<span class="icon-btn">${iconSvg('chevron-right', 24, 'text')}</span></div>` +
        `<div class="calendar-week">${week}</div>` +
        `<div class="calendar-grid">${cells.join('')}</div></div>`;
    }
    if (el.tag === 'avatar-group') {
      const avatarEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'avatar',
      );
      const maxRaw = numOf(el, 'max', scope, NaN);
      const limit = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : avatarEls.length;
      const shownEls = avatarEls.slice(0, limit);
      const overflow = avatarEls.length - shownEls.length;
      const faces = shownEls.map((a, i) =>
        `<span class="avatar-ring${i > 0 ? ' overlap' : ''}">${renderCore(a, scope)}</span>`).join('');
      const more = overflow > 0
        ? `<span class="avatar-ring overlap"><span class="avatar-overflow">+${overflow}</span></span>` : '';
      return `<div class="avatar-group">${faces}${more}</div>`;
    }
    if (el.tag === 'chart') {
      const typeRaw = bound(el, 'type', scope) ?? 'bar';
      const kind = typeRaw === 'line' || typeRaw === 'pie' ? typeRaw : 'bar';
      const dataVal = (() => {
        const b = el.propBindings.find((x) => x.name === 'data');
        if (!b) return undefined;
        const v = evalSafe(b.expression, scope, currentRefs);
        return v === UNSET ? undefined : v;
      })();
      const w = numOf(el, 'width', scope, 320);
      const h = numOf(el, 'height', scope, 160);
      const model = chartModel(kind, dataVal, w > 0 ? w : 320, h > 0 ? h : 160, COLOR_SWATCHES, 'var(--role-text-muted)');
      const shapes = model.shapes.map((s) => {
        if (s.kind === 'rect') return `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="${escapeHtml(s.fill)}"/>`;
        if (s.kind === 'path') return `<path d="${escapeHtml(s.d)}" fill="${escapeHtml(s.fill ?? 'none')}"${s.stroke ? ` stroke="${escapeHtml(s.stroke)}" stroke-width="${s.strokeWidth}"` : ''}/>`;
        if (s.kind === 'circle') return `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" fill="${escapeHtml(s.fill)}"/>`;
        return `<text x="${s.x}" y="${s.y}" fill="${escapeHtml(s.fill)}" font-size="${s.size}"${s.anchor === 'middle' ? ' text-anchor="middle"' : ''}>${escapeHtml(s.text)}</text>`;
      }).join('');
      return `<div class="chart"><svg width="${model.width}" height="${model.height}" viewBox="0 0 ${model.width} ${model.height}">${shapes}</svg></div>`;
    }
    if (el.tag === 'editor') {
      const labelText = bound(el, 'label', scope);
      const value = String(rawBound(el, 'value', scope) ?? '');
      const chipsHtml = ['Title', 'Heading', 'Body', 'Quote', 'Checklist', 'List']
        .map((c) => `<span class="editor-chip">${c}</span>`).join('');
      const toolsHtml = `<span class="editor-tool">Aa</span>`
        + `<span class="editor-tool"><span class="ed-b">B</span></span>`
        + `<span class="editor-tool"><span class="ed-i">I</span></span>`
        + `<span class="editor-tool"><span class="ed-u">U</span></span>`
        + `<span class="editor-tool"><span class="ed-s">S</span></span>`
        + `<span class="editor-tool">☑</span><span class="editor-tool">•</span>`
        + `<span class="editor-tool">1.</span><span class="editor-tool">⠿</span>`;
      const marks: [string, string][] = [['**', 'strong'], ['~~', 's'], ['++', 'u'], ['*', 'em']];
      const runsHtml = (t2: string): string => {
        let out = '';
        let plain = '';
        let i = 0;
        const flush = () => {
          out += escapeHtml(plain);
          plain = '';
        };
        while (i < t2.length) {
          const hit = marks.find(([mk]) => t2.startsWith(mk, i));
          if (hit) {
            const close = t2.indexOf(hit[0], i + hit[0].length);
            if (close > i + hit[0].length) {
              flush();
              out += `<${hit[1]}>${escapeHtml(t2.slice(i + hit[0].length, close))}</${hit[1]}>`;
              i = close + hit[0].length;
              continue;
            }
          }
          plain += t2[i];
          i += 1;
        }
        flush();
        return out;
      };
      let numRun = 0;
      const blocksHtml = value.split('\n').map((line) => {
        let kind = 'body';
        let txt = line;
        let done = false;
        if (line.startsWith('## ')) { kind = 'heading'; txt = line.slice(3); }
        else if (line.startsWith('# ')) { kind = 'title'; txt = line.slice(2); }
        else if (line.startsWith('> ')) { kind = 'quote'; txt = line.slice(2); }
        else if (line.startsWith('- [ ] ')) { kind = 'check'; txt = line.slice(6); }
        else if (line.startsWith('- [x] ') || line.startsWith('- [X] ')) { kind = 'check'; txt = line.slice(6); done = true; }
        else if (line.startsWith('- ')) { kind = 'bullet'; txt = line.slice(2); }
        else {
          const m = /^\d+\. /.exec(line);
          if (m) { kind = 'number'; txt = line.slice(m[0].length); }
        }
        if (kind === 'number') numRun += 1;
        else numRun = 0;
        const kindClass = kind === 'title' ? ' ed-title' : kind === 'heading' ? ' ed-heading' : kind === 'quote' ? ' ed-quote' : '';
        const gutter = kind === 'check' ? `<span class="ed-ring${done ? ' done' : ''}">${done ? '✓' : ''}</span>`
          : kind === 'bullet' ? `<span class="ed-gutter">•</span>`
          : kind === 'number' ? `<span class="ed-gutter">${numRun}.</span>`
          : kind === 'quote' ? `<span class="ed-quote-bar"></span>` : '';
        const bodyHtml = txt === '' ? '&nbsp;' : runsHtml(txt);
        return `<div class="ed-block${kindClass}">${gutter}<span class="ed-text${kind === 'check' && done ? ' ed-done' : ''}">${bodyHtml}</span></div>`;
      }).join('');
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<div class="editor-frame"><div class="editor-head"><div class="editor-chips">${chipsHtml}</div>` +
        `<div class="editor-tools">${toolsHtml}</div></div>` +
        `<div class="editor-blocks">${blocksHtml}</div></div>` +
        `</div>`;
    }
    if (el.tag === 'lightbox') {
      const open = rawBound(el, 'open', scope);
      if (open !== undefined && !truthy(open)) return '';
      const src = bound(el, 'src', scope) ?? '';
      return `<div class="overlay"><div class="overlay-backdrop dark"></div>` +
        `<img class="lightbox-image" src="${escapeHtml(src)}" alt="">` +
        `<span class="lightbox-close">${iconSvg('close', 24, 'text')}</span>` +
        (el.children.length ? `<div class="lightbox-caption">${renderNodes(el.children, scope)}</div>` : '') +
        `</div>`;
    }
    if (el.tag === 'color-picker') {
      const labelText = bound(el, 'label', scope);
      const current = String(rawBound(el, 'value', scope) ?? '');
      const placeholder = bound(el, 'placeholder', scope) ?? 'Pick a colour';
      return `<div class="field">` +
        (labelText ? `<span class="field-label">${escapeHtml(labelText)}</span>` : '') +
        `<div class="picker-box"><span class="color-chip"${current ? ` style="background:${escapeHtml(current)}"` : ''}></span>` +
        `<span class="picker-value${current ? '' : ' placeholder'}">${escapeHtml(current || placeholder)}</span>` +
        `<span class="select-chevron">${iconSvg('chevron-right', 24, 'textMuted')}</span></div>` +
        `</div>`;
    }
    if (el.tag === 'breadcrumbs') {
      const crumbEls = el.children.filter(
        (n): n is ElementNode => n.type === 'element' && n.tag === 'crumb',
      );
      const crumbs = crumbEls.map((crumb, i) => {
        const label = textOf(crumb, scope);
        const last = i === crumbEls.length - 1;
        return `${i > 0 ? `<span class="crumb-sep">${iconSvg('chevron-right', 20, 'textMuted')}</span>` : ''}` +
          (last
            ? `<span class="crumb current">${escapeHtml(label)}</span>`
            : `<span class="crumb">${escapeHtml(label)}</span>`);
      }).join('');
      return `<nav class="breadcrumbs">${crumbs}</nav>`;
    }
    const arrayNameAttr = el.attrs['formArrayName'];
    const innerScope = arrayNameAttr !== undefined && scope['__formGroup']
      ? { ...scope, __formArray: (scope['__formGroup'] as FormGroup).get(arrayNameAttr) }
      : scope;
    const isScreenEl = el.tag === 'screen';
    const nestedScreen = isScreenEl && screenDepth > 0;
    if (isScreenEl) screenDepth++;
    const inner = renderNodes(el.children, innerScope);
    if (isScreenEl) screenDepth--;
    const title = bound(el, 'title', scope) ?? '';
    const dirStyle = directiveStyleAttr(el, scope);
    // Gradient text (1.2.0): the text-gradient flag on a text
    // element paints its letters with the gradient in the app
    // (RgText through a masked view); the preview paints the same
    // stops with a CSS gradient clipped to the text. Static stops
    // only, like the <gradient> case below: a bound stop falls
    // back to the theme stop.
    let textStyle = dirStyle;
    if (['h1', 'h2', 'h3', 'p', 'span', 'label'].includes(el.tag)
      && (el.booleanAttrs.includes('text-gradient') || el.attrs['text-gradient'] !== undefined
        || el.propBindings.some((b) => b.name === 'text-gradient' || b.name === 'textGradient'))) {
      const gstop = (v: string | undefined, fallback: string): string =>
        v === undefined ? fallback : v.startsWith('#') ? v : `var(--role-${kebabRole(v)})`;
      const decl = `background: linear-gradient(115deg, ${gstop(el.attrs['from'], t.colors.gradientFrom)}, ${gstop(el.attrs['via'], t.colors.gradientVia)} 52%, ${gstop(el.attrs['to'], t.colors.gradientTo)}); -webkit-background-clip: text; background-clip: text; color: transparent;`;
      textStyle = dirStyle ? dirStyle.replace('style="', `style="${decl} `) : ` style="${decl}"`;
    }
    switch (el.tag) {
      case 'screen': {
        // A screen inside a screen renders embedded (2026-11-27):
        // a flat themed region, no second phone frame, matching
        // the runtime's embedded screen.
        if (nestedScreen) return `<div class="screen-embedded">${inner}</div>`;
        // Stage 15: a bound refreshing flag paints the pull to
        // refresh spinner row, the native spinner's stand-in.
        const refreshing = truthy(rawBound(el, 'refreshing', scope));
        const spin = refreshing
          ? `<div class="refresh-row"><span class="spinner"><svg width="24" height="24" viewBox="0 0 24 24"><path d="${SPINNER_ARC_PATH}" stroke="var(--role-primary)" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg></span></div>`
          : '';
        return `<div class="screen">${spin}${inner}</div>`;
      }
      case 'appbar': {
        const search = bound(el, 'search', scope);
        const avatar = bound(el, 'avatar', scope);
        // Gradient shell round (2026-11-17): tone="gradient" paints
        // the brand gradient band and lightens the icons, `pin`
        // marks the bar pinned (the preview paints it sticky), back
        // and actionIcon take the two slots, and projected children
        // render under the title row in an appbar-children block.
        const gradientBar = el.attrs['tone'] === 'gradient';
        const barCls = 'appbar' + (gradientBar ? ' gradient' : '')
          + (el.attrs['tone'] === 'plain' ? ' plain' : '')
          + (el.attrs['tone'] === 'tint' ? ' tint' : '')
          + (el.booleanAttrs.includes('pin') ? ' pin' : '')
          + (inner ? ' has-children' : '');
        const iconRole = gradientBar ? 'onPrimary' : 'textMuted';
        const leftIcon = el.booleanAttrs.includes('back')
          ? iconSvg('chevron-left', 24, iconRole)
          : el.booleanAttrs.includes('menu') ? iconSvg('menu', 24, iconRole) : '';
        const actionIcon = bound(el, 'actionIcon', scope);
        const actionIcon2 = bound(el, 'actionIcon2', scope);
        const actionNode = actionIcon
          ? `<span class="appbar-action">${iconSvg(actionIcon, 24, gradientBar ? 'onPrimary' : 'primary')}</span>` : '';
        const action2Node = actionIcon2
          ? `<span class="appbar-action">${iconSvg(actionIcon2, 24, gradientBar ? 'onPrimary' : 'primary')}</span>` : '';
        const rightNode = (actionNode || action2Node)
          ? `<span class="appbar-actions">${actionNode}${action2Node}</span>`
          : avatar ? `<span class="avatar">${escapeHtml(String(avatar).charAt(0))}</span>` : '';
        const progRaw = rawBound(el, 'progress', scope);
        const progHtml = typeof progRaw === 'number'
          ? `<div class="appbar-progress"><div style="width:${Math.min(100, Math.max(0, progRaw))}%"></div></div>` : '';
        const centered = el.attrs['titleAlign'] === 'center';
        const midNode = search
          ? `<span class="search${centered ? ' center' : ''}">${escapeHtml(search)}</span>`
          : `<span class="appbar-title${centered ? ' center' : ''}">${escapeHtml(title)}</span>`;
        const zones = centered
          ? `<span class="appbar-side">${leftIcon}</span>${midNode}<span class="appbar-side end">${rightNode}</span>`
          : `${leftIcon}${midNode}${rightNode}`;
        const rowHtml = inner ? `<div class="appbar-row">${zones}</div>` : zones;
        // Empty title row (Gmail light round, 2026-11-17): a bar
        // whose whole face is a child renders no title row, like
        // RgAppbar, so no empty band sits above the child.
        const hasRow = !!(title || search || leftIcon || rightNode);
        if (!hasRow && inner) return `<header class="${barCls}">${inner}</header>` + progHtml;
        return `<header class="${barCls}">${rowHtml}${inner ? `<div class="appbar-children">${inner}</div>` : ''}</header>` + progHtml;
      }

      case 'h1': return `<h1 class="display"${textStyle}>${inner}</h1>`;
      case 'h2': return `<h2 class="heading"${textStyle}>${inner}</h2>`;
      case 'h3': return `<h3 class="title"${textStyle}>${inner}</h3>`;
      case 'p': return `<p class="body"${textStyle}>${inner}</p>`;
      case 'code': return `<pre class="code"${dirStyle}>${inner}</pre>`;
      case 'label': return `<span class="label"${textStyle}>${inner}</span>`;
      case 'span': {
        const cls = el.attrs['class'];
        return cls ? `<span class="${escapeHtml(cls)}"${textStyle}>${inner}</span>` : `<span${textStyle}>${inner}</span>`;
      }
      case 'card': return `<section class="card"${dirStyle}>${inner}</section>`;
      case 'gradient': {
        // Custom stops (the dawn wash round): from, via and to as
        // hex colours or colour role names paint the same gradient
        // RgGradient draws in the app; an absent stop falls back to
        // the theme stop, stop by stop.
        const stopCss = (v: string | undefined, fallback: string): string =>
          v === undefined ? fallback : v.startsWith('#') ? v : `var(--role-${kebabRole(v)})`;
        const from = el.attrs['from'], via = el.attrs['via'], to = el.attrs['to'];
        const bg = `background: linear-gradient(115deg, ${stopCss(from, t.colors.gradientFrom)}, ${stopCss(via, t.colors.gradientVia)} 52%, ${stopCss(to, t.colors.gradientTo)});`;
        if (el.booleanAttrs.includes('bleed') && screenDepth > 0) {
          // Full bleed (full-bleed round, 2026-12-03): the fill
          // leaves the surface and covers the whole screen (the
          // .screen box is position:relative), and the children
          // render in a plain container floating on the wash.
          // Outside a screen the gradient keeps its surface, the
          // same fallback the app makes.
          return `<div class="gradient-bleed-fill" style="${bg}"></div><div class="gradient-bleed"${dirStyle}>${inner}</div>`;
        }
        if (from === undefined && via === undefined && to === undefined) {
          return `<div class="gradient"${dirStyle}>${inner}</div>`;
        }
        const styleAttr = dirStyle ? dirStyle.replace('style="', `style="${bg} `) : ` style="${bg}"`;
        return `<div class="gradient"${styleAttr}>${inner}</div>`;
      }
      case 'sheet': {
        const open = rawBound(el, 'open', scope);
        if (open !== undefined && !truthy(open)) return '';
        return `<div class="overlay"><div class="overlay-backdrop"></div><section class="sheet"><div class="sheet-handle"></div>${inner}</section></div>`;
      }
      case 'dialog': {
        const open = rawBound(el, 'open', scope);
        if (open !== undefined && !truthy(open)) return '';
        return `<div class="overlay overlay-center"><div class="overlay-backdrop"></div><section class="dialog">${title ? `<div class="dialog-title">${escapeHtml(title)}</div>` : ''}${inner}</section></div>`;
      }
      case 'actions': return `<div class="actions">${inner}</div>`;
      case 'menu': {
        const open = rawBound(el, 'open', scope);
        if (open !== undefined && !truthy(open)) return '';
        return `<div class="overlay overlay-top"><div class="overlay-backdrop"></div><section class="menu">${inner}</section></div>`;
      }
      case 'menu-item': {
        const iconName = el.attrs['icon'];
        const icon = iconName ? iconSvg(iconName, 24, 'textMuted') : '';
        return `<div class="menu-item">${icon}<span>${inner}</span></div>`;
      }
      case 'drawer': {
        const open = rawBound(el, 'open', scope);
        if (open !== undefined && !truthy(open)) return '';
        return `<div class="overlay overlay-left"><div class="overlay-backdrop"></div><section class="drawer">${inner}</section></div>`;
      }
      case 'divider': return `<div class="divider"></div>`;
      case 'grid-list': {
        const colsRaw = Number(el.attrs['cols']);
        const cols = Number.isFinite(colsRaw) && colsRaw > 0 ? Math.floor(colsRaw) : 2;
        // Stage 15: masonry is CSS columns in the preview, the
        // natural equivalent of the app's column stacks.
        if (el.attrs['mode'] === 'masonry') {
          return `<div class="grid-list masonry" style="column-count: ${cols}">${inner}</div>`;
        }
        return `<div class="grid-list" style="grid-template-columns: repeat(${cols}, 1fr)">${inner}</div>`;
      }
      case 'grid-tile': return `<div class="grid-tile">${inner}</div>`;
      case 'tree': return `<div class="tree">${inner}</div>`;
      case 'step': return '';
      // Stage 15 declarations paint through their parents, never alone.
      case 'nav-item': return '';
      case 'row-action': return '';
      case 'crumb': return '';
      case 'skeleton': {
        const shape = el.attrs['shape'] ?? 'line';
        const wRaw = Number(el.attrs['width']);
        const hRaw = Number(el.attrs['height']);
        const sRaw = Number(el.attrs['size']);
        const w = Number.isFinite(wRaw) && wRaw > 0 ? `${wRaw}px` : '100%';
        if (shape === 'circle') {
          const d = Number.isFinite(sRaw) && sRaw > 0 ? sRaw : 40;
          return `<div class="skeleton circle" style="width:${d}px;height:${d}px"></div>`;
        }
        if (shape === 'block') {
          const h = Number.isFinite(hRaw) && hRaw > 0 ? `${hRaw}px` : '96px';
          return `<div class="skeleton block" style="width:${w};height:${h}"></div>`;
        }
        const h = Number.isFinite(hRaw) && hRaw > 0 ? `${hRaw}px` : '14px';
        return `<div class="skeleton line" style="width:${w};height:${h}"></div>`;
      }
      case 'image': {
        const src = bound(el, 'src', scope) ?? '';
        const wRaw = Number(el.attrs['width']);
        const hRaw = Number(el.attrs['height']);
        const fit = el.attrs['resize'] === 'contain' ? 'contain' : el.attrs['resize'] === 'stretch' ? 'fill' : 'cover';
        const w = Number.isFinite(wRaw) && wRaw > 0 ? `${wRaw}px` : '100%';
        const h = Number.isFinite(hRaw) && hRaw > 0 ? `${hRaw}px` : '160px';
        return `<img class="rg-image" src="${escapeHtml(src)}" alt="" style="width:${w};height:${h};object-fit:${fit}">`;
      }
      case 'avatar': {
        const src = bound(el, 'src', scope);
        const sizeRaw = Number(el.attrs['size']);
        const d = Number.isFinite(sizeRaw) && sizeRaw > 0 ? sizeRaw : 40;
        if (src) {
          return `<img class="avatar-img" src="${escapeHtml(src)}" alt="" style="width:${d}px;height:${d}px">`;
        }
        const words = (bound(el, 'text', scope) ?? '').trim().split(/\s+/).filter(Boolean);
        const initials = !words.length ? ''
          : words.length === 1 ? words[0].charAt(0).toUpperCase()
          : (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
        return `<span class="avatar-face" style="width:${d}px;height:${d}px;font-size:${Math.round(d * 0.4)}px">${escapeHtml(initials)}</span>`;
      }
      case 'empty-state': {
        const iconName = el.attrs['icon'];
        const esTitle = bound(el, 'title', scope) ?? '';
        const esText = bound(el, 'text', scope) ?? '';
        return `<div class="empty-state">` +
          (iconName ? `<span class="empty-icon">${iconSvg(iconName, 28, 'textMuted')}</span>` : '') +
          (esTitle ? `<div class="empty-title">${escapeHtml(esTitle)}</div>` : '') +
          (esText ? `<div class="empty-text">${escapeHtml(esText)}</div>` : '') +
          `${inner}</div>`;
      }
      case 'button': {
        const dis = el.propBindings.find((b) => b.name === 'disabled');
        const disabled = dis ? evalSafe(dis.expression, scope) === true : false;
        const colorCls = ['secondary', 'danger', 'warning', 'success', 'neutral'].indexOf(el.attrs['color']) >= 0 ? ' btn-' + el.attrs['color'] : '';
        const cls = (el.attrs['variant'] === 'text' ? 'btn btn-text' : 'btn') + colorCls;
        const tip = bound(el, 'tooltip', scope);
        return `<button class="${cls}" ${disabled ? 'disabled' : ''}${tip ? ` title="${escapeHtml(tip)}"` : ''}>${inner}${badgeHtml(el, scope)}</button>`;
      }
      case 'slider': {
        const min = numOf(el, 'min', scope, 0);
        const max = numOf(el, 'max', scope, 100);
        let step = numOf(el, 'step', scope, 1);
        if (!(step > 0)) step = 1;
        const valRaw = rawBound(el, 'value', scope);
        const val = typeof valRaw === 'number' ? valRaw : min;
        const frac = max > min ? Math.min(1, Math.max(0, (val - min) / (max - min))) : 0;
        const steps = Math.round((max - min) / step);
        const ticks = steps > 0 && steps <= 20
          ? Array.from({ length: steps + 1 }, (_, i) =>
            `<span class="slider-tick" style="left:${(i / steps) * 100}%"></span>`).join('')
          : '';
        return `<div class="slider"><div class="slider-track"><div class="slider-fill" style="width:${frac * 100}%"></div><div class="slider-thumb" style="left:${frac * 100}%"></div></div><div class="slider-ticks">${ticks}</div></div>`;
      }
      case 'progress-bar': {
        const mode = bound(el, 'mode', scope);
        let pct = 40;
        if (mode !== 'indeterminate') {
          const n = numOf(el, 'value', scope, NaN);
          pct = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
        }
        return `<div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>`;
      }
      case 'spinner': {
        const size = iconSizeOf(el, scope);
        const color = bound(el, 'color', scope);
        const stroke = color
          ? (/^[a-zA-Z]+$/.test(color) ? `var(--role-${kebabRole(color)})` : color)
          : 'var(--role-primary)';
        return `<span class="spinner"><svg width="${size}" height="${size}" viewBox="0 0 24 24"><path d="${SPINNER_ARC_PATH}" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg></span>`;
      }
      case 'chips': return `<div class="chips">${inner}</div>`;
      case 'chip': {
        const iconName = el.attrs['icon'];
        const icon = iconName ? iconSvg(iconName, 20, 'textMuted') : '';
        const removable = el.booleanAttrs.includes('removable');
        return `<span class="chip">${icon}<span class="chip-label">${inner}</span>${removable ? `<span class="chip-remove">${iconSvg('close', 20, 'textMuted')}</span>` : ''}</span>`;
      }
      case 'tab': return '';
      case 'column': return '';
      case 'switch': {
        const checked = truthy(rawBound(el, 'checked', scope));
        const disabled = truthy(rawBound(el, 'disabled', scope));
        const success = el.attrs['color'] === 'success' ? ' success' : '';
        return `<button type="button" class="switch${checked ? ' on' : ''}${success}" ${disabled ? 'disabled' : ''}><span class="switch-track"><span class="switch-knob"></span></span><span class="control-label">${inner}</span></button>`;
      }
      case 'checkbox': {
        const checked = truthy(rawBound(el, 'checked', scope));
        const disabled = truthy(rawBound(el, 'disabled', scope));
        return `<button type="button" class="checkbox${checked ? ' on' : ''}" ${disabled ? 'disabled' : ''}><span class="checkbox-box">${checked ? iconSvg('check', 20, 'onPrimary') : ''}</span><span class="control-label">${inner}</span></button>`;
      }
      case 'switcher': {
        const current = rawBound(el, 'value', scope);
        const disabled = truthy(rawBound(el, 'disabled', scope));
        const options = el.children
          .filter((n): n is ElementNode => n.type === 'element' && n.tag === 'option')
          .map((option) => {
            const value = rawBound(option, 'value', scope);
            const selected = String(value ?? '') === String(current ?? '');
            return `<button type="button" class="switcher-option${selected ? ' selected' : ''}" ${disabled ? 'disabled' : ''}>${renderNodes(option.children, scope)}</button>`;
          })
          .join('');
        return `<div class="switcher">${options}</div>`;
      }
      case 'radio-group': {
        const current = rawBound(el, 'value', scope);
        const disabled = truthy(rawBound(el, 'disabled', scope));
        const options = el.children
          .filter((n): n is ElementNode => n.type === 'element' && n.tag === 'radio')
          .map((option) => {
            const value = rawBound(option, 'value', scope);
            const selected = String(value ?? '') === String(current ?? '');
            return `<button type="button" class="radio-option${selected ? ' selected' : ''}" ${disabled ? 'disabled' : ''}><span class="radio-circle">${selected ? '<span class="radio-dot"></span>' : ''}</span><span class="control-label">${renderNodes(option.children, scope)}</span></button>`;
          })
          .join('');
        return `<div class="radio-group">${options}</div>`;
      }
      case 'list': {
        const refreshing = truthy(rawBound(el, 'refreshing', scope));
        const spin = refreshing
          ? `<div class="refresh-row"><span class="spinner"><svg width="24" height="24" viewBox="0 0 24 24"><path d="${SPINNER_ARC_PATH}" stroke="var(--role-primary)" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg></span></div>`
          : '';
        return `<div class="list">${spin}${inner}</div>`;
      }
      case 'row': {
        const titleBound = bound(el, 'title', scope);
        const rowTitle = titleBound ?? inner;
        const sub = bound(el, 'subtitle', scope) ?? '';
        const detail = bound(el, 'detail', scope) ?? '';
        const time = bound(el, 'time', scope) ?? '';
        const avatarText = bound(el, 'avatarText', scope);
        const initial = avatarText ? (/^\d+$/.test(String(avatarText)) ? String(avatarText) : String(avatarText).slice(0, 2)) : (rowTitle || '•').charAt(0);
        const rowIcon = bound(el, 'icon', scope);
        const variedPair = el.attrs['avatarTone'] === 'varied'
          ? AVATAR_TONES[[...initial].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % AVATAR_TONES.length]
          : el.attrs['avatarTone'] ? AVATAR_TONE_NAMES[el.attrs['avatarTone']] ?? null : null;
        const rowActionIcon = bound(el, 'actionIcon', scope);
        const rowTip = bound(el, 'tooltip', scope);
        const rowSel = el.booleanAttrs.includes('selected') || truthy(rawBound(el, 'selected', scope));
        const avStyleParts: string[] = [];
        if (variedPair) avStyleParts.push(`background:${variedPair.bg}`, `color:${variedPair.fg}`);
        if (initial.length > 2) avStyleParts.push('font-size:11px');
        const avStyle = avStyleParts.length ? ` style="${avStyleParts.join(';')}"` : '';
        const rowHtml = `<div class="row${rowSel ? ' selected' : ''}"${rowTip ? ` title="${escapeHtml(rowTip)}"` : ''}>${rowIcon ? iconSvg(rowIcon, 22, 'textMuted') : el.booleanAttrs.includes('avatar') ? `<span class="avatar-lg"${avStyle}>${escapeHtml(initial)}</span>` : ''}` +
          `<span class="row-main"><span class="row-title">${escapeHtml(rowTitle)}</span>` +
          (sub ? `<span class="row-sub">${escapeHtml(sub)}</span>` : '') +
          (detail ? `<span class="row-detail">${escapeHtml(detail)}</span>` : '') +
          // Row children render inside the main cell, like RgRow and the
          // page runtime do (e.g. an unread dot <span *ngIf="m.unread">),
          // unless the children already served as the title fallback.
          (titleBound !== undefined ? inner : '') +
          `</span>${time ? `<span class="row-time">${escapeHtml(time)}</span>` : ''}${badgeHtml(el, scope)}${rowActionIcon ? `<button class="row-action">${iconSvg(rowActionIcon, 20, 'primary')}</button>` : ''}</div>`;
        // Stage 15: swipe actions paint as a tray in the DOM,
        // unrevealed; the page runtime toggles the revealed state.
        const actionEls = el.children.filter(
          (n): n is ElementNode => n.type === 'element' && n.tag === 'row-action',
        );
        if (!actionEls.length) return rowHtml;
        const tray = actionEls.map((a) => {
          const aLabel = bound(a, 'label', scope) ?? textOf(a, scope);
          const aIcon = a.attrs['icon'];
          return `<span class="swipe-action">${aIcon ? iconSvg(aIcon, 24, 'onPrimary') : ''}${aLabel ? `<span class="swipe-action-label">${escapeHtml(aLabel)}</span>` : ''}</span>`;
        }).join('');
        return `<div class="row-swipe"><div class="swipe-tray">${tray}</div>${rowHtml}</div>`;
      }
      case 'icon': {
        const name = bound(el, 'name', scope);
        if (!name) return '';
        const svg = iconSvg(name, iconSizeOf(el, scope), bound(el, 'color', scope));
        const dot = badgeHtml(el, scope);
        return dot ? `<span class="icon-badge">${svg}${dot}</span>` : svg;
      }
      case 'icon-button': {
        const name = bound(el, 'name', scope);
        if (!name) return '';
        const tip = bound(el, 'tooltip', scope);
        return `<button class="icon-btn"${tip ? ` title="${escapeHtml(tip)}"` : ''}>${iconSvg(name, iconSizeOf(el, scope), bound(el, 'color', scope))}</button>`;
      }
      case 'fab': return `<div class="fab">${inner || escapeHtml(bound(el, 'label', scope) ?? 'Compose')}</div>`;
      case 'header': return `<header class="stack"${dirStyle}>${inner}</header>`;
      case 'section': {
        const secLabel = bound(el, 'label', scope);
        const secMeta = bound(el, 'meta', scope);
        const secIcon = bound(el, 'icon', scope);
        const secDeco = secIcon
          ? `<span class="section-chip">${iconSvg(secIcon, 16, 'onPrimary')}</span>`
          : el.booleanAttrs.includes('plain') ? '' : '<span class="section-bar"></span>';
        const secHead = secLabel
          ? `<div class="section-head">${secDeco}<span class="section-title">${escapeHtml(secLabel)}</span>${secMeta ? `<span class="section-meta">${escapeHtml(secMeta)}</span>` : ''}</div>`
          : '';
        return `<section class="stack"${dirStyle}>${secHead}${inner}</section>`;
      }
      default: return `<div class="stack"${dirStyle}>${inner}</div>`;
    }
  };

  const initialHtml = renderNodes(ast.children, baseScope);
  const script = previewScript(component, ast, state, data);

  return `<!DOCTYPE html>
<html lang="en" data-theme="${declaredTheme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Rangular preview: ${escapeHtml(component.selector ?? component.className)}</title>
<style>
  * { box-sizing: border-box; }
  /* Stage 4: every colour below resolves through these variables. The
     declared theme is the default; the Light/Dark toggle in the preview
     chrome flips data-theme on <html> and the other palette takes over,
     the same token swap a generated app does with RgScreen theme. */
  :root { ${cssVars(declaredTheme)} }
  html[data-theme="light"] { ${cssVars('light')} }
  html[data-theme="dark"] { ${cssVars('dark')} }
  body { margin: 0; font-family: Roboto, system-ui, sans-serif; background: #e8eaed; display: flex; flex-direction: column; align-items: center; padding: 24px 12px; }
  .preview-chrome { width: 360px; max-width: 100%; display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; font-size: 13px; color: #444746; }
  .preview-chrome button { background: #ffffff; color: #0b57d0; border: 1px solid #dadce0; border-radius: 9999px; padding: 6px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .preview-nav-back { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 12px 16px 0; padding: 8px 12px; border: 1px dashed #b3261e; border-radius: 12px; color: #b3261e; font-size: 12px; background: #ffffff; }
  .preview-nav-back button { background: #b3261e; color: #ffffff; border: none; border-radius: 9999px; padding: 4px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
  /* The screen owns the layout grid, mirroring RgScreen: one
     horizontal margin (spacing.lg) as padding, one vertical rhythm
     (spacing.md) as the gap between stacked blocks. Blocks carry no
     horizontal margins of their own, in either renderer. */
  .screen { position: relative; width: 360px; max-width: 100%; min-height: 640px; background: var(--screen-bg); color: var(--text); border-radius: 28px; overflow: hidden; box-shadow: 0 10px 28px rgba(0,0,0,.18); padding: ${t.spacing.md}px ${t.spacing.lg}px ${t.spacing.xxl}px; display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .screen-embedded { background: var(--screen-bg); color: var(--text); border-radius: 20px; padding: ${t.spacing.md}px ${t.spacing.lg}px; display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .appbar { display: flex; align-items: center; gap: ${t.spacing.md}px; background: var(--surface-variant); border-radius: ${t.radius.full}px; padding: 10px ${t.spacing.lg}px; }
  .search { flex: 1; color: var(--text-muted); font-size: 14px; }
  .appbar-title { flex: 1; font-size: ${t.typography.title.fontSize}px; font-weight: 600; }
  /* Centered app bar title (tutorial round): fixed width side
     zones balance the bar so the title centers truly. */
  .appbar-side { width: 28px; flex: 0 0 28px; display: inline-flex; align-items: center; }
  .appbar-side.end { justify-content: flex-end; }
  .appbar-title.center, .search.center { text-align: center; }
  /* Gradient shell round (2026-11-17): the gradient app bar band,
     the pinned bar, bar children, the gradient surface, labelled
     section heads, the search pill and the row action. The preview
     paints a pinned bar sticky in its scroll frame; the app pins
     it above the scroll through the screen's header slot. Close,
     not identical, and this note is the record. */
  .appbar.gradient { background: linear-gradient(115deg, ${t.colors.gradientFrom}, ${t.colors.gradientVia} 52%, ${t.colors.gradientTo}); border-radius: 0; color: var(--on-primary); }
  .appbar.plain { background: var(--surface); border-radius: 0; box-shadow: 0 1px 4px rgba(0,0,0,.14); }
  .appbar.tint { background: linear-gradient(180deg, var(--role-wash-from), var(--role-wash-via) 55%, var(--role-wash-to)); border-radius: 0; box-shadow: none; }
  .appbar-progress { height: 3px; background: ${t.colors.border}; }
  .appbar-progress div { height: 3px; background: var(--primary); }
  .appbar-actions { display: inline-flex; align-items: center; gap: 12px; }
  .row.selected { background: ${t.colors.primaryContainer}; border-radius: ${t.radius.lg}px; }
  .appbar-children.flush { margin-top: 0; }
  .section-chip { width: 28px; height: 28px; border-radius: 50%; background: var(--primary); display: inline-flex; align-items: center; justify-content: center; flex: 0 0 28px; }
  .pill-avatar { width: 32px; height: 32px; border-radius: 50%; background: var(--primary); color: var(--on-primary); display: inline-flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 700; flex: 0 0 32px; }
  .pill-lead { display: inline-flex; cursor: pointer; }
  .appbar.pin { position: sticky; top: 0; z-index: 30; }
  .appbar.has-children { flex-direction: column; align-items: stretch; }
  .appbar-row { display: flex; align-items: center; gap: ${t.spacing.md}px; }
  .appbar-children { margin-top: ${t.spacing.sm}px; }
  .appbar-action { display: inline-flex; }
  .gradient { background: linear-gradient(115deg, ${t.colors.gradientFrom}, ${t.colors.gradientVia} 52%, ${t.colors.gradientTo}); color: var(--on-primary); --text: var(--on-primary); --text-muted: var(--on-primary); border-radius: ${t.radius.lg}px; padding: ${t.spacing.md}px; display: flex; flex-direction: column; gap: ${t.spacing.sm}px; }
  /* Full bleed (full-bleed round, 2026-12-03): the fill covers
     the whole .screen box, padding and safe strips included; the
     children float on it in a plain container. */
  .gradient-bleed-fill { position: absolute; inset: 0; }
  .gradient-bleed { position: relative; display: flex; flex-direction: column; gap: ${t.spacing.sm}px; color: var(--on-primary); --text: var(--on-primary); --text-muted: var(--on-primary); }
  .section-head { display: flex; align-items: center; gap: ${t.spacing.sm}px; }
  .section-bar { width: 4px; height: 20px; border-radius: 2px; background: linear-gradient(180deg, ${t.colors.gradientVia}, ${t.colors.gradientTo}); flex: 0 0 4px; }
  .section-title { flex: 1; font-size: ${t.typography.title.fontSize}px; font-weight: 700; }
  .section-meta { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); }
  .input-search { display: flex; align-items: center; gap: ${t.spacing.sm}px; background: var(--surface-variant); border: 1px solid var(--border); border-radius: ${t.radius.full}px; padding: 0 ${t.spacing.md}px; min-height: 48px; }
  .input-search.white { background: var(--role-surface); }
  .input-search input { flex: 1; border: none; background: transparent; font-size: ${t.typography.bodyLarge.fontSize}px; color: var(--text); padding: 10px 0; outline: none; min-width: 0; }
  .row-action { background: none; border: none; padding: 4px; cursor: pointer; display: inline-flex; align-items: center; }
  /* Code block (tutorial round): a dark editor surface and a
     monospace stack in both themes; long lines scroll sideways. */
  .code { background: var(--role-code-surface); color: var(--role-code-text); border-radius: ${t.radius.md}px; padding: ${t.spacing.md}px ${t.spacing.lg}px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: ${t.typography.body.fontSize}px; line-height: ${t.typography.body.lineHeight}px; white-space: pre; overflow-x: auto; margin: 0; }
  .avatar { width: 28px; height: 28px; border-radius: 50%; background: var(--avatar); color: var(--on-avatar); display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 600; }
  .avatar-lg { width: 40px; height: 40px; flex: 0 0 40px; border-radius: 50%; background: var(--primary); color: var(--on-primary); display: inline-flex; align-items: center; justify-content: center; font-size: 16px; font-weight: 600; }
  .icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
  .icon svg { display: block; }
  .display { font-size: ${t.typography.display.fontSize}px; line-height: ${t.typography.display.lineHeight}px; font-weight: 700; margin: 0; }
  .heading { font-size: ${t.typography.heading.fontSize}px; line-height: ${t.typography.heading.lineHeight}px; font-weight: 700; margin: 0; }
  .title { font-size: ${t.typography.title.fontSize}px; line-height: ${t.typography.title.lineHeight}px; font-weight: 600; margin: 0; }
  .body { font-size: ${t.typography.bodyLarge.fontSize}px; line-height: ${t.typography.bodyLarge.lineHeight}px; margin: 0; }
  .label { display: block; font-size: ${t.typography.label.fontSize}px; line-height: ${t.typography.label.lineHeight}px; font-weight: 600; letter-spacing: .4px; margin: 0; }
  .badge { display: inline-block; background: var(--primary-container); color: var(--on-primary-container); border-radius: ${t.radius.full}px; padding: 4px 12px; font-size: ${t.typography.caption.fontSize}px; font-weight: 700; }
  .card { background: var(--surface-variant); border: 1px solid var(--border); border-radius: ${t.radius.lg}px; padding: ${t.spacing.lg}px; margin: 0; display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .btn { display: block; margin: 0; background: linear-gradient(150deg, var(--role-primary-hi), var(--role-gradient-via) 55%, var(--role-gradient-from)); color: var(--role-on-gradient); border: none; border-radius: ${t.radius.full}px; padding: 0 ${t.spacing.xxl}px; min-height: 48px; font-size: ${t.typography.label.fontSize}px; font-weight: 600; cursor: pointer; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .35), 0 3px 8px rgba(11, 87, 208, .30); }
  .btn:active:not([disabled]) { filter: brightness(.93); }
  .btn[disabled] { cursor: default; }
  .btn[disabled]:not(.btn-text) { background: linear-gradient(150deg, var(--role-disabled-hi), var(--role-disabled-via) 55%, var(--role-disabled-deep)); color: var(--text-muted); box-shadow: none; }
  .btn-text[disabled] { opacity: .38; }
  .stack { display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .btn-text { background: transparent; color: var(--primary); text-align: left; padding: 0 ${t.spacing.sm}px; box-shadow: none; }
  .btn-secondary { background: linear-gradient(150deg, var(--role-secondary-hi), var(--role-secondary-via) 55%, var(--role-secondary-deep)); color: var(--role-secondary-label); border: 1px solid var(--role-secondary-border); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .9), 0 2px 6px rgba(11, 87, 208, .14); }
  .btn-danger { background: linear-gradient(150deg, var(--role-danger-hi), var(--role-danger-via) 55%, var(--role-danger-deep)); color: var(--role-on-gradient); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .35), 0 3px 8px rgba(217, 48, 37, .30); }
  .btn-warning { background: linear-gradient(150deg, var(--role-warning-hi), var(--role-warning-via) 55%, var(--role-warning-deep)); color: var(--role-on-gradient); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .4), 0 3px 8px rgba(242, 153, 0, .30); }
  .btn-success { background: linear-gradient(150deg, var(--role-success-hi), var(--role-success-via) 55%, var(--role-success-deep)); color: var(--role-on-gradient); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .35), 0 3px 8px rgba(52, 168, 83, .30); }
  .btn-neutral { background: linear-gradient(150deg, var(--role-neutral-hi), var(--role-neutral-via) 55%, var(--role-neutral-deep)); color: var(--role-on-gradient); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .35), 0 3px 8px rgba(95, 99, 104, .28); }
  .btn-text.btn-danger { background: transparent; color: var(--role-danger); box-shadow: none; }
  .btn-text.btn-neutral { background: transparent; color: var(--text-muted); box-shadow: none; }
  .btn-text.btn-warning { background: transparent; color: var(--role-warning-text); box-shadow: none; }
  .btn-text.btn-success { background: transparent; color: var(--role-success); box-shadow: none; }
  .btn-text.btn-secondary { background: transparent; color: var(--primary); box-shadow: none; }
  .icon-btn { align-self: flex-start; width: 48px; height: 48px; display: inline-flex; align-items: center; justify-content: flex-start; background: transparent; border: none; padding: 0; cursor: pointer; }
  .form { display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .tab-panel { display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .step-panel { display: flex; flex-direction: column; gap: ${t.spacing.md}px; }
  .field { display: flex; flex-direction: column; gap: ${t.spacing.xs}px; margin: ${t.spacing.md}px 0 0; }
  .field-label { font-size: ${t.typography.label.fontSize}px; font-weight: 600; color: var(--text-muted); }
  .field-input { font: inherit; font-size: ${t.typography.bodyLarge.fontSize}px; color: var(--text); background: var(--role-surface); border: 1px solid var(--border); border-radius: ${t.radius.sm}px; padding: 10px ${t.spacing.md}px; }
  .field-input[disabled] { opacity: .38; }
  .field-error { color: var(--role-error); font-size: ${t.typography.caption.fontSize}px; }
  .switch, .checkbox { display: flex; align-items: center; gap: ${t.spacing.md}px; margin: ${t.spacing.sm}px 0 0; padding: ${t.spacing.sm}px 0; background: transparent; border: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .switch[disabled], .checkbox[disabled], .switcher-option[disabled], .radio-option[disabled] { opacity: .38; cursor: default; }
  .switch-track { position: relative; width: 52px; height: 32px; flex: 0 0 52px; border: 2px solid var(--border); border-radius: ${t.radius.full}px; background: var(--surface-variant); transition: background-color .16s linear, border-color .16s linear; }
  .switch.on .switch-track { background: var(--primary); border-color: var(--primary); }
  .switch.on.success .switch-track { background: var(--role-success); border-color: var(--role-success); }
  .switch-knob { position: absolute; top: 2px; left: 2px; width: 24px; height: 24px; border-radius: 50%; background: var(--text-muted); transition: left .16s linear, background-color .16s linear; }
  .switch.on .switch-knob { left: 22px; background: var(--on-primary); }
  .control-label { flex: 1; font-size: ${t.typography.body.fontSize}px; }
  .checkbox-box { width: 24px; height: 24px; flex: 0 0 24px; border: 2px solid var(--text-muted); border-radius: ${t.radius.sm}px; display: inline-flex; align-items: center; justify-content: center; color: var(--on-primary); }
  .checkbox.on .checkbox-box { background: var(--primary); border-color: var(--primary); }
  .checkbox-mark { font-size: ${t.typography.bodyLarge.fontSize}px; font-weight: 700; line-height: 1; }
  .switcher { display: flex; gap: ${t.spacing.xs}px; padding: ${t.spacing.xs}px; margin: ${t.spacing.sm}px 0 0; background: var(--surface-variant); border: 1px solid var(--border); border-radius: ${t.radius.full}px; }
  .switcher-option { flex: 1; min-height: 40px; border: none; border-radius: ${t.radius.full}px; background: transparent; color: var(--text); padding: 0 ${t.spacing.md}px; font-size: ${t.typography.label.fontSize}px; cursor: pointer; }
  .switcher-option.selected { background: var(--primary-container); color: var(--on-primary-container); font-weight: 600; }
  .radio-option { display: flex; align-items: center; gap: ${t.spacing.md}px; margin: 0; padding: ${t.spacing.sm}px 0; background: transparent; border: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .radio-circle { width: 24px; height: 24px; flex: 0 0 24px; border: 2px solid var(--text-muted); border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
  .radio-option.selected .radio-circle { border-color: var(--primary); }
  .radio-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--primary); }
  .list { border-top: 1px solid var(--border); }
  .row { display: flex; gap: ${t.spacing.md}px; align-items: flex-start; padding: 11px 0; border-bottom: 1px solid var(--border); }
  .list > .row:last-child { border-bottom: none; }
  .row-main { flex: 1; display: flex; flex-direction: column; }
  .row-title { font-weight: 600; font-size: 14px; }
  .row-sub { font-size: 13px; }
  .row-detail { font-size: 12.5px; color: var(--text-muted); }
  .row-time { font-size: 11px; color: var(--text-muted); }
  .fab { display: inline-block; align-self: flex-end; margin: 0; background: var(--primary-container); color: var(--on-primary-container); border-radius: ${t.radius.lg}px; padding: 13px 18px; font-size: 14px; font-weight: 600; box-shadow: 0 3px 8px rgba(0,0,0,.25); }
  .overlay { position: absolute; inset: 0; z-index: 10; display: flex; align-items: flex-end; }
  .overlay-center { align-items: center; justify-content: center; padding: 0 ${t.spacing.lg}px; }
  .overlay-backdrop { position: absolute; inset: 0; background: var(--role-scrim); opacity: .32; }
  .sheet { display: flex; flex-direction: column; gap: ${t.spacing.md}px; position: relative; width: 100%; background: var(--role-surface); border-radius: ${t.radius.xl}px ${t.radius.xl}px 0 0; padding: ${t.spacing.sm}px ${t.spacing.lg}px ${t.spacing.xxl}px; box-shadow: 0 -4px 18px rgba(0,0,0,.18); animation: sheet-up .22s linear; max-height: 88%; overflow-y: auto; }
  .sheet .btn, .dialog .btn { width: 100%; }
  .sheet-handle { width: 36px; height: 4px; border-radius: ${t.radius.full}px; background: var(--border); margin: 0 auto ${t.spacing.md}px; }
  @keyframes sheet-up { from { transform: translateY(24px); } to { transform: translateY(0); } }
  .dialog { display: flex; flex-direction: column; gap: ${t.spacing.md}px; position: relative; width: 100%; background: var(--role-surface); border-radius: ${t.radius.xl}px; padding: ${t.spacing.xl}px; box-shadow: 0 10px 28px rgba(0,0,0,.25); animation: dialog-in .15s linear; }
  .dialog-title { font-size: ${t.typography.title.fontSize}px; line-height: ${t.typography.title.lineHeight}px; font-weight: 600; margin-bottom: ${t.spacing.md}px; }
  @keyframes dialog-in { from { opacity: 0; transform: scale(.96); } to { opacity: 1; transform: scale(1); } }
  .actions { display: flex; justify-content: flex-end; align-items: center; gap: ${t.spacing.sm}px; margin-top: ${t.spacing.lg}px; }
  .actions .btn { margin: 0; }
  .picker-box { display: flex; align-items: center; gap: ${t.spacing.md}px; background: var(--role-surface); border: 1px solid var(--border); border-radius: ${t.radius.sm}px; padding: 10px ${t.spacing.md}px; cursor: pointer; }
  .picker-value { flex: 1; font-size: ${t.typography.bodyLarge.fontSize}px; color: var(--text); }
  .picker-head { display: flex; align-items: center; justify-content: space-between; min-height: 32px; margin-bottom: ${t.spacing.sm}px; }
  .picker-head-btn { border: none; background: transparent; color: var(--primary); font: inherit; font-size: ${t.typography.bodyLarge.fontSize}px; padding: ${t.spacing.xs}px 0; cursor: pointer; }
  .picker-head-done { font-weight: 600; }
  .picker-head-title { font-size: ${t.typography.label.fontSize}px; font-weight: 600; }
  .wheels { display: flex; gap: ${t.spacing.xs}px; position: relative; }
  .wheels::before, .wheels::after { content: ''; position: absolute; left: 0; right: 0; height: 1px; background: var(--text-muted); opacity: .4; z-index: 2; pointer-events: none; }
  .wheels::before { top: 80px; }
  .wheels::after { top: 120px; }
  .wheel { flex: 1; max-height: 200px; overflow-y: auto; padding: 80px 0; box-sizing: border-box; }
  .wheel.wide { flex: 1.6; }
  .wheel-value { display: block; width: 100%; height: 40px; border: none; background: transparent; color: var(--text-muted); font: inherit; font-size: ${t.typography.title.fontSize}px; white-space: nowrap; cursor: pointer; }
  .wheel-value.selected { color: var(--text); font-weight: 600; }
  /* Data display (Stage 11). The badge dot is deliberately its own
     class: .badge above is the older showcase pill. */
  .btn, .row { position: relative; }
  .badge-dot { position: absolute; top: -6px; right: -6px; min-width: 18px; height: 18px; border-radius: ${t.radius.full}px; background: var(--role-error); color: var(--role-on-error); font-size: ${t.typography.caption.fontSize}px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; padding: 0 4px; z-index: 2; }
  .row .badge-dot { top: 6px; right: 0; }
  .icon-badge { position: relative; display: inline-flex; }
  .icon-badge .badge-dot { top: -4px; right: -4px; }
  .tab-headers { display: flex; border-bottom: 1px solid var(--border); margin: 0; }
  .tab-header { flex: 1; min-height: 48px; display: flex; align-items: center; justify-content: center; position: relative; padding: 0 ${t.spacing.sm}px; cursor: pointer; }
  .tab-label { font-size: ${t.typography.label.fontSize}px; color: var(--text-muted); }
  .tab-header.selected .tab-label { color: var(--primary); font-weight: 600; }
  .tab-indicator { position: absolute; left: ${t.spacing.md}px; right: ${t.spacing.md}px; bottom: 0; height: 3px; background: var(--primary); border-radius: ${t.radius.sm}px ${t.radius.sm}px 0 0; }
  .panel { border-bottom: 1px solid var(--border); }
  .panel-header { display: flex; align-items: center; gap: ${t.spacing.md}px; min-height: 48px; padding: ${t.spacing.sm}px 0; cursor: pointer; }
  .panel-titles { flex: 1; }
  .panel-title { font-size: ${t.typography.body.fontSize}px; font-weight: 600; color: var(--text); }
  .panel-subtitle { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); }
  .panel-chevron { display: inline-flex; transform: rotate(90deg); }
  .panel-chevron.open { transform: rotate(-90deg); }
  .panel-body { display: flex; flex-direction: column; gap: ${t.spacing.md}px; padding: 0 0 ${t.spacing.lg}px; }
  .table { margin: 0; }
  .table-row { display: flex; gap: ${t.spacing.md}px; padding: 11px 0; border-bottom: 1px solid var(--border); }
  .table-cell { flex: 1; font-size: ${t.typography.body.fontSize}px; color: var(--text); }
  .table-cell.head { font-size: ${t.typography.label.fontSize}px; font-weight: 600; color: var(--text-muted); }
  .table-empty { font-size: ${t.typography.body.fontSize}px; color: var(--text-muted); padding: 11px 0; }
  .slider { margin: 0; padding: ${t.spacing.md}px 0; }
  .slider-track { position: relative; height: 4px; border-radius: ${t.radius.full}px; background: var(--surface-variant); }
  .slider-fill { position: absolute; left: 0; top: 0; height: 4px; border-radius: ${t.radius.full}px; background: var(--primary); }
  .slider-thumb { position: absolute; top: 50%; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%; background: var(--primary); }
  .slider-ticks { position: relative; height: 20px; }
  .slider-tick { position: absolute; top: 6px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--border); border: none; cursor: pointer; padding: 0; }
  button.slider-tick { background: var(--primary); opacity: .55; }
  .progress { height: 4px; border-radius: ${t.radius.full}px; background: var(--surface-variant); margin: ${t.spacing.sm}px 0 0; overflow: hidden; }
  .progress-fill { height: 4px; border-radius: ${t.radius.full}px; background: var(--primary); }
  .spinner { display: inline-flex; vertical-align: middle; }
  .chips { display: flex; flex-wrap: wrap; gap: ${t.spacing.sm}px; margin: ${t.spacing.sm}px 0 0; }
  .chip { display: inline-flex; align-items: center; gap: ${t.spacing.xs}px; background: var(--surface-variant); border: 1px solid var(--border); border-radius: ${t.radius.full}px; padding: 6px ${t.spacing.md}px; font-size: ${t.typography.label.fontSize}px; color: var(--text); }
  .chip-remove { display: inline-flex; cursor: pointer; }
  .auto-anchor { position: relative; }
  .auto-panel { position: absolute; left: 0; right: 0; top: 100%; margin-top: ${t.spacing.xs}px; background: var(--role-surface); border: 1px solid var(--border); border-radius: ${t.radius.sm}px; z-index: 10; box-shadow: 0 6px 18px rgba(0,0,0,.18); }
  .auto-option { padding: 10px ${t.spacing.md}px; font-size: ${t.typography.body.fontSize}px; color: var(--text); cursor: pointer; }
  .snackbar { position: absolute; left: 50%; transform: translateX(-50%); bottom: 100px; z-index: 20; display: flex; align-items: center; gap: ${t.spacing.md}px; max-width: 92%; background-color: var(--role-toast-surface); background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)' opacity='0.07'/%3E%3C/svg%3E"); color: var(--role-toast-text); border: 1px solid rgba(255,255,255,.16); border-radius: ${t.radius.md}px; padding: ${t.spacing.md}px ${t.spacing.lg}px; box-shadow: 0 6px 18px rgba(0,0,0,.25); }
  .snackbar-text { flex: 1; font-size: ${t.typography.body.fontSize}px; }
  .snackbar-action { border: none; background: transparent; color: var(--role-toast-action); font: inherit; font-size: ${t.typography.label.fontSize}px; font-weight: 600; text-transform: uppercase; cursor: pointer; padding: 0; }
  /* Stage 14: menu, drawer, select, stepper, grid list, tree, divider. */
  .divider { border-bottom: 1px solid var(--border); margin: ${t.spacing.xs}px 0; }
  .overlay-top { align-items: flex-start; justify-content: flex-end; padding: 64px ${t.spacing.lg}px 0 0; }
  .menu { position: relative; min-width: 200px; background: var(--role-surface); border-radius: ${t.radius.md}px; padding: ${t.spacing.sm}px 0; box-shadow: 0 10px 28px rgba(0,0,0,.25); animation: dialog-in .15s linear; }
  .menu-item { display: flex; align-items: center; gap: ${t.spacing.md}px; min-height: 48px; padding: 0 ${t.spacing.lg}px; font-size: ${t.typography.body.fontSize}px; color: var(--text); cursor: pointer; }
  .menu-item:hover { background: var(--surface-variant); }
  .overlay-left { align-items: stretch; justify-content: flex-start; }
  .drawer { display: flex; flex-direction: column; gap: ${t.spacing.md}px; position: relative; width: 280px; max-width: 85%; background: var(--role-surface); padding: ${t.spacing.xxxl + t.spacing.lg}px ${t.spacing.lg}px ${t.spacing.lg}px; box-shadow: 4px 0 18px rgba(0,0,0,.18); animation: drawer-in .22s linear; overflow-y: auto; }
  @keyframes drawer-in { from { transform: translateX(-40px); } to { transform: translateX(0); } }
  .select-options { display: block; }
  .select-option { display: flex; align-items: center; gap: ${t.spacing.md}px; min-height: 48px; padding: 0 ${t.spacing.sm}px; font-size: ${t.typography.bodyLarge.fontSize}px; color: var(--text); cursor: pointer; }
  .select-option-text { flex: 1; }
  .select-chevron { display: inline-flex; transform: rotate(90deg); }
  .stepper-headers { display: flex; align-items: flex-start; margin: 0 0 ${t.spacing.md}px; }
  .step-head { width: 72px; display: flex; flex-direction: column; align-items: center; cursor: pointer; background: none; border: none; font: inherit; padding: 0; }
  .step-circle { width: 32px; height: 32px; border-radius: ${t.radius.full}px; border: 1px solid var(--border); background: var(--role-surface); display: inline-flex; align-items: center; justify-content: center; font-size: ${t.typography.label.fontSize}px; font-weight: 600; color: var(--text-muted); }
  .step-head.active .step-circle { background: var(--primary); border-color: var(--primary); color: var(--role-on-primary); }
  .step-head.done .step-circle { background: var(--primary-container); border-color: var(--primary-container); }
  .step-label { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); margin-top: ${t.spacing.xs}px; text-align: center; }
  .step-head.active .step-label { color: var(--text); font-weight: 600; }
  .step-connector { flex: 1; height: 1px; background: var(--border); margin: 16px -8px 0; }
  .grid-list { display: grid; gap: ${t.spacing.sm}px; margin: 0; }
  .grid-tile { background: var(--surface-variant); border-radius: ${t.radius.lg}px; padding: ${t.spacing.md}px; }
  .tree-node-header { display: flex; align-items: center; gap: ${t.spacing.sm}px; min-height: 40px; cursor: pointer; }
  .tree-node-label { font-size: ${t.typography.body.fontSize}px; color: var(--text); }
  .tree-children { padding-left: ${t.spacing.xl}px; }
  .tree-chevron { display: inline-flex; }
  .tree-chevron.open { transform: rotate(90deg); }
  .tree-chevron-spacer { width: 24px; }
  .table-cell.sortable { cursor: pointer; }
  .table-pager { display: flex; align-items: center; justify-content: flex-end; gap: ${t.spacing.sm}px; padding-top: ${t.spacing.sm}px; }
  .table-pager-text { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); }
  .table-pager-btn { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; border: none; background: transparent; cursor: pointer; padding: 0; }
  /* Stage 15: bottom navigation, refresh, skeleton, swipe rows, rating, otp, carousel, timeline, calendar, avatars, empty state, editor, image and lightbox, colour picker, breadcrumbs, masonry. */
  .bottom-nav { display: flex; border-top: 1px solid var(--border); background: var(--role-surface); margin: ${t.spacing.md}px -${t.spacing.lg}px -${t.spacing.lg}px; padding: ${t.spacing.xs}px ${t.spacing.sm}px ${t.spacing.sm}px; }
  .nav-item { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: ${t.spacing.xs}px 0; cursor: pointer; background: none; border: none; font: inherit; }
  .nav-item-icon { position: relative; display: inline-flex; }
  .nav-badge { position: absolute; top: -6px; right: -14px; background: var(--error); color: #fff; border-radius: ${t.radius.full}px; font-size: 10px; font-weight: 700; padding: 1px 5px; }
  .nav-item-label { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); }
  .nav-item.selected .nav-item-label { color: var(--primary); font-weight: 600; }
  .nav-item.selected .nav-item-icon { background: ${t.colors.primaryContainer}; border-radius: 999px; padding: 3px 14px; }
  .refresh-row { display: flex; justify-content: center; padding: ${t.spacing.md}px 0; }
  .refresh-row .spinner svg { animation: spin 1s linear infinite; }
  .skeleton { background: var(--surface-variant); animation: skeleton-pulse 1.4s linear infinite; }
  .skeleton.circle { border-radius: ${t.radius.full}px; }
  .skeleton.block { border-radius: ${t.radius.lg}px; }
  .skeleton.line { border-radius: ${t.radius.sm}px; }
  @keyframes skeleton-pulse { 0% { opacity: .55; } 50% { opacity: 1; } 100% { opacity: .55; } }
  .row-swipe { position: relative; overflow: hidden; }
  .swipe-tray { position: absolute; top: 0; right: 0; bottom: 0; display: none; }
  .row-swipe.revealed .swipe-tray { display: flex; }
  .row-swipe.revealed .row { transform: translateX(-144px); }
  .row-swipe .row { transition: transform .16s linear; background: var(--screen-bg); position: relative; }
  .swipe-action { width: 72px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; background: var(--primary); color: var(--role-on-primary); cursor: pointer; border: none; font: inherit; padding: 0; }
  .swipe-action-label { font-size: ${t.typography.caption.fontSize}px; font-weight: 600; }
  .swipe-reveal { position: absolute; top: 50%; right: ${t.spacing.sm}px; transform: translateY(-50%); width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--border); background: var(--role-surface); color: var(--text-muted); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0; z-index: 2; }
  .rating { display: flex; gap: ${t.spacing.xs}px; padding: ${t.spacing.xs}px 0; }
  .rating-star { display: inline-flex; cursor: pointer; background: none; border: none; padding: 2px; opacity: 1; }
  .rating-star:not(.filled) { opacity: .35; }
  .otp { display: flex; gap: ${t.spacing.sm}px; padding: ${t.spacing.xs}px 0; }
  .otp-box { width: 44px; height: 52px; border: 1px solid var(--border); border-radius: ${t.radius.sm}px; background: transparent; display: inline-flex; align-items: center; justify-content: center; font-size: ${t.typography.heading.fontSize}px; font-weight: 600; color: var(--text); cursor: text; padding: 0; font-family: inherit; }
  .otp-box.active { border-color: var(--primary); border-width: 2px; }
  .otp-input { position: absolute; opacity: 0; pointer-events: none; width: 1px; height: 1px; }
  .otp-wrap { position: relative; }
  .carousel-dots { display: flex; justify-content: center; gap: 6px; padding: ${t.spacing.sm}px 0 0; }
  .carousel-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--border); cursor: pointer; border: none; padding: 0; }
  .carousel-dot.active { background: var(--primary); }
  .carousel-nav { display: flex; justify-content: space-between; margin-top: -34px; position: relative; }
  .timeline-item { display: flex; gap: ${t.spacing.md}px; }
  .timeline-rail { display: flex; flex-direction: column; align-items: center; width: 16px; }
  .timeline-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--primary); margin-top: 6px; flex: none; }
  .timeline-line { flex: 1; width: 2px; background: var(--border); margin-top: ${t.spacing.xs}px; }
  .timeline-body { flex: 1; padding-bottom: ${t.spacing.lg}px; min-width: 0; }
  .timeline-head { display: flex; align-items: baseline; gap: ${t.spacing.sm}px; }
  .timeline-title { font-size: ${t.typography.title.fontSize}px; font-weight: 600; color: var(--text); flex: 1; }
  .timeline-time { font-size: ${t.typography.caption.fontSize}px; color: var(--text-muted); }
  .calendar-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: ${t.spacing.sm}px; }
  .calendar-title { font-size: ${t.typography.title.fontSize}px; font-weight: 600; color: var(--text); }
  .calendar-title-pill { display: inline-flex; align-items: center; gap: 4px; background: var(--role-primary-container); border: none; border-radius: 9999px; padding: 4px 12px; cursor: pointer; font-family: inherit; }
  .calendar-jump-row { display: flex; justify-content: flex-end; margin-top: 8px; }
  .calendar-check { width: 38px; height: 38px; border-radius: 50%; border: none; background: var(--primary); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
  .calendar-week { display: flex; }
  .calendar-week-cell { flex: 1; text-align: center; font-size: ${t.typography.caption.fontSize}px; font-weight: 600; color: var(--text-muted); padding: ${t.spacing.xs}px 0; }
  .calendar-grid { display: flex; flex-wrap: wrap; }
  .calendar-cell { width: 14.2857%; display: flex; align-items: center; justify-content: center; height: 44px; }
  .calendar-day { font-size: ${t.typography.body.fontSize}px; color: var(--text); width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; cursor: pointer; background: none; border: none; font-family: inherit; padding: 0; }
  .calendar-day.today { color: var(--primary); font-weight: 700; }
  .calendar-day.selected { background: var(--primary); color: var(--role-on-primary); font-weight: 600; }
  .avatar-group { display: flex; align-items: center; }
  .avatar-ring { border-radius: 50%; border: 2px solid var(--screen-bg); display: inline-flex; }
  .avatar-ring.overlap { margin-left: -10px; }
  .avatar-face { border-radius: 50%; background: var(--role-avatar); color: var(--role-on-avatar); display: inline-flex; align-items: center; justify-content: center; font-weight: 600; }
  .avatar-img { border-radius: 50%; object-fit: cover; }
  .avatar-overflow { width: 40px; height: 40px; border-radius: 50%; background: var(--surface-variant); color: var(--text); display: inline-flex; align-items: center; justify-content: center; font-size: ${t.typography.label.fontSize}px; font-weight: 600; }
  .empty-state { display: flex; flex-direction: column; align-items: center; text-align: center; gap: ${t.spacing.sm}px; padding: ${t.spacing.xxl}px ${t.spacing.lg}px; }
  .empty-icon { width: 64px; height: 64px; border-radius: 50%; background: var(--surface-variant); display: inline-flex; align-items: center; justify-content: center; }
  .empty-title { font-size: ${t.typography.title.fontSize}px; font-weight: 600; color: var(--text); }
  .empty-text { font-size: ${t.typography.body.fontSize}px; color: var(--text-muted); }
  .editor-frame { border: 1px solid var(--border); border-radius: ${t.radius.md}px; overflow: hidden; background: var(--role-surface); }
  .editor-head { background: var(--role-surface-variant); padding: ${t.spacing.sm}px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: ${t.spacing.sm}px; }
  .editor-chips { display: flex; flex-wrap: wrap; gap: ${t.spacing.xs}px; }
  .editor-chip { border: 1px solid var(--border); background: var(--role-surface); color: var(--text); border-radius: ${t.radius.sm}px; padding: 6px ${t.spacing.sm}px; font-size: 12px; font-weight: 600; cursor: pointer; font-family: inherit; }
  .editor-chip.on { background: var(--role-primary); border-color: var(--role-primary); color: var(--role-on-primary); }
  .editor-tools { display: flex; flex-wrap: wrap; gap: ${t.spacing.xs}px; align-items: center; }
  .editor-tool { min-width: 36px; height: 36px; padding: 0 6px; border: 1px solid var(--border); background: var(--role-surface); color: var(--text); border-radius: ${t.radius.sm}px; font-size: ${t.typography.label.fontSize}px; font-weight: 600; cursor: pointer; font-family: inherit; display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; }
  .editor-tool.on { background: var(--text); border-color: var(--text); color: var(--role-surface); }
  .editor-tool .ed-b { font-weight: 800; }
  .editor-tool .ed-i { font-family: 'Times New Roman', Times, serif; font-style: italic; font-weight: 700; font-size: 17px; }
  .editor-tool .ed-u { text-decoration: underline; }
  .editor-tool .ed-s { text-decoration: line-through; }
  .editor-blocks { padding: ${t.spacing.sm}px; display: flex; flex-direction: column; gap: 2px; }
  .ed-block { display: flex; gap: ${t.spacing.sm}px; align-items: flex-start; padding: 4px ${t.spacing.xs}px; border-radius: ${t.radius.sm}px; font-size: 15px; line-height: 22px; color: var(--text); }
  .ed-block .ed-text { flex: 1; white-space: pre-wrap; cursor: text; }
  .ed-title { font-size: 22px; line-height: 28px; font-weight: 800; }
  .ed-heading { font-size: 17px; line-height: 24px; font-weight: 700; }
  .ed-quote { font-style: italic; color: var(--text-muted); }
  .ed-quote-bar { width: 3px; align-self: stretch; background: var(--role-primary); border-radius: 2px; flex: 0 0 3px; }
  .ed-gutter { width: 22px; text-align: center; color: var(--text-muted); flex: 0 0 22px; }
  .ed-ring { width: 20px; height: 20px; border-radius: 9999px; border: 2px solid #f9ab00; flex: 0 0 20px; margin-top: 1px; display: flex; align-items: center; justify-content: center; color: #ffffff; font-size: 12px; cursor: pointer; box-sizing: border-box; }
  .ed-ring.done { background: #f9ab00; }
  .ed-done { color: var(--text-muted); text-decoration: line-through; }
  .ed-input { flex: 1; font: inherit; color: inherit; background: transparent; border: none; outline: none; resize: none; padding: 0; margin: 0; line-height: inherit; }
  .ed-field { display: block; width: 100%; box-sizing: border-box; font-size: 15px; line-height: 22px; color: var(--text); }
  .ed-editbar { display: flex; align-items: center; justify-content: space-between; padding-top: ${t.spacing.sm}px; }
  .ed-moverow { display: inline-flex; gap: 2px; }
  .ed-moverow button { width: 28px; height: 22px; border: none; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12px; font-family: inherit; }
  .ed-done { padding: 6px ${t.spacing.md}px; border: none; border-radius: ${t.radius.sm}px; background: var(--text); color: var(--role-surface); font-weight: 700; font-size: ${t.typography.label.fontSize}px; cursor: pointer; font-family: inherit; }
  .rg-image { display: block; border-radius: ${t.radius.md}px; }
  .overlay-backdrop.dark { background: rgba(0,0,0,.92); }
  .lightbox-image { max-width: 100%; max-height: 80%; object-fit: contain; position: relative; z-index: 1; }
  .lightbox-close { position: absolute; top: ${t.spacing.lg}px; right: ${t.spacing.lg}px; z-index: 2; background: var(--role-surface); border-radius: 50%; width: 40px; height: 40px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; border: none; padding: 0; }
  .lightbox-caption { position: relative; z-index: 1; color: #fff; text-align: center; padding: ${t.spacing.md}px; }
  .color-chip { width: 28px; height: 28px; border-radius: ${t.radius.sm}px; border: 1px solid var(--border); display: inline-block; flex: none; }
  .swatch-row { display: flex; flex-wrap: wrap; gap: ${t.spacing.sm}px; padding: ${t.spacing.sm}px 0; }
  .swatch { width: 26px; height: 26px; border-radius: 9999px; border: 1px solid var(--border); cursor: pointer; padding: 0; }
  .swatch.selected { border: 3px solid var(--primary); }
  .color-stage { display: flex; gap: ${t.spacing.md}px; padding: ${t.spacing.sm}px 0; }
  .sv-square { position: relative; flex: 1; height: 216px; border-radius: ${t.radius.md}px; cursor: pointer; touch-action: none; }
  .sv-cursor { position: absolute; width: 20px; height: 20px; border-radius: 9999px; border: 3px solid #ffffff; box-shadow: 0 1px 3px rgba(0,0,0,.4); transform: translate(-50%, -50%); pointer-events: none; }
  .hue-bar { position: relative; width: 30px; height: 216px; border-radius: 9999px; cursor: pointer; touch-action: none; background: linear-gradient(to bottom, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000); }
  .hue-thumb { position: absolute; left: -4px; width: 38px; height: 14px; border-radius: 9999px; background: #ffffff; border: 1px solid var(--border); transform: translateY(-50%); pointer-events: none; }
  .color-hex-row { display: flex; align-items: flex-end; gap: ${t.spacing.md}px; }
  .color-dot { width: 36px; height: 36px; border-radius: 9999px; border: 1px solid var(--border); flex: 0 0 36px; margin-bottom: ${t.spacing.sm}px; }
  .breadcrumbs { display: flex; flex-wrap: wrap; align-items: center; gap: ${t.spacing.xs}px; }
  .crumb { font-size: ${t.typography.body.fontSize}px; color: var(--primary); cursor: pointer; background: none; border: none; font: inherit; padding: 0; }
  .crumb.current { color: var(--text); font-weight: 600; cursor: default; }
  .crumb-sep { display: inline-flex; }
  .grid-list.masonry { display: block; column-gap: ${t.spacing.sm}px; }
  .grid-list.masonry .grid-tile { break-inside: avoid; margin-bottom: ${t.spacing.sm}px; }
  .scroll-cue { display: flex; justify-content: center; padding: ${t.spacing.sm}px 0; }
  .scroll-cue button { border: 1px solid var(--border); background: var(--role-surface); color: var(--text-muted); border-radius: ${t.radius.full}px; padding: 4px ${t.spacing.md}px; font-size: ${t.typography.caption.fontSize}px; cursor: pointer; font-family: inherit; }
</style>
</head>
<body>
<div class="preview-chrome"><span>Rangular preview</span><button id="theme-toggle" type="button">${declaredTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}</button></div>
<div id="app">
${initialHtml}
</div>
<script>
${script}
</script>
</body>
</html>
`;
}

/**
 * Serialize a value as JSON that is safe to embed in an inline <script>
 * block (security audit, 2026-11-12). Plain JSON.stringify leaves a
 * string like "</script>" untouched, which would end the script block
 * and let a field value inject markup and script into the preview page.
 * Escaping "<" (plus the two JS line terminators) keeps the JSON valid
 * and identical in meaning: the page parses the same values. Values
 * without "<" serialize exactly as before.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * The interactive part of the page: serialized template + state + translated
 * methods + a compact in-page runtime (expression parser/evaluator and DOM
 * renderer supporting the same subset as the compiler).
 */
export function previewScript(
  component: ComponentInfo,
  ast: TemplateRoot,
  state: Record<string, unknown>,
  data: PreviewData = {},
): string {
  const { methods } = translateMethods(component, 'state', new Set());
  const methodEntries = methods.map((m) => {
    const body = m.lines.join('\n');
    return `  ${m.name}: function (${m.paramNames.join(', ')}) {\n${body}\n  }`;
  });

  // Stage 3 definitions. Child/service methods are serialized as functions
  // of (state, methods, props, ...args): the page runtime binds them per
  // component instance / per service singleton, so `state.x`, `methods.y()`
  // and `props.onSaved?.(v)` in a translated body always mean THIS instance.
  const defMethods = (
    host: { fields: ComponentField[]; methods: string[]; methodDetails: ComponentInfo['methodDetails'] },
    outputCallbacks?: Map<string, string>,
  ): string => {
    const { methods: translated } = translateMethods(host, 'state', new Set(), { outputCallbacks });
    return translated
      .map((m) => {
        const params = ['state', 'methods', 'props', ...m.paramNames].join(', ');
        const body = m.lines.map((l) => (l ? `      ${l}` : l)).join('\n');
        return `      ${m.name}: function (${params}) {\n${body}\n      }`;
      })
      .join(',\n');
  };
  const depsOf = (deps: { propertyName: string; typeName: string }[] | undefined): Record<string, string> =>
    Object.fromEntries((deps ?? []).map((d) => [d.propertyName, d.typeName]));

  const serviceEntries: string[] = [];
  for (const svc of data.services ?? []) {
    if (!svc.providedInRoot) continue;
    const svcSignalFns = signalFnsOf(svc, 'def');
    const svcSignalFnEntries = Object.entries(svcSignalFns)
      .map(([k, fn]) => `      ${jsonForScript(k)}: ${fn}`)
      .join(',\n');
    serviceEntries.push(
      `  ${jsonForScript(svc.className)}: {\n` +
      `    "state": ${jsonForScript(stateWithInputs(svc))},\n` +
      `    "deps": ${jsonForScript(depsOf(svc.constructorDeps))},\n` +
      `    "exprInits": ${jsonForScript({ ...exprInitsOf(svc), ...signalInitsOf(svc) })},\n` +
      `    "signalFns": {\n${svcSignalFnEntries}\n    },\n` +
      `    "methods": {\n${defMethods(svc)}\n    }\n  }`,
    );
  }
  const componentEntries: string[] = [];
  for (const child of data.children ?? []) {
    if (!child.info.selector) continue;
    const outputCallbacks = new Map<string, string>();
    for (const f of child.info.fields) {
      if (f.isOutput) outputCallbacks.set(f.name, `props.${outputPropName(f.name)}`);
    }
    // Form instances cannot be JSON serialized; the page rebuilds them
    // from the initializer source with its own mini evaluator (Stage 8).
    // Verbatim-initializer fields (proof fix) travel the same way: a
    // Date would degrade to a string in JSON, so the page rebuilds
    // them from source with __evalExprInit.
    const childFormInits = formInitsOf(child.info);
    const childExprInits = { ...exprInitsOf(child.info), ...signalInitsOf(child.info) };
    const childSignalFns = signalFnsOf(child.info, 'def');
    const childSignalFnEntries = Object.entries(childSignalFns)
      .map(([k, fn]) => `      ${jsonForScript(k)}: ${fn}`)
      .join(',\n');
    const childState = stateWithInputs(child.info);
    for (const k of Object.keys(childFormInits)) delete childState[k];
    componentEntries.push(
      `  ${jsonForScript(child.info.selector)}: {\n` +
      `    "template": ${jsonForScript(child.ast)},\n` +
      `    "state": ${jsonForScript(childState)},\n` +
      `    "formInits": ${jsonForScript(childFormInits)},\n` +
      `    "exprInits": ${jsonForScript(childExprInits)},\n` +
      `    "signalFns": {\n${childSignalFnEntries}\n    },\n` +
      `    "deps": ${jsonForScript(depsOf(child.info.constructorDeps))},\n` +
      `    "inputs": ${jsonForScript(child.info.fields.filter((f) => f.isInput).map((f) => f.name))},\n` +
      `    "outputs": ${jsonForScript(child.info.fields.filter((f) => f.isOutput).map((f) => f.name))},\n` +
      `    "onInit": ${child.info.methods.includes('ngOnInit') ? '"ngOnInit"' : 'null'},\n` +
      `    "methods": {\n${defMethods(child.info, outputCallbacks)}\n    }\n  }`,
    );
  }
  // Stage 12: custom pipes, serialized like services (state from the
  // literal fields, methods translated in state mode), and attribute
  // directives, serialized as their extracted style assignments plus
  // input defaults, so the page computes the same styles codegen does.
  const pipeEntries: string[] = [];
  for (const pipe of data.pipes ?? []) {
    const pipeState: Record<string, unknown> = {};
    for (const f of pipe.fields) {
      if (f.isOutput || !f.initializer) continue;
      const v = evaluateLiteral(f.initializer);
      if (v !== undefined) pipeState[f.name] = v;
    }
    pipeEntries.push(
      `  ${jsonForScript(pipe.pipeName)}: {\n` +
      `    "state": ${jsonForScript(pipeState)},\n` +
      `    "methods": {\n${defMethods(pipe)}\n    }\n  }`,
    );
  }
  const directiveEntries = previewDirectives(data.directives).map((d) => ({
    attr: d.attr,
    inputs: d.info.inputs.map((i) => ({
      name: i.name,
      def: i.initializer ? evaluateLiteral(i.initializer) : undefined,
    })),
    assignments: d.unsupported ? [] : d.assignments,
  }));
  const rootDeps = depsOf(component.constructorDeps);
  const rootOnInit = component.methods.includes('ngOnInit') ? '"ngOnInit"' : 'null';
  const declaredTheme = declaredThemeOf(ast);
  // Root form instances: excluded from the serialized state (instances
  // do not survive JSON) and rebuilt in the page from FORM_INITS.
  // Verbatim-initializer fields (proof fix) are excluded the same way
  // and rebuilt from EXPR_INITS, so a Date stays a Date in the page.
  const rootFormInits = formInitsOf(component);
  const rootExprInits = { ...exprInitsOf(component), ...signalInitsOf(component) };
  const rootSignalFns = signalFnsOf(component, 'root');
  const rootSignalFnEntries = Object.entries(rootSignalFns)
    .map(([k, fn]) => `  ${jsonForScript(k)}: ${fn}`)
    .join(',\n');
  const serialState: Record<string, unknown> = { ...state };
  for (const k of Object.keys(rootFormInits)) delete serialState[k];
  for (const k of Object.keys(rootExprInits)) delete serialState[k];
  for (const k of Object.keys(rootSignalFns)) delete serialState[k];

  // Root wiring suffix: every piece of root state is built first
  // (injected services, form instances, verbatim-initializer fields,
  // signal and computed instances), then the page renders once with
  // the real values, then ngOnInit runs and the page renders again.
  // Building everything before the first render matters for signals:
  // a template that calls a signal reads it during the render, so the
  // instance must already exist; a plain field read of a missing
  // value only prints empty, but a call on one throws.
  const wiringParts: string[] = [];
  if (Object.keys(rootDeps).length) wiringParts.push('Object.keys(ROOT_DEPS).forEach(function (k) { state[k] = __resolveDep(ROOT_DEPS[k]); });');
  if (Object.keys(rootFormInits).length) wiringParts.push('Object.keys(FORM_INITS).forEach(function (k) { state[k] = __evalFormInit(FORM_INITS[k]); });');
  if (Object.keys(rootExprInits).length) wiringParts.push('Object.keys(EXPR_INITS).forEach(function (k) { state[k] = __evalExprInit(EXPR_INITS[k]); });');
  if (Object.keys(rootSignalFns).length) wiringParts.push('Object.keys(SIGNAL_FNS).forEach(function (k) { state[k] = computed(function () { return SIGNAL_FNS[k](); }); });');
  const rootWiringSuffix = [
    ...(wiringParts.length ? [`\n// Root wiring: build every piece of root state (services, forms, verbatim and signal fields), then render once with the real values.\n${wiringParts.join('\n')}\n__render();`] : []),
    ...(rootOnInit !== 'null' ? [`\n${ROOT_ONINIT_WIRING}`] : []),
  ].join('');

  return `// Rangular interactive preview runtime (Stage 2).
// State and methods are live: (click) handlers mutate state and re-render.
const TEMPLATE = ${jsonForScript(ast)};
const ICONS = ${jsonForScript(ICON_PATHS)};
const BRAND_ICONS = ${jsonForScript(BRAND_MARKS)};
const AVATAR_TONES = ${jsonForScript(AVATAR_TONES)};
const AVATAR_TONE_NAMES = ${jsonForScript(AVATAR_TONE_NAMES)};
const state = ${jsonForScript(serialState)};
const FORM_INITS = ${jsonForScript(rootFormInits)};
const EXPR_INITS = ${jsonForScript(rootExprInits)};
const SIGNAL_FNS = {
${rootSignalFnEntries}
};
const methods = {
${methodEntries.join(',\n')}
};
const SERVICES = {
${serviceEntries.join(',\n')}
};
const COMPONENTS = {
${componentEntries.join(',\n')}
};
const PIPES = {
${pipeEntries.join(',\n')}
};
const DIRECTIVES = ${jsonForScript(directiveEntries)};
const ROUTES = ${jsonForScript((data.routes ?? []).map((r) => ({
    path: r.path,
    ...(r.selector ? { selector: r.selector } : {}),
    ...(r.redirectTo !== undefined ? { redirectTo: r.redirectTo } : {}),
  })))};
const ROOT_DEPS = ${jsonForScript(rootDeps)};
const ROOT_ONINIT = ${rootOnInit};
${PAGE_RUNTIME}${rootWiringSuffix}
${themeWiring(declaredTheme)}
// Boot render: the first full render runs only now, after the wiring
// above has built every piece of state (services, forms, verbatim and
// signal fields), so a template that calls a signal never reads it
// before it exists.
__render();`;
}

/**
 * Preview Light/Dark toggle wiring (Stage 4). A chrome affordance only,
 * the compiled app chooses its theme via <screen theme="..."> instead.
 * Colours live in CSS variables, so flipping data-theme on <html> swaps
 * the whole palette without re-rendering a single node.
 */
function themeWiring(declared: 'light' | 'dark'): string {
  return [
    '// Preview theme toggle (Stage 4): flips data-theme on <html>; the CSS',
    '// variables in <style> do the rest. Guarded so non-DOM harnesses and',
    '// older pages without the chrome button simply skip it.',
    `var __previewTheme = '${declared}';`,
    "var __themeBtn = document.getElementById('theme-toggle');",
    'function __syncThemeBtn() {',
    "  if (__themeBtn) __themeBtn.textContent = __previewTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';",
    '}',
    'if (__themeBtn) {',
    "  __themeBtn.addEventListener('click', function () {",
    "    __previewTheme = __previewTheme === 'dark' ? 'light' : 'dark';",
    '    if (document.documentElement && document.documentElement.setAttribute) {',
    "      document.documentElement.setAttribute('data-theme', __previewTheme);",
    '    }',
    '    __syncThemeBtn();',
    '  });',
    '  __syncThemeBtn();',
    '}',
  ].join('\n');
}

const ROOT_ONINIT_WIRING = String.raw`
// Root ngOnInit (Stage 3): runs once after mount, with the injected
// services, the form instances and the verbatim-initializer fields
// all in place, the same order the generated component creates
// them in (a hook that subscribes a form's valueChanges, say, must
// find the form there).
if (ROOT_ONINIT && typeof methods[ROOT_ONINIT] === 'function') {
  methods[ROOT_ONINIT]();
  __render();
}
`;

/**
 * In-page runtime. Deliberately written without template literals or `${`
 * sequences so it can live inside a String.raw literal here. It implements
 * the same expression subset as the compiler's Pratt parser/evaluator.
 */
const PAGE_RUNTIME = String.raw`
function __tok(s) {
  var t = [], i = 0;
  while (i < s.length) {
    var ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"' || ch === "'") {
      var j = i + 1, v = '';
      while (j < s.length && s[j] !== ch) {
        if (s[j] === '\\' && j + 1 < s.length) { v += s[j + 1]; j += 2; }
        else { v += s[j]; j++; }
      }
      t.push({ k: 'str', v: v }); i = j + 1; continue;
    }
    if (/[0-9]/.test(ch)) {
      var j2 = i;
      while (j2 < s.length && /[0-9.]/.test(s[j2])) j2++;
      t.push({ k: 'num', v: s.slice(i, j2) }); i = j2; continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      var j3 = i;
      while (j3 < s.length && /[A-Za-z0-9_$]/.test(s[j3])) j3++;
      t.push({ k: 'id', v: s.slice(i, j3) }); i = j3; continue;
    }
    var three = s.slice(i, i + 3), two = s.slice(i, i + 2);
    if (three === '===' || three === '!==') { t.push({ k: 'p', v: three }); i += 3; continue; }
    if (['==', '!=', '<=', '>=', '&&', '||'].indexOf(two) >= 0) { t.push({ k: 'p', v: two }); i += 2; continue; }
    if ('+-*/%<>!?:.,()[]|'.indexOf(ch) >= 0) { t.push({ k: 'p', v: ch }); i++; continue; }
    throw new Error('preview: unexpected character ' + ch);
  }
  t.push({ k: 'eof', v: '' });
  return t;
}
function __parse(src) {
  var toks = __tok(src), pos = 0;
  function peek() { return toks[pos]; }
  function next() { return toks[pos++]; }
  function atP(v) { var t = peek(); return t.k === 'p' && t.v === v; }
  function expect(v) { if (!atP(v)) throw new Error('preview: expected ' + v); next(); }
  var BP = { '||': 1, '&&': 2, '==': 3, '===': 3, '!=': 3, '!==': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
  function parsePipe() {
    var inp = parseCond();
    while (atP('|')) {
      next();
      var nm = next();
      if (nm.k !== 'id') throw new Error('preview: pipe name expected');
      var args = [];
      while (atP(':')) { next(); args.push(parseCond()); }
      inp = { type: 'pipe', input: inp, name: nm.v, args: args };
    }
    return inp;
  }
  function parseCond() {
    var test = parseBin(1);
    if (atP('?')) {
      next();
      var cons = parsePipe();
      expect(':');
      var alt = parseCond();
      return { type: 'conditional', test: test, consequent: cons, alternate: alt };
    }
    return test;
  }
  function parseBin(min) {
    var left = parseUnary();
    for (;;) {
      var t = peek();
      if (t.k !== 'p') break;
      var pw = BP[t.v];
      if (pw === undefined || pw < min) break;
      var op = next().v;
      var right = parseBin(pw + 1);
      left = { type: 'binary', op: op, left: left, right: right };
    }
    return left;
  }
  function parseUnary() {
    var t = peek();
    if (t.k === 'p' && (t.v === '!' || t.v === '-')) {
      var op = next().v;
      return { type: 'unary', op: op, argument: parseUnary() };
    }
    return parsePost();
  }
  function parsePost() {
    var e = parsePrim();
    for (;;) {
      if (atP('.')) {
        next();
        var pr = next();
        if (pr.k !== 'id') throw new Error('preview: property expected');
        e = { type: 'member', object: e, property: pr.v };
      } else if (atP('[')) {
        next();
        var ix = parsePipe();
        expect(']');
        e = { type: 'index', object: e, index: ix };
      } else if (atP('(')) {
        next();
        var args = [];
        if (!atP(')')) {
          args.push(parsePipe());
          while (atP(',')) { next(); args.push(parsePipe()); }
        }
        expect(')');
        e = { type: 'call', callee: e, args: args };
      } else break;
    }
    return e;
  }
  function parsePrim() {
    var t = next();
    if (t.k === 'id') {
      if (t.v === 'true') return { type: 'literal', value: true };
      if (t.v === 'false') return { type: 'literal', value: false };
      if (t.v === 'null') return { type: 'literal', value: null };
      return { type: 'identifier', name: t.v };
    }
    if (t.k === 'num') return { type: 'literal', value: Number(t.v) };
    if (t.k === 'str') return { type: 'literal', value: t.v };
    if (t.k === 'p' && t.v === '(') { var inner = parsePipe(); expect(')'); return inner; }
    if (t.k === 'p' && t.v === '[') {
      // Array literal (Stage 9): the [routerLink]="['/mail', m.id]" form,
      // mirroring the compiler parser, trailing comma included.
      var elements = [];
      if (!atP(']')) {
        elements.push(parsePipe());
        while (atP(',')) { next(); if (atP(']')) break; elements.push(parsePipe()); }
      }
      expect(']');
      return { type: 'array', elements: elements };
    }
    throw new Error('preview: unexpected token ' + t.v);
  }
  var e = parsePipe();
  if (peek().k !== 'eof') throw new Error('preview: trailing tokens');
  return e;
}
function __pipeDigits(info, fb) {
  if (typeof info !== 'string') return fb;
  var m = /^(\d+)\.(\d+)-(\d+)$/.exec(info.replace(/^\s+|\s+$/g, ''));
  if (!m) return fb;
  var d = { minInt: Number(m[1]), minFrac: Number(m[2]), maxFrac: Number(m[3]) };
  return d.maxFrac < d.minFrac ? fb : d;
}
function __pipeNum(value, digits) {
  if (!isFinite(value)) return String(value);
  var negative = value < 0;
  var fixed = Math.abs(value).toFixed(digits.maxFrac);
  var dot = fixed.indexOf('.');
  var intPart = dot >= 0 ? fixed.slice(0, dot) : fixed;
  var fracPart = dot >= 0 ? fixed.slice(dot + 1) : '';
  while (fracPart.length > digits.minFrac && fracPart.charAt(fracPart.length - 1) === '0') fracPart = fracPart.slice(0, -1);
  while (fracPart.length < digits.minFrac) fracPart += '0';
  while (intPart.length < digits.minInt) intPart = '0' + intPart;
  var grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (negative ? '-' : '') + grouped + (fracPart ? '.' + fracPart : '');
}
var __pipeMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var __pipeFormats = { shortDate: 'M/d/yy', mediumDate: 'MMM d, yyyy', shortTime: 'h:mm a', medium: 'MMM d, yyyy, h:mm:ss a', short: 'M/d/yy, h:mm a' };
function __pipeDate(value, formatArg) {
  var d = null;
  if (value !== null && typeof value === 'object' && typeof value.getTime === 'function') { if (!isNaN(value.getTime())) d = value; }
  else if (typeof value === 'number' && isFinite(value)) d = new Date(value);
  else if (typeof value === 'string' && value.replace(/^\s+|\s+$/g, '') !== '') {
    var parsed = new Date(value);
    if (!isNaN(parsed.getTime())) d = parsed;
  }
  if (!d) return value;
  var named = typeof formatArg === 'string' ? formatArg : 'mediumDate';
  var format = __pipeFormats[named] !== undefined ? __pipeFormats[named] : named;
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var hours = d.getHours();
  var hour12 = hours % 12 === 0 ? 12 : hours % 12;
  var tokens = [
    ['yyyy', '' + d.getFullYear()], ['MMM', __pipeMonths[d.getMonth()]],
    ['yy', pad(d.getFullYear() % 100)], ['MM', pad(d.getMonth() + 1)],
    ['dd', pad(d.getDate())], ['HH', pad(hours)], ['hh', pad(hour12)],
    ['mm', pad(d.getMinutes())], ['ss', pad(d.getSeconds())],
    ['M', '' + (d.getMonth() + 1)], ['d', '' + d.getDate()],
    ['H', '' + hours], ['h', '' + hour12], ['a', hours < 12 ? 'AM' : 'PM']
  ];
  var out = '', i = 0;
  while (i < format.length) {
    var hit = null;
    for (var j = 0; j < tokens.length; j++) {
      if (format.slice(i, i + tokens[j][0].length) === tokens[j][0]) { hit = tokens[j]; break; }
    }
    if (hit) { out += hit[1]; i += hit[0].length; } else { out += format.charAt(i); i++; }
  }
  return out;
}
var __pipeSymbols = { USD: '$', EUR: '€', GBP: '£', INR: '₹', NPR: 'Rs' };
function __pipeCurrency(value, args) {
  if (typeof value !== 'number') return value;
  var code = typeof args[0] === 'string' && args[0] !== '' ? args[0] : 'USD';
  var display = typeof args[1] === 'string' ? args[1] : 'symbol';
  var digits = __pipeDigits(args[2], { minInt: 1, minFrac: 2, maxFrac: 2 });
  var symbol = display === 'code' ? undefined : __pipeSymbols[code];
  var formatted = __pipeNum(Math.abs(value), digits);
  var sign = value < 0 ? '-' : '';
  return symbol !== undefined ? sign + symbol + formatted : sign + code + ' ' + formatted;
}
// The async pipe (Stage 12): one subscription per observable object,
// kept across renders; an emission stores the latest value and
// re-renders. During a render, an emission only marks the page dirty,
// and __render runs once more at the end (see __render).
var __asyncSubs = [];
var __asyncDirty = false;
var __rendering = false;
function __asyncPipe(value) {
  if (value === null || value === undefined) return null;
  if (typeof value.subscribe !== 'function') return value;
  for (var i = 0; i < __asyncSubs.length; i++) {
    if (__asyncSubs[i].obs === value) return __asyncSubs[i].latest;
  }
  var rec = { obs: value, latest: null };
  __asyncSubs.push(rec);
  try {
    value.subscribe(function (v) {
      rec.latest = v;
      if (__rendering) __asyncDirty = true; else __render();
    });
  } catch (e) { console.warn('preview: async pipe subscribe failed', e); }
  return rec.latest;
}
var __pipeInstances = {};
function __customPipe(name, value, args) {
  var def = PIPES[name];
  if (!def || typeof def.methods !== 'object') return undefined;
  var inst = __pipeInstances[name];
  if (!inst) {
    var st = {};
    Object.keys(def.state).forEach(function (k) { st[k] = def.state[k]; });
    inst = { state: st, props: {}, methods: {} };
    inst.methods = __bind(def, inst);
    __pipeInstances[name] = inst;
  }
  if (typeof inst.methods.transform !== 'function') return undefined;
  return inst.methods.transform.apply(null, [value].concat(args));
}
function __pipe(name, value, args) {
  args = args || [];
  switch (name) {
    case 'uppercase': return typeof value === 'string' ? value.toUpperCase() : value;
    case 'lowercase': return typeof value === 'string' ? value.toLowerCase() : value;
    case 'titlecase': return typeof value === 'string' ? value.replace(/\w\S*/g, function (w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }) : value;
    case 'json': return JSON.stringify(value);
    case 'date': return __pipeDate(value, args[0]);
    case 'number': return typeof value === 'number' ? __pipeNum(value, __pipeDigits(args[0], { minInt: 1, minFrac: 0, maxFrac: 3 })) : value;
    case 'percent': return typeof value === 'number' ? __pipeNum(value * 100, __pipeDigits(args[0], { minInt: 1, minFrac: 0, maxFrac: 3 })) + '%' : value;
    case 'currency': return __pipeCurrency(value, args);
    case 'slice': {
      if (typeof value !== 'string' && !Array.isArray(value)) return value;
      var start = typeof args[0] === 'number' ? args[0] : 0;
      var end = typeof args[1] === 'number' ? args[1] : undefined;
      return value.slice(start, end);
    }
    case 'keyvalue': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.keys(value).map(function (k) { return { key: k, value: value[k] }; })
        .sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; });
    }
    case 'async': return __asyncPipe(value);
  }
  if (PIPES[name]) return __customPipe(name, value, args);
  throw new Error("preview: unknown pipe '" + name + "'");
}
function __eval(e, scope) {
  switch (e.type) {
    case 'literal': return e.value;
    case 'identifier': return scope[e.name];
    case 'member': {
      // Template references (Stage 8): a member chain rooted at an
      // ngModel ref name reads the ref's live validation object.
      if (e.object.type === 'identifier' && scope.__refs
        && Object.prototype.hasOwnProperty.call(scope.__refs, e.object.name)) {
        var ro = scope.__refs[e.object.name];
        if (ro === null || ro === undefined) return undefined;
        return ro[e.property];
      }
      var o = __eval(e.object, scope);
      if (o === null || o === undefined) return undefined;
      return o[e.property];
    }
    case 'index': {
      var o2 = __eval(e.object, scope);
      if (o2 === null || o2 === undefined) return undefined;
      return o2[__eval(e.index, scope)];
    }
    case 'call': {
      var args = e.args.map(function (a) { return __eval(a, scope); });
      if (e.callee.type === 'member') {
        var obj = __eval(e.callee.object, scope);
        if (obj === null || obj === undefined) return undefined;
        var fn = obj[e.callee.property];
        if (typeof fn !== 'function') throw new Error('preview: ' + e.callee.property + ' is not a function');
        return fn.apply(obj, args);
      }
      var f = __eval(e.callee, scope);
      if (typeof f !== 'function') throw new Error('preview: attempted to call a non-function');
      return f.apply(null, args);
    }
    case 'unary': {
      var v = __eval(e.argument, scope);
      if (e.op === '!') return !v;
      if (e.op === '-') return -v;
      return +v;
    }
    case 'binary': {
      if (e.op === '&&') { var l = __eval(e.left, scope); return l ? __eval(e.right, scope) : l; }
      if (e.op === '||') { var l2 = __eval(e.left, scope); return l2 ? l2 : __eval(e.right, scope); }
      var a = __eval(e.left, scope), b = __eval(e.right, scope);
      switch (e.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case '%': return a % b;
        case '==': return a == b;
        case '===': return a === b;
        case '!=': return a != b;
        case '!==': return a !== b;
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        case '>=': return a >= b;
      }
      throw new Error('preview: bad operator ' + e.op);
    }
    case 'conditional':
      return __eval(e.test, scope) ? __eval(e.consequent, scope) : __eval(e.alternate, scope);
    case 'array':
      return e.elements.map(function (el) { return __eval(el, scope); });
    case 'pipe':
      return __pipe(e.name, __eval(e.input, scope), e.args.map(function (a) { return __eval(a, scope); }));
  }
}
function __evalSrc(src, scope) { return __eval(__parse(src), scope); }
var __rootTouched = {};
var __rootDirty = {};
function __scope(extra) {
  var s = {}, k;
  for (k in state) s[k] = state[k];
  for (k in methods) s[k] = methods[k];
  if (extra) for (k in extra) s[k] = extra[k];
  // Forms channels (Stage 8): __state is the backing store ngModel
  // writes land in (scopes are copies), __touched and __dirty persist
  // per input across re-renders, __refs carries the live ngModel ref
  // objects.
  s.__state = state;
  s.__touched = __rootTouched;
  s.__dirty = __rootDirty;
  s.__refs = __refsFor(TEMPLATE.children, state, __rootTouched, __rootDirty, s);
  return s;
}
function __extend(scope, extra) {
  var s = {}, k;
  for (k in scope) s[k] = scope[k];
  for (k in extra) s[k] = extra[k];
  return s;
}
function __binding(el, name, scope) {
  for (var i = 0; i < el.propBindings.length; i++) {
    if (el.propBindings[i].name === name) {
      try { return __evalSrc(el.propBindings[i].expression, scope); }
      catch (err) { console.warn(err); return undefined; }
    }
  }
  return undefined;
}
function __attr(el, name, scope) {
  var b = __binding(el, name, scope);
  if (b !== undefined) return b;
  return el.attrs[name];
}
function __gradText(el, scope, nodes) {
  // Gradient text (1.2.0): the text-gradient flag in any written
  // form paints the node's letters with the gradient, the live
  // mirror of the static renderer's clipped CSS gradient. A stop
  // resolves bound first, then static; an absent stop falls back
  // to the theme stop, stop by stop.
  var has = el.booleanAttrs.indexOf('text-gradient') !== -1 || el.attrs['text-gradient'] !== undefined;
  if (!has) {
    for (var i = 0; i < el.propBindings.length; i++) {
      if (el.propBindings[i].name === 'text-gradient' || el.propBindings[i].name === 'textGradient') { has = true; break; }
    }
  }
  if (!has || !nodes.length) return nodes;
  var gstop = function (v, fb) {
    if (v === undefined || v === null) return fb;
    v = String(v);
    return v.charAt(0) === '#' ? v : 'var(--role-' + __kebabRole(v) + ')';
  };
  var node = nodes[0];
  node.style.background = 'linear-gradient(115deg, ' + gstop(__attr(el, 'from', scope), 'var(--role-gradient-from)') + ', ' + gstop(__attr(el, 'via', scope), 'var(--role-gradient-via)') + ' 52%, ' + gstop(__attr(el, 'to', scope), 'var(--role-gradient-to)') + ')';
  node.style.webkitBackgroundClip = 'text';
  node.style.backgroundClip = 'text';
  node.style.color = 'transparent';
  return nodes;
}
function __parseNgFor(expr) {
  var segs = expr.split(';').map(function (x) { return x.trim(); }).filter(Boolean);
  var m = /^let\s+([A-Za-z_$][\w$]*)\s+of\s+(.+)$/.exec(segs[0] || '');
  if (!m) return null;
  var parts = { item: m[1], source: m[2], index: null };
  for (var i = 1; i < segs.length; i++) {
    var lm = /^let\s+([A-Za-z_$][\w$]*)\s*=\s*index$/.exec(segs[i]);
    if (lm) parts.index = lm[1];
  }
  return parts;
}
function __buildNodes(nodes, scope, path, form) {
  var out = [];
  nodes.forEach(function (n, i) {
    __buildNode(n, scope, path + '/' + i, form).forEach(function (d) { out.push(d); });
  });
  return out;
}
function __buildNode(node, scope, path, form) {
  if (node.type === 'text') {
    var txt = '';
    node.parts.forEach(function (p) {
      if (p.type === 'static') txt += p.value;
      else {
        try {
          var v = __evalSrc(p.expression, scope);
          txt += (v === undefined || v === null) ? '' : String(v);
        } catch (err) { console.warn(err); txt += '{{ ' + p.expression + ' }}'; }
      }
    });
    return [document.createTextNode(txt)];
  }
  var built = __buildElement(node, scope, path, form);
  __applyDirectives(built, node, scope);
  return built;
}
// Attribute directives (Stage 12): after a host element is built, each
// directive it carries computes its style assignments (extracted from
// the directive class by the compiler, shipped in DIRECTIVES) against
// the host's input values and writes them onto the node's style, the
// page mirror of codegen's merged style prop. Hosts codegen cannot
// style (components, dedicated renderers) are skipped, as there.
function __applyDirectives(nodes, el, scope) {
  if (!nodes.length || !DIRECTIVES.length) return;
  var dom = nodes[0];
  if (!dom || !dom.style) return;
  if (COMPONENTS[el.tag]) return;
  if (el.tag === 'input' || el.tag === 'icon' || el.tag === 'datetime-picker' || el.tag === 'router-outlet') return;
  DIRECTIVES.forEach(function (d) {
    var present = el.attrs[d.attr] !== undefined
      || el.propBindings.some(function (b) { return b.name === d.attr; })
      || el.booleanAttrs.indexOf(d.attr) >= 0;
    if (!present) return;
    var values = {};
    d.inputs.forEach(function (input) {
      var v = __binding(el, input.name, scope);
      if (v !== undefined) { values[input.name] = v; return; }
      if (el.attrs[input.name] !== undefined) { values[input.name] = el.attrs[input.name]; return; }
      if (el.booleanAttrs.indexOf(input.name) >= 0) { values[input.name] = true; return; }
      if (input.def !== undefined) values[input.name] = input.def;
    });
    var s2 = __extend(scope, values);
    d.assignments.forEach(function (a) {
      var v;
      try { v = __evalSrc(a.rhs, s2); } catch (e) { console.warn(e); return; }
      if (typeof v === 'string' || typeof v === 'number') dom.style[a.prop] = String(v);
    });
  });
}
function __buildElement(el, scope, path, form) {
  if (el.structural && el.structural.name === 'ngIf') {
    var cond;
    try { cond = __evalSrc(el.structural.expression.split(';')[0].trim(), scope); }
    catch (err) { console.warn(err); cond = false; }
    if (!cond) return [];
    return __buildCore(el, scope, path, form);
  }
  if (el.structural && el.structural.name === 'ngFor') {
    var parts = __parseNgFor(el.structural.expression);
    if (!parts) { console.warn('preview: unparseable *ngFor'); return __buildCore(el, scope, path, form); }
    var items;
    try { items = __evalSrc(parts.source, scope); }
    catch (err) { console.warn(err); items = []; }
    if (!items || typeof items.length !== 'number') return [];
    var out = [];
    for (var idx = 0; idx < items.length; idx++) {
      var extra = {};
      extra[parts.item] = items[idx];
      if (parts.index) extra[parts.index] = idx;
      __buildCore(el, __extend(scope, extra), path + '/for' + idx, form).forEach(function (d) { out.push(d); });
    }
    return out;
  }
  return __buildCore(el, scope, path, form);
}
function __attachEvents(dom, el, scope) {
  el.eventBindings.forEach(function (ev) {
    if (ev.name === 'longpress') {
      // A held press: 500ms of pointerdown fires the handler, and
      // the click that follows the release is swallowed, the way
      // React Native keeps onPress from firing after onLongPress.
      var lpTimer = null;
      var lpFired = false;
      dom.addEventListener('pointerdown', function (event) {
        lpFired = false;
        lpTimer = setTimeout(function () {
          lpFired = true;
          __runHandler(ev.expression, scope, event);
          __render();
        }, 500);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (n) {
        dom.addEventListener(n, function () {
          if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
        });
      });
      dom.addEventListener('click', function (event) {
        if (lpFired) {
          event.stopImmediatePropagation();
          event.preventDefault();
          lpFired = false;
        }
      }, true);
      return;
    }
    if (ev.name !== 'click') {
      console.warn('preview: only (click) and (longpress) handlers are wired, got (' + ev.name + ')');
      return;
    }
    dom.addEventListener('click', function (event) {
      __runHandler(ev.expression, scope, event);
      __render();
    });
  });
}
function __runHandler(src, scope, event) {
  var s = __extend(scope, { $event: event });
  try {
    var e = __parse(src);
    if (e.type === 'call') { __eval(e, s); return; }
    if (e.type === 'identifier') {
      var fn = s[e.name];
      if (typeof fn === 'function') { fn(); return; }
      console.warn('preview: handler ' + e.name + ' is not a method');
      return;
    }
    __eval(e, s);
  } catch (err) { console.warn(err); }
}
function __truthy(value) { return value === true || value === 'true'; }
function __kebabRole(role) { return String(role).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(); }
function __iconSize(el, scope) {
  var v = __controlValue(el, 'size', scope);
  var n = typeof v === 'number' ? v : (typeof v === 'string' && v !== '' ? Number(v) : NaN);
  if (!isFinite(n)) return 24;
  var scale = [20, 24, 28], best = scale[0];
  for (var i = 0; i < scale.length; i++) {
    if (Math.abs(scale[i] - n) < Math.abs(best - n)) best = scale[i];
  }
  return best;
}
function __icon(name, size, colorRole) {
  if (BRAND_ICONS[name]) {
    var bspan = document.createElement('span');
    bspan.className = 'icon';
    bspan.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 100 100" aria-hidden="true">' + BRAND_ICONS[name] + '</svg>';
    return bspan;
  }
  var paths = ICONS[name] || [];
  var span = document.createElement('span');
  span.className = 'icon';
  if (colorRole && span.setAttribute) span.setAttribute('style', 'color: var(--role-' + __kebabRole(colorRole) + ')');
  var svg = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">';
  paths.forEach(function (d) { svg += '<path d="' + d + '"/>'; });
  svg += '</svg>';
  span.innerHTML = svg;
  return span;
}
function __controlValue(el, name, scope) {
  var bound = __binding(el, name, scope);
  if (bound !== undefined) return bound;
  if (el.booleanAttrs.indexOf(name) >= 0) return true;
  return el.attrs[name];
}
function __runChange(el, scope, value) {
  el.eventBindings.forEach(function (ev) {
    if (ev.name !== 'change') return;
    var s = __extend(scope, { $event: value });
    try {
      var e = __parse(ev.expression);
      if (e.type === 'call') { __eval(e, s); return; }
      if (e.type === 'identifier') {
        var fn = s[e.name];
        if (typeof fn === 'function') { fn(value); return; }
        console.warn('preview: change handler ' + e.name + ' is not a method');
        return;
      }
      __eval(e, s);
    } catch (err) { console.warn(err); }
  });
  __render();
}
function __runClose(el, scope) {
  el.eventBindings.forEach(function (ev) {
    if (ev.name !== 'close') return;
    var s = __extend(scope, { $event: undefined });
    try {
      var e = __parse(ev.expression);
      if (e.type === 'call') { __eval(e, s); return; }
      if (e.type === 'identifier') {
        var fn = s[e.name];
        if (typeof fn === 'function') { fn(); return; }
        console.warn('preview: close handler ' + e.name + ' is not a method');
        return;
      }
      __eval(e, s);
    } catch (err) { console.warn(err); }
  });
  __render();
}
// Generic named-event runner (Stage 11), the __runClose shape for the
// events data display adds: (toggle) on panels, (remove) on chips and
// (optionSelected) on autocomplete inputs. The handler receives the
// value as $event, like the controls contract.
function __runEvent(el, scope, name, value) {
  var ran = false;
  el.eventBindings.forEach(function (ev) {
    if (ev.name !== name) return;
    ran = true;
    var s = __extend(scope, { $event: value });
    try {
      var e = __parse(ev.expression);
      if (e.type === 'call') { __eval(e, s); return; }
      if (e.type === 'identifier') {
        var fn = s[e.name];
        if (typeof fn === 'function') { fn(value); return; }
        console.warn('preview: ' + name + ' handler ' + e.name + ' is not a method');
        return;
      }
      __eval(e, s);
    } catch (err) { console.warn(err); }
  });
  if (ran) __render();
  return ran;
}
// Badge (Stage 11), a mirror of badgeTextOf in @rangular-framework/ui: 0 or
// empty hides the badge, a number above 99 shows as 99+.
function __badgeText(value) {
  if (value === undefined || value === null || value === '') return null;
  var n = Number(value);
  if (isFinite(n)) {
    if (n <= 0) return null;
    return n > 99 ? '99+' : String(Math.trunc(n));
  }
  return String(value);
}
function __badgeDot(el, scope) {
  var text = __badgeText(__controlValue(el, 'badge', scope));
  if (text === null) return null;
  var dot = document.createElement('span');
  dot.className = 'badge-dot';
  dot.textContent = text;
  return dot;
}
// The spinner arc (Stage 11): the same path RgSpinner draws in
// @rangular-framework/ui and the static paint draws; a test pins the copies.
var __SPINNER_ARC = 'M 12 3 A 9 9 0 1 1 3 12';
var __screenDepth = 0;
// Date-time helpers (Stage 10). Plain-JS mirrors of @rangular-framework/ui
// datetime.ts: the same parsing, composition, wheel and formatting
// rules, parity-tested against the TypeScript helpers.
var __MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function __pad2(n) { return n < 10 ? '0' + n : '' + n; }
function __daysInMonth(year, month) {
  var lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month === 2) {
    var leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return lengths[month - 1] || 31;
}
function __clampParts(parts) {
  var month = Math.min(12, Math.max(1, Math.trunc(parts.month) || 1));
  var year = Math.trunc(parts.year) || 2000;
  var day = Math.min(__daysInMonth(year, month), Math.max(1, Math.trunc(parts.day) || 1));
  var hour = Math.min(23, Math.max(0, Math.trunc(parts.hour) || 0));
  var minute = Math.min(59, Math.max(0, Math.trunc(parts.minute) || 0));
  return { year: year, month: month, day: day, hour: hour, minute: minute };
}
function __parseParts(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate(), hour: value.getHours(), minute: value.getMinutes() };
  }
  if (typeof value !== 'string') return null;
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(?:Z)?$/.exec(value.replace(/^\s+|\s+$/g, ''));
  if (!m) return null;
  var parts = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: m[4] === undefined ? 0 : Number(m[4]), minute: m[5] === undefined ? 0 : Number(m[5]) };
  if (parts.month < 1 || parts.month > 12) return null;
  if (parts.day < 1 || parts.day > __daysInMonth(parts.year, parts.month)) return null;
  if (parts.hour < 0 || parts.hour > 23 || parts.minute < 0 || parts.minute > 59) return null;
  return parts;
}
function __composeIso(parts) {
  var p = __clampParts(parts);
  return p.year + '-' + __pad2(p.month) + '-' + __pad2(p.day) + 'T' + __pad2(p.hour) + ':' + __pad2(p.minute) + ':00';
}
function __nowParts() {
  var d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
}
function __hour12(parts) { var h = parts.hour % 12; return h === 0 ? 12 : h; }
function __ampm(parts) { return parts.hour < 12 ? 'AM' : 'PM'; }
function __formatParts(parts, mode) {
  var p = __clampParts(parts);
  var date = __MONTH_SHORT[p.month - 1] + ' ' + p.day + ', ' + p.year;
  var time = __hour12(p) + ':' + __pad2(p.minute) + ' ' + __ampm(p);
  if (mode === 'date') return date;
  if (mode === 'time') return time;
  return date + ' ' + time;
}
function __addDays(year, month, day, n) {
  var dt = new Date(Date.UTC(year, month - 1, day + n));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}
function __wheelSpecs(parts, mode, minuteInterval) {
  var p = __clampParts(parts);
  var wheels = [];
  var i, d;
  if (mode === 'date' || mode === 'datetime') {
    var years = [];
    var thisYear = new Date().getFullYear();
    var yStart = Math.min(thisYear - 150, p.year);
    var yEnd = Math.max(thisYear + 150, p.year);
    for (i = yStart; i <= yEnd; i++) years.push({ value: '' + i, label: '' + i });
    wheels.push({ name: 'year', options: years, value: '' + p.year });
    var months = [];
    for (i = 0; i < 12; i++) months.push({ value: '' + (i + 1), label: __MONTH_SHORT[i] });
    wheels.push({ name: 'month', options: months, value: '' + p.month });
    var days = [];
    for (d = 1; d <= __daysInMonth(p.year, p.month); d++) days.push({ value: '' + d, label: '' + d });
    wheels.push({ name: 'day', options: days, value: '' + p.day });
  }
  if (mode === 'time' || mode === 'datetime') {
    var hours = [];
    for (i = 1; i <= 12; i++) hours.push({ value: '' + i, label: '' + i });
    wheels.push({ name: 'hour', options: hours, value: '' + __hour12(p) });
    var step = minuteInterval === 5 ? 5 : 1;
    var snappedMinute = Math.min(60 - step, Math.round(p.minute / step) * step);
    var minutes = [];
    for (i = 0; i < 60; i += step) minutes.push({ value: '' + i, label: __pad2(i) });
    wheels.push({ name: 'minute', options: minutes, value: '' + snappedMinute });
    wheels.push({ name: 'ampm', options: [{ value: 'AM', label: 'AM' }, { value: 'PM', label: 'PM' }], value: __ampm(p) });
  }
  return wheels;
}
function __applyWheel(parts, wheel, value) {
  var p = __clampParts(parts);
  var next, parsed, h12;
  if (wheel === 'month') { next = { year: p.year, month: Number(value), day: p.day, hour: p.hour, minute: p.minute }; return __clampParts(next); }
  if (wheel === 'day') { next = { year: p.year, month: p.month, day: Number(value), hour: p.hour, minute: p.minute }; return __clampParts(next); }
  if (wheel === 'year') { next = { year: Number(value), month: p.month, day: p.day, hour: p.hour, minute: p.minute }; return __clampParts(next); }
  if (wheel === 'hour') {
    h12 = Number(value);
    if (!isFinite(h12)) return p;
    return { year: p.year, month: p.month, day: p.day, hour: (h12 % 12) + (p.hour >= 12 ? 12 : 0), minute: p.minute };
  }
  if (wheel === 'minute') return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: Number(value) || 0 };
  if (wheel === 'ampm') {
    var wantPm = value === 'PM';
    var isPm = p.hour >= 12;
    if (wantPm === isPm) return p;
    return { year: p.year, month: p.month, day: p.day, hour: wantPm ? p.hour + 12 : p.hour - 12, minute: p.minute };
  }
  return p;
}
var __pickerStates = {};
// Input mask (Stage 15). A plain-JS mirror of @rangular-framework/ui
// mask.ts, parity-tested against it: 9 is a digit slot, A a letter
// slot, star any character, everything else a literal that only
// appears once the slot after it is filled.
function __isMaskSlot(ch) { return ch === '9' || ch === 'A' || ch === '*'; }
function __slotAccepts(slot, ch) {
  if (slot === '9') return ch >= '0' && ch <= '9';
  if (slot === 'A') return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
  return true;
}
function __applyMask(raw, pattern) {
  var input = String(raw === undefined || raw === null ? '' : raw);
  pattern = String(pattern || '');
  var filled = [];
  var pi = 0;
  for (var ci = 0; ci < input.length; ci++) {
    var ch = input[ci];
    var consumed = false;
    while (pi < pattern.length && !__isMaskSlot(pattern[pi])) {
      if (pattern[pi] === ch) { consumed = true; pi++; break; }
      pi++;
    }
    if (consumed) continue;
    if (pi >= pattern.length) break;
    if (__slotAccepts(pattern[pi], ch)) { filled.push(ch); pi++; }
  }
  var out = '';
  var pending = '';
  var fi = 0;
  for (var i = 0; i < pattern.length; i++) {
    var p = pattern[i];
    if (__isMaskSlot(p)) {
      if (fi >= filled.length) break;
      out += pending + filled[fi++];
      pending = '';
    } else pending += p;
  }
  return out;
}
// The data palette (Stage 15), a mirror of @rangular-framework/ui palette.ts.
var __SWATCHES = ['#0b57d0', '#1e8e3e', '#f9ab00', '#d93025', '#9334e6', '#e37400', '#12a5af', '#c2185b', '#5f6368', '#80868b', '#202124', '#ffffff'];
// Hex and hsv conversion for the colour picker (Stage 15), a
// plain-JS mirror of the palette helpers in @rangular-framework/ui.
function __hexToHsv(hex) {
  var m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex).trim());
  if (!m) return null;
  var n = parseInt(m[1], 16);
  var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  var h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h: h, s: max === 0 ? 0 : d / max, v: max };
}
function __hsvToHex(hsv) {
  var hh = ((hsv.h % 360) + 360) % 360;
  var c = hsv.v * hsv.s;
  var x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  var mm = hsv.v - c;
  var r = 0, g = 0, b = 0;
  if (hh < 60) { r = c; g = x; } else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; } else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; } else { r = c; b = x; }
  function part(n) { var t = Math.round((n + mm) * 255).toString(16); return t.length < 2 ? '0' + t : t; }
  return '#' + part(r) + part(g) + part(b);
}
// Chart geometry (Stage 15). A plain-JS mirror of @rangular-framework/ui
// chart.ts, parity-tested against it: the same model of shapes,
// serialized to the same SVG the static paint produces.
function __r2(n) { return Math.round(n * 100) / 100; }
function __normalizeChartData(data) {
  if (!Array.isArray(data)) return [];
  var out = [];
  data.forEach(function (item) {
    if (item === null || typeof item !== 'object') return;
    var value = Number(item.value);
    if (!isFinite(value)) return;
    var point = { label: item.label === undefined || item.label === null ? '' : String(item.label), value: value };
    if (typeof item.color === 'string') point.color = item.color;
    out.push(point);
  });
  return out;
}
function __chartColor(point, index, palette) {
  if (point.color !== undefined && point.color !== null) return point.color;
  var c = palette[index % Math.max(palette.length, 1)];
  return c === undefined || c === null ? '#000000' : c;
}
function __mixHex(hex, other, frac) {
  var m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  var o = /^#([0-9a-fA-F]{6})$/.exec(other);
  if (!m || !o) return hex;
  var a = parseInt(m[1], 16);
  var b = parseInt(o[1], 16);
  var ch = function (shift) { return Math.round(((a >> shift) & 255) * (1 - frac) + ((b >> shift) & 255) * frac); };
  return '#' + ((1 << 24) + (ch(16) << 16) + (ch(8) << 8) + ch(0)).toString(16).slice(1);
}
function __chartModel(type, data, width, height, palette, labelColor) {
  var points = __normalizeChartData(data);
  var w = Math.max(40, Math.floor(width) || 40);
  var plotH = Math.max(40, Math.floor(height) || 40);
  var shapes = [];
  if (!points.length) return { width: w, height: plotH, shapes: shapes };
  if (type === 'pie') {
    var total = 0;
    points.forEach(function (p) { total += Math.max(0, p.value); });
    var r = Math.min(w, plotH) / 2;
    var cx = w / 2;
    var cy = plotH / 2;
    var angle = -90;
    points.forEach(function (p, i) {
      var frac = total > 0 ? Math.max(0, p.value) / total : 0;
      var sweep = frac * 360;
      var fill = __chartColor(p, i, palette);
      if (frac > 0) {
        if (frac >= 0.9999) {
          shapes.push({ kind: 'circle', cx: __r2(cx), cy: __r2(cy), r: __r2(r), fill: fill });
        } else {
          var a0 = angle * Math.PI / 180;
          var a1 = (angle + sweep) * Math.PI / 180;
          var x0 = cx + r * Math.cos(a0);
          var y0 = cy + r * Math.sin(a0);
          var x1 = cx + r * Math.cos(a1);
          var y1 = cy + r * Math.sin(a1);
          var large = sweep > 180 ? 1 : 0;
          shapes.push({
            kind: 'path',
            d: 'M ' + __r2(cx) + ' ' + __r2(cy) + ' L ' + __r2(x0) + ' ' + __r2(y0) + ' A ' + __r2(r) + ' ' + __r2(r) + ' 0 ' + large + ' 1 ' + __r2(x1) + ' ' + __r2(y1) + ' Z',
            fill: fill,
          });
        }
      }
      angle += sweep;
    });
    points.forEach(function (p, i) {
      var y = plotH + 6 + i * 18;
      shapes.push({ kind: 'rect', x: 0, y: __r2(y), width: 10, height: 10, fill: __chartColor(p, i, palette) });
      shapes.push({ kind: 'text', x: 16, y: __r2(y + 10), text: p.label + ' ' + p.value, fill: labelColor, size: 12, anchor: 'start' });
    });
    return { width: w, height: plotH + 6 + points.length * 18, shapes: shapes };
  }
  if (type === 'line') {
    var values = points.map(function (p) { return p.value; });
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    if (min === max) { min -= 1; max += 1; }
    var stroke = __chartColor(points[0], 0, palette);
    var coords = points.map(function (p, i) {
      var x = points.length === 1 ? w / 2 : i * w / (points.length - 1);
      var y = plotH - (p.value - min) / (max - min) * (plotH - 8) - 4;
      return { x: __r2(x), y: __r2(y) };
    });
    var d = coords.map(function (c, i) { return (i === 0 ? 'M' : 'L') + ' ' + c.x + ' ' + c.y; }).join(' ');
    shapes.push({ kind: 'path', d: d, stroke: stroke, strokeWidth: 2 });
    coords.forEach(function (c) { shapes.push({ kind: 'circle', cx: c.x, cy: c.y, r: 3, fill: stroke }); });
    points.forEach(function (p, i) {
      shapes.push({ kind: 'text', x: coords[i].x, y: plotH + 14, text: p.label, fill: labelColor, size: 12, anchor: 'middle' });
    });
    return { width: w, height: plotH + 18, shapes: shapes };
  }
  var barValues = [1];
  points.forEach(function (p) { barValues.push(Math.max(0, p.value)); });
  var barMax = Math.max.apply(null, barValues);
  var slot = w / points.length;
  var barW = slot * 0.6;
  points.forEach(function (p, i) {
    var v = Math.max(0, p.value);
    var h = v / barMax * (plotH - 4);
    var x = slot * i + slot * 0.2;
    var y = plotH - h;
    var colour = __chartColor(p, i, palette);
    if (h > 0) {
      var r = Math.min(6, barW / 2, h / 2);
      var top = 'M ' + __r2(x) + ' ' + __r2(y + h) + ' L ' + __r2(x) + ' ' + __r2(y + r) + ' Q ' + __r2(x) + ' ' + __r2(y) + ' ' + __r2(x + r) + ' ' + __r2(y) + ' L ' + __r2(x + barW - r) + ' ' + __r2(y) + ' Q ' + __r2(x + barW) + ' ' + __r2(y) + ' ' + __r2(x + barW) + ' ' + __r2(y + r);
      shapes.push({ kind: 'path', d: top + ' L ' + __r2(x + barW) + ' ' + __r2(y + h) + ' Z', fill: __mixHex(colour, '#ffffff', 0.45), stroke: colour, strokeWidth: 1 });
      var gh = Math.max(0, h * 0.45);
      if (gh > 1) shapes.push({ kind: 'path', d: top + ' L ' + __r2(x + barW) + ' ' + __r2(y + gh) + ' L ' + __r2(x) + ' ' + __r2(y + gh) + ' Z', fill: __mixHex(colour, '#ffffff', 0.72) });
    }
    shapes.push({ kind: 'text', x: __r2(slot * i + slot / 2), y: plotH + 14, text: p.label, fill: labelColor, size: 12, anchor: 'middle' });
  });
  return { width: w, height: plotH + 18, shapes: shapes };
}
function __chartSvg(model) {
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var s = '<svg width="' + model.width + '" height="' + model.height + '" viewBox="0 0 ' + model.width + ' ' + model.height + '">';
  model.shapes.forEach(function (sh) {
    if (sh.kind === 'rect') s += '<rect x="' + sh.x + '" y="' + sh.y + '" width="' + sh.width + '" height="' + sh.height + '" fill="' + sh.fill + '"/>';
    else if (sh.kind === 'path') s += '<path d="' + sh.d + '" fill="' + (sh.fill || 'none') + '"' + (sh.stroke ? ' stroke="' + sh.stroke + '" stroke-width="' + sh.strokeWidth + '"' : '') + '/>';
    else if (sh.kind === 'circle') s += '<circle cx="' + sh.cx + '" cy="' + sh.cy + '" r="' + sh.r + '" fill="' + sh.fill + '"/>';
    else s += '<text x="' + sh.x + '" y="' + sh.y + '" fill="' + sh.fill + '" font-size="' + sh.size + '"' + (sh.anchor === 'middle' ? ' text-anchor="middle"' : '') + '>' + esc(sh.text) + '</text>';
  });
  return s + '</svg>';
}
function __buildPicker(el, scope, path) {
  var modeAttr = __attr(el, 'mode', scope);
  var mode = modeAttr === 'date' || modeAttr === 'time' ? modeAttr : 'datetime';
  var rawValue = __controlValue(el, 'value', scope);
  var current = __parseParts(rawValue) || __nowParts();
  var intervalRaw = Number(__controlValue(el, 'minuteInterval', scope));
  var interval = intervalRaw === 5 ? 5 : 1;
  var wrap = document.createElement('div');
  wrap.className = 'field';
  var label = __attr(el, 'label', scope);
  if (label) {
    var labelEl = document.createElement('span');
    labelEl.className = 'field-label';
    labelEl.textContent = String(label);
    wrap.appendChild(labelEl);
  }
  var box = document.createElement('div');
  box.className = 'picker-box';
  var valueEl = document.createElement('span');
  valueEl.className = 'picker-value';
  valueEl.textContent = __formatParts(current, mode);
  box.appendChild(valueEl);
  box.appendChild(__icon('calendar', 20, 'textMuted'));
  box.addEventListener('click', function () {
    var pending = __parseParts(__controlValue(el, 'value', scope)) || __nowParts();
    if (interval === 5) {
      pending.minute = Math.min(55, Math.round(pending.minute / 5) * 5);
    }
    __pickerStates[path] = { pending: pending, step: 'date' };
    __render();
  });
  wrap.appendChild(box);
  var pickerState = __pickerStates[path];
  if (pickerState) wrap.appendChild(__buildPickerSheet(el, scope, path, mode, interval, pickerState));
  return wrap;
}
// The wheels always open centred in a dialog panel, exactly as
// in the generated app (the sheet form was removed, 2026-11-20).
// Datetime runs two steps in that modal: the date wheels with
// Next, then the time wheels with Back and Done.
function __buildPickerSheet(el, scope, path, mode, interval, pickerState) {
  var overlay = document.createElement('div');
  overlay.className = 'overlay overlay-center';
  var backdrop = document.createElement('div');
  backdrop.className = 'overlay-backdrop';
  backdrop.addEventListener('click', function () {
    delete __pickerStates[path];
    __render();
  });
  overlay.appendChild(backdrop);
  var sheet = document.createElement('section');
  sheet.className = 'dialog';
  var twoStep = mode === 'datetime';
  var step = pickerState.step || 'date';
  var head = document.createElement('div');
  head.className = 'picker-head';
  var cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'picker-head-btn';
  if (twoStep && step === 'time') {
    cancel.textContent = 'Back';
    cancel.addEventListener('click', function () {
      var st = __pickerStates[path];
      if (!st) return;
      st.step = 'date';
      __render();
    });
  } else {
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', function () {
      delete __pickerStates[path];
      __render();
    });
  }
  head.appendChild(cancel);
  var headTitle = document.createElement('span');
  headTitle.className = 'picker-head-title';
  var label = __attr(el, 'label', scope);
  headTitle.textContent = label ? String(label) : 'Choose';
  head.appendChild(headTitle);
  var done = document.createElement('button');
  done.type = 'button';
  done.className = 'picker-head-btn picker-head-done';
  if (twoStep && step === 'date') {
    done.textContent = 'Next';
    done.addEventListener('click', function () {
      var st = __pickerStates[path];
      if (!st) return;
      st.step = 'time';
      __render();
    });
  } else {
    done.textContent = 'Done';
    done.addEventListener('click', function () {
      var st = __pickerStates[path];
      if (!st) return;
      var iso = __composeIso(st.pending);
      delete __pickerStates[path];
      __runChange(el, scope, iso);
    });
  }
  head.appendChild(done);
  sheet.appendChild(head);
  var wheels = document.createElement('div');
  wheels.className = 'wheels';
  __wheelSpecs(pickerState.pending, mode, interval).filter(function (spec) {
    if (!twoStep) return true;
    return step === 'date' ? ['month', 'day', 'year'].indexOf(spec.name) >= 0 : ['hour', 'minute', 'ampm'].indexOf(spec.name) >= 0;
  }).forEach(function (spec) {
    var wheel = document.createElement('div');
    wheel.className = 'wheel';
    wheel.setAttribute('data-wheel', spec.name);
    spec.options.forEach(function (option) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'wheel-value' + (option.value === spec.value ? ' selected' : '');
      item.textContent = option.label;
      item.setAttribute('data-value', option.value);
      item.addEventListener('click', function () {
        var st = __pickerStates[path];
        if (!st) return;
        st.pending = __applyWheel(st.pending, spec.name, option.value);
        __render();
      });
      wheel.appendChild(item);
    });
    wheels.appendChild(wheel);
  });
  sheet.appendChild(wheels);
  overlay.appendChild(sheet);
  return overlay;
}
function __overlayShell(el, scope, path, form, kids, kind) {
  var open = __controlValue(el, 'open', scope);
  if (open !== undefined && !__truthy(open)) return [];
  var overlay = document.createElement('div');
  overlay.className = 'overlay' + (kind === 'dialog' ? ' overlay-center' : kind === 'drawer' ? ' overlay-left' : '');
  var backdrop = document.createElement('div');
  backdrop.className = 'overlay-backdrop';
  backdrop.addEventListener('click', function () { __runClose(el, scope); });
  overlay.appendChild(backdrop);
  var panel = document.createElement('section');
  panel.className = kind;
  if (kind === 'sheet') {
    var handle = document.createElement('div');
    handle.className = 'sheet-handle';
    panel.appendChild(handle);
  }
  if (kind === 'dialog') {
    var title = __attr(el, 'title', scope);
    if (title) {
      var titleEl = document.createElement('div');
      titleEl.className = 'dialog-title';
      titleEl.textContent = String(title);
      panel.appendChild(titleEl);
    }
  }
  kids.forEach(function (k) { panel.appendChild(k); });
  overlay.appendChild(panel);
  return [overlay];
}
// Snackbar runtime (Stage 10). A plain-JS mirror of the runtime
// SnackBar service: one current bar, an auto-dismiss timer when the
// host environment provides timers, and action callbacks on the ref
// returned by open(). The preview tests dismiss through the action
// rather than waiting for real time.
var __snackState = null;
var __snackRef = null;
var __snackTimer = null;
function __snackClearTimer() {
  if (__snackTimer !== null && typeof clearTimeout === 'function') clearTimeout(__snackTimer);
  __snackTimer = null;
}
function __snackDismiss() {
  if (!__snackState) return;
  __snackClearTimer();
  __snackState = null;
  __snackRef = null;
}
function __snackPressAction() {
  var ref = __snackRef;
  __snackDismiss();
  if (ref) ref.__fire();
  __render();
}
var __snackBarObj = {
  open: function (message, actionLabel, durationMs) {
    __snackClearTimer();
    var callbacks = [];
    var ref = {
      onAction: function (cb) { callbacks.push(cb); return ref; },
      dismiss: function () {
        if (__snackRef === ref) { __snackDismiss(); __render(); }
      },
      __fire: function () { callbacks.slice().forEach(function (cb) { cb(); }); }
    };
    __snackRef = ref;
    var duration = durationMs === undefined ? 4000 : durationMs;
    __snackState = { message: String(message), actionLabel: actionLabel, durationMs: duration };
    if (duration > 0 && typeof setTimeout === 'function') {
      __snackTimer = setTimeout(function () { __snackDismiss(); __render(); }, duration);
    }
    return ref;
  }
};
function __buildSnackbar(host) {
  if (!__snackState || !host || !host.appendChild) return;
  var bar = document.createElement('div');
  bar.className = 'snackbar';
  var text = document.createElement('span');
  text.className = 'snackbar-text';
  text.textContent = __snackState.message;
  bar.appendChild(text);
  if (__snackState.actionLabel) {
    var action = document.createElement('button');
    action.type = 'button';
    action.className = 'snackbar-action';
    action.textContent = String(__snackState.actionLabel).toUpperCase();
    action.addEventListener('click', function () { __snackPressAction(); });
    bar.appendChild(action);
  }
  host.appendChild(bar);
}
// Forms runtime (Stage 8). Plain-JS mirrors of the @rangular-framework/runtime
// --- Mini RxJS (RxJS adoption) ---------------------------------------
// Generated apps use the real rxjs package; the preview page cannot
// load it, so the page carries this small faithful mirror of the
// pieces apps use: Observable, Subject, BehaviorSubject,
// ReplaySubject, AsyncSubject, the common operators as the
// standalone functions user code imports (map, filter, tap, take,
// switchMap, catchError, distinctUntilChanged, debounceTime) and
// of(). The semantics match the real library for these pieces:
// subscribe takes a next, error and complete triple or an observer
// object, pipe composes operators left to right, unsubscribing runs
// the source teardown, a Subject multicasts to its current
// subscribers, and a BehaviorSubject replays its current value to a
// new subscriber.
function __rxTeardown(t) {
  if (!t) return;
  if (typeof t === 'function') t();
  else if (typeof t.unsubscribe === 'function') t.unsubscribe();
}
function __RxSubscription(teardown) {
  this.closed = false;
  this.__teardowns = [];
  if (teardown) this.__teardowns.push(teardown);
}
__RxSubscription.prototype.add = function (t) {
  if (!t) return;
  if (this.closed) { __rxTeardown(t); return; }
  this.__teardowns.push(t);
};
__RxSubscription.prototype.unsubscribe = function () {
  if (this.closed) return;
  this.closed = true;
  var ts = this.__teardowns;
  this.__teardowns = [];
  ts.forEach(__rxTeardown);
};
function __rxObserver(next, error, complete) {
  if (next && typeof next === 'object') return next;
  return {
    next: typeof next === 'function' ? next : undefined,
    error: typeof error === 'function' ? error : undefined,
    complete: typeof complete === 'function' ? complete : undefined
  };
}
function __rxSafe(observer, sub) {
  var stopped = false;
  return {
    next: function (v) { if (!stopped && !sub.closed && observer.next) observer.next(v); },
    error: function (e) {
      if (stopped || sub.closed) return;
      stopped = true;
      try { if (observer.error) observer.error(e); } finally { sub.unsubscribe(); }
    },
    complete: function () {
      if (stopped || sub.closed) return;
      stopped = true;
      try { if (observer.complete) observer.complete(); } finally { sub.unsubscribe(); }
    }
  };
}
function Observable(subscribeFn) { this.__subscribeFn = subscribeFn; }
Observable.prototype.subscribe = function (next, error, complete) {
  var sub = new __RxSubscription();
  var dest = __rxSafe(__rxObserver(next, error, complete), sub);
  var teardown;
  try { teardown = this.__subscribeFn ? this.__subscribeFn(dest) : undefined; }
  catch (e) { dest.error(e); }
  sub.add(teardown);
  return sub;
};
Observable.prototype.pipe = function () {
  var src = this;
  for (var i = 0; i < arguments.length; i++) src = arguments[i](src);
  return src;
};
function Subject() {
  Observable.call(this);
  this.__observers = [];
  this.__stopped = false;
  this.__hasError = false;
  this.__errorValue = undefined;
  var self = this;
  this.__subscribeFn = function (dest) {
    if (self.__hasError) { dest.error(self.__errorValue); return undefined; }
    if (self.__stopped) { dest.complete(); return undefined; }
    self.__observers.push(dest);
    return function () {
      var i = self.__observers.indexOf(dest);
      if (i >= 0) self.__observers.splice(i, 1);
    };
  };
}
Subject.prototype = Object.create(Observable.prototype);
Subject.prototype.next = function (v) {
  if (this.__stopped || this.__hasError) return;
  this.__observers.slice().forEach(function (o) { o.next(v); });
};
Subject.prototype.error = function (e) {
  if (this.__stopped || this.__hasError) return;
  this.__hasError = true;
  this.__errorValue = e;
  var obs = this.__observers;
  this.__observers = [];
  obs.forEach(function (o) { o.error(e); });
};
Subject.prototype.complete = function () {
  if (this.__stopped || this.__hasError) return;
  this.__stopped = true;
  var obs = this.__observers;
  this.__observers = [];
  obs.forEach(function (o) { o.complete(); });
};
function BehaviorSubject(seed) {
  Subject.call(this);
  this.__value = seed;
  var self = this;
  var subjectSubscribe = this.__subscribeFn;
  this.__subscribeFn = function (dest) {
    var teardown = subjectSubscribe(dest);
    if (!self.__stopped && !self.__hasError) dest.next(self.__value);
    return teardown;
  };
}
BehaviorSubject.prototype = Object.create(Subject.prototype);
BehaviorSubject.prototype.next = function (v) {
  this.__value = v;
  Subject.prototype.next.call(this, v);
};
BehaviorSubject.prototype.getValue = function () { return this.__value; };
function ReplaySubject(bufferSize) {
  Subject.call(this);
  this.__buffer = [];
  this.__bufferSize = bufferSize === undefined ? Infinity : bufferSize;
  var self = this;
  var subjectSubscribe = this.__subscribeFn;
  this.__subscribeFn = function (dest) {
    if (self.__stopped || self.__hasError) {
      self.__buffer.slice().forEach(function (v) { dest.next(v); });
      return subjectSubscribe(dest);
    }
    var teardown = subjectSubscribe(dest);
    self.__buffer.slice().forEach(function (v) { dest.next(v); });
    return teardown;
  };
}
ReplaySubject.prototype = Object.create(Subject.prototype);
ReplaySubject.prototype.next = function (v) {
  this.__buffer.push(v);
  while (this.__buffer.length > this.__bufferSize) this.__buffer.shift();
  Subject.prototype.next.call(this, v);
};
function AsyncSubject() {
  Subject.call(this);
  this.__last = undefined;
  this.__hasLast = false;
}
AsyncSubject.prototype = Object.create(Subject.prototype);
AsyncSubject.prototype.next = function (v) { this.__last = v; this.__hasLast = true; };
AsyncSubject.prototype.complete = function () {
  if (this.__hasLast) Subject.prototype.next.call(this, this.__last);
  Subject.prototype.complete.call(this);
};
function map(fn) {
  return function (source) {
    return new Observable(function (dest) {
      var inner = source.subscribe({
        next: function (v) { var r; try { r = fn(v); } catch (e) { dest.error(e); return; } dest.next(r); },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function filter(fn) {
  return function (source) {
    return new Observable(function (dest) {
      var inner = source.subscribe({
        next: function (v) { var keep; try { keep = fn(v); } catch (e) { dest.error(e); return; } if (keep) dest.next(v); },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function tap(fn) {
  return function (source) {
    return new Observable(function (dest) {
      var inner = source.subscribe({
        next: function (v) { try { fn(v); } catch (e) { dest.error(e); return; } dest.next(v); },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function take(count) {
  return function (source) {
    return new Observable(function (dest) {
      if (count <= 0) { dest.complete(); return undefined; }
      var seen = 0;
      var inner = source.subscribe({
        next: function (v) {
          seen++;
          dest.next(v);
          if (seen >= count) dest.complete();
        },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function distinctUntilChanged() {
  return function (source) {
    return new Observable(function (dest) {
      var has = false;
      var prev;
      var inner = source.subscribe({
        next: function (v) { if (!has || v !== prev) { has = true; prev = v; dest.next(v); } },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function debounceTime(ms) {
  return function (source) {
    return new Observable(function (dest) {
      var timer = null;
      var pending;
      var hasPending = false;
      var inner = source.subscribe({
        next: function (v) {
          pending = v;
          hasPending = true;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(function () {
            timer = null;
            if (hasPending) { hasPending = false; dest.next(pending); }
          }, ms);
        },
        error: function (e) { dest.error(e); },
        complete: function () {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          if (hasPending) { hasPending = false; dest.next(pending); }
          dest.complete();
        }
      });
      return function () { if (timer !== null) clearTimeout(timer); inner.unsubscribe(); };
    });
  };
}
function switchMap(fn) {
  return function (source) {
    return new Observable(function (dest) {
      var innerSub = null;
      var outerDone = false;
      var outer = source.subscribe({
        next: function (v) {
          var innerObs;
          try { innerObs = fn(v); } catch (e) { dest.error(e); return; }
          if (innerSub) innerSub.unsubscribe();
          innerSub = innerObs.subscribe({
            next: function (iv) { dest.next(iv); },
            error: function (e) { dest.error(e); },
            complete: function () { innerSub = null; if (outerDone) dest.complete(); }
          });
        },
        error: function (e) { dest.error(e); },
        complete: function () { outerDone = true; if (!innerSub) dest.complete(); }
      });
      return function () { outer.unsubscribe(); if (innerSub) innerSub.unsubscribe(); };
    });
  };
}
function catchError(fn) {
  return function (source) {
    return new Observable(function (dest) {
      var recovery = null;
      var inner = source.subscribe({
        next: function (v) { dest.next(v); },
        error: function (e) {
          var nextObs;
          try { nextObs = fn(e); } catch (e2) { dest.error(e2); return; }
          recovery = nextObs.subscribe({
            next: function (v) { dest.next(v); },
            error: function (e2) { dest.error(e2); },
            complete: function () { dest.complete(); }
          });
        },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); if (recovery) recovery.unsubscribe(); };
    });
  };
}
function of() {
  var values = Array.prototype.slice.call(arguments);
  return new Observable(function (dest) {
    values.forEach(function (v) { dest.next(v); });
    dest.complete();
    return undefined;
  });
}
function scan(fn, seed) {
  return function (source) {
    return new Observable(function (dest) {
      var acc = seed;
      var inner = source.subscribe({
        next: function (v) { try { acc = fn(acc, v); } catch (e) { dest.error(e); return; } dest.next(acc); },
        error: function (e) { dest.error(e); },
        complete: function () { dest.complete(); }
      });
      return function () { inner.unsubscribe(); };
    });
  };
}
function interval(ms) {
  return new Observable(function (dest) {
    var n = 0;
    var id = setInterval(function () { dest.next(n); n++; }, ms);
    return function () { clearInterval(id); };
  });
}

// forms core (Validators, FormControl, FormGroup semantics and error
// shapes), plus the mini evaluator for form field initializers and the
// ngModel ref builder. The preview never uses eval on author code: the
// initializer shapes are parsed by hand, like everything else here.
function __isEmptyValue(v) {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
}
function __valueLength(v) {
  return (typeof v === 'string' || Array.isArray(v)) ? v.length : String(v).length;
}
var __Validators = {
  required: function (v) { return __isEmptyValue(v) ? { required: true } : null; },
  minLength: function (n) {
    return function (v) {
      if (__isEmptyValue(v)) return null;
      var len = __valueLength(v);
      return len < n ? { minlength: { requiredLength: n, actualLength: len } } : null;
    };
  },
  maxLength: function (n) {
    return function (v) {
      if (__isEmptyValue(v)) return null;
      var len = __valueLength(v);
      return len > n ? { maxlength: { requiredLength: n, actualLength: len } } : null;
    };
  },
  email: function (v) {
    if (__isEmptyValue(v)) return null;
    return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(String(v)) ? null : { email: true };
  },
  pattern: function (p) {
    var rp = String(p);
    if (rp.charAt(0) !== '^') rp = '^' + rp;
    if (rp.charAt(rp.length - 1) !== '$') rp = rp + '$';
    var re = new RegExp(rp);
    return function (v) {
      if (__isEmptyValue(v)) return null;
      return re.test(String(v)) ? null : { pattern: { requiredPattern: rp, actualValue: v } };
    };
  }
};
function __validateValue(value, fns) {
  var merged = null;
  (fns || []).forEach(function (fn) {
    var errs = fn(value);
    if (errs) {
      merged = merged || {};
      Object.keys(errs).forEach(function (k) { merged[k] = errs[k]; });
    }
  });
  return merged;
}
function __validatorsOf(el, scope) {
  var fns = [];
  function argOf(attr, binding) {
    var b = __binding(el, binding, scope);
    if (b !== undefined) return b;
    var a = el.attrs[attr];
    if (a === undefined) return undefined;
    return isNaN(Number(a)) ? a : Number(a);
  }
  if (el.booleanAttrs.indexOf('required') >= 0
    || (el.attrs['required'] !== undefined && el.attrs['required'] !== 'false')) fns.push(__Validators.required);
  var min = argOf('minlength', 'minlength');
  if (min !== undefined) fns.push(__Validators.minLength(min));
  var max = argOf('maxlength', 'maxlength');
  if (max !== undefined) fns.push(__Validators.maxLength(max));
  if (el.booleanAttrs.indexOf('email') >= 0
    || (el.attrs['email'] !== undefined && el.attrs['email'] !== 'false')) fns.push(__Validators.email);
  var pat = argOf('pattern', 'pattern');
  if (pat !== undefined) fns.push(__Validators.pattern(pat));
  return fns;
}
function __makeControl(args) {
  var spec = args.length > 1 ? args[1] : null;
  var changes = new Subject();
  var c = {
    value: args.length ? args[0] : null,
    touched: false,
    dirty: false,
    errors: null,
    valueChanges: changes,
    __validators: spec === null || spec === undefined ? [] : (Array.isArray(spec) ? spec : [spec]),
    setValue: function (v) {
      c.value = v;
      c.dirty = true;
      c.errors = __validateValue(c.value, c.__validators);
      changes.next(v);
    },
    patchValue: function (v) { c.setValue(v); },
    markAsTouched: function () { c.touched = true; },
    markAllAsTouched: function () { c.touched = true; }
  };
  c.errors = __validateValue(c.value, c.__validators);
  Object.defineProperty(c, 'valid', { get: function () { return c.errors === null; } });
  Object.defineProperty(c, 'invalid', { get: function () { return c.errors !== null; } });
  return c;
}
function __makeGroup(controls) {
  var g = {
    controls: controls || {},
    get: function (name) { return g.controls[name]; },
    markAllAsTouched: function () {
      Object.keys(g.controls).forEach(function (k) {
        var c = g.controls[k];
        if (c.markAllAsTouched) c.markAllAsTouched();
        else if (c.markAsTouched) c.markAsTouched();
      });
    },
    setValue: function (value) {
      Object.keys(value || {}).forEach(function (k) {
        if (g.controls[k]) __setNodeValue(g.controls[k], value[k]);
      });
    },
    patchValue: function (value) {
      Object.keys(value || {}).forEach(function (k) {
        if (g.controls[k]) __setNodeValue(g.controls[k], value[k]);
      });
    }
  };
  Object.defineProperty(g, 'value', {
    get: function () {
      var out = {};
      Object.keys(g.controls).forEach(function (k) { out[k] = g.controls[k].value; });
      return out;
    }
  });
  Object.defineProperty(g, 'valid', {
    get: function () {
      return Object.keys(g.controls).every(function (k) { return g.controls[k].valid; });
    }
  });
  Object.defineProperty(g, 'invalid', { get: function () { return !g.valid; } });
  Object.defineProperty(g, 'touched', {
    get: function () {
      return Object.keys(g.controls).some(function (k) { return g.controls[k].touched; });
    }
  });
  g.valueChanges = new Observable(function (dest) {
    var subs = Object.keys(g.controls).map(function (k) {
      return g.controls[k].valueChanges.subscribe(function () { dest.next(g.value); });
    });
    return function () { subs.forEach(function (s) { s.unsubscribe(); }); };
  });
  return g;
}
function __setNodeValue(node, v) {
  if (node && node.setValue) node.setValue(v);
}
function __makeArray(controls) {
  var changes = new Subject();
  var watched = [];
  function watch(c) {
    if (c && c.valueChanges) watched.push({ c: c, sub: c.valueChanges.subscribe(function () { changes.next(a.value); }) });
  }
  function unwatch(c) {
    for (var i = watched.length - 1; i >= 0; i--) {
      if (watched[i].c === c) { watched[i].sub.unsubscribe(); watched.splice(i, 1); }
    }
  }
  var a = {
    controls: controls || [],
    valueChanges: changes,
    at: function (i) { return a.controls[i]; },
    push: function (c) { a.controls.push(c); watch(c); changes.next(a.value); },
    insert: function (i, c) { a.controls.splice(i, 0, c); watch(c); changes.next(a.value); },
    removeAt: function (i) { var gone = a.controls.splice(i, 1)[0]; if (gone) unwatch(gone); changes.next(a.value); },
    clear: function () { a.controls.forEach(unwatch); a.controls.length = 0; changes.next(a.value); },
    markAllAsTouched: function () {
      a.controls.forEach(function (c) {
        if (c.markAllAsTouched) c.markAllAsTouched();
        else if (c.markAsTouched) c.markAsTouched();
      });
    },
    setValue: function (values) {
      a.controls.forEach(function (c, i) { __setNodeValue(c, (values || [])[i]); });
    },
    patchValue: function (values) {
      (values || []).forEach(function (v, i) {
        if (i < a.controls.length) __setNodeValue(a.controls[i], v);
      });
    }
  };
  Object.defineProperty(a, 'length', { get: function () { return a.controls.length; } });
  Object.defineProperty(a, 'value', {
    get: function () { return a.controls.map(function (c) { return c.value; }); }
  });
  Object.defineProperty(a, 'valid', {
    get: function () { return a.controls.every(function (c) { return c.valid; }); }
  });
  Object.defineProperty(a, 'invalid', { get: function () { return !a.valid; } });
  Object.defineProperty(a, 'errors', { get: function () { return null; } });
  Object.defineProperty(a, 'touched', {
    get: function () { return a.controls.some(function (c) { return c.touched; }); }
  });
  Object.defineProperty(a, 'dirty', {
    get: function () { return a.controls.some(function (c) { return c.dirty; }); }
  });
  a.controls.forEach(watch);
  return a;
}
// FormBuilder mirrors: a config entry that is already a node (it
// exposes controls) passes through, a plain array is the tuple
// [initialValue, validators], anything else is a control's value.
function __builderControl(entry) {
  if (entry && typeof entry === 'object' && entry.controls !== undefined) return entry;
  if (Array.isArray(entry)) {
    return __makeControl([entry.length ? entry[0] : null, entry.length > 1 ? entry[1] : undefined]);
  }
  return __makeControl([entry === undefined ? null : entry]);
}
function __builderGroup(config) {
  var controls = {};
  Object.keys(config || {}).forEach(function (k) { controls[k] = __builderControl(config[k]); });
  return __makeGroup(controls);
}
function __builderArray(entries) {
  return __makeArray((entries || []).map(__builderControl));
}
var __FormBuilder = {
  group: function (config) { return __builderGroup(config); },
  control: function (initial, validators) { return __makeControl([initial, validators]); },
  array: function (entries) { return __builderArray(entries); }
};
// The class names as page globals, so translated method bodies that
// construct rows (new FormControl('') in an add-row handler) run
// against the mirrors, and a FormBuilder injection resolves to the
// mirror builder. Validators is aliased for the same reason.
function FormControl(initial, validators) { return __makeControl([initial, validators]); }
function FormGroup(controls) { return __makeGroup(controls); }
function FormArray(controls) { return __makeArray(controls || []); }
function FormBuilder() { return __FormBuilder; }
var Validators = __Validators;
function __evalFormInit(src) {
  var s = String(src), i = 0;
  function ws() { while (i < s.length && /\s/.test(s[i])) i++; }
  function parseArgs() {
    ws();
    var args = [];
    if (s[i] === '(') {
      i++;
      ws();
      if (s[i] !== ')') {
        for (;;) {
          args.push(parseValue());
          ws();
          if (s[i] === ',') { i++; ws(); if (s[i] === ')') break; continue; }
          break;
        }
      }
      ws();
      if (s[i] === ')') i++;
    }
    return args;
  }
  function parseValue() {
    ws();
    var ch = s[i];
    if (ch === "'" || ch === '"') {
      var j = i + 1, v = '';
      while (j < s.length && s[j] !== ch) {
        if (s[j] === '\\' && j + 1 < s.length) { v += s[j + 1]; j += 2; }
        else { v += s[j]; j++; }
      }
      i = j + 1;
      return v;
    }
    if (ch === '[') {
      i++;
      var arr = [];
      ws();
      if (s[i] !== ']') {
        for (;;) {
          arr.push(parseValue());
          ws();
          if (s[i] === ',') { i++; ws(); if (s[i] === ']') break; continue; }
          break;
        }
      }
      ws();
      if (s[i] === ']') i++;
      return arr;
    }
    if (ch === '{') {
      i++;
      var obj = {};
      ws();
      if (s[i] !== '}') {
        for (;;) {
          ws();
          if (s[i] === '}') break;
          var key;
          if (s[i] === "'" || s[i] === '"') key = parseValue();
          else {
            var km = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
            if (!km) throw new Error('preview: bad key in form initializer');
            key = km[0];
            i += km[0].length;
          }
          ws();
          if (s[i] === ':') i++;
          obj[key] = parseValue();
          ws();
          if (s[i] === ',') { i++; continue; }
          break;
        }
      }
      ws();
      if (s[i] === '}') i++;
      return obj;
    }
    if (s.substr(i, 3) === 'new' && !/[A-Za-z0-9_$]/.test(s[i + 3] || '')) {
      i += 3;
      ws();
      var nm = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
      if (!nm) throw new Error('preview: bad form initializer');
      i += nm[0].length;
      var args = parseArgs();
      if (nm[0] === 'FormControl') return __makeControl(args);
      if (nm[0] === 'FormGroup') return __makeGroup(args[0]);
      if (nm[0] === 'FormArray') return __makeArray(args[0]);
      throw new Error('preview: unsupported form initializer ' + nm[0]);
    }
    var idm = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
    if (idm) {
      var name = idm[0];
      i += name.length;
      if (name === 'true') return true;
      if (name === 'false') return false;
      if (name === 'null') return null;
      if (name === 'this') {
        ws();
        if (s[i] === '.') {
          i++; ws();
          var depm = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
          if (depm) { i += depm[0].length; ws(); }
          if (s[i] === '.') {
            i++; ws();
            var mm = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
            if (mm) {
              i += mm[0].length;
              var bargs = parseArgs();
              if (mm[0] === 'group') return __builderGroup(bargs[0]);
              if (mm[0] === 'control') return __makeControl(bargs);
              if (mm[0] === 'array') return __builderArray(bargs[0]);
            }
          }
        }
        throw new Error('preview: unsupported this expression in form initializer');
      }
      if (name === 'Validators') {
        ws();
        if (s[i] === '.') {
          i++;
          var vm = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
          if (!vm) throw new Error('preview: bad Validators reference');
          i += vm[0].length;
          ws();
          if (s[i] === '(') {
            var vargs = parseArgs();
            return __Validators[vm[0]].apply(null, vargs);
          }
          return __Validators[vm[0]];
        }
      }
      throw new Error('preview: unsupported identifier in form initializer: ' + name);
    }
    var num = /^-?\d+(\.\d+)?/.exec(s.slice(i));
    if (num) { i += num[0].length; return Number(num[0]); }
    throw new Error('preview: cannot evaluate form initializer');
  }
  try {
    return parseValue();
  } catch (err) {
    console.warn(err);
    return undefined;
  }
}
// --- Signals mirror (signals adoption) --------------------------------
// Generated apps use the runtime package's reactive core; the page
// carries this plain-JS mirror of it: callable signals, computed
// values (lazy, cached, glitch-free through producer versions) and
// effects with automatic dependency tracking, the same semantics as
// the runtime, parity-tested against it. One simplification: effects
// re-run synchronously when a dependency changes instead of through
// a microtask queue, which keeps the preview deterministic; a
// cascade guard stops an effect that keeps writing its own
// dependency. The preview needs no render tracker: every interaction
// ends in a full re-render, so signal reads in templates simply see
// the current values.
var __sigActive = null;
var __sigComputedDepth = 0;
var __sigEffectCascade = 0;
function __sigTrack(producer) {
  if (!__sigActive) return;
  __sigActive.producers.set(producer, producer.version);
  producer.consumers.add(__sigActive);
}
function __sigDetach(consumer) {
  consumer.producers.forEach(function (version, producer) { producer.consumers.delete(consumer); });
  consumer.producers.clear();
}
function __sigNotify(producer) {
  var cs = Array.from(producer.consumers);
  for (var i = 0; i < cs.length; i++) cs[i].onProducerChanged();
}
function signal(initial) {
  var node = { version: 0, consumers: new Set(), value: initial };
  var read = function () { __sigTrack(node); return node.value; };
  read.set = function (v) {
    if (__sigComputedDepth > 0) throw new Error('Writing to a signal is not allowed inside a computed value; move the write into a method or an effect.');
    if (Object.is(node.value, v)) return;
    node.value = v;
    node.version++;
    __sigNotify(node);
  };
  read.update = function (fn) { read.set(fn(node.value)); };
  var ro = null;
  read.asReadonly = function () {
    if (!ro) ro = function () { __sigTrack(node); return node.value; };
    return ro;
  };
  return read;
}
function __sigComputed(fn) {
  var node = {
    version: 0, consumers: new Set(), producers: new Map(),
    value: undefined, hasValue: false, stale: true, isComputed: true,
    onProducerChanged: function () {
      if (node.stale) return;
      node.stale = true;
      __sigNotify(node);
    },
    refreshIfStale: function () { if (node.stale) __sigRefreshComputed(node, fn); },
  };
  return node;
}
function __sigRefreshComputed(node, fn) {
  if (node.hasValue) {
    var changed = false;
    node.producers.forEach(function (seen, producer) {
      if (changed) return;
      if (producer.isComputed) producer.refreshIfStale();
      if (producer.version !== seen) changed = true;
    });
    if (!changed) { node.stale = false; return; }
  }
  __sigDetach(node);
  var prev = __sigActive;
  __sigActive = node;
  __sigComputedDepth++;
  var next;
  try { next = fn(); } finally { __sigComputedDepth--; __sigActive = prev; }
  var valueChanged = !node.hasValue || !Object.is(node.value, next);
  node.value = next;
  node.hasValue = true;
  node.stale = false;
  if (valueChanged) node.version++;
}
function computed(fn) {
  var node = __sigComputed(fn);
  return function () {
    if (node.stale || !node.hasValue) __sigRefreshComputed(node, fn);
    __sigTrack(node);
    return node.value;
  };
}
function __sigRunEffect(node) {
  if (node.destroyed) return;
  if (__sigEffectCascade > 100) { console.warn('preview: effect cascade stopped (an effect keeps writing its own dependency)'); return; }
  __sigEffectCascade++;
  try {
    var cs = node.cleanups; node.cleanups = [];
    for (var i = 0; i < cs.length; i++) cs[i]();
    __sigDetach(node);
    var prev = __sigActive;
    __sigActive = node;
    try { node.fn(function (cb) { node.cleanups.push(cb); }); } finally { __sigActive = prev; }
  } finally { __sigEffectCascade--; }
}
function effect(fn) {
  var node = {
    producers: new Map(), cleanups: [], destroyed: false, fn: fn,
    onProducerChanged: function () { __sigRunEffect(node); },
  };
  __sigRunEffect(node);
  return { destroy: function () {
    if (node.destroyed) return;
    node.destroyed = true;
    var cs = node.cleanups; node.cleanups = [];
    for (var i = 0; i < cs.length; i++) cs[i]();
    __sigDetach(node);
  } };
}
function untracked(fn) {
  var prev = __sigActive;
  __sigActive = null;
  try { return fn(); } finally { __sigActive = prev; }
}
function __evalExprInit(src) {
  // Verbatim field initializers (proof fix): the page rebuilds the
  // fields codegen declares by emitting the initializer verbatim.
  // Supported shapes mirror the compiler side evaluator: new Date(...)
  // with literal arguments, Date.now(), and plain expressions over
  // literals, which run through the page expression evaluator against
  // an empty scope. Anything else yields undefined, the same safe
  // fallback the generated code declares for initializers it cannot
  // place. A Date stays a Date here, never a JSON string.
  var s = String(src).replace(/^\s+|\s+$/g, '');
  try {
    var m = /^new\s+Date\s*\(([\s\S]*)\)$/.exec(s);
    if (m) {
      var inner = m[1].replace(/^\s+|\s+$/g, '');
      if (!inner) return new Date();
      var args = __eval(__parse('[' + inner + ']'), {});
      return new (Date.bind.apply(Date, [null].concat(args)))();
    }
    if (/^Date\.now\s*\(\s*\)$/.test(s)) return Date.now();
    var gm = /^signal\s*(?:<[^>]*>)?\s*\(([\s\S]*)\)$/.exec(s);
    if (gm) {
      var gargs = gm[1].replace(/^\s+|\s+$/g, '');
      var gvals = gargs ? __eval(__parse('[' + gargs + ']'), {}) : [];
      return signal(gvals[0]);
    }
    var sm = /^new\s+(Subject|BehaviorSubject|ReplaySubject|AsyncSubject)\s*(?:<[^>]*>)?\s*\(([\s\S]*)\)$/.exec(s);
    if (sm) {
      var sargs = sm[2].replace(/^\s+|\s+$/g, '');
      var svals = sargs ? __eval(__parse('[' + sargs + ']'), {}) : [];
      if (sm[1] === 'BehaviorSubject') return new BehaviorSubject(svals[0]);
      if (sm[1] === 'ReplaySubject') return new ReplaySubject(svals[0]);
      if (sm[1] === 'AsyncSubject') return new AsyncSubject();
      return new Subject();
    }
    return __eval(__parse(s), {});
  } catch (err) {
    console.warn('preview: cannot evaluate field initializer', err);
    return undefined;
  }
}
function __refsFor(nodes, stateObj, touched, dirty, scope) {
  var refs = {};
  function walk(list) {
    (list || []).forEach(function (n) {
      if (n.type !== 'element') return;
      if (COMPONENTS[n.tag]) return;
      if (n.tag === 'input' && n.ref && n.refExport === 'ngModel') {
        var expr = null;
        (n.twoWayBindings || []).forEach(function (b) { if (b.name === 'ngModel') expr = b.expression; });
        if (!expr) n.propBindings.forEach(function (b) { if (b.name === 'ngModel') expr = b.expression; });
        if (expr && /^[A-Za-z_$][\w$]*$/.test(expr.trim())) {
          var field = expr.trim();
          var errs = __validateValue(stateObj[field], __validatorsOf(n, scope));
          refs[n.ref] = {
            value: stateObj[field], errors: errs,
            valid: errs === null, invalid: errs !== null,
            touched: !!touched[n.ref],
            dirty: !!dirty[n.ref], pristine: !dirty[n.ref],
            untouched: !touched[n.ref]
          };
        }
      }
      walk(n.children);
    });
  }
  walk(nodes);
  return refs;
}
function __formCtx(el, scope) {
  var ctx = { submit: null, group: null, touchedKeys: [], touched: (scope && scope.__touched) || {} };
  el.eventBindings.forEach(function (ev) {
    if (ev.name === 'submit' || ev.name === 'ngSubmit') ctx.submit = ev;
  });
  var g = __binding(el, 'formGroup', scope);
  if (g !== undefined && g !== null) ctx.group = g;
  return ctx;
}
var __autoStates = {};
function __buildInput(el, scope, form, path) {
  var wrap = document.createElement('div');
  wrap.className = 'field';
  var labelText = __attr(el, 'label', scope);
  if (labelText) {
    var ls = document.createElement('span');
    ls.className = 'field-label';
    ls.textContent = String(labelText);
    wrap.appendChild(ls);
  }
  var input = document.createElement('input');
  input.className = 'field-input';
  var typeAttr = el.attrs['type'];
  input.type = typeAttr === 'password' ? 'password' : typeAttr === 'email' ? 'email' : typeAttr === 'number' ? 'number' : 'text';
  var ph = __attr(el, 'placeholder', scope);
  if (ph) input.setAttribute('placeholder', String(ph));
  var fcn = el.attrs['formControlName'];
  var control = null;
  if (form && form.array && form.array.at) {
    var boundFcn = null;
    (el.propBindings || []).forEach(function (b) { if (b.name === 'formControlName') boundFcn = b; });
    if (boundFcn) {
      var idx = __binding(el, 'formControlName', scope);
      if (typeof idx === 'number') control = form.array.at(idx);
    } else if (fcn !== undefined && /^\d+$/.test(fcn)) {
      control = form.array.at(Number(fcn));
    }
  }
  if (!control && fcn !== undefined && form && form.group && form.group.get) control = form.group.get(fcn);
  var tw = null, pair = null;
  (el.twoWayBindings || []).forEach(function (b) { if (b.name === 'ngModel') tw = b; });
  el.propBindings.forEach(function (b) { if (b.name === 'ngModel') pair = b; });
  var model = tw || pair;
  var field = null;
  if (model && /^[A-Za-z_$][\w$]*$/.test(model.expression.trim())) field = model.expression.trim();
  var value;
  if (control) value = control.value;
  else if (model) {
    try { value = __evalSrc(model.expression, scope); }
    catch (err) { console.warn(err); value = undefined; }
  } else {
    var vb = __binding(el, 'value', scope);
    value = vb !== undefined ? vb : el.attrs['value'];
  }
  input.value = value === undefined || value === null ? '' : String(value);
  // Input mask (Stage 15): the field shows and stores the masked
  // string, formatted by the shared formatter on every keystroke.
  var mask = __attr(el, 'mask', scope);
  if (mask) input.value = __applyMask(input.value, String(mask));
  if (__truthy(__controlValue(el, 'disabled', scope))) input.disabled = true;
  var touchedKey = el.ref || field;
  if (form && field && touchedKey && form.touchedKeys.indexOf(touchedKey) < 0) form.touchedKeys.push(touchedKey);
  input.addEventListener('input', function () {
    var v = input.value;
    if (mask) { v = __applyMask(v, String(mask)); input.value = v; }
    if (control) control.setValue(v);
    if (tw && field && scope.__state) scope.__state[field] = v;
    if (tw && field && scope.__dirty && touchedKey) scope.__dirty[touchedKey] = true;
    el.eventBindings.forEach(function (ev) {
      if (ev.name === 'ngModelChange' || ev.name === 'input') __runHandler(ev.expression, scope, v);
    });
    __render();
  });
  input.addEventListener('change', function () {
    el.eventBindings.forEach(function (ev) {
      if (ev.name === 'change') __runHandler(ev.expression, scope, input.value);
    });
    __render();
  });
  input.addEventListener('blur', function () {
    if (control && control.markAsTouched) control.markAsTouched();
    if (field && scope.__touched && touchedKey) scope.__touched[touchedKey] = true;
    el.eventBindings.forEach(function (ev) {
      if (ev.name === 'blur') __runHandler(ev.expression, scope, undefined);
    });
    __render();
  });
  input.addEventListener('focus', function () {
    el.eventBindings.forEach(function (ev) {
      if (ev.name === 'focus') __runHandler(ev.expression, scope, undefined);
    });
  });
  if (el.attrs['variant'] === 'search') {
    // Search pill (gradient shell round): the field sits in a pill
    // with the search icon inside at the left; the input keeps the
    // same value wiring as the plain field. Gmail light round: a
    // leadingIcon replaces the search glyph and is wired to the
    // (leading) event, and an avatarText draws the round initial
    // at the pill's right, mirroring RgInput.
    var pill = document.createElement('div');
    pill.className = 'input-search' + (el.attrs['pillTone'] === 'white' ? ' white' : '');
    var leadIcon = __attr(el, 'leadingIcon', scope);
    if (leadIcon) {
      var leadBtn = document.createElement('span');
      leadBtn.className = 'pill-lead';
      leadBtn.appendChild(__icon(leadIcon, 20, 'textMuted'));
      leadBtn.addEventListener('click', function () { __runEvent(el, scope, 'leading', undefined); });
      pill.appendChild(leadBtn);
    } else {
      pill.appendChild(__icon('search', 20, 'textMuted'));
    }
    input.className = '';
    pill.appendChild(input);
    if (input.value !== '' && !input.disabled) {
      var clearBtn = document.createElement('span');
      clearBtn.className = 'pill-lead';
      clearBtn.title = 'Clear search';
      clearBtn.appendChild(__icon('close', 18, 'textMuted'));
      clearBtn.addEventListener('click', function () {
        input.value = '';
        input.dispatchEvent(new Event('input'));
        input.focus();
      });
      pill.appendChild(clearBtn);
    }
    var pillAv = __attr(el, 'avatarText', scope);
    if (pillAv) {
      var pav = document.createElement('span');
      pav.className = 'pill-avatar';
      pav.textContent = String(pillAv).charAt(0);
      pill.appendChild(pav);
    }
    wrap.appendChild(pill);
  } else {
    wrap.appendChild(input);
  }
  // Autocomplete (Stage 11): with an [options] binding, while the
  // field is focused and its text is non-empty, a panel under the
  // field lists the options containing the text (case-insensitive
  // substring, the Angular Material example filter). Choosing one
  // writes it through the same path as typing, reports it through
  // (optionSelected), and closes the panel. Open state is keyed by
  // template path so it survives re-renders, like the picker state.
  var optionsBinding = null;
  el.propBindings.forEach(function (b) { if (b.name === 'options') optionsBinding = b; });
  if (optionsBinding) {
    var anchor = document.createElement('div');
    anchor.className = 'auto-anchor';
    anchor.appendChild(input);
    wrap.appendChild(anchor);
    var allOptions = [];
    try { allOptions = __evalSrc(optionsBinding.expression, scope); }
    catch (err) { console.warn(err); allOptions = []; }
    var autoText = input.value;
    var autoMatches = [];
    if (__autoStates[path] && Array.isArray(allOptions) && autoText !== '') {
      var lowerText = autoText.toLowerCase();
      allOptions.forEach(function (o) {
        if (typeof o === 'string' && o.toLowerCase().indexOf(lowerText) >= 0) autoMatches.push(o);
      });
    }
    if (autoMatches.length) {
      var autoPanel = document.createElement('div');
      autoPanel.className = 'auto-panel';
      autoMatches.forEach(function (option) {
        var optionRow = document.createElement('div');
        optionRow.className = 'auto-option';
        optionRow.textContent = option;
        var chosen = false;
        var choose = function () {
          if (chosen) return;
          chosen = true;
          if (control) control.setValue(option);
          if (tw && field && scope.__state) scope.__state[field] = option;
          el.eventBindings.forEach(function (ev) {
            if (ev.name === 'ngModelChange') __runHandler(ev.expression, scope, option);
          });
          __autoStates[path] = false;
          __runEvent(el, scope, 'optionSelected', option);
          __render();
        };
        // mousedown lands before the field's blur in a browser, click
        // is what simple harnesses dispatch; the guard makes the pair
        // choose exactly once.
        optionRow.addEventListener('mousedown', choose);
        optionRow.addEventListener('click', choose);
        autoPanel.appendChild(optionRow);
      });
      anchor.appendChild(autoPanel);
    }
    input.addEventListener('focus', function () {
      if (!__autoStates[path]) { __autoStates[path] = true; __render(); }
    });
    input.addEventListener('blur', function () {
      if (typeof setTimeout === 'function') {
        setTimeout(function () {
          if (__autoStates[path]) { __autoStates[path] = false; __render(); }
        }, 150);
      } else if (__autoStates[path]) {
        __autoStates[path] = false;
        __render();
      }
    });
  }
  var errText = __attr(el, 'error', scope);
  if (errText) {
    var es = document.createElement('span');
    es.className = 'field-error';
    es.textContent = String(errText);
    wrap.appendChild(es);
  }
  return wrap;
}
// Data display builders (Stage 11). Open and selection state that
// the primitives hold internally is keyed by template path here, so
// it survives re-renders: uncontrolled tab selection, standalone
// panel open state, and each accordion's one open panel.
var __tabStates = {};
var __panelStates = {};
var __accStates = {};
var __accStack = [];
function __panelSeedOpen(el, scope) {
  var v = __controlValue(el, 'expanded', scope);
  return v === true || v === 'true';
}
function __buildTabs(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'tabs';
  var tabEls = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'tab'; });
  var boundIndex = __controlValue(el, 'index', scope);
  var controlled = typeof boundIndex === 'number';
  var active = controlled ? boundIndex : (__tabStates[path] || 0);
  active = Math.min(Math.max(active, 0), Math.max(tabEls.length - 1, 0));
  var headers = document.createElement('div');
  headers.className = 'tab-headers';
  tabEls.forEach(function (tab, i) {
    var h = document.createElement('div');
    h.className = 'tab-header' + (i === active ? ' selected' : '');
    var label = document.createElement('span');
    label.className = 'tab-label';
    var lt = __attr(tab, 'label', scope);
    label.textContent = lt ? String(lt) : '';
    h.appendChild(label);
    if (i === active) {
      var ind = document.createElement('span');
      ind.className = 'tab-indicator';
      h.appendChild(ind);
    }
    h.addEventListener('click', function () {
      if (!controlled) __tabStates[path] = i;
      __runChange(el, scope, i);
      __render();
    });
    headers.appendChild(h);
  });
  wrap.appendChild(headers);
  var activeTab = tabEls[active];
  if (activeTab) {
    var panel = document.createElement('div');
    panel.className = 'tab-panel';
    __buildNodes(activeTab.children, scope, path + '/tab' + active, form).forEach(function (k) { panel.appendChild(k); });
    wrap.appendChild(panel);
  }
  return wrap;
}
function __buildAccordion(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'accordion';
  var st = __accStates[path];
  if (!st) { st = { openPath: null, init: false }; __accStates[path] = st; }
  if (!st.init) {
    st.init = true;
    el.children.forEach(function (child, i) {
      if (st.openPath === null && child.type === 'element' && child.tag === 'panel' && __panelSeedOpen(child, scope)) {
        st.openPath = path + '/' + i;
      }
    });
  }
  __accStack.push({ path: path, state: st });
  try {
    __buildNodes(el.children, scope, path, form).forEach(function (k) { wrap.appendChild(k); });
  } finally {
    __accStack.pop();
  }
  return wrap;
}
function __buildPanel(el, scope, path, form) {
  // The nearest enclosing accordion (the longest matching path
  // prefix on the stack) owns this panel's open state; standalone
  // panels keep their own, seeded by [expanded].
  var group = null;
  for (var gi = __accStack.length - 1; gi >= 0; gi--) {
    if (path.indexOf(__accStack[gi].path + '/') === 0) { group = __accStack[gi]; break; }
  }
  var open;
  if (group) open = group.state.openPath === path;
  else {
    if (__panelStates[path] === undefined) __panelStates[path] = __panelSeedOpen(el, scope);
    open = !!__panelStates[path];
  }
  var wrap = document.createElement('div');
  wrap.className = 'panel';
  var header = document.createElement('div');
  header.className = 'panel-header';
  var titles = document.createElement('div');
  titles.className = 'panel-titles';
  var titleText = __attr(el, 'title', scope);
  if (titleText) {
    var pt = document.createElement('div');
    pt.className = 'panel-title';
    pt.textContent = String(titleText);
    titles.appendChild(pt);
  }
  var subText = __attr(el, 'subtitle', scope);
  if (subText) {
    var ps = document.createElement('div');
    ps.className = 'panel-subtitle';
    ps.textContent = String(subText);
    titles.appendChild(ps);
  }
  header.appendChild(titles);
  var chev = document.createElement('span');
  chev.className = 'panel-chevron' + (open ? ' open' : '');
  chev.appendChild(__icon('chevron-right', 24, 'textMuted'));
  header.appendChild(chev);
  header.addEventListener('click', function () {
    var next = !open;
    if (group) group.state.openPath = next ? path : null;
    else __panelStates[path] = next;
    __runEvent(el, scope, 'toggle', next);
    __render();
  });
  wrap.appendChild(header);
  if (open) {
    var body = document.createElement('div');
    body.className = 'panel-body';
    __buildNodes(el.children, scope, path, form).forEach(function (k) { body.appendChild(k); });
    wrap.appendChild(body);
  }
  return wrap;
}
var __tableStates = {};
function __compareCells(a, b) {
  var aEmpty = a === undefined || a === null || a === '';
  var bEmpty = b === undefined || b === null || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}
function __buildTable(el, scope, path) {
  var wrap = document.createElement('div');
  wrap.className = 'table';
  var cols = [];
  el.children.forEach(function (c) {
    if (c.type !== 'element' || c.tag !== 'column') return;
    var name = c.attrs['name'] !== undefined ? c.attrs['name'] : c.attrs['key'];
    if (!name) return;
    cols.push({ name: name, header: c.attrs['header'] !== undefined ? c.attrs['header'] : name, sortable: c.booleanAttrs.indexOf('sortable') >= 0 });
  });
  // Sorting and paging are the table's own view state (Stage 14),
  // keyed by template path like the tab and panel states.
  var st = __tableStates[path];
  if (!st) { st = { sortName: null, dir: 1, page: 0 }; __tableStates[path] = st; }
  var data = __binding(el, 'data', scope);
  var allRows = Array.isArray(data) ? data.slice() : [];
  if (st.sortName) {
    allRows.sort(function (ra, rb) {
      return st.dir * __compareCells(ra ? ra[st.sortName] : undefined, rb ? rb[st.sortName] : undefined);
    });
  }
  var sizeRaw = Number(el.attrs['pageSize']);
  var size = isFinite(sizeRaw) && sizeRaw > 0 ? Math.floor(sizeRaw) : 0;
  var pageCount = size ? Math.max(1, Math.ceil(allRows.length / size)) : 1;
  if (st.page > pageCount - 1) st.page = pageCount - 1;
  var rows = size ? allRows.slice(st.page * size, st.page * size + size) : allRows;
  var head = document.createElement('div');
  head.className = 'table-row';
  cols.forEach(function (col) {
    var cell = document.createElement('span');
    cell.className = 'table-cell head' + (col.sortable ? ' sortable' : '');
    cell.textContent = col.header;
    if (col.sortable) {
      var active = st.sortName === col.name;
      var arrow = document.createElement('span');
      arrow.className = 'tree-chevron';
      arrow.style.transform = active && st.dir === -1 ? 'rotate(90deg)' : 'rotate(-90deg)';
      arrow.style.opacity = active ? '1' : '0.35';
      arrow.appendChild(__icon('chevron-right', 20, 'textMuted'));
      cell.appendChild(arrow);
      cell.addEventListener('click', function () {
        if (st.sortName !== col.name) { st.sortName = col.name; st.dir = 1; }
        else if (st.dir === 1) st.dir = -1;
        else st.sortName = null;
        st.page = 0;
        __render();
      });
    }
    head.appendChild(cell);
  });
  wrap.appendChild(head);
  rows.forEach(function (row) {
    var r = document.createElement('div');
    r.className = 'table-row';
    cols.forEach(function (col) {
      var cell = document.createElement('span');
      cell.className = 'table-cell';
      var v = row ? row[col.name] : undefined;
      cell.textContent = v === undefined || v === null ? '' : String(v);
      r.appendChild(cell);
    });
    wrap.appendChild(r);
  });
  if (!allRows.length && el.attrs['emptyText']) {
    var empty = document.createElement('div');
    empty.className = 'table-empty';
    empty.textContent = el.attrs['emptyText'];
    wrap.appendChild(empty);
  }
  if (size && pageCount > 1) {
    var pager = document.createElement('div');
    pager.className = 'table-pager';
    var range = document.createElement('span');
    range.className = 'table-pager-text';
    range.textContent = (allRows.length === 0 ? 0 : st.page * size + 1) + '-' + Math.min(allRows.length, st.page * size + size) + ' of ' + allRows.length;
    pager.appendChild(range);
    var prev = document.createElement('button');
    prev.className = 'table-pager-btn';
    prev.appendChild(__icon('chevron-left', 24, 'textMuted'));
    prev.addEventListener('click', function () { if (st.page > 0) { st.page--; __render(); } });
    pager.appendChild(prev);
    var next = document.createElement('button');
    next.className = 'table-pager-btn';
    next.appendChild(__icon('chevron-right', 24, 'textMuted'));
    next.addEventListener('click', function () { if (st.page < pageCount - 1) { st.page++; __render(); } });
    pager.appendChild(next);
    wrap.appendChild(pager);
  }
  return wrap;
}
// Stage 14 builders: menu, stepper, select, tree. Internal open
// and selection state is keyed by template path, like Stage 11.
var __menuStack = [];
var __stepStates = {};
var __selectStates = {};
var __treeStates = {};
function __buildMenu(el, scope, path, form) {
  var open = __controlValue(el, 'open', scope);
  if (open !== undefined && !__truthy(open)) return [];
  var overlay = document.createElement('div');
  overlay.className = 'overlay overlay-top';
  var backdrop = document.createElement('div');
  backdrop.className = 'overlay-backdrop';
  backdrop.addEventListener('click', function () { __runClose(el, scope); });
  overlay.appendChild(backdrop);
  var panel = document.createElement('section');
  panel.className = 'menu';
  __menuStack.push({ el: el, scope: scope });
  try {
    __buildNodes(el.children, scope, path, form).forEach(function (k) { panel.appendChild(k); });
  } finally {
    __menuStack.pop();
  }
  overlay.appendChild(panel);
  return [overlay];
}
function __buildStepper(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'stepper';
  var stepEls = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'step'; });
  var boundIndex = __controlValue(el, 'index', scope);
  var controlled = typeof boundIndex === 'number';
  var active = controlled ? boundIndex : (__stepStates[path] || 0);
  active = Math.min(Math.max(active, 0), Math.max(stepEls.length - 1, 0));
  var headers = document.createElement('div');
  headers.className = 'stepper-headers';
  stepEls.forEach(function (step, i) {
    if (i > 0) {
      var conn = document.createElement('span');
      conn.className = 'step-connector';
      headers.appendChild(conn);
    }
    var h = document.createElement('button');
    h.className = 'step-head' + (i === active ? ' active' : i < active ? ' done' : '');
    var circle = document.createElement('span');
    circle.className = 'step-circle';
    if (i < active) circle.appendChild(__icon('check', 20, 'primary'));
    else circle.textContent = String(i + 1);
    h.appendChild(circle);
    var lt = __attr(step, 'label', scope);
    if (lt) {
      var label = document.createElement('span');
      label.className = 'step-label';
      label.textContent = String(lt);
      h.appendChild(label);
    }
    h.addEventListener('click', function () {
      if (!controlled) __stepStates[path] = i;
      __runChange(el, scope, i);
      __render();
    });
    headers.appendChild(h);
  });
  wrap.appendChild(headers);
  var activeStep = stepEls[active];
  if (activeStep) {
    var panel = document.createElement('div');
    panel.className = 'step-panel';
    __buildNodes(activeStep.children, scope, path + '/step' + active, form).forEach(function (k) { panel.appendChild(k); });
    wrap.appendChild(panel);
  }
  return wrap;
}
function __buildSelect(el, scope, path, form) {
  var field = document.createElement('div');
  field.className = 'field';
  var labelText = __attr(el, 'label', scope);
  if (labelText) {
    var fl = document.createElement('span');
    fl.className = 'field-label';
    fl.textContent = String(labelText);
    field.appendChild(fl);
  }
  var optionEls = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'option'; });
  var current = __controlValue(el, 'value', scope);
  var chosenLabel = null;
  optionEls.forEach(function (o) {
    var v = __controlValue(o, 'value', scope);
    if (String(v === undefined || v === null ? '' : v) === String(current === undefined || current === null ? '' : current)) {
      var tmp = document.createElement('span');
      __buildNodes(o.children, scope, path, form).forEach(function (k) { tmp.appendChild(k); });
      chosenLabel = tmp.textContent;
    }
  });
  var box = document.createElement('div');
  box.className = 'picker-box';
  var val = document.createElement('span');
  val.className = 'picker-value';
  var placeholder = __attr(el, 'placeholder', scope);
  val.textContent = chosenLabel !== null ? chosenLabel : (placeholder ? String(placeholder) : 'Choose');
  if (chosenLabel === null) val.style.color = 'var(--text-muted)';
  box.appendChild(val);
  var chev = document.createElement('span');
  chev.className = 'select-chevron';
  chev.appendChild(__icon('chevron-right', 24, 'textMuted'));
  box.appendChild(chev);
  var disabled = __truthy(__controlValue(el, 'disabled', scope));
  if (!disabled) {
    box.addEventListener('click', function () { __selectStates[path] = true; __render(); });
  }
  field.appendChild(box);
  if (__selectStates[path]) {
    var overlay = document.createElement('div');
    overlay.className = 'overlay';
    var backdrop = document.createElement('div');
    backdrop.className = 'overlay-backdrop';
    backdrop.addEventListener('click', function () { __selectStates[path] = false; __render(); });
    overlay.appendChild(backdrop);
    var sheet = document.createElement('section');
    sheet.className = 'sheet';
    var handle = document.createElement('div');
    handle.className = 'sheet-handle';
    sheet.appendChild(handle);
    var list = document.createElement('div');
    list.className = 'select-options';
    optionEls.forEach(function (o) {
      var v = __controlValue(o, 'value', scope);
      var rowEl = document.createElement('div');
      rowEl.className = 'select-option';
      var txt = document.createElement('span');
      txt.className = 'select-option-text';
      __buildNodes(o.children, scope, path, form).forEach(function (k) { txt.appendChild(k); });
      rowEl.appendChild(txt);
      if (String(v === undefined || v === null ? '' : v) === String(current === undefined || current === null ? '' : current)) {
        rowEl.appendChild(__icon('check', 24, 'primary'));
      }
      rowEl.addEventListener('click', function () {
        __selectStates[path] = false;
        __runChange(el, scope, v);
        __render();
      });
      list.appendChild(rowEl);
    });
    sheet.appendChild(list);
    overlay.appendChild(sheet);
    field.appendChild(overlay);
  }
  return field;
}
function __buildTreeNode(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'tree-node';
  var kidEls = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'tree-node'; });
  var hasKids = kidEls.length > 0;
  if (__treeStates[path] === undefined) {
    var seed = __controlValue(el, 'expanded', scope);
    __treeStates[path] = seed === true || seed === 'true';
  }
  var open = !!__treeStates[path];
  var header = document.createElement('div');
  header.className = 'tree-node-header';
  if (hasKids) {
    var chev = document.createElement('span');
    chev.className = 'tree-chevron' + (open ? ' open' : '');
    chev.appendChild(__icon('chevron-right', 24, 'textMuted'));
    header.appendChild(chev);
    header.addEventListener('click', function () { __treeStates[path] = !open; __render(); });
  } else {
    var spacer = document.createElement('span');
    spacer.className = 'tree-chevron-spacer';
    header.appendChild(spacer);
  }
  var label = document.createElement('span');
  label.className = 'tree-node-label';
  var lt = __attr(el, 'label', scope);
  label.textContent = lt ? String(lt) : '';
  header.appendChild(label);
  wrap.appendChild(header);
  if (hasKids && open) {
    var kids = document.createElement('div');
    kids.className = 'tree-children';
    __buildNodes(el.children, scope, path, form).forEach(function (k) { kids.appendChild(k); });
    wrap.appendChild(kids);
  }
  return wrap;
}
function __sliderNum(el, name, scope, fallback) {
  var v = __controlValue(el, name, scope);
  var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return isFinite(n) ? n : fallback;
}
function __buildSlider(el, scope, path) {
  var min = __sliderNum(el, 'min', scope, 0);
  var max = __sliderNum(el, 'max', scope, 100);
  var step = __sliderNum(el, 'step', scope, 1);
  if (!(step > 0)) step = 1;
  var raw = __controlValue(el, 'value', scope);
  var value = typeof raw === 'number' ? raw : min;
  var frac = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  var wrap = document.createElement('div');
  wrap.className = 'slider';
  var track = document.createElement('div');
  track.className = 'slider-track';
  var fill = document.createElement('div');
  fill.className = 'slider-fill';
  fill.style.width = (frac * 100) + '%';
  track.appendChild(fill);
  var thumb = document.createElement('div');
  thumb.className = 'slider-thumb';
  thumb.style.left = (frac * 100) + '%';
  track.appendChild(thumb);
  wrap.appendChild(track);
  // Preview simplification (documented): with at most 20 steps the
  // track also renders one tappable tick per step value, because a
  // DOM harness cannot click at an x fraction reliably. The app
  // slider takes taps and drags at any position.
  var steps = Math.round((max - min) / step);
  if (steps > 0 && steps <= 20) {
    var ticks = document.createElement('div');
    ticks.className = 'slider-ticks';
    for (var i = 0; i <= steps; i++) {
      (function (tickValue, leftPct) {
        var tick = document.createElement('button');
        tick.type = 'button';
        tick.className = 'slider-tick';
        tick.style.left = leftPct + '%';
        if (tick.setAttribute) tick.setAttribute('data-value', String(tickValue));
        tick.addEventListener('click', function () { __runChange(el, scope, tickValue); });
        ticks.appendChild(tick);
      })(min + i * step, (i / steps) * 100);
    }
    wrap.appendChild(ticks);
  }
  return wrap;
}
function __buildProgress(el, scope) {
  var mode = __attr(el, 'mode', scope);
  var pct = 40;
  if (mode !== 'indeterminate') {
    var v = __controlValue(el, 'value', scope);
    var n = typeof v === 'number' ? v : Number(v);
    pct = isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  }
  var wrap = document.createElement('div');
  wrap.className = 'progress';
  var fill = document.createElement('div');
  fill.className = 'progress-fill';
  fill.style.width = pct + '%';
  wrap.appendChild(fill);
  return wrap;
}
function __buildSpinner(el, scope) {
  var size = __iconSize(el, scope);
  var color = __attr(el, 'color', scope);
  var stroke = 'var(--role-primary)';
  if (color) {
    stroke = /^[a-zA-Z]+$/.test(String(color))
      ? 'var(--role-' + __kebabRole(color) + ')'
      : String(color);
  }
  var span = document.createElement('span');
  span.className = 'spinner';
  // Static in the preview (documented): the app rotates this arc.
  span.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24"><path d="' + __SPINNER_ARC + '" stroke="' + stroke + '" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>';
  return span;
}
function __buildChip(el, scope, path, form) {
  var chip = document.createElement('span');
  chip.className = 'chip';
  var iconName = el.attrs['icon'];
  if (iconName) chip.appendChild(__icon(iconName, 20, 'textMuted'));
  var label = document.createElement('span');
  label.className = 'chip-label';
  __buildNodes(el.children, scope, path, form).forEach(function (k) { label.appendChild(k); });
  chip.appendChild(label);
  if (el.booleanAttrs.indexOf('removable') >= 0) {
    var rm = document.createElement('span');
    rm.className = 'chip-remove';
    rm.appendChild(__icon('close', 20, 'textMuted'));
    rm.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      __runEvent(el, scope, 'remove', undefined);
      __render();
    });
    chip.appendChild(rm);
  }
  return chip;
}
// Stage 15 builders: the beyond-Angular pieces. Internal state
// the primitives hold (uncontrolled selection, revealed swipe
// trays, the calendar's shown month, an open colour sheet) is
// keyed by template path, like the picker and tabs state above.
var __navStates = {};
var __carouselStates = {};
var __swipeStates = {};
var __calendarStates = {};
var __colorStates = {};
function __declText(node, scope) {
  var out = '';
  (node.children || []).forEach(function (c) {
    if (c.type !== 'text') return;
    c.parts.forEach(function (p) {
      if (p.type === 'static') out += p.value;
      else {
        try {
          var v = __evalSrc(p.expression, scope);
          out += (v === undefined || v === null) ? '' : String(v);
        } catch (err) { console.warn(err); }
      }
    });
  });
  return out.replace(/^\s+|\s+$/g, '');
}
function __buildBottomNav(el, scope, path, form) {
  var wrap = document.createElement('nav');
  wrap.className = 'bottom-nav';
  var items = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'nav-item'; });
  var boundIdx = __binding(el, 'index', scope);
  var active = typeof boundIdx === 'number' ? boundIdx : (__navStates[path] || 0);
  active = Math.min(Math.max(active, 0), Math.max(items.length - 1, 0));
  items.forEach(function (item, i) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'nav-item' + (i === active ? ' selected' : '');
    var iconWrap = document.createElement('span');
    iconWrap.className = 'nav-item-icon';
    var iconName = item.attrs['icon'];
    if (iconName) iconWrap.appendChild(__icon(iconName, 24, i === active ? 'primary' : 'textMuted'));
    var dot = __badgeDot(item, scope);
    if (dot) { dot.className = 'nav-badge'; iconWrap.appendChild(dot); }
    b.appendChild(iconWrap);
    var label = __attr(item, 'label', scope);
    if (label) {
      var ls = document.createElement('span');
      ls.className = 'nav-item-label';
      ls.textContent = String(label);
      b.appendChild(ls);
    }
    __attachEvents(b, item, scope);
    __attachNav(b, item, scope);
    b.addEventListener('click', function () {
      if (i !== active && el.booleanAttrs.indexOf('haptic') >= 0 && navigator.vibrate) navigator.vibrate(8);
      __navStates[path] = i;
      __runChange(el, scope, i);
    });
    wrap.appendChild(b);
  });
  return wrap;
}
function __buildRating(el, scope, path) {
  var wrap = document.createElement('div');
  wrap.className = 'rating';
  var maxRaw = Number(__controlValue(el, 'max', scope));
  var n = isFinite(maxRaw) && maxRaw > 0 ? Math.min(10, Math.floor(maxRaw)) : 5;
  var current = Number(__controlValue(el, 'value', scope));
  if (!isFinite(current)) current = 0;
  var disabled = __truthy(__controlValue(el, 'disabled', scope));
  for (var s = 1; s <= n; s++) {
    (function (star) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'rating-star' + (star <= current ? ' filled' : '');
      b.appendChild(__icon('star', 28, star <= current ? 'primary' : 'textMuted'));
      if (disabled) b.disabled = true;
      else b.addEventListener('click', function () { __runChange(el, scope, star); });
      wrap.appendChild(b);
    })(s);
  }
  return wrap;
}
function __buildOtp(el, scope, path) {
  var wrap = document.createElement('div');
  wrap.className = 'otp-wrap';
  var row = document.createElement('div');
  row.className = 'otp';
  var lenRaw = Number(__controlValue(el, 'length', scope));
  var len = isFinite(lenRaw) ? Math.min(8, Math.max(4, Math.floor(lenRaw))) : 6;
  var rawValue = __controlValue(el, 'value', scope);
  var text = String(rawValue === undefined || rawValue === null ? '' : rawValue).replace(/\D/g, '').slice(0, len);
  var input = document.createElement('input');
  input.className = 'otp-input';
  input.setAttribute('inputmode', 'numeric');
  input.maxLength = len;
  input.value = text;
  var activeBox = Math.min(text.length, len - 1);
  for (var i = 0; i < len; i++) {
    (function (boxIndex) {
      var box = document.createElement('button');
      box.type = 'button';
      box.className = 'otp-box' + (boxIndex === activeBox ? ' active' : '');
      box.textContent = text[boxIndex] || '';
      box.addEventListener('click', function () { if (input.focus) input.focus(); });
      row.appendChild(box);
    })(i);
  }
  input.addEventListener('input', function () {
    var v = input.value.replace(/\D/g, '').slice(0, len);
    input.value = v;
    __runChange(el, scope, v);
  });
  wrap.appendChild(row);
  wrap.appendChild(input);
  return wrap;
}
function __buildCarousel(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'carousel';
  var pageEls = el.children.filter(function (c) { return c.type === 'element'; });
  var boundIdx = __binding(el, 'index', scope);
  var active = typeof boundIdx === 'number' ? boundIdx : (__carouselStates[path] || 0);
  active = Math.min(Math.max(active, 0), Math.max(pageEls.length - 1, 0));
  if (pageEls[active]) {
    var page = document.createElement('div');
    page.className = 'carousel-page';
    __buildNodes([pageEls[active]], scope, path + '/page' + active, form).forEach(function (k) { page.appendChild(k); });
    wrap.appendChild(page);
  }
  if (pageEls.length > 1) {
    var dots = document.createElement('div');
    dots.className = 'carousel-dots';
    pageEls.forEach(function (_, i) {
      var dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'carousel-dot' + (i === active ? ' active' : '');
      dot.addEventListener('click', function () {
        __carouselStates[path] = i;
        __runChange(el, scope, i);
        __render();
      });
      dots.appendChild(dot);
    });
    wrap.appendChild(dots);
    // Preview paging affordance: the chevrons stand in for the
    // swipe a DOM preview cannot perform, documented in the docs
    // like the slider ticks.
    var nav = document.createElement('div');
    nav.className = 'carousel-nav';
    var prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'icon-btn carousel-prev';
    prev.appendChild(__icon('chevron-left', 24, 'text'));
    prev.addEventListener('click', function () {
      var next = Math.max(0, active - 1);
      __carouselStates[path] = next;
      __runChange(el, scope, next);
      __render();
    });
    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'icon-btn carousel-next';
    nextBtn.appendChild(__icon('chevron-right', 24, 'text'));
    nextBtn.addEventListener('click', function () {
      var next = Math.min(pageEls.length - 1, active + 1);
      __carouselStates[path] = next;
      __runChange(el, scope, next);
      __render();
    });
    nav.appendChild(prev);
    nav.appendChild(nextBtn);
    wrap.appendChild(nav);
  }
  return wrap;
}
function __buildFilePicker(el, scope, path) {
  var wrap = document.createElement('div');
  wrap.className = 'field';
  var labelText = __attr(el, 'label', scope);
  if (labelText) {
    var ls = document.createElement('span');
    ls.className = 'field-label';
    ls.textContent = String(labelText);
    wrap.appendChild(ls);
  }
  var kind = __attr(el, 'kind', scope) || 'image';
  var box = document.createElement('div');
  box.className = 'picker-box';
  var val = document.createElement('span');
  val.className = 'picker-value placeholder';
  var labelChildren = __declText(el, scope);
  val.textContent = labelChildren || __attr(el, 'placeholder', scope) || (kind === 'file' ? 'Choose a file' : 'Choose a photo');
  box.appendChild(val);
  box.appendChild(__icon(kind === 'file' ? 'edit' : 'plus', 24, 'textMuted'));
  // The browser's own file input is the preview's picker: choosing
  // files emits their name, size and type through (change), the
  // documented picked-file shape the app produces.
  var fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.className = 'file-input';
  fileInput.style.display = 'none';
  if (kind === 'image') fileInput.setAttribute('accept', 'image/*');
  if (__controlValue(el, 'multiple', scope)) fileInput.multiple = true;
  fileInput.addEventListener('change', function () {
    var files = [];
    var list = fileInput.files || [];
    for (var i = 0; i < list.length; i++) {
      files.push({ name: list[i].name, uri: list[i].name, size: list[i].size, type: list[i].type });
    }
    if (files.length) __runChange(el, scope, files);
  });
  box.appendChild(fileInput);
  box.addEventListener('click', function () { if (fileInput.click) fileInput.click(); });
  wrap.appendChild(box);
  return wrap;
}
function __buildTimeline(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'timeline';
  var items = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'timeline-item'; });
  items.forEach(function (item, i) {
    var rowEl = document.createElement('div');
    rowEl.className = 'timeline-item';
    var rail = document.createElement('div');
    rail.className = 'timeline-rail';
    var dot = document.createElement('span');
    dot.className = 'timeline-dot';
    rail.appendChild(dot);
    if (i < items.length - 1) {
      var line = document.createElement('span');
      line.className = 'timeline-line';
      rail.appendChild(line);
    }
    rowEl.appendChild(rail);
    var body = document.createElement('div');
    body.className = 'timeline-body';
    var head = document.createElement('div');
    head.className = 'timeline-head';
    var itemTitle = __attr(item, 'title', scope);
    var titleSpan = document.createElement('span');
    titleSpan.className = 'timeline-title';
    titleSpan.textContent = itemTitle ? String(itemTitle) : '';
    head.appendChild(titleSpan);
    var itemTime = __attr(item, 'time', scope);
    if (itemTime) {
      var timeSpan = document.createElement('span');
      timeSpan.className = 'timeline-time';
      timeSpan.textContent = String(itemTime);
      head.appendChild(timeSpan);
    }
    body.appendChild(head);
    __buildNodes(item.children, scope, path + '/item' + i, form).forEach(function (k) { body.appendChild(k); });
    rowEl.appendChild(body);
    wrap.appendChild(rowEl);
  });
  return wrap;
}
function __buildCalendar(el, scope, path) {
  var wrap = document.createElement('div');
  wrap.className = 'calendar';
  var rawValue = __controlValue(el, 'value', scope);
  var selected = __parseParts(rawValue);
  var today = __nowParts();
  var monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var st = __calendarStates[path];
  if (!st) {
    var seed = selected || today;
    st = { year: seed.year, month: seed.month, lastValue: rawValue, jumping: false, dYear: seed.year, dMonth: seed.month };
    __calendarStates[path] = st;
  } else if (st.lastValue !== rawValue) {
    // The shown month follows an outside value change, as the
    // app's calendar does (2026-11-24).
    st.lastValue = rawValue;
    if (selected && (selected.year !== st.year || selected.month !== st.month)) {
      st.year = selected.year;
      st.month = selected.month;
    }
  }
  var shown = st;
  var head = document.createElement('div');
  head.className = 'calendar-head';
  var prev = document.createElement('button');
  prev.type = 'button';
  prev.className = 'icon-btn calendar-prev';
  prev.appendChild(__icon('chevron-left', 24, 'text'));
  prev.addEventListener('click', function () {
    var total = shown.year * 12 + (shown.month - 1) - 1;
    shown.year = Math.floor(total / 12);
    shown.month = (total % 12) + 1;
    __render();
  });
  head.appendChild(prev);
  var titleBtn = document.createElement('button');
  titleBtn.type = 'button';
  titleBtn.className = 'calendar-title calendar-title-pill calendar-title-btn';
  titleBtn.textContent = monthNames[shown.month - 1] + ' ' + shown.year;
  titleBtn.appendChild(__icon('chevron-down', 16, 'primary'));
  titleBtn.addEventListener('click', function () {
    if (shown.jumping) {
      shown.jumping = false;
    } else {
      shown.dYear = shown.year;
      shown.dMonth = shown.month;
      shown.jumping = true;
    }
    __render();
  });
  head.appendChild(titleBtn);
  var next = document.createElement('button');
  next.type = 'button';
  next.className = 'icon-btn calendar-next';
  next.appendChild(__icon('chevron-right', 24, 'text'));
  next.addEventListener('click', function () {
    var total = shown.year * 12 + (shown.month - 1) + 1;
    shown.year = Math.floor(total / 12);
    shown.month = (total % 12) + 1;
    __render();
  });
  head.appendChild(next);
  wrap.appendChild(head);
  var week = document.createElement('div');
  week.className = 'calendar-week';
  ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].forEach(function (d) {
    var c = document.createElement('span');
    c.className = 'calendar-week-cell';
    c.textContent = d;
    week.appendChild(c);
  });
  wrap.appendChild(week);
  var grid = document.createElement('div');
  grid.className = 'calendar-grid';
  var firstWeekday = new Date(shown.year, shown.month - 1, 1).getDay();
  var count = __daysInMonth(shown.year, shown.month);
  for (var b = 0; b < firstWeekday; b++) {
    var blank = document.createElement('span');
    blank.className = 'calendar-cell';
    grid.appendChild(blank);
  }
  for (var day = 1; day <= count; day++) {
    (function (d) {
      var cell = document.createElement('span');
      cell.className = 'calendar-cell';
      var btn = document.createElement('button');
      btn.type = 'button';
      var isSel = !!selected && selected.year === shown.year && selected.month === shown.month && selected.day === d;
      var isToday = today.year === shown.year && today.month === shown.month && today.day === d;
      btn.className = 'calendar-day' + (isSel ? ' selected' : '') + (isToday && !isSel ? ' today' : '');
      btn.textContent = '' + d;
      btn.addEventListener('click', function () {
        __runChange(el, scope, __composeIso({
          year: shown.year, month: shown.month, day: d,
          hour: selected ? selected.hour : 0, minute: selected ? selected.minute : 0,
        }));
      });
      cell.appendChild(btn);
      grid.appendChild(cell);
    })(day);
  }
  wrap.appendChild(grid);
  if (shown.jumping) {
    // The jump panel as a dialog over the page (runtime
    // prevention round, 2026-11-29, point 5), mirroring the app:
    // the wheels open in an overlay, the grid stays under it, and
    // a backdrop tap discards the draft.
    var overlay = document.createElement('div');
    overlay.className = 'overlay overlay-center';
    var backdrop = document.createElement('div');
    backdrop.className = 'overlay-backdrop';
    backdrop.addEventListener('click', function () { shown.jumping = false; __render(); });
    overlay.appendChild(backdrop);
    var panel = document.createElement('section');
    panel.className = 'dialog';
    var wheels = document.createElement('div');
    wheels.className = 'wheels';
    var mkWheel = function (values, current, pick) {
      var col = document.createElement('div');
      col.className = 'wheel';
      values.forEach(function (v) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'wheel-value' + (v.value === current ? ' selected' : '');
        b.textContent = v.label;
        b.addEventListener('click', function () { pick(v.value); __render(); });
        col.appendChild(b);
      });
      return col;
    };
    var years = [];
    var yStart = Math.min(today.year - 150, shown.dYear);
    var yEnd = Math.max(today.year + 150, shown.dYear);
    for (var y = yStart; y <= yEnd; y++) years.push({ value: y, label: '' + y });
    wheels.appendChild(mkWheel(years, shown.dYear, function (v) { shown.dYear = v; }));
    var months = monthNames.map(function (label, i) { return { value: i + 1, label: label }; });
    wheels.appendChild(mkWheel(months, shown.dMonth, function (v) { shown.dMonth = v; }));
    panel.appendChild(wheels);
    var jrow = document.createElement('div');
    jrow.className = 'calendar-jump-row';
    var chk = document.createElement('button');
    chk.type = 'button';
    chk.className = 'calendar-check';
    chk.appendChild(__icon('check', 20, 'onPrimary'));
    chk.addEventListener('click', function () {
      shown.year = shown.dYear;
      shown.month = shown.dMonth;
      shown.jumping = false;
      __render();
    });
    jrow.appendChild(chk);
    panel.appendChild(jrow);
    overlay.appendChild(panel);
    wrap.appendChild(overlay);
  }
  return wrap;
}
function __avatarInitials(text) {
  var words = String(text === undefined || text === null ? '' : text).replace(/^\s+|\s+$/g, '').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return words[0].charAt(0).toUpperCase();
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
}
function __buildAvatar(el, scope) {
  var src = __attr(el, 'src', scope);
  var sizeRaw = Number(__controlValue(el, 'size', scope));
  var d = isFinite(sizeRaw) && sizeRaw > 0 ? sizeRaw : 40;
  if (src) {
    var img = document.createElement('img');
    img.className = 'avatar-img';
    img.setAttribute('src', String(src));
    img.setAttribute('style', 'width:' + d + 'px;height:' + d + 'px');
    return img;
  }
  var face = document.createElement('span');
  face.className = 'avatar-face';
  face.setAttribute('style', 'width:' + d + 'px;height:' + d + 'px;font-size:' + Math.round(d * 0.4) + 'px');
  face.textContent = __avatarInitials(__attr(el, 'text', scope));
  return face;
}
function __buildAvatarGroup(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'avatar-group';
  var items = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'avatar'; });
  var maxRaw = Number(__controlValue(el, 'max', scope));
  var limit = isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : items.length;
  var shownItems = items.slice(0, limit);
  shownItems.forEach(function (a, i) {
    var ring = document.createElement('span');
    ring.className = 'avatar-ring' + (i > 0 ? ' overlap' : '');
    ring.appendChild(__buildAvatar(a, scope));
    wrap.appendChild(ring);
  });
  var overflow = items.length - shownItems.length;
  if (overflow > 0) {
    var ring2 = document.createElement('span');
    ring2.className = 'avatar-ring overlap';
    var more = document.createElement('span');
    more.className = 'avatar-overflow';
    more.textContent = '+' + overflow;
    ring2.appendChild(more);
    wrap.appendChild(ring2);
  }
  return wrap;
}
function __buildChart(el, scope) {
  var wrap = document.createElement('div');
  wrap.className = 'chart';
  var type = __attr(el, 'type', scope) || 'bar';
  if (type !== 'line' && type !== 'pie') type = 'bar';
  var data = __binding(el, 'data', scope);
  var w = Number(__controlValue(el, 'width', scope));
  var h = Number(__controlValue(el, 'height', scope));
  var model = __chartModel(type, data, isFinite(w) && w > 0 ? w : 320, isFinite(h) && h > 0 ? h : 160, __SWATCHES, 'var(--role-text-muted)');
  wrap.innerHTML = __chartSvg(model);
  return wrap;
}
var __editorStates = {};
function __edParse(value) {
  var text = value === undefined || value === null ? '' : String(value);
  return text.split('\n').map(function (line) {
    if (line.indexOf('## ') === 0) return { kind: 'heading', text: line.slice(3), done: false };
    if (line.indexOf('# ') === 0) return { kind: 'title', text: line.slice(2), done: false };
    if (line.indexOf('> ') === 0) return { kind: 'quote', text: line.slice(2), done: false };
    if (line.indexOf('- [ ] ') === 0) return { kind: 'check', text: line.slice(6), done: false };
    if (line.indexOf('- [x] ') === 0 || line.indexOf('- [X] ') === 0) return { kind: 'check', text: line.slice(6), done: true };
    if (line.indexOf('- ') === 0) return { kind: 'bullet', text: line.slice(2), done: false };
    var numbered = /^\d+\. /.exec(line);
    if (numbered) return { kind: 'number', text: line.slice(numbered[0].length), done: false };
    return { kind: 'body', text: line, done: false };
  });
}
function __edSerialize(blocks) {
  var run = 0;
  return blocks.map(function (b) {
    if (b.kind === 'number') { run += 1; return run + '. ' + b.text; }
    run = 0;
    if (b.kind === 'title') return '# ' + b.text;
    if (b.kind === 'heading') return '## ' + b.text;
    if (b.kind === 'quote') return '> ' + b.text;
    if (b.kind === 'check') return (b.done ? '- [x] ' : '- [ ] ') + b.text;
    if (b.kind === 'bullet') return '- ' + b.text;
    return b.text;
  }).join('\n');
}
function __edSetKind(blocks, index, kind) {
  return blocks.map(function (b, i) {
    return i === index ? { kind: kind, text: b.text, done: kind === 'check' ? b.done : false } : b;
  });
}
function __edSpans(text, marker) {
  var spans = [];
  var m = marker.length;
  var i = 0;
  while (i < text.length) {
    if (marker === '*' && text.indexOf('**', i) === i) { i += 2; continue; }
    if (text.indexOf(marker, i) === i) {
      var close = text.indexOf(marker, i + m);
      if (close > i + m) {
        spans.push({ outerStart: i, contentStart: i + m, contentEnd: close, outerEnd: close + m });
        i = close + m;
        continue;
      }
    }
    i += 1;
  }
  return spans;
}
function __edMarksOutside(text, s, e, marker) {
  var m = marker.length;
  if (s < m || text.slice(s - m, s) !== marker || text.slice(e, e + m) !== marker) return false;
  if (marker === '*') {
    if (text[s - 2] === '*') return false;
    if (text[e + 1] === '*') return false;
  }
  return true;
}
function __edMarksInside(inner, marker) {
  if (inner.length <= 2 * marker.length) return false;
  if (inner.indexOf(marker) !== 0 || inner.slice(inner.length - marker.length) !== marker) return false;
  if (marker === '*' && inner.indexOf('**') === 0) return false;
  return true;
}
function __edToggleInline(text, start, end, marker) {
  var m = marker.length;
  var s = Math.max(0, Math.min(start, text.length));
  var e = Math.max(s, Math.min(end, text.length));
  if (s < e) {
    if (__edMarksOutside(text, s, e, marker)) {
      return { text: text.slice(0, s - m) + text.slice(s, e) + text.slice(e + m), start: s - m, end: e - m };
    }
    var inner = text.slice(s, e);
    if (__edMarksInside(inner, marker)) {
      return { text: text.slice(0, s) + inner.slice(m, inner.length - m) + text.slice(e), start: s, end: e - 2 * m };
    }
    return { text: text.slice(0, s) + marker + inner + marker + text.slice(e), start: s + m, end: e + m };
  }
  var spans = __edSpans(text, marker);
  for (var k = 0; k < spans.length; k++) {
    var sp = spans[k];
    if (s >= sp.outerStart && s <= sp.outerEnd) {
      var caret = Math.max(sp.contentStart - m, Math.min(s - m, sp.contentEnd - m));
      return { text: text.slice(0, sp.outerStart) + text.slice(sp.contentStart, sp.contentEnd) + text.slice(sp.outerEnd), start: caret, end: caret };
    }
  }
  return { text: text, start: s, end: e };
}
function __edInlineActive(text, start, end, marker) {
  var s = Math.max(0, Math.min(start, text.length));
  var e = Math.max(s, Math.min(end, text.length));
  if (s < e) {
    if (__edMarksOutside(text, s, e, marker)) return true;
    return __edMarksInside(text.slice(s, e), marker);
  }
  var spans = __edSpans(text, marker);
  for (var k = 0; k < spans.length; k++) {
    if (s >= spans[k].contentStart && s <= spans[k].contentEnd) return true;
  }
  return false;
}
var __ED_MARKS = [
  { marker: '**', key: 'bold' },
  { marker: '~~', key: 'strike' },
  { marker: '++', key: 'underline' },
  { marker: '*', key: 'italic' },
];
function __edParseInline(text) {
  var runs = [];
  var plain = '';
  function flush() {
    if (plain) {
      runs.push({ text: plain, bold: false, italic: false, underline: false, strike: false });
      plain = '';
    }
  }
  var i = 0;
  while (i < text.length) {
    var hit = null;
    for (var j = 0; j < __ED_MARKS.length; j++) {
      if (text.indexOf(__ED_MARKS[j].marker, i) === i) { hit = __ED_MARKS[j]; break; }
    }
    if (hit) {
      var close = text.indexOf(hit.marker, i + hit.marker.length);
      if (close > i + hit.marker.length) {
        flush();
        var run = { text: text.slice(i + hit.marker.length, close), bold: false, italic: false, underline: false, strike: false };
        run[hit.key] = true;
        runs.push(run);
        i = close + hit.marker.length;
        continue;
      }
    }
    plain += text[i];
    i += 1;
  }
  flush();
  return runs;
}
function __edSetText(blocks, index, text) {
  return blocks.map(function (b, i) {
    return i === index ? { kind: b.kind, text: text, done: b.done } : b;
  });
}
function __edOffsets(blocks) {
  var lines = __edSerialize(blocks).split('\n');
  var out = [];
  var pos = 0;
  blocks.forEach(function (b, i) {
    var line = lines[i] || '';
    out.push({ start: pos, prefix: Math.max(0, line.length - b.text.length) });
    pos += line.length + 1;
  });
  return out;
}
function __edLineAt(blocks, offset) {
  var offs = __edOffsets(blocks);
  var idx = 0;
  offs.forEach(function (o, i) {
    if (offset >= o.start) idx = i;
  });
  return idx;
}
function __edToggleInValue(blocks, start, end, marker) {
  var total = __edSerialize(blocks).length;
  var s = Math.max(0, Math.min(start, total));
  var e = Math.max(s, Math.min(end, total));
  var offs = __edOffsets(blocks);
  if (s === e) {
    var li = __edLineAt(blocks, s);
    var o = offs[li];
    var local = Math.max(0, Math.min(s - o.start - o.prefix, blocks[li].text.length));
    var outC = __edToggleInline(blocks[li].text, local, local, marker);
    if (outC.text === blocks[li].text) return { blocks: blocks, start: s, end: e };
    return {
      blocks: __edSetText(blocks, li, outC.text),
      start: o.start + o.prefix + outC.start,
      end: o.start + o.prefix + outC.end,
    };
  }
  var next = blocks;
  var shift = 0;
  var touched = false;
  var newStart = s;
  var newEnd = e;
  for (var li2 = 0; li2 < blocks.length; li2++) {
    var o2 = offs[li2];
    var lineTextStart = o2.start + o2.prefix;
    var lineTextEnd = lineTextStart + blocks[li2].text.length;
    var segS = Math.max(s, lineTextStart);
    var segE = Math.min(e, lineTextEnd);
    if (segS >= segE) continue;
    var out;
    var spans = segS === lineTextStart && segE === lineTextEnd ? __edSpans(blocks[li2].text, marker) : [];
    if (spans.length > 0) {
      var t = blocks[li2].text;
      for (var k = spans.length - 1; k >= 0; k--) {
        var sp = spans[k];
        t = t.slice(0, sp.outerStart) + t.slice(sp.contentStart, sp.contentEnd) + t.slice(sp.outerEnd);
      }
      out = { text: t, start: 0, end: t.length };
    } else {
      out = __edToggleInline(blocks[li2].text, segS - lineTextStart, segE - lineTextStart, marker);
    }
    if (out.text === blocks[li2].text) continue;
    next = __edSetText(next, li2, out.text);
    if (!touched) {
      newStart = o2.start + o2.prefix + out.start;
      touched = true;
    }
    newEnd = o2.start + shift + o2.prefix + out.end;
    shift += out.text.length - blocks[li2].text.length;
  }
  return { blocks: next, start: newStart, end: newEnd };
}
function __edActiveInValue(blocks, start, end, marker) {
  var li = __edLineAt(blocks, start);
  var o = __edOffsets(blocks)[li];
  var text = blocks[li].text;
  var localS = Math.max(0, Math.min(start - o.start - o.prefix, text.length));
  var localE = Math.max(localS, Math.min(end - o.start - o.prefix, text.length));
  return __edInlineActive(text, localS, localE, marker);
}
function __edKindClass(kind) {
  if (kind === 'title') return ' ed-title';
  if (kind === 'heading') return ' ed-heading';
  if (kind === 'quote') return ' ed-quote';
  return '';
}
function __edRunNode(run) {
  var node = document.createTextNode(run.text);
  function wrapIt(tag) {
    var el = document.createElement(tag);
    el.appendChild(node);
    node = el;
  }
  if (run.strike) wrapIt('s');
  if (run.underline) wrapIt('u');
  if (run.italic) wrapIt('em');
  if (run.bold) wrapIt('strong');
  return node;
}
function __buildEditor(el, scope, form, path) {
  var wrap = document.createElement('div');
  wrap.className = 'field';
  var labelText = __attr(el, 'label', scope);
  if (labelText) {
    var ls = document.createElement('span');
    ls.className = 'field-label';
    ls.textContent = String(labelText);
    wrap.appendChild(ls);
  }
  var disabled = __truthy(__controlValue(el, 'disabled', scope));
  var current = __controlValue(el, 'value', scope);
  var text = current === undefined || current === null ? '' : String(current);
  var blocks = __edParse(text);
  var st = __editorStates[path];
  if (!st) st = __editorStates[path] = { editing: false, styles: true, move: false, focus: false, selStart: 0, selEnd: 0, area: null };
  if (!st.editing) st.area = null;
  var caretLine = st.editing ? __edLineAt(blocks, st.selStart) : null;
  var frame = document.createElement('div');
  frame.className = 'editor-frame';
  function commitText(nextText, focusSel) {
    if (focusSel) {
      st.focus = true;
      st.selStart = focusSel.start;
      st.selEnd = focusSel.end;
    }
    __runChange(el, scope, nextText);
  }
  function commit(nextBlocks, focusSel) {
    commitText(__edSerialize(nextBlocks), focusSel);
  }
  function liveSelection() {
    if (st.area && typeof st.area.selectionStart === 'number') {
      return { start: st.area.selectionStart, end: st.area.selectionEnd };
    }
    return { start: st.selStart, end: st.selEnd };
  }
  function caretLocal() {
    if (caretLine === null) return 0;
    var offs = __edOffsets(blocks);
    return Math.max(0, Math.min(st.selStart - offs[caretLine].start - offs[caretLine].prefix, blocks[caretLine].text.length));
  }
  function placeCaret(list, line, local) {
    var offs = __edOffsets(list);
    var pos = offs[line].start + offs[line].prefix + Math.min(local, list[line].text.length);
    return { start: pos, end: pos };
  }
  var head = document.createElement('div');
  head.className = 'editor-head';
  if (st.styles) {
    var chips = document.createElement('div');
    chips.className = 'editor-chips';
    [['Title', 'title'], ['Heading', 'heading'], ['Body', 'body'], ['Quote', 'quote'], ['Checklist', 'check'], ['List', 'bullet']].forEach(function (pair) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'editor-chip' + (caretLine !== null && blocks[caretLine].kind === pair[1] ? ' on' : '');
      b.textContent = pair[0];
      b.disabled = disabled || !st.editing;
      b.addEventListener('click', function () {
        if (!st.editing || caretLine === null) return;
        var local = caretLocal();
        var next = __edSetKind(blocks, caretLine, pair[1]);
        commit(next, placeCaret(next, caretLine, local));
      });
      chips.appendChild(b);
    });
    head.appendChild(chips);
  }
  var tools = document.createElement('div');
  tools.className = 'editor-tools';
  function tool(label, cls, on, act) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'editor-tool' + (on ? ' on' : '');
    if (cls) {
      var sp = document.createElement('span');
      sp.className = cls;
      sp.textContent = label;
      b.appendChild(sp);
    } else {
      b.textContent = label;
    }
    b.disabled = disabled;
    b.addEventListener('click', act);
    tools.appendChild(b);
    return b;
  }
  tool('Aa', null, st.styles, function () {
    st.styles = !st.styles;
    __render();
  });
  function markTool(label, cls, marker) {
    var on = st.editing && __edActiveInValue(blocks, st.selStart, st.selEnd, marker);
    tool(label, cls, on, function () {
      if (!st.editing) return;
      var selNow = liveSelection();
      var out = __edToggleInValue(blocks, selNow.start, selNow.end, marker);
      if (__edSerialize(out.blocks) === text) return;
      commit(out.blocks, { start: out.start, end: out.end });
    });
  }
  markTool('B', 'ed-b', '**');
  markTool('I', 'ed-i', '*');
  markTool('U', 'ed-u', '++');
  markTool('S', 'ed-s', '~~');
  function kindTool(label, kind) {
    tool(label, null, caretLine !== null && blocks[caretLine].kind === kind, function () {
      if (!st.editing || caretLine === null) return;
      var local = caretLocal();
      var target = blocks[caretLine].kind === kind ? 'body' : kind;
      var next = __edSetKind(blocks, caretLine, target);
      commit(next, placeCaret(next, caretLine, local));
    });
  }
  kindTool('☑', 'check');
  kindTool('•', 'bullet');
  kindTool('1.', 'number');
  tool('⠿', null, st.move, function () {
    if (!st.editing) {
      st.editing = true;
      st.move = true;
      st.focus = true;
      st.selStart = st.selEnd = text.length;
    } else {
      st.move = !st.move;
    }
    __render();
  });
  head.appendChild(tools);
  frame.appendChild(head);
  var body = document.createElement('div');
  body.className = 'editor-blocks';
  if (st.editing) {
    var area = document.createElement('textarea');
    st.area = area;
    area.className = 'ed-input ed-field';
    area.setAttribute('rows', String(Math.max(2, blocks.length)));
    area.value = text;
    var ph = __attr(el, 'placeholder', scope);
    if (ph) area.setAttribute('placeholder', String(ph));
    if (disabled) area.disabled = true;
    area.addEventListener('select', function () {
      if (typeof area.selectionStart === 'number') {
        st.selStart = area.selectionStart;
        st.selEnd = area.selectionEnd;
      }
    });
    area.addEventListener('input', function () {
      var caret = typeof area.selectionStart === 'number' ? area.selectionStart : area.value.length;
      st.selStart = st.selEnd = caret;
      commitText(area.value, { start: caret, end: caret });
    });
    body.appendChild(area);
    var bar = document.createElement('div');
    bar.className = 'ed-editbar';
    if (st.move) {
      var moveRow = document.createElement('span');
      moveRow.className = 'ed-moverow';
      [['▲', -1], ['▼', 1]].forEach(function (step) {
        var mb = document.createElement('button');
        mb.type = 'button';
        mb.textContent = step[0];
        mb.disabled = disabled || caretLine === null || (step[1] < 0 && caretLine === 0) || (step[1] > 0 && caretLine === blocks.length - 1);
        mb.addEventListener('click', function () {
          if (caretLine === null) return;
          var target = caretLine + step[1];
          if (target < 0 || target >= blocks.length) return;
          var local = caretLocal();
          var next = blocks.slice();
          var held = next[caretLine];
          next[caretLine] = next[target];
          next[target] = held;
          commit(next, placeCaret(next, target, local));
        });
        moveRow.appendChild(mb);
      });
      bar.appendChild(moveRow);
    } else {
      bar.appendChild(document.createElement('span'));
    }
    var doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'ed-done';
    doneBtn.textContent = 'Done';
    doneBtn.disabled = disabled;
    doneBtn.addEventListener('click', function () {
      st.editing = false;
      st.move = false;
      st.focus = false;
      __render();
    });
    bar.appendChild(doneBtn);
    body.appendChild(bar);
    if (st.focus) {
      st.focus = false;
      var wantStart = st.selStart;
      var wantEnd = st.selEnd;
      if (typeof setTimeout === 'function') {
        setTimeout(function () {
          if (area.focus) area.focus();
          if (area.setSelectionRange) {
            try { area.setSelectionRange(wantStart, wantEnd); } catch (err) { /* the shim has no selection */ }
          }
        }, 0);
      }
    }
  } else {
    var numRun = 0;
    blocks.forEach(function (blk, i) {
      if (blk.kind === 'number') numRun += 1;
      else numRun = 0;
      var ordinal = numRun;
      var row = document.createElement('div');
      row.className = 'ed-block' + __edKindClass(blk.kind);
      if (blk.kind === 'check') {
        var ring = document.createElement('span');
        ring.className = 'ed-ring' + (blk.done ? ' done' : '');
        ring.textContent = blk.done ? '✓' : '';
        ring.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          if (disabled) return;
          var next = blocks.map(function (b, j) { return j === i ? { kind: b.kind, text: b.text, done: !b.done } : b; });
          st.focus = false;
          __runChange(el, scope, __edSerialize(next));
        });
        row.appendChild(ring);
      }
      if (blk.kind === 'bullet') {
        var gut = document.createElement('span');
        gut.className = 'ed-gutter';
        gut.textContent = '•';
        row.appendChild(gut);
      }
      if (blk.kind === 'number') {
        var gutN = document.createElement('span');
        gutN.className = 'ed-gutter';
        gutN.textContent = ordinal + '.';
        row.appendChild(gutN);
      }
      if (blk.kind === 'quote') {
        var bar2 = document.createElement('span');
        bar2.className = 'ed-quote-bar';
        row.appendChild(bar2);
      }
      var txt = document.createElement('span');
      txt.className = 'ed-text' + (blk.kind === 'check' && blk.done ? ' ed-done' : '');
      if (blk.text === '') {
        txt.innerHTML = '&nbsp;';
      } else {
        __edParseInline(blk.text).forEach(function (run) {
          txt.appendChild(__edRunNode(run));
        });
      }
      txt.addEventListener('click', function () {
        if (disabled) return;
        var offs = __edOffsets(blocks);
        var pos = offs[i].start + offs[i].prefix + blk.text.length;
        st.editing = true;
        st.focus = true;
        st.selStart = st.selEnd = pos;
        __render();
      });
      row.appendChild(txt);
      body.appendChild(row);
    });
  }
  frame.appendChild(body);
  wrap.appendChild(frame);
  return wrap;
}
function __buildColorPicker(el, scope, path, form) {
  var wrap = document.createElement('div');
  wrap.className = 'field';
  var labelText = __attr(el, 'label', scope);
  if (labelText) {
    var ls = document.createElement('span');
    ls.className = 'field-label';
    ls.textContent = String(labelText);
    wrap.appendChild(ls);
  }
  var current = __controlValue(el, 'value', scope);
  current = current === undefined || current === null ? '' : String(current);
  var box = document.createElement('div');
  box.className = 'picker-box';
  var chip = document.createElement('span');
  chip.className = 'color-chip';
  if (current) chip.setAttribute('style', 'background:' + current);
  box.appendChild(chip);
  var val = document.createElement('span');
  val.className = 'picker-value' + (current ? '' : ' placeholder');
  val.textContent = current || __attr(el, 'placeholder', scope) || 'Pick a colour';
  box.appendChild(val);
  var chev = document.createElement('span');
  chev.className = 'select-chevron';
  chev.appendChild(__icon('chevron-right', 24, 'textMuted'));
  box.appendChild(chev);
  box.addEventListener('click', function () {
    __colorStates[path] = true;
    __render();
  });
  wrap.appendChild(box);
  if (__colorStates[path]) {
    var overlay = document.createElement('div');
    overlay.className = 'overlay';
    var backdrop = document.createElement('div');
    backdrop.className = 'overlay-backdrop';
    backdrop.addEventListener('click', function () {
      __colorStates[path] = false;
      __render();
    });
    overlay.appendChild(backdrop);
    var sheet = document.createElement('section');
    sheet.className = 'sheet';
    var handle = document.createElement('div');
    handle.className = 'sheet-handle';
    sheet.appendChild(handle);
    var draft = __hexToHsv(current) || { h: 4, s: 0.83, v: 0.85 };
    var swLabel = document.createElement('span');
    swLabel.className = 'field-label';
    swLabel.textContent = 'Pick a swatch';
    sheet.appendChild(swLabel);
    var swRow = document.createElement('div');
    swRow.className = 'swatch-row';
    __SWATCHES.forEach(function (hex) {
      var sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'swatch' + (hex.toLowerCase() === __hsvToHex(draft).toLowerCase() ? ' selected' : '');
      sw.setAttribute('style', 'background:' + hex);
      sw.setAttribute('data-hex', hex);
      sw.addEventListener('click', function () {
        __colorStates[path] = false;
        __runChange(el, scope, hex);
      });
      swRow.appendChild(sw);
    });
    sheet.appendChild(swRow);
    var stage = document.createElement('div');
    stage.className = 'color-stage';
    var square = document.createElement('div');
    square.className = 'sv-square';
    var cursor = document.createElement('div');
    cursor.className = 'sv-cursor';
    square.appendChild(cursor);
    stage.appendChild(square);
    var bar = document.createElement('div');
    bar.className = 'hue-bar';
    var thumb = document.createElement('div');
    thumb.className = 'hue-thumb';
    bar.appendChild(thumb);
    stage.appendChild(bar);
    sheet.appendChild(stage);
    var hexRow = document.createElement('div');
    hexRow.className = 'color-hex-row';
    var customRow = document.createElement('div');
    customRow.className = 'field';
    customRow.style.flex = '1';
    var customInput = document.createElement('input');
    customInput.className = 'field-input color-custom';
    customInput.setAttribute('placeholder', '#d93025');
    customRow.appendChild(customInput);
    hexRow.appendChild(customRow);
    var dot = document.createElement('div');
    dot.className = 'color-dot';
    hexRow.appendChild(dot);
    sheet.appendChild(hexRow);
    var applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'btn color-apply';
    applyBtn.textContent = 'Use this colour';
    applyBtn.addEventListener('click', function () {
      var typed = __hexToHsv(customInput.value);
      __colorStates[path] = false;
      __runChange(el, scope, typed ? __hsvToHex(typed) : __hsvToHex(draft));
    });
    sheet.appendChild(applyBtn);
    function paint() {
      var hex = __hsvToHex(draft);
      square.style.background = 'linear-gradient(to bottom, rgba(0,0,0,0), #000000), linear-gradient(to right, #ffffff, ' + __hsvToHex({ h: draft.h, s: 1, v: 1 }) + ')';
      cursor.style.left = (draft.s * 100) + '%';
      cursor.style.top = ((1 - draft.v) * 100) + '%';
      thumb.style.top = (draft.h / 360 * 100) + '%';
      dot.style.background = hex;
      if (document.activeElement !== customInput) customInput.value = hex.slice(1);
    }
    function dragSquare(e) {
      var r = square.getBoundingClientRect();
      draft.s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      draft.v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      paint();
    }
    function dragBar(e) {
      var r = bar.getBoundingClientRect();
      draft.h = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * 360;
      paint();
    }
    function wireDrag(node, fn) {
      node.addEventListener('pointerdown', function (e) {
        fn(e);
        var move = function (ev) { fn(ev); };
        var up = function () {
          node.removeEventListener('pointermove', move);
          node.removeEventListener('pointerup', up);
          node.removeEventListener('pointercancel', up);
        };
        node.addEventListener('pointermove', move);
        node.addEventListener('pointerup', up);
        node.addEventListener('pointercancel', up);
      });
    }
    wireDrag(square, dragSquare);
    wireDrag(bar, dragBar);
    customInput.addEventListener('input', function () {
      var hsv = __hexToHsv(customInput.value);
      if (hsv) { draft = hsv; paint(); }
    });
    paint();
    overlay.appendChild(sheet);
    wrap.appendChild(overlay);
  }
  return wrap;
}
function __buildBreadcrumbs(el, scope, path, form) {
  var wrap = document.createElement('nav');
  wrap.className = 'breadcrumbs';
  var items = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'crumb'; });
  items.forEach(function (crumb, i) {
    if (i > 0) {
      var sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.appendChild(__icon('chevron-right', 20, 'textMuted'));
      wrap.appendChild(sep);
    }
    var last = i === items.length - 1;
    var label = __declText(crumb, scope);
    if (last) {
      var cur = document.createElement('span');
      cur.className = 'crumb current';
      cur.textContent = label;
      wrap.appendChild(cur);
      return;
    }
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'crumb';
    b.textContent = label;
    __attachEvents(b, crumb, scope);
    __attachNav(b, crumb, scope);
    wrap.appendChild(b);
  });
  return wrap;
}
function __buildCore(el, scope, path, form) {
  if (el.tag === 'ng-content') {
    // Content projection (Stage 12): paint the content the host wrote
    // inside this component's tag, in the host's scope; a nested
    // <ng-content> inside that content sees the outer content.
    var content = scope.__content;
    if (!content) return [];
    var cs = __extend(content.scope, {});
    cs.__content = content.outer;
    return __buildNodes(content.nodes, cs, path + '/content', form);
  }
  if (el.tag === 'router-outlet') return __buildOutlet(el, scope, path);
  if (COMPONENTS[el.tag]) return __buildChild(el, scope, path);
  if (el.tag === 'datetime-picker') return [__buildPicker(el, scope, path)];
  // Data display (Stage 11): dedicated builders, like the picker.
  if (el.tag === 'tabs') return [__buildTabs(el, scope, path, form)];
  if (el.tag === 'accordion') return [__buildAccordion(el, scope, path, form)];
  if (el.tag === 'panel') return [__buildPanel(el, scope, path, form)];
  if (el.tag === 'table') return [__buildTable(el, scope, path)];
  if (el.tag === 'menu') return __buildMenu(el, scope, path, form);
  if (el.tag === 'stepper') return [__buildStepper(el, scope, path, form)];
  if (el.tag === 'select') return [__buildSelect(el, scope, path, form)];
  if (el.tag === 'tree-node') return [__buildTreeNode(el, scope, path, form)];
  if (el.tag === 'column' || el.tag === 'tab' || el.tag === 'step') return [];
  // Stage 15 builders, the same dedicated pattern.
  if (el.tag === 'bottom-nav') return [__buildBottomNav(el, scope, path, form)];
  if (el.tag === 'rating') return [__buildRating(el, scope, path)];
  if (el.tag === 'otp') return [__buildOtp(el, scope, path)];
  if (el.tag === 'carousel') return [__buildCarousel(el, scope, path, form)];
  if (el.tag === 'file-picker') return [__buildFilePicker(el, scope, path)];
  if (el.tag === 'timeline') return [__buildTimeline(el, scope, path, form)];
  if (el.tag === 'calendar') return [__buildCalendar(el, scope, path)];
  if (el.tag === 'avatar') return [__buildAvatar(el, scope)];
  if (el.tag === 'avatar-group') return [__buildAvatarGroup(el, scope, path, form)];
  if (el.tag === 'chart') return [__buildChart(el, scope)];
  if (el.tag === 'editor') return [__buildEditor(el, scope, form, path)];
  if (el.tag === 'color-picker') return [__buildColorPicker(el, scope, path, form)];
  if (el.tag === 'breadcrumbs') return [__buildBreadcrumbs(el, scope, path, form)];
  if (el.tag === 'nav-item' || el.tag === 'row-action' || el.tag === 'crumb' || el.tag === 'timeline-item') return [];
  if (el.tag === 'slider') return [__buildSlider(el, scope, path)];
  if (el.tag === 'progress-bar') return [__buildProgress(el, scope)];
  if (el.tag === 'spinner') return [__buildSpinner(el, scope)];
  if (el.tag === 'chip') return [__buildChip(el, scope, path, form)];
  var kidsForm = form;
  if (el.tag === 'form') kidsForm = __formCtx(el, scope);
  if (el.attrs['formArrayName'] !== undefined && kidsForm && kidsForm.group && kidsForm.group.get) {
    var arr = kidsForm.group.get(el.attrs['formArrayName']);
    if (arr) {
      var extended = {};
      Object.keys(kidsForm).forEach(function (k) { extended[k] = kidsForm[k]; });
      extended.array = arr;
      kidsForm = extended;
    }
  }
  var isScreenEl = el.tag === 'screen';
  var nestedScreen = isScreenEl && __screenDepth > 0;
  if (isScreenEl) __screenDepth++;
  var kids = __buildNodes(el.children, scope, path, kidsForm);
  if (isScreenEl) __screenDepth--;
  function wrap(tag, cls) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    kids.forEach(function (k) { d.appendChild(k); });
    return [d];
  }
  var title = __attr(el, 'title', scope);
  switch (el.tag) {
    case 'screen': {
      // A screen inside a screen renders embedded (2026-11-27):
      // a flat themed region, no second phone frame and no
      // scroll cues, matching the runtime's embedded screen.
      if (nestedScreen) return [wrap('div', 'screen-embedded')[0]];
      var scr = wrap('div', 'screen')[0];
      // Stage 15: pull to refresh and infinite scroll. The cues
      // are documented preview affordances (a DOM preview cannot
      // pull or scroll to an end): the top cue fires (refresh),
      // the bottom cue fires (endReached), and a bound refreshing
      // flag shows the spinner row, the native spinner's stand-in.
      var hasRefresh = el.eventBindings.some(function (ev) { return ev.name === 'refresh'; });
      var hasEnd = el.eventBindings.some(function (ev) { return ev.name === 'endReached'; });
      var scrOut = [];
      if (__truthy(__controlValue(el, 'refreshing', scope))) {
        var spinRow = document.createElement('div');
        spinRow.className = 'refresh-row';
        var spinSpan = document.createElement('span');
        spinSpan.className = 'spinner';
        spinSpan.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="' + __SPINNER_ARC + '" stroke="var(--role-primary)" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>';
        spinRow.appendChild(spinSpan);
        var spinWrap = document.createElement('div');
        spinWrap.className = 'screen';
        spinWrap.appendChild(spinRow);
        scrOut.push(spinWrap);
      } else if (hasRefresh) {
        var cueTop = document.createElement('div');
        cueTop.className = 'scroll-cue';
        var cueBtn = document.createElement('button');
        cueBtn.type = 'button';
        cueBtn.className = 'refresh-cue';
        cueBtn.textContent = 'Pull to refresh (preview: tap)';
        cueBtn.addEventListener('click', function () { __runEvent(el, scope, 'refresh', undefined); });
        cueTop.appendChild(cueBtn);
        scrOut.push(cueTop);
      }
      scrOut.push(scr);
      if (hasEnd) {
        var cueBottom = document.createElement('div');
        cueBottom.className = 'scroll-cue';
        var endBtn = document.createElement('button');
        endBtn.type = 'button';
        endBtn.className = 'end-cue';
        endBtn.textContent = 'Load more (preview: tap)';
        endBtn.addEventListener('click', function () { if (el.booleanAttrs.indexOf('haptic') >= 0 && navigator.vibrate) navigator.vibrate(8); __runEvent(el, scope, 'endReached', undefined); });
        cueBottom.appendChild(endBtn);
        scrOut.push(cueBottom);
      }
      return scrOut;
    }
    case 'appbar': {
      var bar = document.createElement('header');
      // Gradient shell round (2026-11-17): tone, pin, back,
      // actionIcon and projected children, mirroring RgAppbar and
      // the static renderer.
      var gradientBar = el.attrs['tone'] === 'gradient';
      bar.className = 'appbar' + (gradientBar ? ' gradient' : '')
        + (el.attrs['tone'] === 'plain' ? ' plain' : '')
        + (el.attrs['tone'] === 'tint' ? ' tint' : '')
        + (el.booleanAttrs.indexOf('pin') >= 0 ? ' pin' : '');
      var iconRole = gradientBar ? 'onPrimary' : 'textMuted';
      var centeredBar = el.attrs['titleAlign'] === 'center';
      var leftIcon = null;
      if (el.booleanAttrs.indexOf('back') >= 0) leftIcon = __icon('chevron-left', 24, iconRole);
      else if (el.booleanAttrs.indexOf('menu') >= 0) leftIcon = __icon('menu', 24, iconRole);
      var search = __attr(el, 'search', scope);
      var mid = document.createElement('span');
      if (search) { mid.className = centeredBar ? 'search center' : 'search'; mid.textContent = String(search); }
      else { mid.className = centeredBar ? 'appbar-title center' : 'appbar-title'; mid.textContent = title ? String(title) : ''; }
      var actionIcon = __attr(el, 'actionIcon', scope);
      var actionIcon2 = __attr(el, 'actionIcon2', scope);
      var avatar = __attr(el, 'avatar', scope);
      var rightIcon = null;
      if (actionIcon || actionIcon2) {
        rightIcon = document.createElement('span');
        rightIcon.className = 'appbar-actions';
        if (actionIcon) rightIcon.appendChild(__icon(actionIcon, 24, gradientBar ? 'onPrimary' : 'primary'));
        if (actionIcon2) rightIcon.appendChild(__icon(actionIcon2, 24, gradientBar ? 'onPrimary' : 'primary'));
      }
      else if (avatar) {
        rightIcon = document.createElement('span');
        rightIcon.className = 'avatar';
        rightIcon.textContent = String(avatar).charAt(0);
      }
      var leftZone = null;
      var rightZone = null;
      if (centeredBar) {
        leftZone = document.createElement('span');
        leftZone.className = 'appbar-side';
        if (leftIcon) leftZone.appendChild(leftIcon);
        rightZone = document.createElement('span');
        rightZone.className = 'appbar-side end';
        if (rightIcon) rightZone.appendChild(rightIcon);
      }
      var hasRowLive = !!(title || search || leftIcon || rightIcon);
      if (kids.length) {
        bar.className += ' has-children';
        if (hasRowLive) {
          var zones = document.createElement('div');
          zones.className = 'appbar-row';
          if (centeredBar) {
            zones.appendChild(leftZone);
            zones.appendChild(mid);
            zones.appendChild(rightZone);
          } else {
            if (leftIcon) zones.appendChild(leftIcon);
            zones.appendChild(mid);
            if (rightIcon) zones.appendChild(rightIcon);
          }
          bar.appendChild(zones);
        }
        var childWrap = document.createElement('div');
        childWrap.className = 'appbar-children' + (hasRowLive ? '' : ' flush');
        kids.forEach(function (k) { childWrap.appendChild(k); });
        bar.appendChild(childWrap);
      } else if (centeredBar) {
        bar.appendChild(leftZone);
        bar.appendChild(mid);
        bar.appendChild(rightZone);
      } else {
        if (leftIcon) bar.appendChild(leftIcon);
        bar.appendChild(mid);
        if (rightIcon) bar.appendChild(rightIcon);
      }
      var progVal = __attr(el, 'progress', scope);
      if (typeof progVal === 'number') {
        var prog = document.createElement('div');
        prog.className = 'appbar-progress';
        var progFill = document.createElement('div');
        progFill.style.width = Math.min(100, Math.max(0, progVal)) + '%';
        prog.appendChild(progFill);
        return [bar, prog];
      }
      return [bar];
    }

    case 'h1': return __gradText(el, scope, wrap('h1', 'display'));
    case 'h2': return __gradText(el, scope, wrap('h2', 'heading'));
    case 'h3': return __gradText(el, scope, wrap('h3', 'title'));
    case 'p': return __gradText(el, scope, wrap('p', 'body'));
    case 'code': return wrap('pre', 'code');
    case 'label': return __gradText(el, scope, wrap('span', 'label'));
    case 'span': {
      var sp = wrap('span', '');
      if (el.attrs['class']) sp[0].className = el.attrs['class'];
      return __gradText(el, scope, sp);
    }
    case 'card': {
      var cardEl = wrap('section', 'card');
      __attachEvents(cardEl[0], el, scope);
      return cardEl;
    }
    case 'sheet': return __overlayShell(el, scope, path, form, kids, 'sheet');
    case 'dialog': return __overlayShell(el, scope, path, form, kids, 'dialog');
    case 'drawer': return __overlayShell(el, scope, path, form, kids, 'drawer');
    case 'menu-item': {
      var mi = document.createElement('div');
      mi.className = 'menu-item';
      var miIcon = el.attrs['icon'];
      if (miIcon) mi.appendChild(__icon(miIcon, 24, 'textMuted'));
      var miLabel = document.createElement('span');
      kids.forEach(function (k) { miLabel.appendChild(k); });
      mi.appendChild(miLabel);
      __attachEvents(mi, el, scope);
      // The owning menu is captured at build time: the stack only
      // holds it while __buildMenu is building its items, which is
      // exactly when this case runs. Choosing the item closes it.
      var menuCtx = __menuStack[__menuStack.length - 1];
      mi.addEventListener('click', function () {
        if (menuCtx) __runClose(menuCtx.el, menuCtx.scope);
      });
      if (__truthy(__controlValue(el, 'disabled', scope))) mi.style.opacity = '0.38';
      return [mi];
    }
    case 'divider': {
      var dv = document.createElement('div');
      dv.className = 'divider';
      return [dv];
    }
    case 'grid-list': {
      var gl = wrap('div', 'grid-list')[0];
      var colsRaw = Number(el.attrs['cols']);
      var cols = isFinite(colsRaw) && colsRaw > 0 ? Math.floor(colsRaw) : 2;
      // Stage 15: masonry paints with CSS columns, the app builds
      // column stacks from the same tiles.
      if (el.attrs['mode'] === 'masonry') {
        gl.className = 'grid-list masonry';
        gl.style.columnCount = '' + cols;
      } else {
        gl.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
      }
      return [gl];
    }
    case 'skeleton': {
      var sk = document.createElement('div');
      var skShape = el.attrs['shape'] || 'line';
      sk.className = 'skeleton ' + skShape;
      var skW = Number(el.attrs['width']);
      var skH = Number(el.attrs['height']);
      var skS = Number(el.attrs['size']);
      if (skShape === 'circle') {
        var skD = isFinite(skS) && skS > 0 ? skS : 40;
        sk.setAttribute('style', 'width:' + skD + 'px;height:' + skD + 'px');
      } else if (skShape === 'block') {
        sk.setAttribute('style', 'width:' + (isFinite(skW) && skW > 0 ? skW + 'px' : '100%') + ';height:' + (isFinite(skH) && skH > 0 ? skH + 'px' : '96px'));
      } else {
        sk.setAttribute('style', 'width:' + (isFinite(skW) && skW > 0 ? skW + 'px' : '100%') + ';height:' + (isFinite(skH) && skH > 0 ? skH + 'px' : '14px'));
      }
      return [sk];
    }
    case 'image': {
      var im = document.createElement('img');
      im.className = 'rg-image';
      var imSrc = __attr(el, 'src', scope);
      if (imSrc) im.setAttribute('src', String(imSrc));
      var imW = Number(el.attrs['width']);
      var imH = Number(el.attrs['height']);
      var imFit = el.attrs['resize'] === 'contain' ? 'contain' : el.attrs['resize'] === 'stretch' ? 'fill' : 'cover';
      im.setAttribute('style', 'width:' + (isFinite(imW) && imW > 0 ? imW + 'px' : '100%') + ';height:' + (isFinite(imH) && imH > 0 ? imH + 'px' : '160px') + ';object-fit:' + imFit);
      __attachEvents(im, el, scope);
      __attachNav(im, el, scope);
      return [im];
    }
    case 'empty-state': {
      var es = document.createElement('div');
      es.className = 'empty-state';
      var esIcon = el.attrs['icon'];
      if (esIcon) {
        var esCircle = document.createElement('span');
        esCircle.className = 'empty-icon';
        esCircle.appendChild(__icon(esIcon, 28, 'textMuted'));
        es.appendChild(esCircle);
      }
      var esTitle = __attr(el, 'title', scope);
      if (esTitle) {
        var esT = document.createElement('div');
        esT.className = 'empty-title';
        esT.textContent = String(esTitle);
        es.appendChild(esT);
      }
      var esText = __attr(el, 'text', scope);
      if (esText) {
        var esB = document.createElement('div');
        esB.className = 'empty-text';
        esB.textContent = String(esText);
        es.appendChild(esB);
      }
      kids.forEach(function (k) { es.appendChild(k); });
      return [es];
    }
    case 'lightbox': {
      var lbOpen = __controlValue(el, 'open', scope);
      if (lbOpen !== undefined && !__truthy(lbOpen)) return [];
      var lb = document.createElement('div');
      lb.className = 'overlay';
      var lbBackdrop = document.createElement('div');
      lbBackdrop.className = 'overlay-backdrop dark';
      lbBackdrop.addEventListener('click', function () { __runClose(el, scope); });
      lb.appendChild(lbBackdrop);
      var lbImg = document.createElement('img');
      lbImg.className = 'lightbox-image';
      var lbSrc = __attr(el, 'src', scope);
      if (lbSrc) lbImg.setAttribute('src', String(lbSrc));
      lb.appendChild(lbImg);
      var lbClose = document.createElement('button');
      lbClose.type = 'button';
      lbClose.className = 'lightbox-close';
      lbClose.appendChild(__icon('close', 24, 'text'));
      lbClose.addEventListener('click', function () { __runClose(el, scope); });
      lb.appendChild(lbClose);
      if (kids.length) {
        var lbCap = document.createElement('div');
        lbCap.className = 'lightbox-caption';
        kids.forEach(function (k) { lbCap.appendChild(k); });
        lb.appendChild(lbCap);
      }
      return [lb];
    }
    case 'grid-tile': return wrap('div', 'grid-tile');
    case 'tree': return wrap('div', 'tree');
    case 'actions': return wrap('div', 'actions');
    case 'form': return wrap('div', 'form');
    case 'input': return [__buildInput(el, scope, form, path)];
    case 'chips': return wrap('div', 'chips');
    case 'button': {
      var b = document.createElement('button');
      var bColor = __controlValue(el, 'color', scope);
      b.className = (el.attrs['variant'] === 'text' ? 'btn btn-text' : 'btn') +
        (['secondary', 'danger', 'warning', 'success', 'neutral'].indexOf(bColor) >= 0 ? ' btn-' + bColor : '');
      var bTip = __controlValue(el, 'tooltip', scope);
      if (bTip) b.title = String(bTip);
      if (__binding(el, 'disabled', scope)) b.disabled = true;
      kids.forEach(function (k) { b.appendChild(k); });
      var btnDot = __badgeDot(el, scope);
      if (btnDot) b.appendChild(btnDot);
      // Form submit (Stage 8): a submit button inside a form with a
      // (submit) handler runs that handler, first marking every ngModel
      // input touched (and every control of a reactive group), the
      // same composition the compiler generates.
      var hasClick = false;
      el.eventBindings.forEach(function (ev) { if (ev.name === 'click') hasClick = true; });
      if (el.attrs['type'] === 'submit' && form && form.submit && !hasClick) {
        b.addEventListener('click', function () {
          if (b.disabled) return;
          form.touchedKeys.forEach(function (k) { form.touched[k] = true; });
          if (form.group && form.group.markAllAsTouched) form.group.markAllAsTouched();
          __runHandler(form.submit.expression, scope, undefined);
          __render();
        });
      } else {
        __attachEvents(b, el, scope);
        // A routerLink on the button navigates after any (click)
        // handler, the same composition the compiler generates.
        __attachNav(b, el, scope);
      }
      return [b];
    }
    case 'switch': {
      var switchChecked = __truthy(__controlValue(el, 'checked', scope));
      var sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'switch' + (switchChecked ? ' on' : '') + (el.attrs && el.attrs['color'] === 'success' ? ' success' : '');
      var swTrack = document.createElement('span');
      swTrack.className = 'switch-track';
      var swKnob = document.createElement('span');
      swKnob.className = 'switch-knob';
      swTrack.appendChild(swKnob);
      sw.appendChild(swTrack);
      var swLabel = document.createElement('span');
      swLabel.className = 'control-label';
      kids.forEach(function (k) { swLabel.appendChild(k); });
      sw.appendChild(swLabel);
      if (__truthy(__controlValue(el, 'disabled', scope))) sw.disabled = true;
      else sw.addEventListener('click', function () {
        if (el.booleanAttrs.indexOf('haptic') >= 0 && navigator.vibrate) navigator.vibrate(8);
        __runChange(el, scope, !switchChecked);
      });
      return [sw];
    }
    case 'checkbox': {
      var checkboxChecked = __truthy(__controlValue(el, 'checked', scope));
      var checkbox = document.createElement('button');
      checkbox.type = 'button';
      checkbox.className = 'checkbox' + (checkboxChecked ? ' on' : '');
      var checkboxBox = document.createElement('span');
      checkboxBox.className = 'checkbox-box';
      if (checkboxChecked) {
        checkboxBox.appendChild(__icon('check', 20, 'onPrimary'));
      }
      checkbox.appendChild(checkboxBox);
      var checkboxLabel = document.createElement('span');
      checkboxLabel.className = 'control-label';
      kids.forEach(function (k) { checkboxLabel.appendChild(k); });
      checkbox.appendChild(checkboxLabel);
      if (__truthy(__controlValue(el, 'disabled', scope))) checkbox.disabled = true;
      else checkbox.addEventListener('click', function () { __runChange(el, scope, !checkboxChecked); });
      return [checkbox];
    }
    case 'switcher': {
      var switcher = document.createElement('div');
      switcher.className = 'switcher';
      var switcherValue = __controlValue(el, 'value', scope);
      var switcherDisabled = __truthy(__controlValue(el, 'disabled', scope));
      el.children.forEach(function (child, childIndex) {
        if (child.type !== 'element' || child.tag !== 'option') return;
        var optionValue = __controlValue(child, 'value', scope);
        var segment = document.createElement('button');
        segment.type = 'button';
        segment.className = 'switcher-option' + (String(switcherValue) === String(optionValue) ? ' selected' : '');
        __buildNodes(child.children, scope, path + '/option' + childIndex, kidsForm).forEach(function (k) { segment.appendChild(k); });
        if (switcherDisabled) segment.disabled = true;
        else segment.addEventListener('click', function () { __runChange(el, scope, optionValue); });
        switcher.appendChild(segment);
      });
      return [switcher];
    }
    case 'radio-group': {
      var radioGroup = document.createElement('div');
      radioGroup.className = 'radio-group';
      var radioValue = __controlValue(el, 'value', scope);
      var radioDisabled = __truthy(__controlValue(el, 'disabled', scope));
      el.children.forEach(function (child, childIndex) {
        if (child.type !== 'element' || child.tag !== 'radio') return;
        var choiceValue = __controlValue(child, 'value', scope);
        var selected = String(radioValue) === String(choiceValue);
        var choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'radio-option' + (selected ? ' selected' : '');
        var circle = document.createElement('span');
        circle.className = 'radio-circle';
        if (selected) {
          var dot = document.createElement('span');
          dot.className = 'radio-dot';
          circle.appendChild(dot);
        }
        choice.appendChild(circle);
        var choiceLabel = document.createElement('span');
        choiceLabel.className = 'control-label';
        __buildNodes(child.children, scope, path + '/radio' + childIndex, kidsForm).forEach(function (k) { choiceLabel.appendChild(k); });
        choice.appendChild(choiceLabel);
        if (radioDisabled) choice.disabled = true;
        else choice.addEventListener('click', function () { __runChange(el, scope, choiceValue); });
        radioGroup.appendChild(choice);
      });
      return [radioGroup];
    }
    case 'list': {
      var lst = wrap('div', 'list')[0];
      // Stage 15: the same refresh and end-reached affordances as
      // the screen (see the screen case).
      var listHasRefresh = el.eventBindings.some(function (ev) { return ev.name === 'refresh'; });
      var listHasEnd = el.eventBindings.some(function (ev) { return ev.name === 'endReached'; });
      var lstOut = [];
      if (__truthy(__controlValue(el, 'refreshing', scope))) {
        var lSpinRow = document.createElement('div');
        lSpinRow.className = 'refresh-row';
        var lSpinSpan = document.createElement('span');
        lSpinSpan.className = 'spinner';
        lSpinSpan.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="' + __SPINNER_ARC + '" stroke="var(--role-primary)" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>';
        lSpinRow.appendChild(lSpinSpan);
        lstOut.push(lSpinRow);
      } else if (listHasRefresh) {
        var lCueTop = document.createElement('div');
        lCueTop.className = 'scroll-cue';
        var lCueBtn = document.createElement('button');
        lCueBtn.type = 'button';
        lCueBtn.className = 'refresh-cue';
        lCueBtn.textContent = 'Pull to refresh (preview: tap)';
        lCueBtn.addEventListener('click', function () { __runEvent(el, scope, 'refresh', undefined); });
        lCueTop.appendChild(lCueBtn);
        lstOut.push(lCueTop);
      }
      lstOut.push(lst);
      if (listHasEnd) {
        var lCueBottom = document.createElement('div');
        lCueBottom.className = 'scroll-cue';
        var lEndBtn = document.createElement('button');
        lEndBtn.type = 'button';
        lEndBtn.className = 'end-cue';
        lEndBtn.textContent = 'Load more (preview: tap)';
        lEndBtn.addEventListener('click', function () { if (el.booleanAttrs.indexOf('haptic') >= 0 && navigator.vibrate) navigator.vibrate(8); __runEvent(el, scope, 'endReached', undefined); });
        lCueBottom.appendChild(lEndBtn);
        lstOut.push(lCueBottom);
      }
      return lstOut;
    }
    case 'row': {
      var row = document.createElement('div');
      row.className = 'row' + ((el.booleanAttrs.indexOf('selected') >= 0 || __attr(el, 'selected', scope)) ? ' selected' : '');
      var rowIconLive = __attr(el, 'icon', scope);
      if (rowIconLive) {
        row.appendChild(__icon(rowIconLive, 22, 'textMuted'));
      } else if (el.booleanAttrs.indexOf('avatar') >= 0) {
        var avl = document.createElement('span');
        avl.className = 'avatar-lg';
        var avText = __attr(el, 'avatarText', scope);
        avl.textContent = avText ? (/^\d+$/.test(String(avText)) ? String(avText) : String(avText).slice(0, 2)) : (title ? String(title) : '•').charAt(0);
        if (avl.textContent.length > 2) avl.style.fontSize = '11px';
        var avTone = __attr(el, 'avatarTone', scope) || el.attrs['avatarTone'];
        if (avTone === 'varied') {
          var avLabel = avl.textContent;
          var avHash = 0;
          for (var avI = 0; avI < avLabel.length; avI++) avHash += avLabel.charCodeAt(avI);
          var avPair = AVATAR_TONES[avHash % AVATAR_TONES.length];
          avl.style.background = avPair.bg;
          avl.style.color = avPair.fg;
        } else if (avTone && AVATAR_TONE_NAMES[avTone]) {
          avl.style.background = AVATAR_TONE_NAMES[avTone].bg;
          avl.style.color = AVATAR_TONE_NAMES[avTone].fg;
        }
        row.appendChild(avl);
      }
      var main = document.createElement('span');
      main.className = 'row-main';
      var rt = document.createElement('span');
      rt.className = 'row-title';
      rt.textContent = title ? String(title) : '';
      main.appendChild(rt);
      var sub = __attr(el, 'subtitle', scope);
      if (sub) {
        var rs = document.createElement('span');
        rs.className = 'row-sub';
        rs.textContent = String(sub);
        main.appendChild(rs);
      }
      var det = __attr(el, 'detail', scope);
      if (det) {
        var rd = document.createElement('span');
        rd.className = 'row-detail';
        rd.textContent = String(det);
        main.appendChild(rd);
      }
      kids.forEach(function (k) { main.appendChild(k); });
      row.appendChild(main);
      var tm = __attr(el, 'time', scope);
      if (tm) {
        var rtEl = document.createElement('span');
        rtEl.className = 'row-time';
        rtEl.textContent = String(tm);
        row.appendChild(rtEl);
      }
      var rowDot = __badgeDot(el, scope);
      if (rowDot) row.appendChild(rowDot);
      // Row action (gradient shell round): a trailing icon button
      // wired to the row's (action) event; it stops the click so
      // the row's own press does not also fire.
      var actIcon = __attr(el, 'actionIcon', scope);
      if (actIcon) {
        var actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.className = 'row-action';
        actBtn.appendChild(__icon(actIcon, 20, 'primary'));
        actBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          el.eventBindings.forEach(function (e) {
            if (e.name === 'action') __runHandler(e.expression, scope, undefined);
          });
        });
        row.appendChild(actBtn);
      }
      var rTip = __controlValue(el, 'tooltip', scope);
      if (rTip) row.title = String(rTip);
      __attachEvents(row, el, scope);
      __attachNav(row, el, scope);
      // Stage 15: swipe actions. The tray sits behind the row; a
      // small reveal handle (the preview's stand-in for the swipe
      // gesture) toggles the revealed state, and choosing an
      // action runs it and closes the tray.
      var rowActions = el.children.filter(function (c) { return c.type === 'element' && c.tag === 'row-action'; });
      if (!rowActions.length) return [row];
      var swipeWrap = document.createElement('div');
      swipeWrap.className = 'row-swipe' + (__swipeStates[path] ? ' revealed' : '');
      var tray = document.createElement('div');
      tray.className = 'swipe-tray';
      rowActions.forEach(function (a) {
        var ab = document.createElement('button');
        ab.type = 'button';
        ab.className = 'swipe-action';
        var aIcon = a.attrs['icon'];
        if (aIcon) ab.appendChild(__icon(aIcon, 24, 'onPrimary'));
        var aLabel = __attr(a, 'label', scope) || __declText(a, scope);
        if (aLabel) {
          var al = document.createElement('span');
          al.className = 'swipe-action-label';
          al.textContent = String(aLabel);
          ab.appendChild(al);
        }
        var aColor = a.attrs['color'];
        if (aColor) ab.setAttribute('style', 'background:' + (/^[a-zA-Z]+$/.test(aColor) ? 'var(--role-' + __kebabRole(aColor) + ')' : aColor));
        ab.addEventListener('click', function () {
          __swipeStates[path] = false;
          __runEvent(a, scope, 'click', undefined);
          __render();
        });
        tray.appendChild(ab);
      });
      swipeWrap.appendChild(tray);
      if (__swipeStates[path]) row.style.transform = 'translateX(-' + (rowActions.length * 72) + 'px)';
      swipeWrap.appendChild(row);
      var handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'swipe-reveal';
      handle.appendChild(__icon('chevron-left', 20, 'textMuted'));
      handle.addEventListener('click', function () {
        __swipeStates[path] = !__swipeStates[path];
        __render();
      });
      swipeWrap.appendChild(handle);
      return [swipeWrap];
    }
    case 'icon': {
      var iconName = __attr(el, 'name', scope);
      if (!iconName) return [];
      var iconNode = __icon(String(iconName), __iconSize(el, scope), __attr(el, 'color', scope));
      var iconDot = __badgeDot(el, scope);
      if (!iconDot) return [iconNode];
      var iconBadgeWrap = document.createElement('span');
      iconBadgeWrap.className = 'icon-badge';
      iconBadgeWrap.appendChild(iconNode);
      iconBadgeWrap.appendChild(iconDot);
      return [iconBadgeWrap];
    }
    case 'icon-button': {
      var ibName = __attr(el, 'name', scope);
      if (!ibName) return [];
      var ib = document.createElement('button');
      ib.className = 'icon-btn';
      var ibTip = __controlValue(el, 'tooltip', scope);
      if (ibTip) ib.title = String(ibTip);
      ib.appendChild(__icon(String(ibName), __iconSize(el, scope), __attr(el, 'color', scope)));
      __attachEvents(ib, el, scope);
      __attachNav(ib, el, scope);
      return [ib];
    }
    case 'fab': {
      var f = wrap('div', 'fab')[0];
      if (!el.children.length) {
        var lbl = __attr(el, 'label', scope);
        f.textContent = lbl ? String(lbl) : 'Compose';
      }
      __attachEvents(f, el, scope);
      __attachNav(f, el, scope);
      return [f];
    }
    case 'header': return wrap('header', 'stack');
    case 'gradient': {
      // Full bleed: the fill covers the whole screen box and the
      // children float on it, the static renderer's shape. Outside
      // a screen the gradient keeps its surface.
      if (el.booleanAttrs.indexOf('bleed') >= 0 && __screenDepth > 0) {
        var gstop = function (v, role) { return !v ? 'var(--role-' + role + ')' : (v.charAt(0) === '#' ? v : 'var(--role-' + v.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase() + ')'); };
        var gfill = document.createElement('div');
        gfill.className = 'gradient-bleed-fill';
        gfill.style.background = 'linear-gradient(115deg, ' + gstop(__attr(el, 'from', scope), 'gradient-from') + ', ' + gstop(__attr(el, 'via', scope), 'gradient-via') + ' 52%, ' + gstop(__attr(el, 'to', scope), 'gradient-to') + ')';
        return [gfill].concat(wrap('div', 'gradient-bleed'));
      }
      return wrap('div', 'gradient');
    }
    case 'section': {
      var secLabel = __attr(el, 'label', scope);
      if (!secLabel) { var secWrap = wrap('section', 'stack'); __attachEvents(secWrap[0], el, scope); return secWrap; }
      var sec = document.createElement('section');
      sec.className = 'stack';
      var head = document.createElement('div');
      head.className = 'section-head';
      var secIconLive = __attr(el, 'icon', scope);
      if (secIconLive) {
        var chipEl = document.createElement('span');
        chipEl.className = 'section-chip';
        chipEl.appendChild(__icon(secIconLive, 16, 'onPrimary'));
        head.appendChild(chipEl);
      } else if (el.booleanAttrs.indexOf('plain') < 0) {
        var barEl = document.createElement('span');
        barEl.className = 'section-bar';
        head.appendChild(barEl);
      }
      var titleEl = document.createElement('span');
      titleEl.className = 'section-title';
      titleEl.textContent = String(secLabel);
      head.appendChild(titleEl);
      var secMeta = __attr(el, 'meta', scope);
      if (secMeta) {
        var metaEl = document.createElement('span');
        metaEl.className = 'section-meta';
        metaEl.textContent = String(secMeta);
        head.appendChild(metaEl);
      }
      sec.appendChild(head);
      kids.forEach(function (k) { sec.appendChild(k); });
      __attachEvents(sec, el, scope);
      return [sec];
    }
    case 'div': return wrap('div', 'stack');
    default: return wrap('div', '');
  }
}
var __svcCache = {};
var __instances = {};
function __httpStub() {
  // The preview never touches the network: every verb returns an
  // Observable that never emits, but pipes like the real one, so a
  // .pipe(...).subscribe(...) chain in a method runs and waits.
  var quiet = function () { return new Observable(function () { return undefined; }); };
  return { get: quiet, post: quiet, put: quiet, delete: quiet };
}
function __resolveDep(token) {
  if (token === 'HttpClient') return __httpStub();
  if (token === 'SnackBar') return __snackBarObj;
  // Routing tokens (Stage 9): the Router is one shared object over the
  // preview's navigation stack; ActivatedRoute is seeded per route
  // component instance by the outlet (see __buildOutlet), falling back
  // to the current entry's params for any other consumer.
  if (token === 'Router') return __routerObj;
  if (token === 'ActivatedRoute') {
    return __activatedRouteObj(__pendingRouteParams || __currentEntry().params);
  }
  return __service(token);
}
function __bind(def, inst) {
  var fns = {};
  Object.keys(def.methods).forEach(function (name) {
    fns[name] = function () {
      var args = [inst.state, fns, inst.props];
      for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
      return def.methods[name].apply(null, args);
    };
  });
  return fns;
}
function __service(name) {
  if (__svcCache[name]) return __svcCache[name];
  var def = SERVICES[name];
  if (!def) { console.warn('preview: no service named ' + name); return {}; }
  var st = {};
  Object.keys(def.state).forEach(function (k) { st[k] = def.state[k]; });
  var inst = { state: st, props: {}, methods: {} };
  __svcCache[name] = st;
  Object.keys(def.deps).forEach(function (k) { st[k] = __resolveDep(def.deps[k]); });
  inst.methods = __bind(def, inst);
  Object.keys(inst.methods).forEach(function (m) { st[m] = inst.methods[m]; });
  Object.keys(def.exprInits || {}).forEach(function (k) { st[k] = __evalExprInit(def.exprInits[k]); });
  Object.keys(def.signalFns || {}).forEach(function (k) { st[k] = computed(function () { return def.signalFns[k](st, inst.methods, inst.props); }); });
  return st;
}
function __childInstance(path, def, props) {
  var inst = __instances[path];
  if (!inst) {
    var st = {};
    Object.keys(def.state).forEach(function (k) { st[k] = def.state[k]; });
    inst = { state: st, props: {}, methods: {}, fresh: true, touched: {}, dirty: {} };
    Object.keys(def.deps).forEach(function (k) { st[k] = __resolveDep(def.deps[k]); });
    Object.keys(def.formInits || {}).forEach(function (k) { st[k] = __evalFormInit(def.formInits[k]); });
    Object.keys(def.exprInits || {}).forEach(function (k) { st[k] = __evalExprInit(def.exprInits[k]); });
    inst.methods = __bind(def, inst);
    Object.keys(def.signalFns || {}).forEach(function (k) { st[k] = computed(function () { return def.signalFns[k](st, inst.methods, inst.props); }); });
    __instances[path] = inst;
  }
  inst.props = props;
  def.inputs.forEach(function (n) { if (n in props) inst.state[n] = props[n]; });
  return inst;
}
function __childScope(inst, def, content) {
  var s = {}, k;
  for (k in inst.state) s[k] = inst.state[k];
  for (k in inst.methods) s[k] = inst.methods[k];
  s.__content = content;
  // Forms channels (Stage 8), the child instance's own stores.
  s.__state = inst.state;
  s.__touched = inst.touched;
  s.__dirty = inst.dirty;
  s.__refs = def ? __refsFor(def.template.children, inst.state, inst.touched, inst.dirty, s) : {};
  return s;
}
function __buildChild(el, scope, path) {
  var def = COMPONENTS[el.tag];
  var props = {};
  el.propBindings.forEach(function (b) {
    var v = __binding(el, b.name, scope);
    if (v !== undefined) props[b.name] = v;
  });
  Object.keys(el.attrs).forEach(function (k) { props[k] = el.attrs[k]; });
  el.booleanAttrs.forEach(function (a) { props[a] = true; });
  el.eventBindings.forEach(function (ev) {
    if (def.outputs.indexOf(ev.name) >= 0) {
      var cap = 'on' + ev.name.charAt(0).toUpperCase() + ev.name.slice(1);
      props[cap] = (function (expr, sc) {
        return function (value) { __runHandler(expr, sc, value); __render(); };
      })(ev.expression, scope);
    }
  });
  var inst = __childInstance(path, def, props);
  if (inst.fresh) {
    inst.fresh = false;
    if (def.onInit && inst.methods[def.onInit]) inst.methods[def.onInit]();
  }
  var content = { nodes: el.children, scope: scope, outer: scope.__content };
  var nodes = __buildNodes(def.template.children, __childScope(inst, def, content), path);
  var domEvents = el.eventBindings.filter(function (ev) { return def.outputs.indexOf(ev.name) < 0; });
  if (domEvents.length && nodes[0] && nodes[0].addEventListener) {
    __attachEvents(nodes[0], { eventBindings: domEvents }, scope);
  }
  return nodes;
}
// Routing runtime (Stage 9). Plain-JS mirrors of the @rangular-framework/runtime
// matcher and navigator: the same segment rules, the same redirect
// handling, parity-tested against the runtime over a table of paths.
// The stack lives outside component state, like the generated app has
// its module-level navigator; navigating re-renders the shell and the
// outlet renders the top entry's route component. An ActivatedRoute is
// seeded per route instance by __buildOutlet (through __pendingRoute
// params), and the instance path keys on the matched route plus the
// concrete path, so a parameter change remounts the component, the
// same simplification the generated outlet makes.
// The back bar __buildOutlet adds above the routed content at depth 2+
// is PREVIEW CHROME ONLY: it stands in for the phone's back affordance.
// The generated app exposes RgNavigator.back() and the Expo scaffold
// wires the hardware back button to it (Stage 12); nothing of the bar
// exists in generated code or in the app UI.
var __navStack = [];
var __pendingRouteParams = null;
function __normalizePath(p) {
  return String(p).split('/').filter(function (s) { return s.length > 0; }).join('/');
}
function __segmentsOf(p) {
  var n = __normalizePath(p);
  return n === '' ? [] : n.split('/');
}
function __matchSegments(pattern, path) {
  if (pattern === '**') return {};
  var want = __segmentsOf(pattern), got = __segmentsOf(path);
  if (want.length !== got.length) return null;
  var params = {};
  for (var i = 0; i < want.length; i++) {
    if (want[i].charAt(0) === ':') params[want[i].slice(1)] = got[i];
    else if (want[i] !== got[i]) return null;
  }
  return params;
}
function __matchRoute(rawPath) {
  var current = __normalizePath(rawPath);
  var seen = {};
  for (var hop = 0; hop <= 10; hop++) {
    var hit = null;
    for (var i = 0; i < ROUTES.length; i++) {
      var params = __matchSegments(ROUTES[i].path, current);
      if (params) { hit = { def: ROUTES[i], params: params }; break; }
    }
    if (!hit) return null;
    if (hit.def.redirectTo === undefined) {
      return { path: current, params: hit.params, routePath: hit.def.path };
    }
    if (seen[current]) return null;
    seen[current] = true;
    current = __normalizePath(hit.def.redirectTo);
  }
  return null;
}
function __currentEntry() {
  return __navStack[__navStack.length - 1] || { path: '', params: {}, routePath: '' };
}
function __navigateTo(target) {
  var raw = Array.isArray(target)
    ? target.map(function (c) { return String(c); }).join('/')
    : String(target);
  var match = __matchRoute(raw);
  if (!match) { console.warn('preview: no route matches ' + raw); return false; }
  __navStack.push(match);
  __render();
  return true;
}
function __navBack() {
  if (__navStack.length <= 1) return;
  __navStack.pop();
  __render();
}
var __routerObj = {
  navigate: function (commands) { return __navigateTo(commands); },
  navigateByUrl: function (url) { return __navigateTo(url); }
};
function __activatedRouteObj(params) {
  var p = params || {};
  return {
    snapshot: { params: p },
    paramMap: new BehaviorSubject(p)
  };
}
function __navTarget(el, scope) {
  for (var i = 0; i < el.propBindings.length; i++) {
    if (el.propBindings[i].name === 'routerLink') {
      try { return __evalSrc(el.propBindings[i].expression, scope); }
      catch (err) { console.warn(err); return undefined; }
    }
  }
  return el.attrs['routerLink'];
}
function __attachNav(dom, el, scope) {
  if (!ROUTES.length || !dom || !dom.addEventListener) return;
  var target = __navTarget(el, scope);
  if (target === undefined) return;
  dom.addEventListener('click', function () { __navigateTo(target); });
}
function __buildOutlet(el, scope, path) {
  var entry = __currentEntry();
  var out = [];
  if (__navStack.length > 1) {
    var bar = document.createElement('div');
    bar.className = 'preview-nav-back';
    var label = document.createElement('span');
    label.textContent = 'Preview navigation: /' + entry.path;
    bar.appendChild(label);
    var back = document.createElement('button');
    back.type = 'button';
    back.textContent = 'Back';
    back.addEventListener('click', function () { __navBack(); });
    bar.appendChild(back);
    out.push(bar);
  }
  var def = null;
  for (var i = 0; i < ROUTES.length; i++) {
    if (ROUTES[i].path === entry.routePath && ROUTES[i].selector) { def = ROUTES[i]; break; }
  }
  if (!def) return out;
  var childEl = {
    type: 'element', tag: def.selector, attrs: {}, booleanAttrs: [],
    propBindings: [], twoWayBindings: [], eventBindings: [], children: [],
    pos: el.pos
  };
  __pendingRouteParams = entry.params;
  var nodes = __buildChild(childEl, scope, path + '/route:' + entry.routePath + ':' + entry.path);
  __pendingRouteParams = null;
  return out.concat(nodes);
}
if (ROUTES.length) {
  __navStack = [__matchRoute('') || { path: '', params: {}, routePath: '' }];
}
function __render() {
  __rendering = true;
  var app = document.getElementById('app');
  app.innerHTML = '';
  var nodes = __buildNodes(TEMPLATE.children, __scope(), 'root');
  var host = null;
  nodes.forEach(function (n) {
    if (!host && n && typeof n.className === 'string' && n.className.split(' ').indexOf('screen') >= 0) host = n;
  });
  nodes.forEach(function (n) { app.appendChild(n); });
  __buildSnackbar(host || app);
  __rendering = false;
  if (__asyncDirty) { __asyncDirty = false; __render(); }
}
`;
