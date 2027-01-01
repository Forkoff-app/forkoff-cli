import { ChildProcess, spawn } from 'child_process';

export function killTree(proc: ChildProcess): void {
  if (process.platform === 'win32' && proc.pid) {
    spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => proc.kill());
  } else {
    proc.kill('SIGKILL');
  }
}
