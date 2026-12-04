import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * The npm publishing shape (2026-11-18): each package builds into
 * its own dist, the CLI's bin points at compiled output, and a CLI
 * installed outside the checkout scaffolds apps that depend on the
 * released packages by version range instead of file: specifiers.
 * These tests simulate the installed layout on disk and run the
 * packed CLI from it, the same shape the publish proof uses.
 */

const ROOT = path.join(__dirname, '..', '..');
const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));

function installCli(): { cliJs: string; work: string } {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-publish-'));
  const pkgDir = path.join(tmp, 'lib', 'node_modules', '@rangular-framework', 'cli');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.cpSync(path.join(ROOT, 'packages', 'cli', 'dist'), path.join(pkgDir, 'dist'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'packages', 'cli', 'package.json'), path.join(pkgDir, 'package.json'));
  // The published tarball carries the CLI's assets (the Cabin
  // Medium font and its license, in the package.json files list)
  // beside dist; init copies them into every app, so the mirror
  // copies them too.
  fs.cpSync(path.join(ROOT, 'packages', 'cli', 'assets'), path.join(pkgDir, 'assets'), { recursive: true });
  // A real npm install hoists the CLI's declared typescript
  // dependency into the same node_modules; mirror that here.
  fs.symlinkSync(
    path.join(ROOT, 'node_modules', 'typescript'),
    path.join(tmp, 'lib', 'node_modules', 'typescript'),
    'dir',
  );
  // Same for rxjs: the runtime code the CLI bundles imports it, so
  // the CLI declares it and an install hoists it the same way.
  fs.symlinkSync(
    path.join(ROOT, 'node_modules', 'rxjs'),
    path.join(tmp, 'lib', 'node_modules', 'rxjs'),
    'dir',
  );
  const work = path.join(tmp, 'work');
  fs.mkdirSync(work, { recursive: true });
  return { cliJs: path.join(pkgDir, 'dist', 'cli', 'src', 'cli.js'), work };
}

function run(cliJs: string, args: string[], cwd: string) {
  // RANGULAR_SKIP_ALIGN keeps init runs offline (init-time
  // alignment, 1.2.0); the published-shape assertions below are
  // about the files init writes, not the alignment outcome.
  return spawnSync(process.execPath, [cliJs, ...args], { cwd, encoding: 'utf8', env: { ...process.env, RANGULAR_SKIP_ALIGN: '1' } });
}

test('published CLI: bin target is compiled output with a shebang', () => {
  const binPath = path.join(ROOT, 'packages', 'cli', cliPkg.bin.rangular);
  assert.ok(fs.existsSync(binPath), 'the rangular bin target exists after the package build');
  assert.ok(fs.readFileSync(binPath, 'utf8').startsWith('#!/usr/bin/env node'), 'the bin keeps its shebang');
  assert.equal(cliPkg.bin['rangular-framework'], cliPkg.bin.rangular, 'both commands point at the same entry');
  assert.equal(cliPkg.dependencies.typescript, '^5.9.0', 'the CLI carries the compiler runtime dependency');
});

test('published CLI: the install note prints the maintainer channels', () => {
  assert.equal(cliPkg.scripts.postinstall, 'node postinstall.js', 'the CLI declares the install note');
  assert.ok(cliPkg.files.includes('postinstall.js'), 'the note script ships in the tarball');
  assert.ok(cliPkg.files.includes('assets'), 'the font assets ship in the tarball');
  const noteRun = spawnSync(process.execPath, [path.join(ROOT, 'packages', 'cli', 'postinstall.js')], { encoding: 'utf8' });
  assert.equal(noteRun.status, 0, 'the note script runs clean');
  const lines = [
    'You are all set. Rangular is ready.',
    'New versions, new lessons and fixes are announced here first:',
    'X (twitter): @bigyan_chap',
    'GitHub: github.com/bigyanchap',
    'LinkedIn: https://www.linkedin.com/in/bigyanchap/',
    'Built and maintained by Bigyan Chapagain. Issues and ideas are welcome.',
  ];
  for (const line of lines) {
    assert.ok(noteRun.stdout.includes(line), `the note carries: ${line}`);
  }
  // npm hides install script output on current versions, so init
  // prints the same note where developers actually see it.
  const { cliJs, work } = installCli();
  const appInit = run(cliJs, ['init', 'note-app', '--app'], work);
  assert.equal(appInit.status, 0, appInit.stderr);
  const plainInit = run(cliJs, ['init', 'note-plain'], work);
  assert.equal(plainInit.status, 0, plainInit.stderr);
  for (const line of lines) {
    assert.ok(appInit.stdout.includes(line), `init --app prints: ${line}`);
    assert.ok(plainInit.stdout.includes(line), `init prints: ${line}`);
  }
});

test('published CLI: init --app writes version-range deps and the standard metro config', () => {
  const { cliJs, work } = installCli();
  const res = run(cliJs, ['init', 'proof-app', '--app'], work);
  assert.equal(res.status, 0, res.stderr);
  const appDir = path.join(work, 'proof-app');
  assert.ok(fs.existsSync(appDir), 'a bare name lands in the current directory in published mode');
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['@rangular-framework/ui'], `^${cliPkg.version}`);
  assert.equal(pkg.dependencies['@rangular-framework/runtime'], `^${cliPkg.version}`);
  const metro = fs.readFileSync(path.join(appDir, 'metro.config.js'), 'utf8');
  assert.ok(!metro.includes('watchFolders'), 'no monorepo watch folders in published mode');
  const readme = fs.readFileSync(path.join(appDir, 'README.md'), 'utf8');
  assert.ok(readme.includes('rangular build src/app.component.ts'), 'the README teaches the rangular command');
  const root = fs.readFileSync(path.join(appDir, 'src', 'AppRoot.tsx'), 'utf8');
  assert.ok(root.includes("from '@rangular-framework/ui'"), 'the starter compiles against the new scope');
});

test('published CLI: build compiles a component outside any checkout', () => {
  const { cliJs, work } = installCli();
  fs.writeFileSync(path.join(work, 'app.component.ts'), `import { Component } from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
})
export class AppComponent {
  title = 'Proof';
}
`);
  fs.writeFileSync(path.join(work, 'app.component.html'), `<screen>
  <h1>{{ title }}</h1>
</screen>
`);
  const out = path.join(work, 'AppRoot.tsx');
  const res = run(cliJs, ['build', path.join(work, 'app.component.ts'), '--out', out, '--json'], work);
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.ok(fs.readFileSync(out, 'utf8').includes('RgScreen'), 'the compiled output uses the primitives');
});

test('version sweep: the reader-facing files state the current version and carry no stale 0.1.2', () => {
  const version = cliPkg.version as string;
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const llms = fs.readFileSync(path.join(ROOT, 'llms.txt'), 'utf8');
  assert.ok(readme.includes(`Current version: ${version}`), 'README.md states the current version near the top');
  assert.ok(llms.includes(`Current version: ${version}`), 'llms.txt states the current version');
  assert.ok(!readme.includes('0.1.2'), 'README.md carries no stale 0.1.2');
  assert.ok(!llms.includes('0.1.2'), 'llms.txt carries no stale 0.1.2');
  const design = fs.readFileSync(path.join(ROOT, 'RANGULAR_SYSTEM_DESIGN.md'), 'utf8');
  assert.ok(design.includes(`version ${version}`), 'the system design states the current version');
});
