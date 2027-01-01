import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findOnPath } from '../../claude/command';

const name = process.platform === 'win32' ? 'claude.cmd' : 'claude';
const plant = (folder: string) => {
  const file = path.join(os.homedir(), folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '', { mode: 0o755 });
  return file;
};

it('never runs a claude that lies in the current folder', () => {
  const before = process.cwd();
  const installed = plant('installed');
  process.chdir(path.dirname(plant('project')));
  try {
    expect(findOnPath('claude', { PATH: ['.', '', 'project'].join(path.delimiter) })).toBeNull();
    expect(findOnPath('claude', { Path: ['.', path.dirname(installed)].join(path.delimiter) })).toBe(installed);
  } finally {
    process.chdir(before);
  }
});
