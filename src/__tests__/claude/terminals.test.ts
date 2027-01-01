import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { summarizeAgents } from '../../claude/agents';
import { toContent } from '../../claude/attachments';
import { installHook, removeHooks } from '../../claude/hooks';
import { TerminalPrompts } from '../../claude/terminal-prompts';

describe('TerminalPrompts', () => {
  let prompts: TerminalPrompts;
  let url: string;

  const post = (body: unknown, token = 'secret', signal?: AbortSignal) =>
    fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal });
  const request = { session_id: 'terminal-1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } };
  const nextPrompt = () => new Promise<any>((resolve) => prompts.once('prompt', resolve));

  beforeEach(async () => {
    prompts = new TerminalPrompts('secret', (id) => id === 'ours');
    url = `http://127.0.0.1:${await prompts.start(0)}/forkoff/permission`;
  });
  afterEach(() => prompts.stop());

  it('relays a request and returns the answer', async () => {
    const asked = nextPrompt();
    const response = post(request);
    const prompt = await asked;
    expect(prompt).toMatchObject({ sessionKey: 'terminal-1', toolName: 'Bash', toolInput: { command: 'ls' } });
    expect(prompts.respond(prompt.promptId, { decision: 'deny', reason: 'not now' })).toBe(true);
    expect(await (await response).json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'not now' } },
    });
    expect(prompts.respond(prompt.promptId, { decision: 'allow' })).toBe(false);
  });

  it('carries answers to a question', async () => {
    const asked = nextPrompt();
    const response = post({ ...request, tool_name: 'AskUserQuestion', tool_input: { questions: [] } });
    prompts.respond((await asked).promptId, { decision: 'allow', answers: { Drink: 'Tea' } });
    const body = (await (await response).json()) as any;
    expect(body.hookSpecificOutput.decision).toEqual({ behavior: 'allow', updatedInput: { questions: [], answers: { Drink: 'Tea' } } });
  });

  it('withdraws the request when it is answered in the terminal', async () => {
    const asked = nextPrompt();
    const controller = new AbortController();
    const response = post(request, 'secret', controller.signal).catch(() => undefined);
    await asked;
    const withdrawn = new Promise((resolve) => prompts.once('withdrawn', resolve));
    controller.abort();
    expect(await withdrawn).toBe('terminal-1');
    expect(prompts.pendingPrompts()).toEqual([]);
    await response;
  });

  it('survives a request that is cut off', async () => {
    const { port } = new URL(url);
    await new Promise<void>((resolve) => {
      const socket = net.connect(Number(port), '127.0.0.1', () => {
        socket.write('POST /forkoff/permission HTTP/1.1\r\nhost: x\r\nauthorization: Bearer secret\r\ncontent-length: 500\r\n\r\n{');
        setTimeout(() => { socket.destroy(); setTimeout(resolve, 100); }, 100);
      });
    });
    expect((await post(request, 'wrong')).status).toBe(404);
  });

  it('leaves phone sessions, malformed input and strangers alone', async () => {
    const asked = jest.fn();
    prompts.on('prompt', asked);
    expect(await (await post({ ...request, session_id: 'ours' })).json()).toEqual({});
    expect(await (await post('nonsense')).json()).toEqual({});
    expect((await post(request, 'wrong')).status).toBe(404);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('installHook', () => {
  it('adds one hook, keeps the rest and removes only its own', () => {
    const file = path.join(os.homedir(), 'hook-settings.json');
    const own = { hooks: [{ type: 'command', command: 'mine.sh' }] };
    fs.writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { PermissionRequest: [own] } }));
    installHook(1234, 'token', file);
    installHook(1234, 'token', file);
    const installed = JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PermissionRequest;
    expect(installed).toHaveLength(2);
    expect(installed[1].hooks[0]).toMatchObject({ type: 'http', url: 'http://127.0.0.1:1234/forkoff/permission' });
    removeHooks(file);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'opus', hooks: { PermissionRequest: [own] } });
  });
});

describe('summarizeAgents', () => {
  it('merges phone, terminal and background sessions without repeats', () => {
    const phone: any = { id: 'p', claudeSessionId: 'c1', directory: '/a', status: 'needs_you' };
    const summary = summarizeAgents([phone], [
      { sessionId: 'c1', cwd: '/a', kind: 'interactive', status: 'busy' },
      { sessionId: 'c2', cwd: '/b', kind: 'interactive', status: 'busy', name: 'two' },
      { sessionId: 'c3', cwd: '/c', kind: 'background', status: 'waiting', state: 'blocked' },
      { sessionId: 'c4', cwd: '/d', kind: 'background', status: 'idle', state: 'done' },
      { id: 'broken' },
    ]);
    expect(summary.map(({ sessionKey, kind, status }) => [sessionKey, kind, status])).toEqual([
      ['p', 'phone', 'needs_you'], ['c2', 'terminal', 'working'], ['c3', 'background', 'needs_you'], ['c4', 'background', 'done'],
    ]);
  });
});

describe('toContent', () => {
  const image = { mediaType: 'image/png', data: 'aGk=' };

  it('puts images before the text', () => {
    expect(toContent('hi', undefined)).toBe('hi');
    expect(toContent('hi', [image])).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }, { type: 'text', text: 'hi' },
    ]);
  });

  it.each([
    ['too many', Array(5).fill(image)],
    ['wrong type', [{ mediaType: 'image/svg+xml', data: 'x' }]],
    ['too large', [{ mediaType: 'image/png', data: 'x'.repeat(5_000_000) }]],
    ['not a list', 'image'],
  ])('rejects attachments that are %s', (_reason, attachments) => {
    expect(() => toContent('hi', attachments)).toThrow();
  });
});
