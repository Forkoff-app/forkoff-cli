import { EventEmitter } from 'events';
import { ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import spawn from 'cross-spawn';
import { claudeEnv } from './environment';
import { PermissionRules } from './permission-rules';
import { ClaudeProtocol, PermissionAsk, UserContent } from './protocol';
import { summarizeTool, taskProgress } from './tool-events';

const PARTIAL_INTERVAL_MS = 100;
const STOP_GRACE_MS = 3_000;

export interface SessionOptions {
  id: string;
  directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
}

export interface PermissionPrompt {
  promptId: string;
  terminalSessionId: string;
  sessionKey?: string;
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

export class ClaudeSession extends EventEmitter {
  readonly id: string;
  readonly directory: string;
  claudeSessionId?: string;
  unrestricted: boolean;
  busy = false;
  lastActive = Date.now();

  private proc: ChildProcess | null = null;
  private protocol: ClaudeProtocol | null = null;
  private asks = new Map<string, { ask: PermissionAsk; prompt: PermissionPrompt }>();
  private live: { id: string; text: string; sentAt: number } | null = null;
  private closing: Promise<void> | null = null;

  constructor(options: SessionOptions, private rules: PermissionRules) {
    super();
    this.id = options.id;
    this.directory = options.directory;
    this.claudeSessionId = options.claudeSessionId;
    this.unrestricted = options.unrestricted;
  }

  get running(): boolean {
    return this.proc !== null;
  }

  get prompts(): PermissionPrompt[] {
    return [...this.asks.values()].map(({ prompt }) => prompt);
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
    if (this.claudeSessionId) args.push('--resume', this.claudeSessionId);
    if (this.unrestricted) args.push('--dangerously-skip-permissions');

    const proc = spawn('claude', args, { cwd: this.directory, env: claudeEnv(), stdio: 'pipe', windowsHide: true });
    const protocol = new ClaudeProtocol(proc);
    this.proc = proc;
    this.protocol = protocol;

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
    this.busy = this.protocol!.sendUser(content);
    return this.busy;
  }

  async interrupt(): Promise<void> {
    if (this.busy) await this.protocol?.request('interrupt');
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

  stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.closing ??= new Promise<void>((resolve) => {
      const force = setTimeout(() => proc.kill(), STOP_GRACE_MS);
      proc.once('close', () => { clearTimeout(force); this.closing = null; resolve(); });
      this.interrupt().catch(() => undefined).finally(() => proc.stdin!.end());
    });
    return this.closing;
  }

  private touch(): void {
    this.lastActive = Date.now();
  }

  private publish(event: string, payload: Record<string, unknown>): void {
    this.emit('event', event, { terminalSessionId: this.id, sessionKey: this.claudeSessionId ?? this.id, ...payload });
  }

  private finish(proc: ChildProcess, exitCode: number, errorOutput: string): void {
    if (this.proc !== proc) return;
    const interruptedTurn = this.busy;
    this.proc = null;
    this.protocol = null;
    this.busy = false;
    this.live = null;
    this.asks.clear();
    this.publish('session_ended', {
      directory: this.directory,
      exitCode,
      error: interruptedTurn ? errorOutput.trim() || `Claude exited with code ${exitCode}` : undefined,
    });
  }

  private handleAsk(ask: PermissionAsk): void {
    if (this.unrestricted && ask.toolName !== 'AskUserQuestion' || this.rules.allows(ask.toolName, ask.toolInput)) {
      this.protocol?.answer(ask.requestId, { behavior: 'allow', updatedInput: ask.toolInput });
      return;
    }
    const prompt: PermissionPrompt = {
      promptId: randomUUID(),
      terminalSessionId: this.id,
      sessionKey: this.claudeSessionId ?? this.id,
      toolName: ask.toolName,
      toolInput: ask.toolInput,
      toolUseId: ask.toolUseId,
      timestamp: new Date().toISOString(),
    };
    this.asks.set(prompt.promptId, { ask, prompt });
    this.emit('event', 'permission_prompt', prompt);
  }

  private cancelAsk(requestId: string): void {
    for (const [promptId, { ask }] of this.asks) {
      if (ask.requestId === requestId) this.asks.delete(promptId);
    }
  }

  private handle(message: any): void {
    this.touch();
    if (message.session_id && message.session_id !== this.claudeSessionId) {
      this.claudeSessionId = message.session_id;
      this.publish('session_id_captured', { sessionId: message.session_id, directory: this.directory });
    }
    if (message.type === 'stream_event' && !message.parent_tool_use_id) this.handleStream(message.event);
    else if (message.type === 'assistant') this.handleAssistant(message);
    else if (message.type === 'result') this.handleResult(message);
  }

  private handleStream(event: any): void {
    if (event.type === 'message_start') {
      this.live = { id: event.message.id, text: '', sentAt: 0 };
      return;
    }
    if (!this.live) return;
    const thinkingId = `${this.live.id}-${event.index}`;
    if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
      this.publish('thinking_content', { thinkingId, content: event.delta.thinking, partial: true });
    } else if (event.delta?.type === 'text_delta') {
      this.live.text += event.delta.text;
      if (Date.now() - this.live.sentAt >= PARTIAL_INTERVAL_MS) this.publishText(true);
    } else if (event.type === 'content_block_stop') {
      this.publish('thinking_content', { thinkingId, content: '', partial: false });
    } else if (event.type === 'message_stop') {
      if (this.live.text) this.publishText(false);
      this.live = null;
    }
  }

  private publishText(partial: boolean): void {
    this.live!.sentAt = Date.now();
    this.publish('claude_message', {
      message: { id: `live-${this.live!.id}`, type: 'assistant', content: this.live!.text, partial },
    });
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
    this.publish('token_usage', {
      usage: { inputTokens: message.usage?.input_tokens ?? 0, outputTokens: message.usage?.output_tokens ?? 0 },
    });
    this.publish('turn_finished', { subtype: message.subtype });
  }
}
