import type { SpawnSyncOptions } from 'node:child_process';

/**
 * Spawn options for the fixed npm and npx commands the CLI runs.
 * On Windows those commands are npm.cmd and npx.cmd. Node cannot
 * start a .cmd file through spawnSync without a shell, so the bare
 * command names fail with ENOENT there. The shell is enabled only
 * on win32. Every argument at the call sites is a fixed word from
 * this codebase, never user input. Other platforms receive the
 * exact options object they had before this helper existed.
 */
export function packageManagerSpawnOptions<T extends SpawnSyncOptions>(
  options: T,
  platform: NodeJS.Platform = process.platform,
): T {
  return platform === 'win32' ? { ...options, shell: true } : options;
}
