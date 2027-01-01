import { EventEmitter } from 'events';
import { ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import spawn from 'cross-spawn';
import { claudeEnv } from './environment';
import { killTree } from './kill-tree';
import { LiveReply } from './live-reply';
import { PermissionRules } from './permission-rules';
import { ClaudeProtocol, PermissionAsk, UserContent } from './protocol';
import { summarizeTool, taskProgress } from './tool-events';
import { PermissionAnswer, PermissionPrompt, SessionCatalog, SessionOptions, SessionSettings, SessionStatus } from './types';

const STOP_GRACE_MS = 3_000;
const STOP_DEADLINE_MS = 5_000;

export class ClaudeSession extends EventEmitter {
  id: string;
  readonly aliases = new Set<string>();
  readonly directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
  busy = false;
  lastActive = Date.now();
  settings: SessionSettings = { permissionMode: 'default' };

  private proc: ChildProcess | null = null;
  private protocol: ClaudeProtocol | null = null;
  private asks = new Map<string, { ask: PermissionAsk; askedAt: string }>();
  private live = new LiveReply((event, payload) => this.publish(event, payload));
  private workingDirectory: string;
  private catalog: Pick<SessionCatalog, 'models' | 'commands'> = { models: [], commands: [] };
  private lastStatus: SessionStatus = 'idle';
  private resumable: boolean;
  private worktree: boolean;
  private quiet = false;
  private closing: Promise<void> | null = null;

  constructor(options: SessionOptions, private rules: PermissionRules) {
    super();
    this.id = options.id;
    this.directory = options.directory;
    this.claudeSessionId = options.claudeSessionId;
    this.unrestricted = options.unrestricted;
    this.resumable = !!options.claudeSessionId;
    this.worktree = !!options.worktree && !options.claudeSessionId;
    this.workingDirectory = options.directory;
  }

  get running(): boolean {
    return this.proc !== null;
  }

  get status(): SessionStatus {
    if (this.asks.size) return 'needs_you';
    return this.busy ? 'working' : 'idle';
  }

  get options(): SessionCatalog {
    return { ...this.catalog, ...this.settings };
  }

  runsIn(directory: string): boolean {
    return this.directory === directory || this.workingDirectory === directory;
  }

  get prompts(): PermissionPrompt[] {
    return [...this.asks].map(([promptId, { ask, askedAt }]) => ({
      promptId,
      terminalSessionId: this.id,
      sessionKey: this.id,
      toolName: ask.toolName,
      toolInput: ask.toolInput,
      toolUseId: ask.toolUseId,
      timestamp: askedAt,
    }));
  }

  isKnownAs(key: string): boolean {
    return this.id === key || this.claudeSessionId === key || this.aliases.has(key);
  }

  rename(id: string): void {
    this.aliases.add(this.id);
    this.id = id;
  }

  start(): void {
    if (this.proc) return;
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
    ];
    if (this.claudeSessionId && this.resumable) args.push('--resume', this.claudeSessionId);
    else if (this.worktree) args.push('--worktree');
    if (this.settings.model) args.push('--model', this.settings.model);
    if (this.unrestricted) args.push('--dangerously-skip-permissions');
    else args.push('--permission-mode', this.settings.permissionMode);

    const proc = spawn('claude', args, {
      cwd: this.workingDirectory,
      env: { ...claudeEnv(), CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true' },
      stdio: 'pipe',
      windowsHide: true,
    });
    const protocol = new ClaudeProtocol(proc);
    this.proc = proc;
    this.protocol = protocol;
    this.quiet = false;

    let errorOutput = '';
    proc.stderr!.on('data', (data: Buffer) => { errorOutput = (errorOutput + data).slice(-2_000); });
    proc.once('error', (error) => { errorOutput = error.message; this.finish(proc, 1, errorOutput); });
    proc.once('close', (code) => this.finish(proc, code ?? 1, errorOutput));
    protocol.on('message', (message) => this.handle(message));
    protocol.on('ask', (ask: PermissionAsk) => this.handleAsk(ask));
    protocol.on('ask_cancelled', (requestId: string) => this.cancelAsk(requestId));
    protocol.request('initialize').then((reply) => this.describe(reply)).catch(() => undefined);
  }

  async send(content: UserContent): Promise<boolean> {
    await this.closing;
    this.start();
    this.touch();
    const sent = this.protocol!.sendUser(content);
    this.busy ||= sent;
    this.noteStatus();
    return sent;
  }

  async configure(changes: Partial<SessionSettings>): Promise<void> {
    if (changes.model && changes.model !== this.settings.model) {
      await this.protocol?.request('set_model', { model: changes.model });
      this.settings.model = changes.model;
    }
    if (changes.permissionMode && changes.permissionMode !== this.settings.permissionMode) {
      if (!this.unrestricted) await this.protocol?.request('set_permission_mode', { mode: changes.permissionMode });
      this.settings.permissionMode = changes.permissionMode;
    }
    this.publish('session_options', { ...this.options });
  }

  async rewind(messageId: string): Promise<void> {
    await this.closing;
    this.start();
    this.touch();
    const result = await this.protocol!.request('rewind_files', { user_message_id: messageId });
    if (!result?.canRewind) throw new Error(result?.error || 'Claude has no saved files for that message.');
  }

  private describe(reply: any): void {
    this.catalog = {
      models: (reply?.models ?? []).map(({ value, displayName, description }: any) => ({ value, displayName, description })),
      commands: (reply?.commands ?? []).map(({ name, description, argumentHint }: any) => ({ name, description, argumentHint })),
    };
    this.publish('session_options', { ...this.options });
  }

  private noteStatus(): void {
    if (this.status === this.lastStatus) return;
    this.lastStatus = this.status;
    this.publish('status_changed', {});
  }

  async interrupt(): Promise<void> {
    await this.protocol?.request('interrupt');
  }

  respond(promptId: string, answer: PermissionAnswer): boolean {
    const entry = this.asks.get(promptId);
    if (!entry || !this.protocol) return false;
    this.asks.delete(promptId);
    this.touch();
    this.noteStatus();
    const { ask } = entry;
    return this.protocol.answer(ask.requestId, answer.decision === 'allow'
      ? { behavior: 'allow', updatedInput: answer.answers ? { ...ask.toolInput, answers: answer.answers } : ask.toolInput }
      : { behavior: 'deny', message: answer.reason || 'Denied from the ForkOff app' });
  }

  stop(options: { quiet?: boolean } = {}): Promise<void> {
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.quiet ||= !!options.quiet;
    this.closing ??= new Promise<void>((resolve) => {
      const force = setTimeout(() => killTree(proc), STOP_GRACE_MS);
      const deadline = setTimeout(() => this.finish(proc, 1, ''), STOP_DEADLINE_MS);
      this.once('closed', () => {
        clearTimeout(force);
        clearTimeout(deadline);
        this.closing = null;
        resolve();
      });
      this.interrupt().catch(() => undefined);
      proc.stdin!.end();
    });
    return this.closing;
  }

  private touch(): void {
    this.lastActive = Date.now();
  }

  private publish(event: string, payload: Record<string, unknown>): void {
    this.emit('event', event, { terminalSessionId: this.id, sessionKey: this.id, claudeSessionId: this.claudeSessionId, ...payload });
  }

  private finish(proc: ChildProcess, exitCode: number, errorOutput: string): void {
    if (this.proc !== proc) return;
    const interruptedTurn = this.busy && !this.closing;
    this.live.finish();
    this.withdraw([...this.asks.keys()]);
    this.proc = null;
    this.protocol = null;
    this.busy = false;
    if (/No conversation found/i.test(errorOutput)) this.resumable = false;
    if (!this.quiet) {
      this.publish('session_ended', {
        directory: this.directory,
        exitCode,
        error: interruptedTurn ? errorOutput.trim() || `Claude exited with code ${exitCode}` : undefined,
      });
    }
    this.noteStatus();
    this.emit('closed');
  }

  private handleAsk(ask: PermissionAsk): void {
    if (this.unrestricted && ask.toolName !== 'AskUserQuestion' || this.rules.allows(ask.toolName, ask.toolInput)) {
      this.protocol?.answer(ask.requestId, { behavior: 'allow', updatedInput: ask.toolInput });
      return;
    }
    const promptId = randomUUID();
    this.asks.set(promptId, { ask, askedAt: new Date().toISOString() });
    this.emit('event', 'permission_prompt', this.prompts.find((prompt) => prompt.promptId === promptId));
    this.noteStatus();
  }

  private cancelAsk(requestId: string): void {
    this.withdraw([...this.asks].filter(([, { ask }]) => ask.requestId === requestId).map(([promptId]) => promptId));
  }

  private withdraw(promptIds: string[]): void {
    promptIds.forEach((promptId) => this.asks.delete(promptId));
    if (!promptIds.length) return;
    this.publish('permissions_changed', { prompts: this.prompts });
    this.noteStatus();
  }

  private handle(message: any): void {
    this.touch();
    if (message.session_id && message.session_id !== this.claudeSessionId) {
      this.claudeSessionId = message.session_id;
      this.publish('session_id_captured', { sessionId: message.session_id, directory: this.directory });
    }
    if (message.type === 'assistant' || message.type === 'result') this.resumable = true;
    if (message.type === 'system' && message.subtype === 'init') {
      this.busy = true;
      this.workingDirectory = message.cwd || this.workingDirectory;
      this.worktree = false;
    }
    if (message.type === 'stream_event' && !message.parent_tool_use_id) this.live.handle(message.event);
    else if (message.type === 'assistant') this.handleAssistant(message);
    else if (message.type === 'result') this.handleResult(message);
  }

  private handleAssistant(message: any): void {
    for (const block of message.message?.content ?? []) {
      if (block.type !== 'tool_use') continue;
      this.publish('tool_activity', { toolName: block.name, toolId: block.id, inputSummary: summarizeTool(block.input) });
      const progress = taskProgress(block);
      if (progress) this.publish('task_progress', progress);
    }
  }

  private handleResult(message: any): void {
    this.busy = false;
    this.live.finish();
    this.publish('token_usage', {
      usage: { inputTokens: message.usage?.input_tokens ?? 0, outputTokens: message.usage?.output_tokens ?? 0 },
    });
    this.publish('turn_finished', { subtype: message.subtype });
    this.noteStatus();
  }
}
