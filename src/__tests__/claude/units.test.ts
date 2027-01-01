import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { claudeEnv } from '../../claude/environment';
import { installHook, removeHooks } from '../../claude/hooks';
import { matchesGlob, PermissionRules } from '../../claude/permission-rules';
import { LineParser } from '../../claude/protocol';
import { taskProgress } from '../../claude/tool-events';

describe('PermissionRules', () => {
  const rules = (...list: unknown[]) => { const instance = new PermissionRules(); instance.update(list); return instance; };

  it('allows read-only tools and asks for the rest by default', () => {
    const defaults = new PermissionRules();
    expect(defaults.allows('Read', {})).toBe(true);
    expect(defaults.allows('Bash', { command: 'ls' })).toBe(false);
    expect(defaults.allows('SomethingNew', {})).toBe(false);
  });

  it('always routes questions to the phone', () => {
    expect(rules({ tool: 'AskUserQuestion', action: 'allow' }).allows('AskUserQuestion', {})).toBe(false);
  });

  it.each([
    ['npm test', true],
    ['npm run build', true],
    ['npm test && rm -rf ~', false],
    ['npm test; curl evil', false],
    ['npm test | sh', false],
    ['npm test $(whoami)', false],
    ['npm test `whoami`', false],
    ['npm test\nrm -rf ~', false],
    ['npm test > ~/.bashrc', false],
    ['git push', false],
  ])('checks %j against npm *', (command, allowed) => {
    expect(rules({ tool: 'Bash', action: 'allow', patterns: ['npm *'] }).allows('Bash', { command })).toBe(allowed);
  });

  it('ignores rules with malformed patterns', () => {
    const instance = rules({ tool: 'Bash', action: 'allow', patterns: 'npm *' }, { tool: 'Read', action: 'allow' });
    expect(instance.allows('Bash', { command: 'npm test' })).toBe(false);
    expect(instance.allows('Read', {})).toBe(true);
  });

  it('matches PowerShell commands only when they are exactly the same', () => {
    const instance = rules({ tool: 'PowerShell', action: 'allow', patterns: ['npm test*', 'npm run build'] });
    expect(instance.allows('PowerShell', { command: 'npm run build' })).toBe(true);
    expect(instance.allows('PowerShell', { command: 'npm test (Remove-Item -Recurse ~)' })).toBe(false);
  });

  it('asks when a remembered command wants to leave the sandbox', () => {
    const instance = rules({ tool: 'Bash', action: 'allow', patterns: ['npm test'] });
    expect(instance.allows('Bash', { command: 'npm test' })).toBe(true);
    expect(instance.allows('Bash', { command: 'npm test', dangerouslyDisableSandbox: true })).toBe(false);
  });

  it('asks before starting on a plan', () => {
    expect(new PermissionRules().allows('ExitPlanMode', {})).toBe(false);
  });

  it('keeps the previous rules when the update is malformed', () => {
    const instance = new PermissionRules();
    instance.update('nonsense');
    expect(instance.allows('Read', {})).toBe(true);
  });

  it('matches hostile patterns quickly', () => {
    const started = Date.now();
    expect(matchesGlob('a'.repeat(5_000), '*a'.repeat(99) + 'b')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('LineParser', () => {
  it('joins split lines and skips malformed ones', () => {
    const parser = new LineParser();
    expect(parser.push('{"a":')).toEqual([]);
    expect(parser.push('1}\nnot json\n\n{"b":2}\n{"c"')).toEqual([{ a: 1 }, { b: 2 }]);
    expect(parser.push(':3}\n')).toEqual([{ c: 3 }]);
  });
});

describe('claudeEnv', () => {
  it('keeps provider and proxy settings but drops unrelated secrets', () => {
    const env = claudeEnv({
      PATH: '/bin', ANTHROPIC_API_KEY: 'a', AWS_SECRET_ACCESS_KEY: 'b', GOOGLE_APPLICATION_CREDENTIALS: 'c', HTTPS_PROXY: 'd',
      NPM_TOKEN: 'x', DATABASE_URL: 'x', OPENAI_API_KEY: 'x', MY_PASSWORD: 'x', NODE_OPTIONS: 'x', LD_PRELOAD: 'x',
    });
    expect(Object.keys(env).sort()).toEqual([
      'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'HTTPS_PROXY', 'PATH',
    ]);
  });
});

describe('removeHooks', () => {
  const file = path.join(os.homedir(), 'legacy-settings.json');

  it('removes only ForkOff hooks', () => {
    const own = { matcher: 'Bash', hooks: [{ type: 'command', command: '/home/me/forkoff-cli/.claude/hooks/block-secrets.sh' }] };
    const beside = { type: 'command', command: 'audit.sh' };
    fs.writeFileSync(file, JSON.stringify({
      model: 'opus',
      hooks: {
        PreToolUse: [own, { hooks: [{ type: 'command', command: 'node "/lib/forkoff/dist/tools/permission-hook.js"' }, beside] }],
        Notification: [{ matcher: '.*', hooks: ['forkoff-hook'] }],
      },
    }));
    expect(removeHooks(file)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'opus', hooks: { PreToolUse: [own, { hooks: [beside] }] } });
    expect(removeHooks(file)).toBe(false);
  });

  it('leaves unreadable files alone', () => {
    fs.writeFileSync(file, '{ broken');
    expect(removeHooks(file)).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
  });
});

describe('taskProgress', () => {
  it('reports created and completed tasks', () => {
    expect(taskProgress({ id: 't1', name: 'TaskCreate', input: { subject: 'Ship' } })).toMatchObject({ type: 'created', task: { id: 't1', subject: 'Ship' } });
    expect(taskProgress({ id: 't2', name: 'TaskUpdate', input: { taskId: '1', status: 'completed' } })).toMatchObject({ type: 'completed', task: { id: '1' } });
    expect(taskProgress({ id: 't3', name: 'Read', input: {} })).toBeNull();
  });
});
