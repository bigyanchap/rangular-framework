import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { alignApp, AlignCommandRunner } from '../packages/cli/src/align';
import { packageManagerSpawnOptions } from '../packages/cli/src/packageManager';

// Init-time alignment (1.2.0): after init writes an app, it runs
// npm install and then npx expo install --fix in the app folder,
// behind this seam, so both outcomes are pinned here without a
// network: the aligned path runs install before fix, in the app
// directory; a failure at either step reports skipped with the
// reason, never throws, and leaves the app's files untouched.

test('package manager spawn: Windows uses the shell for npm.cmd and npx.cmd', () => {
  const options = packageManagerSpawnOptions(
    { cwd: '/tmp/some-app', stdio: 'inherit' as const },
    'win32',
  );
  assert.deepEqual(options, {
    cwd: '/tmp/some-app',
    stdio: 'inherit',
    shell: true,
  });
});

test('package manager spawn: other platforms keep the exact options', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    const base = { cwd: '/tmp/some-app', stdio: 'inherit' as const };
    const options = packageManagerSpawnOptions(base, platform);
    assert.equal(options, base, `${platform} receives the original options object`);
    assert.equal('shell' in options, false, `${platform} does not gain a shell option`);
  }
});

test('align: install runs before the fix, both in the app directory', () => {
  const calls: { command: string; args: string[]; cwd: string }[] = [];
  const runner: AlignCommandRunner = (command, args, cwd) => {
    calls.push({ command, args, cwd });
    return { ok: true };
  };
  const lines: string[] = [];
  const outcome = alignApp('/tmp/some-app', runner, (line) => lines.push(line));
  assert.deepEqual(outcome, { status: 'aligned' });
  assert.deepEqual(calls, [
    { command: 'npm', args: ['install'], cwd: '/tmp/some-app' },
    { command: 'npx', args: ['expo', 'install', '--fix'], cwd: '/tmp/some-app' },
  ]);
  assert.equal(lines.length, 2);
});

test('align: a failed install skips the fix and reports skipped', () => {
  const calls: string[] = [];
  const runner: AlignCommandRunner = (command) => {
    calls.push(command);
    return { ok: false, detail: 'network unreachable' };
  };
  const outcome = alignApp('/tmp/some-app', runner, () => {});
  assert.equal(outcome.status, 'skipped');
  if (outcome.status === 'skipped') assert.match(outcome.reason, /npm install/);
  assert.deepEqual(calls, ['npm'], 'the fix never runs after a failed install');
});

test('align: a failed fix reports skipped after a good install', () => {
  const runner: AlignCommandRunner = (command) =>
    command === 'npm' ? { ok: true } : { ok: false, detail: 'exit code 1' };
  const outcome = alignApp('/tmp/some-app', runner, () => {});
  assert.equal(outcome.status, 'skipped');
  if (outcome.status === 'skipped') assert.match(outcome.reason, /expo install --fix/);
});

test('align: an always-failing runner leaves the app files untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-align-'));
  const pkgPath = path.join(dir, 'package.json');
  const before = '{\n  "name": "app",\n  "dependencies": { "expo": "~58.1.3" }\n}\n';
  fs.writeFileSync(pkgPath, before);
  const runner: AlignCommandRunner = () => ({ ok: false, detail: 'offline' });
  const outcome = alignApp(dir, runner, () => {});
  assert.equal(outcome.status, 'skipped');
  assert.equal(fs.readFileSync(pkgPath, 'utf8'), before, 'the pinned specs are exactly as written');
});
