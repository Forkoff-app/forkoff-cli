import { ChildProcess } from 'child_process';
import { launchClaude } from './command';
import { ClaudeSession } from './session';
import { SessionStatus } from './types';

const LIST_TIMEOUT_MS = 15_000;

export interface AgentSummary {
  sessionKey: string;
  claudeSessionId?: string;
  directory: string;
  name?: string;
  kind: 'phone' | 'terminal' | 'background';
  status: SessionStatus | 'done';
}

export function listRunningAgents(): Promise<any[]> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = launchClaude(['agents', '--json', '--all'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve([]);
    }
    const timer = setTimeout(() => proc.kill(), LIST_TIMEOUT_MS);
    let output = '';
    proc.stdout!.on('data', (data) => { output += data; });
    proc.once('error', () => resolve([]));
    proc.once('close', () => {
      clearTimeout(timer);
      try {
        const agents = JSON.parse(output);
        resolve(Array.isArray(agents) ? agents : []);
      } catch {
        resolve([]);
      }
    });
  });
}

export function summarizeAgents(phoneSessions: ClaudeSession[], running: any[]): AgentSummary[] {
  const ours = phoneSessions.map((session): AgentSummary => ({
    sessionKey: session.id,
    claudeSessionId: session.claudeSessionId,
    directory: session.directory,
    kind: 'phone',
    status: session.status,
  }));
  const others = running
    .filter((agent) => agent.sessionId && agent.cwd && !phoneSessions.some((session) => session.claudeSessionId === agent.sessionId))
    .map((agent): AgentSummary => ({
      sessionKey: agent.sessionId,
      claudeSessionId: agent.sessionId,
      directory: agent.cwd,
      name: agent.name,
      kind: agent.kind === 'background' ? 'background' : 'terminal',
      status: agentStatus(agent),
    }));
  return [...ours, ...others];
}

function agentStatus(agent: any): AgentSummary['status'] {
  if (agent.status === 'waiting' || agent.state === 'blocked') return 'needs_you';
  if (['done', 'failed', 'stopped'].includes(agent.state)) return 'done';
  return agent.status === 'idle' ? 'idle' : 'working';
}
