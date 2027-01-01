import { randomUUID, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { HOOK_PATH } from './hooks';
import { PermissionAnswer, PermissionPrompt } from './types';

const MAX_BODY = 5 * 1024 * 1024;

export class TerminalPrompts extends EventEmitter {
  private server: Server | null = null;
  private waiting = new Map<string, { prompt: PermissionPrompt; response: ServerResponse }>();

  constructor(private token: string, private isOurs: (claudeSessionId: string) => boolean) {
    super();
  }

  start(port: number): Promise<number> {
    const server = createServer((request, response) => this.receive(request, response).catch(() => response.destroy()));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
    });
  }

  stop(): void {
    this.server?.close();
    this.waiting.forEach(({ response }) => reply(response, {}));
  }

  respond(promptId: string, answer: PermissionAnswer): boolean {
    const entry = this.waiting.get(promptId);
    if (!entry) return false;
    this.waiting.delete(promptId);
    const { toolInput } = entry.prompt;
    const decision = answer.decision === 'allow'
      ? { behavior: 'allow', ...(answer.answers && { updatedInput: { ...toolInput, answers: answer.answers } }) }
      : { behavior: 'deny', message: answer.reason || 'Denied from the ForkOff app' };
    reply(entry.response, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    return true;
  }

  promptsFor(sessionKey: string): PermissionPrompt[] {
    return [...this.waiting.values()].map(({ prompt }) => prompt).filter((prompt) => prompt.sessionKey === sessionKey);
  }

  pendingPrompts(): Array<{ id: string; prompts: PermissionPrompt[] }> {
    const keys = new Set([...this.waiting.values()].map(({ prompt }) => prompt.sessionKey));
    return [...keys].map((id) => ({ id, prompts: this.promptsFor(id) }));
  }

  private async receive(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || request.url !== HOOK_PATH || !this.authorized(request)) {
      response.writeHead(404).end();
      return;
    }
    const input = await readJson(request);
    if (!input?.session_id || !input.tool_name || this.isOurs(input.session_id)) {
      reply(response, {});
      return;
    }
    const prompt: PermissionPrompt = {
      promptId: randomUUID(),
      terminalSessionId: input.session_id,
      sessionKey: input.session_id,
      toolName: input.tool_name,
      toolInput: input.tool_input ?? {},
      toolUseId: '',
      timestamp: new Date().toISOString(),
    };
    this.waiting.set(prompt.promptId, { prompt, response });
    response.on('close', () => {
      if (this.waiting.delete(prompt.promptId)) this.emit('withdrawn', prompt.sessionKey);
    });
    this.emit('prompt', prompt);
  }

  private authorized(request: IncomingMessage): boolean {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const presented = Buffer.from(request.headers.authorization ?? '');
    return expected.length === presented.length && timingSafeEqual(expected, presented);
  }
}

function reply(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}
