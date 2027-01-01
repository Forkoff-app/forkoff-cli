import * as fs from 'fs';
import * as path from 'path';
import { LIVE } from './claude-shim';
import { CliUnderTest } from './cli';
import { Phone } from './phone';

jest.mock('keytar', () => ({ getPassword: async () => null, setPassword: async () => undefined, deletePassword: async () => true }));
jest.setTimeout(60_000);

describe(`phone to Claude, ${LIVE ? 'live' : 'scripted'}`, () => {
  const cli = new CliUnderTest();
  const scripted = LIVE ? it.skip : it;
  let phone: Phone;
  let sessions = 0;

  const openSession = async (options: Record<string, unknown> = {}) => {
    const id = `session-${++sessions}`;
    phone.send('claude_resume_session', { sessionKey: id, terminalSessionId: id, directory: cli.project, ...options });
    await phone.waitFor('claude_session_event', (data) => data.sessionKey === id && data.event.type === 'ready');
    return {
      id,
      say: (message: string) => {
        const from = phone.received.length;
        phone.send('user_message', { sessionKey: id, message });
        return {
          reply: async () => (await phone.waitFor('claude_message', (data) => mine(data, id) && !data.message.partial, { from })).message.content.trim(),
          firstWords: () => phone.waitFor('claude_message', (data) => mine(data, id) && data.message.partial, { from }),
          prompt: () => phone.waitFor('permission_prompt', (data) => data.terminalSessionId === id, { from }),
          finished: () => phone.waitFor('token_usage', (data) => data.terminalSessionId === id, { from }),
        };
      },
    };
  };
  const mine = (data: any, id: string) => data.terminalSessionId === id;
  const answer = (promptId: string, fields: Record<string, unknown>) => phone.send('permission_response', { promptId, ...fields });
  const file = (name: string) => path.join(cli.project, name);

  beforeAll(async () => {
    await cli.start({ ANTHROPIC_E2E_MARKER: '1', AWS_E2E_MARKER: '1', E2E_SECRET: '1' });
    phone = await Phone.create(`e2e-phone-${process.pid}`, cli.url, cli.deviceId);
    await phone.connect();
  });

  afterAll(async () => {
    phone?.disconnect();
    await cli.stop();
  });

  it('streams replies and keeps one process across turns', async () => {
    const session = await openSession();
    const first = session.say('Remember the number 47. Reply with exactly: ok');
    await first.firstWords();
    await first.finished();
    const second = session.say('What number did I ask you to remember? Reply with the number only.');
    expect(await second.reply()).toContain('47');
    await second.finished();
    if (!LIVE) expect(cli.runs()).toHaveLength(1);
  });

  it('creates the file only after approval', async () => {
    const session = await openSession();
    const turn = session.say('Use the Write tool to create approved.txt containing yes. Then reply with exactly: done');
    const prompt = await turn.prompt();
    expect(prompt.toolName).toBe('Write');
    expect(fs.existsSync(file('approved.txt'))).toBe(false);
    answer(prompt.promptId, { decision: 'allow' });
    await turn.finished();
    expect(fs.readFileSync(file('approved.txt'), 'utf8').trim()).toBe('yes');
  });

  it('blocks the tool when denied', async () => {
    const session = await openSession();
    const turn = session.say('Use the Write tool to create denied.txt containing no. If refused, do not retry and reply with exactly: refused');
    answer((await turn.prompt()).promptId, { decision: 'deny' });
    await turn.finished();
    expect(fs.existsSync(file('denied.txt'))).toBe(false);
  });

  it('answers a question from Claude', async () => {
    const session = await openSession();
    const turn = session.say('Use the AskUserQuestion tool to ask me one question: tea or coffee? Then reply with only my answer.');
    const prompt = await turn.prompt();
    expect(prompt.toolName).toBe('AskUserQuestion');
    const [question] = prompt.toolInput.questions;
    const choice = question.options[1].label;
    answer(prompt.promptId, { decision: 'allow', answers: { [question.question]: choice } });
    await turn.finished();
    expect((await turn.reply()).toLowerCase()).toContain(choice.toLowerCase());
  });

  it('interrupts a turn and carries on', async () => {
    const session = await openSession();
    const essay = session.say('Write a 600 word essay about rivers.');
    await essay.firstWords();
    phone.send('claude_abort', { sessionKey: session.id });
    await essay.finished();
    expect((await session.say('Reply with exactly: alive').reply()).toLowerCase()).toContain('alive');
  });

  it('keeps an approval open while the phone is away', async () => {
    const session = await openSession();
    const prompt = await session.say('Use the Write tool to create later.txt containing yes. Then reply with exactly: done').prompt();
    phone.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const from = phone.received.length;
    await phone.connect();
    const sync = await phone.waitFor('pending_permissions_sync', (data) => data.sessionKey === session.id, { from });
    expect(sync.prompts.map((item: any) => item.promptId)).toEqual([prompt.promptId]);
    answer(prompt.promptId, { decision: 'allow' });
    await phone.waitFor('token_usage', (data) => data.terminalSessionId === session.id, { from });
    expect(fs.existsSync(file('later.txt'))).toBe(true);
  });

  it('withdraws an approval when the turn is stopped', async () => {
    const session = await openSession();
    const turn = session.say('Use the Write tool to create withdrawn.txt containing yes. Then reply with exactly: done');
    const { promptId } = await turn.prompt();
    phone.send('claude_abort', { sessionKey: session.id });
    await phone.waitFor('permission_resolved', (data) => data.promptIds.includes(promptId));
    const from = phone.received.length;
    answer(promptId, { decision: 'allow', sessionKey: session.id });
    const event = await phone.waitFor('claude_session_event', (data) => data.sessionKey === session.id, { from });
    expect(event.event.message).toMatch(/no longer waiting/);
    expect(fs.existsSync(file('withdrawn.txt'))).toBe(false);
  });

  it('runs two sessions without mixing their approvals', async () => {
    const [one, two] = [await openSession(), await openSession()];
    const turns = [one, two].map((session, index) =>
      session.say(`Use the Write tool to create pair-${index}.txt containing yes. Then reply with exactly: done`));
    const prompts = await Promise.all(turns.map((turn) => turn.prompt()));
    answer(prompts[1].promptId, { decision: 'allow' });
    await turns[1].finished();
    expect([fs.existsSync(file('pair-0.txt')), fs.existsSync(file('pair-1.txt'))]).toEqual([false, true]);
    answer(prompts[0].promptId, { decision: 'allow' });
    await turns[0].finished();
    expect(fs.existsSync(file('pair-0.txt'))).toBe(true);
  });

  scripted('reports a crash and recovers on the next message', async () => {
    const session = await openSession();
    await session.say('Remember the number 12. Reply with exactly: ok').finished();
    session.say('crash now');
    const event = await phone.waitFor('claude_session_event', (data) => data.sessionKey === session.id && data.event.type === 'error');
    expect(event.event.message).toContain('simulated crash');
    expect(await session.say('What number did I ask you to remember?').reply()).toBe('12');
  });

  scripted('ignores malformed output', async () => {
    const session = await openSession();
    expect(await session.say('emit garbage then reply with exactly: fine').reply()).toBe('fine');
  });

  scripted('refuses a message to a session nobody took over', async () => {
    phone.send('user_message', { sessionKey: 'unknown', message: 'hello' });
    const event = await phone.waitFor('claude_session_event', (data) => data.sessionKey === 'unknown');
    expect(event.event.message).toMatch(/take over/);
  });

  scripted('passes provider credentials through and drops other secrets', () => {
    const { env } = cli.runs()[0];
    expect(env).toEqual(expect.arrayContaining(['ANTHROPIC_E2E_MARKER', 'AWS_E2E_MARKER']));
    expect(env).not.toContain('E2E_SECRET');
  });

  it('never sends session content in plaintext', () => {
    const plaintext = phone.received.filter(({ event }) => event.startsWith('plaintext:')).map(({ event }) => event);
    expect(new Set(plaintext)).toEqual(new Set(['plaintext:device_status']));
  });
});
