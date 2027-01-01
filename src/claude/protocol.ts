import { EventEmitter } from 'events';
import { ChildProcess } from 'child_process';

const MAX_LINE_LENGTH = 32 * 1024 * 1024;

export interface PermissionAsk {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
}

export type PermissionDecision =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

export type UserContent = string | Array<Record<string, unknown>>;

export class LineParser {
  private buffer = '';

  push(chunk: string): any[] {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    if (this.buffer.length > MAX_LINE_LENGTH) this.buffer = '';

    const messages: any[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        messages.push(JSON.parse(line));
      } catch {
        console.warn(`[Claude] Skipped malformed output (${line.length} chars)`);
      }
    }
    return messages;
  }
}

export class ClaudeProtocol extends EventEmitter {
  private nextId = 0;
  private waiting = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void }>();

  constructor(private proc: ChildProcess) {
    super();
    const parser = new LineParser();
    proc.stdout!.setEncoding('utf8');
    proc.stdout!.on('data', (chunk: string) => parser.push(chunk).forEach((message) => this.route(message)));
    proc.stdin!.on('error', () => undefined);
    proc.once('close', () => {
      this.waiting.forEach(({ reject }) => reject(new Error('Claude process closed')));
      this.waiting.clear();
    });
  }

  sendUser(content: UserContent): boolean {
    return this.write({ type: 'user', message: { role: 'user', content } });
  }

  request<T = any>(subtype: string, fields: Record<string, unknown> = {}): Promise<T> {
    const requestId = `forkoff-${++this.nextId}`;
    return new Promise((resolve, reject) => {
      this.waiting.set(requestId, { resolve, reject });
      if (!this.write({ type: 'control_request', request_id: requestId, request: { subtype, ...fields } })) {
        this.waiting.delete(requestId);
        reject(new Error('Claude process is not accepting input'));
      }
    });
  }

  answer(requestId: string, decision: PermissionDecision): boolean {
    return this.write({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: decision },
    });
  }

  private write(payload: unknown): boolean {
    const stdin = this.proc.stdin;
    if (!stdin?.writable) return false;
    stdin.write(JSON.stringify(payload) + '\n');
    return true;
  }

  private route(message: any): void {
    if (message.type === 'control_response') {
      const response = message.response;
      const pending = this.waiting.get(response?.request_id);
      if (!pending) return;
      this.waiting.delete(response.request_id);
      if (response.subtype === 'error') pending.reject(new Error(response.error));
      else pending.resolve(response.response);
    } else if (message.type === 'control_request' && message.request?.subtype === 'can_use_tool') {
      const ask: PermissionAsk = {
        requestId: message.request_id,
        toolName: message.request.tool_name,
        toolInput: message.request.input ?? {},
        toolUseId: message.request.tool_use_id ?? '',
      };
      this.emit('ask', ask);
    } else if (message.type === 'control_cancel_request') {
      this.emit('ask_cancelled', message.request_id);
    } else {
      this.emit('message', message);
    }
  }
}
