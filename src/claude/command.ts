import { ChildProcess, SpawnOptions } from 'child_process';
import spawn from 'cross-spawn';
import * as fs from 'fs';
import * as path from 'path';
import { claudeEnv } from './environment';

const EXTENSIONS = process.platform === 'win32' ? ['.com', '.exe', '.cmd', '.bat'] : [''];

export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = (env[key] ?? '').split(path.delimiter).map((folder) => folder.replace(/^"|"$/g, '')).filter((folder) => path.isAbsolute(folder));
  return folders.flatMap((folder) => EXTENSIONS.map((extension) => path.join(folder, name + extension))).find(isRunnable) ?? null;
}

export function launchClaude(args: string[], options: SpawnOptions): ChildProcess {
  const file = findOnPath('claude');
  if (!file) throw new Error('Claude Code was not found on this computer. Install it, then try again.');
  const isScript = /\.(cmd|bat)$/i.test(file);
  return spawn(file, args, {
    windowsHide: true,
    ...options,
    env: { ...claudeEnv(), ...options.env, ...(isScript && { NoDefaultCurrentDirectoryInExePath: '1' }) },
  });
}

function isRunnable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
