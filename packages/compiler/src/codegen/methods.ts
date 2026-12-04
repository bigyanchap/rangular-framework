import * as ts from 'typescript';
import { ComponentField, ComponentMethod } from '../class/parseComponent';
import { Diagnostic, warning } from '../diagnostics';

/**
 * Method translation (Stage 2, M3).
 *
 * Component methods are translated statement-by-statement from the
 * TypeScript AST. Two output modes share one walker:
 *  - 'react': `this.field` reads become the bare variable; assignments to
 *    state fields become setter calls (`this.count++` -> `setCount(count + 1)`).
 *  - 'state': `this.field` becomes `state.field` and `this.method()` becomes
 *    `methods.method()`, used by the interactive HTML preview runtime.
 *
 * Anything outside the supported subset yields a METHOD_UNSUPPORTED warning
 * plus a TODO comment at that spot, code is never silently dropped and
 * broken syntax is never emitted.
 */

/**
 * 'react' , component -> function component (this.field -> state/setter).
 * 'state' , the interactive preview (this.field -> state.field).
 * 'service', a service stays a real class, so `this.` survives verbatim;
 *             assignments to fields additionally emit `this.__notify()` so
 *             subscribed components re-render (Stage 3, M6).
 * 'pipe',    a @Pipe class also stays a real class (Stage 12): `this.`
 *             survives and assignments stay plain, but there is no
 *             __notify, a pipe has no subscribers; the generated class
 *             does not extend ReactiveService.
 */
export type TranslateMode = 'react' | 'state' | 'service' | 'pipe';

export function setterName(field: string): string {
  return 'set' + field.charAt(0).toUpperCase() + field.slice(1);
}

/**
 * The method-local shadow for a state field that a method assigns and
 * then reads again (react mode). Generated code holds fields in consts
 * plus setters, so a read after `this.x = v` would see the stale render
 * value, where the class reads the value it just wrote. A shadow local
 * restores the class semantics: it starts as the render value, every
 * assignment in the method updates it alongside the setter call, and
 * reads of the field after its first assignment in the method go to it.
 */
export function shadowName(field: string): string {
  return '__shadow' + field.charAt(0).toUpperCase() + field.slice(1);
}

const ASSIGN_OPS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
]);

/** Parse a method body block once and hand back its statements. */
function bodyStatements(method: ComponentMethod): ts.Statement[] | undefined {
  if (!method.body) return undefined;
  const params = method.params.map((p) => p.name).join(', ');
  const sf = ts.createSourceFile(
    'method.ts',
    `function __m(${params}) ${method.body}`,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
  );
  let statements: ts.Statement[] | undefined;
  const visit = (node: ts.Node): void => {
    if (statements) return;
    if (ts.isFunctionDeclaration(node) && node.body) statements = [...node.body.statements];
    else ts.forEachChild(node, visit);
  };
  visit(sf);
  return statements;
}

function isThisProperty(node: ts.Node): { name: string } | undefined {
  if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
    return { name: node.name.text };
  }
  return undefined;
}

/**
 * The array methods that mutate their receiver in place. A call of one
 * of these on `this.<field>` changes the field's value, so the field
 * counts as mutated (proof fix): without this, `this.items.push(x)`
 * compiled silently against a plain const and the generated app never
 * re-rendered, while the preview (whose state is a mutable object)
 * did, a direct parity break.
 */
export const MUTATING_ARRAY_METHODS = new Set([
  'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill',
]);

/** If `node` is a call `this.<field>.<method>(...)`, name its parts. */
function thisMethodCall(node: ts.Node): { field: string; method: string } | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const self = isThisProperty(node.expression.expression);
  if (!self) return undefined;
  return { field: self.name, method: node.expression.name.text };
}

/** The fix line that teaches the assignment form for array changes. */
export function arrayAssignmentFix(field: string): string {
  return `Assign a new array instead: this.${field} = [...this.${field}, item] to add, this.${field} = this.${field}.filter(...) to remove, this.${field} = this.${field}.slice(...) to copy a range; push, pop and shift written as plain statements are translated for you`;
}

/**
 * First pass: which fields are assigned anywhere inside any method?
 * Those fields become React state (useState) in codegen.
 */
export function analyzeMutatedFields(component: MethodHost): Set<string> {
  const fieldNames = new Set(component.fields.map((f) => f.name));
  const mutated = new Set<string>();
  for (const method of component.methodDetails) {
    const statements = bodyStatements(method);
    if (!statements) continue;
    const walk = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) {
        const target = isThisProperty(node.left);
        if (target && fieldNames.has(target.name)) mutated.add(target.name);
      }
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        const target = isThisProperty(node.operand);
        if (target && fieldNames.has(target.name)) mutated.add(target.name);
      }
      const call = thisMethodCall(node);
      if (call && fieldNames.has(call.field) && MUTATING_ARRAY_METHODS.has(call.method)) {
        mutated.add(call.field);
      }
      ts.forEachChild(node, walk);
    };
    for (const s of statements) walk(s);
  }
  return mutated;
}

/**
 * The stale-read trap (verification fortification, 2026-11-26): within
 * one method, a field that is assigned, then read, then assigned again
 * is read as the value from before the method ran, because generated
 * state reads see the render snapshot, not the pending assignment.
 * Flagged once per field per method as GEN_FIELD_REREAD. The scan
 * walks statements in order (if branches in sequence) and never into
 * arrow bodies, whose execution is deferred. A call to a method of
 * the same component is expanded one level (runtime prevention
 * round, 2026-11-29, point 9): the helper runs with the caller's
 * render snapshot, so an assign in the caller, a read in the
 * helper and an assign in the helper is the same trap split across
 * the call. Deeper chains and recursion are not followed. Since
 * 1.2.0 the helper read warns on its own, with no second assign
 * needed: a helper called right after an assign reads the field
 * as the value from before the method ran, so the read itself is
 * the trap (the probe case of 2026-11-29: assign, call a helper
 * that reads, done). A helper that writes the field before
 * reading it stays silent, and a value passed to the helper as an
 * argument is the fix the warning names.
 */
export function analyzeFieldRereads(component: MethodHost): Diagnostic[] {
  const fieldNames = new Set(component.fields.map((f) => f.name));
  const diagnostics: Diagnostic[] = [];
  const bodiesByName = new Map<string, readonly ts.Statement[]>();
  for (const m of component.methodDetails) {
    const b = bodyStatements(m);
    if (b) bodiesByName.set(m.name, b);
  }
  for (const method of component.methodDetails) {
    const statements = bodyStatements(method);
    if (!statements) continue;
    type FieldState = { assigned: boolean; readSince: boolean; flagged: boolean };
    let state = new Map<string, FieldState>();
    const snapshot = (m: Map<string, FieldState>): Map<string, FieldState> => new Map([...m].map(([k, v]) => [k, { ...v }]));
    // The helper-call window: while the walk is inside a helper
    // expanded from a direct call, the fields already assigned at
    // the call are pending, and a read of one inside the helper
    // warns at once (see the note above). helperName is null
    // outside any expansion.
    let helperName: string | null = null;
    let helperPending = new Set<string>();
    const onRead = (name: string): void => {
      const s = state.get(name);
      if (s?.assigned) s.readSince = true;
      if (helperName !== null && s && helperPending.has(name) && !s.flagged) {
        s.flagged = true;
        diagnostics.push(warning(
          'GEN_FIELD_REREAD',
          `Method '${method.name}' assigns this.${name} and then calls ${helperName}(), which reads this.${name}; the read sees the value from before the method ran, not the assigned value`,
          undefined, undefined,
          `Pass the new value to ${helperName} as an argument instead of reading this.${name} inside it, or assign this.${name} after the ${helperName}() call`,
        ));
      }
    };
    const onWrite = (name: string): void => {
      const s = state.get(name) ?? { assigned: false, readSince: false, flagged: false };
      if (s.assigned && s.readSince && !s.flagged) {
        s.flagged = true;
        diagnostics.push(warning(
          'GEN_FIELD_REREAD',
          `Method '${method.name}' assigns this.${name}, reads it, then assigns it again; the read sees the value from before the method ran, not the assigned value`,
          undefined, undefined,
          `Carry the new value in a local const inside ${method.name} and assign this.${name} once, at the end`,
        ));
      }
      s.assigned = true;
      s.readSince = false;
      state.set(name, s);
      // A write inside the helper before its read settles the
      // field: the read then sees the helper's own value.
      helperPending.delete(name);
    };
    const walk = (node: ts.Node, depth = 0): void => {
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return;
      if (depth === 0 && ts.isCallExpression(node)) {
        // One level of helper expansion: a call to a method of the
        // same component runs that method's statements here, in
        // sequence, with this render's snapshot.
        const callee = isThisProperty(node.expression);
        const body = callee && callee.name !== method.name ? bodiesByName.get(callee.name) : undefined;
        if (callee && body) {
          for (const arg of node.arguments) walk(arg, depth);
          const outerHelper = helperName;
          const outerPending = helperPending;
          helperName = callee.name;
          helperPending = new Set([...state.entries()].filter(([, s]) => s.assigned).map(([f]) => f));
          for (const s of body) walk(s, depth + 1);
          helperName = outerHelper;
          helperPending = outerPending;
          return;
        }
      }
      if (ts.isIfStatement(node)) {
        // Branches are alternatives, not a sequence: walk each from the
        // same entry state, then merge. A field counts as assigned when
        // either branch assigns it, and a stale read counts when either
        // branch leaves one pending, so the if/else toggle shape (one
        // assignment per branch) stays silent while a read between two
        // writes on any single path still flags.
        walk(node.expression, depth);
        const entry = snapshot(state);
        const entryPending = new Set(helperPending);
        walk(node.thenStatement, depth);
        const afterThen = snapshot(state);
        const pendingThen = new Set(helperPending);
        state = entry;
        helperPending = new Set(entryPending);
        if (node.elseStatement) walk(node.elseStatement, depth);
        const afterElse = snapshot(state);
        const pendingElse = new Set(helperPending);
        helperPending = new Set([...pendingThen, ...pendingElse]);
        const merged = new Map<string, FieldState>();
        for (const name of new Set([...afterThen.keys(), ...afterElse.keys()])) {
          const a = afterThen.get(name);
          const b = afterElse.get(name);
          merged.set(name, {
            assigned: (a?.assigned ?? false) || (b?.assigned ?? false),
            readSince: (a?.readSince ?? false) || (b?.readSince ?? false),
            flagged: (a?.flagged ?? false) || (b?.flagged ?? false),
          });
        }
        state = merged;
        return;
      }
      if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) {
        const target = isThisProperty(node.left);
        if (target && fieldNames.has(target.name)) {
          walk(node.right, depth);
          onWrite(target.name);
          return;
        }
      }
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        const target = isThisProperty(node.operand);
        if (target && fieldNames.has(target.name)) { onRead(target.name); onWrite(target.name); return; }
      }
      const prop = isThisProperty(node);
      if (prop && fieldNames.has(prop.name)) onRead(prop.name);
      ts.forEachChild(node, (child) => walk(child, depth));
    };
    for (const s of statements) walk(s);
  }
  return diagnostics;
}

/**
 * The stale timer trap (runtime prevention round, 2026-11-29,
 * point 1 of the audit): a setInterval or setTimeout created in
 * ngOnInit or the constructor runs its callback with the field
 * values of the first render, because those bodies run exactly
 * once and a component's methods are recreated per render, so the
 * timer keeps the first copy. A callback that reads a component
 * field therefore reads the first value forever: an interval
 * counter freezes at its first tick. A write that reads no field
 * is safe (the setter is stable and the value is the same from
 * any render), and a timer created in an event handler runs with
 * that event's own render, so neither is flagged. This analysis
 * runs for components only (react mode), where fields are render
 * state. A service's fields are plain instance fields, so its
 * timers read live values and stay silent: the alarm heartbeat
 * is the safe pattern this check points to. Flagged once per
 * timer call as GEN_TIMER_STALE. A callback that calls a
 * component method counts when that method reads a field itself
 * (one level: setInterval(() => this.tick()) is the alarm shape,
 * safe in a service and stale in a component).
 */
export function analyzeTimers(component: MethodHost): Diagnostic[] {
  const fieldNames = new Set(component.fields.map((f) => f.name));
  const diagnostics: Diagnostic[] = [];
  // A field READ is what goes stale: the value comes from the
  // creating render's snapshot. A write whose value reads no field
  // (this.dipped = false) calls the same stable setter with the
  // same value from any render, so it is safe and stays silent.
  // readsField returns the first field read in a statement list;
  // assignment targets are writes, not reads, and ++/-- reads.
  const readsField = (statements: readonly ts.Statement[] | undefined, intoArrows: boolean): string | undefined => {
    if (!statements) return undefined;
    let found: string | undefined;
    const walk = (node: ts.Node): void => {
      if (found) return;
      if (!intoArrows && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return;
      if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) {
        walk(node.right);
        return;
      }
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        const target = isThisProperty(node.operand);
        if (target && fieldNames.has(target.name)) { found = target.name; return; }
      }
      const prop = isThisProperty(node);
      if (prop && fieldNames.has(prop.name)) { found = prop.name; return; }
      ts.forEachChild(node, walk);
    };
    for (const s of statements) walk(s);
    return found;
  };
  // First pass: which methods read a field in their own statement
  // flow (arrow bodies excluded, the analyzeFieldRereads
  // discipline: deferred code is not the method's flow).
  const methodField = new Map<string, string>();
  for (const method of component.methodDetails) {
    const f = readsField(bodyStatements(method), false);
    if (f) methodField.set(method.name, f);
  }
  // Inside a timer callback, deferred code still closes over the
  // creating render, so this scan descends into nested arrows.
  const callbackHit = (root: ts.Node): { field: string; via?: string } | undefined => {
    let hit: { field: string; via?: string } | undefined;
    const walk = (node: ts.Node): void => {
      if (hit) return;
      if (ts.isCallExpression(node)) {
        const callee = isThisProperty(node.expression);
        if (callee && methodField.has(callee.name)) {
          hit = { field: methodField.get(callee.name) as string, via: callee.name };
          return;
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(root);
    if (hit) return hit;
    const direct = readsField([root as ts.Statement], true);
    return direct ? { field: direct } : undefined;
  };
  // Scope: timers created in ngOnInit or the constructor, the two
  // bodies that run exactly once, at the first render. A timer
  // created in an event handler runs with that event's render,
  // which is the delayed-completion idiom (a refresh landing, a
  // press dip resetting); its window is short and its values are
  // the event's own, so v1 stays silent there.
  for (const method of component.methodDetails) {
    if (method.name !== 'ngOnInit' && method.name !== 'constructor') continue;
    const statements = bodyStatements(method);
    if (!statements) continue;
    const walk = (node: ts.Node): void => {
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        (node.expression.text === 'setInterval' || node.expression.text === 'setTimeout')) {
        const kind = node.expression.text;
        const cb = node.arguments[0];
        let hit: { field: string; via?: string } | undefined;
        if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
          hit = callbackHit(cb.body);
        } else if (cb) {
          const ref = isThisProperty(cb);
          if (ref && methodField.has(ref.name)) hit = { field: methodField.get(ref.name) as string, via: ref.name };
        }
        if (hit) {
          diagnostics.push(warning(
            'GEN_TIMER_STALE',
            `${kind} created in ${method.name} runs once, at the first render, and keeps that render's field values; its callback ${hit.via ? `calls this.${hit.via}(), which reads this.${hit.field}` : `reads this.${hit.field}`}, so it reads the first value forever and the display freezes or acts on stale state`,
            undefined, undefined,
            `Move the timer and the value it changes into a service, where fields are live instance fields (the alarm heartbeat pattern), and let the component read the service`,
          ));
        }
        return;
      }
      ts.forEachChild(node, walk);
    };
    for (const s of statements) walk(s);
  }
  return diagnostics;
}

/**
 * The deep mutation trap (runtime prevention round, 2026-11-29,
 * point 2 of the audit): an assignment into a field's insides,
 * this.items[0] = 'z' or this.cfg.loud = true, compiles clean and
 * generates a raw mutation with no setter call, so the data
 * changes and the view never re-renders. push and pop are
 * rewritten through the setter and splice and sort are named by
 * METHOD_UNSUPPORTED; this is the remaining silent shape. Flagged
 * once per field per method as GEN_DEEP_MUTATION. Components only
 * (react mode): a service's fields are plain instance fields and
 * its subscribers re-render on the version bump of any assignment
 * the service makes to the field itself; the trap is the component
 * state slot, where only the setter call re-renders.
 */
export function analyzeDeepMutations(component: MethodHost): Diagnostic[] {
  const fieldNames = new Set(component.fields.map((f) => f.name));
  const diagnostics: Diagnostic[] = [];
  for (const method of component.methodDetails) {
    const statements = bodyStatements(method);
    if (!statements) continue;
    const flagged = new Set<string>();
    const rootField = (node: ts.Node): string | undefined => {
      let cur: ts.Node = node;
      while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
        if (ts.isPropertyAccessExpression(cur) && cur.expression.kind === ts.SyntaxKind.ThisKeyword) {
          return fieldNames.has(cur.name.text) ? cur.name.text : undefined;
        }
        cur = cur.expression;
      }
      return undefined;
    };
    const walk = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) {
        const direct = isThisProperty(node.left);
        if (!direct) {
          const root = rootField(node.left);
          if (root && !flagged.has(root)) {
            flagged.add(root);
            diagnostics.push(warning(
              'GEN_DEEP_MUTATION',
              `Method '${method.name}' assigns into this.${root} (an index or a property of it); the generated code mutates the value in place with no setter call, so the view never re-renders`,
              undefined, undefined,
              `Build a new value and assign the field itself: this.${root} = [...this.${root}] for an array copy with the change applied, or this.${root} = { ...this.${root} } for an object`,
            ));
          }
        }
      }
      if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        const direct = isThisProperty(node.operand);
        if (!direct) {
          const root = rootField(node.operand);
          if (root && !flagged.has(root)) {
            flagged.add(root);
            diagnostics.push(warning(
              'GEN_DEEP_MUTATION',
              `Method '${method.name}' increments or decrements inside this.${root}; the generated code mutates the value in place with no setter call, so the view never re-renders`,
              undefined, undefined,
              `Build a new value and assign the field itself: this.${root} = [...this.${root}] for an array copy with the change applied, or this.${root} = { ...this.${root} } for an object`,
            ));
          }
        }
      }
      ts.forEachChild(node, walk);
    };
    for (const s of statements) walk(s);
  }
  return diagnostics;
}

interface Ctx {
  mode: TranslateMode;
  fieldNames: Set<string>;
  methodNames: Set<string>;
  stateFields: Set<string>;
  methodName: string;
  diagnostics: Diagnostic[];
  /**
   * @Output EventEmitter fields -> the callback expression an `.emit(x)`
   * call becomes (react: `onSaved`, preview state mode: `props.onSaved`).
   */
  outputCallbacks?: Map<string, string>;
  /**
   * Reactive form fields (Stage 8): fields initialised with
   * new FormGroup(...) / new FormControl(...). In react mode they are
   * held in a ref, so `this.profileForm` reads as `profileFormRef.current`;
   * in state mode they live in the preview state like any other field.
   */
  formFields?: Set<string>;
  /**
   * React mode: state fields this method assigns and then reads again,
   * mapped to their method-local shadow variable (see shadowName).
   */
  shadowFields?: Map<string, string>;
  /** Set when the current statement uses an unsupported construct. */
  unsupported?: string;
  /** A statement specific fix line for the unsupported construct, when set. */
  unsupportedFix?: string;
}

class Translator {
  constructor(private ctx: Ctx) {}

  private fail(what: string, fix?: string): string {
    this.ctx.unsupported = what;
    if (fix !== undefined) this.ctx.unsupportedFix = fix;
    return 'undefined';
  }

  /** Translate an expression node to code, or mark the statement unsupported. */
  expr(node: ts.Expression): string {
    const c = this.ctx;
    if (ts.isIdentifier(node)) return node.text;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return 'true';
    if (node.kind === ts.SyntaxKind.FalseKeyword) return 'false';
    if (node.kind === ts.SyntaxKind.NullKeyword) return 'null';
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.getText();
    if (ts.isNumericLiteral(node)) return node.text;
    if (ts.isRegularExpressionLiteral(node)) return node.getText();
    if (ts.isPropertyAccessExpression(node)) {
      const self = isThisProperty(node);
      if (self) return this.thisMember(self.name);
      return `${this.expr(node.expression)}.${node.name.text}`;
    }
    if (ts.isElementAccessExpression(node)) {
      return `${this.expr(node.expression)}[${this.expr(node.argumentExpression)}]`;
    }
    if (ts.isCallExpression(node)) {
      // An array mutation method on a field, reached in expression
      // position (its result is used, or it sits inside a larger
      // expression): generated code holds fields in consts and state
      // setters, so there is no faithful translation; refuse it and
      // teach the assignment form (proof fix). Statement position is
      // handled separately in statement(), where push, pop and shift
      // do translate. State, service and pipe modes keep the native
      // call: their fields really are mutable properties.
      if (c.mode === 'react') {
        const call = thisMethodCall(node);
        if (call && c.fieldNames.has(call.field) && MUTATING_ARRAY_METHODS.has(call.method)) {
          return this.fail(
            `array mutation method '${call.method}' on field 'this.${call.field}' used as a value`,
            arrayAssignmentFix(call.field),
          );
        }
      }
      // @Output: this.saved.emit(x) -> onSaved?.(x) / props.onSaved?.(x).
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'emit') {
        const self = isThisProperty(node.expression.expression);
        const callback = self ? c.outputCallbacks?.get(self.name) : undefined;
        if (self && callback) {
          const args = node.arguments.map((a) => this.expr(a)).join(', ');
          return `${callback}?.(${args})`;
        }
      }
      const callee = this.expr(node.expression);
      const args = node.arguments.map((a) => this.expr(a)).join(', ');
      return `${callee}(${args})`;
    }
    if (ts.isBinaryExpression(node)) {
      // An assignment buried inside an expression (e.g. an expression-bodied
      // arrow `data => this.field = data`) cannot become a React setter call;
      // refuse it so the statement degrades to METHOD_UNSUPPORTED instead of
      // emitting `field = data` against a const. State/service modes can
      // express it faithfully (state.field = data / this.field = data), and
      // the generic path below already produces exactly that.
      if (c.mode === 'react' && ASSIGN_OPS.has(node.operatorToken.kind) && isThisProperty(node.left)) {
        return this.fail('assignment to a field inside an expression, use a block body with assignment statements');
      }
      return `${this.expr(node.left)} ${node.operatorToken.getText()} ${this.expr(node.right)}`;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) {
        const target = isThisProperty(node.operand);
        if (target) {
          const opText = node.operator === ts.SyntaxKind.PlusPlusToken ? '++' : '--';
          if (c.mode === 'state') return `${opText}state.${target.name}`;
          if (c.mode === 'service' || c.mode === 'pipe') return `${opText}this.${target.name}`;
          return this.fail(`'${opText}this.${target.name}' inside an expression`);
        }
        return `${node.operator === ts.SyntaxKind.PlusPlusToken ? '++' : '--'}${this.expr(node.operand)}`;
      }
      const op = node.operator === ts.SyntaxKind.ExclamationToken ? '!'
        : node.operator === ts.SyntaxKind.MinusToken ? '-'
        : node.operator === ts.SyntaxKind.PlusToken ? '+'
        : node.operator === ts.SyntaxKind.TildeToken ? '~' : undefined;
      if (op === undefined) return this.fail(`unary operator ${ts.SyntaxKind[node.operator]}`);
      return `${op}${this.expr(node.operand)}`;
    }
    if (ts.isPostfixUnaryExpression(node)) {
      const target = isThisProperty(node.operand);
      const opText = node.operator === ts.SyntaxKind.PlusPlusToken ? '++' : '--';
      if (target) {
        if (c.mode === 'state') return `state.${target.name}${opText}`;
        if (c.mode === 'service' || c.mode === 'pipe') return `this.${target.name}${opText}`;
        return this.fail(`'this.${target.name}${opText}' inside an expression`);
      }
      return `${this.expr(node.operand)}${opText}`;
    }
    if (ts.isConditionalExpression(node)) {
      return `(${this.expr(node.condition)} ? ${this.expr(node.whenTrue)} : ${this.expr(node.whenFalse)})`;
    }
    if (ts.isParenthesizedExpression(node)) return `(${this.expr(node.expression)})`;
    if (ts.isTemplateExpression(node)) {
      let out = '`' + node.head.text;
      for (const span of node.templateSpans) {
        out += '${' + this.expr(span.expression) + '}' + span.literal.text;
      }
      return out + '`';
    }
    if (ts.isArrayLiteralExpression(node)) {
      return `[${node.elements.map((e) => this.expr(e)).join(', ')}]`;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const parts: string[] = [];
      for (const prop of node.properties) {
        if (ts.isPropertyAssignment(prop)) parts.push(`${prop.name.getText()}: ${this.expr(prop.initializer)}`);
        else if (ts.isShorthandPropertyAssignment(prop)) parts.push(prop.name.text);
        else if (ts.isSpreadAssignment(prop)) parts.push(`...${this.expr(prop.expression)}`);
        else return this.fail('object literal method/getter');
      }
      return `{ ${parts.join(', ')} }`;
    }
    if (ts.isSpreadElement(node)) return `...${this.expr(node.expression)}`;
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) return this.expr(node.expression);
    if (ts.isNonNullExpression(node)) return this.expr(node.expression);
    if (ts.isArrowFunction(node)) {
      // Preview (state mode) bodies run as plain JavaScript in the page, so
      // type annotations must be stripped there; generated .tsx keeps them.
      const params = node.parameters
        .map((p) => (c.mode === 'state' ? p.name.getText() : p.getText()))
        .join(', ');
      if (ts.isBlock(node.body)) {
        const saved = c.unsupported;
        const lines = this.statements([...node.body.statements], '  ');
        if (c.unsupported) return this.fail(c.unsupported);
        void saved;
        return `(${params}) => {\n${lines.join('\n')}\n}`;
      }
      return `(${params}) => ${this.expr(node.body)}`;
    }
    if (ts.isNewExpression(node)) {
      // Forms (completion pass): rows are born in methods, an add-row
      // handler is `this.members.push(new FormControl(''))`. The four
      // forms classes translate verbatim: generated code imports the
      // runtime classes, and the preview page binds the same names to
      // its mirror factories.
      const name = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      if (name === 'FormControl' || name === 'FormGroup' || name === 'FormArray' || name === 'FormBuilder') {
        const args = (node.arguments ?? []).map((a) => this.expr(a)).join(', ');
        return `new ${name}(${args})`;
      }
      return this.fail(`new ${name ?? '...'}(...) in a method`);
    }
    return this.fail(ts.SyntaxKind[node.kind]);
  }

  private thisMember(name: string): string {
    const c = this.ctx;
    const callback = c.outputCallbacks?.get(name);
    if (callback) return callback;
    if (c.mode === 'service' || c.mode === 'pipe') return `this.${name}`;
    if (c.methodNames.has(name)) return c.mode === 'state' ? `methods.${name}` : name;
    // Stage 8: a reactive form instance is ref-held in generated code.
    if (c.mode === 'react' && c.formFields?.has(name)) return `${name}Ref.current`;
    // A field this method assigned earlier reads from its shadow local,
    // which holds the value the class would see (see shadowName).
    if (c.mode === 'react' && c.shadowFields?.has(name)) return c.shadowFields.get(name)!;
    return c.mode === 'state' ? `state.${name}` : name;
  }

  /** Translate a list of statements at the given indent (no leading spaces beyond it). */
  statements(list: ts.Statement[], indent: string): string[] {
    const lines: string[] = [];
    for (const stmt of list) lines.push(...this.statement(stmt, indent));
    return lines;
  }

  private unsupportedLine(indent: string, what: string, fix?: string): string[] {
    this.ctx.diagnostics.push(warning(
      'METHOD_UNSUPPORTED',
      `Method '${this.ctx.methodName}': ${what} is not in the Stage 2 translation subset, left as a TODO`,
      undefined, undefined,
      fix ?? this.ctx.unsupportedFix
        ?? 'Rewrite with the supported subset: this.field assignments (+=, ++, =), this.method() calls, if/else, return, local const/let, or move the unsupported logic out of the method',
    ));
    return [`${indent}/* TODO(Rangular): unsupported in method '${this.ctx.methodName}': ${what} */`];
  }

  /**
   * A statement that is exactly an array mutation call on a field,
   * in react mode (proof fix). push becomes a concat assignment
   * through the state setter; pop and shift with no arguments (their
   * return values unused by construction in statement position)
   * become slice assignments. The remaining mutating methods
   * (unshift, splice, sort, reverse, fill) have no honest one-line
   * setter form, so they degrade to METHOD_UNSUPPORTED with the
   * assignment form as the fix. Returns undefined when the statement
   * is not such a call, or the mode keeps native mutation (state
   * mode mutates the preview state object; services and pipes are
   * real classes).
   */
  private arrayMutationStatement(e: ts.Expression, indent: string): string[] | undefined {
    const c = this.ctx;
    if (c.mode !== 'react' || !ts.isCallExpression(e)) return undefined;
    const call = thisMethodCall(e);
    if (!call || !c.fieldNames.has(call.field) || !MUTATING_ARRAY_METHODS.has(call.method)) {
      return undefined;
    }
    const { field, method } = call;
    if (!c.stateFields.has(field)) {
      return this.unsupportedLine(
        indent,
        `array mutation method '${method}' on field '${field}', which was not hoisted to React state`,
        arrayAssignmentFix(field),
      );
    }
    const set = setterName(field);
    const shadow = c.shadowFields?.get(field);
    const receiver = shadow ?? field;
    if (method === 'push') {
      const args = e.arguments.map((a) => this.expr(a)).join(', ');
      if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
      if (shadow) return [`${indent}${shadow} = ${receiver}.concat(${args});`, `${indent}${set}(${shadow});`];
      return [`${indent}${set}(${field}.concat(${args}));`];
    }
    if ((method === 'pop' || method === 'shift') && e.arguments.length === 0) {
      const sliced = method === 'pop' ? `${receiver}.slice(0, -1)` : `${receiver}.slice(1)`;
      if (shadow) return [`${indent}${shadow} = ${sliced};`, `${indent}${set}(${shadow});`];
      return [`${indent}${set}(${sliced});`];
    }
    return this.unsupportedLine(
      indent,
      `array mutation method '${method}' on field 'this.${field}' as a statement`,
      arrayAssignmentFix(field),
    );
  }

  private statement(node: ts.Statement, indent: string): string[] {
    const c = this.ctx;
    c.unsupported = undefined;
    c.unsupportedFix = undefined;

    if (ts.isBlock(node)) return this.statements([...node.statements], indent);

    if (ts.isExpressionStatement(node)) {
      const e = node.expression;
      // Assignment / update directly on this.field.
      if (ts.isBinaryExpression(e) && ASSIGN_OPS.has(e.operatorToken.kind)) {
        const target = isThisProperty(e.left);
        if (target) {
          if (!c.fieldNames.has(target.name)) {
            return this.unsupportedLine(indent, `assignment to undeclared field 'this.${target.name}'`);
          }
          if (c.mode === 'react' && !c.stateFields.has(target.name)) {
            return this.unsupportedLine(indent, `assignment to field '${target.name}', which was not hoisted to React state`);
          }
          const rhs = this.expr(e.right);
          if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
          const op = e.operatorToken.getText();
          if (c.mode === 'state') return [`${indent}state.${target.name} ${op} ${rhs};`];
          if (c.mode === 'service') {
            return [
              `${indent}this.${target.name} ${op} ${rhs};`,
              `${indent}this.__notify();`,
            ];
          }
          if (c.mode === 'pipe') {
            return [`${indent}this.${target.name} ${op} ${rhs};`];
          }
          const set = setterName(target.name);
          const shadow = c.shadowFields?.get(target.name);
          if (shadow) {
            const value = op === '=' ? rhs : `${shadow} ${op.slice(0, -1)} ${rhs}`;
            return [`${indent}${shadow} = ${value};`, `${indent}${set}(${shadow});`];
          }
          if (op === '=') return [`${indent}${set}(${rhs});`];
          const binOp = op.slice(0, -1);
          return [`${indent}${set}(${target.name} ${binOp} ${rhs});`];
        }
      }
      if ((ts.isPostfixUnaryExpression(e) || ts.isPrefixUnaryExpression(e)) &&
        (e.operator === ts.SyntaxKind.PlusPlusToken || e.operator === ts.SyntaxKind.MinusMinusToken)) {
        const target = isThisProperty(e.operand);
        if (target) {
          if (!c.fieldNames.has(target.name)) {
            return this.unsupportedLine(indent, `update of undeclared field 'this.${target.name}'`);
          }
          if (c.mode === 'react' && !c.stateFields.has(target.name)) {
            return this.unsupportedLine(indent, `update of field '${target.name}', which was not hoisted to React state`);
          }
          const delta = e.operator === ts.SyntaxKind.PlusPlusToken ? '+ 1' : '- 1';
          if (c.mode === 'state') {
            return [ts.isPostfixUnaryExpression(e)
              ? `${indent}state.${target.name}${delta.startsWith('+') ? '++' : '--'};`
              : `${indent}${delta.startsWith('+') ? '++' : '--'}state.${target.name};`];
          }
          if (c.mode === 'service') {
            const sym = delta.startsWith('+') ? '++' : '--';
            return [
              ts.isPostfixUnaryExpression(e)
                ? `${indent}this.${target.name}${sym};`
                : `${indent}${sym}this.${target.name};`,
              `${indent}this.__notify();`,
            ];
          }
          if (c.mode === 'pipe') {
            const sym = delta.startsWith('+') ? '++' : '--';
            return [ts.isPostfixUnaryExpression(e)
              ? `${indent}this.${target.name}${sym};`
              : `${indent}${sym}this.${target.name};`];
          }
          const shadowInc = c.shadowFields?.get(target.name);
          if (shadowInc) {
            return [
              `${indent}${shadowInc} = ${shadowInc} ${delta};`,
              `${indent}${setterName(target.name)}(${shadowInc});`,
            ];
          }
          return [`${indent}${setterName(target.name)}(${target.name} ${delta});`];
        }
      }
      // A bare array mutation call on a field: push/pop/shift
      // translate to setter calls (proof fix), the rest degrade.
      const mutation = this.arrayMutationStatement(e, indent);
      if (mutation) return mutation;
      const code = this.expr(e);
      if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
      return [`${indent}${code};`];
    }

    if (ts.isReturnStatement(node)) {
      if (!node.expression) return [`${indent}return;`];
      const code = this.expr(node.expression);
      if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
      return [`${indent}return ${code};`];
    }

    if (ts.isIfStatement(node)) {
      const cond = this.expr(node.expression);
      if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
      const lines = [`${indent}if (${cond}) {`];
      lines.push(...this.statement(node.thenStatement, indent + '  '));
      lines.push(`${indent}}`);
      if (node.elseStatement) {
        if (ts.isIfStatement(node.elseStatement)) {
          const elseLines = this.statement(node.elseStatement, indent);
          // Merge "} else if (...) {" onto one line.
          lines[lines.length - 1] = `${indent}} else ${elseLines[0].trimStart()}`;
          lines.push(...elseLines.slice(1));
        } else {
          lines[lines.length - 1] = `${indent}} else {`;
          lines.push(...this.statement(node.elseStatement, indent + '  '));
          lines.push(`${indent}}`);
        }
      }
      return lines;
    }

    if (ts.isVariableStatement(node)) {
      const stmtText = node.getText();
      const keyword = stmtText.startsWith('let') ? 'let' : stmtText.startsWith('var') ? 'var' : 'const';
      const lines: string[] = [];
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) {
          return this.unsupportedLine(indent, 'destructuring declaration');
        }
        if (!decl.initializer) { lines.push(`${indent}${keyword} ${decl.name.text};`); continue; }
        const code = this.expr(decl.initializer);
        if (c.unsupported) return this.unsupportedLine(indent, c.unsupported);
        lines.push(`${indent}${keyword} ${decl.name.text} = ${code};`);
      }
      return lines;
    }

    return this.unsupportedLine(indent, ts.SyntaxKind[node.kind]);
  }
}

/**
 * React mode: find the state fields a method assigns and then reads
 * again later in the same method (in source order, blocks and if/else
 * branches flattened in order). Those fields get a method-local shadow
 * (see shadowName), because the generated setter call does not update
 * the render-scope const the bare field name reads. Reads inside the
 * assigning statement's own right-hand side are not "later": they see
 * the value from before that assignment, which is the render value or
 * the shadow left by an earlier assignment, both already correct.
 */
export function findShadowedFields(
  statements: ts.Statement[],
  fieldNames: Set<string>,
  methodNames: Set<string>,
  stateFields: Set<string>,
): Map<string, string> {
  const shadowed = new Map<string, string>();
  const assigned = new Set<string>();

  const collectReads = (node: ts.Node, into: Set<string>): void => {
    if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind) && isThisProperty(node.left)) {
      // The assignment target is a write, not a read; the right side reads.
      collectReads(node.right, into);
      return;
    }
    const self = isThisProperty(node);
    if (self) {
      if (fieldNames.has(self.name) && !methodNames.has(self.name)) into.add(self.name);
      return;
    }
    ts.forEachChild(node, (child) => collectReads(child, into));
  };
  const collectAssigns = (node: ts.Node, into: Set<string>): void => {
    if (ts.isBinaryExpression(node) && ASSIGN_OPS.has(node.operatorToken.kind)) {
      const target = isThisProperty(node.left);
      if (target && fieldNames.has(target.name)) into.add(target.name);
    }
    if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
      const target = isThisProperty(node.operand);
      if (target && fieldNames.has(target.name)) into.add(target.name);
    }
    const call = thisMethodCall(node);
    if (call && fieldNames.has(call.field) && MUTATING_ARRAY_METHODS.has(call.method)) into.add(call.field);
    ts.forEachChild(node, (child) => collectAssigns(child, into));
  };

  const units: ts.Node[] = [];
  const flatten = (list: ts.Statement[]): void => {
    for (const stmt of list) {
      if (ts.isBlock(stmt)) { flatten([...stmt.statements]); continue; }
      if (ts.isIfStatement(stmt)) {
        units.push(stmt.expression);
        flatten([stmt.thenStatement]);
        if (stmt.elseStatement) flatten([stmt.elseStatement]);
        continue;
      }
      units.push(stmt);
    }
  };
  flatten(statements);

  for (const unit of units) {
    const reads = new Set<string>();
    collectReads(unit, reads);
    for (const name of reads) {
      if (assigned.has(name) && stateFields.has(name)) shadowed.set(name, shadowName(name));
    }
    collectAssigns(unit, assigned);
  }
  return shadowed;
}

export interface TranslatedMethod {
  name: string;
  /** Parameter source texts (react mode), e.g. `step: number = 1`. */
  paramTexts: string[];
  /** Parameter bare names (state/preview mode). */
  paramNames: string[];
  /** Body lines at zero indent (statements already end with ';'). */
  lines: string[];
}

/** Anything with fields and methods to translate: a component or a service. */
export interface MethodHost {
  fields: ComponentField[];
  methods: string[];
  methodDetails: ComponentMethod[];
}

export interface TranslateOptions {
  /** @Output field name -> callback expression for `.emit(...)` calls. */
  outputCallbacks?: Map<string, string>;
  /** Reactive form fields held in refs in generated code (Stage 8). */
  formFields?: Set<string>;
}

/**
 * Translate all methods of a component (or service) in the given mode.
 * Returns the translated methods plus accumulated diagnostics.
 */
export function translateMethods(
  component: MethodHost,
  mode: TranslateMode,
  stateFields: Set<string>,
  options: TranslateOptions = {},
): { methods: TranslatedMethod[]; diagnostics: Diagnostic[] } {
  // The stale-read check runs for components only: a service's fields
  // are plain instance fields, so an assignment there is visible to
  // the next read immediately and the trap does not exist.
  const diagnostics: Diagnostic[] = mode === 'react' ? [...analyzeFieldRereads(component), ...analyzeTimers(component), ...analyzeDeepMutations(component)] : [];
  const methods: TranslatedMethod[] = [];
  const fieldNames = new Set(component.fields.map((f) => f.name));
  const methodNames = new Set(component.methods);
  for (const method of component.methodDetails) {
    const statements = bodyStatements(method);
    if (!statements) continue;
    const shadowFields = mode === 'react'
      ? findShadowedFields(statements, fieldNames, methodNames, stateFields)
      : new Map<string, string>();
    const ctx: Ctx = {
      mode, fieldNames, methodNames, stateFields,
      methodName: method.name, diagnostics,
      outputCallbacks: options.outputCallbacks,
      formFields: options.formFields,
      shadowFields,
    };
    const translator = new Translator(ctx);
    const lines = translator.statements(statements, '');
    if (shadowFields.size) {
      const prologue = [...shadowFields.entries()].map(([field, shadow]) => `let ${shadow} = ${field};`);
      lines.unshift(...prologue);
    }
    methods.push({
      name: method.name,
      paramTexts: method.params.map((p) => p.text),
      paramNames: method.params.map((p) => p.name),
      lines,
    });
  }
  return { methods, diagnostics };
}
