import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const LIVE = process.env.FORKOFF_E2E_CLAUDE === 'real';

const REAL_HOME = process.env.FORKOFF_REAL_HOME ?? '';
const LIVE_FLAGS = '--model haiku --permission-mode manual --setting-sources project';

export function installClaude(directory: string): string {
  fs.mkdirSync(directory, { recursive: true });
  const target = LIVE
    ? { command: `"${realClaude()}" ${LIVE_FLAGS}`, home: REAL_HOME }
    : { command: `"${process.execPath}" "${path.join(__dirname, 'fake-claude.js')}"`, home: '' };
  const windows = target.home ? `set "USERPROFILE=${target.home}"\r\nset "HOME=${target.home}"\r\n` : '';
  const unix = target.home ? `export HOME="${target.home}"\n` : '';
  fs.writeFileSync(path.join(directory, 'claude.cmd'), `@echo off\r\n${windows}${target.command} %*\r\n`);
  fs.writeFileSync(path.join(directory, 'claude'), `#!/bin/sh\n${unix}exec ${target.command} "$@"\n`, { mode: 0o755 });
  return directory;
}

export function liveTranscripts(project: string): string {
  return path.join(REAL_HOME, '.claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'));
}

function realClaude(): string {
  const [finder, name] = process.platform === 'win32' ? ['where', 'claude'] : ['which', 'claude'];
  const found = execFileSync(finder, [name], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  return found.find((candidate) => /\.(exe|cmd)$/i.test(candidate)) ?? found[0];
}
