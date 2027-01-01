import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeManager } from '../../claude/manager';
import { installClaude } from '../e2e/claude-shim';

const project = path.join(os.homedir(), 'engine-project');

const nextEvent = (manager: ClaudeManager, event: string, id: string) =>
  new Promise<any>((resolve) => {
    const listener = (data: any) => {
      if (data.terminalSessionId !== id || data.message?.partial) return;
      manager.off(event, listener);
      resolve(data);
    };
    manager.on(event, listener);
  });

describe('ClaudeManager', () => {
  let manager: ClaudeManager;

  const ask = async (id: string, message: string) => {
    const reply = nextEvent(manager, 'claude_message', id);
    const finished = nextEvent(manager, 'turn_finished', id);
    await manager.send(id, message);
    await finished;
    return (await reply).message.content.trim();
  };
  const open = (id: string, unrestricted = false) => manager.open({ id, directory: project, unrestricted });

  beforeAll(() => {
    fs.mkdirSync(project, { recursive: true });
    const pathKey = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!;
    process.env[pathKey] = installClaude(path.join(os.homedir(), 'bin')) + path.delimiter + process.env[pathKey];
  });

  afterEach(() => manager.stopAll());

  it('closes an idle process and resumes the conversation later', async () => {
    manager = new ClaudeManager(200);
    const session = open('idle');
    const closed = nextEvent(manager, 'session_ended', 'idle');
    await ask('idle', 'Remember the number 33. Reply with exactly: ok');
    expect((await closed).error).toBeUndefined();
    expect(session.running).toBe(false);
    expect(await ask('idle', 'What number did I ask you to remember?')).toBe('33');
  });

  it('never closes a session that is waiting for approval', async () => {
    manager = new ClaudeManager(100);
    const session = open('waiting');
    const prompt = nextEvent(manager, 'permission_prompt', 'waiting');
    await manager.send('waiting', 'Use the Write tool to create wait.txt containing yes.');
    await prompt;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(session.running).toBe(true);
    expect(manager.pendingPrompts()).toHaveLength(1);
  });

  it('applies auto-approve rules without asking', async () => {
    manager = new ClaudeManager();
    manager.updateRules([{ tool: 'Write', action: 'allow' }]);
    open('rules');
    expect(await ask('rules', 'Use the Write tool to create rules.txt containing yes.')).toBe('done');
  });

  it('restarts with the new permission mode and keeps the conversation', async () => {
    manager = new ClaudeManager();
    open('mode');
    await ask('mode', 'Remember the number 8. Reply with exactly: ok');
    const ended = jest.fn();
    manager.on('session_ended', ended);
    open('mode', true);
    expect(await ask('mode', 'What number did I ask you to remember?')).toBe('8');
    expect(await ask('mode', 'Use the Write tool to create mode.txt containing yes.')).toBe('done');
    expect(ended).not.toHaveBeenCalled();
  });

  it('can interrupt a turn made of messages sent while Claude was working', async () => {
    manager = new ClaudeManager();
    const session = open('queue');
    await manager.send('queue', 'Reply with exactly: first');
    await manager.send('queue', 'Write an essay about rivers.');
    await manager.send('queue', 'Make the essay long.');
    await nextEvent(manager, 'turn_finished', 'queue');
    const essay = new Promise((resolve) => manager.on('claude_message', (data) => { if (/river/.test(data.message.content)) resolve(data); }));
    await essay;
    expect(session.busy).toBe(true);
    const finished = nextEvent(manager, 'turn_finished', 'queue');
    await manager.interrupt('queue');
    expect((await finished).subtype).toBe('error_during_execution');
    expect(session.busy).toBe(false);
  });

  it('completes the live text of an interrupted reply', async () => {
    manager = new ClaudeManager();
    open('cut');
    const partial = new Promise((resolve) => manager.once('claude_message', resolve));
    await manager.send('cut', 'Write an essay about rivers.');
    await partial;
    const final = nextEvent(manager, 'claude_message', 'cut');
    await manager.interrupt('cut');
    expect((await final).message).toMatchObject({ partial: false, content: expect.stringContaining('river') });
  });

  it('stops a process that ignores everything', async () => {
    manager = new ClaudeManager();
    const session = open('stuck');
    await manager.send('stuck', 'get stuck');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const started = Date.now();
    await manager.stopAll();
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(session.running).toBe(false);
    expect(await ask('stuck', 'Reply with exactly: back')).toBe('back');
  }, 15_000);

  it('keeps one process when a session is reopened under its Claude ID', async () => {
    manager = new ClaudeManager();
    const session = open('phone-made');
    await ask('phone-made', 'Remember the number 5. Reply with exactly: ok');
    const claudeId = session.claudeSessionId!;
    expect(open(claudeId)).toBe(session);
    expect(await ask(claudeId, 'What number did I ask you to remember?')).toBe('5');
    expect(open('phone-made')).toBe(session);
  });

  it('starts fresh when the first turn died before Claude saved it', async () => {
    manager = new ClaudeManager();
    open('early');
    const ended = nextEvent(manager, 'session_ended', 'early');
    await manager.send('early', 'die before saving');
    await ended;
    expect(await ask('early', 'Reply with exactly: fresh')).toBe('fresh');
  });

  it('rejects directories outside the home folder', () => {
    manager = new ClaudeManager();
    const sibling = `${os.homedir()}-other`;
    for (const directory of [path.dirname(os.homedir()), sibling, '~/../elsewhere', '~/a;b']) {
      expect(() => manager.open({ id: 'bad', directory, unrestricted: false })).toThrow(/Invalid directory/);
    }
  });
});
