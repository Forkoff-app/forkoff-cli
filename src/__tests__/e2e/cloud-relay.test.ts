import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { CliUnderTest } from './cli';
import { Phone } from './phone';

jest.mock('keytar', () => ({ getPassword: async () => null, setPassword: async () => undefined, deletePassword: async () => true }));
jest.setTimeout(90_000);

const backend = process.env.FORKOFF_BACKEND_DIR;

(backend ? describe : describe.skip)('two machines and one phone through the cloud relay', () => {
  const machines = [new CliUnderTest(), new CliUnderTest()];
  let relay: ChildProcess;
  let relayOutput = '';
  let phone: Phone;

  const open = async (machine: CliUnderTest, id: string) => {
    phone.send('claude_resume_session', { sessionKey: id, terminalSessionId: id, directory: machine.project }, machine.deviceId);
    await phone.waitFor('claude_session_event', (data) => data.sessionKey === id && data.event.type === 'ready');
  };
  const requestFile = (machine: CliUnderTest, id: string, name: string) => {
    const from = phone.received.length;
    phone.send('user_message', { sessionKey: id, message: `Use the Write tool to create ${name} containing yes. Then reply with exactly: done` }, machine.deviceId);
    return phone.waitFor('permission_prompt', (data) => data.terminalSessionId === id, { from });
  };
  const until = async (ready: () => boolean, description: string, limit = 15_000) => {
    const deadline = Date.now() + limit;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`Gave up waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  beforeAll(async () => {
    relay = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'test/relay-server.ts'], { cwd: backend, stdio: ['ignore', 'pipe', 'pipe'] });
    relay.stdout!.on('data', (data) => { relayOutput += data; });
    relay.stderr!.on('data', (data) => { relayOutput += data; });
    await until(() => relayOutput.includes('RELAY_URL='), `the relay:\n${relayOutput}`, 45_000);
    const url = relayOutput.match(/RELAY_URL=(\S+)/)![1];
    await Promise.all(machines.map((machine) => machine.start({}, url)));
    phone = await Phone.create(`e2e-phone-${process.pid}`, url, machines[0].deviceId);
    await phone.connect({ secured: false });
    await phone.pair(machines[0].pairingCode);
    phone.disconnect();
    await phone.connect();
    await phone.pair(machines[1].pairingCode);
    await Promise.all(machines.map((machine) => machine.online()));
  });

  afterAll(async () => {
    phone?.disconnect();
    await Promise.all(machines.map((machine) => machine.stop()));
    relay?.kill();
  });

  it('answers approvals from both machines', async () => {
    for (const [index, machine] of machines.entries()) {
      const id = `both-${index}`;
      await open(machine, id);
      const prompt = await requestFile(machine, id, 'both.txt');
      expect(prompt.from).toBe(machine.deviceId);
      phone.send('permission_response', { promptId: prompt.promptId, decision: 'allow' }, machine.deviceId);
      await phone.waitFor('token_usage', (data) => data.terminalSessionId === id);
      expect(fs.existsSync(path.join(machine.project, 'both.txt'))).toBe(true);
    }
  });

  it('pushes an alert while the phone is away and accepts the answer after it returns', async () => {
    const [machine] = machines;
    phone.registerPush('ExponentPushToken[e2e]');
    await open(machine, 'away');
    phone.send('user_message', { sessionKey: 'away', message: 'Use the Write tool to create away.txt containing yes. Then reply with exactly: done' }, machine.deviceId);
    phone.disconnect();
    await until(() => relayOutput.includes('PUSH='), 'the push alert');
    expect(relayOutput).toContain('Claude needs you');
    expect(relayOutput).not.toContain('away.txt');

    const from = phone.received.length;
    await phone.connect();
    const sync = await phone.waitFor('pending_permissions_sync', (data) => data.sessionKey === 'away', { from });
    phone.send('permission_response', { promptId: sync.prompts[0].promptId, decision: 'allow' }, machine.deviceId);
    await phone.waitFor('token_usage', (data) => data.terminalSessionId === 'away', { from });
    expect(fs.existsSync(path.join(machine.project, 'away.txt'))).toBe(true);
  });

  it('stops when the phone unpairs it and pairs again with the old token still saved', async () => {
    const [machine] = machines;
    const from = phone.received.length;
    const before = machine.output.length;
    phone.sendRaw('unpair_device', { deviceId: machine.deviceId });
    await machine.exited();
    expect(machine.output.slice(before)).toContain('no longer paired with a phone');
    expect(machine.output.slice(before)).not.toContain('Waiting for mobile to reconnect');

    const saved = machine.savedConfig();
    expect(saved.relayToken).toBeTruthy();
    await machine.start({}, machine.url, saved);
    await phone.pair(machine.pairingCode);
    await machine.online();
    await phone.waitFor('claude_agents', (data) => data.from === machine.deviceId, { from });
  });

  it('keeps an open code usable when the phone unpairs first', async () => {
    const [machine] = machines;
    const saved = machine.savedConfig();
    await machine.stop(true);
    await machine.start({}, machine.url, saved);
    phone.sendRaw('unpair_device', { deviceId: machine.deviceId });
    await until(() => machine.savedConfig().pairedAt === null, 'the computer to notice');
    await phone.pair(machine.pairingCode);
    await machine.online();
  });

  it('pairs a computer whose saved token the relay has never seen', async () => {
    const machine = new CliUnderTest();
    machines.push(machine);
    await machine.start({}, machines[0].url, { relayToken: 'from-version-1', pairedAt: new Date().toISOString() });
    await phone.pair(machine.pairingCode);
    await machine.online();
  });
});
