import { ChildProcess, spawn } from 'child_process';
import * as path from 'path';

export function killTree(proc: ChildProcess): void {
  if (process.platform === 'win32' && proc.pid) {
    spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => proc.kill());
  } else {
    proc.kill('SIGKILL');
  }
}
