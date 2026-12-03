#!/usr/bin/env node
/**
 * Rangular CLI:
 *   rangular build <component.ts> --out <file.tsx> [--json] [--source-map] [--routes <file>]
 *   rangular ast <template.html>
 *   rangular preview <component.ts> --out <file.html> [--json] [--routes <file>]
 *   rangular catalog [--out <dir>]
 *   rangular watch <component.ts> --out <file.tsx> [--routes <file>]
 *   rangular init <dir> [--app]
 *   rangular doctor <component.ts> [--json] [--routes <file>]
 *   rangular verify [<component.ts>] [--json] [--routes <file>] [--no-strict]
 *
 * --routes names the routes file (Stage 9); without it the compiler
 * auto-discovers a sibling app.routes.ts next to the component.
 *
 * Run from the compiled output: node dist/packages/cli/src/cli.js ...
 *
 * --json prints ONE JSON object to stdout ({ ok, outFile?, diagnostics })
 * and nothing else, so AI tools and scripts can consume diagnostics and
 * self-correct. Human diagnostics (with `fix:` lines) go to stderr.
 * Diagnostics carry a `file` when their origin differs from the entry
 * file: template problems name the .html, style problems the file that
 * holds the styles (Stage 5).
 */
import * as fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import {
  buildCatalog,
  compileComponent,
  Diagnostic,
  doctorStyleTexts,
  fixStyleText,
  formatDiagnostic,
  hasErrors,
  parseTemplate,
  printAst,
  renderCatalogMarkdown,
  renderPreview,
  runDoctor,
} from '../../compiler/src/index';

function fail(message: string): never {
  console.error(`rangular: ${message}`);
  process.exit(2);
}

function option(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
}

/**
 * Project root boundary (security audit, 2026-11-12): the nearest
 * ancestor of the entry file that holds a package.json, falling back to
 * the entry file's own directory. The resolvers below refuse to read
 * anything outside this tree, and the same root is passed to the
 * compiler, which reports escapes as CMP_PATH_ESCAPE errors.
 */
function projectRootFor(entryAbs: string): string {
  let dir = path.dirname(entryAbs);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.dirname(entryAbs);
    dir = parent;
  }
}

function withinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function readComponent(componentFile: string) {
  const abs = path.resolve(componentFile);
  if (!fs.existsSync(abs)) fail(`file not found: ${componentFile}`);
  const tsSource = fs.readFileSync(abs, 'utf8');
  const dir = path.dirname(abs);
  const rootDir = projectRootFor(abs);
  const resolveFile = (rel: string) => {
    const p = path.resolve(dir, rel);
    if (!withinRoot(rootDir, p)) return undefined;
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  };
  /**
   * Stage 3 import resolution: a relative specifier resolves against the
   * importing file's directory, trying the specifier as-is (templates),
   * with a '.ts' extension, and as a directory index.
   */
  const resolveImport = (spec: string, importer: string) => {
    const base = path.resolve(path.dirname(importer), spec);
    for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
      if (!withinRoot(rootDir, candidate)) continue;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { source: fs.readFileSync(candidate, 'utf8'), fileName: candidate };
      }
    }
    return undefined;
  };
  return { tsSource, resolveFile, resolveImport, absPath: abs, rootDir };
}

function toJsonDiagnostic(d: Diagnostic): Record<string, unknown> {
  const out: Record<string, unknown> = { severity: d.severity, code: d.code, message: d.message };
  if (d.line !== undefined) out.line = d.line;
  if (d.column !== undefined) out.column = d.column;
  if (d.file !== undefined) out.file = d.file;
  if (d.fix !== undefined) out.fix = d.fix;
  return out;
}

function printJson(payload: Record<string, unknown>): void {
  console.log(JSON.stringify(payload, null, 2));
}

const USAGE = [
  'Usage:',
  '  rangular build [<component.ts>] [--out <file.tsx>] [--json] [--source-map] [--routes <file>] [--strict | --no-strict]',
  '  rangular ast <template.html>',
  '  rangular preview <component.ts> --out <file.html> [--json] [--routes <file>]',
  '  rangular catalog [--out <dir>]',
  '  rangular watch <component.ts> --out <file.tsx> [--routes <file>]',
  '  rangular init <dir> [--app]',
  '  rangular doctor <component.ts> [--json] [--routes <file>] [--strict | --no-strict]',
  '  rangular verify [<component.ts>] [--json] [--routes <file>] [--no-strict]',
  '  rangular fix [<component.ts>] [--json] [--routes <file>]',
].join('\n');

/**
 * The --routes flag (Stage 9) as a specifier the compiler can resolve
 * from the entry file: a './'-style relative path from the component's
 * directory to the routes file. The compiler's own project-root
 * boundary still applies to the resolved file.
 */
function routesSpecifierFor(entryAbs: string, routesArg: string | undefined): string | undefined {
  if (!routesArg) return undefined;
  const routesAbs = path.resolve(routesArg);
  if (!fs.existsSync(routesAbs)) fail(`routes file not found: ${routesArg}`);
  let rel = path.relative(path.dirname(entryAbs), routesAbs).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

/**
 * The Rangular repo root as seen from this CLI (Stage 12): the CLI
 * runs from <root>/dist/packages/cli/src, so the root is four levels
 * up. The Expo scaffold needs it to compute the file: dependencies
 * that point at the repo's packages, and to place a bare-named app
 * under <root>/apps.
 */
function rgRepoRoot(): string {
  return path.resolve(__dirname, '..', '..', '..', '..');
}

/**
 * True when this CLI runs from inside the Rangular checkout: the
 * root resolved above is a real checkout when its packages/ui is
 * the framework's own UI package. A CLI installed from npm resolves
 * its would-be root inside node_modules, where that check fails;
 * that is published mode. The Expo scaffold behaves differently in
 * the two modes on purpose: a checkout app binds to its checkout
 * through file: specifiers, a published-mode app depends on the
 * released packages by version range.
 */
function isCheckoutRoot(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'ui', 'package.json'), 'utf8'));
    return !!pkg && pkg.name === '@rangular-framework/ui';
  } catch {
    return false;
  }
}

/** The CLI's own version, used as the published-mode dependency range. */
function cliVersion(root: string, checkout: boolean): string {
  const candidates = checkout
    ? [path.join(root, 'packages', 'cli', 'package.json')]
    : [path.resolve(__dirname, '..', '..', '..', 'package.json')];
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (pkg && typeof pkg.version === 'string') return pkg.version;
    } catch {
      /* try the next candidate */
    }
  }
  return '0.3.1';
}

const STARTER_TS = `import { Component } from '@angular/core';

/**
 * The root component: a screen and the router outlet. Every page
 * of the starter is its own component in src/, named in
 * app.routes.ts: the welcome page, the samples list, and the
 * three sample apps (todo list, internet of things, alarm).
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
})
export class AppComponent {}
`;

const STARTER_HTML = `<screen>
  <router-outlet></router-outlet>
</screen>
`;

const STARTER_ROUTES_TS = `import { Routes } from '@angular/router';
import { WelcomeComponent } from './welcome.component';
import { SamplesComponent } from './samples.component';
import { TodoSampleComponent } from './todo-sample.component';
import { IotSampleComponent } from './iot-sample.component';
import { AlarmSampleComponent } from './alarm-sample.component';

export const routes: Routes = [
  { path: '', component: WelcomeComponent },
  { path: 'samples', component: SamplesComponent },
  { path: 'samples/todo', component: TodoSampleComponent },
  { path: 'samples/iot', component: IotSampleComponent },
  { path: 'samples/alarm', component: AlarmSampleComponent },
  { path: '**', component: WelcomeComponent },
];
`;

const WELCOME_TS = `import { Component } from '@angular/core';

/**
 * The welcome page: the framework logo over the dawn wash, the
 * positioning lines, and one button into the samples. The wash
 * is a <gradient> carrying its own stops (from, via, to); the
 * panel is a plain white section, and every line carries its
 * own colour, because text on a gradient reads as on-primary
 * unless a style says otherwise.
 */
@Component({
  selector: 'app-welcome',
  templateUrl: './welcome.component.html',
  styles: [\`,
    /* doctor: allow-hex (the dawn wash and the panel ink are the deliberate brand palette) */
    .dawn { padding: 20px; min-height: 720px; }
    .panel { background-color: #ffffff; border-radius: 20px; padding: 24px; gap: 12px; }
    .logo-row { align-items: center; }
    .title { font-size: 32px; font-weight: 700; color: #1f1f1f; text-align: center; }
    .red { color: #b3261e; }
    .tag { font-size: 20px; font-weight: 700; color: #1f1f1f; text-align: center; }
    .line { font-size: 14px; color: #3c4043; text-align: center; }
  \`],
})
export class WelcomeComponent {}
`;

const WELCOME_HTML = `<section>
  <gradient class="dawn" from="#fbcfe8" via="#c7d2fe" to="#bae6fd">
    <section class="panel">
      <section class="logo-row"><icon name="logo" size="76"></icon></section>
      <h1 class="title">Welcome to <span class="red">Rangular</span></h1>
      <p class="tag">Write Angular, Ship React Native.</p>
      <p class="line">The vibe coding first framework for iOS and Android apps.</p>
      <p class="line">Built for AI-driven software factories with rigorous verification at every step.</p>
      <button routerLink="/samples">Samples</button>
    </section>
  </gradient>
</section>
`;

const SAMPLES_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The samples list: three small, complete apps, each on its own
 * page with its own component, template and styles. Tapping a
 * card routes to the sample. The dawn band at the top carries
 * the welcome page's wash into this page.
 */
@Component({
  selector: 'app-samples',
  templateUrl: './samples.component.html',
  styles: [\`,
    /* doctor: allow-hex (the dawn tints are the deliberate brand palette) */
    .dawn-band { padding: 16px; }
    .band-line { font-size: 14px; color: #1f1f1f; }
    .sample-row { flex-direction: row; align-items: flex-start; gap: 12px; }
    .sample-main { flex: 1; }
    .sample-ic { width: 44px; height: 44px; border-radius: 9999px; background-color: #fce7f3; align-items: center; justify-content: center; }
    .sample-chev { width: 28px; height: 28px; border-radius: 9999px; background-color: #e0e7ff; align-items: center; justify-content: center; }
    .muted { font-size: 14px; color: #5f6368; }
    .foot { font-size: 14px; color: #5f6368; padding: 16px; }
  \`],
})
export class SamplesComponent {
  constructor(private router: Router) {}

  goBack() {
    this.router.navigate(['/']);
  }

  goTodo() {
    this.router.navigate(['/samples/todo']);
  }

  goIot() {
    this.router.navigate(['/samples/iot']);
  }

  goAlarm() {
    this.router.navigate(['/samples/alarm']);
  }
}
`;

const SAMPLES_HTML = `<section>
  <appbar pin tone="tint" title="Samples" back (back)="goBack()"></appbar>
  <gradient class="dawn-band" from="#fbcfe8" via="#c7d2fe" to="#bae6fd">
    <p class="band-line">Small, complete apps, each built with the pieces the framework teaches. Open one and use it.</p>
  </gradient>
  <card (click)="goTodo()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="check" color="primary"></icon></section>
      <section class="sample-main">
        <h3>Todo list</h3>
        <p class="muted">A task list with a note for each task. Add what needs doing, tick it off as you go, and watch the day clear.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <card (click)="goIot()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="home" color="primary"></icon></section>
      <section class="sample-main">
        <h3>Internet of Things Sample</h3>
        <p class="muted">A small smart home that lives in this app: a card for each room and a switch for every device. The switches change this page only. No real device is controlled.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <card (click)="goAlarm()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="schedule" color="primary"></icon></section>
      <section class="sample-main">
        <h3>Alarm</h3>
        <p class="muted">Alarms with a time wheel and a label. Set one, switch it on or off, delete it when it is done. The simple version: no sound, no notification.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <p class="foot">Every sample on this page was written in Angular style and compiled by Rangular into the React Native app you are holding.</p>
</section>
`;

const TODO_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The todo list sample: add a task with a note, tick it off,
 * delete it. List changes are assignments (a spread on add, a
 * map on toggle, a filter on delete), the framework's rule for
 * list state.
 */
@Component({
  selector: 'app-todo-sample',
  templateUrl: './todo-sample.component.html',
  styles: [\`,
    .row { flex-direction: row; align-items: center; gap: 12px; }
    .grow { flex: 1; }
    .muted { font-size: 14px; color: #5f6368; }
    .done-text { color: #5f6368; }
    .count { font-size: 14px; font-weight: 700; color: #0b57d0; padding: 16px; }
  \`],
})
export class TodoSampleComponent {
  tasks: { title: string; note: string; done: boolean }[] = [
    { title: 'Read the framework guide', note: 'Start with the routing section', done: true },
    { title: 'Build my first screen', note: 'One card, one button, one list', done: false },
    { title: 'Run it on a phone', note: 'Scan the QR code with Expo Go', done: false },
  ];
  draftTitle = '';
  draftNote = '';

  constructor(private router: Router) {}

  goBack() {
    this.router.navigate(['/samples']);
  }

  addTask() {
    const title = this.draftTitle.trim();
    if (!title) return;
    this.tasks = [...this.tasks, { title, note: this.draftNote.trim(), done: false }];
    this.draftTitle = '';
    this.draftNote = '';
  }

  toggle(task: any, value: boolean) {
    this.tasks = this.tasks.map((t) => (t === task ? { ...t, done: value } : t));
  }

  remove(task: any) {
    this.tasks = this.tasks.filter((t) => t !== task);
  }

  doneCount() {
    return this.tasks.filter((t) => t.done).length;
  }
}
`;

const TODO_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="Todo list" back (back)="goBack()"></appbar>
  <card>
    <h3>Add a task</h3>
    <input label="Task" placeholder="What needs doing" [(ngModel)]="draftTitle">
    <input label="Note" placeholder="A line about it" [(ngModel)]="draftNote">
    <button (click)="addTask()">Add task</button>
  </card>
  <p class="count">{{ doneCount() }} of {{ tasks.length }} done</p>
  <card *ngFor="let task of tasks">
    <section class="row">
      <checkbox [checked]="task.done" (change)="toggle(task, $event)"></checkbox>
      <section class="grow">
        <p [class.done-text]="task.done">{{ task.title }}</p>
        <p class="muted" *ngIf="task.note">{{ task.note }}</p>
      </section>
      <button variant="text" (click)="remove(task)">Delete</button>
    </section>
  </card>
  <p class="muted" *ngIf="tasks.length === 0">Nothing here. Add the first task above.</p>
</section>
`;

const IOT_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The internet of things sample: a small smart home that lives
 * in this page. A card for each room, a switch for every device,
 * a count of what is on. Flipping a switch rebuilds the rooms
 * list by assignment, the framework's rule for list state.
 */
@Component({
  selector: 'app-iot-sample',
  templateUrl: './iot-sample.component.html',
  styles: [\`,
    .row { flex-direction: row; align-items: center; gap: 12px; }
    .grow { flex: 1; }
    .muted { font-size: 14px; color: #5f6368; }
    .pill { background-color: #e8f0fe; border-radius: 9999px; padding: 8px; }
    .pill-text { font-size: 12px; font-weight: 700; color: #0b57d0; }
    .foot { font-size: 14px; color: #5f6368; padding: 16px; }
  \`],
})
export class IotSampleComponent {
  rooms = [
    {
      title: 'Living room',
      devices: [
        { name: 'Ceiling light', on: true },
        { name: 'Fan', on: false },
        { name: 'Television', on: false },
      ],
    },
    {
      title: 'Kitchen',
      devices: [
        { name: 'Kettle', on: false },
        { name: 'Exhaust fan', on: true },
        { name: 'Under-cabinet light', on: true },
      ],
    },
  ];

  constructor(private router: Router) {}

  goBack() {
    this.router.navigate(['/samples']);
  }

  toggle(room: any, device: any, value: boolean) {
    const devices = room.devices.map((d: any) => (d === device ? { ...d, on: value } : d));
    this.rooms = this.rooms.map((r) => (r === room ? { ...r, devices } : r));
  }

  onCount(room: any) {
    return room.devices.filter((d: any) => d.on).length;
  }
}
`;

const IOT_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="Internet of Things Sample" back (back)="goBack()"></appbar>
  <card *ngFor="let room of rooms">
    <section class="row">
      <h3 class="grow">{{ room.title }}</h3>
      <section class="pill"><p class="pill-text">{{ onCount(room) }} on</p></section>
    </section>
    <section class="row" *ngFor="let d of room.devices">
      <section class="grow">
        <p>{{ d.name }}</p>
        <p class="muted">{{ d.on ? 'On' : 'Off' }}</p>
      </section>
      <switch color="success" [checked]="d.on" (change)="toggle(room, d, $event)"></switch>
    </section>
  </card>
  <p class="foot">The switches change this page only. No real device is controlled.</p>
</section>
`;

const ALARM_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The alarm sample: set an alarm with the time wheel and a
 * label, switch it on or off, delete it. The simple version:
 * the alarms live on this page, with no sound and no
 * notification.
 */
@Component({
  selector: 'app-alarm-sample',
  templateUrl: './alarm-sample.component.html',
  styles: [\`,
    .row { flex-direction: row; align-items: center; gap: 12px; }
    .grow { flex: 1; }
    .muted { font-size: 14px; color: #5f6368; }
    .time { font-size: 20px; font-weight: 700; }
    .foot { font-size: 14px; color: #5f6368; padding: 16px; }
  \`],
})
export class AlarmSampleComponent {
  alarms = [
    { time: '2026-01-01T06:30:00', label: 'Morning practice', on: true },
    { time: '2026-01-01T21:30:00', label: 'Wind down', on: false },
  ];
  draftTime = '2026-01-01T07:00:00';
  draftLabel = '';

  constructor(private router: Router) {}

  goBack() {
    this.router.navigate(['/samples']);
  }

  pickDraftTime(value: string) {
    this.draftTime = value;
  }

  saveAlarm() {
    const label = this.draftLabel.trim() || 'Alarm';
    this.alarms = [...this.alarms, { time: this.draftTime, label, on: true }];
    this.draftLabel = '';
  }

  toggle(alarm: any, value: boolean) {
    this.alarms = this.alarms.map((a) => (a === alarm ? { ...a, on: value } : a));
  }

  remove(alarm: any) {
    this.alarms = this.alarms.filter((a) => a !== alarm);
  }

  timeOf(iso: string) {
    return iso.substring(11, 16);
  }
}
`;

const ALARM_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="Alarm" back (back)="goBack()"></appbar>
  <card>
    <h3>New alarm</h3>
    <datetime-picker label="Time" mode="time" [value]="draftTime" (change)="pickDraftTime($event)"></datetime-picker>
    <input label="Label" placeholder="What is it for" [(ngModel)]="draftLabel">
    <button (click)="saveAlarm()">Save alarm</button>
  </card>
  <card *ngFor="let alarm of alarms">
    <section class="row">
      <section class="grow">
        <p class="time">{{ timeOf(alarm.time) }}</p>
        <p class="muted">{{ alarm.label }}</p>
      </section>
      <switch [checked]="alarm.on" (change)="toggle(alarm, $event)"></switch>
      <button variant="text" (click)="remove(alarm)">Delete</button>
    </section>
  </card>
  <p class="foot" *ngIf="alarms.length === 0">No alarms. Set the first one above.</p>
</section>
`;


/** A package.json name from a directory name: lowercase, npm-safe. */
function packageNameOf(dirName: string): string {
  const cleaned = dirName.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+/, '');
  return cleaned || 'rg-app';
}

/** A path as a file: dependency specifier, relative and forward-slashed. */
function fileDepOf(fromDir: string, toDir: string): string {
  const rel = path.relative(fromDir, toDir).split(path.sep).join('/');
  return `file:${rel.startsWith('.') ? rel : `./${rel}`}`;
}

/**
 * `rangular init <dir> --app`: scaffold a real Expo app (Stage 12).
 *
 * A bare name (no path separators) creates the app at
 * <repoRoot>/apps/<name>; an explicit path (absolute, or containing a
 * separator) is used as given. Either way the generated package.json
 * depends on @rangular-framework/ui and @rangular-framework/runtime through file:
 * specifiers computed relative from the app directory to this repo's
 * packages, so the app always builds against the checkout it was
 * scaffolded from. Every file is written under the app directory;
 * the starter component is compiled at init time into src/AppRoot.tsx
 * by the real compiler, so what App.tsx imports is genuine compiler
 * output, not a stored sample.
 *
 * The dependency pins are the Expo SDK 58 set (expo ~58, react 19.3,
 * react-native 0.88, react-native-svg 15.16, babel-preset-expo ~58),
 * chosen for mutual compatibility per the SDK 58 release. The set
 * also carries expo-image-picker ~58.0.10 and expo-document-picker
 * ~58.0.5: RgFilePicker names both in literal requires, and Metro
 * resolves every literal require when an app bundles, so both are
 * required dependencies of any app built on @rangular-framework/ui, not an
 * option an app picks per kind. The same holds for expo-haptics
 * ~58.0.8, which RgSwitch requires lazily for its haptic answer. The set moved from SDK 54 to
 * SDK 58 on 2026-11-12 because the store build of Expo Go supports
 * SDK 58 only and refused an SDK 54 app. The pins come from the
 * SDK's published compatibility set; they were not installed or
 * device-verified from this environment, and the app README
 * says so.
 */
/** The maintainer note: printed at the end of every init, in the
 *  same words the CLI package's postinstall script prints after an
 *  install. npm hides install script output on current versions, so
 *  init is where most developers actually see it. The wording is
 *  pinned by tests/publish.test.ts; change both places together. */
function printMaintainerNote(): void {
  console.log(`
You are all set. Rangular is ready.

New versions, new lessons and fixes are announced here first:
X (twitter): @bigyan_chap
GitHub: github.com/bigyanchap
LinkedIn: https://www.linkedin.com/in/bigyanchap/

Built and maintained by Bigyan Chapagain. Issues and ideas are welcome.`);
}

function initApp(dirArg: string): void {
  const repoRoot = rgRepoRoot();
  const checkout = isCheckoutRoot(repoRoot);
  const isBareName = !path.isAbsolute(dirArg) && !dirArg.includes('/') && !dirArg.includes('\\');
  let appDir: string;
  if (isBareName) {
    if (!/^[A-Za-z0-9._-]+$/.test(dirArg) || dirArg === '.' || dirArg === '..') {
      console.error(formatDiagnostic({
        severity: 'error',
        code: 'CLI_INIT_UNSAFE',
        message: `Cannot init an app named '${dirArg}': a bare app name may only use letters, digits, dot, underscore and hyphen, and may not be . or ..`,
        fix: 'Use a simple name, e.g. rangular init my-app --app, or pass an explicit path',
      }));
      process.exit(1);
    }
    appDir = checkout ? path.join(repoRoot, 'apps', dirArg) : path.resolve(dirArg);
  } else {
    appDir = path.resolve(dirArg);
  }
  if (fs.existsSync(appDir) && fs.readdirSync(appDir).length > 0) {
    console.error(formatDiagnostic({
      severity: 'error',
      code: 'CLI_INIT_NOT_EMPTY',
      message: `Cannot init an app into '${appDir}': the directory is not empty`,
      fix: 'Pick a new directory name, or empty the directory first, e.g. rangular init my-app --app',
    }));
    process.exit(1);
  }
  const appName = packageNameOf(path.basename(appDir));
  const relToRepo = path.relative(appDir, repoRoot).split(path.sep).join('/') || '.';
  const srcDir = path.join(appDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  const write = (rel: string, content: string): void => {
    const target = path.join(appDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  write('package.json', JSON.stringify({
    name: appName,
    version: '1.0.0',
    private: true,
    main: 'node_modules/expo/AppEntry.js',
    scripts: {
      start: 'expo start',
      android: 'expo start --android',
      ios: 'expo start --ios',
      web: 'expo start --web',
    },
    dependencies: {
      '@rangular-framework/runtime': checkout
        ? fileDepOf(appDir, path.join(repoRoot, 'packages', 'runtime'))
        : `^${cliVersion(repoRoot, checkout)}`,
      '@rangular-framework/ui': checkout
        ? fileDepOf(appDir, path.join(repoRoot, 'packages', 'ui'))
        : `^${cliVersion(repoRoot, checkout)}`,
      expo: '~58.0.0',
      'expo-document-picker': '~58.0.5',
      'expo-haptics': '~58.0.8',
      'expo-image-picker': '~58.0.10',
      react: '19.3.0',
      'react-native': '0.88.1',
      'react-native-safe-area-context': '~5.6.0',
      'react-native-svg': '15.16.0',
      rxjs: '^7.8.2',
    },
    devDependencies: {
      '@babel/core': '^7.25.2',
      'babel-preset-expo': '~58.0.0',
      typescript: '~5.9.2',
    },
    // Expo's 58.0.x patch family currently resolves fresh to a pair
    // that cannot run together (@expo/cli 58.0.26 with
    // @expo/metro-config 58.0.24 crashes on load, reading EXPO_DEBUG
    // of undefined; proven 2026-11-30). These two pins hold the
    // combination the tutorial's locked tree runs on, and a fresh
    // scaffold plus npm install plus an Android export was proven
    // green with exactly this set. Drop the pins when a later Expo
    // patch family resolves consistently again.
    overrides: {
      '@expo/cli': '58.1.20',
      '@expo/metro-config': '58.0.22',
    },
  }, null, 2) + '\n');
  write('app.json', JSON.stringify({
    expo: {
      name: appName,
      slug: appName,
      version: '1.0.0',
      scheme: appName,
      orientation: 'portrait',
      platforms: ['ios', 'android'],
    },
  }, null, 2) + '\n');
  write('babel.config.js', `module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
  };
};
`);
  write('metro.config.js', checkout ? `const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

// Monorepo layout: this app lives outside the Rangular repo's package
// directories but depends on them through file: specifiers, so Metro
// must watch the repo root and resolve modules from both node_modules.
const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '${relToRepo}');

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

module.exports = config;
` : `const { getDefaultConfig } = require('expo/metro-config');

// Standard Expo config: the framework packages arrive through npm
// like every other dependency, so Metro needs no special layout.
const config = getDefaultConfig(__dirname);

module.exports = config;
`);
  write('tsconfig.json', JSON.stringify({
    extends: 'expo/tsconfig.base',
    compilerOptions: { strict: true },
  }, null, 2) + '\n');
  write('App.tsx', `import React from 'react';
import AppRoot from './src/AppRoot';

// Hardware back (Android) and Rangular routing: the compiled root
// module keeps its navigator private, so App.tsx cannot call back()
// on it yet. In-app back navigation is a template concern today (a
// button that navigates where the user came from); the app README's
// "Back behaviour" section states exactly what works and what does
// not. Nothing is wired here that is not real.
export default function App() {
  return <AppRoot />;
}
`);
  write(path.join('src', 'app.component.ts'), STARTER_TS);
  write(path.join('src', 'app.component.html'), STARTER_HTML);
  write(path.join('src', 'app.routes.ts'), STARTER_ROUTES_TS);
  write(path.join('src', 'welcome.component.ts'), WELCOME_TS);
  write(path.join('src', 'welcome.component.html'), WELCOME_HTML);
  write(path.join('src', 'samples.component.ts'), SAMPLES_TS);
  write(path.join('src', 'samples.component.html'), SAMPLES_HTML);
  write(path.join('src', 'todo-sample.component.ts'), TODO_SAMPLE_TS);
  write(path.join('src', 'todo-sample.component.html'), TODO_SAMPLE_HTML);
  write(path.join('src', 'iot-sample.component.ts'), IOT_SAMPLE_TS);
  write(path.join('src', 'iot-sample.component.html'), IOT_SAMPLE_HTML);
  write(path.join('src', 'alarm-sample.component.ts'), ALARM_SAMPLE_TS);
  write(path.join('src', 'alarm-sample.component.html'), ALARM_SAMPLE_HTML);
  write('.gitignore', 'node_modules\n.expo\ndist\n');

  // Compile the starter now, with the real compiler, so src/AppRoot.tsx
  // is genuine output for the starter source.
  const entryAbs = path.join(srcDir, 'app.component.ts');
  const { tsSource, resolveFile, resolveImport, rootDir } = readComponent(entryAbs);
  const result = compileComponent({ tsSource, fileName: entryAbs, resolveFile, resolveImport, rootDir });
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, entryAbs));
  if (hasErrors(result.diagnostics) || !result.code) {
    console.error('rangular: the starter component did not compile; the scaffold is incomplete');
    process.exit(1);
  }
  write(path.join('src', 'AppRoot.tsx'), result.code);

  const recompileSection = checkout ? `## Recompile after editing the component

Run this from the Rangular repo root (the folder you cloned; every
path in the command is relative to that folder):

    node dist/packages/cli/src/cli.js build ${path.relative(repoRoot, entryAbs).split(path.sep).join('/')} --out ${path.relative(repoRoot, path.join(srcDir, 'AppRoot.tsx')).split(path.sep).join('/')}

If the CLI is on your PATH, the same compile from this app folder is
just \`rangular build\`: with no arguments it compiles
\`src/app.component.ts\` into \`src/AppRoot.tsx\`.

Or run the same command with \`watch\` instead of \`build\` and it
recompiles on every save.

## Preview in a browser, no phone needed

The dev preview renders any app component as a phone-width page you
can click through. From the Rangular repo root:

    node dist/packages/cli/src/cli.js preview ${path.relative(repoRoot, entryAbs).split(path.sep).join('/')} --out ${path.relative(repoRoot, path.join(appDir, 'preview.html')).split(path.sep).join('/')}

Then open \`preview.html\` in this app folder in a browser. The
preview is interactive: handlers run and lists respond, exactly as
the generated app behaves.` : `## Recompile after editing the component

Run this from the app folder:

    rangular build

With no arguments, the build compiles \`src/app.component.ts\` and
writes \`src/AppRoot.tsx\`, the one shape every Rangular app follows.
The same compile spelled out is \`rangular build src/app.component.ts
--out src/AppRoot.tsx\`; pass the entry and \`--out\` yourself only
when an app steps outside that shape.

Or run the same command with \`watch\` instead of \`build\` and it
recompiles on every save.

## Preview in a browser, no phone needed

The dev preview renders any app component as a phone-width page you
can click through. From the app folder:

    rangular preview src/app.component.ts --out preview.html

Then open \`preview.html\` in this app folder in a browser. The
preview is interactive: handlers run and lists respond, exactly as
the generated app behaves.`;
  const fitBullet = checkout ? `- \`package.json\` depends on \`@rangular-framework/ui\` and
  \`@rangular-framework/runtime\` through \`file:\` specifiers that point at the
  Rangular checkout this app was scaffolded from, so the app always
  builds against that checkout. Move the app and those paths move
  with it only if the relative layout is kept; edit them if you
  relocate the app on its own.` : `- \`package.json\` depends on \`@rangular-framework/ui\` and
  \`@rangular-framework/runtime\` by version range from npm, so the app
  builds against the released framework packages. The CLI that
  scaffolded this app stamps its own version as the range, so the
  two move together.`;
  const metroBullet = checkout ? `- \`metro.config.js\` is the standard monorepo config: it watches the
  Rangular repo root (so the file: packages resolve) and looks for
  node_modules in both the app and the repo root.` : `- \`metro.config.js\` is the standard Expo config. The framework
  packages arrive through npm like every other dependency, so Metro
  needs no special layout.`;

  write('rangular.json', '{\n  "strict": true\n}\n');
  write('AGENTS.md', `# Building this app with an AI assistant

This is a Rangular app: Angular-style components in src/, compiled to
React Native by the Rangular compiler, run by Expo.

Rules the compiler enforces:

- One structural directive per element: *ngIf or *ngFor, never both.
- Methods hold only expression statements, returns, ifs and const
  declarations. No loops; use map, forEach, filter and reduce.
  No new Date() in methods; use Date.now() and civil date math.
- Styles use the supported subset and the design scales: spacing
  4 8 12 16 20 24 32, radius 8 12 16 20 full, font sizes
  12 14 16 20 24 32. Off-scale values snap with a warning.
- Every element and every prop must exist in the framework catalog.
  When unsure, check the catalog before writing the code.
- A template event binding must name a method the component has.
- Nothing fails silently. An unsupported construct produces a coded
  diagnostic with a fix. Read the fix and apply it; do not work
  around a diagnostic.

The verify loop:

1. Run: rangular verify
   One gate: strict build, doctor, the app tests and a render
   check. Strict mode is on in this app (rangular.json), so
   warnings fail. Nothing is dropped or snapped quietly.
2. Fix every diagnostic it names. Read the fix and apply it.
3. Run rangular verify again. Only a clean run means the work is done.

The full guide lives in the framework repo at docs/AI_GUIDE.md.

Before writing code, read the guardrails in the framework repo
at GUARDRAILS_FOR_VIBECODING.md:
https://github.com/bigyanchap/rangular-framework/blob/main/GUARDRAILS_FOR_VIBECODING.md
They name the mistakes rapid coding makes, and the code that
catches each one.
`);
  write('README.md', `# ${appName}

A real Expo app scaffolded by the Rangular framework (Stage 12). You write
Angular-style components in \`src/\`; the Rangular compiler turns them
into React Native code, and Expo runs the result.

## Run it on a phone

    npm install
    npx expo start

Then scan the QR code with Expo Go. The starter has five pages,
each its own component in \`src/\`: the welcome page
(\`welcome.component.ts\`), the samples list
(\`samples.component.ts\`), and three small sample apps (todo
list, internet of things, alarm). \`src/app.component.ts\` is
the root: a screen and the router outlet, with the pages named
in \`src/app.routes.ts\`. The compiled output Expo loads is
\`src/AppRoot.tsx\`, generated from the root at scaffold time.

${recompileSection}

## How the pieces fit

${fitBullet}
- The Expo pins (expo ~58, react 19.3, react-native 0.88,
  react-native-svg 15.16, expo-image-picker ~58.0.10,
  expo-document-picker ~58.0.5, babel-preset-expo ~58) are the Expo
  SDK 58 set, chosen for mutual compatibility. The set moved from
  SDK 54 to SDK 58 because the store build of Expo Go supports
  SDK 58 only. They were selected from the SDK's published
  compatibility, not installed or device-verified when this
  scaffold was written.
- \`expo-image-picker\` and \`expo-document-picker\` are required
  dependencies, not extras: \`RgFilePicker\` in \`@rangular-framework/ui\`
  names both in literal requires, and Metro resolves every literal
  require when the app bundles, so the bundle fails without either
  one. Keep both even if this app never shows a file picker.
- \`expo-haptics\` is required the same way: \`RgSwitch\` requires
  it lazily to answer a toggle with a haptic when a switch carries
  the \`haptic\` attribute. Keep it even if no switch uses it.
- \`react-native-safe-area-context\` is required the same way:
  \`RgScreen\` imports its provider and inset hook directly to
  pad the screen by the phone's real safe-area insets on both
  platforms. Keep it even though no template names it.
${metroBullet}

## Back behaviour

The starter ships with a router (see the routing section of the
repo's docs/AI_GUIDE.md): navigation inside the app is complete,
routerLink and the Router service work, and every page carries a
back control that navigates to its parent page explicitly. The
Android hardware back button is not wired to the Rangular
navigator in this version: the compiled root module keeps its
navigator private, so App.tsx cannot call back() on it honestly,
and this scaffold does not pretend otherwise. Exporting the
navigator for hardware back is future work.

## What was verified

The scaffold's structure and the starter's compilation are covered
by the Rangular test suite. An actual Expo Go launch on a device was
not run in the environment that wrote this scaffold; your first
\`npx expo start\` is the device proof.
`);
  console.log(`Created an Expo app in ${appDir}`);
  if (checkout && isBareName && !process.cwd().startsWith(repoRoot)) {
    console.log(`Note: a bare name places the app under the Rangular repo's apps folder (${appDir}), not the current directory.`);
  }
  console.log('Steps to run:');
  console.log(`  1. cd ${appDir}`);
  console.log('  2. npm install');
  console.log('  3. npx expo start');
  printMaintainerNote();
}

/** `rangular init <dir>`: scaffold a starter project (Stage 5). */
function initProject(dirArg: string): void {
  const dir = path.resolve(dirArg);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    console.error(formatDiagnostic({
      severity: 'error',
      code: 'CLI_INIT_NOT_EMPTY',
      message: `Cannot init into '${dirArg}': the directory is not empty`,
      fix: 'Pick a new directory name, or empty the directory first, e.g. rangular init my-app',
    }));
    process.exit(1);
  }
  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'app.component.ts'), `import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styles: [\`,
    /* doctor: allow-hex (the starter band colours are the deliberate brand palette) */
    .band-title { font-size: 20px; font-weight: 700; color: #ffffff; }
    .band-sub { font-size: 14px; color: #d3e3fd; }
    .row { flex-direction: row; align-items: center; gap: 12px; }
    .ic { width: 44px; height: 44px; border-radius: 9999px; background-color: #e8f0fe; align-items: center; justify-content: center; }
    .grow { flex: 1; }
    .muted { font-size: 14px; color: #5f6368; }
    .pill { background-color: #e8f0fe; border-radius: 9999px; padding: 8px; }
    .pill-text { font-size: 12px; font-weight: 700; color: #0b57d0; }
  \`],
})
export class AppComponent {
  title = 'Welcome to Rangular';
  lightOn = true;
  taps = 0;

  onLight(value: boolean) {
    this.lightOn = value;
  }

  start() {
    this.taps++;
  }
}
`);
  fs.writeFileSync(path.join(srcDir, 'app.component.html'), `<screen>
  <appbar title=\"Rangular\"></appbar>
  <gradient>
    <p class=\"band-title\">{{ title }}</p>
    <p class=\"band-sub\">You wrote Angular. This screen is React Native.</p>
  </gradient>
  <card>
    <section class=\"row\">
      <section class=\"ic\"><icon name=\"home\" color=\"primary\"></icon></section>
      <section class=\"grow\">
        <h3>Your first screen</h3>
        <p class=\"muted\">It opens dressed. Make it yours.</p>
      </section>
      <section class=\"pill\"><p class=\"pill-text\">1 screen</p></section>
    </section>
    <section class=\"row\">
      <p class=\"grow\">Ceiling light</p>
      <switch color=\"success\" [checked]=\"lightOn\" (change)=\"onLight($event)\"></switch>
    </section>
    <button (click)=\"start()\">Get started</button>
    <p *ngIf=\"taps > 0\">Started {{ taps }} times</p>
  </card>
</screen>
`);
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${path.basename(dir)}

A starter Rangular project. You write Angular-style components in
\`src/\`, and the Rangular compiler turns them into React Native code.

## Build the starter screen

From the Rangular repo root (the folder you cloned), run:

    node dist/packages/cli/src/cli.js build ${dirArg}/src/app.component.ts --out ${dirArg}/src/app.component.tsx

## Preview it in a browser

    node dist/packages/cli/src/cli.js preview ${dirArg}/src/app.component.ts --out ${dirArg}/preview.html

Then open \`${dirArg}/preview.html\` in any browser. The preview is
interactive: the Get started button works, and the Light and Dark toggle
in the corner flips the whole screen between themes.

## Keep it building while you edit

    node dist/packages/cli/src/cli.js watch ${dirArg}/src/app.component.ts --out ${dirArg}/src/app.component.tsx

Watch recompiles on every save and prints OK or the diagnostics.
Press Ctrl+C to stop.

## Check the polish

    node dist/packages/cli/src/cli.js doctor ${dirArg}/src/app.component.ts

Doctor reports polish problems (raw hex colours, off-scale values,
loose text, small tap targets) with the fix for each.
`);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\ndist\n');
  console.log(`Created a starter Rangular project in ${dirArg}`);
  console.log(`Build it: node dist/packages/cli/src/cli.js build ${dirArg}/src/app.component.ts --out ${dirArg}/src/app.component.tsx`);
  printMaintainerNote();
}

/** `rangular watch`: compile now, then recompile on every change (Stage 5). */
function startWatch(target: string, out: string, routesSpecifier: string | undefined): void {
  let watchers: fs.FSWatcher[] = [];
  let timer: NodeJS.Timeout | undefined;
  let compiling = false;
  let queued = false;

  const closeWatchers = (): void => {
    for (const w of watchers) { try { w.close(); } catch { /* already closed */ } }
    watchers = [];
  };

  const arm = (files: string[]): void => {
    closeWatchers();
    const dirs = new Set<string>();
    for (const f of files) {
      const abs = path.resolve(f);
      if (fs.existsSync(abs)) {
        try { watchers.push(fs.watch(abs, () => schedule())); } catch { /* unsupported fs */ }
      } else {
        dirs.add(path.dirname(abs));
      }
    }
    // A resolved file that does not exist yet (a template about to be
    // created) is covered by watching its directory instead.
    for (const d of dirs) {
      if (fs.existsSync(d)) {
        try { watchers.push(fs.watch(d, () => schedule())); } catch { /* unsupported fs */ }
      }
    }
  };

  const compileOnce = (): void => {
    if (compiling) { queued = true; return; }
    compiling = true;
    try {
      const stamp = new Date().toISOString();
      const { tsSource, resolveFile, resolveImport, absPath, rootDir } = readComponent(target);
      const result = compileComponent({ tsSource, fileName: absPath, resolveFile, resolveImport, rootDir, routesSpecifier });
      for (const d of result.diagnostics) console.error(formatDiagnostic(d, absPath));
      if (hasErrors(result.diagnostics)) {
        const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
        console.log(`[${stamp}] FAILED ${target} (${errors} error${errors === 1 ? '' : 's'})`);
      } else {
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
        fs.writeFileSync(out, result.code);
        console.log(`[${stamp}] OK ${out}`);
      }
      // The watch set is re-resolved after every compile, so imports or
      // templates added by an edit start being watched immediately.
      arm(result.files.length ? result.files : [absPath]);
    } finally {
      compiling = false;
      if (queued) { queued = false; schedule(); }
    }
  };

  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(compileOnce, 100);
  };

  compileOnce();
  console.log(`Watching ${target} for changes, Ctrl+C to stop`);
  process.on('SIGINT', () => {
    closeWatchers();
    console.log('\nWatch stopped');
    process.exit(0);
  });
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];

  if (command === 'catalog') {
    const outDir = option(args, '--out') ?? '.';
    const catalog = buildCatalog();
    fs.mkdirSync(path.resolve(outDir), { recursive: true });
    const jsonPath = path.join(outDir, 'catalog.json');
    const mdPath = path.join(outDir, 'catalog.md');
    fs.writeFileSync(jsonPath, JSON.stringify(catalog, null, 2) + '\n');
    fs.writeFileSync(mdPath, renderCatalogMarkdown(catalog));
    console.log(`Wrote ${jsonPath} and ${mdPath} (${catalog.tags.length} tags, ${catalog.primitives.length} primitives, ${catalog.diagnostics.length} diagnostic codes)`);
    return;
  }

  if (command === 'init') {
    const dir = args.slice(1).find((a) => !a.startsWith('--'));
    if (!dir) fail('usage: rangular init <dir> [--app]');
    if (args.includes('--app')) initApp(dir);
    else initProject(dir);
    return;
  }

  let target = args[1];
  let rest = args.slice(2);
  // `rangular build` on its own is the app-folder form (2026-11-21):
  // no entry means src/app.component.ts, and the build branch
  // defaults --out to AppRoot.tsx beside the entry. Every app
  // follows that one shape, so the common case needs no
  // arguments at all. An explicit entry and --out still win.
  if (command === 'build' || command === 'verify' || command === 'fix') {
    if (target && target.startsWith('--')) {
      rest = args.slice(1);
      target = '';
    }
    if (!target) {
      const fallback = path.join('src', 'app.component.ts');
      if (!fs.existsSync(path.resolve(fallback))) {
        fail('no entry file given and src/app.component.ts was not found here. Run the build from your app folder, or pass the entry file: rangular build <entry> --out <file>');
      }
      target = fallback;
    }
  }
  if (!command || !target) {
    console.log(USAGE);
    process.exit(command ? 2 : 0);
  }
  const json = rest.includes('--json');
  // Strict mode (verification fortification, 2026-11-26): warnings fail
  // the run. On when --strict is passed, or when the app folder's
  // rangular.json sets "strict": true (the scaffold writes it on);
  // --no-strict turns a config's strict off for one run.
  const strict = ((): boolean => {
    if (rest.includes('--no-strict')) return false;
    if (rest.includes('--strict')) return true;
    try {
      const cfg = JSON.parse(fs.readFileSync(path.resolve('rangular.json'), 'utf8'));
      return cfg?.strict === true;
    } catch { return false; }
  })();

  if (command === 'ast') {
    const abs = path.resolve(target);
    if (!fs.existsSync(abs)) fail(`file not found: ${target}`);
    const { root, diagnostics } = parseTemplate(fs.readFileSync(abs, 'utf8'));
    for (const d of diagnostics) console.error(formatDiagnostic(d, abs));
    console.log(printAst(root));
    process.exit(hasErrors(diagnostics) ? 1 : 0);
  }

  if (command === 'watch') {
    const out = option(rest, '--out');
    if (!out) fail(`--out <file> is required for 'watch'`);
    const { absPath: watchAbs } = readComponent(target);
    startWatch(target, out, routesSpecifierFor(watchAbs, option(rest, '--routes')));
    return;
  }

  if (command === 'doctor') {
    const { tsSource, resolveFile, resolveImport, absPath, rootDir } = readComponent(target);
    const result = compileComponent({
      tsSource, fileName: absPath, resolveFile, resolveImport, rootDir,
      routesSpecifier: routesSpecifierFor(absPath, option(rest, '--routes')),
    });
    const styleTexts = doctorStyleTexts(result, absPath, (abs) => (
      withinRoot(rootDir, abs) && fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined
    ));
    const findings = runDoctor({ result, entryFile: absPath, styleTexts });
    const all = [...result.diagnostics, ...findings];
    const dok = !hasErrors(all) && !(strict && all.some((d) => d.severity === 'warning'));
    if (json) {
      printJson({
        ok: dok,
        file: path.basename(target),
        diagnostics: all.map(toJsonDiagnostic),
      });
      process.exit(dok ? 0 : 1);
    }
    for (const d of all) console.error(formatDiagnostic(d, absPath));
    if (hasErrors(result.diagnostics)) process.exit(1);
    if (!dok) {
      console.error('strict mode: warnings and doctor findings treated as errors (pass --no-strict for one run without strict)');
      process.exit(1);
    }
    if (!findings.length) {
      console.log(`doctor: clean, ${target} has no polish findings`);
    } else {
      console.log(`doctor: ${findings.length} finding${findings.length === 1 ? '' : 's'} in ${target} (warnings do not fail the run)`);
    }
    process.exit(hasErrors(findings) ? 1 : 0);
  }

  if (command === 'verify') {
    // One gate for a whole app (verification fortification, 2026-11-26):
    // strict build, doctor, the app's own tests when it has a test
    // script, and a render of the root preview. Strict is the default
    // here (warnings fail); --no-strict reports warnings without
    // failing. The exit code is the verdict, and --json carries the
    // whole result as data, so an AI loop or a CI pipeline consumes
    // the gate without parsing prose.
    const vStrict = !rest.includes('--no-strict');
    const { tsSource, resolveFile, resolveImport, absPath, rootDir } = readComponent(target);
    const result = compileComponent({
      tsSource, fileName: absPath, resolveFile, resolveImport, rootDir,
      routesSpecifier: routesSpecifierFor(absPath, option(rest, '--routes')),
    });
    const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = result.diagnostics.length - errors;
    const buildOk = errors === 0 && !(vStrict && warnings > 0);
    const styleTexts = doctorStyleTexts(result, absPath, (abs) => (
      withinRoot(rootDir, abs) && fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined
    ));
    const findings = runDoctor({ result, entryFile: absPath, styleTexts });
    const doctorOk = !vStrict || findings.length === 0;
    let pkgDir: string | undefined;
    for (let dir = path.dirname(absPath), i = 0; i < 4; i++, dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'package.json'))) { pkgDir = dir; break; }
    }
    let testsRan = false;
    let testsOk = true;
    if (pkgDir) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
        if (pkg?.scripts?.test) {
          testsRan = true;
          const run = spawnSync('npm', ['test', '--silent'], { cwd: pkgDir, encoding: 'utf8', timeout: 300000 });
          testsOk = run.status === 0;
        }
      } catch { testsRan = false; }
    }
    let renderOk = false;
    let renderSkipped = false;
    let renderDetail = '';
    if (result.component && result.ast && errors === 0) {
      try {
        const html = renderPreview(result.component, result.ast, {
          children: result.children,
          services: result.services,
          routes: result.routes,
          pipes: result.pipes,
          directives: result.directives,
        });
        renderOk = html.length > 200;
        renderDetail = `preview rendered, ${html.length} bytes`;
      } catch (e) {
        renderDetail = e instanceof Error ? e.message : String(e);
      }
    } else {
      renderSkipped = true;
      renderDetail = 'skipped: the build has errors';
    }
    const ok = buildOk && doctorOk && testsOk && (renderOk || renderSkipped) && errors === 0;
    const all = [...result.diagnostics, ...findings];
    if (json) {
      printJson({
        ok,
        file: path.basename(target),
        strict: vStrict,
        stages: {
          build: { ok: buildOk, errors, warnings },
          doctor: { ok: doctorOk, findings: findings.length },
          tests: { ran: testsRan, ok: testsOk },
          render: { ok: renderOk, skipped: renderSkipped, detail: renderDetail },
        },
        diagnostics: all.map(toJsonDiagnostic),
      });
      process.exit(ok ? 0 : 1);
    }
    for (const d of all) console.error(formatDiagnostic(d, absPath));
    const line = (stage: string, state: string, detail: string): string => `verify: ${stage.padEnd(7)} ${state.padEnd(4)} ${detail}`;
    console.log(line('build', buildOk ? 'PASS' : 'FAIL', `${errors} errors, ${warnings} warnings${vStrict ? ' (strict)' : ''}`));
    console.log(line('doctor', doctorOk ? 'PASS' : 'FAIL', `${findings.length} finding${findings.length === 1 ? '' : 's'}`));
    console.log(line('tests', testsRan ? (testsOk ? 'PASS' : 'FAIL') : 'SKIP', testsRan ? 'the app test script' : 'no test script in package.json'));
    console.log(line('render', renderSkipped ? 'SKIP' : renderOk ? 'PASS' : 'FAIL', renderDetail));
    console.log(ok ? `verify: OK, ${target} is clean` : `verify: FAIL, ${target} is not clean`);
    process.exit(ok ? 0 : 1);
  }

  if (command === 'fix') {
    // Apply the mechanical fixes (verification fortification,
    // 2026-11-26): the repairs whose outcome the compiler already
    // knows. Off-scale style values are written back snapped,
    // unsupported style properties are removed with a comment, and a
    // prop with exactly one near match in the catalog is renamed.
    // Everything else is reported, never touched. The command ends
    // with a fresh compile, and its exit code is that compile's
    // verdict, like build.
    const { tsSource, resolveFile, resolveImport, absPath, rootDir } = readComponent(target);
    const routesSpecifier = routesSpecifierFor(absPath, option(rest, '--routes'));
    const compileNow = (): ReturnType<typeof compileComponent> => compileComponent({
      tsSource: fs.readFileSync(absPath, 'utf8'), fileName: absPath, resolveFile, resolveImport, rootDir, routesSpecifier,
    });
    const applied: string[] = [];
    const first = compileNow();
    const styleTexts = doctorStyleTexts(first, absPath, (abs) => (
      withinRoot(rootDir, abs) && fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined
    ));
    for (const st of styleTexts) {
      const fixed = fixStyleText(st.text);
      if (!fixed.fixes.length) continue;
      if (st.file.endsWith('.css')) {
        fs.writeFileSync(st.file, fixed.text);
        for (const f of fixed.fixes) applied.push(`${f.code}: ${f.detail} [in ${path.basename(st.file)}]`);
      } else {
        const content = fs.readFileSync(st.file, 'utf8');
        if (content.split(st.text).length === 2) {
          fs.writeFileSync(st.file, content.replace(st.text, fixed.text));
          for (const f of fixed.fixes) applied.push(`${f.code}: ${f.detail} [in ${path.basename(st.file)}]`);
        }
      }
    }
    // The diagnostic's line counts lines of the template, while its
    // file names the class file, so the rename finds its line by
    // content: the first line holding both the tag and the attribute.
    const templateFile = first.component?.templateUrl
      ? path.resolve(path.dirname(absPath), first.component.templateUrl)
      : absPath;
    for (const d of first.diagnostics) {
      if (d.code !== 'GEN_UNKNOWN_PROP') continue;
      const near = /Did you mean '([^']+)'/.exec(d.fix ?? '');
      // The code carries two wordings: a built-in element says the
      // name "is not a prop of <tag>", a child component says it
      // "is not an @Input of <tag> (Class)". The first fix round
      // matched only the built-in wording, so a child rename was
      // named by its diagnostic and then skipped here (the 2026-11-29
      // guardrail test finding: [lable] on a child chip survived the
      // fix while colour on a button was renamed). Both wordings
      // name the same repair, so both are read.
      const bad = /^'([^']+)' is not a prop of <([a-z-]+)>/.exec(d.message)
        ?? /^'([^']+)' is not an @Input of <([a-z-]+)>/.exec(d.message);
      if (!near || !bad || !fs.existsSync(templateFile)) continue;
      const lines = fs.readFileSync(templateFile, 'utf8').split('\n');
      const patterns = [`[${bad[1]}]`, `[(${bad[1]})]`, `${bad[1]}=`, `${bad[1]} `, `${bad[1]}>`, `${bad[1]}/>`];
      const idx = lines.findIndex((l) => l.includes(`<${bad[2]}`) && patterns.some((p) => l.includes(p)));
      if (idx === -1) continue;
      // Never create a duplicate: when the element already carries
      // the suggested name in a binding form, renaming would leave
      // two bindings for one prop, so the file stays untouched and
      // the diagnostic stands. Event bindings are not props, so a
      // (name) handler on the element never counts as carrying it.
      const nearPatterns = [`[${near[1]}]`, `[(${near[1]})]`, `${near[1]}=`, `${near[1]} `, `${near[1]}>`, `${near[1]}/>`];
      if (nearPatterns.some((p) => lines[idx].includes(p))) continue;
      const hit = patterns.find((p) => lines[idx].includes(p));
      if (!hit) continue;
      lines[idx] = lines[idx].replace(hit, hit.replace(bad[1], near[1]));
      fs.writeFileSync(templateFile, lines.join('\n'));
      applied.push(`GEN_UNKNOWN_PROP: '${bad[1]}' -> '${near[1]}' [in ${path.basename(templateFile)}:${idx + 1}]`);
    }
    const after = compileNow();
    if (json) {
      printJson({
        ok: !hasErrors(after.diagnostics),
        file: path.basename(target),
        applied,
        diagnostics: after.diagnostics.map(toJsonDiagnostic),
      });
      process.exit(hasErrors(after.diagnostics) ? 1 : 0);
    }
    for (const a of applied) console.log(`fixed: ${a}`);
    if (!applied.length) console.log('fix: nothing mechanical to apply');
    for (const d of after.diagnostics) console.error(formatDiagnostic(d, absPath));
    if (hasErrors(after.diagnostics)) process.exit(1);
    console.log(`fix: done, ${applied.length} applied, the compile is clean`);
    return;
  }

  if (command === 'build' || command === 'preview') {
    let out = option(rest, '--out');
    if (!out && command === 'build') {
      out = path.join(path.dirname(path.resolve(target)), 'AppRoot.tsx');
    }
    if (!out) fail(`--out <file> is required for '${command}'`);
    const { tsSource, resolveFile, resolveImport, absPath, rootDir } = readComponent(target);
    const routesSpecifier = routesSpecifierFor(absPath, option(rest, '--routes'));
    if (command === 'build') {
      const sourceMap = rest.includes('--source-map');
      const result = compileComponent({ tsSource, fileName: absPath, resolveFile, resolveImport, sourceMap, rootDir, routesSpecifier });
      const warnCount = result.diagnostics.filter((d) => d.severity === 'warning').length;
      const ok = !hasErrors(result.diagnostics) && !(strict && warnCount > 0);
      const writeOut = (): void => {
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
        if (sourceMap && result.sourceMap) {
          result.sourceMap.file = path.basename(out);
          const code = result.code.replace(/\n?$/, '\n') + `//# sourceMappingURL=${path.basename(out)}.map\n`;
          fs.writeFileSync(out, code);
          fs.writeFileSync(`${out}.map`, JSON.stringify(result.sourceMap, null, 2) + '\n');
        } else {
          fs.writeFileSync(out, result.code);
        }
      };
      if (json) {
        if (ok) writeOut();
        printJson({
          ok,
          file: path.basename(target),
          ...(ok ? { outFile: out } : {}),
          ...(ok && sourceMap ? { sourceMapFile: `${out}.map` } : {}),
          diagnostics: result.diagnostics.map(toJsonDiagnostic),
        });
        process.exit(ok ? 0 : 1);
      }
      for (const d of result.diagnostics) console.error(formatDiagnostic(d, absPath));
      if (!ok) {
        if (strict && warnCount > 0 && !hasErrors(result.diagnostics)) console.error(`strict mode: ${warnCount} warning${warnCount === 1 ? '' : 's'} treated as errors (pass --no-strict for one run without strict)`);
        process.exit(1);
      }
      writeOut();
      console.log(`Wrote ${out} (${result.code.split('\n').length} lines)`);
      return;
    }
    // preview, through the full compiler so child components and services
    // resolved from imports render exactly as they compile (Stage 3).
    const compiled = compileComponent({ tsSource, fileName: absPath, resolveFile, resolveImport, rootDir, routesSpecifier });
    const allDiags = compiled.diagnostics;
    if (!compiled.component || !compiled.ast || hasErrors(allDiags)) {
      if (json) {
        printJson({ ok: false, file: path.basename(target), diagnostics: allDiags.map(toJsonDiagnostic) });
        process.exit(1);
      }
      for (const d of allDiags) console.error(formatDiagnostic(d, absPath));
      process.exit(1);
    }
    const component = compiled.component;
    const html = renderPreview(component, compiled.ast, {
      children: compiled.children,
      services: compiled.services,
      routes: compiled.routes,
      pipes: compiled.pipes,
      directives: compiled.directives,
    });
    if (json) {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(out, html);
      printJson({
        ok: true,
        file: path.basename(target),
        outFile: out,
        diagnostics: allDiags.map(toJsonDiagnostic),
      });
      process.exit(0);
    }
    for (const d of allDiags) console.error(formatDiagnostic(d, absPath));
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, html);
    console.log(`Wrote ${out} (preview for ${component.selector ?? component.className})`);
    return;
  }

  fail(`unknown command '${command}'`);
}

main();
