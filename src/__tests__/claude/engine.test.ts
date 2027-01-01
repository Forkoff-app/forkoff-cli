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
    open('mode', true);
    expect(await ask('mode', 'What number did I ask you to remember?')).toBe('8');
    expect(await ask('mode', 'Use the Write tool to create mode.txt containing yes.')).toBe('done');
  });

  it('answers messages sent during a turn in order', async () => {
    manager = new ClaudeManager();
    open('queue');
    const replies: string[] = [];
    manager.on('claude_message', (data) => { if (!data.message.partial) replies.push(data.message.content.trim()); });
    await manager.send('queue', 'Reply with exactly: first');
    await manager.send('queue', 'Reply with exactly: second');
    while (replies.length < 2) await nextEvent(manager, 'turn_finished', 'queue');
    expect(replies).toEqual(['first', 'second']);
  });

  it('rejects directories outside the home folder', () => {
    manager = new ClaudeManager();
    const sibling = `${os.homedir()}-other`;
    for (const directory of [path.dirname(os.homedir()), sibling, '~/../elsewhere', '~/a;b']) {
      expect(() => manager.open({ id: 'bad', directory, unrestricted: false })).toThrow(/Invalid directory/);
    }
  });
});
