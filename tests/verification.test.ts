import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileComponent } from '../packages/compiler/src/compile';
import { parsePrimitives } from '../packages/compiler/src/catalog';
import { TAG_MAP } from '../packages/compiler/src/codegen/generate';
import { ELEMENT_PROPS } from '../packages/compiler/src/propTable';
import { renderPreview } from '../packages/compiler/src/preview/renderPreview';

// Verification fortification (2026-11-26): the checks that keep a
// vibe-coded app honest. A handler naming a missing method and a prop
// the element does not have are compile errors, the prop table can
// never drift from the primitives, and strict mode fails a build on
// warnings, so nothing is dropped or snapped quietly.

const ROOT = path.join(__dirname, '..', '..');
const cliPath = path.join(ROOT, 'dist', 'packages', 'cli', 'src', 'cli.js');

function compile(template: string, classBody = '') {
  const tsSource = [
    `import { Component } from '@angular/core';`,
    `@Component({ selector: 'app-t', template: \`${template.replace(/`/g, '')}\` })`,
    `export class TComponent { ${classBody} }`,
  ].join('\n');
  return compileComponent({ tsSource, resolveFile: () => undefined });
}

test('TPL_HANDLER: a binding to a missing method is a compile error', () => {
  const result = compile('<button (click)="save()">Save</button>');
  const diag = result.diagnostics.find((d) => d.code === 'TPL_HANDLER');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.match(diag.message, /'save'/);
  assert.match(diag.fix ?? '', /Add a method named save/);
});

test('longpress: (longpress) compiles to onLongPress on row and section, and a missing handler is TPL_HANDLER', () => {
  const row = compile('<row title="Lesson" (longpress)="hold()"></row>', 'hold() {}');
  assert.equal(row.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(row.diagnostics));
  assert.ok(row.code.includes('onLongPress={() => hold()}'), row.code.slice(0, 400));
  const section = compile('<section (longpress)="hold()"><p>x</p></section>', 'hold() {}');
  assert.equal(section.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(section.diagnostics));
  assert.ok(section.code.includes('onLongPress'), section.code.slice(0, 400));
  const missing = compile('<row title="Lesson" (longpress)="hold()"></row>');
  assert.ok(missing.diagnostics.some((d) => d.code === 'TPL_HANDLER'), JSON.stringify(missing.diagnostics));
});

test('TPL_HANDLER: an existing method and a member call stay silent', () => {
  const ok = compile('<button (click)="save()">Save</button>', 'save() {}');
  assert.equal(ok.diagnostics.some((d) => d.code === 'TPL_HANDLER'), false, JSON.stringify(ok.diagnostics));
  const member = compile('<button (click)="svc.save()">Save</button>', 'svc: any;');
  assert.equal(member.diagnostics.some((d) => d.code === 'TPL_HANDLER'), false, JSON.stringify(member.diagnostics));
});

test('GEN_UNKNOWN_PROP: a misspelled prop errors and suggests the near match', () => {
  const result = compile('<button colour="red">Go</button>');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_UNKNOWN_PROP');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.match(diag.fix ?? '', /Did you mean 'color'/);
});

test('GEN_UNKNOWN_PROP: real props, form extras and class toggles stay silent', () => {
  const cases: [string, string][] = [
    ['<button color="danger" type="submit">Go</button>', ''],
    ['<input label="Name" required minlength="2" />', ''],
    ['<p [class.hot]="flag">Hi</p>', 'flag = true;'],
    ['<div formArrayName="members"><p>x</p></div>', ''],
  ];
  for (const [template, body] of cases) {
    const result = compile(template, body);
    assert.equal(
      result.diagnostics.some((d) => d.code === 'GEN_UNKNOWN_PROP'),
      false,
      `${template} -> ${JSON.stringify(result.diagnostics)}`,
    );
  }
});

test('prop table: ELEMENT_PROPS matches the primitives it was generated from', () => {
  const source = fs.readFileSync(path.join(ROOT, 'packages', 'ui', 'src', 'primitives.tsx'), 'utf8');
  const prims = parsePrimitives(source);
  const byName = new Map(prims.map((p) => [p.name, p.props.map((x) => x.name)]));
  const expected: Record<string, string[]> = {};
  for (const [tag, m] of Object.entries(TAG_MAP)) {
    if (!m.fromUi) continue;
    const props = byName.get(m.component);
    assert.ok(props, `no primitive parsed for ${tag} (${m.component})`);
    expected[tag] = props.filter((n) => n !== 'children' && !/^on[A-Z]/.test(n)).sort();
  }
  assert.deepEqual(ELEMENT_PROPS, expected);
});

function makeWarnApp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-strict-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'app.component.ts'), [
    "import { Component } from '@angular/core';",
    '',
    '@Component({',
    "  selector: 'app-root',",
    "  template: '<p class=\"x\">Hi</p>',",
    '  styles: [`.x { padding: 7px; }`],',
    '})',
    'export class AppComponent {}',
    '',
  ].join('\n'));
  return dir;
}

function runCli(dir: string, args: string[]) {
  // RANGULAR_SKIP_ALIGN keeps init runs offline and the scaffold's
  // pinned specs exactly as written (init-time alignment, 1.2.0).
  return spawnSync('node', [cliPath, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, RANGULAR_SKIP_ALIGN: '1' } });
}

test('strict mode: a warning fails the build only under strict', () => {
  const loose = makeWarnApp();
  const looseRun = runCli(loose, ['build']);
  assert.equal(looseRun.status, 0, looseRun.stderr);
  assert.ok(fs.existsSync(path.join(loose, 'src', 'AppRoot.tsx')));

  const flagged = makeWarnApp();
  const flaggedRun = runCli(flagged, ['build', '--strict']);
  assert.equal(flaggedRun.status, 1, flaggedRun.stdout);
  assert.match(flaggedRun.stderr, /strict mode/);

  const configured = makeWarnApp();
  fs.writeFileSync(path.join(configured, 'rangular.json'), '{\n  "strict": true\n}\n');
  const configuredRun = runCli(configured, ['build']);
  assert.equal(configuredRun.status, 1, configuredRun.stdout);
  const overridden = runCli(configured, ['build', '--no-strict']);
  assert.equal(overridden.status, 0, overridden.stderr);
});

test('scaffold: rangular init --app writes the AI guide file and strict config', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-init-'));
  const appDir = path.join(base, 'myapp');
  const run = runCli(base, ['init', appDir, '--app']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const agents = fs.readFileSync(path.join(appDir, 'AGENTS.md'), 'utf8');
  assert.match(agents, /verify loop/);
  assert.match(agents, /Nothing fails silently/);
  const cfg = JSON.parse(fs.readFileSync(path.join(appDir, 'rangular.json'), 'utf8'));
  assert.equal(cfg.strict, true);
});

test('GEN_FIELD_REREAD: assign, read, assign again in one method warns', () => {
  const trapped = compile('<p>{{ total }}</p>', 'total = 0; bump() { this.total = 1; this.show(this.total); this.total = 2; } show(n: number) {}');
  const diag = trapped.diagnostics.find((d) => d.code === 'GEN_FIELD_REREAD');
  assert.ok(diag, JSON.stringify(trapped.diagnostics));
  assert.equal(diag.severity, 'warning');
  assert.match(diag.message, /this\.total/);
});

test('GEN_FIELD_REREAD: the safe shapes stay silent', () => {
  const cases = [
    'total = 0; bump() { this.total = this.total + 1; }',
    'total = 0; bump() { this.total = 5; this.show(this.total); } show(n: number) {}',
    'total = 0; bump() { const next = this.total + 1; this.total = next; }',
    'total = 0; bump() { this.total = 1; } again() { this.total = 2; }',
  ];
  for (const body of cases) {
    const result = compile('<p>{{ total }}</p>', body);
    assert.equal(
      result.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'),
      false,
      `${body} -> ${JSON.stringify(result.diagnostics)}`,
    );
  }
});

test('rangular verify: a clean app passes all four stages', () => {
  const dir = makeWarnApp();
  fs.writeFileSync(path.join(dir, 'src', 'app.component.ts'), [
    "import { Component } from '@angular/core';",
    '',
    '@Component({',
    "  selector: 'app-root',",
    "  template: '<p>Hi</p>',",
    '})',
    'export class AppComponent {}',
    '',
  ].join('\n'));
  const run = runCli(dir, ['verify']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /verify: build +PASS/);
  assert.match(run.stdout, /verify: render +PASS/);
  assert.match(run.stdout, /verify: OK/);
});

test('rangular verify: a warning fails the gate, --no-strict lets it pass', () => {
  const dir = makeWarnApp();
  const run = runCli(dir, ['verify']);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stdout, /verify: FAIL/);
  const loose = runCli(dir, ['verify', '--no-strict']);
  assert.equal(loose.status, 0, loose.stderr + loose.stdout);
});

test('rangular verify --json: the stages arrive as data', () => {
  const dir = makeWarnApp();
  const run = runCli(dir, ['verify', '--json']);
  assert.equal(run.status, 1);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.stages.build.warnings > 0, true);
  assert.ok(Array.isArray(payload.diagnostics));
});

test('GEN_FIELD_REREAD: the if/else toggle shape in a component stays silent', () => {
  const body = 'items = [1]; toggle(id: number) { if (this.has(id)) { this.items = this.items.filter((x) => x !== id); } else { this.items = [...this.items, id]; } } has(n: number) { return true; }';
  const result = compile('<p>{{ items.length }}</p>', body);
  assert.equal(
    result.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'),
    false,
    JSON.stringify(result.diagnostics),
  );
});

test('GEN_FIELD_REREAD: a read inside a branch between two writes still flags', () => {
  const body = 'total = 0; flag = true; bump() { this.total = 1; if (this.flag) { this.show(this.total); } this.total = 2; } show(n: number) {}';
  const result = compile('<p>{{ total }}</p>', body);
  assert.ok(
    result.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'),
    JSON.stringify(result.diagnostics),
  );
});

test('GEN_FIELD_REREAD: a service method with the same shape stays silent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-reread-svc-'));
  fs.writeFileSync(path.join(dir, 'store.service.ts'), [
    "import { Injectable } from '@angular/core';",
    "@Injectable({ providedIn: 'root' })",
    'export class Store {',
    '  items = [1];',
    '  cycle() { this.items = [2]; this.show(this.items); this.items = [3]; }',
    '  show(x: number[]) {}',
    '}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'app.component.ts'), [
    "import { Component } from '@angular/core';",
    "import { Store } from './store.service';",
    "@Component({ selector: 'app-t', template: '<p>x</p>' })",
    'export class TComponent { constructor(public store: Store) {} }',
    '',
  ].join('\n'));
  const entry = path.join(dir, 'app.component.ts');
  const result = compileComponent({
    tsSource: fs.readFileSync(entry, 'utf8'),
    fileName: entry,
    resolveFile: (rel) => {
      const p = path.join(dir, rel);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
    },
    resolveImport: (spec, importer) => {
      const base = path.resolve(path.dirname(importer), spec);
      for (const cand of [base, `${base}.ts`]) {
        if (fs.existsSync(cand)) return { source: fs.readFileSync(cand, 'utf8'), fileName: cand };
      }
      return undefined;
    },
  });
  assert.match(result.code, /Store/, 'the service really compiled');
  assert.equal(
    result.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'),
    false,
    JSON.stringify(result.diagnostics),
  );
});

test('rangular fix: snapped values written back, dead CSS removed, near-match prop renamed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-fix-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'app.component.ts'), [
    "import { Component } from '@angular/core';",
    '',
    '@Component({',
    "  selector: 'app-root',",
    "  templateUrl: './app.component.html',",
    "  styleUrls: ['./app.component.css'],",
    '})',
    'export class AppComponent {',
    "  title = 'Hello';",
    '}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'src', 'app.component.html'), '<h1 class="x">{{ title }}</h1>\n<button colour="danger">Go</button>\n');
  fs.writeFileSync(path.join(dir, 'src', 'app.component.css'), '.x { padding: 7px; border-bottom-width: 2px; }\n');
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /STYLE_OFF_SCALE/);
  assert.match(run.stdout, /CSS_UNSUPPORTED/);
  assert.match(run.stdout, /GEN_UNKNOWN_PROP/);
  const css = fs.readFileSync(path.join(dir, 'src', 'app.component.css'), 'utf8');
  assert.match(css, /padding: 8px/);
  assert.match(css, /rangular fix: removed 'border-bottom-width'/);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.match(html, /color="danger"/);
  const again = runCli(dir, ['fix']);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.match(again.stdout, /nothing mechanical to apply/);
});

function makeChipApp(template: string, chipInputs = "@Input() label = '';"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-fix-chip-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'task-chip.component.ts'), [
    "import { Component, Input, Output, EventEmitter } from '@angular/core';",
    '',
    '@Component({',
    "  selector: 'app-task-chip',",
    '  template: `<p>Next task: {{ label }}</p>`,',
    '})',
    'export class TaskChipComponent {',
    `  ${chipInputs}`,
    '  @Output() picked = new EventEmitter<void>();',
    '}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'src', 'app.component.ts'), [
    "import { Component } from '@angular/core';",
    "import { TaskChipComponent } from './task-chip.component';",
    '',
    '@Component({',
    "  selector: 'app-root',",
    "  templateUrl: './app.component.html',",
    '  imports: [TaskChipComponent],',
    '})',
    'export class AppComponent {',
    "  title = 'Write the lesson';",
    '  go() {}',
    '}',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'src', 'app.component.html'), template);
  return dir;
}

test('rangular fix: a near-match prop on a child component binding is renamed (the [lable] gap)', () => {
  // The 2026-11-29 guardrail test finding: on the bad Focus Timer
  // scenario, rangular fix renamed colour on a <button> but left [lable]
  // on <app-task-chip> standing, though the diagnostic named the
  // near match. Both renames must land in one run.
  const dir = makeChipApp('<button colour="danger">Go</button>\n<app-task-chip [lable]="title"></app-task-chip>\n');
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /GEN_UNKNOWN_PROP: 'colour' -> 'color'/);
  assert.match(run.stdout, /GEN_UNKNOWN_PROP: 'lable' -> 'label'/);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.match(html, /<button color="danger">/);
  assert.match(html, /\[label\]="title"/);
  assert.equal(html.includes('lable'), false, html);
  assert.equal(html.includes('colour'), false, html);
});

test('rangular fix: child prop renames cover the plain attribute, bare and two-way forms', () => {
  const dir = makeChipApp([
    '<app-task-chip lable="Write"></app-task-chip>',
    '<app-task-chip lable></app-task-chip>',
    '<app-task-chip [(lable)]="title"></app-task-chip>',
    '',
  ].join('\n'));
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.match(html, /label="Write"/);
  assert.match(html, /<app-task-chip label><\/app-task-chip>/);
  assert.match(html, /\[\(label\)\]="title"/);
  assert.equal(html.includes('lable'), false, html);
});

test('rangular fix: a child prop with no near match named is left untouched', () => {
  const dir = makeChipApp('<app-task-chip [lable]="title"></app-task-chip>\n', "@Input() heading = '';");
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 1, run.stderr + run.stdout);
  assert.match(run.stdout, /nothing mechanical to apply/);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.match(html, /\[lable\]="title"/);
});

test('rangular fix: no child rename when the suggested input is already bound on the same element', () => {
  const dir = makeChipApp('<app-task-chip [label]="title" [lable]="title"></app-task-chip>\n');
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 1, run.stderr + run.stdout);
  assert.match(run.stdout, /nothing mechanical to apply/);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.equal(html, '<app-task-chip [label]="title" [lable]="title"></app-task-chip>\n');
});

test('rangular fix: event bindings and outputs are never renamed, only the prop binding is', () => {
  const dir = makeChipApp('<app-task-chip [lable]="title" (picked)="go()" (lable)="go()"></app-task-chip>\n');
  const run = runCli(dir, ['fix']);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const html = fs.readFileSync(path.join(dir, 'src', 'app.component.html'), 'utf8');
  assert.match(html, /\[label\]="title"/);
  assert.match(html, /\(picked\)="go\(\)"/);
  assert.match(html, /\(lable\)="go\(\)"/);
});

test('TPL_NESTED_SCREEN: a screen inside a screen in one template is named, as a warning', () => {
  const result = compile('<screen><card><p>Outer</p></card><screen theme="dark"><p>Inner</p></screen></screen>');
  const diag = result.diagnostics.find((d) => d.code === 'TPL_NESTED_SCREEN');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'warning');
  assert.match(diag.message, /renders embedded/);
  assert.match(diag.fix ?? '', /themed region/);
});

test('TPL_NESTED_SCREEN: nesting through a section still counts, siblings and a single screen stay silent', () => {
  const deep = compile('<screen><section><screen><p>Inner</p></screen></section></screen>');
  assert.equal(deep.diagnostics.some((d) => d.code === 'TPL_NESTED_SCREEN'), true, JSON.stringify(deep.diagnostics));
  const siblings = compile('<screen><p>One</p></screen>');
  assert.equal(siblings.diagnostics.some((d) => d.code === 'TPL_NESTED_SCREEN'), false, JSON.stringify(siblings.diagnostics));
});

test('GEN_TIMER_STALE: an interval in ngOnInit that writes a field is named, as a warning', () => {
  const result = compile('<p>{{ ticks }}</p>', 'ticks = 0; ngOnInit() { setInterval(() => { this.ticks = this.ticks + 1; }, 1000); }');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_TIMER_STALE');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'warning');
  assert.match(diag.message, /setInterval/);
  assert.match(diag.message, /this\.ticks/);
  assert.match(diag.fix ?? '', /service/);
});

test('GEN_TIMER_STALE: the alarm shape in a component counts, through the method it calls', () => {
  const via = compile('<p>{{ ticks }}</p>', 'ticks = 0; ngOnInit() { setInterval(() => { this.tick(); }, 1000); } tick() { this.ticks = this.ticks + 1; }');
  const diag = via.diagnostics.find((d) => d.code === 'GEN_TIMER_STALE');
  assert.ok(diag, JSON.stringify(via.diagnostics));
  assert.match(diag.message, /this\.tick\(\)/);
  const ref = compile('<p>{{ ticks }}</p>', 'ticks = 0; ngOnInit() { setInterval(this.tick, 1000); } tick() { this.ticks = this.ticks + 1; }');
  assert.equal(ref.diagnostics.some((d) => d.code === 'GEN_TIMER_STALE'), true, JSON.stringify(ref.diagnostics));
});

test('GEN_TIMER_STALE: a timeout reading a field counts, a field-free timer stays silent', () => {
  const read = compile('<p>{{ name }}</p>', "name = 'a'; ngOnInit() { setTimeout(() => { this.name = this.name + '!'; }, 500); }");
  assert.equal(read.diagnostics.some((d) => d.code === 'GEN_TIMER_STALE'), true, JSON.stringify(read.diagnostics));
  const quiet = compile('<p>Hi</p>', 'ngOnInit() { setTimeout(() => { this.beep(); }, 500); } beep() {}');
  assert.equal(quiet.diagnostics.some((d) => d.code === 'GEN_TIMER_STALE'), false, JSON.stringify(quiet.diagnostics));
});

test('GEN_TIMER_STALE: a constant write is safe, and an event-handler timer is out of scope', () => {
  const dip = compile('<p>{{ dipped }}</p>', 'dipped = false; ngOnInit() { setTimeout(() => { this.dipped = false; }, 150); }');
  assert.equal(dip.diagnostics.some((d) => d.code === 'GEN_TIMER_STALE'), false, JSON.stringify(dip.diagnostics));
  const landing = compile('<p>{{ count }}</p>', 'count = 0; reload() { setTimeout(() => { this.land(); }, 900); } land() { this.count = this.count + 1; }');
  assert.equal(landing.diagnostics.some((d) => d.code === 'GEN_TIMER_STALE'), false, JSON.stringify(landing.diagnostics));
});

test('GEN_DEEP_MUTATION: writing into a field\'s insides is named; plain assignment stays silent', () => {
  const idx = compile('<p>x</p>', "items = ['a', 'b']; go() { this.items[0] = 'z'; }");
  const diag = idx.diagnostics.find((d) => d.code === 'GEN_DEEP_MUTATION');
  assert.ok(diag, JSON.stringify(idx.diagnostics));
  assert.equal(diag.severity, 'warning');
  assert.match(diag.fix ?? '', /assign the field itself/);
  const prop = compile('<p>x</p>', 'cfg = { loud: false }; go() { this.cfg.loud = true; }');
  assert.equal(prop.diagnostics.some((d) => d.code === 'GEN_DEEP_MUTATION'), true, JSON.stringify(prop.diagnostics));
  const plain = compile('<p>{{ items.length }}</p>', "items = ['a']; go() { this.items = [...this.items, 'b']; }");
  assert.equal(plain.diagnostics.some((d) => d.code === 'GEN_DEEP_MUTATION'), false, JSON.stringify(plain.diagnostics));
});

test('GEN_LIST_CONTRACT_CLASH and GEN_LIST_DUPLICATE: list scroll contracts are named', () => {
  const both = compile('<list (refresh)="load()" (endReached)="more()"></list>', 'load() {} more() {}');
  assert.equal(both.diagnostics.some((d) => d.code === 'GEN_LIST_CONTRACT_CLASH'), true, JSON.stringify(both.diagnostics));
  const dup = compile('<list (refresh)="load()"></list><list (refresh)="load()"></list>', 'load() {}');
  assert.equal(dup.diagnostics.some((d) => d.code === 'GEN_LIST_DUPLICATE'), true, JSON.stringify(dup.diagnostics));
  const split = compile('<list (refresh)="load()"></list><list (endReached)="more()"></list>', 'load() {} more() {}');
  assert.equal(split.diagnostics.some((d) => d.code === 'GEN_LIST_DUPLICATE'), false, JSON.stringify(split.diagnostics));
  assert.equal(split.diagnostics.some((d) => d.code === 'GEN_LIST_CONTRACT_CLASH'), false, JSON.stringify(split.diagnostics));
});

test('GEN_UNKNOWN_PROP covers child components through their @Input fields', () => {
  const child = [
    `import { Component, Input } from '@angular/core';`,
    `@Component({ selector: 'app-key', template: \`<p>{{ label }}</p>\` })`,
    `export class KeyComponent { @Input() label = ''; }`,
  ].join('\n');
  const host = (tpl: string) => [
    `import { Component } from '@angular/core';`,
    `import { KeyComponent } from './key.component';`,
    `@Component({ selector: 'app-host', template: \`${tpl}\`, imports: [KeyComponent] })`,
    `export class HostComponent { x = 'a'; }`,
  ].join('\n');
  const resolve = (rel: string) => (rel.includes('key.component') ? child : undefined);
  const wrong = compileComponent({ tsSource: host('<app-key [lable]="x"></app-key>'), resolveFile: resolve });
  const diag = wrong.diagnostics.find((d) => d.code === 'GEN_UNKNOWN_PROP');
  assert.ok(diag, JSON.stringify(wrong.diagnostics));
  assert.match(diag.message, /not an @Input of <app-key>/);
  assert.match(diag.fix ?? '', /Did you mean 'label'\?/);
  const right = compileComponent({ tsSource: host('<app-key [label]="x"></app-key>'), resolveFile: resolve });
  assert.equal(right.diagnostics.some((d) => d.code === 'GEN_UNKNOWN_PROP'), false, JSON.stringify(right.diagnostics));
});

test('GEN_NAV_UNDECLARED: literal navigate targets are checked against the route table', () => {
  const page = [
    `import { Component } from '@angular/core';`,
    `@Component({ selector: 'app-page', template: \`<p>page</p>\` })`,
    `export class PageComponent {}`,
  ].join('\n');
  const routes = `import { Routes } from '@angular/router';\nimport { PageComponent } from './page.component';\nexport const routes: Routes = [{ path: 'home', component: PageComponent }, { path: 'lesson/:id', component: PageComponent }];`;
  const host = (body: string) => [
    `import { Component } from '@angular/core';`,
    `import { Router } from '@angular/router';`,
    `@Component({ selector: 'app-host', template: \`<router-outlet></router-outlet>\` })`,
    `export class HostComponent { constructor(private router: Router) {} ${body} }`,
  ].join('\n');
  const resolve = (rel: string) => (rel.includes('app.routes') ? routes : rel.includes('page.component') ? page : undefined);
  const bad = compileComponent({ tsSource: host(`go() { this.router.navigate(['/lessson', 3]); }`), resolveFile: resolve });
  assert.equal(bad.diagnostics.some((d) => d.code === 'GEN_NAV_UNDECLARED'), true, JSON.stringify(bad.diagnostics));
  const badUrl = compileComponent({ tsSource: host(`go() { this.router.navigateByUrl('/settings'); }`), resolveFile: resolve });
  assert.equal(badUrl.diagnostics.some((d) => d.code === 'GEN_NAV_UNDECLARED'), true, JSON.stringify(badUrl.diagnostics));
  const good = compileComponent({ tsSource: host(`go() { this.router.navigate(['/lesson', 3]); }`), resolveFile: resolve });
  assert.equal(good.diagnostics.some((d) => d.code === 'GEN_NAV_UNDECLARED'), false, JSON.stringify(good.diagnostics));
  const dynamic = compileComponent({ tsSource: host(`dest = ['/nowhere']; go() { this.router.navigate(this.dest); }`), resolveFile: resolve });
  assert.equal(dynamic.diagnostics.some((d) => d.code === 'GEN_NAV_UNDECLARED'), false, JSON.stringify(dynamic.diagnostics));
});

test('GEN_ROUTER_NO_OUTLET: a routed root screen with no outlet is a compile error (the __route startup crash)', () => {
  const page = [
    `import { Component } from '@angular/core';`,
    `@Component({ selector: 'app-page', template: \`<p>page</p>\` })`,
    `export class PageComponent {}`,
  ].join('\n');
  const routes = `import { Routes } from '@angular/router';\nimport { PageComponent } from './page.component';\nexport const routes: Routes = [{ path: 'board', component: PageComponent }];`;
  const resolve = (rel: string) => (rel.includes('app.routes') ? routes : rel.includes('page.component') ? page : undefined);
  const host = (tpl: string, ctor = 'constructor(private router: Router) {}', body = `go() { this.router.navigate(['/board']); }`) => [
    `import { Component } from '@angular/core';`,
    `import { Router } from '@angular/router';`,
    `@Component({ selector: 'app-host', template: \`${tpl}\` })`,
    `export class HostComponent { ${ctor} ${body} }`,
  ].join('\n');
  // The crash shape: the root screen is generated with scrollKey
  // reading __route.path, but no outlet ever defines __route.
  const crash = compileComponent({ tsSource: host('<screen><p>x</p></screen>'), resolveFile: resolve });
  assert.match(crash.code, /scrollKey=\{__route\.path\}/);
  assert.equal(crash.code.includes('const [__route'), false);
  const diag = crash.diagnostics.find((d) => d.code === 'GEN_ROUTER_NO_OUTLET');
  assert.ok(diag, JSON.stringify(crash.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.match(diag.message, /no <router-outlet>/);
  assert.match(diag.message, /blank page/);
  assert.match(diag.fix ?? '', /<router-outlet><\/router-outlet>/);
  // Exactly once, even when the root template carries two screens.
  const two = compileComponent({ tsSource: host('<screen><p>x</p></screen><screen><p>y</p></screen>'), resolveFile: resolve });
  assert.equal(two.diagnostics.filter((d) => d.code === 'GEN_ROUTER_NO_OUTLET').length, 1, JSON.stringify(two.diagnostics));
  // Routing switched on by a routerLink alone crashes the same way.
  const linkOnly = compileComponent({ tsSource: host('<screen><button routerLink="/board">Go</button></screen>', '', ''), resolveFile: resolve });
  assert.equal(linkOnly.diagnostics.some((d) => d.code === 'GEN_ROUTER_NO_OUTLET'), true, JSON.stringify(linkOnly.diagnostics));
});

test('GEN_ROUTER_NO_OUTLET: the working shapes stay silent', () => {
  const page = [
    `import { Component } from '@angular/core';`,
    `@Component({ selector: 'app-page', template: \`<p>page</p>\` })`,
    `export class PageComponent {}`,
  ].join('\n');
  const routes = `import { Routes } from '@angular/router';\nimport { PageComponent } from './page.component';\nexport const routes: Routes = [{ path: 'board', component: PageComponent }];`;
  const resolve = (rel: string) => (rel.includes('app.routes') ? routes : rel.includes('page.component') ? page : undefined);
  const host = (tpl: string, ctor = 'constructor(private router: Router) {}', body = `go() { this.router.navigate(['/board']); }`) => [
    `import { Component } from '@angular/core';`,
    `import { Router } from '@angular/router';`,
    `@Component({ selector: 'app-host', template: \`${tpl}\` })`,
    `export class HostComponent { ${ctor} ${body} }`,
  ].join('\n');
  const silent: [string, string, ((rel: string) => string | undefined)?][] = [
    // The same root screen WITH an outlet: __route is defined.
    ['<screen><p>x</p><router-outlet></router-outlet></screen>', 'ctor-router', undefined],
    // No screen in the root template: no scrollKey read is emitted.
    ['<p>x</p>', 'ctor-router', undefined],
    // A root screen with no routing anywhere: routing stays off.
    ['<screen><p>x</p></screen>', 'ctor-none', () => undefined],
  ];
  for (const [tpl, kind, res] of silent) {
    const ctor = kind === 'ctor-router' ? 'constructor(private router: Router) {}' : '';
    const body = kind === 'ctor-router' ? `go() { this.router.navigate(['/board']); }` : '';
    const r = compileComponent({ tsSource: host(tpl, ctor, body), resolveFile: res ?? resolve });
    assert.equal(r.diagnostics.some((d) => d.code === 'GEN_ROUTER_NO_OUTLET'), false, `${tpl} -> ${JSON.stringify(r.diagnostics)}`);
  }
  // The tutorial shape: a routed page component injects Router and
  // navigates, carries its own screen and no outlet; only the root
  // hosts the outlet, and the child screen emits no scrollKey read.
  const childPage = [
    `import { Component } from '@angular/core';`,
    `import { Router } from '@angular/router';`,
    `@Component({ selector: 'app-page', template: \`<screen><p>child</p></screen>\` })`,
    `export class PageComponent { constructor(private router: Router) {} go() { this.router.navigate(['/board']); } }`,
  ].join('\n');
  const childResolve = (rel: string) => (rel.includes('app.routes') ? routes : rel.includes('page.component') ? childPage : undefined);
  const tutorial = compileComponent({
    tsSource: host('<screen><p>x</p><router-outlet></router-outlet></screen>'),
    resolveFile: childResolve,
  });
  assert.equal(tutorial.diagnostics.some((d) => d.code === 'GEN_ROUTER_NO_OUTLET'), false, JSON.stringify(tutorial.diagnostics));
});

test('GEN_FIELD_REREAD reaches one level into a helper the method calls', () => {
  const split = compile('<p>{{ n }}</p>', 'n = 0; go() { this.n = 1; this.bump(); } bump() { const m = this.n; this.n = m + 1; }');
  assert.equal(split.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'), true, JSON.stringify(split.diagnostics));
  const clean = compile('<p>{{ n }}</p>', 'n = 0; go() { this.bump(); this.n = 1; } bump() { const m = this.n; this.n = m + 1; }');
  assert.equal(clean.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'), false, JSON.stringify(clean.diagnostics));
});

test('GEN_FIELD_REREAD: a helper read right after the assign warns with no second assign (the 2026-11-29 probe)', () => {
  const probe = compile('<p>{{ n }}</p>', 'n = 0; go() { this.n = 1; this.refresh(); } refresh() { const m = this.n; }');
  const diags = probe.diagnostics.filter((d) => d.code === 'GEN_FIELD_REREAD');
  assert.equal(diags.length, 1, JSON.stringify(probe.diagnostics));
  assert.equal(diags[0].severity, 'warning');
  assert.match(diags[0].message, /refresh/);
  assert.match(diags[0].message, /this\.n/);
});

test('GEN_FIELD_REREAD: the helper shapes that stay silent', () => {
  const cases = [
    // The helper reads a different field than the one assigned.
    'n = 0; m = 0; go() { this.n = 1; this.refresh(); } refresh() { const x = this.m; }',
    // The helper writes the field before reading it: the read
    // sees the helper's own value.
    'n = 0; go() { this.n = 1; this.refresh(); } refresh() { this.n = 2; const x = this.n; }',
    // The fix shape: the new value travels as an argument, and
    // the argument read at the call site is not a stale read.
    'n = 0; go() { this.n = 1; this.refresh(this.n); } refresh(v: number) { const x = v; }',
    // The helper is called before the assign, not after it.
    'n = 0; go() { this.refresh(); this.n = 1; } refresh() { const x = this.n; }',
  ];
  for (const body of cases) {
    const result = compile('<p>{{ n }}</p>', body);
    assert.equal(
      result.diagnostics.some((d) => d.code === 'GEN_FIELD_REREAD'),
      false,
      `${body} -> ${JSON.stringify(result.diagnostics)}`,
    );
  }
});

test('gradient text: the flag and stops reach RgText as props, hex and role alike', () => {
  const result = compile('<h1 text-gradient from="#a52a3a" via="accent" to="#7e1220">Title</h1>');
  assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(result.diagnostics));
  assert.match(result.code!, /<RgText[^>]*textGradient/);
  assert.match(result.code!, /<RgText[^>]*from="#a52a3a"/);
  assert.match(result.code!, /<RgText[^>]*via="accent"/);
  assert.match(result.code!, /<RgText[^>]*to="#7e1220"/);
});

test('gradient text: the flag with no from and no to is a GEN_TEXT_GRADIENT error and the flag is dropped', () => {
  const result = compile('<p text-gradient>Words</p>');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_TEXT_GRADIENT');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.doesNotMatch(result.code!, /textGradient/);
});

test('gradient text: stops without the flag warn GEN_TEXT_GRADIENT and the stops are dropped', () => {
  const result = compile('<p from="#a52a3a" to="#7e1220">Words</p>');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_TEXT_GRADIENT');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'warning');
  assert.doesNotMatch(result.code!, /from="#a52a3a"/);
  assert.doesNotMatch(result.code!, /to="#7e1220"/);
});

test('gradient text: a bad stop with the flag is a GEN_GRADIENT_STOP error and the stop is dropped', () => {
  const result = compile('<h2 text-gradient from="sunset" to="#7e1220">Title</h2>');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_GRADIENT_STOP');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.match(diag.message, /<h2>/);
  assert.doesNotMatch(result.code!, /from="sunset"/);
  assert.match(result.code!, /textGradient/);
});

test('gradient text: a gradient span compiles to RgText, a plain span stays Text', () => {
  const grad = compile('<span text-gradient from="#0b57d0" to="#4285f4">Words</span>');
  assert.equal(grad.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(grad.diagnostics));
  assert.match(grad.code!, /<RgText[^>]*textGradient/);
  const plain = compile('<p>Hello <span>big</span> world</p>');
  assert.doesNotMatch(plain.code!, /<RgText[^>]*textGradient/);
});

test('gradient text: the compiled title space opens the following run as an explicit space', () => {
  // The device case behind the 1.2.0 parser move: the space
  // between "Welcome to" and the brand span must survive as a
  // leading {' '} on the following piece, never as a trailing
  // literal the renderers eat.
  const result = compile('<h1>Welcome to <span class="red">Rangular</span></h1>');
  assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(result.diagnostics));
  assert.ok(result.code!.includes("{' '}Rangular"), result.code!);
  assert.ok(!result.code!.includes('Welcome to '), result.code!);
});

test('gradient stops: from, via and to reach RgGradient as props, hex and role alike', () => {
  const result = compile('<gradient from="#fbcfe8" via="accent" to="#bae6fd"><p>Hi</p></gradient>');
  assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(result.diagnostics));
  assert.match(result.code!, /<RgGradient[^>]*from="#fbcfe8"/);
  assert.match(result.code!, /<RgGradient[^>]*via="accent"/);
  assert.match(result.code!, /<RgGradient[^>]*to="#bae6fd"/);
});

test('gradient stops: a stop that is neither hex nor a colour role is a GEN_GRADIENT_STOP error and is dropped', () => {
  const result = compile('<gradient from="sunset"><p>Hi</p></gradient>');
  const diag = result.diagnostics.find((d) => d.code === 'GEN_GRADIENT_STOP');
  assert.ok(diag, JSON.stringify(result.diagnostics));
  assert.equal(diag.severity, 'error');
  assert.doesNotMatch(result.code!, /from="sunset"/);
});

test('gradient stops: a stop on any other block is an unknown prop error', () => {
  const result = compile('<card from="#fbcfe8"><p>Hi</p></card>');
  assert.ok(result.diagnostics.some((d) => d.code === 'GEN_UNKNOWN_PROP' && d.severity === 'error'), JSON.stringify(result.diagnostics));
});

test('gradient stops: the preview paints the same stops the app draws', () => {
  const result = compile('<gradient from="#fbcfe8" via="accent" to="#bae6fd"><p>Hi</p></gradient>');
  const html = renderPreview(result.component!, result.ast!);
  assert.match(html, /linear-gradient\(115deg, #fbcfe8, var\(--role-accent\) 52%, #bae6fd\)/);
});

test('gradient bleed: the flag reaches RgGradient and the preview covers the whole screen', () => {
  const result = compile('<screen><gradient bleed from="#fbcfe8" via="#c7d2fe" to="#bae6fd"><p>Hi</p></gradient></screen>');
  assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(result.diagnostics));
  assert.match(result.code!, /<RgGradient[^>]*bleed/);
  const html = renderPreview(result.component!, result.ast!);
  assert.match(html, /class="gradient-bleed-fill"/);
  assert.match(html, /linear-gradient\(115deg, #fbcfe8, #c7d2fe 52%, #bae6fd\)/);
});

test('gradient bleed: outside a screen the preview keeps the rounded surface', () => {
  const result = compile('<gradient bleed from="#fbcfe8"><p>Hi</p></gradient>');
  assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0, JSON.stringify(result.diagnostics));
  const html = renderPreview(result.component!, result.ast!);
  assert.doesNotMatch(html, /class="gradient-bleed-fill"/);
  assert.match(html, /class="gradient"/);
});

test('squircle: every borderRadius in the primitives is paired with borderCurve continuous', () => {
  const source = fs.readFileSync(path.join(ROOT, 'packages', 'ui', 'src', 'primitives.tsx'), 'utf8');
  const offenders = source.split('\n').filter((line) => /borderRadius: (?!0,)/.test(line) && !line.includes('borderCurve') && !line.includes('styleObj'));
  assert.deepEqual(offenders, []);
  assert.ok((source.match(/borderCurve: 'continuous'/g) ?? []).length >= 60);
});
