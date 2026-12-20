import { spawnSync } from 'node:child_process';
import { packageManagerSpawnOptions } from './packageManager';

/**
 * Init-time alignment (1.2.0): after `rangular init --app` writes
 * an app, the app is installed and aligned against Expo's own
 * version table, the only self-updating source of that table.
 * The scaffold's pinned specs drift behind the table within
 * weeks (an SDK patch moves a pin and a fresh app starts life
 * failing expo-doctor), so init runs npm install and then
 * npx expo install --fix in the new app directory.
 *
 * Alignment never fails the init. On any error (no network, an
 * npm failure, an expo failure) the outcome is 'skipped' with
 * the reason, the app stays exactly as written with its pinned
 * specs, and init still exits as a successful init. The command
 * runner sits behind a seam (AlignCommandRunner) so tests pin
 * both paths without a network.
 */
export type AlignCommandRunner = (
  command: string,
  args: string[],
  cwd: string,
) => { ok: boolean; detail?: string };

export type AlignOutcome =
  | { status: 'aligned' }
  | { status: 'skipped'; reason: string };

/** The production runner: the child's own output streams through. */
export const streamingRunner: AlignCommandRunner = (command, args, cwd) => {
  const result = spawnSync(command, args, packageManagerSpawnOptions({ cwd, stdio: 'inherit' }));
  if (result.error) return { ok: false, detail: result.error.message };
  if (result.status !== 0) return { ok: false, detail: `${command} exited with code ${result.status ?? 'unknown'}` };
  return { ok: true };
};

export function alignApp(
  appDir: string,
  runner: AlignCommandRunner,
  log: (line: string) => void,
): AlignOutcome {
  log('Installing the app dependencies (npm install)...');
  const install = runner('npm', ['install'], appDir);
  if (!install.ok) {
    return { status: 'skipped', reason: `npm install did not complete${install.detail ? ` (${install.detail})` : ''}` };
  }
  log("Aligning the app with Expo's version table for this SDK (npx expo install --fix)...");
  const fix = runner('npx', ['expo', 'install', '--fix'], appDir);
  if (!fix.ok) {
    return { status: 'skipped', reason: `npx expo install --fix did not complete${fix.detail ? ` (${fix.detail})` : ''}` };
  }
  return { status: 'aligned' };
}
