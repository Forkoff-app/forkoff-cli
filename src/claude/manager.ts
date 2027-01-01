import { EventEmitter } from 'events';
import * as os from 'os';
import * as path from 'path';
import { removeHooks } from './hooks';
import { PermissionRules } from './permission-rules';
import { UserContent } from './protocol';
import { ClaudeSession } from './session';
import { PermissionAnswer, PermissionPrompt, SessionOptions, SessionSettings } from './types';

const MAX_RUNNING = 20;
const MAX_KNOWN = 200;
const IDLE_MS = 10 * 60 * 1000;
const SWEEP_MS = 30 * 1000;

export class ClaudeManager extends EventEmitter {
  private sessions = new Map<string, ClaudeSession>();
  private controlled = new Set<string>();
  private rules = new PermissionRules();
  private sweeper: NodeJS.Timeout | null = null;

  constructor(private idleMs = IDLE_MS) {
    super();
  }

  open(options: SessionOptions): ClaudeSession {
    const directory = resolveDirectory(options.directory);
    let session = this.find(options.id);
    if (session?.runsIn(directory)) {
      if (session.id !== options.id) this.rename(session, options.id);
      if (session.unrestricted !== options.unrestricted) {
        void session.stop({ quiet: true });
        session.unrestricted = options.unrestricted;
      }
    } else {
      if (session) this.forget(session);
      void session?.stop({ quiet: true });
      removeHooks(path.join(directory, '.claude', 'settings.local.json'));
      session = new ClaudeSession({ ...options, directory }, this.rules);
      session.on('event', (name: string, payload: unknown) => this.emit(name, payload));
      this.sessions.set(options.id, session);
      this.forgetOldest();
    }
    this.controlled.add(options.id);
    return session;
  }

  async send(id: string, content: UserContent): Promise<boolean> {
    const session = this.find(id);
    if (!session) return false;
    if (!session.running) this.makeRoom();
    this.watchIdle();
    return session.send(content);
  }

  prepare(id: string): void {
    const session = this.find(id);
    if (!session || session.running) return;
    this.makeRoom();
    this.watchIdle();
    session.start();
  }

  async configure(key: string, changes: Partial<SessionSettings>): Promise<void> {
    await this.require(key).configure(changes);
  }

  async rewind(key: string, messageId: string): Promise<void> {
    await this.require(key).rewind(messageId);
  }

  list(): ClaudeSession[] {
    return [...this.sessions.values()];
  }

  async interrupt(key: string): Promise<void> {
    await this.find(key)?.interrupt();
  }

  has(id: string): boolean {
    return !!this.find(id);
  }

  isControlled(id: string): boolean {
    const session = this.find(id);
    return !!session && this.controlled.has(session.id);
  }

  release(key: string): void {
    const session = this.find(key);
    if (session) this.controlled.delete(session.id);
  }

  respond(promptId: string, answer: PermissionAnswer): boolean {
    return [...this.sessions.values()].some((session) => session.respond(promptId, answer));
  }

  updateRules(rules: unknown): void {
    this.rules.update(rules);
  }

  pendingPrompts(): Array<{ id: string; prompts: PermissionPrompt[] }> {
    return [...this.sessions.values()]
      .filter((session) => session.prompts.length)
      .map((session) => ({ id: session.id, prompts: session.prompts }));
  }

  async stopAll(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    await Promise.all([...this.sessions.values()].map((session) => session.stop()));
  }

  private find(key: string): ClaudeSession | undefined {
    return this.sessions.get(key) ?? [...this.sessions.values()].find((session) => session.isKnownAs(key));
  }

  private rename(session: ClaudeSession, id: string): void {
    this.forget(session);
    session.rename(id);
    this.sessions.set(id, session);
  }

  private forget(session: ClaudeSession): void {
    this.sessions.delete(session.id);
    this.controlled.delete(session.id);
  }

  private require(key: string): ClaudeSession {
    const session = this.find(key);
    if (!session) throw new Error('Take over this session first.');
    return session;
  }

  private watchIdle(): void {
    this.sweeper ??= setInterval(() => this.sweep(), Math.min(SWEEP_MS, this.idleMs)).unref();
  }

  private idleSessions(): ClaudeSession[] {
    return [...this.sessions.values()]
      .filter((session) => session.running && !session.busy && !session.prompts.length)
      .sort((a, b) => a.lastActive - b.lastActive);
  }

  private sweep(): void {
    const cutoff = Date.now() - this.idleMs;
    this.idleSessions().filter((session) => session.lastActive <= cutoff).forEach((session) => void session.stop());
  }

  private makeRoom(): void {
    const running = [...this.sessions.values()].filter((session) => session.running);
    if (running.length < MAX_RUNNING) return;
    const oldest = this.idleSessions()[0];
    if (!oldest) throw new Error(`All ${MAX_RUNNING} Claude sessions are busy`);
    void oldest.stop();
  }

  private forgetOldest(): void {
    for (const session of this.sessions.values()) {
      if (this.sessions.size <= MAX_KNOWN) return;
      if (!session.running) this.forget(session);
    }
  }
}

export function resolveDirectory(directory: string): string {
  if (/[;&|`$<>\n\r\0]/.test(directory)) throw new Error('Invalid directory path: contains disallowed characters');
  const home = os.homedir();
  const expanded = directory === '~' || /^~[\\/]/.test(directory) ? path.join(home, directory.slice(1)) : directory;
  const resolved = path.resolve(expanded);
  const relative = path.relative(home, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Invalid directory path: must be under the home directory');
  }
  return resolved;
}

export const claudeManager = new ClaudeManager();
