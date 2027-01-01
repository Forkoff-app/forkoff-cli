import { EventEmitter } from 'events';
import { ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import spawn from 'cross-spawn';
import { claudeEnv } from './environment';
import { killTree } from './kill-tree';
import { PermissionRules } from './permission-rules';
import { ClaudeProtocol, PermissionAsk, UserContent } from './protocol';
import { summarizeTool, taskProgress } from './tool-events';

const PARTIAL_INTERVAL_MS = 100;
const STOP_GRACE_MS = 3_000;
const STOP_DEADLINE_MS = 5_000;

export interface SessionOptions {
  id: string;
  directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
}

export interface PermissionPrompt {
  promptId: string;
  terminalSessionId: string;
  sessionKey: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
  timestamp: string;
}

export interface PermissionAnswer {
  decision: 'allow' | 'deny';
  reason?: string;
  answers?: Record<string, string>;
}

interface LiveMessage {
  id: string;
  text: string;
  thinking: string;
  thinkingId: string;
  sentAt: number;
}

export class ClaudeSession extends EventEmitter {
  id: string;
  readonly aliases = new Set<string>();
  readonly directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
  busy = false;
  lastActive = Date.now();

  private proc: ChildProcess | null = null;
  private protocol: ClaudeProtocol | null = null;
  private asks = new Map<string, { ask: PermissionAsk; askedAt: string }>();
  private live: LiveMessage | null = null;
  private resumable: boolean;
  private quiet = false;
  private closing: Promise<void> | null = null;

  constructor(options: SessionOptions, private rules: PermissionRules) {
    super();
    this.id = options.id;
    this.directory = options.directory;
    this.claudeSessionId = options.claudeSessionId;
    this.unrestricted = options.unrestricted;
    this.resumable = !!options.claudeSessionId;
  }

  get running(): boolean {
    return this.proc !== null;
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
    if (this.unrestricted) args.push('--dangerously-skip-permissions');

    const proc = spawn('claude', args, { cwd: this.directory, env: claudeEnv(), stdio: 'pipe', windowsHide: true });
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
    protocol.request('initialize').catch(() => undefined);
  }

  async send(content: UserContent): Promise<boolean> {
    await this.closing;
    this.start();
    this.touch();
    const sent = this.protocol!.sendUser(content);
    this.busy ||= sent;
    return sent;
  }

  async interrupt(): Promise<void> {
    await this.protocol?.request('interrupt');
  }

  respond(promptId: string, answer: PermissionAnswer): boolean {
    const entry = this.asks.get(promptId);
    if (!entry || !this.protocol) return false;
    this.asks.delete(promptId);
    this.touch();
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
    this.flushLive();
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
  }

  private cancelAsk(requestId: string): void {
    this.withdraw([...this.asks].filter(([, { ask }]) => ask.requestId === requestId).map(([promptId]) => promptId));
  }

  private withdraw(promptIds: string[]): void {
    promptIds.forEach((promptId) => this.asks.delete(promptId));
    if (promptIds.length) this.publish('permission_resolved', { promptIds });
  }

  private handle(message: any): void {
    this.touch();
    if (message.session_id && message.session_id !== this.claudeSessionId) {
      this.claudeSessionId = message.session_id;
      this.publish('session_id_captured', { sessionId: message.session_id, directory: this.directory });
    }
    if (message.type === 'assistant' || message.type === 'result') this.resumable = true;
    if (message.type === 'system' && message.subtype === 'init') this.busy = true;
    if (message.type === 'stream_event' && !message.parent_tool_use_id) this.handleStream(message.event);
    else if (message.type === 'assistant') this.handleAssistant(message);
    else if (message.type === 'result') this.handleResult(message);
  }

  private handleStream(event: any): void {
    if (event.type === 'message_start') {
      this.busy = true;
      this.flushLive();
      this.live = { id: event.message.id, text: '', thinking: '', thinkingId: '', sentAt: 0 };
      return;
    }
    const live = this.live;
    if (!live) return;
    if (event.delta?.type === 'thinking_delta') {
      live.thinkingId = `${live.id}-${event.index}`;
      live.thinking += event.delta.thinking ?? '';
    } else if (event.delta?.type === 'text_delta') {
      live.text += event.delta.text;
    } else if (event.type === 'content_block_stop') {
      this.finishThinking(live);
      return;
    } else if (event.type === 'message_stop') {
      this.flushLive();
      return;
    } else {
      return;
    }
    if (Date.now() - live.sentAt < PARTIAL_INTERVAL_MS) return;
    live.sentAt = Date.now();
    this.publishThinking(live, true);
    if (live.text) this.publishText(live, true);
  }

  private publishThinking(live: LiveMessage, partial: boolean): void {
    if (!live.thinking) return;
    this.publish('thinking_content', { thinkingId: live.thinkingId, content: live.thinking, partial });
    live.thinking = '';
  }

  private finishThinking(live: LiveMessage): void {
    if (!live.thinkingId) return;
    this.publishThinking(live, true);
    this.publish('thinking_content', { thinkingId: live.thinkingId, content: '', partial: false });
    live.thinkingId = '';
  }

  private publishText(live: LiveMessage, partial: boolean): void {
    this.publish('claude_message', { message: { id: live.id, type: 'assistant', content: live.text, partial } });
  }

  private flushLive(): void {
    const live = this.live;
    this.live = null;
    if (!live) return;
    this.finishThinking(live);
    if (live.text) this.publishText(live, false);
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
    this.flushLive();
    this.publish('token_usage', {
      usage: { inputTokens: message.usage?.input_tokens ?? 0, outputTokens: message.usage?.output_tokens ?? 0 },
    });
    this.publish('turn_finished', { subtype: message.subtype });
  }
}
