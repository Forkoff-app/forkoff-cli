import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { killTree } from '../../claude/kill-tree';
import { installClaude, LIVE, liveTranscripts } from './claude-shim';

const ROOT = path.resolve(__dirname, '../../..');

export class CliUnderTest {
  readonly deviceId = `e2e-cli-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  readonly home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forkoff-e2e-'));
  readonly project = path.join(this.home, 'project');
  url = '';
  output = '';
  private proc: ChildProcess | null = null;

  async start(extraEnv: NodeJS.ProcessEnv = {}, relayUrl?: string, saved: Record<string, unknown> = {}): Promise<void> {
    this.output = '';
    const port = await freePort();
    this.url = relayUrl ?? `http://127.0.0.1:${port}`;
    const appData = path.join(this.home, 'AppData');
    const configDir = process.platform === 'win32' ? path.join(appData, 'forkoff-cli') : path.join(this.home, '.config', 'forkoff-cli');
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(this.project, { recursive: true });
    fs.mkdirSync(path.join(this.home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({
      deviceId: this.deviceId,
      startupEnabled: false,
      ...saved,
      ...(relayUrl ? { relayMode: 'cloud', wsUrl: relayUrl } : { relayMode: 'local', relayPort: port }),
    }));

    const bin = installClaude(path.join(this.home, 'bin'));
    const inherited = { ...process.env };
    const pathKey = Object.keys(inherited).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
    this.proc = spawn(process.execPath, [
      '-r', 'ts-node/register/transpile-only',
      '-r', path.join(__dirname, 'keytar-stub.js'),
      path.join(ROOT, 'src', 'index.ts'), 'pair', ...(relayUrl ? [] : ['--local']),
    ], {
      cwd: ROOT,
      env: { ...inherited, HOME: this.home, USERPROFILE: this.home, APPDATA: appData, [pathKey]: bin + path.delimiter + inherited[pathKey], ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc.stdout!.on('data', (data) => { this.output += data; });
    this.proc.stderr!.on('data', (data) => { this.output += data; });
    await this.until(() => this.output.includes('Waiting for mobile app'), 'a pairing code');
  }

  get pairingCode(): string {
    return this.output.match(/[A-F0-9]{8}(-[A-Z2-7]{4}){4}/)?.[0] ?? '';
  }

  online(): Promise<void> {
    return this.until(() => this.output.includes('Device is now online'), 'the CLI to come online');
  }

  savedConfig(): Record<string, unknown> {
    const configDir = process.platform === 'win32' ? path.join(this.home, 'AppData', 'forkoff-cli') : path.join(this.home, '.config', 'forkoff-cli');
    return JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'));
  }

  runs(): Array<{ pid: number; args: string[]; env: string[] }> {
    const log = path.join(this.home, 'claude-runs.jsonl');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  }

  exited(): Promise<void> {
    return new Promise((resolve) => { this.proc!.exitCode === null ? this.proc!.once('close', () => resolve()) : resolve(); });
  }

  async stop(keepHome = false): Promise<void> {
    const proc = this.proc;
    if (proc && proc.exitCode === null) {
      await new Promise((resolve) => { proc.once('close', resolve); process.platform === 'win32' ? killTree(proc) : proc.kill('SIGINT'); });
    }
    if (keepHome) return;
    fs.rmSync(this.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (LIVE) fs.rmSync(liveTranscripts(this.project), { recursive: true, force: true });
  }

  private async until(ready: () => boolean, description: string): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!ready()) {
      if (Date.now() > deadline || this.proc?.exitCode !== null) throw new Error(`Gave up waiting for ${description}:\n${this.output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
