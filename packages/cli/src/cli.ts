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
 *   rangular --version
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
import { alignApp, streamingRunner } from './align';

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
  '  rangular --version',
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

/**
 * A file the CLI package ships beside its code (packages/cli/assets
 * in the checkout, <package>/assets in the published tarball: the
 * Cabin Medium font and its license, copied into every scaffolded
 * app). Both layouts are tried, checkout first from this file's
 * compiled home in dist/packages/cli/src, published from
 * dist/cli/src inside the package.
 */
function cliAssetPath(name: string): string | undefined {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'assets', name),
    path.resolve(__dirname, '..', '..', '..', '..', 'packages', 'cli', 'assets', name),
    path.resolve(__dirname, '..', '..', 'assets', name),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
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
 * is a <gradient> carrying its own stops (from, via, to) with
 * bleed, so its fill covers the whole screen behind the page,
 * and the stops sit close in hue so the wash changes gradually.
 * A plain white panel floats on the wash, content sized and
 * hugging its stack (the screen's own content padding is the
 * frame at the sides). The panel carries extra margin at the
 * top and the bottom: the screen content already pads 12 at
 * the top and 24 at the bottom beyond the safe area insets,
 * so the panel's 16 and 8 bring the card's clearance from the
 * safe area to 28 above and 32 below, clear of the notch and
 * of the Android navigation and gesture area. The whole stack
 * sits centred in the panel: the brand mark, large, a spaced
 * capitals eyebrow, then the brand name alone in Cabin Medium
 * (the font bundled with the app, loaded by App.tsx), painted
 * by the maroon gradient text stops. Under the tagline a thin
 * gradient rule divides the pitch from the three positioning
 * lines, each line carrying its own colour, because text on a
 * gradient reads as on-primary unless a style says otherwise.
 */
@Component({
  selector: 'app-welcome',
  templateUrl: './welcome.component.html',
  styles: [\`,
    /* doctor: allow-hex (the dawn wash, the panel ink and the divider stops are the deliberate brand palette) */
    .panel { background-color: #ffffff; border-radius: 20px; margin-top: 16px; margin-bottom: 8px; padding: 32px; gap: 16px; }
    .logo-row { align-items: center; }
    .eyebrow { font-size: 14px; font-weight: 600; color: #707a88; letter-spacing: 5px; text-align: center; }
    .brand { font-family: Cabin-Medium; font-size: 32px; font-weight: 500; text-align: center; }
    .tag { font-size: 24px; font-weight: 600; color: #14161a; line-height: 32px; text-align: center; }
    .divider-row { align-items: center; margin-top: 8px; margin-bottom: 8px; }
    .divider { width: 66px; height: 4px; border-radius: 9999px; padding: 0px; }
    .line { font-size: 16px; line-height: 24px; color: #4d5766; text-align: center; }
  \`],
})
export class WelcomeComponent {}
`;

const WELCOME_HTML = `<section>
  <gradient bleed from="#f7cde9" via="#d9dcf9" to="#bdeefb">
    <section class="panel">
      <section class="logo-row"><icon name="logo" size="94"></icon></section>
      <p class="eyebrow">WELCOME TO</p>
      <h1 class="brand" text-gradient from="#a52a3a" via="#c0272d" to="#7e1220">Rangular</h1>
      <p class="tag">Write Angular,</p>
      <p class="tag">Ship React Native.</p>
      <section class="divider-row"><gradient class="divider" from="#a78bfa" via="#8498fa" to="#60a5fa"></gradient></section>
      <p class="line">The first framework built for vibe coding, for iOS and Android apps.</p>
      <p class="line">Built for AI-driven software factories with rigorous verification at every step.</p>
      <p class="line">Structured like Angular. Compiled light like React Native.</p>
      <button routerLink="/samples">Explore Examples →</button>
    </section>
  </gradient>
</section>
`;

const SAMPLES_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The samples list: three small, complete apps, each on its own
 * page with its own component, template and styles. Tapping a
 * card routes to the sample.
 */
@Component({
  selector: 'app-samples',
  templateUrl: './samples.component.html',
  styles: [\`,
    /* doctor: allow-hex (the sample tints are the deliberate brand palette) */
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
  <card (click)="goTodo()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="check" color="primary"></icon></section>
      <section class="sample-main">
        <h3>To do list</h3>
        <p class="muted">A task list with priorities, descriptions and deadlines. Add from the plus at the top, edit or delete from the three dots on a card, and tick tasks off as you go. Your tasks stay on this device.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <card (click)="goIot()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="home" color="primary"></icon></section>
      <section class="sample-main">
        <h3>Internet of Things Sample</h3>
        <p class="muted">A small smart home that lives in this app: a card for each room, a switch for every device, some devices on a timer, and a short history of what changed. The switches change this page only. No real device is controlled.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <card (click)="goAlarm()">
    <section class="sample-row">
      <section class="sample-ic"><icon name="schedule" color="primary"></icon></section>
      <section class="sample-main">
        <h3>Alarm</h3>
        <p class="muted">One alarm with a time wheel, repeat days and a title. Edit the draft, then save: the scheduling starts at the save. It rings on its page while the app is open, with vibration.</p>
      </section>
      <section class="sample-chev"><icon name="chevron-right" color="primary"></icon></section>
    </section>
  </card>
  <p class="foot">Every sample on this page was written in Angular style and compiled by Rangular into the React Native app you are holding.</p>
</section>
`;

const TODO_SERVICE_TS = `import { Injectable } from '@angular/core';
import AsyncStorage from '@react-native-async-storage/async-storage';


/**
 * The Todo sample's store: the task list, kept on this
 * device. A task has a title, a priority (0 low, 1 medium,
 * 2 high), a done flag, an optional description and an
 * optional deadline (an ISO date, empty when the task has
 * none). First run seeds three example tasks so the page
 * shows its colours at once; after that, the list is
 * entirely the reader's own. Lists saved before the
 * description and deadline arrived load with both empty.
 * Every change is a fresh array assignment, which is what
 * re-renders the page.
 */
@Injectable({ providedIn: 'root' })
export class TodoService {
  storageKey = 'starter.todos.v1';
  monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  items: any[] = [];
  loaded = false;
  waiters: any[] = [];
  seq = 0;

  constructor() {
    AsyncStorage.getItem(this.storageKey).then((raw) => {
      if (raw) {
        this.items = JSON.parse(raw).map((t: any) => ({ id: t.id, text: t.text, prio: t.prio, done: t.done, desc: t.desc ? t.desc : '', due: t.due ? t.due : '' }));
      } else {
        this.items = [
          { id: 1, text: 'Design the new landing page', prio: 2, done: false, desc: 'Pricing and the signup section, in the new brand colours.', due: this.keyPlus(2) + 'T00:00:00' },
          { id: 2, text: 'Review the open pull requests', prio: 1, done: false, desc: 'Start with the two oldest ones.', due: '' },
          { id: 3, text: 'Book flights for the team offsite', prio: 0, done: true, desc: '', due: this.keyPlus(-3) + 'T00:00:00' },
        ];
        this.persist();
      }
      this.loaded = true;
      this.waiters.forEach((cb) => cb());
      this.waiters = [];
    }, () => {
      this.loaded = true;
      this.waiters.forEach((cb) => cb());
      this.waiters = [];
    });
  }

  whenLoaded(cb: () => void) {
    if (this.loaded) cb();
    else this.waiters = this.waiters.concat([cb]);
  }

  persist() {
    AsyncStorage.setItem(this.storageKey, JSON.stringify(this.items)).then(() => {}, () => {});
  }

  add(text: string, prio: number, desc: string, due: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.seq = (this.seq + 1) % 10;
    const id = Date.now() * 10 + this.seq;
    this.items = this.items.concat([{ id, text: trimmed, prio, done: false, desc: desc.trim(), due }]);
    this.persist();
  }

  update(id: number, text: string, prio: number, desc: string, due: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.items = this.items.map((t) => (t.id === id ? { id: t.id, text: trimmed, prio, done: t.done, desc: desc.trim(), due } : t));
    this.persist();
  }

  toggle(id: number) {
    this.items = this.items.map((t) => (t.id === id ? { id: t.id, text: t.text, prio: t.prio, done: !t.done, desc: t.desc, due: t.due } : t));
    this.persist();
  }

  pad2(n: number) {
    return n < 10 ? '0' + n : String(n);
  }

  /** The civil date key (YYYY-MM-DD) some days from today: 0 is today, 2 is the day after tomorrow, -3 is three days ago. Worked out from the day count since the epoch. */
  keyPlus(days: number) {
    const z = Math.floor(Date.now() / 86400000) + days + 719468;
    const era = Math.floor(z / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const y = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const m = mp + (mp < 10 ? 3 : -9);
    const year = m <= 2 ? y + 1 : y;
    return year + '-' + this.pad2(m) + '-' + this.pad2(d);
  }

  todayIso() {
    return this.keyPlus(0) + 'T00:00:00';
  }

  /** How a deadline reads on a task card: Due today, Due tomorrow, Due 25 Nov, or Overdue once the day has passed on a task still open. A finished task never reads overdue. */
  dueInfo(due: string, done: boolean) {
    if (!due) return { text: '', overdue: false };
    const key = due.slice(0, 10);
    const label = Number(key.slice(8, 10)) + ' ' + this.monthNames[Number(key.slice(5, 7)) - 1];
    if (key === this.keyPlus(0)) return { text: 'Due today', overdue: false };
    if (key === this.keyPlus(1)) return { text: 'Due tomorrow', overdue: false };
    if (key < this.keyPlus(0)) {
      if (done) return { text: 'Due ' + label, overdue: false };
      return { text: 'Overdue · ' + label, overdue: true };
    }
    return { text: 'Due ' + label, overdue: false };
  }

  remove(id: number) {
    this.items = this.items.filter((t) => t.id !== id);
    this.persist();
  }
}
`;

const TODO_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { TodoService } from './todo.service';

/**
 * Sample: a todo list. Every task is its own card with a
 * priority dot, a big check target and its priority named;
 * a done check is green, and the filter and priority chips
 * are blue. A task may carry a short description under its
 * title and a deadline beside its priority, which reads
 * Overdue in red while the task is still open. The plus at
 * the top right opens the add form as a bottom sheet; the
 * sheet's Deadline switch reveals a date picker for the
 * task's due day. New tasks land at the end of the list, so
 * an added task is seen at once. Three dots at the right of
 * a card open its menu: Edit reopens the same sheet with
 * the task filled in, and Delete asks first, in a dialog
 * that names the task, before anything is removed. The
 * list lives in TodoService on this device.
 */
@Component({
  selector: 'app-todo-sample',
  templateUrl: './todo-sample.component.html',
  styles: [\`,
    .chips-row { flex-direction: row; gap: 8px; }
    .chip { border-width: 1px; border-color: #0b57d0; border-radius: 9999px; padding: 8px; }
    .chip-on { background-color: #0b57d0; }
    .chip-text { font-size: 12px; font-weight: 700; color: #0b57d0; }
    .chip-text-on { color: #ffffff; }
    .task-card { flex-direction: row; align-items: center; gap: 8px; padding: 12px; }
    .check-hit { width: 44px; height: 44px; align-items: center; justify-content: center; }
    .check { width: 34px; height: 34px; border-radius: 8px; border-width: 2px; border-color: #34a853; align-items: center; justify-content: center; }
    .check-done { background-color: #34a853; }
    .task-main { flex: 1; gap: 4px; }
    .task-text { font-size: 16px; }
    .task-done { color: #5f6368; opacity: 0.65; }
    .meta-row { flex-direction: row; align-items: center; gap: 4px; }
    .dot { width: 12px; height: 12px; border-radius: 9999px; }
    .p-high { background-color: #b3261e; }
    .p-med { background-color: #f9ab00; }
    .p-low { background-color: #34a853; }
    .prio-text { font-size: 12px; color: #5f6368; }
    .prio-pill { flex-direction: row; align-items: center; gap: 4px; padding: 4px; border-radius: 9999px; }
    .pp-high { background-color: #fdecea; }
    .pp-med { background-color: #fef7e0; }
    .pp-low { background-color: #e6f4ea; }
    .task-desc { font-size: 14px; color: #5f6368; }
    .due-text { font-size: 12px; color: #5f6368; }
    .due-over { color: #b3261e; font-weight: 700; }
    .due-row { flex-direction: row; align-items: center; gap: 12px; }
    .due-ic { width: 32px; height: 32px; border-radius: 9999px; background-color: #e8f0fe; align-items: center; justify-content: center; }
    .due-label { flex: 1; font-size: 14px; font-weight: 700; }
    .more-hit { width: 44px; height: 44px; align-items: center; justify-content: center; }
    .sheet-wrap { gap: 12px; padding-bottom: 24px; }
  \`],
})
export class TodoSampleComponent {
  draft = '';
  draftDesc = '';
  draftDueOn = false;
  draftDue = '';
  draftPrio = 1;
  filter = 'all';
  addOpen = false;
  editingId = 0;
  menuOpen = false;
  menuTarget: any = null;
  deleteTarget: any = null;
  deleteText = '';
  rows: any[] = [];
  leftCount = 0;
  doneCount = 0;
  totalCount = 0;

  constructor(
    public todos: TodoService,
    private router: Router,
  ) {}

  ngOnInit() {
    this.todos.whenLoaded(() => this.refresh('all'));
  }

  rowOf(t: any) {
    const info = this.todos.dueInfo(t.due, t.done);
    return { id: t.id, text: t.text, prio: t.prio, done: t.done, desc: t.desc, due: t.due, dueText: info.text, overdue: info.overdue };
  }

  refresh(f: string) {
    const all = this.todos.items;
    this.totalCount = all.length;
    this.doneCount = all.filter((t) => t.done).length;
    this.leftCount = this.totalCount - this.doneCount;
    if (f === 'active') this.rows = all.filter((t) => !t.done).map((t) => this.rowOf(t));
    else if (f === 'done') this.rows = all.filter((t) => t.done).map((t) => this.rowOf(t));
    else this.rows = all.map((t) => this.rowOf(t));
  }

  pickFilter(f: string) {
    this.filter = f;
    this.refresh(f);
  }

  setPrio(p: number) {
    this.draftPrio = p;
  }

  openAdd() {
    this.editingId = 0;
    this.draft = '';
    this.draftDesc = '';
    this.draftPrio = 1;
    this.draftDueOn = false;
    this.draftDue = this.todos.todayIso();
    this.addOpen = true;
  }

  openMenu(t: any) {
    this.menuTarget = t;
    this.menuOpen = true;
  }

  closeMenu() {
    this.menuOpen = false;
  }

  startEdit() {
    const t = this.menuTarget;
    this.menuOpen = false;
    if (!t) return;
    this.editingId = t.id;
    this.draft = t.text;
    this.draftDesc = t.desc;
    this.draftPrio = t.prio;
    this.draftDueOn = t.due !== '';
    this.draftDue = t.due !== '' ? t.due : this.todos.todayIso();
    this.addOpen = true;
  }

  askDelete() {
    const t = this.menuTarget;
    this.menuOpen = false;
    if (!t) return;
    this.deleteTarget = t;
    this.deleteText = 'This deletes ' + t.text + ' for good. There is no undo.';
  }

  cancelDelete() {
    this.deleteTarget = null;
  }

  confirmDelete() {
    if (this.deleteTarget) this.todos.remove(this.deleteTarget.id);
    this.deleteTarget = null;
    this.refresh(this.filter);
  }

  setDueOn(v: boolean) {
    this.draftDueOn = v;
  }

  setDue(iso: string) {
    this.draftDue = iso;
  }

  closeAdd() {
    this.addOpen = false;
  }

  save() {
    if (!this.draft.trim()) return;
    const f = this.filter === 'done' ? 'all' : this.filter;
    if (this.editingId > 0) this.todos.update(this.editingId, this.draft, this.draftPrio, this.draftDesc, this.draftDueOn ? this.draftDue : '');
    else this.todos.add(this.draft, this.draftPrio, this.draftDesc, this.draftDueOn ? this.draftDue : '');
    this.draft = '';
    this.draftDesc = '';
    this.draftDueOn = false;
    this.editingId = 0;
    this.filter = f;
    this.addOpen = false;
    this.refresh(f);
  }

  toggle(t: any) {
    this.todos.toggle(t.id);
    this.refresh(this.filter);
  }

  goBack() {
    this.router.navigate(['/samples']);
  }
}
`;

const TODO_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="To do list" back (back)="goBack()" actionIcon="plus" (action)="openAdd()"></appbar>
  <section class="chips-row">
    <section class="chip" [class.chip-on]="filter === 'all'" (click)="pickFilter('all')">
      <p class="chip-text" [class.chip-text-on]="filter === 'all'">All · {{ totalCount }}</p>
    </section>
    <section class="chip" [class.chip-on]="filter === 'active'" (click)="pickFilter('active')">
      <p class="chip-text" [class.chip-text-on]="filter === 'active'">Active · {{ leftCount }}</p>
    </section>
    <section class="chip" [class.chip-on]="filter === 'done'" (click)="pickFilter('done')">
      <p class="chip-text" [class.chip-text-on]="filter === 'done'">Done · {{ doneCount }}</p>
    </section>
  </section>
  <p *ngIf="rows.length === 0">Nothing in this view. Switch the filter, or add a task below.</p>
  <card *ngFor="let t of rows" class="task-card">
    <section class="check-hit" (click)="toggle(t)">
      <section class="check" [class.check-done]="t.done">
        <icon *ngIf="t.done" name="check" color="onPrimary"></icon>
      </section>
    </section>
    <section class="task-main">
      <p class="task-text" [class.task-done]="t.done">{{ t.text }}</p>
      <p *ngIf="t.desc" class="task-desc" [class.task-done]="t.done">{{ t.desc }}</p>
      <section class="meta-row">
        <section class="prio-pill" [class.pp-high]="t.prio === 2" [class.pp-med]="t.prio === 1" [class.pp-low]="t.prio === 0">
          <section class="dot" [class.p-high]="t.prio === 2" [class.p-med]="t.prio === 1" [class.p-low]="t.prio === 0"></section>
          <p class="prio-text">{{ t.prio === 2 ? 'High priority' : t.prio === 1 ? 'Medium priority' : 'Low priority' }}</p>
        </section>
        <p *ngIf="t.dueText" class="due-text" [class.due-over]="t.overdue">{{ t.dueText }}</p>
      </section>
    </section>
    <section class="more-hit" (click)="openMenu(t)">
      <icon name="more-vert" color="textMuted"></icon>
    </section>
  </card>
  <sheet [open]="addOpen" (close)="closeAdd()">
    <section class="sheet-wrap">
      <h3>{{ editingId > 0 ? 'Edit task' : 'Add a task' }}</h3>
      <input label="Task" placeholder="What needs doing?" [(ngModel)]="draft">
      <input label="Description" placeholder="A few details (optional)" [(ngModel)]="draftDesc">
      <section class="due-row">
        <section class="due-ic"><icon name="calendar" color="primary"></icon></section>
        <p class="due-label">Deadline</p>
        <switch color="success" [checked]="draftDueOn" (change)="setDueOn($event)"></switch>
      </section>
      <datetime-picker *ngIf="draftDueOn" label="Due date" mode="date" [value]="draftDue" (change)="setDue($event)"></datetime-picker>
      <section class="chips-row">
        <section class="chip" [class.chip-on]="draftPrio === 0" (click)="setPrio(0)">
          <p class="chip-text" [class.chip-text-on]="draftPrio === 0">Low</p>
        </section>
        <section class="chip" [class.chip-on]="draftPrio === 1" (click)="setPrio(1)">
          <p class="chip-text" [class.chip-text-on]="draftPrio === 1">Medium</p>
        </section>
        <section class="chip" [class.chip-on]="draftPrio === 2" (click)="setPrio(2)">
          <p class="chip-text" [class.chip-text-on]="draftPrio === 2">High</p>
        </section>
      </section>
      <actions>
        <button variant="text" (click)="closeAdd()">Cancel</button>
        <button (click)="save()">{{ editingId > 0 ? 'Save changes' : 'Add task' }}</button>
      </actions>
    </section>
  </sheet>
  <menu [open]="menuOpen" (close)="closeMenu()">
    <menu-item icon="edit" (click)="startEdit()">Edit</menu-item>
    <divider></divider>
    <menu-item icon="delete" (click)="askDelete()">Delete</menu-item>
  </menu>
  <dialog [open]="deleteTarget !== null" (close)="cancelDelete()" title="Delete this task?">
    <p>{{ deleteText }}</p>
    <actions>
      <button variant="text" (click)="cancelDelete()">Cancel</button>
      <button color="danger" (click)="confirmDelete()">Delete</button>
    </actions>
  </dialog>
</section>
`;

const IOT_SERVICE_TS = `import { Injectable } from '@angular/core';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The IoT sample's store: a small smart home that lives
 * entirely in this app. Each room is a card of devices,
 * every device is on or off, and every flip leaves a line
 * in that room's history, newest first, four lines kept:
 * a fifth change deletes the oldest line, and a longer
 * saved history is cut back to four when it loads. Some
 * devices run on a timer instead: the row names the
 * hours, its switch turns the timer on or off, and From
 * and To pickers on the page set the hours. Nothing here
 * talks to a real device: the state is kept on this
 * phone, and the switches change this page only. First
 * run seeds five rooms so the page has life at once;
 * after that, the home is the reader's own.
 */
@Injectable({ providedIn: 'root' })
export class IotService {
  storageKey = 'starter.iot.v1';
  rooms: any[] = [];
  loaded = false;
  waiters: any[] = [];

  constructor() {
    AsyncStorage.getItem(this.storageKey).then((raw) => {
      if (raw) {
        const saved = JSON.parse(raw);
        this.rooms = saved.map((room: any) => ({ title: room.title, devices: room.devices, history: room.history.slice(0, 4) }));
      } else {
        const now = Date.now();
        this.rooms = [
          {
            title: 'Living room',
            devices: [
              { name: 'Ceiling light', on: true },
              { name: 'Fan', on: false },
              { name: 'Television', on: false },
            ],
            history: [{ text: 'Ceiling light turned on', at: now - 42 * 60000 }],
          },
          {
            title: 'Kitchen',
            devices: [
              { name: 'Kettle', on: false },
              { name: 'Exhaust fan', on: true },
              { name: 'Under-cabinet light', on: true },
            ],
            history: [{ text: 'Exhaust fan turned on', at: now - 18 * 60000 }],
          },
          {
            title: 'Bedroom',
            devices: [
              { name: 'Bedside lamp', on: false },
              { name: 'Air conditioner', on: false },
              { name: 'Ceiling light', on: true },
            ],
            history: [],
          },
          {
            title: 'Outdoor',
            devices: [
              { name: 'Water pump', on: true, fromIso: '2026-11-13T06:00:00', toIso: '2026-11-13T07:00:00' },
              { name: 'Garden lights', on: true, fromIso: '2026-11-13T18:30:00', toIso: '2026-11-13T22:00:00' },
              { name: 'Porch light', on: false },
            ],
            history: [{ text: 'Water pump timer turned on', at: now - 180 * 60000 }],
          },
          {
            title: 'Project room',
            devices: [
              { name: 'Desk lamp', on: false },
              { name: 'Bench power supply', on: true, fromIso: '2026-11-13T05:30:00', toIso: '2026-11-13T06:30:00' },
            ],
            history: [],
          },
        ];
        this.persist();
      }
      this.loaded = true;
      this.waiters.forEach((cb) => cb());
      this.waiters = [];
    }, () => {
      this.loaded = true;
      this.waiters.forEach((cb) => cb());
      this.waiters = [];
    });
  }

  whenLoaded(cb: () => void) {
    if (this.loaded) cb();
    else this.waiters = this.waiters.concat([cb]);
  }

  persist() {
    AsyncStorage.setItem(this.storageKey, JSON.stringify(this.rooms)).then(() => {}, () => {});
  }

  fmtTime(iso: string) {
    const h = Number(iso.slice(11, 13));
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + iso.slice(14, 16) + ' ' + suffix;
  }

  setWindow(roomTitle: string, deviceName: string, which: string, iso: string) {
    const now = Date.now();
    this.rooms = this.rooms.map((room) => {
      if (room.title !== roomTitle) return room;
      const devices = room.devices.map((d: any) => {
        if (d.name !== deviceName) return d;
        if (which === 'from') return { name: d.name, on: d.on, fromIso: iso, toIso: d.toIso };
        return { name: d.name, on: d.on, fromIso: d.fromIso, toIso: iso };
      });
      const dev = devices.find((d: any) => d.name === deviceName);
      const line = deviceName + ' time set to ' + this.fmtTime(dev.fromIso) + ' to ' + this.fmtTime(dev.toIso);
      const history = [{ text: line, at: now }].concat(room.history).slice(0, 4);
      return { title: room.title, devices, history };
    });
    this.persist();
  }

  toggle(roomTitle: string, deviceName: string) {
    const now = Date.now();
    this.rooms = this.rooms.map((room) => {
      if (room.title !== roomTitle) return room;
      const devices = room.devices.map((d: any) => (d.name === deviceName ? { name: d.name, on: !d.on, fromIso: d.fromIso, toIso: d.toIso } : d));
      const flipped = devices.find((d: any) => d.name === deviceName);
      const timed = flipped && flipped.fromIso ? ' timer' : '';
      const line = deviceName + timed + (flipped && flipped.on ? ' turned on' : ' turned off');
      const history = [{ text: line, at: now }].concat(room.history).slice(0, 4);
      return { title: room.title, devices, history };
    });
    this.persist();
  }
}
`;

const IOT_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { IotService } from './iot.service';

/**
 * Sample: an IoT project with no real device behind it.
 * One card per room; inside a card, one row per device
 * with its state in words and a switch to flip it; under
 * the devices, the room's short history, newest first,
 * with plain times like 5 min ago. The component is a
 * thin shell: the rooms live in IotService, and refresh
 * rebuilds the view rows, times included, after every
 * flip, the same shape the Todo sample uses. A switch
 * carries haptic, so a flip answers with a light tap of
 * vibration on the phone.
 */
@Component({
  selector: 'app-iot-sample',
  templateUrl: './iot-sample.component.html',
  styles: [\`,
    .room-card { gap: 8px; padding: 16px; }
    .room-head { flex-direction: row; align-items: center; gap: 12px; }
    .room-title { flex: 1; }
    .count-pill { background-color: #e8f0fe; border-radius: 9999px; padding: 8px; }
    .count-text { font-size: 12px; font-weight: 700; color: #0b57d0; }
    .dev-row { flex-direction: row; align-items: center; gap: 12px; }
    .dev-main { flex: 1; gap: 4px; }
    .dev-name { font-size: 16px; }
    .win-row { flex-direction: row; gap: 12px; }
    .win-pick { flex: 1; }
    .dev-state { font-size: 12px; color: #5f6368; }
    .hist { font-size: 12px; color: #5f6368; }
  \`],
})
export class IotSampleComponent {
  roomViews: any[] = [];

  constructor(
    public iot: IotService,
    private router: Router,
  ) {}

  ngOnInit() {
    this.iot.whenLoaded(() => this.refresh());
  }

  refresh() {
    this.roomViews = this.iot.rooms.map((room) => ({
      title: room.title,
      devices: room.devices.map((d: any) => ({
        name: d.name,
        on: d.on,
        timed: d.fromIso ? true : false,
        fromIso: d.fromIso,
        toIso: d.toIso,
        state: d.fromIso ? this.fmtTime(d.fromIso) + ' to ' + this.fmtTime(d.toIso) + (d.on ? ' · Timer on' : ' · Timer off') : d.on ? 'On' : 'Off',
      })),
      history: room.history.map((h: any) => ({ text: h.text, ago: this.ago(h.at) })),
    }));
  }

  fmtTime(iso: string) {
    const h = Number(iso.slice(11, 13));
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + iso.slice(14, 16) + ' ' + suffix;
  }

  setFrom(room: any, d: any, iso: string) {
    this.iot.setWindow(room.title, d.name, 'from', iso);
    this.refresh();
  }

  setTo(room: any, d: any, iso: string) {
    this.iot.setWindow(room.title, d.name, 'to', iso);
    this.refresh();
  }

  ago(at: number) {
    const mins = Math.floor((Date.now() - at) / 60000);
    if (mins <= 0) return 'just now';
    if (mins === 1) return '1 min ago';
    if (mins < 60) return mins + ' min ago';
    const hrs = Math.floor(mins / 60);
    return hrs === 1 ? '1 hour ago' : hrs + ' hours ago';
  }

  toggle(room: any, d: any) {
    this.iot.toggle(room.title, d.name);
    this.refresh();
  }

  goBack() {
    this.router.navigate(['/samples']);
  }
}
`;

const IOT_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="Internet of Things Sample" back (back)="goBack()"></appbar>
  <card *ngFor="let room of roomViews" class="room-card">
    <section class="room-head">
      <h3 class="room-title">{{ room.title }}</h3>
      <section class="count-pill"><p class="count-text">{{ room.devices.length }} devices</p></section>
    </section>
    <section *ngFor="let d of room.devices">
      <section class="dev-row">
        <section class="dev-main">
          <p class="dev-name">{{ d.name }}</p>
          <p class="dev-state">{{ d.state }}</p>
        </section>
        <switch haptic color="success" [checked]="d.on" (change)="toggle(room, d)"></switch>
      </section>
      <section *ngIf="d.timed" class="win-row">
        <section class="win-pick">
          <datetime-picker label="From" mode="time" [value]="d.fromIso" (change)="setFrom(room, d, $event)"></datetime-picker>
        </section>
        <section class="win-pick">
          <datetime-picker label="To" mode="time" [value]="d.toIso" (change)="setTo(room, d, $event)"></datetime-picker>
        </section>
      </section>
    </section>
    <label>History</label>
    <p *ngIf="room.history.length === 0" class="hist">No changes yet. Flip a switch above.</p>
    <p *ngFor="let h of room.history" class="hist">{{ h.text }} · {{ h.ago }}</p>
  </card>
</section>
`;

const ALARM_SERVICE_TS = `import { Injectable } from '@angular/core';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform, Vibration } from 'react-native';

/**
 * The Alarm sample's store, the simple version: one alarm,
 * kept on this device. A one second heartbeat compares the
 * clock with the next ring time, which arm() works out from
 * the picked time and the repeat days with plain calendar
 * arithmetic: its weekday comes from a days-from-civil
 * conversion, and the first picked day whose moment is
 * still ahead wins. One trap sits under this: the time
 * picker keeps the date of the value it was given, so a
 * stored ISO goes stale a day later and every candidate
 * lands in the past. arm() therefore rebases the date to
 * today before it scans, every time it runs.
 * Ringing is this page plus vibration. There is no system
 * notification and no sound file, on purpose: those are
 * the parts that make an alarm fragile.
 */
@Injectable({ providedIn: 'root' })
export class AlarmService {
  storageKey = 'starter.alarm.v1';
  timeIso = '2026-11-13T07:00:00';
  title = 'Wake up';
  days: number[] = [0, 1, 2, 3, 4, 5, 6];
  enabled = false;
  ringing = false;
  target = 0;
  targetDateIso = '';
  dayFullNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  timer: any = null;

  constructor() {
    AsyncStorage.getItem(this.storageKey).then((raw) => {
      if (raw) {
        const saved = JSON.parse(raw);
        this.timeIso = saved.timeIso;
        this.title = saved.title;
        this.days = saved.days;
        this.enabled = saved.enabled === true;
      }
      this.arm();
    }, () => {
      this.arm();
    });
    this.timer = setInterval(() => this.tick(), 1000);
  }

  persist() {
    AsyncStorage.setItem(
      this.storageKey,
      JSON.stringify({ timeIso: this.timeIso, title: this.title, days: this.days, enabled: this.enabled }),
    ).then(() => {}, () => {});
  }

  dayNumber(offset: number) {
    return Math.floor(Date.now() / 86400000) - offset;
  }

  pad2(n: number) {
    return n < 10 ? '0' + n : String(n);
  }

  /**
   * Today's date as YYYY-MM-DD, from the epoch day count
   * with a days-to-civil conversion. The weekday scan in
   * arm() works from the date in the string itself, so a
   * UTC date here still lands the ring on the right local
   * day.
   */
  civilKey(z: number) {
    const zz = z + 719468;
    const era = Math.floor(zz / 146097);
    const doe = zz - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const y = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const m = mp + (mp < 10 ? 3 : -9);
    const year = m <= 2 ? y + 1 : y;
    return year + '-' + this.pad2(m) + '-' + this.pad2(d);
  }

  dayKey(offset: number) {
    return this.civilKey(this.dayNumber(offset));
  }

  rebase() {
    const today = this.dayKey(0);
    if (this.timeIso.slice(0, 10) !== today) {
      this.timeIso = today + this.timeIso.slice(10);
      this.persist();
    }
  }

  daysFromCivil(y: number, m: number, d: number) {
    const yy = m <= 2 ? y - 1 : y;
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const mp = m > 2 ? m - 3 : m + 9;
    const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  arm() {
    this.rebase();
    this.targetDateIso = '';
    if (!this.enabled || this.days.length === 0) {
      this.target = 0;
      return;
    }
    const base = Date.parse(this.timeIso);
    if (!base) {
      this.target = 0;
      return;
    }
    const y = Number(this.timeIso.slice(0, 4));
    const m = Number(this.timeIso.slice(5, 7));
    const d = Number(this.timeIso.slice(8, 10));
    const startWeekday = (this.daysFromCivil(y, m, d) + 4) % 7;
    const now = Date.now();
    this.target = 0;
    [0, 1, 2, 3, 4, 5, 6, 7].forEach((k) => {
      if (this.target > 0) return;
      if (this.days.indexOf((startWeekday + k) % 7) < 0) return;
      const cand = base + k * 86400000;
      if (cand > now) {
        this.target = cand;
        this.targetDateIso = this.civilKey(this.daysFromCivil(y, m, d) + k);
      }
    });
  }

  /**
   * The day word for the save toast: 'today', 'tomorrow'
   * or 'on Monday', from the exact civil date arm() found
   * for the next ring, compared with the rebased date.
   * Empty when nothing is scheduled.
   */
  nextDayWord() {
    if (this.target <= 0 || this.targetDateIso === '') return '';
    const ty = Number(this.targetDateIso.slice(0, 4));
    const tm = Number(this.targetDateIso.slice(5, 7));
    const td = Number(this.targetDateIso.slice(8, 10));
    const by = Number(this.timeIso.slice(0, 4));
    const bm = Number(this.timeIso.slice(5, 7));
    const bd = Number(this.timeIso.slice(8, 10));
    const targetDay = this.daysFromCivil(ty, tm, td);
    const diff = targetDay - this.daysFromCivil(by, bm, bd);
    if (diff <= 0) return 'today';
    if (diff === 1) return 'tomorrow';
    return 'on ' + this.dayFullNames[(targetDay + 4) % 7];
  }

  tick() {
    if (this.enabled && !this.ringing && this.target > 0 && Date.now() >= this.target) {
      this.fire();
    }
  }

  fire() {
    this.ringing = true;
    if (Platform.OS !== 'web') {
      Vibration.vibrate([500, 500], true);
    }
  }

  stopRing() {
    this.ringing = false;
    Vibration.cancel();
    this.arm();
  }

  snooze() {
    this.ringing = false;
    Vibration.cancel();
    this.target = Date.now() + 300000;
  }

  /**
   * The one write path. The page edits a draft and calls
   * save() once, so nothing is stored and nothing is
   * scheduled while the user is still editing. Saving
   * stores the values and arms the alarm: the scheduling
   * starts at the save. Saving with the switch off while
   * the alarm rings also stops the ring, as the old
   * switch did.
   */
  save(timeIso: string, title: string, days: number[], enabled: boolean) {
    this.timeIso = timeIso;
    this.title = title ? title.slice(0, 50) : 'Alarm';
    this.days = days.slice();
    this.enabled = enabled;
    if (!enabled && this.ringing) {
      this.ringing = false;
      Vibration.cancel();
    }
    this.persist();
    this.arm();
  }
}
`;

const ALARM_SAMPLE_TS = `import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { SnackBar } from '@angular/material/snack-bar';
import { AlarmService } from './alarm.service';

/**
 * Sample: one alarm. A flat blue band carries the ALARM
 * eyebrow, the switch, the time in display size, and the
 * title and repeat days as one sub line. Under it, a
 * settings card: the time wheel, a Repeat row (an icon in
 * a tinted circle, the label over the value, a chevron in
 * a tinted circle) opening the Repeat dialog, and the
 * title field. The page edits a DRAFT: every control
 * changes only the draft, a Save alarm button shows while
 * the draft differs from the saved alarm, and Save is the
 * moment the scheduling starts, confirmed by a toast with
 * the next ring. While it rings, the band becomes the
 * ringing view, with Stop and Snooze 5 min. The ringing
 * view reads the saved service values, never the draft.
 */
@Component({
  selector: 'app-alarm-sample',
  templateUrl: './alarm-sample.component.html',
  styles: [\`,
    .band { background-color: #0b57d0; border-radius: 16px; padding: 16px; gap: 8px; }
    .band-top { flex-direction: row; align-items: center; gap: 12px; }
    .eyebrow { flex: 1; font-size: 12px; font-weight: 700; letter-spacing: 1px; color: #ffffff; }
    .band-time { font-size: 32px; line-height: 40px; font-weight: 700; color: #ffffff; }
    .band-sub { font-size: 14px; color: #d3e3fd; }
    .settings-card { gap: 12px; padding: 16px; }
    .set-row { flex-direction: row; align-items: center; gap: 12px; }
    .set-ic { width: 32px; height: 32px; border-radius: 9999px; background-color: #e8f0fe; align-items: center; justify-content: center; }
    .set-main { flex: 1; gap: 4px; }
    .set-label { font-size: 12px; color: #5f6368; }
    .set-value { font-size: 16px; font-weight: 600; }
    .set-chev { width: 28px; height: 28px; border-radius: 9999px; background-color: #e8f0fe; align-items: center; justify-content: center; }
    .day-row { flex-direction: row; align-items: center; gap: 12px; padding: 8px; }
    .day-name { flex: 1; font-size: 16px; }
    .check { width: 34px; height: 34px; border-radius: 8px; border-width: 2px; border-color: #34a853; align-items: center; justify-content: center; }
    .check-done { background-color: #34a853; }
    .note { font-size: 12px; color: #5f6368; }
    .ring-band { background-color: #0b57d0; border-radius: 16px; padding: 16px; gap: 12px; align-items: center; }
    .ring-label { font-size: 12px; font-weight: 700; letter-spacing: 1px; color: #d3e3fd; }
    .ring-time { font-size: 32px; line-height: 40px; font-weight: 700; color: #ffffff; }
    .ring-title { font-size: 16px; font-weight: 600; color: #ffffff; }
    .ring-actions { flex-direction: row; gap: 12px; }
  \`],
})
export class AlarmSampleComponent {
  titleDraft = '';
  draftTime = '';
  draftDays: number[] = [];
  draftEnabled = false;
  dirty = false;
  cardTitle = '';
  timeLabel = '';
  ringLabel = '';
  daysLabel = '';
  bandSub = '';
  repeatOpen = false;
  dayRows: any[] = [];
  dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  dayFullNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  constructor(
    public alarm: AlarmService,
    private router: Router,
    private snack: SnackBar,
  ) {}

  ngOnInit() {
    this.copyDrafts();
  }

  copyDrafts() {
    this.applyDraft(this.alarm.timeIso, this.alarm.title, this.alarm.days.slice(), this.alarm.enabled);
  }

  refresh() {
    this.applyDraft(this.draftTime, this.titleDraft, this.draftDays, this.draftEnabled);
  }

  /**
   * Every draft change goes through here with the fresh
   * values as arguments: a method that assigns a field
   * and then reads it back sees the old value, so the
   * view fields are computed from the arguments, never
   * from reads after an assignment.
   */
  applyDraft(time: string, title: string, days: number[], enabled: boolean) {
    this.draftTime = time;
    this.titleDraft = title;
    this.draftDays = days;
    this.draftEnabled = enabled;
    this.timeLabel = this.fmtTime(time);
    this.ringLabel = this.fmtTime(this.alarm.timeIso);
    const ct = title === '' ? 'Alarm' : title;
    const dl = this.computeDaysLabel(days);
    this.cardTitle = ct;
    this.daysLabel = dl;
    this.bandSub = ct + ' · ' + dl;
    this.dayRows = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ d, name: this.dayFullNames[d], on: days.indexOf(d) >= 0 }));
    this.dirty = time.slice(11) !== this.alarm.timeIso.slice(11)
      || title !== this.alarm.title
      || days.join(',') !== this.alarm.days.join(',')
      || enabled !== this.alarm.enabled;
  }

  fmtTime(iso: string) {
    const h = Number(iso.slice(11, 13));
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + iso.slice(14, 16) + ' ' + suffix;
  }

  computeDaysLabel(days: number[]) {
    if (days.length === 0) return 'Never';
    if (days.length === 7) return 'Every day';
    if (days.length === 5 && days.indexOf(1) >= 0 && days.indexOf(5) >= 0 && days.indexOf(0) < 0 && days.indexOf(6) < 0) return 'Weekdays';
    if (days.length === 2 && days.indexOf(0) >= 0 && days.indexOf(6) >= 0) return 'Weekends';
    return this.dayNames.filter((n, i) => days.indexOf(i) >= 0).join(', ');
  }

  setTime(iso: string) {
    this.applyDraft(iso, this.titleDraft, this.draftDays, this.draftEnabled);
  }

  applyTitle(v: string) {
    this.applyDraft(this.draftTime, v.slice(0, 50), this.draftDays, this.draftEnabled);
  }

  toggleDay(d: number) {
    const next = this.draftDays.indexOf(d) >= 0
      ? this.draftDays.filter((x) => x !== d)
      : this.draftDays.concat([d]);
    this.applyDraft(this.draftTime, this.titleDraft, next, this.draftEnabled);
  }

  /**
   * Save is the commit: the service stores the draft and
   * arms the alarm, and the toast says what was saved
   * and when it will ring.
   */
  save() {
    this.alarm.save(this.draftTime, this.titleDraft, this.draftDays, this.draftEnabled);
    if (!this.alarm.enabled) {
      this.snack.open('Alarm saved. It is off.');
    } else if (this.alarm.days.length === 0) {
      this.snack.open('Alarm saved. Pick at least one day to make it ring.');
    } else {
      this.snack.open('Alarm saved. It will ring ' + this.alarm.nextDayWord() + ' at ' + this.fmtTime(this.alarm.timeIso) + '.');
    }
    this.copyDrafts();
    this.refresh();
  }

  openRepeat() {
    this.repeatOpen = true;
  }

  closeRepeat() {
    this.repeatOpen = false;
  }

  onSwitch(v: boolean) {
    this.applyDraft(this.draftTime, this.titleDraft, this.draftDays, v);
  }

  stop() {
    this.alarm.stopRing();
    this.refresh();
  }

  snooze() {
    this.alarm.snooze();
    this.refresh();
  }

  goBack() {
    this.router.navigate(['/samples']);
  }
}
`;

const ALARM_SAMPLE_HTML = `<section>
  <appbar pin tone="tint" title="Alarm" back (back)="goBack()"></appbar>
  <section *ngIf="alarm.ringing">
    <section class="ring-band">
      <p class="ring-label">ALARM</p>
      <p class="ring-time">{{ ringLabel }}</p>
      <p class="ring-title">{{ alarm.title }}</p>
      <section class="ring-actions">
        <button color="danger" (click)="stop()">Stop</button>
        <button color="neutral" (click)="snooze()">Snooze 5 min</button>
      </section>
    </section>
  </section>
  <section *ngIf="!alarm.ringing">
    <section class="band">
      <section class="band-top">
        <p class="eyebrow">ALARM</p>
        <switch color="success" [checked]="draftEnabled" (change)="onSwitch($event)"></switch>
      </section>
      <p class="band-time">{{ timeLabel }}</p>
      <p class="band-sub">{{ bandSub }}</p>
    </section>
    <card class="settings-card">
      <datetime-picker label="When" mode="time" [value]="draftTime" (change)="setTime($event)"></datetime-picker>
      <section class="set-row" (click)="openRepeat()">
        <section class="set-ic"><icon name="calendar" color="primary"></icon></section>
        <section class="set-main">
          <p class="set-label">Repeat</p>
          <p class="set-value">{{ daysLabel }}</p>
        </section>
        <section class="set-chev"><icon name="chevron-right" color="primary"></icon></section>
      </section>
      <input label="Alarm title" placeholder="Wake up" [(ngModel)]="titleDraft" (change)="applyTitle($event)">
      <p *ngIf="titleDraft.length > 40">{{ 50 - titleDraft.length }} characters left.</p>
      <button *ngIf="dirty" (click)="save()">Save alarm</button>
    </card>
    <p class="note">It rings on this page while the app is open, with vibration.</p>
  </section>
  <dialog [open]="repeatOpen" (close)="closeRepeat()" title="Repeat">
    <section *ngFor="let r of dayRows" class="day-row" (click)="toggleDay(r.d)">
      <p class="day-name">{{ r.name }}</p>
      <section class="check" [class.check-done]="r.on">
        <icon *ngIf="r.on" name="check" color="onPrimary"></icon>
      </section>
    </section>
    <actions>
      <button (click)="closeRepeat()">Done</button>
    </actions>
  </dialog>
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
 *
 * Two more required dependencies joined in 1.2.0, on the same
 * rule: @react-native-masked-view/masked-view 0.3.2, which RgText
 * imports to paint gradient text (the text-gradient flag), and
 * expo-font ~58.0.12, which the generated App entry uses to load
 * the bundled Cabin Medium font (assets/fonts/Cabin-Medium.ttf,
 * copied from the CLI package's own assets with its OFL license)
 * before the first frame, so the welcome title renders in Cabin
 * Medium rather than a fallback face. Metro resolves literal
 * imports at bundle time, so both are required dependencies of
 * any app built on @rangular-framework/ui, not options.
 *
 * After the files are written, init installs the app and aligns
 * it against Expo's version table (see align.ts): the pins above
 * are the scaffold's starting point, and the alignment is what
 * keeps a fresh app passing expo-doctor as the table moves.
 * Alignment never fails the init.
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

  // The bundled font: Cabin Medium and its OFL license ship inside
  // the CLI package and are copied into every app, so the welcome
  // title's face is the app's own asset, never a system font. A
  // CLI install missing them is incomplete; say so and stop,
  // the way a starter that does not compile stops below.
  const fontSource = cliAssetPath('Cabin-Medium.ttf');
  const licenseSource = cliAssetPath('OFL.txt');
  if (!fontSource || !licenseSource) {
    console.error('rangular: this CLI install is incomplete: the bundled font assets (Cabin-Medium.ttf, OFL.txt) are missing from the CLI package, so the app cannot be scaffolded honestly. Reinstall @rangular-framework/cli.');
    process.exit(1);
  }
  const fontsDir = path.join(appDir, 'assets', 'fonts');
  fs.mkdirSync(fontsDir, { recursive: true });
  fs.copyFileSync(fontSource, path.join(fontsDir, 'Cabin-Medium.ttf'));
  fs.copyFileSync(licenseSource, path.join(fontsDir, 'OFL.txt'));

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
      '@react-native-async-storage/async-storage': '2.2.0',
      '@react-native-masked-view/masked-view': '0.3.2',
      expo: '~58.1.1',
      'expo-document-picker': '~58.0.5',
      'expo-font': '~58.0.12',
      'expo-haptics': '~58.0.8',
      'expo-image-picker': '~58.0.10',
      react: '19.3.0',
      'react-native': '0.88.1',
      'react-native-safe-area-context': '~5.11.1',
      'react-native-svg': '15.16.0',
      rxjs: '^7.8.2',
    },
    devDependencies: {
      '@babel/core': '^7.25.2',
      '@types/react': '~19.3.0',
      'babel-preset-expo': '~58.0.0',
      typescript: '~6.0.3',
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
import { useFonts } from 'expo-font';
import AppRoot from './src/AppRoot';

// Hardware back (Android) and Rangular routing: the compiled root
// module keeps its navigator private, so App.tsx cannot call back()
// on it yet. In-app back navigation is a template concern today (a
// button that navigates where the user came from); the app README's
// "Back behaviour" section states exactly what works and what does
// not. Nothing is wired here that is not real.
//
// The bundled Cabin Medium font loads before the first frame: the
// welcome title is set in it, and rendering once in a fallback face
// and swapping would flash the title. The font file is local, so
// the hold is a fraction of a second; until it lands, the app
// renders nothing.
export default function App() {
  const [fontsLoaded] = useFonts({
    'Cabin-Medium': require('./assets/fonts/Cabin-Medium.ttf'),
  });
  if (!fontsLoaded) return null;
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
  write(path.join('src', 'todo.service.ts'), TODO_SERVICE_TS);
  write(path.join('src', 'iot-sample.component.ts'), IOT_SAMPLE_TS);
  write(path.join('src', 'iot-sample.component.html'), IOT_SAMPLE_HTML);
  write(path.join('src', 'iot.service.ts'), IOT_SERVICE_TS);
  write(path.join('src', 'alarm-sample.component.ts'), ALARM_SAMPLE_TS);
  write(path.join('src', 'alarm-sample.component.html'), ALARM_SAMPLE_HTML);
  write(path.join('src', 'alarm.service.ts'), ALARM_SERVICE_TS);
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

Write Angular, Ship React Native.
The first framework built for vibe coding, for iOS and Android apps.
Built for AI-driven software factories with rigorous verification at every step.
Structured like Angular. Compiled light like React Native.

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
- \`@react-native-masked-view/masked-view\` is required the same
  way: \`RgText\` imports it to paint gradient text (the
  \`text-gradient\` flag on a text element). Keep it even if no
  text uses the flag yet.
- \`expo-font\` loads the bundled Cabin Medium font
  (\`assets/fonts/Cabin-Medium.ttf\`, with its OFL license beside
  it) before the first frame, so the welcome title renders in
  Cabin Medium instead of a fallback face. The font is the app's
  own asset; no system font is assumed.
- \`react-native-safe-area-context\` is required the same way:
  \`RgScreen\` imports its provider and inset hook directly to
  pad the screen by the phone's real safe-area insets on both
  platforms. Keep it even though no template names it.
${metroBullet}

## Alignment at scaffold time

When \`rangular init --app\` created this app, it tried to install
the dependencies and align them with Expo's own version table
for this SDK, by running \`npm install\` and then
\`npx expo install --fix\` in this folder. Expo's table is the
only self-updating source of the right versions, and the
scaffold's pinned versions drift behind it over time. If the
alignment step could not run (no network, for example), the app
kept the pinned versions exactly as scaffolded, and init still
succeeded: run \`npm install\` and then \`npx expo install --fix\`
yourself when you are back online. Setting the environment
variable \`RANGULAR_SKIP_ALIGN\` skips the step entirely, which
is what the framework's own test suite does to stay offline.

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
  // Init-time alignment (1.2.0): install the app and align it
  // against Expo's version table, so a fresh app starts life
  // passing expo-doctor instead of carrying pins that drifted
  // behind the table. Alignment never fails the init: on any
  // error the app stays exactly as written above and the steps
  // below stay the classic ones. RANGULAR_SKIP_ALIGN turns the
  // step off (the test suite sets it, so its runs stay offline
  // and the pinned specs stay exactly as asserted).
  const skipAlign = process.env.RANGULAR_SKIP_ALIGN !== undefined;
  const outcome = skipAlign ? null : alignApp(appDir, streamingRunner, (line) => console.log(line));
  if (outcome?.status === 'aligned') {
    console.log('The app is installed and its dependencies are aligned with Expo\'s version table for this SDK.');
    console.log('Steps to run:');
    console.log(`  1. cd ${appDir}`);
    console.log('  2. npx expo start');
  } else {
    if (skipAlign) {
      console.log('Alignment skipped: RANGULAR_SKIP_ALIGN is set. The app is exactly as scaffolded, with the pinned versions in its package.json.');
    } else if (outcome) {
      console.log(`Alignment skipped: ${outcome.reason}. The app is exactly as scaffolded, with the pinned versions in its package.json.`);
    }
    console.log('Steps to run:');
    console.log(`  1. cd ${appDir}`);
    console.log('  2. npm install');
    console.log('  3. npx expo start');
  }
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

  if (command === '--version' || command === '-v' || command === 'version') {
    const root = rgRepoRoot();
    console.log(cliVersion(root, isCheckoutRoot(root)));
    return;
  }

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
