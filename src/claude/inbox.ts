import { wsClient } from '../websocket';
import { listRunningAgents, summarizeAgents } from './agents';
import { claudeManager } from './manager';

const REFRESH_MS = 10_000;

class Inbox {
  private running: any[] = [];
  private lastSent = '';
  private timer: NodeJS.Timeout | null = null;
  private refreshing = false;

  start(): void {
    this.lastSent = '';
    this.publish();
    this.timer ??= setInterval(() => void this.refresh(), REFRESH_MS);
    void this.refresh();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  publish(): void {
    const agents = summarizeAgents(claudeManager.list(), this.running);
    const snapshot = JSON.stringify(agents);
    if (snapshot === this.lastSent) return;
    this.lastSent = snapshot;
    wsClient.sendSecure('claude_agents', { agents });
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.running = await listRunningAgents();
    this.refreshing = false;
    if (this.timer) this.publish();
  }
}

export const inbox = new Inbox();
